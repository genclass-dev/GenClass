// Redux stores, which GenClass finds by itself and may write to (one-line install, dist/auto.js): the late answer is
// dropped or guarded as it should be, and what the app does with it besides is still needed: a count, a history, a sum,
// the row or the drawer it was about, the tags of a cache. Every visit is a search or a form where the answers overtake
// each other.
import { W } from "../lab.mjs";
import { API, texts } from "./whole-react.mjs";

const RTK = `import { createRoot } from "react-dom/client"; import { useEffect, useState } from "react"; import { configureStore, createSlice } from "@reduxjs/toolkit"; import { Provider, useDispatch, useSelector } from "react-redux"; ${API}`;
const START = `const start = (store, x) => createRoot(document.querySelector("#app")).render(<Provider store={store}>{x}</Provider>);`;
const store = (name, init, reducers) => `${RTK} ${START} const s = createSlice({ name: "${name}", initialState: ${init}, reducers: { ${reducers} } }); const store = configureStore({ reducer: { ${name}: s.reducer } });`;
const TITLES = ["Offer for the roof", "Oil bill", "Holiday plans", "Old photos"];

/** A search box that shows only the newest answer, and does `step` with every answer. `ok`: what its line says at the end. */
const search = (name, { init, step, line, words, ok, busy = "" }) => ({
  name, auto: true, quiet: true, lang: "jsx",
  app: `${store("find", `{ hits: [], last: 0, ${init} }`, `go: (s, a) => { s.last = a.payload; ${busy} }, got: (s, a) => { const { n, q, r } = a.payload; ${step} if (n === s.last) s.hits = r.hits; }`)} let n = 0;
    function App() { const x = useSelector((x) => x.find); const d = useDispatch(); const ask = async (q) => { const me = ++n; d(s.actions.go(me)); d(s.actions.got({ n: me, q, r: await api("GET", "/api/find?q=" + q) })); }; useEffect(() => { ask("").then(() => { window.__up = true; }); }, []);
      return <><input id="q" onChange={(e) => ask(e.target.value)} /><b>{${line}}</b><ul>{x.hits.map((t) => <li key={t}>{t}</li>)}</ul></>; } start(store, <App />);`,
  state: () => ({ cost: 0 }),
  routes: (st, q, json) => { const w = q.query.get("q"); const cost = 3 + w.length; st.cost += cost; json(200, { cost, hits: TITLES.filter((x) => x.toLowerCase().includes(w)) }, w.length === 1 ? 600 : 60); },
  visit: async (p) => { await W(300); for (const w of words) { await p.fill("#q", ""); await W(300); await p.click("#q"); await p.keyboard.type(w, { delay: 90 }); await W(1100); } },
  result: async (p, st) => ({ line: await p.textContent("b"), hits: await texts(p, "li"), cost: st.cost }),
  ok: (r) => r.line === (typeof ok === "function" ? ok(r) : ok) && r.hits.join() === TITLES.filter((x) => x.toLowerCase().includes(words.at(-1))).join(),
});

/** Six lines with a field each; every third and fifth answer is late, and belongs into its own line. */
const lines = (name, app, slow = 900) => ({
  name, auto: true, quiet: true, lang: "jsx", app,
  routes: (st, q, json) => { const k = q.query.get("sku"); json(200, { name: "Article " + k, price: +k.slice(1) }, /[35]$/.test(k) ? slow : 80); },
  visit: async (p) => { for (const [n, ms] of [[1, 250], [2, 250], [3, 30], [4, slow + 300], [5, 30], [6, slow + 400]]) { await p.click("#r" + n); await p.keyboard.type("A10" + n, { delay: 35 }); await W(ms); } },
  result: (p) => texts(p, "li i"), ok: (r) => r.join() === [1, 2, 3, 4, 5, 6].map((n) => `Article A10${n} 10${n}`).join(),
});

const QUERY = `${RTK} import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react"; ${START} const up = () => { window.__up = true; }; const make = (endpoints, tagTypes = []) => { const q = createApi({ baseQuery: fetchBaseQuery({ baseUrl: location.origin + "/api/" }), tagTypes, endpoints }); return [q, configureStore({ reducer: { [q.reducerPath]: q.reducer }, middleware: (g) => g().concat(q.middleware) })]; };`;
const mails = (w) => [...TITLES, "Other matters"].map((title, i) => ({ id: i + 1, title })).filter((x) => x.title.toLowerCase().includes(w));

export default [
  search("search with a history and a count of what is under way: it stops saying Searching", { init: "recent: [], busy: 0,", busy: "s.busy++;", step: "s.busy--; if (q) s.recent = [q, ...s.recent];", line: "(x.busy ? 'Searching' : 'Ready') + ' ' + x.recent.join()", words: ["oil", "old"], ok: "Ready o,old,ol,o,oil,oi" }),
  search("search that costs something: what every answer cost is added up", { init: "spent: 0,", step: "s.spent += r.cost;", line: "x.spent + ' credits used'", words: ["oil", "old"], ok: (r) => `${r.cost} credits used` }),
  search("search that counts its answers, two letters typed", { init: "answers: 0,", step: "s.answers++;", line: "x.answers + ' answers'", words: ["ol"], ok: "3 answers" }),
  search("search that counts the rows it has seen", { init: "seen: 0,", step: "s.seen += r.hits.length;", line: "x.seen + ' rows'", words: ["oil"], ok: "10 rows" }),
  search("search that keeps the last four words", { init: "recent: [],", step: "if (q) s.recent = [q, ...s.recent].slice(0, 4);", line: "x.recent.join()", words: ["oil", "old"], ok: "o,old,ol,o" }),
  search("search with a drawer for each word, how many hits it had", { init: "drawers: ['', 'o', 'ol', 'oi', 'oil', 'old'].map((q) => ({ q, n: null })),", step: "s.drawers.find((d) => d.q === q).n = r.hits.length;", line: "x.drawers.map((d) => d.n ?? '-').join()", words: ["oil", "old"], ok: "4,4,2,1,1,1" }),
  search("search with a log, one text that gets longer", { init: "log: '',", step: "if (q) s.log += q + ' ' + r.hits.length + '; ';", line: "x.log", words: ["oil", "old"], ok: "oi 1; oil 1; o 4; ol 2; old 1; o 4; " }),
  lines("order form: an article number per line, its name and price come into that line", `${store("order", `{ lines: [0, 1, 2, 3, 4, 5].map((n) => ({ n, sku: "", name: "", price: 0 })) }`, `sku: (s, a) => { s.lines[a.payload.n].sku = a.payload.sku; }, found: (s, a) => { const l = s.lines[a.payload.n]; if (l.sku === a.payload.sku) Object.assign(l, a.payload); }`)}
    function App() { const lines = useSelector((x) => x.order.lines); const d = useDispatch(); useEffect(() => { window.__up = true; }, []); const look = async (n, sku) => { const r = await api("GET", "/api/articles?sku=" + sku); d(s.actions.found({ n, sku, name: r.name, price: r.price })); };
      return <ul>{lines.map((l) => <li key={l.n}><input id={"r" + (l.n + 1)} value={l.sku} onChange={(e) => { d(s.actions.sku({ n: l.n, sku: e.target.value })); if (e.target.value.length === 4) look(l.n, e.target.value); }} /><i>{l.name} {l.price}</i></li>)}</ul>; } start(store, <App />);`),
  {
    name: "long table: rows by their place, filled where the visitor scrolls to",
    auto: true, quiet: true, lang: "jsx",
    app: `${store("table", "{ rows: Array(60).fill(null) }", `got: (s, a) => { a.payload.rows.forEach((r, i) => { s.rows[a.payload.from + i] = r; }); }`)} const asked = new Set();
      function App() { const rows = useSelector((x) => x.table.rows); const d = useDispatch(); const [top, setTop] = useState(0); useEffect(() => { for (const from of [top, top + 10]) { if (from >= 60 || asked.has(from)) continue; asked.add(from); api("GET", "/api/rows?from=" + from).then((r) => { d(s.actions.got(r)); window.__up = true; }); } }, [top, d]);
        return <><button id="down" onClick={() => setTop(Math.min(50, top + 10))}>Down</button><button id="u" onClick={() => setTop(Math.max(0, top - 10))}>Up</button><ul>{rows.slice(top, top + 10).map((r, i) => <li key={top + i}>{r ?? "..."}</li>)}</ul></>; } start(store, <App />);`,
    routes: (st, q, json) => { const f = +q.query.get("from"); json(200, { from: f, rows: Array.from({ length: 10 }, (_, i) => "Row " + (f + i)) }, f === 30 || f === 40 ? 900 : 80); },
    visit: async (p) => { await W(300); for (const ms of [350, 300, 260, 260, 1500]) { await p.click("#down"); await W(ms); } await p.click("#u"); await W(150); },
    result: async (p) => { const a = await texts(p, "li"); await p.click("#u"); await W(100); return [...a, ...(await texts(p, "li"))]; },
    ok: (r) => r[0] === "Row 40" && r[10] === "Row 30" && !r.includes("..."),
  },
  {
    name: "feed: More pressed again before the page is there; pages in their order, the posts counted",
    auto: true, quiet: true, lang: "jsx",
    app: `${store("feed", "{ next: 1, items: [], loaded: 0 }", `ask: (s) => { s.next++; }, got: (s, a) => { s.items = [...s.items, ...a.payload].sort((x, y) => x.id - y.id); s.loaded += a.payload.length; }`)}
      function App() { const { next, items, loaded } = useSelector((x) => x.feed); const d = useDispatch(); const more = async () => { d(s.actions.ask()); d(s.actions.got(await api("GET", "/api/feed?page=" + next))); }; useEffect(() => { more().then(() => { window.__up = true; }); }, []); return <><button id="more" onClick={more}>More</button><b>{loaded}</b><ul>{items.map((r) => <li key={r.id}>{r.t}</li>)}</ul></>; } start(store, <App />);`,
    routes: (st, q, json) => { const n = +q.query.get("page"); json(200, Array.from({ length: [0, 5, 5, 4, 5, 3, 5, 2][n] }, (_, i) => ({ id: n * 10 + i, t: `Post ${n * 10 + i}` })), n === 3 || n === 5 ? 900 : 80); },
    visit: async (p) => { await W(300); for (const ms of [400, 260, 1300, 250, 1400]) { await p.click("#more"); await W(ms); } },
    result: async (p) => ({ n: await p.textContent("b"), rows: (await texts(p, "li")).length }), ok: (r) => r.n === "27" && r.rows === 27,
  },
  {
    name: "route with stops: every stop has suggestions of its own while it is typed",
    auto: true, quiet: true, lang: "jsx",
    app: `${store("trip", `{ stops: [{ q: "", list: [] }, { q: "", list: [] }, { q: "", list: [] }] }`, `typed: (s, a) => { s.stops[a.payload.i].q = a.payload.q; }, list: (s, a) => { const x = s.stops[a.payload.i]; if (x.q === a.payload.q) x.list = a.payload.list; }`)}
      function App() { const stops = useSelector((x) => x.trip.stops); const d = useDispatch(); useEffect(() => { window.__up = true; }, []); return <>{stops.map((x, i) => <section key={i}><input id={"s" + i} value={x.q} onChange={async (e) => { const q = e.target.value; d(s.actions.typed({ i, q })); d(s.actions.list({ i, q, list: await api("GET", "/api/places?q=" + q) })); }} /><i>{x.list.join(", ")}</i></section>)}</>; } start(store, <App />);`,
    routes: (st, q, json) => { const w = q.query.get("q"); json(200, ["Bern", "Berlin", "Basel", "Oslo", "Orleans", "Rome", "Riga"].filter((x) => x.toLowerCase().startsWith(w)), w === "ber" || w === "or" ? 700 : 60); },
    visit: async (p) => { for (const [i, w, ms] of [[0, "ber", 200], [1, "os", 1000], [2, "or", 200], [1, "l", 1100]]) { await p.click("#s" + i); await p.keyboard.type(w, { delay: 40 }); await W(ms); } },
    result: (p) => texts(p, "section i"), ok: (r) => r.join("; ") === "Bern, Berlin; Oslo; Orleans",
  },
  {
    name: "RTK Query search with tags: a word answered late is read again when one of its rows is deleted",
    auto: true, quiet: true, lang: "jsx", state: () => ({ gone: [] }),
    app: `${QUERY} const [q, store] = make((b) => ({ find: b.query({ query: (w) => "find?q=" + w, providesTags: (r) => (r ?? []).map((x) => ({ type: "Mail", id: x.id })) }), del: b.mutation({ query: (id) => ({ url: "mails/" + id, method: "DELETE" }), invalidatesTags: (r, e, id) => [{ type: "Mail", id }] }) }), ["Mail"]);
      function App() { const [w, setW] = useState(""); const { currentData, isFetching } = q.useFindQuery(w); const [del] = q.useDelMutation(); useEffect(() => { if (currentData) up(); }, [currentData]); return <><input id="q" value={w} onChange={(e) => setW(e.target.value)} /><p>{isFetching ? "Searching" : "Ready"}</p><ul>{(currentData ?? []).map((x) => <li key={x.id}>{x.title}<button id={"d" + x.id} onClick={() => del(x.id)}>x</button></li>)}</ul></>; } start(store, <App />);`,
    routes: (st, q, json) => { if (q.method === "DELETE") { st.gone.push(+q.path.split("/")[3]); return json(200, {}, 60); } const w = q.query.get("q"); json(200, mails(w).filter((x) => !st.gone.includes(x.id)), w.length === 1 ? 700 : 60); },
    visit: async (p) => { await p.click("#q"); await p.keyboard.type("oi", { delay: 150 }); await W(1300); await p.keyboard.press("Backspace"); await W(300); await p.click("#d2"); await W(1500); },
    result: async (p) => ({ says: await p.textContent("p"), rows: await texts(p, "li") }), ok: (r) => r.says === "Ready" && r.rows.length === 4 && !r.rows.some((x) => x.startsWith("Oil")),
  },
  {
    name: "RTK Query list in one drawer (merge): five more pages, two of them slow",
    auto: true, quiet: true, lang: "jsx",
    app: `${QUERY} const [q, store] = make((b) => ({ feed: b.query({ query: (page) => "feed?page=" + page, serializeQueryArgs: ({ endpointName }) => endpointName, merge: (have, more) => { have.push(...more); }, forceRefetch: ({ currentArg, previousArg }) => currentArg !== previousArg }) }));
      function App() { const [page, setPage] = useState(1); const { data = [], isFetching } = q.useFeedQuery(page); useEffect(() => { if (data.length) up(); }, [data]); return <><button id="more" disabled={isFetching} onClick={() => setPage(page + 1)}>More</button><p>{isFetching ? "Loading" : "Ready"}</p><ul>{data.map((x) => <li key={x.id}>{x.t}</li>)}</ul></>; } start(store, <App />);`,
    routes: (st, q, json) => { const n = +q.query.get("page"); json(200, [1, 2, 3].map((i) => ({ id: n * 10 + i, t: `Post ${n * 10 + i}` })), n % 3 === 0 ? 700 : 80); },
    visit: async (p) => { for (let i = 0; i < 5; i++) { await p.click("#more"); await W(280); } await W(900); },
    result: async (p) => ({ says: await p.textContent("p"), n: (await texts(p, "li")).length }), ok: (r) => r.says === "Ready" && r.n === 18,
  },
  {
    name: "RTK Query jobs: details opened one after the other, a polled list, three marked done, the tags read them again",
    auto: true, engine: 400, quiet: true, lang: "jsx", state: () => ({ done: [] }),
    app: `${QUERY} const [q, store] = make((b) => ({ list: b.query({ query: () => "jobs", providesTags: ["Job"] }), one: b.query({ query: (id) => "jobs/" + id, providesTags: (r, e, id) => [{ type: "Job", id }] }), done: b.mutation({ query: (id) => ({ url: "jobs/" + id, method: "PATCH", body: { done: true } }), invalidatesTags: (r, e, id) => [{ type: "Job", id }, "Job"] }) }), ["Job"]); function One({ id }) { const { data } = q.useOneQuery(id); return <i>{data ? data.text + (data.done ? " (done)" : "") : "Loading"}</i>; }
      function App() { const { data = [] } = q.useListQuery(undefined, { pollingInterval: 900 }); const [open, setOpen] = useState([]); const [done] = q.useDoneMutation(); useEffect(() => { if (data.length) up(); }, [data]); return <ul>{data.map((x) => <li key={x.id}><button id={"o" + x.id} onClick={() => setOpen([...open, x.id])}>{x.name}</button><button id={"d" + x.id} onClick={() => done(x.id)}>Done</button>{open.includes(x.id) && <One id={x.id} />}</li>)}</ul>; } start(store, <App />);`,
    routes: (st, q, json) => { const id = +q.path.split("/")[3]; if (q.method === "PATCH") { st.done.push(id); return json(200, {}, id === 3 ? 500 : 90); } if (!id) return json(200, [1, 2, 3, 4].map((id) => ({ id, name: "Job " + id })), 60); json(200, { id, text: "Text " + id, done: st.done.includes(id) }, id === 3 ? 700 : 80); },
    visit: async (p) => { for (const [k, ms] of [["#o1", 250], ["#o3", 200], ["#o2", 200], ["#o4", 900], ["#d3", 200], ["#d1", 250], ["#d2", 2500]]) { await p.click(k); await W(ms); } },
    result: (p) => texts(p, "li i"), ok: (r) => r.join() === "Text 1 (done),Text 2 (done),Text 3 (done),Text 4",
  },
  {
    name: "RTK Query ticks shown at once, one is refused and taken back, one is unticked again",
    auto: true, quiet: true, lang: "jsx",
    app: `${QUERY} const [q, store] = make((b) => ({ list: b.query({ query: () => "todos" }), tick: b.mutation({ query: ({ id, done }) => ({ url: "todos/" + id, method: "PATCH", body: { done } }), async onQueryStarted({ id, done }, { dispatch, queryFulfilled }) { const p = dispatch(q.util.updateQueryData("list", undefined, (l) => { l.find((x) => x.id === id).done = done; })); try { await queryFulfilled; } catch { p.undo(); } } }) }));
      function App() { const { data = [] } = q.useListQuery(); const [tick] = q.useTickMutation(); useEffect(() => { if (data.length) up(); }, [data]); return <ul>{data.map((x) => <li key={x.id}><button id={"t" + x.id} onClick={() => tick({ id: x.id, done: !x.done })}>{x.name}: {x.done ? "done" : "open"}</button></li>)}</ul>; } start(store, <App />);`,
    routes: (st, q, json) => { const id = +q.path.split("/")[3]; if (!id) return json(200, [1, 2, 3, 4].map((id) => ({ id, name: "T" + id, done: false })), 60); json(id === 2 ? 409 : 200, {}, id === 1 ? 700 : 250); },
    visit: async (p) => { for (const [k, ms] of [["#t1", 180], ["#t2", 180], ["#t3", 180], ["#t4", 1200], ["#t3", 900]]) { await p.click(k); await W(ms); } },
    result: (p) => texts(p, "li"), ok: (r) => r.join() === "T1: done,T2: open,T3: open,T4: done",
  },
];
