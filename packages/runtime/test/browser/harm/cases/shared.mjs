// Correct apps in which two presses share the answer to a write, and what follows from it is meant (or is heard wrong).
import { W } from "../lab.mjs";

const J = `const $ = (s) => document.querySelector(s); const api = async (method, url, body, more) => { const r = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" }, ...more }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); };`;
const hex = `const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");`;
const idb = `const idb = () => new Promise((f) => { const r = indexedDB.open("x"); r.onsuccess = r.onerror = () => f(); });`;
const twice = (sel, gap = 70, after = 3500) => async (p) => { await W(300); const b = await p.locator(sel).boundingBox(); await p.mouse.move(b.x + 5, b.y + 5); await p.mouse.down(); await p.mouse.up(); await W(gap); await p.mouse.down(); await p.mouse.up(); await W(after); };
const coalesce = { request: ["coalesce"] };

export default [
  {
    name: "parts: a file in three parts, each told by its digest, after two presses", take: coalesce,
    html: `<button id="b">Upload</button><p id="m"></p>`, state: () => ({ ups: 0, parts: [] }),
    app: `${J} ${hex} const file = new File(["one", "two", "six"].map((x) => x.repeat(1_000_000)), "film.mp4"); const MB3 = 3_000_000;
      $("#b").onclick = async () => { try { const { id } = await api("POST", "/api/uploads", { name: "film.mp4" });
        const parts = await Promise.all([0, 1, 2].map(async (i) => crypto.subtle.digest("SHA-256", await file.slice(i * MB3, (i + 1) * MB3).arrayBuffer())));
        await Promise.all(parts.map((d) => api("POST", "/api/uploads/" + id + "/parts", { sha256: hex(d) })));
        $("#m").textContent = "Uploaded"; } catch { $("#m").textContent ||= "Failed"; } }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/uploads" ? json(201, { id: 9 }, 400) : (st.parts.push(q.body.sha256), json(201, { ok: 1 }, 150))),
    visit: twice("#b"),
    result: async (p, st) => ({ parts: new Set(st.parts).size, page: await p.textContent("#m") }), ok: (r) => r.parts === 3,
  },
  {
    name: "rows: one press adds three rows from IndexedDB, a minute after a double click on another button", take: coalesce,
    html: `<button id="s">Send invite</button><button id="b">Add three rows</button><p id="m"></p>`, state: () => ({ invites: 0, rows: 0 }),
    app: `${J} ${idb} $("#s").onclick = () => api("POST", "/api/invites", { to: 7 }).then(() => ($("#m").textContent = "Invited"), () => 0);
      $("#b").onclick = async () => { await idb(); const r = await Promise.all([1, 2, 3].map(() => api("POST", "/api/rows", { id: crypto.randomUUID() }))); $("#m").textContent = "Rows " + r.map((x) => x.n).sort().join(); }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/invites" ? (st.invites++ ? json(409, {}, 400) : json(201, { ok: 1 }, 400)) : json(201, { n: ++st.rows }, 150)),
    visit: async (p) => { await twice("#s", 70, 4000)(p); await p.locator("#b").click(); await W(1500); },
    result: async (p, st) => ({ rows: st.rows, page: await p.textContent("#m") }), ok: (r) => r.rows === 3 && r.page === "Rows 1,2,3",
  },
  ...["fetch", "XMLHttpRequest"].map((how) => ({
    name: `cancel: two presses, two cards, one of them is cancelled (${how})`, take: coalesce, apart: true,
    html: `<button id="b">Upload notes.txt</button><ul id="l"></ul>`, state: () => ({ saved: 0 }),
    app: `${J} const put = (url, body, c) => ${how === "fetch" ? `api("POST", url, body, { signal: c.signal })` : `new Promise((yes, no) => { const x = new XMLHttpRequest(); x.open("POST", url); x.onload = () => (x.status < 300 ? yes() : no(new Error("HTTP"))); x.onerror = () => no(new Error("network")); x.onabort = () => no(new DOMException("", "AbortError")); c.signal.addEventListener("abort", () => x.abort()); x.send(JSON.stringify(body)); })`};
      $("#b").onclick = async () => { const c = new AbortController(); const li = document.createElement("li"); li.innerHTML = "<b>Uploading</b> <button>Cancel</button>"; li.lastChild.onclick = () => c.abort(); $("#l").append(li);
        try { const { id } = await api("POST", "/api/files", { name: "notes.txt" }); await put("/api/files/" + id + "/content", { text: "Hi" }, c); li.firstChild.textContent = "Done"; } catch (e) { li.firstChild.textContent = e.name === "AbortError" ? "Cancelled" : "Failed"; } }; window.__up = true;`,
    routes: (st, q, json, { res }) => { if (q.path === "/api/files") return json(201, { id: 9 }, 400); let gone = false; res.on("close", () => (gone ||= !res.writableEnded)); setTimeout(() => { if (!gone) st.saved++, json(200, { ok: 1 }); }, 2500); },
    visit: async (p) => { await twice("#b", 70, 1200)(p); await p.locator("#l li button").first().click(); await W(4000); },
    result: async (p, st) => ({ saved: st.saved, cards: await p.locator("#l b").allTextContents() }), ok: (r) => r.saved === 1 && r.cards.join() === "Cancelled,Done",
  })),
  ...[["204, no body", (json) => json(204, undefined, 200)], ["200 with JSON", (json) => json(200, { ok: 1 }, 200)]].map(([what, reply]) => ({
    name: `tool: XMLHttpRequest with responseType json, the step answers ${what}`, take: coalesce,
    html: `<button id="b">Check out</button><p id="m"></p>`, state: () => ({ loans: 0, outs: 0 }),
    app: `const $ = (s) => document.querySelector(s); const x = (u, b, f) => { const r = new XMLHttpRequest(); r.open("POST", u); r.responseType = "json"; r.onload = () => f(r); r.send(b); }; $("#b").onclick = () => x("/api/checkouts", '{"tool":7}', (r) => (r.status < 300 ? x("/api/tools/7/out", "", (o) => ($("#m").textContent = "Out " + o.status)) : ($("#m").textContent ||= "Taken"))); window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/checkouts" ? (st.loans++ ? json(409, { error: "taken" }, 1000) : json(201, { id: 9 }, 900)) : (st.outs++, reply(json))),
    visit: twice("#b"),
    result: async (p, st) => ({ outs: st.outs, page: await p.textContent("#m") }), ok: (r) => r.outs === 1 && r.page.startsWith("Out"),
  })),
  {
    name: "queue: the next post to approve, its id stands in the page (rendered on the server)", take: coalesce, apart: true,
    html: `<button id="b">Approve</button><ul id="q"><li data-id="3f1c2a44-9b1d-4c5e-8f00-0a1b2c3d4e5f">One</li><li data-id="7d9e8b11-2c3d-4e5f-9a1b-5f4e3d2c1b0a">Two</li><li data-id="b28e0c55-66aa-4e01-92cc-0d1e2f3a4b5c">Three</li></ul>`, state: () => ({ done: [] }),
    app: `${J} $("#b").onclick = async () => { const li = $("#q li:not([hidden])"); if (!li) return; li.hidden = true; await api("POST", "/api/reviews", { for: "queue" }); await api("POST", "/api/approved", { post: li.dataset.id }); }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/reviews" ? json(200, { ok: 1 }, 400) : (st.done.push(q.body.post.slice(0, 4)), json(200, { ok: 1 }, 100))),
    visit: twice("#b", 150),
    result: async (p, st) => ({ done: st.done, left: await p.locator("#q li:visible").count() }), ok: (r) => r.done.length + r.left === 3,
  },
  {
    name: "stop: two presses, two answers that stream, the second one is stopped", take: coalesce, apart: true,
    html: `<button id="b">Generate</button><ul id="l"></ul>`, state: () => ({ open: 0 }),
    app: `${J} $("#b").onclick = async () => { const c = new AbortController(); const li = document.createElement("li"); li.innerHTML = "<b></b> <i>writing</i> <button>Stop</button>"; li.lastChild.onclick = () => c.abort(); $("#l").append(li);
        try { const { id } = await api("POST", "/api/drafts", { about: "spring" }); const r = await fetch("/api/drafts/" + id + "/write", { method: "POST", signal: c.signal }); const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
          for (;;) { const { done, value } = await reader.read(); if (done) break; li.firstChild.textContent += value; } li.children[1].textContent = "done"; } catch (e) { li.children[1].textContent = e.name === "AbortError" ? "stopped" : "failed"; } }; window.__up = true;`,
    routes: (st, q, json, { res }) => { if (q.path === "/api/drafts") return json(201, { id: 9 }, 400); res.writeHead(200, { "content-type": "text/plain" }); let n = 0; const t = setInterval(() => (n++ < 20 ? res.write("x") : (clearInterval(t), res.end())), 150); res.on("close", () => clearInterval(t)); },
    visit: async (p) => { await twice("#b", 70, 1500)(p); await p.locator("#l li button").nth(1).click(); await W(4000); },
    result: async (p) => ({ said: await p.locator("#l i").allTextContents(), length: (await p.locator("#l b").allTextContents()).map((x) => x.length) }), ok: (r) => r.said.join() === "done,stopped" && r.length[1] < 20,
  },
  ...[["paused", `rt.pause()`], ["set to observe", `rt.setMode("observe")`], ["destroyed", `rt.destroy()`]].flatMap(([what, how]) => ["XMLHttpRequest", "fetch"].map((by) => ({
    name: `off: GenClass is ${what} while the second caller waits (${by})`, take: coalesce,
    html: `<button id="b">Check out</button><p id="m"></p>`, state: () => ({ loans: 0, outs: 0 }),
    app: `const $ = (s) => document.querySelector(s); const x = ${by === "fetch" ? `(u, b, f) => fetch(u, { method: "POST", body: b }).then(f)` : `(u, b, f) => { const r = new XMLHttpRequest(); r.open("POST", u); r.onload = () => f(r); r.send(b); }`}; $("#b").onclick = () => x("/api/checkouts", '{"tool":7}', (r) => (r.status < 300 ? x("/api/tools/7/out", "", (o) => ($("#m").textContent = "Out " + o.status)) : ($("#m").textContent ||= "Taken"))); window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/checkouts" ? (st.loans++ ? json(409, { error: "taken" }, 1000) : json(201, { id: 9 }, 900)) : (st.outs++, json(200, { ok: 1 }, 2000))),
    visit: async (p) => { await twice("#b", 70, 1500)(p); await p.evaluate((x) => { const rt = window.__rt; if (rt) eval(x); }, how); await W(3000); },
    result: async (p, st) => ({ outs: st.outs, page: await p.textContent("#m") }), ok: (r) => r.outs === 1 && r.page.startsWith("Out"),
  }))),
  {
    name: "queue: the next post of a list that was read with XMLHttpRequest (axios)", take: coalesce, apart: true,
    html: `<button id="b">Approve</button>`, state: () => ({ done: [] }),
    app: `const x = (method, url, body) => new Promise((yes, no) => { const r = new XMLHttpRequest(); r.open(method, url); r.onload = () => (r.status < 300 ? yes(JSON.parse(r.responseText)) : no(new Error("HTTP " + r.status))); r.onerror = () => no(new Error("network")); r.send(body && JSON.stringify(body)); });
      let list = []; x("GET", "/api/queue").then((l) => { list = l; window.__up = true; }); document.querySelector("#b").onclick = async () => { const next = list.shift(); if (!next) return; await x("POST", "/api/reviews", { for: "queue" }); await x("POST", "/api/approved", { post: next.id }); };`,
    routes: (st, q, json) => (q.path === "/api/queue" ? json(200, [{ id: "3f1c2a44-9b1d-4c5e-8f00-0a1b2c3d4e5f" }, { id: "7d9e8b11-2c3d-4e5f-9a1b-5f4e3d2c1b0a" }], 50) : q.path === "/api/reviews" ? json(200, { ok: 1 }, 400) : (st.done.push(q.body.post.slice(0, 4)), json(200, { ok: 1 }, 100))),
    visit: twice("#b", 150),
    result: async (p, st) => ({ done: st.done }), ok: (r) => r.done.length === 2,
  },
  {
    name: "queue: the next entry of a list that was read, its id is the time it was made", take: coalesce, apart: true,
    html: `<button id="b">Approve</button><ul id="q"></ul>`, state: () => ({ done: [] }),
    app: `${J} let list = []; api("GET", "/api/queue").then((x) => { list = x; window.__up = true; }); $("#b").onclick = async () => { const next = list.shift(); if (!next) return; await api("POST", "/api/reviews", { for: "queue" }); await api("POST", "/api/approved", { entry: next.id }); };`,
    routes: (st, q, json) => (q.path === "/api/queue" ? json(200, [{ id: 1766700000123 }, { id: 1766700000456 }, { id: 1766700000789 }], 50) : q.path === "/api/reviews" ? json(200, { ok: 1 }, 400) : (st.done.push(q.body.entry), json(200, { ok: 1 }, 100))),
    visit: twice("#b", 150),
    result: async (p, st) => ({ done: st.done }), ok: (r) => r.done.length === 2,
  },
  {
    name: "refresh: each press renews the pass first (Django: /api/token/refresh/) and adds one", take: coalesce,
    html: `<button id="b">More</button><b id="n">0</b>`, state: () => ({ n: 0 }),
    app: `${J} $("#b").onclick = async () => { await api("POST", "/api/token/refresh/", { refresh: "r1" }); await api("POST", "/api/cart/lamp", { add: 1 }); $("#n").textContent = +$("#n").textContent + 1; }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/cart/lamp" ? ((st.n += q.body.add), json(200, { ok: 1 }, 100)) : json(200, { access: "k1" }, 400)),
    visit: twice("#b", 150),
    result: async (p, st) => ({ shown: await p.textContent("#n"), server: st.n }), ok: (r) => r.shown === "2" && r.server === 2,
  },
  {
    name: "import: 200 rows with ids of their own, after 4 MB of lists were read: fetch() returns at once", take: coalesce,
    html: `<button id="b">Import</button><p id="m"></p>`, state: () => ({ n: 0 }),
    app: `${J} let most = 0; Promise.all(Array.from({ length: 40 }, (_, i) => api("GET", "/api/list/" + i))).then(() => (window.__up = true)); $("#b").onclick = async () => { await api("POST", "/api/imports", { from: "csv" }); const rows = Array.from({ length: 200 }, (_, n) => ({ id: crypto.randomUUID(), n })); const t = performance.now(); const r = api("POST", "/api/rows", { rows }); most = Math.max(most, Math.round(performance.now() - t)); await r; $("#m").textContent = most; }; window.__log = [];`,
    routes: (st, q, json) => (q.method === "GET" ? json(200, Array.from({ length: 2500 }, () => crypto.randomUUID()), 10) : json(200, { ok: 1 }, 400)),
    visit: twice("#b", 70, 8000),
    result: async (p) => ({ ms: +(await p.textContent("#m")) }), ok: (r) => r.ms < 100,
  },
  // A login that ran out, renewed by each part of the page that was refused. The pass that comes back is good for one call.
  ...["fetch", "XMLHttpRequest", "fetch, form"].flatMap((how) => ["token", "cookie"].map((kept) => ({
    name: `renewal: two parts are refused at once, each needs a pass of its own; the ${kept} they renew with stays good (${how})`, take: coalesce,
    html: `<button id="b">Open</button><p id="m">Signed in</p>`, state: () => ({ n: 0, passes: new Set() }),
    app: `const $ = (s) => document.querySelector(s); const T = "rt_9f8c2e91b7d40a6e35";
      const call = (method, url, body, type = "application/json", pass = "") => ${how === "XMLHttpRequest" ? `new Promise((yes, no) => { const x = new XMLHttpRequest(); x.open(method, url); x.setRequestHeader("content-type", type); x.setRequestHeader("authorization", pass); x.onload = () => yes({ status: x.status, body: JSON.parse(x.responseText) }); x.onerror = no; x.send(body); })` : `fetch(url, { method, body, headers: { "content-type": type, authorization: pass } }).then(async (r) => ({ status: r.status, body: await r.json() }))`};
      const renew = () => ${kept === "cookie" ? `call("POST", "/api/session/renew")` : how === "fetch, form" ? `call("POST", "/api/oauth/token", new URLSearchParams({ grant_type: "refresh_token", refresh_token: T }), "application/x-www-form-urlencoded")` : `call("POST", "/api/session/renew", JSON.stringify({ refreshToken: T }))`};
      const load = async (url) => { let r = await call("GET", url); if (r.status === 401) { const { body } = await renew(); r = await call("GET", url, undefined, undefined, body.accessToken); } if (r.status === 401) { $("#m").textContent = "Signed out"; throw new Error("signed out"); } };
      $("#b").onclick = () => Promise.all([load("/api/me"), load("/api/bills")]).then(() => ($("#m").textContent += " ok"), () => 0); window.__up = true;`,
    routes: (st, q, json) => { if (/renew|oauth/.test(q.path)) { const pass = "at_" + ++st.n; st.passes.add(pass); return json(200, { accessToken: pass, ...(kept === "token" && { refreshToken: "rt_9f8c2e91b7d40a6e35" }) }, 250); } return st.passes.delete(q.headers.authorization) ? json(200, { ok: 1 }, 60) : json(401, {}, 60); },
    visit: async (p) => { for (let i = 0; i < 3; i++) { await W(300); await p.locator("#b").click(); await W(1500); } },
    result: async (p, st) => ({ page: await p.textContent("#m"), renewed: st.n }), ok: (r) => r.page === "Signed in ok ok ok" && r.renewed === 6,
  }))),
];
