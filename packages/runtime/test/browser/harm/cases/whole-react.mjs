// Whole visits of React apps with GenClass's one-line install (dist/auto.js): it finds their state by itself, its engine
// comes while the visitor is at work, and several things happen at once: a slow save and the next edit, an optimistic
// change with a poll and a push message, late answers the app sorts out itself.
import { W } from "../lab.mjs";

export const API = `const api = async (method, url, body, o = {}) => { const r = await fetch(url, { method, ...o, headers: { "content-type": "application/json", ...o.headers }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { status: r.status, body: await r.json().catch(() => null) }); return r.status === 204 ? null : r.json(); }; const sleep = (ms) => new Promise((f) => setTimeout(f, ms));`;
const REACT = `import { createRoot } from "react-dom/client"; import { Component, StrictMode, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"; ${API} const up = () => { window.__up = true; }; const show = (x) => createRoot(document.querySelector("#app")).render(x);`;
export const send = (s, x) => s?.readyState === 1 && s.send(JSON.stringify(x));
export const texts = (p, s) => p.locator(s).allTextContents();
/** The tab goes away, or comes back. */
export const tab = (p, state) => p.evaluate((v) => { Object.defineProperty(document, "visibilityState", { value: v, configurable: true }); Object.defineProperty(document, "hidden", { value: v === "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); }, state);

export default [
  {
    name: "shop: two lamps on purpose while the engine still loads, a chair after it came; the cart is polled and has a version",
    auto: true, engine: 700, quiet: true, lang: "jsx",
    state: () => ({ items: [], v: 0 }),
    app: `${REACT} const GOODS = [["lamp", "Lamp", 40], ["chair", "Chair", 90]];
      function reduce(s, a) { switch (a.type) { case "add": return { ...s, open: s.open + 1, items: [...s.items, { id: a.tmp, sku: a.sku, mine: true }] }; case "saved": return { ...s, open: s.open - 1, v: Math.max(s.v, a.v), items: s.items.map((i) => (i.id === a.tmp ? { id: a.id, sku: a.sku } : i)) }; case "remove": return { ...s, items: s.items.filter((i) => i.id !== a.id) }; case "cart": return a.v > s.v && !s.open ? { ...s, v: a.v, items: a.items } : s; } }
      function Shop() { const [s, go] = useReducer(reduce, { items: [], v: 0, open: 0 }); const n = useRef(0);
        useEffect(() => { let on = true; const poll = async () => { const c = await api("GET", "/api/cart"); if (on) go({ type: "cart", ...c }); up(); }; poll(); const t = setInterval(poll, 900); return () => { on = false; clearInterval(t); }; }, []);
        const add = async (sku) => { const tmp = "t" + ++n.current; go({ type: "add", sku, tmp }); const r = await api("POST", "/api/cart/items", { sku }); go({ type: "saved", tmp, sku, id: r.id, v: r.v }); };
        const remove = async (id) => { go({ type: "remove", id }); const r = await api("DELETE", "/api/cart/items/" + id); };
        const price = s.items.reduce((x, i) => x + GOODS.find((g) => g[0] === i.sku)[2], 0);
        return <><h1>Cart <b id="n">{s.items.length}</b></h1>{GOODS.map(([sku, name, p]) => <p key={sku}>{name} {p} <button id={sku} onClick={() => add(sku)}>Add {name}</button></p>)}<ul>{s.items.map((i) => <li key={i.id}>{i.sku} <button onClick={() => remove(i.id)}>Remove</button></li>)}</ul><p id="sum">{price}</p></>; }
      show(<Shop />);`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { v: st.v, items: [...st.items] }, 60); if (q.method === "POST") { const id = "i" + ++st.v; st.items.push({ id, sku: q.body.sku }); return json(200, { id, v: st.v }, 350); } st.v++; st.items = st.items.filter((i) => i.id !== q.path.split("/").pop()); json(200, { v: st.v }, 120); },
    visit: async (p) => { await p.click("#lamp"); await W(260); await p.click("#lamp"); await W(1500); await p.click("#chair"); await W(700); await p.click("#lamp"); await W(1300); await p.click("li:first-child button"); await W(2200); },
    result: async (p, st) => ({ server: st.items.map((i) => i.sku), page: (await texts(p, "li")).map((t) => t.split(" ")[0]), sum: await p.textContent("#sum") }),
    ok: (r) => r.server.join() === "lamp,chair,lamp" && r.page.join() === r.server.join() && r.sum === "170",
  },
  {
    name: "notes: a slow save, then an edit of the same note, then a save that fails and is made again by hand",
    auto: true, engine: 400, lang: "jsx",
    state: () => ({ text: "Buy milk", rev: 1, n: 0 }),
    app: `${REACT} function Note() { const [text, setText] = useState(null); const [state, setState] = useState(""); const rev = useRef(0); const want = useRef(null); const busy = useRef(false); const t = useRef();
        useEffect(() => { api("GET", "/api/notes/1").then((n) => { rev.current = n.rev; setText(n.text); up(); }); }, []);
        const save = useCallback(async () => { if (busy.current || want.current === null) return; busy.current = true; const mine = want.current; setState("Saving"); try { const r = await api("PUT", "/api/notes/1", { text: mine, rev: rev.current }); rev.current = r.rev; if (want.current === mine) { want.current = null; setState("Saved"); } } catch { setState("Not saved"); busy.current = false; return; } busy.current = false; if (want.current !== null) save(); }, []);
        const type = (e) => { setText(e.target.value); want.current = e.target.value; setState("Edited"); clearTimeout(t.current); t.current = setTimeout(save, 400); };
        return text === null ? "Loading" : <><textarea id="t" value={text} onChange={type} /><p id="s">{state}</p>{state === "Not saved" && <button id="r" onClick={save}>Try again</button>}</>; }
      show(<Note />);`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { id: 1, text: st.text, rev: st.rev }, 30); const n = ++st.n; if (n === 2) return json(500, {}, 60); if (q.body.rev !== st.rev) return json(409, {}, 30); st.text = q.body.text; st.rev++; json(200, { rev: st.rev }, n === 1 ? 2600 : 80); },
    visit: async (p) => { await p.click("#t"); await p.keyboard.press("End"); await p.keyboard.type(" and eggs", { delay: 60 }); await W(700); await p.keyboard.type(" and tea", { delay: 40 }); await p.waitForSelector("#r", { timeout: 15000 }); await W(300); await p.click("#r"); await W(1500); await p.click("#t"); await p.keyboard.press("End"); await p.keyboard.type("!", { delay: 60 }); await W(1500); },
    result: async (p, st) => ({ server: st.text, page: await p.inputValue("#t"), says: await p.textContent("#s"), writes: st.n }),
    ok: (r) => r.server === "Buy milk and eggs and tea!" && r.page === r.server && r.says === "Saved" && r.writes === 4,
  },
  {
    name: "board: TanStack Query, boxes ticked before they are saved, a poll every 800 ms and a push message when a colleague ticks one",
    auto: true, quiet: true, lang: "jsx",
    state: () => ({ done: { 1: false, 2: false, 3: false }, s: null }),
    app: `${REACT} import { QueryClient, QueryClientProvider, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
      const key = ["tasks"]; function Board() { const qc = useQueryClient(); const { data } = useQuery({ queryKey: key, queryFn: ({ signal }) => api("GET", "/api/tasks", undefined, { signal }), refetchInterval: 800 });
        const m = useMutation({ mutationKey: key, mutationFn: ({ id, done }) => api("PATCH", "/api/tasks/" + id, { done }), onMutate: async ({ id, done }) => { await qc.cancelQueries({ queryKey: key }); const was = qc.getQueryData(key); qc.setQueryData(key, (l) => l.map((t) => (t.id === id ? { ...t, done } : t))); return { was: was.find((t) => t.id === id) }; }, onError: (_e, { id }, c) => qc.setQueryData(key, (l) => l.map((t) => (t.id === id ? c.was : t))), onSettled: () => { if (qc.isMutating({ mutationKey: key }) === 1) return qc.invalidateQueries({ queryKey: key }); } });
        useEffect(() => { const ws = new WebSocket("ws://" + location.host + "/push"); ws.onmessage = () => { if (!qc.isMutating({ mutationKey: key })) qc.invalidateQueries({ queryKey: key }); }; return () => ws.close(); }, [qc]);
        if (data) up(); return <ul>{data?.map((t) => <li key={t.id}><label><input type="checkbox" id={"c" + t.id} checked={t.done} onChange={(e) => m.mutate({ id: t.id, done: e.target.checked })} />{t.title}</label></li>)}</ul>; }
      show(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);`,
    ws: (st, s) => { st.s = s; },
    routes: (st, q, json) => { if (q.method === "GET") return json(200, Object.entries(st.done).map(([id, done]) => ({ id: +id, title: "Task " + id, done })), 90); setTimeout(() => (st.done[q.path.split("/").pop()] = q.body.done), 250); json(200, {}, 500); },
    visit: async (p, st) => { await p.click("#c1"); await W(150); await p.click("#c2"); await W(500); await p.click("#c1"); st.done[3] = true; send(st.s, { type: "changed" }); await W(1500); await p.click("#c2"); await W(60); st.done[3] = false; send(st.s, { type: "changed" }); await W(2500); },
    result: async (p, st) => ({ server: Object.values(st.done), page: [await p.isChecked("#c1"), await p.isChecked("#c2"), await p.isChecked("#c3")] }),
    ok: (r) => r.server.join() === "false,false,false" && r.page.join() === r.server.join(),
  },
  {
    name: "catalogue: pages and a filter, the app gives up what is out of date (AbortController); page 2 is slow",
    auto: true, engine: 500, lang: "jsx",
    app: `${REACT} function List() { const [page, setPage] = useState(1); const [kind, setKind] = useState("all"); const [rows, setRows] = useState([]); const [busy, setBusy] = useState(true);
        useEffect(() => { const c = new AbortController(); setBusy(true); api("GET", "/api/goods?kind=" + kind + "&page=" + page, undefined, { signal: c.signal }).then((r) => { setRows(r.rows); setBusy(false); up(); }).catch((e) => { if (e.name !== "AbortError") throw e; }); return () => c.abort(); }, [page, kind]);
        return <><select id="k" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}><option>all</option><option>chairs</option><option>lamps</option></select><button id="prev" disabled={page === 1} onClick={() => setPage(page - 1)}>Back</button><b id="p">{page}</b><button id="next" onClick={() => setPage(page + 1)}>Next</button><ul style={{ opacity: busy ? 0.5 : 1 }}>{rows.map((r) => <li key={r}>{r}</li>)}</ul><i id="busy">{busy ? "Loading" : ""}</i></>; }
      show(<List />);`,
    routes: (st, q, json) => { const k = q.query.get("kind"), n = +q.query.get("page"); json(200, { rows: [1, 2, 3].map((i) => `${k} number ${n * 10 + i}`) }, n === 2 ? 900 : 80); },
    visit: async (p) => { await p.click("#next"); await W(170); await p.click("#next"); await W(300); await p.click("#next"); await W(600); await p.click("#prev"); await p.click("#prev"); await W(150); await p.focus("#k"); await p.keyboard.type("lamps"); await W(400); await p.click("#next"); await W(120); await p.click("#next"); await W(120); await p.click("#prev"); await W(1700); },
    result: async (p) => ({ page: await p.textContent("#p"), rows: await texts(p, "li"), busy: await p.textContent("#busy") }),
    ok: (r) => r.page === "2" && r.rows[0] === "lamps number 21" && r.busy === "",
  },
  {
    name: "seats: axios, one seat was taken a moment ago (409), another one is held, given back and held again",
    auto: true, lang: "jsx",
    state: () => ({ held: [], taken: ["A1"] }),
    app: `${REACT} import axios from "axios"; const http = axios.create({ baseURL: "/api" }); const SEATS = ["A1", "A2", "A3", "A4"];
      function Hall() { const [seat, setSeat] = useState({}); const [msg, setMsg] = useState(""); const set = (id, s) => setSeat((x) => ({ ...x, [id]: s })); useEffect(up, []);
        const click = async (id) => { if (seat[id] === "wait" || seat[id] === "taken") return; const was = seat[id]; set(id, "wait"); try { if (was === "mine") { await http.delete("/holds/" + id); set(id, undefined); setMsg(id + " is free again"); } else { await http.post("/holds", { seat: id }); set(id, "mine"); setMsg(id + " is yours for 10 minutes"); } } catch (e) { set(id, e.response?.status === 409 ? "taken" : was); setMsg(e.response?.status === 409 ? id + " was just taken" : "Please try again"); } };
        return <>{SEATS.map((id) => <button key={id} id={id} aria-pressed={seat[id] === "mine"} onClick={() => click(id)}>{id} {seat[id] ?? "free"}</button>)}<p id="m">{msg}</p></>; }
      show(<Hall />);`,
    routes: (st, q, json) => { if (q.method === "DELETE") return (st.held = st.held.filter((s) => s !== q.path.split("/").pop())), json(204, undefined, 150); if (st.taken.includes(q.body.seat) || st.held.includes(q.body.seat)) return json(409, { error: "taken" }, 120); st.held.push(q.body.seat); json(201, {}, 150); },
    visit: async (p) => { await p.click("#A1"); await W(400); await p.click("#A2"); await W(350); await p.click("#A2"); await W(350); await p.click("#A2"); await W(300); await p.click("#A3"); await W(80); await p.click("#A4"); await W(900); await p.click("#A4"); await W(700); },
    result: async (p, st) => ({ held: st.held, page: await texts(p, "button"), msg: await p.textContent("#m") }),
    ok: (r) => r.held.join() === "A2,A3" && r.page.join() === "A1 taken,A2 mine,A3 mine,A4 free" && r.msg === "A4 is free again",
  },
  {
    name: "chat: a message is there before it is sent, its real one takes its place; the same word twice; the line drops once",
    auto: true, engine: 600, quiet: true, lang: "jsx",
    state: () => ({ all: [], n: 0, open: new Set() }),
    app: `${REACT} function reduce(s, a) { switch (a.type) { case "hello": return a.all.reduce((x, m) => reduce(x, { type: "message", m }), { ...s, line: true }); case "gone": return { ...s, line: false }; case "mine": return { ...s, all: [...s.all, { tmp: a.tmp, by: "me", text: a.text }] }; case "message": { const { m } = a; if (s.all.some((x) => x.id === m.id)) return s; const i = s.all.findIndex((x) => x.tmp && x.tmp === m.tmp); return { ...s, all: i < 0 ? [...s.all, m] : s.all.map((x, j) => (j === i ? m : x)) }; } } }
      function Chat() { const [s, go] = useReducer(reduce, { all: [], line: false }); const [text, setText] = useState(""); const ws = useRef(); const n = useRef(0); const out = useRef([]);
        useEffect(() => { let on = true; const join = () => { const w = (ws.current = new WebSocket("ws://" + location.host + "/chat")); w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === "hello") { up(); go(m); for (const x of out.current) w.send(JSON.stringify(x)); } else { out.current = out.current.filter((x) => x.tmp !== m.m.tmp); go(m); } }; w.onclose = () => { go({ type: "gone" }); if (on) setTimeout(join, 200); }; }; join(); return () => { on = false; ws.current.close(); }; }, []);
        const say = (e) => { e.preventDefault(); if (!text) return; const m = { tmp: "t" + ++n.current, text }; go({ type: "mine", ...m }); out.current.push(m); if (ws.current.readyState === 1) ws.current.send(JSON.stringify(m)); setText(""); };
        return <form onSubmit={say}><ul>{s.all.map((m) => <li key={m.tmp ?? m.id}>{m.by}: {m.text}{m.id ? "" : " …"}</li>)}</ul><input id="i" value={text} onChange={(e) => setText(e.target.value)} /><button>Send</button><i id="line">{s.line ? "" : "Connecting"}</i></form>; }
      show(<Chat />);`,
    ws: (st, s) => { st.open.add(s); s.on("close", () => st.open.delete(s)); send(s, { type: "hello", all: st.all.slice(-20) }); s.on("message", (x) => { const m = JSON.parse(x); let r = st.all.find((y) => y.tmp === m.tmp); if (!r) st.all.push((r = { ...m, id: ++st.n, by: "me" })); setTimeout(() => { for (const o of st.open) send(o, { type: "message", m: r }); }, 250); }); },
    routes: (st, q, json) => json(404, {}),
    visit: async (p, st) => { const say = async (t) => { await p.click("#i"); await p.keyboard.type(t, { delay: 40 }); await p.keyboard.press("Enter"); }; const other = (t) => { const m = { id: ++st.n, by: "Ann", text: t }; st.all.push(m); for (const s of st.open) send(s, { type: "message", m }); }; await say("ok"); await W(200); await say("ok"); other("which one?"); await W(700); for (const s of st.open) s.close(); await W(50); await say("the red one"); await W(900); other("fine"); await W(200); await say("ok"); await W(900); },
    result: async (p, st) => ({ page: await texts(p, "li"), server: st.all.map((m) => `${m.by}: ${m.text}`), line: await p.textContent("#line") }),
    ok: (r) => r.server.length === 6 && [...r.page].sort().join() === [...r.server].sort().join() && r.line === "",
  },
  {
    name: "likes: SWR, liked, taken back and liked again in a second, each save takes 600 ms; the tab gets the focus back",
    auto: true, quiet: true, lang: "jsx",
    state: () => ({ on: false, n: 7, v: 0 }),
    app: `${REACT} import useSWR from "swr"; const get = (u) => api("GET", u); let line = Promise.resolve(), open = 0;
      function Like() { const { data, mutate } = useSWR("/api/like", get, { focusThrottleInterval: 100, isPaused: () => open > 0 }); useEffect(() => { if (data) up(); }, [data]); if (!data) return null;
        const press = () => { const on = !data.on; open++; mutate({ on, n: data.n + (on ? 1 : -1) }, { revalidate: false }); line = line.then(() => api("PUT", "/api/like", { on })).finally(() => { if (!--open) mutate(); }); };
        return <button id="b" aria-pressed={data.on} onClick={press}>{data.on ? "Liked" : "Like"} {data.n}</button>; }
      show(<Like />);`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { on: st.on, n: st.n }, 80); if (st.on !== q.body.on) st.n += q.body.on ? 1 : -1; st.on = q.body.on; json(200, {}, 600); },
    visit: async (p, st) => { await p.click("#b"); await W(300); await p.click("#b"); await W(300); await p.click("#b"); await W(2600); st.n += 5; await p.evaluate(() => dispatchEvent(new Event("focus"))); await W(500); await p.click("#b"); await W(1200); },
    result: async (p, st) => ({ server: [st.on, st.n], page: await p.textContent("#b") }),
    ok: (r) => r.server.join() === "false,12" && r.page === "Like 12",
  },
  {
    name: "two people, one computer: Ann signs out while her cart still loads, Bo signs in; Redux Toolkit starts over",
    auto: true, quiet: true, lang: "jsx",
    state: () => ({ who: null, late: 0 }),
    app: `${REACT} import { configureStore, createAsyncThunk, createSlice, combineReducers } from "@reduxjs/toolkit"; import { Provider, useDispatch, useSelector } from "react-redux";
      const load = createAsyncThunk("cart/load", (_, { signal }) => api("GET", "/api/cart", undefined, { signal })); const login = createAsyncThunk("me/in", (name) => api("POST", "/api/login", { name })); const me = createSlice({ name: "me", initialState: { name: null }, reducers: {}, extraReducers: (b) => b.addCase(login.fulfilled, (s, a) => { s.name = a.payload.name; }) });
      const cart = createSlice({ name: "cart", initialState: { items: [], open: 0 }, reducers: {}, extraReducers: (b) => b.addCase(load.pending, (s) => { s.open++; }).addCase(load.rejected, (s) => { s.open = Math.max(0, s.open - 1); }).addCase(load.fulfilled, (s, a) => { s.open--; s.items = a.payload; }) });
      const all = combineReducers({ me: me.reducer, cart: cart.reducer }); const store = configureStore({ reducer: (s, a) => all(a.type === "out" ? undefined : s, a) }); let run;
      function App() { const d = useDispatch(); const name = useSelector((s) => s.me.name); const { items, open } = useSelector((s) => s.cart); useEffect(up, []); const enter = async (n) => { await d(login(n)).unwrap(); run = d(load()); }; const out = async () => { run?.abort(); d({ type: "out" }); await api("POST", "/api/logout"); };
        return name ? <><h1>{name}</h1><p id="c">{open > 0 ? "Loading" : items.join(", ")}</p><button id="out" onClick={out}>Sign out</button></> : <>{["Ann", "Bo"].map((n) => <button key={n} id={n} onClick={() => enter(n)}>I am {n}</button>)}</>; }
      show(<Provider store={store}><App /></Provider>);`,
    routes: (st, q, json) => { if (q.path === "/api/login") return (st.who = q.body.name), json(200, { name: st.who }, 60); if (q.path === "/api/logout") return (st.who = null), json(200, {}, 40); const w = st.who; if (!w) st.late++; json(200, w === "Ann" ? ["Ann's lamp", "Ann's chair"] : ["Bo's table"], w === "Ann" ? 900 : 150); },
    visit: async (p) => { await p.click("#Ann"); await W(350); await p.click("#out"); await W(150); await p.click("#Bo"); await W(1500); await p.click("#out"); await W(200); await p.click("#Ann"); await W(1500); await p.click("#out"); await W(150); await p.click("#Bo"); await W(900); },
    result: async (p, st) => ({ name: await p.textContent("h1"), cart: await p.textContent("#c"), late: st.late }),
    ok: (r) => r.name === "Bo" && r.cart === "Bo's table" && r.late === 0,
  },
  {
    name: "feed: loads more as you scroll, another topic is chosen while the next part is on its way",
    auto: true, engine: 300, quiet: true, lang: "jsx",
    app: `${REACT} function Feed() { const [topic, setTopic] = useState("news"); const [s, setS] = useState({ topic: "news", rows: [], next: 0 }); const end = useRef(); const busy = useRef(null);
        const more = useCallback(async (t, at) => { if (busy.current === t + at || at === null) return; const mine = (busy.current = t + at); const r = await api("GET", "/api/feed?topic=" + t + "&at=" + at); if (busy.current !== mine) return; busy.current = null; setS((x) => ({ topic: t, rows: x.topic === t ? [...x.rows, ...r.rows] : r.rows, next: r.next })); up(); }, []);
        useEffect(() => { more(topic, 0); }, [topic, more]);
        useEffect(() => { const o = new IntersectionObserver(([e]) => e.isIntersecting && s.rows.length && s.topic === topic && more(topic, s.next), { rootMargin: "50px" }); o.observe(end.current); return () => o.disconnect(); }, [s, topic, more]);
        return <><nav style={{ position: "fixed", top: 0 }}>{["news", "sport", "music"].map((t) => <button key={t} id={t} aria-pressed={t === topic} onClick={() => { setTopic(t); scrollTo(0, 0); }}>{t}</button>)}</nav><ul style={{ marginTop: 40 }}>{s.rows.map((r) => <li key={r} style={{ height: 60 }}>{r}</li>)}</ul><div ref={end} style={{ height: 10 }} /></>; }
      show(<Feed />);`,
    routes: (st, q, json) => { const t = q.query.get("topic"), at = +q.query.get("at"); json(200, { rows: Array.from({ length: 15 }, (_, i) => `${t} story ${at + i + 1}`), next: at >= 30 ? null : at + 15 }, t === "news" && at ? 700 : 120); },
    visit: async (p) => { await W(200); await p.mouse.move(300, 300); await p.mouse.wheel(0, 3000); await W(250); await p.click("#sport"); await W(900); await p.mouse.wheel(0, 3000); await W(400); await p.mouse.wheel(0, 3000); await W(900); await p.click("#news"); await W(300); await p.mouse.wheel(0, 3000); await W(1600); },
    result: async (p) => { const l = await texts(p, "li"); return { rows: l.length, topics: [...new Set(l.map((x) => x.split(" ")[0]))], twice: l.length - new Set(l).size, inOrder: l.every((x, i) => x.endsWith(` ${i + 1}`)) }; },
    ok: (r) => r.rows >= 30 && r.topics.join() === "news" && !r.twice && r.inOrder,
  },
  {
    name: "invoice: total = pieces x price for a while, then a discount code changes that",
    auto: true, quiet: true, lang: "jsx",
    state: () => ({ qty: 1, off: 0 }),
    app: `${REACT} import { configureStore, createSlice } from "@reduxjs/toolkit"; import { Provider, useSelector } from "react-redux";
      const inv = createSlice({ name: "invoice", initialState: { qty: 1, price: 12, total: 12, off: 0, open: 0 }, reducers: { asked: (s) => { s.open++; }, got: (s, a) => { s.open--; Object.assign(s, a.payload); } } }); const store = configureStore({ reducer: { invoice: inv.reducer } }); let line = Promise.resolve();
      const change = (body) => { store.dispatch(inv.actions.asked()); line = line.then(() => api("PATCH", "/api/invoice", body)).then((r) => store.dispatch(inv.actions.got(r))); };
      function Invoice() { const s = useSelector((x) => x.invoice); useEffect(up, []); return <><button id="more" onClick={() => change({ add: 1 })}>One more</button><button id="less" onClick={() => change({ add: -1 })}>One less</button><button id="code" onClick={() => change({ code: "SPRING" })}>Use code SPRING</button><p id="t">{s.qty} x {s.price} = {s.total}{s.off ? " (" + s.off + "% off)" : ""}</p></>; }
      show(<Provider store={store}><Invoice /></Provider>);`,
    routes: (st, q, json) => { if (q.body.add) st.qty += q.body.add; if (q.body.code) st.off = 25; json(200, { qty: st.qty, price: 12, off: st.off, total: st.qty * 12 * (1 - st.off / 100) }, 90); },
    visit: async (p) => { for (let i = 0; i < 11; i++) { await p.click("#more"); await W(330); } await p.click("#less"); await W(330); await p.click("#code"); await W(600); await p.click("#more"); await W(400); await p.click("#less"); await W(900); },
    result: async (p, st) => ({ qty: st.qty, page: await p.textContent("#t") }),
    ok: (r) => r.qty === 11 && r.page === "11 x 12 = 99 (25% off)",
  },
  {
    name: "editor with undo: the text goes back to what it was, by Ctrl+Z, while the last save is still open; saves are numbered",
    auto: true, engine: 800, quiet: true, lang: "jsx",
    state: () => ({ text: "one", n: 0 }),
    app: `${REACT} function reduce(s, a) { switch (a.type) { case "load": return { ...s, now: a.text }; case "word": return { ...s, past: [...s.past, s.now], now: s.now + " " + a.word, next: [] }; case "undo": return s.past.length ? { ...s, past: s.past.slice(0, -1), now: s.past.at(-1), next: [s.now, ...s.next] } : s; case "redo": return s.next.length ? { ...s, past: [...s.past, s.now], now: s.next[0], next: s.next.slice(1) } : s; case "saved": return { ...s, saved: Math.max(s.saved, a.n) }; } }
      function Doc() { const [s, go] = useReducer(reduce, { past: [], now: null, next: [], saved: 0 }); const n = useRef(0); const first = useRef(true);
        useEffect(() => { api("GET", "/api/doc").then((d) => { go({ type: "load", text: d.text }); up(); }); }, []);
        useEffect(() => { if (s.now === null) return; if (first.current) return void (first.current = false); const t = setTimeout(() => { const k = ++n.current; api("PUT", "/api/doc", { text: s.now, n: k }).then(() => go({ type: "saved", n: k })); }, 150); return () => clearTimeout(t); }, [s.now]);
        useEffect(() => { const f = (e) => { if (e.ctrlKey && e.key === "z") go({ type: "undo" }); else if (e.ctrlKey && e.key === "y") go({ type: "redo" }); }; addEventListener("keydown", f); return () => removeEventListener("keydown", f); }, []);
        return <><p id="t">{s.now}</p>{["two", "three", "four"].map((w) => <button key={w} id={w} onClick={() => go({ type: "word", word: w })}>{w}</button>)}<i>{s.saved === n.current ? "Saved" : "Saving"}</i></>; }
      show(<Doc />);`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { text: st.text }, 40); const k = q.body.n; setTimeout(() => { if (k > st.n) (st.n = k), (st.text = q.body.text); }, k % 2 ? 500 : 60); json(200, {}, k % 2 ? 520 : 80); },
    visit: async (p) => { await p.click("#two"); await W(300); await p.click("#three"); await W(250); await p.keyboard.press("Control+z"); await W(400); await p.keyboard.press("Control+y"); await W(300); await p.click("#four"); await W(400); await p.keyboard.press("Control+z"); await W(250); await p.keyboard.press("Control+z"); await W(1500); },
    result: async (p, st) => ({ server: st.text, page: await p.textContent("#t"), says: await p.textContent("i") }),
    ok: (r) => r.server === "one two" && r.page === "one two" && r.says === "Saved",
  },
  {
    name: "note with a label (Edited, Saving, Saved): it is saved when the visitor pauses, and typed on while the first save is slow",
    auto: true, quiet: true, lang: "jsx", state: () => ({ text: "", n: 0 }),
    app: `${REACT} function Note() { const [text, setText] = useState(""); const [says, setSays] = useState(""); const now = useRef({ text: "", busy: false, t: 0 }).current; useEffect(up, []);
        const save = async () => { if (now.busy) return; now.busy = true; const mine = now.text; setSays("Saving"); await api("PUT", "/api/note", { text: mine }); now.busy = false; setSays(now.text === mine ? "Saved" : "Edited"); if (now.text !== mine) save(); };
        return <><textarea id="t" value={text} onChange={(e) => { setText((now.text = e.target.value)); setSays("Edited"); clearTimeout(now.t); now.t = setTimeout(save, 200); }} /><i>{says}</i></>; }
      show(<Note />);`,
    routes: (st, q, json) => { const ms = ++st.n === 1 ? 1200 : 250; setTimeout(() => { st.text = q.body.text; json(200, {}); }, ms); },
    visit: async (p) => { await p.click("#t"); for (const [w, ms] of [["Milk", 500], [" and tea", 1600]]) { await p.keyboard.type(w, { delay: 40 }); await W(ms); } },
    result: async (p, st) => ({ page: await p.inputValue("#t"), says: await p.textContent("i"), server: st.text }),
    ok: (r) => r.page === "Milk and tea" && r.server === r.page && r.says === "Saved",
  },
];
