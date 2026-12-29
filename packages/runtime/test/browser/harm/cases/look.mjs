// What GenClass does since it looks before it sends a failed write again (src/reflex/writes.ts), and since it is asked about
// a second press while nothing seems to happen (src/reflex/second.ts), on correct apps. The first half: writes with a side
// effect that must not come twice. The second: presses 0.3 to 2.5 s apart that are both meant.
import { W } from "../lab.mjs";

const J = `const api = async (method, url, body, o = {}) => { const r = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), ...o, headers: { "content-type": "application/json", ...o.headers } }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); }; const $ = (s) => document.querySelector(s); const say = (t) => { $("#msg").textContent = t; };`;
/** Presses in the middle of one control, so many ms apart; the pointer stays where it is. */
const skip = { press: ["skip"] };
const press = (sel, ...gaps) => async (p) => { await W(300); const b = await p.locator(sel).first().boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down(); await p.mouse.up(); for (const g of gaps) { await W(g); await p.mouse.down(); await p.mouse.up(); } await W(3500); };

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
    name: "ticket: reading the list is not free of effects: each read of it is counted, and none is new to the app",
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
  ...[600, 1200, 2000].flatMap((ms) => [
    {
      name: `presses ${ms} ms apart: "Publish", and the next post is there at once`, take: skip,
      state: () => ({ done: [] }),
      html: `<h1>Drafts</h1><p id="p"></p><button id="b">Publish</button><p id="msg"></p>`,
      app: `${J} let n = 1; const show = () => ($("#p").textContent = "Post " + n); $("#b").onclick = () => { const id = n++; show(); void api("POST", "/api/posts/" + id + "/publish", {}); }; show(); window.__up = true;`,
      routes: (st, q, json) => (st.done.push(q.path.split("/")[3]), json(200, {}, 2800)),
      visit: press("#b", ms), result: async (_p, st) => st.done.join(), ok: (r) => r === "1,2",
    },
    {
      name: `presses ${ms} ms apart: "+1" on a page that shows the count only when it is saved`, take: skip,
      state: () => ({ n: 0 }),
      html: `<p id="p">0</p><button id="b">+1</button><p id="msg"></p>`,
      app: `${J} $("#b").onclick = async () => ($("#p").textContent = (await api("POST", "/api/claps", {})).n); window.__up = true;`,
      routes: (st, _q, json) => json(200, { n: ++st.n }, 2800),
      visit: press("#b", ms, ms), result: async (_p, st) => st.n, ok: (r) => r === 3,
    },
    {
      name: `presses ${ms} ms apart: a time clock, "Book in", and then "Book out" on the same button`, take: skip,
      state: () => ({ log: [] }),
      html: `<h1>Time clock</h1><button id="b">Book in</button><p id="msg"></p>`,
      app: `${J} let on = false; $("#b").onclick = () => { on = !on; $("#b").textContent = on ? "Book out" : "Book in"; void api("POST", "/api/clock", { on }); }; window.__up = true;`,
      routes: (st, q, json) => (st.log.push(q.body.on), json(200, {}, 2800)),
      visit: press("#b", ms), result: async (p, st) => ({ log: st.log, page: await p.textContent("#b") }), ok: (r) => r.log.join() === "true,false" && r.page === "Book in",
    },
  ]),
  {
    name: "presses 1 s apart: a coffee machine that beeps, two cups are wanted, and the page shows nothing until the first is done",
    take: skip, limit: true,
    state: () => ({ cups: 0 }),
    html: `<h1>Machine 3</h1><button id="b">Order espresso</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { const { cups } = await api("POST", "/api/machine/espresso", {}); say(cups + " cups"); }; window.__up = true;`,
    routes: (st, _q, json) => json(200, { cups: ++st.cups }, 2800),
    visit: press("#b", 1000), result: async (_p, st) => st.cups, ok: (r) => r === 2,
  },
  order("the list is read from a copy of the database that is two seconds behind", (st, json) => { st.mails++; setTimeout(() => (st.status = "shipped"), 2000); json(502, {}, 30); }, { limit: true, visit: async (p) => { await p.click("#b"); await W(6000); }, ok: (r) => r.mails === 1 }),
];
