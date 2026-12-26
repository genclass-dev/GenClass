// Correct apps that the sharing of login renewals, or the wait for it, could make worse (src/observe/renewal.ts). Each
// twice: on a fresh page, and on one that has been open for a while: a login did for some requests, one part renewed it
// on its own, and then it ran out for all of them. Only there may a second renewal wait for the first.
import { W } from "../lab.mjs";

const all = (warm) => {
const coalesce = { request: ["coalesce"] };
const $ = `const $ = (s) => document.querySelector(s); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (url, body, more = {}) => fetch(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...more.headers }, ...(more.signal ? { signal: more.signal } : {}) });`;
const R = "rt_9f8c2e91b7d40a6e35";
const click = (sel) => async (p) => { await W(300); await p.locator(sel).click(); await W(3500); };

/** Parts of a page that are refused, renew the login each, and ask again with the pass they got. */
const parts = (o) => ({
  take: coalesce, html: `<button id="b">Open</button><p id="m">Signed in</p><ul id="l"></ul>`,
  app: `${$} let T = "${R}", access = "at_0old5c1e77d2b9";
    const urls = ${JSON.stringify(o.urls ?? ["/api/me", "/api/bills"])};
    const limit = () => ${o.limit ? `AbortSignal.timeout(${o.limit})` : "undefined"};
    const renew = async () => { const r = await (${o.renew})(); if (r.status !== 200 && r.status !== 204) throw Object.assign(new Error("HTTP " + r.status), { out: r.status === 401 }); return r.status === 204 ? {} : r.json(); };
    const load = async (url) => { const get = (pass) => fetch(url, { headers: { authorization: pass } }); let r = await get(access); if (r.status === 401) { const got = await renew(); const { pass, next } = (${o.read ?? "(g) => ({ pass: g.accessToken, next: g.refreshToken })"})(got); if (next) T = next; r = await get((access = pass)); } if (r.status === 401) throw Object.assign(new Error("refused"), { out: true }); };
    const show = (url) => { const li = document.createElement("li"); $("#l").append(li); return load(url).then(() => (li.textContent = "ok"), (e) => { li.textContent = "Could not load: " + e.name; if (e.out) $("#m").textContent = "Signed out"; }); };
    $("#b").onclick = () => { $("#l").textContent = ""; return Promise.all(urls.map(show)); }; ${start}`,
  visit: click("#b"),
  result: async (p, st) => ({ page: await p.textContent("#m"), parts: await p.locator("#l li").allTextContents(), renewed: st.n, refusedRenewals: st.bad ?? 0 }),
  ok: (r) => r.page === "Signed in" && r.parts.length > 1 && r.parts.every((x) => x === "ok"),
});

/** A guest: who asks who he is hears 401, and the thing goes into the guest's cart. */
const guest = (token, csrf) => ({
  take: coalesce, apart: true,
  html: `<button id="b">Add lamp</button> <button id="o">Order</button> <a id="c" href="/api/checkout">Checkout</a><p id="n">0</p><p id="m"></p>`, state: () => ({ cart: 0, ordered: null, csrf: 0 }),
  app: `${$} let n = 0; const body = { sku: "lamp", quantity: 1, ${token}: "${csrf}" };
    $("#b").onclick = async () => { const me = await fetch("/api/me"); const r = me.status === 401 ? await post("/api/guest/cart", body) : await post("/api/cart", body); if (r.ok) $("#n").textContent = ++n; };
    $("#o").onclick = async () => { const r = await post("/api/guest/order", { ${token}: "${csrf}" }); $("#m").textContent = "Ordered " + (await r.json()).lamps; }; window.__up = true;`,
  routes: (st, q, json, { res }) => {
    if (q.path === "/api/me") return json(401, { error: "sign in" }, 60);
    if (q.path === "/api/guest/cart") { st.cart += q.body.quantity; return json(200, { lamps: st.cart, ...(token === "cartToken" ? {} : { [token]: `m${++st.csrf}Zk3v9QbX7w2Lr8Tn5Ha1` }) }, 900); }
    if (q.path === "/api/guest/order") { st.ordered = st.cart; return json(200, { lamps: st.cart }, 60); }
    if (q.path === "/api/checkout") { st.ordered = st.cart; res.writeHead(200, { "content-type": "text/html" }); return void res.end(`<h1>${st.cart} lamps</h1>`); }
  },
});
const twoPresses = async (p) => { await W(300); await p.locator("#b").click(); await W(250); await p.locator("#b").click(); };

const start = !warm ? "window.__up = true;" : `(async () => { for (const u of [urls[0], urls[0], urls[1]]) await load(u).catch(() => {}); await fetch("/api/expire", { method: "DELETE" }); await new Promise((r) => setTimeout(r, 400)); window.__up = true; })();`;
const expiring = (c) => (/\/api\/expire/.test(c.app) ? { ...c, name: "open for a while: " + c.name, routes: (st, q, json, ctx) => {
  if (q.path === "/api/expire") { st.dead = new Set(st.gone); st.warm = st.n; if (st.bad !== undefined) st.bad = 0; return json(200, {}, 5); }
  const a = q.headers.authorization; if (a && st.dead?.has(a) && !/renew|refresh|graphql/.test(q.path)) return json(401, {}, 60);
  if (a) (st.gone ??= new Set()).add(a); return c.routes(st, q, json, ctx); } } : c);

return [
  // --- writes that follow a 401 and renew nothing
  { name: "guest: a lamp twice into the guest's cart, the page has a masked CSRF token (Rails, Django, ASP.NET): old ones stay good", ...guest("authenticity_token", "m0Zk3v9QbX7w2Lr8Tn5Ha1"),
    visit: async (p) => { await twoPresses(p); await W(3000); }, result: async (p, st) => ({ shown: await p.textContent("#n"), cart: st.cart }), ok: (r) => r.shown === "2" && r.cart === 2 },
  { name: "guest: a lamp twice, then Order: the cart is known by a token that never changes", ...guest("cartToken", "c1f8c2e91b7d40a6e35"),
    visit: async (p) => { await twoPresses(p); await W(350); await p.locator("#o").click(); await W(3000); }, result: async (p, st) => ({ said: await p.textContent("#m"), cart: st.cart }), ok: (r) => r.said === "Ordered 2" && r.cart === 2 },
  { name: "guest: a lamp twice, then the link to the checkout page: the second one is still on its way", ...guest("cartToken", "c1f8c2e91b7d40a6e35"),
    visit: async (p) => { await twoPresses(p); await W(350); await p.locator("#c").click(); await W(2500); }, result: async (p, st) => ({ page: await p.textContent("h1").catch(() => ""), cart: st.cart }), ok: (r) => r.cart === 2 },

  // --- renewals: shared though the token is not used up
  { name: "renewal: the old pass goes with the token, only a new pass comes back; a pass opens one call (.NET)", ...parts({ renew: `() => post("/api/token/refresh", { accessToken: access, refreshToken: T })` }), state: () => ({ n: 0, passes: new Set() }),
    routes: (st, q, json) => { if (q.path === "/api/token/refresh") { const pass = `at_${++st.n}new5c1e77d2b9`; st.passes.add(pass); return json(200, { accessToken: pass }, 250); } return st.passes.delete(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60); } },
  { name: "renewal: the login is a cookie, the body has a masked CSRF token; a pass opens one call", ...parts({ renew: `() => post("/api/session/renew", { csrfToken: "m0Zk3v9QbX7w2Lr8Tn5Ha1" })` }), state: () => ({ n: 0, passes: new Set() }),
    routes: (st, q, json) => { if (q.path === "/api/session/renew") { const pass = `at_${++st.n}new5c1e77d2b9`; st.passes.add(pass); return json(200, { accessToken: pass, csrfToken: `m${st.n}Zk3v9QbX7w2Lr8Tn5Ha1` }, 250); } return st.passes.delete(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60); } },
  { name: "renewal: the token is changed each time and the old one is taken for 10 s more; a pass opens one call", ...parts({ renew: `() => post("/api/session/renew", { refreshToken: T })` }), state: () => ({ n: 0, passes: new Set() }),
    routes: (st, q, json) => { if (q.path === "/api/session/renew") { const pass = `at_${++st.n}new5c1e77d2b9`; st.passes.add(pass); return json(200, { accessToken: pass, refreshToken: `rt_${st.n}f8c2e91b7d40a6e35` }, 250); } return st.passes.delete(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60); } },

  // --- renewals: the server gives those that come at once one answer; the one that waited comes too late with a spent token
  ...[
    ["access.token and refresh.token (node-express-boilerplate)", `() => post("/v1".replace("/v1", "/api/v1") + "/auth/refresh-tokens", { refreshToken: T })`, `(g) => ({ pass: g.access.token, next: g.refresh.token })`, (a, r) => ({ access: { token: a, expires: "2026-12-26T09:00:00.000Z" }, refresh: { token: r, expires: "2027-01-26T09:00:00.000Z" } })],
    ["{ token } is asked with, { accessToken, refreshToken } comes back", `() => post("/api/v1/auth/refresh-tokens", { token: T })`, undefined, (a, r) => ({ accessToken: a, refreshToken: r })],
    ["the same names, with a profile and its rights: 20 KB", `() => post("/api/v1/auth/refresh-tokens", { refreshToken: T })`, undefined, (a, r) => ({ accessToken: a, refreshToken: r, user: { rights: Array.from({ length: 700 }, (_, i) => `orders.${i}.read-and-write`) } })],
    ["the same names, small (what the change is for)", `() => post("/api/v1/auth/refresh-tokens", { refreshToken: T })`, undefined, (a, r) => ({ accessToken: a, refreshToken: r })],
  ].flatMap(([what, renew, read, answer]) => [
    ["one answer for all that ask while it is made", (st, q, json) => { // (a map of renewals under way: token -> the pair that is made)
      const t = q.body.refreshToken ?? q.body.token; const f = st.flying.get(t);
      if (f) return json(200, f.pair, Math.max(0, f.till - Date.now()));
      if (t !== st.good) { st.bad++; st.over = true; return json(401, { message: "Please authenticate" }, 30); }
      const pair = answer(`at_${++st.n}new5c1e77d2b9`, `rt_${st.n}f8c2e91b7d40a6e35`); st.flying.set(t, { pair, till: Date.now() + 300 }); st.passes.add(`at_${st.n}new5c1e77d2b9`);
      setTimeout(() => { st.flying.delete(t); st.good = `rt_${st.n}f8c2e91b7d40a6e35`; }, 300); json(200, pair, 300); }],
    ["looked up, then its row is removed", (st, q, json) => { // (verifyToken, getUserById, refreshTokenDoc.remove(), generateAuthTokens)
      const t = q.body.refreshToken ?? q.body.token; if (!st.docs.has(t)) { st.bad++; st.over = true; return json(401, { message: "Please authenticate" }, 30); }
      setTimeout(() => { const n = ++st.n; st.docs.delete(t); st.docs.add(`rt_${n}f8c2e91b7d40a6e35`); st.passes.add(`at_${n}new5c1e77d2b9`); json(200, answer(`at_${n}new5c1e77d2b9`, `rt_${n}f8c2e91b7d40a6e35`), 60); }, 120); }],
  ].map(([how, server]) => ({
    name: `renewal: ${how}; ${what}`, ...parts({ renew, read }), state: () => ({ n: 0, bad: 0, over: false, good: R, docs: new Set([R]), flying: new Map(), passes: new Set() }),
    routes: (st, q, json) => (q.path.includes("refresh-tokens") ? server(st, q, json) : !st.over && st.passes.has(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60)),
  }))),

  // --- the wait
  ...[2, 5].map((n) => ({ name: `wait: ${n} parts, a renewal takes 1.4 s, the app gives each 2.5 s; the token stays good`, ...parts({ urls: Array.from({ length: n }, (_, i) => `/api/part/${i}`), limit: 2500, renew: `() => post("/api/session/renew", { refreshToken: T }, { signal: limit() })` }), state: () => ({ n: 0, passes: new Set() }),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(7000); },
    routes: (st, q, json) => { if (q.path === "/api/session/renew") { const pass = `at_${++st.n}new5c1e77d2b9`; st.passes.add(pass); return json(200, { accessToken: pass }, 1400); } return st.passes.has(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60); } })),
  { name: "wait: XMLHttpRequest with timeout 2500, a renewal takes 1.4 s; the token stays good", take: coalesce, html: `<button id="b">Open</button><ul id="l"></ul>`, state: () => ({ n: 0 }),
    app: `const $ = (s) => document.querySelector(s); const x = (method, url, body, pass) => new Promise((yes, no) => { const r = new XMLHttpRequest(); r.open(method, url); r.timeout = 2500; if (body) r.setRequestHeader("content-type", "application/json"); if (pass) r.setRequestHeader("authorization", pass); r.onload = () => yes(r); r.onerror = () => no(new Error("network")); r.ontimeout = () => no(new Error("timeout")); r.send(body); });
      const load = async (url) => { let r = await x("GET", url); if (r.status === 401) { const g = JSON.parse((await x("POST", "/api/session/renew", JSON.stringify({ refreshToken: "${R}" }))).responseText); r = await x("GET", url, undefined, g.accessToken); } if (r.status !== 200) throw new Error("refused"); };
      $("#b").onclick = () => ["/api/me", "/api/bills"].map(async (u) => { const li = document.createElement("li"); $("#l").append(li); try { await load(u); li.textContent = "ok"; } catch (e) { li.textContent = e.message; } }); window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/session/renew" ? json(200, { accessToken: `at_${++st.n}` }, 1400) : q.headers.authorization ? json(200, {}, 60) : json(401, {}, 60)),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(7000); }, result: async (p, st) => ({ parts: await p.locator("#l li").allTextContents(), renewed: st.n }), ok: (r) => r.parts.join() === "ok,ok" },
  { name: "wait: one of two renewals gets no answer (a machine that is going down), the app gives each 5 s", ...parts({ limit: 5000, renew: `() => post("/api/session/renew", { refreshToken: T }, { signal: limit() })` }), state: () => ({ n: 0 }),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(9500); },
    routes: (st, q, json) => { if (q.path === "/api/session/renew") return st.n++ === (st.warm ?? (warm ? -1 : 0)) ? undefined : json(200, { accessToken: `at_${st.n}new5c1e77d2b9` }, 200); return q.headers.authorization.includes("new") ? json(200, {}, 60) : json(401, {}, 60); },
    ok: (r) => r.parts.filter((x) => x === "ok").length === 1 },
  { name: "wait: the answer of a renewal streams on for 3 s after its first line; the app gives each 5 s", ...parts({ limit: 5000, renew: `() => post("/api/session/renew", { refreshToken: T }, { signal: limit() })` }), state: () => ({ n: 0 }),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(9500); },
    routes: (st, q, json, { res }) => { if (q.path === "/api/session/renew") { st.n++; res.writeHead(200, { "content-type": "application/json" }); res.write(`{"accessToken":"at_${st.n}new5c1e77d2b9"`); return void setTimeout(() => res.end("}"), 3000); } return q.headers.authorization.includes("new") ? json(200, {}, 60) : json(401, {}, 60); } },

  // ===== second round
  // --- the part that renews first is closed by the visitor while the other one waits for its answer
  ...["one answer for all that ask while it is made", "looked up, then its row is removed"].flatMap((how) => ["fetch", "XMLHttpRequest"].map((by) => ({
    name: `abort: the part that renews first is closed while the other waits; ${how} (${by})`, take: coalesce,
    limit: warm && by === "XMLHttpRequest" && how[0] === "l", // (an XMLHttpRequest does not say beforehand that it may be broken off)
    html: `<button id="b">Open</button> <button id="x">Close preview</button><p id="m">Signed in</p><ul id="l"></ul>`,
    state: () => ({ n: 0, bad: 0, over: false, good: R, docs: new Set([R]), flying: new Map(), passes: new Set() }),
    app: `const $ = (s) => document.querySelector(s); let T = "${R}", access = "at_0old5c1e77d2b9"; const off = { "/api/preview": new AbortController(), "/api/bills": new AbortController() };
      window.__late = []; addEventListener("unhandledrejection", (e) => __late.push(String(e.reason)));
      const call = (method, url, body, pass, signal) => ${by === "fetch" ? `fetch(url, { method, body, signal, headers: { "content-type": "application/json", authorization: pass ?? "" } }).then(async (r) => ({ status: r.status, body: await r.json() }))` : `new Promise((yes, no) => { const x = new XMLHttpRequest(); x.open(method, url); x.setRequestHeader("content-type", "application/json"); x.setRequestHeader("authorization", pass ?? ""); x.onload = () => yes({ status: x.status, body: JSON.parse(x.responseText) }); x.onerror = () => no(new Error("network")); x.onabort = () => no(new DOMException("closed", "AbortError")); signal.addEventListener("abort", () => x.abort()); x.send(body); })`};
      const load = async (url) => { const { signal } = off[url]; let r = await call("GET", url, undefined, access, signal); if (r.status === 401) { const g = await call("POST", "/api/session/renew", JSON.stringify({ refreshToken: T }), undefined, signal); if (g.status !== 200) throw Object.assign(new Error("refused"), { out: true }); T = g.body.refreshToken; access = g.body.accessToken; r = await call("GET", url, undefined, access, signal); } if (r.status !== 200) throw new Error("refused"); };
      const show = (url) => { const li = document.createElement("li"); $("#l").append(li); return load(url).then(() => (li.textContent = "ok"), (e) => { li.textContent = e.name === "AbortError" ? "closed" : "Could not load"; if (e.out) $("#m").textContent = "Signed out"; }); };
      $("#b").onclick = () => { show("/api/preview"); show("/api/bills"); }; $("#x").onclick = () => off["/api/preview"].abort(); const urls = ["/api/preview", "/api/bills"]; ${start}`,
    routes: (st, q, json) => {
      if (q.path !== "/api/session/renew") return !st.over && st.passes.has(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60);
      const t = q.body.refreshToken;
      if (how[0] === "o") {
        const f = st.flying.get(t); if (f) return json(200, f.pair, Math.max(0, f.till - Date.now()));
        if (t !== st.good) { st.bad++; st.over = true; return json(401, {}, 30); }
        const n = ++st.n, pair = { accessToken: `at_${n}new5c1e77d2b9`, refreshToken: `rt_${n}f8c2e91b7d40a6e35` }; st.flying.set(t, { pair, till: Date.now() + 700 }); st.passes.add(pair.accessToken);
        setTimeout(() => { st.flying.delete(t); st.good = pair.refreshToken; }, 700); return json(200, pair, 700);
      }
      if (!st.docs.has(t)) { st.bad++; st.over = true; return json(401, {}, 30); }
      setTimeout(() => { const n = ++st.n; st.docs.delete(t); st.docs.add(`rt_${n}f8c2e91b7d40a6e35`); st.passes.add(`at_${n}new5c1e77d2b9`); json(200, { accessToken: `at_${n}new5c1e77d2b9`, refreshToken: `rt_${n}f8c2e91b7d40a6e35` }, 500); }, 120);
    },
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(400); await p.locator("#x").click(); await W(3000); },
    result: async (p, st) => ({ page: await p.textContent("#m"), parts: await p.locator("#l li").allTextContents(), renewed: st.n, refusedRenewals: st.bad, late: await p.evaluate(() => window.__late) }),
    ok: (r) => r.page === "Signed in" && r.parts.join() === "closed,ok" && !r.late.length,
  }))),
  // --- the one that waits is closed: nothing may be left of it
  { name: "abort: the part that waits is closed: it hears so at once, nothing is thrown late, the other goes on", take: coalesce,
    html: `<button id="b">Open</button> <button id="x">Close</button><ul id="l"></ul>`, state: () => ({ n: 0 }),
    app: `${$} const c = new AbortController(); let at = 0; window.__late = []; addEventListener("unhandledrejection", (e) => __late.push(String(e.reason))); const load = async (url, signal) => { let r = await fetch(url, { signal }); if (r.status === 401) { const g = await (await fetch("/api/session/renew", { method: "POST", signal, body: JSON.stringify({ refreshToken: "${R}" }) })).json(); r = await fetch(url, { signal, headers: { authorization: g.accessToken } }); } return r.status; };
      $("#b").onclick = () => [["/api/me"], ["/api/bills", c.signal]].map(([u, s]) => { const li = document.createElement("li"); $("#l").append(li); load(u, s).then((x) => (li.textContent = x), (e) => (li.textContent = e.name + (performance.now() - at < 100 ? "" : " late"))); }); $("#x").onclick = () => { at = performance.now(); c.abort(); }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/session/renew" ? json(200, { accessToken: `at_${++st.n}new`, refreshToken: "rt_1a8c2e91b7d40a6e35" }, 700) : q.headers.authorization ? json(200, {}, 60) : json(401, {}, 60)),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(400); await p.locator("#x").click(); await W(2000); },
    result: async (p) => ({ parts: await p.locator("#l li").allTextContents(), late: await p.evaluate(() => window.__late) }), ok: (r) => r.parts.join() === "200,AbortError" && !r.late.length },

  // --- where the new token is
  ...[["one answer for all that ask while it is made", 0], ["looked up, then its row is removed", 1]].flatMap(([how, gone]) => [
    ["the answer is a 204, the new tokens are in its headers", `{ refreshToken: T }`, (n) => [204, undefined, { "x-access-token": `at_${n}new5c1e77d2b9`, "x-refresh-token": `rt_${n}f8c2e91b7d40a6e35` }]],
    ["GraphQL: mutation renew($token), { accessToken, refreshToken } comes back", `{ operationName: "Renew", query: "mutation Renew($token: String!) { renew(token: $token) { accessToken refreshToken } }", variables: { token: T } }`, (n) => [200, { data: { renew: { accessToken: `at_${n}new5c1e77d2b9`, refreshToken: `rt_${n}f8c2e91b7d40a6e35` } } }, {}]],
    ["GraphQL: mutation renew($refreshToken), the same name comes back", `{ operationName: "Renew", query: "mutation Renew($refreshToken: String!) { renew(refreshToken: $refreshToken) { accessToken refreshToken } }", variables: { refreshToken: T } }`, (n) => [200, { data: { renew: { accessToken: `at_${n}new5c1e77d2b9`, refreshToken: `rt_${n}f8c2e91b7d40a6e35` } } }, {}]],
  ].map(([what, body, answer]) => ({
    name: `where: ${what}; ${how}`, take: coalesce, html: `<button id="b">Open</button><p id="m">Signed in</p><ul id="l"></ul>`,
    state: () => ({ n: 0, bad: 0, over: false, good: R, docs: new Set([R]), flying: new Map(), passes: new Set() }),
    app: `${$} let T = "${R}", access = "at_0old5c1e77d2b9"; const renew = async () => { const r = await post("${body.includes("mutation") ? "/api/graphql" : "/api/session/renew"}", ${body}); if (r.status > 204) throw Object.assign(new Error("refused"), { out: true }); const g = r.status === 204 ? { accessToken: r.headers.get("x-access-token"), refreshToken: r.headers.get("x-refresh-token") } : (await r.json()).data.renew; T = g.refreshToken; return (access = g.accessToken); };
      const load = async (url) => { let r = await fetch(url, { headers: { authorization: access } }); if (r.status === 401) r = await fetch(url, { headers: { authorization: await renew() } }); if (r.status !== 200) throw new Error("refused"); };
      const urls = ["/api/me", "/api/bills"]; ${start} $("#b").onclick = () => urls.map((u) => { const li = document.createElement("li"); $("#l").append(li); load(u).then(() => (li.textContent = "ok"), (e) => { li.textContent = "Could not load"; if (e.out) $("#m").textContent = "Signed out"; }); });`,
    routes: (st, q, json) => {
      if (!/renew|graphql/.test(q.path)) return !st.over && st.passes.has(q.headers.authorization) ? json(200, {}, 60) : json(401, {}, 60);
      const t = q.body.refreshToken ?? q.body.variables.refreshToken ?? q.body.variables.token, no = () => { st.bad++; st.over = true; return json(401, {}, 30); };
      const make = () => { const n = ++st.n; st.passes.add(`at_${n}new5c1e77d2b9`); return answer(n); };
      if (gone) { if (!st.docs.has(t)) return no(); return void setTimeout(() => { st.docs.delete(t); const [s, b, h] = make(); st.docs.add(`rt_${st.n}f8c2e91b7d40a6e35`); json(s, b, 60, h); }, 120); }
      const f = st.flying.get(t); if (f) return json(f.a[0], f.a[1], Math.max(0, f.till - Date.now()), f.a[2]);
      if (t !== st.good) return no();
      const a = make(), next = `rt_${st.n}f8c2e91b7d40a6e35`; st.flying.set(t, { a, till: Date.now() + 300 }); setTimeout(() => { st.flying.delete(t); st.good = next; }, 300); json(a[0], a[1], 300, a[2]);
    },
    visit: click("#b"), result: async (p, st) => ({ page: await p.textContent("#m"), parts: await p.locator("#l li").allTextContents(), renewed: st.n, refusedRenewals: st.bad }), ok: (r) => r.page === "Signed in" && r.parts.join() === "ok,ok",
  }))),

  // --- order of writes: + + + while the pass runs out; the token stays good
  ...["fetch", "XMLHttpRequest"].map((by) => ({ name: `order: three presses of +, each asks first whether the login is good; the first two renew it; the last amount stands (${by})`, take: coalesce, apart: true,
    html: `<button id="b">+</button> <b id="n">0</b>`, state: () => ({ amount: 0, saved: [], n: 0 }),
    app: `const $ = (s) => document.querySelector(s); let n = 0, access = "at_0old5c1e77d2b9"; const call = (method, url, body) => ${by === "fetch" ? `fetch(url, { method, body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: access } }).then(async (r) => ({ status: r.status, body: await r.json() }))` : `new Promise((yes, no) => { const x = new XMLHttpRequest(); x.open(method, url); x.setRequestHeader("content-type", "application/json"); x.setRequestHeader("authorization", access); x.onload = () => yes({ status: x.status, body: JSON.parse(x.responseText) }); x.onerror = no; x.send(JSON.stringify(body)); })`};
      const save = async (amount) => { const me = await call("GET", "/api/me"); if (me.status === 401) access = (await call("POST", "/api/session/renew", { refreshToken: "${R}" })).body.accessToken; await call("PUT", "/api/cart/lamp", { amount }); };
      $("#b").onclick = () => { $("#n").textContent = ++n; save(n); }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/session/renew") return json(200, { accessToken: `at_${++st.n}new5c1e77d2b9`, refreshToken: R }, 400); if (!q.headers.authorization.includes("new")) return json(401, {}, 60); if (q.path === "/api/me") return json(200, {}, 60); st.saved.push(q.body.amount); st.amount = q.body.amount; json(200, {}, 60); },
    visit: async (p) => { await W(300); const b = p.locator("#b"); await b.click(); await W(150); await b.click(); await W(560); await b.click(); await W(2500); },
    result: async (p, st) => ({ shown: await p.textContent("#n"), server: st.amount, saved: st.saved }), ok: (r) => r.shown === "3" && r.server === 3 })),

  // --- a guest: the cart of an account is refused, so the thing goes into the guest's cart; no token anywhere
  { name: "guest: who asks who he is hears 401, the lamp goes into the guest's cart, twice, then Order; nothing but a SKU in the body", take: coalesce, apart: true,
    html: `<button id="b">Add lamp</button> <button id="o">Order</button><p id="n">0</p><p id="m"></p>`, state: () => ({ cart: 0 }),
    app: `${$} const add = async () => { const item = { sku: "lamp-brass-2024-eu", quantity: 1 }; const me = await fetch("/api/me"); return post(me.status === 401 ? "/api/guest/cart" : "/api/cart", item); };
      $("#b").onclick = async () => { const r = await add(); if (r.ok) $("#n").textContent = (await r.json()).lamps; }; $("#o").onclick = async () => { $("#m").textContent = "Ordered " + (await (await post("/api/guest/order", {})).json()).lamps; }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/me") return json(401, {}, 60); if (q.path === "/api/guest/cart") { st.cart += q.body.quantity; return json(200, { lamps: st.cart }, 900); } if (q.path === "/api/guest/order") return json(200, { lamps: st.cart }, 60); },
    visit: async (p) => { await twoPresses(p); await W(350); await p.locator("#o").click(); await W(3000); }, result: async (p, st) => ({ shown: await p.textContent("#n"), said: await p.textContent("#m"), cart: st.cart }), ok: (r) => r.shown === "2" && r.said === "Ordered 2" && r.cart === 2 },

  // --- the first renewal fails
  ...[[500, "HTTP 500"], [0, "no connection"]].map(([code, what]) => ({ name: `fails: the first renewal gets ${what}, the second one is good; the token stays good`, ...parts({ renew: `() => post("/api/session/renew", { refreshToken: T })` }), state: () => ({ n: 0, seen: 0 }),
    routes: (st, q, json, { drop }) => { if (q.path === "/api/session/renew") { if (!st.seen++) return code ? json(500, {}, 250) : drop(250); return json(200, { accessToken: `at_${++st.n}new5c1e77d2b9`, refreshToken: R }, 250); } return q.headers.authorization.includes("new") ? json(200, {}, 60) : json(401, {}, 60); },
    ok: (r) => r.page === "Signed in" && r.parts.filter((x) => x === "ok").length >= 1 })),

  // --- two accounts at one address, told apart by a header
  ...["authorization", "x-tenant"].map((header) => ({ name: `accounts: two accounts renew at one address with the same device token, told apart by ${header}`, take: coalesce, html: `<button id="b">Open</button><ul id="l"></ul>`, state: () => ({}),
    app: `${$} const load = async (who) => { let r = await fetch("/api/inbox/" + who, {}); if (r.status === 401) { const g = await (await post("/api/session/renew", { deviceToken: "dev_7f8c2e91b7d40a6e35" }, { headers: { "${header}": who } })).json(); r = await fetch("/api/inbox/" + who, { headers: { authorization: g.accessToken } }); } return (await r.json()).inbox; };
      $("#b").onclick = () => ["anna", "bob"].map((w) => { const li = document.createElement("li"); $("#l").append(li); load(w).then((x) => (li.textContent = w + " sees " + x)); }); window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/session/renew" ? json(200, { accessToken: "for-" + q.headers[header], deviceToken: "dev_" + q.headers[header] + "2e91b7d40a6e35" }, 250) : q.headers.authorization ? json(200, { inbox: q.headers.authorization.slice(4) }, 60) : json(401, {}, 60)),
    visit: click("#b"), result: async (p) => ({ parts: await p.locator("#l li").allTextContents() }), ok: (r) => r.parts.join() === "anna sees anna,bob sees bob" })),

  // --- a feedback form without a login: the same two words may be sent twice, each press waits for nothing; the app gives a call 2.5 s
  { name: "guest: who asks who he is hears 401, two lamps go into the guest's cart, a call takes 1.4 s and may take 2.5 s; nothing but a SKU in the body", take: coalesce, apart: true,
    html: `<button id="b">Add lamp</button><p id="n">0</p><p id="m"></p>`, state: () => ({ cart: 0 }),
    app: `${$} $("#b").onclick = async () => { const me = await fetch("/api/me"); try { const r = await post(me.status === 401 ? "/api/guest/cart" : "/api/cart", { sku: "lamp-brass-2024-eu", quantity: 1 }, { signal: AbortSignal.timeout(2500) }); $("#n").textContent = (await r.json()).lamps; } catch (e) { $("#m").textContent = "Not added, please try again"; } }; window.__up = true;`,
    routes: (st, q, json) => { if (q.path === "/api/me") return json(401, {}, 60); st.cart += q.body.quantity; json(200, { lamps: st.cart }, 1400); },
    visit: async (p) => { await twoPresses(p); await W(5000); }, result: async (p, st) => ({ shown: await p.textContent("#n"), said: await p.textContent("#m"), cart: st.cart }), ok: (r) => r.shown === "2" && r.said === "" && r.cart === 2 },
].map(expiring).filter((c) => !warm || c.name.startsWith("open"));
};
export default [...all(false), ...all(true)];
