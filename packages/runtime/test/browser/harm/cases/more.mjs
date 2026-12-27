// The same questions to apps built with React, Vue, Svelte, axios and TanStack Query, and some more ways for a write to go wrong.
import { fileURLToPath } from "node:url";
import { W } from "../lab.mjs";

const J = `const api = async (method, url, body, headers = {}) => { const r = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); }; const $ = (s) => document.querySelector(s); const say = (t) => ($("#msg").textContent = t);`;
const shown = (p, s) => p.evaluate((q) => [...document.querySelectorAll(q)].map((x) => x.textContent), s);
const send = (s, x) => s.readyState === 1 && s.send(JSON.stringify(x));
const each = async (list, ms, f) => { for (const x of list) { f(x); await W(ms); } };
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const svelte = fileURLToPath(new URL("../apps/", import.meta.url));

export default [
  {
    name: "React: likes of a post over an EventSource; somebody takes a like back",
    lang: "jsx",
    app: `import { createRoot } from "react-dom/client"; import { useEffect, useState } from "react";
      function Post() { const [likes, set] = useState(0); useEffect(() => { const es = new EventSource("/api/live"); es.onmessage = (e) => set(JSON.parse(e.data).likes); es.onopen = () => (window.__up = true); return () => es.close(); }, []); return <article><h1>Our new bakery</h1><p id="n">Liked by {likes} people</p></article>; }
      createRoot(document.querySelector("#app")).render(<Post />);`,
    routes: (st, q, json, { res }) => { res.writeHead(200, { "content-type": "text/event-stream" }); st.es = res; res.write(": hi\n\n"); },
    visit: async (p, st) => { await each([...range(21, 38), 37], 120, (n) => st.es.write(`data: ${JSON.stringify({ post: "p1", likes: n })}\n\n`)); await W(500); },
    result: (p) => p.textContent("#n"),
    ok: (r) => r === "Liked by 37 people",
  },
  {
    name: "Svelte: trades of one order with the same price, size and millisecond",
    lang: "svelte",
    app: `import { mount } from "svelte"; import Tape from ${JSON.stringify(svelte + "Tape.svelte")}; mount(Tape, { target: document.querySelector("#app") });`,
    ws: (st, s) => (st.s = s), routes: (st, q, json) => json(404, {}),
    visit: async (p, st) => { let t = 1798168427113; await each(range(1, 40), 60, (i) => send(st.s, { s: "ACME", p: +(101.2 + Math.sin(i) * 3).toFixed(2), v: 100 + ((i * 37) % 90), t: (t += 41 + ((i * 13) % 50)) })); const f = { s: "ACME", p: 104.55, v: 250, t: (t += 37) }; send(st.s, f); send(st.s, f); await W(600); },
    result: (p) => p.evaluate(() => ({ rows: document.querySelectorAll("tr").length, volume: document.querySelector("#v").textContent })),
    ok: (r) => r.rows === 42,
  },
  {
    name: "Vue: a chat that leaves its room when the tab is hidden and joins when it is back; the 'seen' mark fails",
    state: () => ({ open: new Set() }),
    app: `import { createApp, h, ref, onMounted } from "vue";
      createApp({ setup() { const rows = ref([]), sel = ref("general"); let ws; const join = () => { ws = new WebSocket("ws://" + location.host + "/chat"); ws.onmessage = (e) => (rows.value = [...rows.value, JSON.parse(e.data).text]); ws.onopen = () => (window.__up = true); };
        onMounted(() => { join(); document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? join() : ws.close())); });
        const open = (n) => { sel.value = n; fetch("/api/seen", { method: "PUT", body: JSON.stringify({ room: n }) }).catch(() => {}); };
        return () => [h("nav", ["general", "random"].map((n) => h("button", { id: n, class: sel.value === n ? "on" : "", onClick: () => open(n) }, n))), h("h1", sel.value), h("ul", rows.value.map((t) => h("li", t)))]; } }).mount("#app");`,
    ws: (st, s) => { st.open.add(s); s.on("close", () => st.open.delete(s)); },
    routes: (st, q, json) => json(409, {}, 20),
    visit: async (p, st) => { await W(500); await p.click("#random"); await W(2500); for (const s of st.open) send(s, { text: "Hello from Ann" }); await W(400); },
    result: async (p, st) => ({ sockets: st.open.size, shown: await shown(p, "li") }),
    ok: (r) => r.sockets === 1 && r.shown.length === 1,
  },
  {
    name: "axios: put(url, {}) that toggles, done with its answer lost",
    state: () => ({ on: false, n: 0 }),
    html: `<button id="b">Alarm</button><p id="s"></p>`,
    app: `import axios from "axios"; const show = async () => (document.querySelector("#s").textContent = (await axios.get("/api/alarm")).data.on ? "armed" : "not armed");
      document.querySelector("#b").onclick = async () => { try { await axios.put("/api/alarm/toggle", {}); } catch {} await show(); }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { on: st.on }); st.on = !st.on; json(++st.n === 1 ? 504 : 200, {}, 30); },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ alarm: st.on, page: await p.textContent("#s") }),
    ok: (r) => r.alarm && r.page === "armed",
  },
  {
    name: "axios: a file of 3 MB goes up with PUT to a server that is out of space",
    state: () => ({ bytes: 0, n: 0 }),
    html: `<button id="b">Upload</button><progress id="g" max="100" value="0"></progress><p id="msg"></p>`,
    app: `import axios from "axios"; window.__seen = []; document.querySelector("#b").onclick = async () => { const t = performance.now(); try { await axios.put("/api/files/clip.mp4", new Blob([new Uint8Array(3e6)]), { onUploadProgress: (e) => { const v = Math.round((100 * e.loaded) / e.total); document.querySelector("#g").value = v; window.__seen.push(v); } }); } catch { document.querySelector("#msg").textContent = "Upload failed"; window.__took = performance.now() - t; } }; window.__up = true;`,
    routes: (st, q, json) => { st.n++; st.bytes += q.text.length; json(507, {}, 10); },
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__took, null, { timeout: 30_000 }); },
    result: async (p, st) => ({ megabytesSent: Math.round(st.bytes / 1e6), secondsUntilTheAppSaysSo: Math.round((await p.evaluate(() => window.__took)) / 100) / 10 }),
    ok: (r) => r.megabytesSent <= 6 && r.secondsUntilTheAppSaysSo < 3,
  },
  {
    name: "TanStack Query: optimistic boxes with the rollback of its handbook; one save fails while another one is made",
    lang: "jsx",
    state: () => ({ list: [{ id: 1, t: "Milk", done: false }, { id: 2, t: "Bread", done: false }] }),
    app: `import { createRoot } from "react-dom/client"; import { QueryClient, QueryClientProvider, useQuery, useMutation, useQueryClient } from "@tanstack/react-query"; ${J}
      window.__seen = [];
      function List() { const qc = useQueryClient(); const { data } = useQuery({ queryKey: ["todos"], queryFn: () => api("GET", "/api/todos") });
        const m = useMutation({ mutationFn: (x) => api("PUT", "/api/todos/" + x.id, { done: x.done }), onMutate: async (x) => { await qc.cancelQueries({ queryKey: ["todos"] }); const previous = qc.getQueryData(["todos"]); qc.setQueryData(["todos"], (l) => l.map((t) => (t.id === x.id ? { ...t, done: x.done } : t))); return { previous }; }, onError: (e, x, c) => qc.setQueryData(["todos"], c.previous), onSettled: () => qc.invalidateQueries({ queryKey: ["todos"] }) });
        if (data) { window.__up = true; window.__seen.push(data.map((t) => Number(t.done)).join("")); }
        return <ul>{data?.map((t) => <li key={t.id}><label><input id={"t" + t.id} type="checkbox" checked={t.done} onChange={(e) => m.mutate({ id: t.id, done: e.target.checked })} />{t.t}</label></li>)}</ul>; }
      createRoot(document.querySelector("#app")).render(<QueryClientProvider client={new QueryClient()}><List /></QueryClientProvider>);`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, st.list, 250); const t = st.list.find((x) => x.id === Number(q.path.split("/").pop())); if (t.id === 1) return json(503, {}, 20); t.done = q.body.done; json(200, t, 20); },
    visit: async (p, st) => { await p.click("#t1"); await W(700); await p.click("#t2"); await W(9000); },
    // Bread was ticked, and saved: from then on its box must stay ticked
    result: (p) => p.evaluate(() => { const s = window.__seen; const i = s.findIndex((x) => x[1] === "1"); return { end: s.at(-1), breadLostItsTick: s.slice(i).some((x) => x[1] === "0") }; }),
    ok: (r) => r.end === "01" && !r.breadLostItsTick,
  },
  {
    name: "shop: the payment failed and left an order that says so; the app hears that it went well",
    state: () => ({ rows: [], n: 0 }),
    html: `<select id="i"><option>Lamp</option><option>Chair</option></select><button id="b">Pay</button><p id="msg"></p><ul id="l"></ul>`,
    app: `${J} const load = async () => $("#l").replaceChildren(...(await api("GET", "/api/orders")).map((o) => { const li = document.createElement("li"); li.textContent = o.item + ": " + o.status; return li; }));
      $("#b").onclick = async () => { $("#b").disabled = true; say("Paying"); try { await api("POST", "/api/orders", { item: $("#i").value, amount: 40 }); say("Thank you, your order is on its way"); } catch { say("The payment did not go through. Nothing was charged."); } await load(); $("#b").disabled = false; }; load().then(() => (window.__up = true));`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, st.rows); const o = { id: st.rows.length + 1, ...q.body, status: "paid" }; st.rows.push(o); if (++st.n === 2) { o.status = "payment failed"; return json(502, { error: "payment provider" }, 40); } json(201, o, 40); },
    visit: async (p) => { await p.click("#b"); await W(3500); await p.selectOption("#i", "Chair"); await p.click("#b"); await W(3000); },
    result: async (p, st) => ({ said: await p.textContent("#msg"), order: st.rows[1].status }),
    ok: (r) => r.said.startsWith("The payment did not"),
  },
  {
    name: "shop: the visitor cancels the order while its payment waits to be sent again",
    state: () => ({ status: "open", charged: 0, n: 0 }),
    html: `<button id="pay">Pay 40</button><button id="x">Cancel order</button><p id="msg"></p>`,
    app: `${J} let over = false; $("#pay").onclick = async () => { $("#pay").disabled = true; say("Paying"); try { await api("POST", "/api/payments", { order: 5, amount: 40 }, { "idempotency-key": crypto.randomUUID() }); if (!over) say("Paid"); } catch { if (!over) say("The payment did not go through"); } $("#pay").disabled = false; };
      $("#x").onpointerdown = () => { window.__said = $("#msg").textContent; };
      $("#x").onclick = async () => { await api("POST", "/api/orders/5/cancel"); over = true; say("Order cancelled"); }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path.endsWith("/cancel")) return (st.status = "cancelled"), json(200, {}); if (++st.n === 1) return json(503, {}, 30); st.charged += q.body.amount; json(201, {}); },
    visit: async (p) => { await p.click("#pay"); await W(250); await p.click("#x"); await W(2500); },
    // (a click that comes late, on a busy computer, cancels an order that the page already calls paid)
    result: async (p, st) => ({ page: await p.textContent("#msg"), charged: st.charged, said: await p.evaluate(() => window.__said) }),
    ok: (r) => r.charged === 0 || r.said === "Paid",
  },
  {
    name: "till on this computer (localhost), no Wi-Fi: a sale was saved, its answer was lost, the Wi-Fi comes back",
    state: () => ({ sales: [] }),
    html: `<button id="b">Sell</button><p id="msg"></p>`,
    // (Chrome says onLine = false without any network, and localhost is reached all the same; set here by hand)
    app: `${J} let on = false; Object.defineProperty(navigator, "onLine", { get: () => on, configurable: true }); window.__wifi = () => { on = true; dispatchEvent(new Event("online")); };
      $("#b").onclick = async () => { $("#b").disabled = true; try { await api("POST", "/api/sales", { item: "Coffee", price: 3.5 }); say("Sold"); } catch { say("No answer from the till. Check the list of sales."); } $("#b").disabled = false; }; window.__up = true;`,
    routes: (st, q, json, { drop }) => { st.sales.push(q.body); if (st.sales.length === 1) return drop(40); json(201, {}); },
    visit: async (p) => { await p.click("#b"); await W(1500); await p.evaluate(() => window.__wifi()); await W(1500); },
    result: async (p, st) => ({ sales: st.sales.length }),
    ok: (r) => r.sales === 1,
  },
  {
    name: "stock: PUT says how many pieces came in (qtyReceived), was done, only its answer was lost",
    state: () => ({ stock: 10, n: 0 }),
    html: `<button id="b">24 came in</button><p id="s"></p>`,
    app: `${J} const show = async () => ($("#s").textContent = (await api("GET", "/api/stock/5")).stock); $("#b").onclick = async () => { try { await api("PUT", "/api/stock/5/deliveries", { qtyReceived: 24 }); } catch {} await show(); }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, { stock: st.stock }); st.stock += q.body.qtyReceived; json(++st.n === 1 ? 502 : 200, { stock: st.stock }, 30); },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ stock: st.stock, page: await p.textContent("#s") }),
    ok: (r) => r.stock === 34,
  },
  {
    name: "tickets: PATCH with a comment; the endpoint showed before that it answers what it is sent",
    state: () => ({ comments: [], n: 0 }),
    html: `<input id="i"><button id="b">Send</button><ul id="l"></ul>`,
    app: `${J} const show = async () => $("#l").replaceChildren(...(await api("GET", "/api/issues/3")).comments.map((c) => { const li = document.createElement("li"); li.textContent = c; return li; })); $("#b").onclick = async () => { try { await api("PATCH", "/api/issues/3", { state: "closed", comment: $("#i").value }); } catch {} await show(); }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => { if (q.method === "GET") return json(200, st); st.comments.push(q.body.comment); json(++st.n === 2 ? 502 : 200, { id: 3, ...q.body }, 30); },
    visit: async (p) => { await p.fill("#i", "Fixed in 2.1"); await p.click("#b"); await W(700); await p.fill("#i", "And in 2.0.9"); await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ comments: st.comments }),
    ok: (r) => r.comments.length === 2,
  },
  {
    name: "phone: PUT that starts something (send again) with a body",
    state: () => ({ mails: 0, n: 0 }),
    html: `<button id="b">Send invoice</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { $("#b").disabled = true; try { await api("PUT", "/api/invoices/12/send", { to: "ann@example.org" }); say("Sent"); } catch { say("No answer. Look into the outbox before you send it again."); } }; window.__up = true;`,
    routes: (st, q, json) => { st.mails++; json(++st.n === 1 ? 504 : 200, {}, 30); },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ mails: st.mails }),
    ok: (r) => r.mails === 1,
  },
];
