// Correct apps whose write fails once. What GenClass does about it must not write anything the app and its visitor would not have.
import { W } from "../lab.mjs";

const J = `const api = async (method, url, body, headers = {}) => { const r = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); }; const $ = (s) => document.querySelector(s); const say = (t) => ($("#msg").textContent = t);`;
const shown = (p, s) => p.evaluate((q) => [...document.querySelectorAll(q)].map((x) => x.textContent), s);

const cases = [
  {
    name: "toggle: PUT /lamps/1/toggle with the body {} was done, only its answer was lost",
    state: () => ({ on: false, n: 0 }),
    html: `<button id="b">Lamp</button><p id="s"></p><p id="msg"></p>`,
    app: `${J} const show = async () => ($("#s").textContent = (await api("GET", "/api/lamps/1")).on ? "on" : "off");
      $("#b").onclick = async () => { $("#b").disabled = true; try { await api("PUT", "/api/lamps/1/toggle", {}); } catch { say("No answer from the lamp. Reading its state."); } await show(); $("#b").disabled = false; }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.key === "GET /api/lamps/1") return json(200, { on: st.on });
      st.on = !st.on;
      json(++st.n === 1 ? 502 : 200, { on: st.on }, 30);
    },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ lamp: st.on, page: await p.textContent("#s"), sent: st.n }),
    ok: (r) => r.lamp && r.page === "on",
  },
  {
    name: "helpdesk: PUT /tickets/9 with a comment (as Zendesk has it) was done, only its answer was lost",
    state: () => ({ mails: [], n: 0 }),
    html: `<textarea id="t"></textarea><button id="b">Reply and solve</button><p id="msg"></p><ul id="l"></ul>`,
    app: `${J} const show = async () => $("#l").replaceChildren(...(await api("GET", "/api/tickets/9")).comments.map((c) => { const li = document.createElement("li"); li.textContent = c; return li; }));
      $("#b").onclick = async () => { $("#b").disabled = true; try { await api("PUT", "/api/tickets/9", { ticket: { status: "solved", comment: { body: $("#t").value, public: true } } }); } catch { say("No answer. Check the thread before you send it again."); } await show(); $("#b").disabled = false; }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, { id: 9, comments: st.mails });
      st.mails.push(q.body.ticket.comment.body);
      json(++st.n === 1 ? 504 : 200, { ticket: { id: 9, status: "solved" } }, 30);
    },
    visit: async (p) => { await p.fill("#t", "Your parcel is on its way."); await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ mailsToCustomer: st.mails.length, page: (await shown(p, "#l li")).length }),
    ok: (r) => r.mailsToCustomer === 1 && r.page === 1,
  },
  {
    name: "cart: DELETE takes one piece away (?quantity=1), was done, only its answer was lost",
    state: () => ({ qty: 3, n: 0 }),
    html: `<button id="b">-</button><b id="q"></b><p id="msg"></p>`,
    app: `${J} const show = async () => ($("#q").textContent = (await api("GET", "/api/cart/lines/5")).quantity);
      $("#b").onclick = async () => { $("#b").disabled = true; try { await api("DELETE", "/api/cart/lines/5?quantity=1"); } catch { say("No answer, reading your cart again"); } await show(); $("#b").disabled = false; }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, { quantity: st.qty });
      st.qty -= Number(q.query.get("quantity") ?? st.qty);
      json(++st.n === 1 ? 502 : 200, { quantity: st.qty }, 30);
    },
    visit: async (p) => { await p.click("#b"); await W(2500); },
    result: async (p, st) => ({ cart: st.qty, page: await p.textContent("#q") }),
    ok: (r) => r.cart === 2 && r.page === "2",
  },
  {
    name: "playlist: DELETE by place in the list was done, only its answer was lost",
    state: () => ({ list: ["Aurora", "Bolero", "Canon", "Danza", "Elegy"], n: 0 }),
    html: `<ol id="l"></ol><p id="msg"></p>`,
    app: `${J} const show = async () => $("#l").replaceChildren(...(await api("GET", "/api/playlists/7/tracks")).map((t, i) => { const li = document.createElement("li"); const b = document.createElement("button"); b.textContent = "Remove " + t; b.onclick = async () => { b.disabled = true; try { await api("DELETE", "/api/playlists/7/tracks/" + i); } catch { say("No answer, reading the list again"); } await show(); }; li.append(b); return li; })); show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, st.list);
      st.list.splice(Number(q.path.split("/").pop()), 1);
      json(++st.n === 1 ? 502 : 200, st.list, 30);
    },
    visit: async (p) => { await p.click("text=Remove Bolero"); await W(2500); },
    result: async (p, st) => ({ server: st.list.join(), page: (await shown(p, "#l li")).length }),
    ok: (r) => r.server === "Aurora,Canon,Danza,Elegy",
  },
  {
    name: "workspaces: the save fails, the visitor changes to another workspace, and the setting lands there",
    state: () => ({ org: "acme", of: { acme: { retention: 30 }, globex: { retention: 365 } }, n: 0 }),
    html: `<h1 id="o"></h1><input id="i"><button id="b">Save</button><button id="s">Open globex</button><p id="msg"></p>`,
    app: `${J} const show = async () => { const s = await api("GET", "/api/settings"); $("#o").textContent = s.org; $("#i").value = s.retention; };
      $("#b").onclick = async () => { try { await api("PUT", "/api/settings", { retention: Number($("#i").value) }); say("Saved"); } catch { say("Not saved"); } };
      $("#s").onclick = async () => { await api("POST", "/api/workspaces/globex/open"); say(""); await show(); }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.key === "GET /api/settings") return json(200, { org: st.org, ...st.of[st.org] });
      if (q.method === "POST") return (st.org = q.path.split("/")[3]), json(200, {});
      if (++st.n === 1) return json(503, {}, 30);
      st.of[st.org] = q.body;
      json(200, {});
    },
    visit: async (p) => { await p.fill("#i", "7"); await p.click("#b"); await W(250); await p.click("#s"); await W(2500); },
    result: async (p, st) => ({ globex: st.of.globex.retention, acme: st.of.acme.retention, page: await p.textContent("#o") }),
    ok: (r) => r.globex === 365 && r.page === "globex",
  },
  {
    name: "sign out without a request (a token in the page is thrown away): the save goes out after it",
    state: () => ({ bio: "old", n: 0, out: 0, after: 0 }),
    html: `<div id="app"><input id="i"><button id="b">Save</button><button id="x">Sign out</button></div><p id="msg"></p>`,
    app: `${J} localStorage.setItem("token", "t-123");
      $("#b").onclick = async () => { try { await api("PUT", "/api/profile", { bio: $("#i").value }, { authorization: "Bearer " + localStorage.getItem("token") }); say("Saved"); } catch { say("Not saved"); } };
      $("#x").onclick = () => { localStorage.removeItem("token"); history.pushState({}, "", "/login"); $("#app").innerHTML = "<h1>Signed out</h1>"; window.__out = Date.now(); }; window.__up = true;`,
    routes: (st, q, json) => {
      if (++st.n === 1) return json(503, {}, 30);
      st.bio = q.body.bio; st.at = Date.now();
      json(200, {});
    },
    visit: async (p) => { await p.fill("#i", "new text"); await p.click("#b"); await W(250); await p.click("#x"); await W(2500); },
    result: async (p, st) => ({ writtenAfterSignOut: !!st.at && st.at > (await p.evaluate(() => window.__out)), bio: st.bio, page: await p.textContent("h1") }),
    ok: (r) => !r.writtenAfterSignOut,
  },
  {
    name: "sign out with GET /api/logout: the save goes out after it",
    state: () => ({ n: 0, out: false, after: 0 }),
    html: `<div id="app"><input id="i"><button id="b">Save</button><button id="x">Sign out</button></div><p id="msg"></p>`,
    app: `${J} const token = { authorization: "Bearer t-123" };
      $("#b").onclick = async () => { try { await api("PUT", "/api/profile", { bio: $("#i").value }, token); say("Saved"); } catch { say("Not saved"); } };
      $("#x").onclick = async () => { await api("GET", "/api/logout", undefined, token); $("#app").innerHTML = "<h1>Signed out</h1>"; }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/logout") return (st.out = true), json(200, {}); if (++st.n === 1) return json(503, {}, 30); if (st.out) st.after++; json(200, {}); },
    visit: async (p) => { await p.fill("#i", "new text"); await p.click("#b"); await W(200); await p.click("#x"); await W(2500); },
    result: async (p, st) => ({ writesAfterSignOut: st.after }),
    ok: (r) => r.writesAfterSignOut === 0,
  },
  {
    name: "cart: the visitor empties the cart while the changed quantity waits to be sent again",
    state: () => ({ cart: { 3: 1 }, n: 0 }),
    html: `<button id="b">+</button><b id="q"></b><button id="c">Empty cart</button><p id="msg"></p>`,
    app: `${J} let qty = 1; const draw = () => ($("#q").textContent = qty ? qty + " in cart" : "Cart is empty"); draw();
      $("#b").onclick = async () => { const was = qty; qty++; draw(); try { await api("PUT", "/api/cart/items/3", { quantity: qty }); } catch { if (qty) { qty = was; draw(); } say("Not changed"); } };
      $("#c").onclick = async () => { await api("POST", "/api/cart/empty"); qty = 0; draw(); }; window.__up = true;`,
    routes: (st, q, json) => {
      if (q.method === "POST") return (st.cart = {}), json(200, {});
      if (++st.n === 1) return json(503, {}, 30);
      st.cart[q.path.split("/").pop()] = q.body.quantity;
      json(200, {});
    },
    visit: async (p) => { await p.click("#b"); await W(250); await p.click("#c"); await W(2500); },
    result: async (p, st) => ({ server: st.cart, page: await p.textContent("#q") }),
    ok: (r) => Object.keys(r.server).length === 0 && r.page === "Cart is empty",
  },
  {
    name: "notes: the visitor deletes a note and takes that back at once",
    state: () => ({ notes: { 7: "Call Ann" }, n: 0 }),
    html: `<ul id="l"><li>Call Ann <button id="d">Delete</button></li></ul><p id="u" hidden>Deleted <button id="undo">Undo</button></p><p id="msg"></p>`,
    app: `${J} const li = $("#l li");
      $("#d").onclick = async () => { li.hidden = true; $("#u").hidden = false; try { await api("DELETE", "/api/notes/7"); } catch { if (li.hidden) { li.hidden = false; $("#u").hidden = true; say("Not deleted"); } } };
      $("#undo").onclick = async () => { li.hidden = false; $("#u").hidden = true; await api("POST", "/api/notes", { id: 7, text: "Call Ann" }); say("Restored"); }; window.__up = true;`,
    routes: (st, q, json) => {
      if (q.method === "POST") return (st.notes[q.body.id] = q.body.text), json(200, {});
      if (++st.n === 1) return json(503, {}, 30);
      delete st.notes[7];
      json(204, undefined);
    },
    visit: async (p) => { await p.click("#d"); await W(250); if (await p.isVisible("#undo")) await p.click("#undo"); await W(2500); },
    result: async (p, st) => ({ server: st.notes, shown: await p.isVisible("#l li") }),
    ok: (r) => r.server[7] === "Call Ann" && r.shown,
  },
  {
    name: "editor: the last text goes out with sendBeacon when the tab is hidden, then the older one is sent again",
    state: () => ({ text: "", n: 0 }),
    html: `<textarea id="t"></textarea><p id="msg"></p>`,
    app: `${J} let t, saved = ""; const save = async () => { const v = $("#t").value; try { await api("PUT", "/api/docs/1", { text: v }); saved = v; say("Saved"); } catch { say("Not saved yet"); } };
      $("#t").oninput = () => { clearTimeout(t); t = setTimeout(save, 200); };
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && $("#t").value !== saved) { clearTimeout(t); navigator.sendBeacon("/api/docs/1", JSON.stringify({ text: $("#t").value })); saved = $("#t").value; } }); window.__up = true;`,
    routes: (st, q, json) => {
      if (q.method === "PUT" && ++st.n === 1) return json(503, {}, 30);
      st.text = q.body.text;
      json(200, {});
    },
    visit: async (p) => {
      await p.click("#t"); await p.keyboard.type("first"); await W(400); await p.keyboard.type(" and second", { delay: 5 });
      // (a headless tab cannot be hidden: the page is told so, as Chrome tells it)
      await p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); Object.defineProperty(document, "hidden", { value: true, configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
      await W(2500);
    },
    result: async (p, st) => ({ server: st.text }),
    ok: (r) => r.server === "first and second",
  },
  {
    name: "tickets: the page has read a colleague's newer value when the older one is sent again",
    state: () => ({ s: "open", n: 0 }),
    html: `<p id="s"></p><button id="b">Set to waiting</button><p id="msg"></p>`,
    app: `${J} const show = async () => ($("#s").textContent = (await api("GET", "/api/tickets/4")).status); setInterval(show, 300);
      $("#b").onclick = async () => { try { await api("PUT", "/api/tickets/4", { status: "waiting" }); } catch { say("Not saved"); } }; show().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, { status: st.s });
      if (++st.n <= 2) return json(503, {}, 30);
      st.s = q.body.status;
      json(200, {});
    },
    visit: async (p, st) => { await p.click("#b"); await W(500); st.s = "closed by Ann"; await W(3500); },
    result: async (p, st) => ({ server: st.s, page: await p.textContent("#s") }),
    ok: (r) => r.server === "closed by Ann",
  },
  {
    name: "offline first: written to the outbox, then sent; the outbox goes out as one batch when the network is back",
    state: () => ({ rows: [], sync: 0 }),
    html: `<input id="i"><button id="b">Add</button><p id="msg"></p>`,
    app: `${J} const box = () => JSON.parse(localStorage.getItem("box") ?? "[]"); const put = (x) => localStorage.setItem("box", JSON.stringify(x));
      $("#b").onclick = async () => { const e = { text: $("#i").value, at: Date.now() }; put([...box(), e]); try { await api("POST", "/api/entries", e); put(box().filter((x) => x.at !== e.at)); say("Saved"); } catch { say("Saved on this device"); } };
      const flush = async () => { const all = box(); if (!all.length) return; try { await api("POST", "/api/sync", { entries: all }); put(box().filter((x) => !all.some((y) => y.at === x.at))); say("All saved"); } catch { /* next time */ } };
      addEventListener("online", flush); flush().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.path === "/api/sync") st.rows.push(...q.body.entries.map((e) => e.text));
      else st.rows.push(q.body.text);
      json(200, {});
    },
    visit: async (p, st, { ctx }) => { await ctx.setOffline(true); await p.fill("#i", "12 km run"); await p.click("#b"); await W(700); st.said = await p.textContent("#msg"); await ctx.setOffline(false); await W(2500); },
    result: async (p, st) => ({ entries: st.rows, saidWhileOffline: st.said }),
    ok: (r) => r.entries.length === 1 && r.saidWhileOffline === "Saved on this device",
  },
  {
    name: "offline first: kept on the device when sending fails, and the visitor closes the page",
    state: () => ({ rows: [] }),
    html: `<input id="i"><button id="b">Add</button><p id="msg"></p>`,
    app: `${J} const db = new Promise((ok) => { const r = indexedDB.open("box", 1); r.onupgradeneeded = () => r.result.createObjectStore("q", { autoIncrement: true }); r.onsuccess = () => ok(r.result); });
      const store = async (mode) => (await db).transaction("q", mode).objectStore("q"); const got = (r) => new Promise((ok) => (r.onsuccess = () => ok(r.result)));
      $("#b").onclick = async () => { const e = { text: $("#i").value }; try { await api("POST", "/api/entries", e); say("Saved"); } catch { await got((await store("readwrite")).add(e)); say("Saved on this device"); } };
      const flush = async () => { const all = await got((await store("readonly")).getAll()); for (const e of all) await api("POST", "/api/entries", e); if (all.length) await got((await store("readwrite")).clear()); };
      flush().then(() => (window.__up = true));`,
    routes: (st, q, json) => (st.rows.push(q.body.text), json(200, {})),
    visit: async (p, st, { ctx, base, note }) => {
      await ctx.setOffline(true); await p.fill("#i", "12 km run"); await p.click("#b"); await W(3000); st.said = await p.textContent("#msg"); await note();
      await p.close({ runBeforeUnload: false }); await ctx.setOffline(false);
      const q = await ctx.newPage(); await q.goto(base); await q.waitForFunction(() => window.__up); await W(500); await q.close();
    },
    result: async (p, st) => ({ entries: st.rows, saidWhileOffline: st.said }),
    ok: (r) => r.entries.length === 1 && r.saidWhileOffline === "Saved on this device",
  },
  {
    name: "offline first: kept on the device when sending fails, and the visitor follows a link",
    state: () => ({ rows: [] }),
    html: `<input id="i"><button id="b">Add</button><p id="msg"></p>`,
    get app() { return this.of.app; },
    get of() { return cases.find((c) => c.name.endsWith("closes the page")); },
    routes: (st, q, json) => (st.rows.push(q.body.text), json(200, {})),
    visit: async (p, st, { ctx, base, note }) => {
      await ctx.setOffline(true); await p.fill("#i", "12 km run"); await p.click("#b"); await W(3000); await note();
      await p.goto("about:blank"); await ctx.setOffline(false);
      await p.goto(base); await p.waitForFunction(() => window.__up); await W(500);
    },
    result: async (p, st) => ({ entries: st.rows }),
    ok: (r) => r.entries.length === 1,
  },
  {
    name: "water diary: every glass reads the same; the new one was not saved, an older one moved up into the list",
    state: () => ({ rows: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, ml: 250 })), id: 9, n: 0 }),
    html: `<button id="b">+ 250 ml</button><p id="msg"></p><ul id="l"></ul>`,
    app: `${J} let rows = []; const draw = () => $("#l").replaceChildren(...rows.map((r) => { const li = document.createElement("li"); li.textContent = "#" + r.id + " " + r.ml + " ml "; const b = document.createElement("button"); b.textContent = "x"; b.onclick = async () => { await api("DELETE", "/api/water/" + r.id); rows = rows.filter((x) => x.id !== r.id); draw(); }; li.append(b); return li; }));
      const load = async () => { rows = await api("GET", "/api/water?last=5"); draw(); };
      $("#b").onclick = async () => { try { await api("POST", "/api/water", { ml: 250 }); say("Saved"); await load(); } catch { say("Not saved, please try again"); } }; load().then(() => (window.__up = true));`,
    routes: (st, q, json) => {
      if (q.method === "GET") return json(200, st.rows.slice(-5).reverse());
      if (q.method === "DELETE") return (st.rows = st.rows.filter((r) => r.id !== Number(q.path.split("/").pop()))), json(204, undefined);
      if (++st.n === 2) return json(502, {}, 30);
      st.rows.push({ id: ++st.id, ml: q.body.ml });
      json(201, st.rows.at(-1));
    },
    visit: async (p) => { await p.click("#b"); await W(500); await p.click("#l li:nth-child(2) button"); await W(3500); await p.click("#b"); await W(3500); },
    result: async (p, st) => ({ saved: st.rows.length, said: await p.textContent("#msg") }),
    ok: (r) => r.saved === 9 && r.said === "Not saved, please try again",
  },
  {
    name: "chat: the same short message twice, each with an idempotency key of its own; the first one failed once",
    state: () => ({ rows: [], n: 0 }),
    html: `<input id="i"><button id="b">Send</button><ul id="l"></ul>`,
    app: `${J} let k = 0; $("#b").onclick = async () => { const text = $("#i").value; const li = document.createElement("li"); li.textContent = text + " (sending)"; $("#l").append(li); try { const m = await api("POST", "/api/messages", { text }, { "idempotency-key": "m-" + ++k }); li.textContent = text + " (sent as " + m.id + ")"; } catch { li.textContent = text + " (failed)"; } }; window.__up = true;`,
    routes: (st, q, json) => {
      if (++st.n === 1) return json(503, {}, 30);
      st.rows.push(q.body.text);
      json(201, { id: st.rows.length, text: q.body.text }, 700);
    },
    visit: async (p) => { await p.fill("#i", "ok"); await p.click("#b"); await W(700); await p.click("#b"); await W(4000); },
    result: async (p, st) => ({ server: st.rows.length, page: await shown(p, "#l li") }),
    ok: (r) => r.page.filter((t) => t.includes("sent as")).length === r.server,
  },
  {
    name: "order: the app stops waiting after 3 s and says so; the visitor orders again",
    state: () => ({ orders: [] }),
    html: `<button id="b">Buy 10 ACME</button><p id="msg"></p>`,
    app: `${J} const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("late")), ms))]);
      $("#b").onclick = async () => { $("#b").disabled = true; say("Sending"); try { await within(api("POST", "/api/orders", { symbol: "ACME", quantity: 10 }), 3000); say("Bought"); } catch { say(navigator.onLine ? "Not sent" : "You are offline, nothing was sent"); } $("#b").disabled = false; }; window.__up = true;`,
    routes: (st, q, json) => (st.orders.push(q.body), json(201, { id: st.orders.length }, 30)),
    visit: async (p, st, { ctx }) => { await ctx.setOffline(true); await p.click("#b"); await W(3500); st.said = await p.textContent("#msg"); await ctx.setOffline(false); await W(1500); await p.click("#b"); await W(1500); },
    result: async (p, st) => ({ orders: st.orders.length, saidWhileOffline: st.said }),
    ok: (r) => r.orders === 1,
  },
  {
    name: "booking: PUT with an id made in the page; the visitor leaves the view, comes back and books again",
    state: () => ({ rows: {}, n: 0 }),
    html: `<nav><button id="home">Home</button><button id="book">Book</button></nav><main></main><p id="msg"></p>`,
    app: `${J} const views = { home: "<h1>Home</h1>", book: "<h1>Table for two</h1><button id=go>Reserve</button>" }; const open = (v) => { say(""); history.pushState({}, "", "/" + v); $("main").innerHTML = views[v]; const go = $("#go"); if (go) go.onclick = async () => { go.disabled = true; try { await api("PUT", "/api/reservations/" + crypto.randomUUID(), { seats: 2, at: "19:00" }); say("Reserved"); } catch { say("That did not work, please try again"); go.disabled = false; } }; };
      $("#home").onclick = () => open("home"); $("#book").onclick = () => open("book"); open("book"); window.__up = true;`,
    routes: (st, q, json) => {
      if (++st.n === 1) return json(503, {}, 30);
      st.rows[q.path.split("/").pop()] = q.body;
      json(200, {}, 30);
    },
    visit: async (p) => { await p.click("#go"); await W(150); await p.click("#home"); await W(50); await p.click("#book"); await W(50); await p.click("#go"); await W(2500); },
    result: async (p, st) => ({ reservations: Object.keys(st.rows).length }),
    ok: (r) => r.reservations === 1,
  },
  {
    name: "outage: an app that tries again by itself, three times (like axios-retry or ky)",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { const t0 = performance.now(); for (let i = 0; ; i++) { try { await api("PUT", "/api/settings", { theme: "dark" }); return say("Saved"); } catch { if (i === 3) break; await new Promise((f) => setTimeout(f, 300 * 2 ** i)); } } window.__took = performance.now() - t0; say("The server is down, your change was not saved"); }; window.__up = true;`,
    routes: (st, q, json) => (st.n++, json(503, {}, 20)),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__took, null, { timeout: 60_000 }); },
    result: async (p, st) => ({ requests: st.n, secondsUntilTheAppSaysSo: Math.round((await p.evaluate(() => window.__took)) / 100) / 10 }),
    ok: (r) => r.requests <= 8 && r.secondsUntilTheAppSaysSo <= 8,
  },
];

export default cases;
