// What GenClass does since it looks before it sends a failed write again (src/reflex/writes.ts), on correct apps: writes with
// a side effect that must not come twice, and reads that say nothing about them.
import { W } from "../lab.mjs";

const J = `const api = async (method, url, body, o = {}) => { const r = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), ...o, headers: { "content-type": "application/json", ...o.headers } }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); }; const $ = (s) => document.querySelector(s); const say = (t) => { $("#msg").textContent = t; };`;
/** An order that is marked as shipped, with a mail to the customer each time; how the first PATCH ends is `first`. */
const order = (name, first, more = {}) => ({
  name: `order: a mail with every PATCH; ${name}`,
  state: () => ({ status: "paid", mails: 0, n: 0, reads: 0 }),
  html: `<p id="s"></p><button id="b">Shipped</button><p id="msg"></p>`,
  app: `${J} const show = async () => { const o = await api("GET", "/api/orders/7"); $("#s").textContent = o.status; $("#b").disabled = o.status === "shipped"; };
    $("#b").onclick = async () => { $("#b").disabled = true; try { await api("PATCH", "/api/orders/7", { status: "shipped" }); } catch { say("No answer, looking what became of it"); await new Promise((f) => setTimeout(f, 1500)); } await show(); }; show().then(() => (window.__up = true));`,
  routes: (st, q, json) => {
    if (q.method === "GET") return json(200, { id: 7, status: st.status });
    const done = () => { st.status = q.body.status; st.mails++; };
    if (++st.n === 1) return first(st, json, done);
    done();
    json(200, { id: 7, status: st.status }, 30);
  },
  visit: async (p) => { await p.click("#b"); await W(5000); },
  result: async (p, st) => ({ mails: st.mails, page: await p.textContent("#s") }),
  ok: (r) => r.mails === 1 && r.page === "shipped",
  ...more,
});

export default [
  order("done, and a 503 all the same", (_st, json, done) => (done(), json(503, {}, 30))),
  order("the gateway gives up while the server is still at work: done 0.7 s after the 502", (_st, json, done) => (setTimeout(done, 750), json(502, {}, 50))),
  order("a 500 after the mail went out, and the status was not saved", (st, json) => (st.mails++, json(500, {}, 30)), { ok: (r) => r.mails === 1 && r.page === "paid" }),
  {
    name: "ticket: the visitor types another name while GenClass looks",
    state: () => ({ name: "Desk", n: 0 }),
    html: `<input id="i"><button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { const name = $("#i").value; try { await api("PUT", "/api/tickets/4", { name }); say("Saved: " + name); } catch { say("Not saved: " + name); } }; api("GET", "/api/tickets").then((x) => (($("#i").value = x[0].name), (window.__up = true)));`,
    routes: (st, q, json) => (q.method === "GET" ? json(200, [{ id: 4, name: st.name }]) : ++st.n === 1 ? json(502, {}, 30) : ((st.name = q.body.name), json(200, {}, 30))),
    // the visitor changes his mind while GenClass looks: only the newer name may stand
    visit: async (p) => { await p.fill("#i", "Oak desk"); await p.click("#b"); await W(700); await p.fill("#i", "Elm desk"); await p.click("#b"); await W(4000); },
    result: async (p, st) => ({ server: st.name, page: await p.textContent("#msg") }),
    ok: (r) => r.server === "Elm desk" && r.page === "Saved: Elm desk",
  },
  {
    name: "delete: the entry is gone, a new one took its number, and only the answer was lost",
    state: () => ({ list: [{ id: 1, name: "Tea" }, { id: 2, name: "Milk" }], n: 0 }),
    html: `<ul id="l"></ul><p id="msg"></p>`,
    app: `${J} const show = async () => $("#l").replaceChildren(...(await api("GET", "/api/items")).map((x) => { const li = document.createElement("li"); const b = document.createElement("button"); b.textContent = "Remove " + x.name; b.onclick = async () => { b.disabled = true; try { await api("DELETE", "/api/items/" + x.id); } catch { say("No answer, reading the list again"); await new Promise((f) => setTimeout(f, 1500)); } await show(); }; li.append(b); return li; })); show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, st.list);
      if (++st.n === 1) { st.list = [{ id: 2, name: "Milk" }]; return json(502, {}, 30); }
      st.list = st.list.filter((x) => String(x.id) !== q.path.split("/").pop());
      json(204, null, 30);
    },
    visit: async (p) => { await p.click("#l button"); await W(5000); },
    result: async (_p, st) => ({ server: st.list.map((x) => x.name), writes: st.n }),
    ok: (r) => r.server.join() === "Milk" && r.writes === 1,
  },
  order("the server's code dies after the mail and before it saves, behind a gateway that says 502", (st, json) => (st.mails++, json(502, {}, 30)), { limit: true, ok: (r) => r.mails === 1 }),
  order("the list is read from a copy of the database that is two seconds behind", (st, json) => { st.mails++; setTimeout(() => (st.status = "shipped"), 2000); json(502, {}, 30); }, { limit: true, visit: async (p) => { await p.click("#b"); await W(6000); }, ok: (r) => r.mails === 1 }),
];
