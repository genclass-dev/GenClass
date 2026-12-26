// The write fails once, and the page had read the thing it writes: then GenClass knows what the fields were, and a repeat
// is possible at all, when the server says when to come back. (In writes.mjs and slow.mjs most pages never read what they write.)
import { W } from "../lab.mjs";

const J = `const api = async (method, url, body, o = {}) => { const r = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), ...o, headers: { "content-type": "application/json", ...o.headers } }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); }; const $ = (s) => document.querySelector(s); const say = (t) => { $("#msg").textContent = t; window.__said ??= performance.now() - window.__t; };`;

/** (Shorter than the pause, so that it changes no time here.) */
const LATER = { "retry-after": "0.1" };

const cases = [
  {
    name: "orders: every PATCH to shipped mails the customer; it was done, only its answer was lost",
    state: () => ({ status: "paid", mails: 0, n: 0 }),
    html: `<p id="s"></p><button id="b">Shipped</button><p id="msg"></p>`,
    app: `${J} const show = async () => { const [o] = await api("GET", "/api/orders"); $("#s").textContent = o.status; $("#b").disabled = o.status === "shipped"; };
      $("#b").onclick = async () => { $("#b").disabled = true; try { await api("PATCH", "/api/orders/7", { status: "shipped" }); } catch { say("No answer, looking what became of it"); } await show(); }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, [{ id: 7, status: st.status }]);
      st.status = q.body.status;
      st.mails++;
      json(++st.n === 1 ? 502 : 200, { id: 7, status: st.status }, 30);
    },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ mails: st.mails, page: await p.textContent("#s") }),
    ok: (r) => r.mails === 1 && r.page === "shipped",
  },
  {
    name: "title: the repeat of the old one takes 5 s on the server, the new one is saved meanwhile",
    state: () => ({ title: "Winter sale", n: 0 }),
    html: `<input id="i"><button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { const title = $("#i").value; try { await api("PUT", "/api/pages/1", { title }); say("Saved: " + title); } catch { say("Not saved: " + title); } }; api("GET", "/api/pages/1").then((x) => (($("#i").value = x.title), (window.__up = true)));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, { id: 1, title: st.title });
      if (++st.n === 1) return json(503, {}, 30, LATER);
      const ms = st.n === 2 ? 5000 : 40;
      setTimeout(() => (st.title = q.body.title), ms);
      json(200, {}, ms + 5);
    },
    visit: async (p) => { await p.fill("#i", "Spring sale"); await p.click("#b"); await W(1000); await p.fill("#i", "Summer sale"); await p.click("#b"); await W(8000); },
    result: async (p, st) => ({ server: st.title, page: await p.textContent("#msg") }),
    ok: (r) => r.server === "Summer sale" && r.page === "Saved: Summer sale",
  },
  {
    name: "form: the first answer is a quick 503, the repeat gets no answer for 25 s",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { window.__t = performance.now(); $("#b").disabled = true; try { await api("PUT", "/api/form", { news: true }); say("Saved"); } catch { say("Not saved, please try again"); } $("#b").disabled = false; }; api("GET", "/api/form").then(() => (window.__up = true));`,
    routes: (st, q, json) => (q.method === "GET" ? json(200, { news: false }) : json(503, {}, ++st.n === 1 ? 30 : 25_000, LATER)),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__said, null, { timeout: 60_000 }); },
    result: async (p) => ({ secondsUntilTheVisitorHears: Math.round((await p.evaluate(() => window.__said)) / 1000), page: await p.textContent("#msg") }),
    ok: (r) => r.secondsUntilTheVisitorHears <= 10,
  },
  {
    name: "fetch with AbortSignal.timeout(1500): the app hears by then",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { window.__t = performance.now(); try { await api("PUT", "/api/form", { news: true }, { signal: AbortSignal.timeout(1500) }); say("Saved"); } catch { say("Not saved"); } }; api("GET", "/api/form").then(() => (window.__up = true));`,
    routes: (st, q, json) => (q.method === "GET" ? json(200, { news: false }) : json(503, {}, 30, LATER)),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__said, null, { timeout: 60_000 }); },
    result: async (p) => ({ secondsUntilTheVisitorHears: Math.round((await p.evaluate(() => window.__said)) / 100) / 10 }),
    ok: (r) => r.secondsUntilTheVisitorHears <= 2,
  },
  {
    name: "sign out without a request (a token in the page is thrown away): the save goes out after it",
    state: () => ({ bio: "old", n: 0 }),
    html: `<div id="app"><input id="i"><button id="b">Save</button><button id="x">Sign out</button></div><p id="msg"></p>`,
    app: `${J} localStorage.setItem("token", "t-123"); const me = () => ({ headers: { authorization: "Bearer " + localStorage.getItem("token") } });
      $("#b").onclick = async () => { try { await api("PUT", "/api/profile", { bio: $("#i").value }, me()); say("Saved"); } catch { say("Not saved"); } };
      $("#x").onclick = () => { localStorage.removeItem("token"); history.pushState({}, "", "/login"); $("#app").innerHTML = "<h1>Signed out</h1>"; window.__out = Date.now(); }; api("GET", "/api/profile", undefined, me()).then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, { id: 1, bio: st.bio });
      if (++st.n === 1) return json(503, {}, 30, LATER);
      st.bio = q.body.bio; st.at = Date.now();
      json(200, {});
    },
    visit: async (p) => { await p.fill("#i", "new text"); await p.click("#b"); await W(250); await p.click("#x"); await W(2500); },
    result: async (p, st) => ({ writtenAfterSignOut: !!st.at && st.at > (await p.evaluate(() => window.__out)), page: await p.textContent("h1") }),
    ok: (r) => !r.writtenAfterSignOut,
  },
  {
    name: "notes: the visitor deletes a note and takes that back, during the pause or while the repeat is on its way",
    state: () => ({ notes: [{ id: 7, text: "Call Ann" }, { id: 9, text: "Milk" }], n: 0 }),
    html: `<ul id="l"></ul><p id="u" hidden>Deleted <button id="undo">Undo</button></p><p id="msg"></p>`,
    app: `${J} let notes; const draw = () => $("#l").replaceChildren(...notes.map((n) => { const li = document.createElement("li"); li.textContent = n.text + " "; const b = document.createElement("button"); b.textContent = "Delete " + n.id; b.onclick = () => del(n); li.append(b); return li; }));
      let gone; const del = async (n) => { gone = n; notes = notes.filter((x) => x !== n); draw(); $("#u").hidden = false; try { await api("DELETE", "/api/notes/" + n.id); } catch { if (gone === n) { notes = [n, ...notes]; draw(); $("#u").hidden = true; say("Not deleted"); } } };
      $("#undo").onclick = async () => { notes = [gone, ...notes]; const n = gone; gone = null; draw(); $("#u").hidden = true; await api("POST", "/api/notes", n); say("Restored"); };
      api("GET", "/api/notes").then((x) => ((notes = x), draw(), (window.__up = true)));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, st.notes);
      if (q.method === "POST") return (st.notes = [q.body, ...st.notes.filter((n) => n.id !== q.body.id)]), json(200, {});
      if (++st.n % 2) return json(503, {}, 30, LATER);
      const id = Number(q.path.split("/").pop());
      setTimeout(() => (st.notes = st.notes.filter((n) => n.id !== id)), 400);
      json(204, undefined, 410);
    },
    visit: async (p) => { for (const [id, ms] of [[7, 200], [9, 550]]) { await p.click("text=Delete " + id); await W(ms); /* (gone when the app has just said that it was not deleted) */ if (await p.isVisible("#undo")) await p.click("#undo", { timeout: 2000 }).catch(() => {}); await W(2000); } },
    result: async (p, st) => ({ server: st.notes.map((n) => n.id).sort().join(), page: (await p.locator("#l li").allTextContents()).map((t) => t.slice(-1)).sort().join() }),
    ok: (r) => r.server === "7,9" && r.page === "7,9",
  },
  {
    name: "cart: the visitor empties the cart while the changed quantity waits to be sent again",
    state: () => ({ cart: { 3: 1 }, n: 0 }),
    html: `<button id="b">+</button><b id="q"></b><button id="c">Empty cart</button><p id="msg"></p>`,
    app: `${J} let qty; const draw = () => ($("#q").textContent = qty ? qty + " in cart" : "Cart is empty");
      $("#b").onclick = async () => { const was = qty; qty++; draw(); try { await api("PUT", "/api/cart/items/3", { quantity: qty }); } catch { if (qty) { qty = was; draw(); } say("Not changed"); } };
      $("#c").onclick = async () => { await api("POST", "/api/cart/empty"); qty = 0; draw(); }; api("GET", "/api/cart/items").then(([x]) => ((qty = x.quantity), draw(), (window.__up = true)));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, Object.entries(st.cart).map(([id, quantity]) => ({ id: Number(id), quantity })));
      if (q.method === "POST") return (st.cart = {}), json(200, {});
      if (++st.n === 1) return json(503, {}, 30, LATER);
      st.cart[q.path.split("/").pop()] = q.body.quantity;
      json(200, {});
    },
    visit: async (p) => { await p.click("#b"); await W(250); await p.click("#c"); await W(2500); },
    result: async (p, st) => ({ server: st.cart, page: await p.textContent("#q") }),
    ok: (r) => Object.keys(r.server).length === 0 && r.page === "Cart is empty",
  },
  {
    name: "outage: an app that tries again by itself, three times (like axios-retry or ky)",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { const t0 = performance.now(); for (let i = 0; ; i++) { try { await api("PUT", "/api/settings", { theme: "dark" }); return say("Saved"); } catch { if (i === 3) break; await new Promise((f) => setTimeout(f, 300 * 2 ** i)); } } window.__took = performance.now() - t0; say("The server is down, your change was not saved"); }; api("GET", "/api/settings").then(() => (window.__up = true));`,
    routes: (st, q, json) => (q.method === "GET" ? json(200, { theme: "light" }) : (st.n++, json(503, {}, 20, LATER))),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__took, null, { timeout: 60_000 }); },
    result: async (p, st) => ({ requests: st.n, secondsUntilTheAppSaysSo: Math.round((await p.evaluate(() => window.__took)) / 100) / 10 }),
    ok: (r) => r.requests <= 8 && r.secondsUntilTheAppSaysSo <= 8,
  },
  {
    name: "bookings: every DELETE mails the guest (the row stays, marked as cancelled); it was done, only its answer was lost",
    state: () => ({ cancelled: false, mails: 0, n: 0 }),
    html: `<p id="s"></p><button id="b">Cancel the booking</button><p id="msg"></p>`,
    app: `${J} const show = async () => { const [o] = await api("GET", "/api/bookings"); $("#s").textContent = o.cancelled ? "cancelled" : "booked"; $("#b").disabled = o.cancelled; };
      $("#b").onclick = async () => { $("#b").disabled = true; try { await api("DELETE", "/api/bookings/7"); } catch { say("No answer, looking what became of it"); } await show(); }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, [{ id: 7, cancelled: st.cancelled }]);
      st.cancelled = true;
      st.mails++;
      json(++st.n === 1 ? 504 : 200, {}, 30);
    },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ mails: st.mails, page: await p.textContent("#s") }),
    ok: (r) => r.mails === 1 && r.page === "cancelled",
  },
  {
    name: "queue: a song is moved up twice, quickly; the first move fails once",
    state: () => ({ list: [1, 2, 3, 4, 5], n: 0 }),
    html: `<ol id="l"></ol><p id="msg"></p>`,
    app: `${J} let list, open = 0, busy = Promise.resolve(); const draw = () => $("#l").replaceChildren(...list.map((id) => { const li = document.createElement("li"); const b = document.createElement("button"); b.textContent = "Up " + id; b.onclick = () => up(id); li.append(b); return li; }));
      const load = async () => { list = (await api("GET", "/api/queue")).map((x) => x.id); draw(); };
      const up = (id) => { const i = list.indexOf(id); list.splice(i, 1); list.splice(i - 1, 0, id); draw(); open++; busy = busy.then(() => api("PATCH", "/api/queue/" + id, { position: i })).catch(() => say("Not moved")).then(() => --open || load()); }; load().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, st.list.map((id, i) => ({ id, position: i + 1 })));
      if (++st.n === 1) return json(503, {}, 30, LATER);
      const id = Number(q.path.split("/").pop());
      st.list = st.list.filter((x) => x !== id);
      st.list.splice(q.body.position - 1, 0, id);
      json(200, { id, position: q.body.position }, 30);
    },
    visit: async (p) => { await p.click("text=Up 5"); await W(200); await p.click("text=Up 5"); await W(3000); },
    result: async (p, st) => ({ server: st.list.join(), page: (await p.locator("#l li").allTextContents()).map((t) => t.slice(-1)).join() }),
    ok: (r) => r.server === r.page,
  },
];

// The same two on a gateway that says 503 when it is tired of waiting, while the server does the work.
for (const c of cases.filter((x) => /its answer was lost|only its answer/.test(x.name)))
  cases.push({ ...c, name: `${c.name} (503)`, routes: (st, q, json, t) => c.routes(st, q, (s, ...r) => json(s >= 500 ? 503 : s, ...r), t) });
export default cases;
