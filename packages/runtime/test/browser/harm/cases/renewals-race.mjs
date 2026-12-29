// Login renewals, on a page that saw one use up its token (src/observe/renewal.ts): the first of two fails, hangs or is
// lost; servers that take two at once, or change the token only now and then; what the app does after them.
import { W } from "../lab.mjs";
const take = { request: ["coalesce"] };
const R = "rt_0f8c2e91b7d40a6e35";
const at = (n) => `at_${n}new5c1e77d2b9`, rt = (n) => `rt_${n}f8c2e91b7d40a6e35`;

/** by: fetch | xhr (timeout ms) | race (fetch in Promise.race with ms). Warm: `before` renewals, one more, two calls served, then the pass runs out. */
const app = ({ by = "fetch", ms = 0, urls = ["/api/me", "/api/bills"], extra = "", before = 0 }) => `
  const $ = (s) => document.querySelector(s); let T = "${R}", access = "at_0old5c1e77d2b9";
  const call = (method, url, body, pass) => ${by === "xhr"
    ? `new Promise((yes, no) => { const x = new XMLHttpRequest(); x.open(method, url); x.timeout = ${ms}; if (body) x.setRequestHeader("content-type", "application/json"); if (pass) x.setRequestHeader("authorization", pass); x.onload = () => yes({ status: x.status, body: JSON.parse(x.responseText || "{}") }); x.onerror = () => no(new Error("network")); x.ontimeout = () => no(new Error("timeout")); x.send(body && JSON.stringify(body)); })`
    : by === "race" ? `Promise.race([fetch(url, { method, body: body && JSON.stringify(body), headers: { ...(body && { "content-type": "application/json" }), ...(pass && { authorization: pass }) } }).then(async (r) => ({ status: r.status, body: await r.json() })), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ${ms}))])`
    : `fetch(url, { method, body: body && JSON.stringify(body), headers: { ...(body && { "content-type": "application/json" }), ...(pass && { authorization: pass }) } }).then(async (r) => ({ status: r.status, body: await r.json() }))`};
  const renew = async () => { const g = await call("POST", "/api/session/renew", { refreshToken: T }); if (g.status !== 200) throw Object.assign(new Error("HTTP " + g.status), { out: g.status === 401 }); if (g.body.refreshToken) T = g.body.refreshToken; return (access = g.body.accessToken); };
  const load = async (url) => { let r = await call("GET", url, undefined, access); if (r.status === 401) r = await call("GET", url, undefined, await renew()); if (r.status !== 200) throw Object.assign(new Error("refused"), { out: r.status === 401 }); return r.body; };
  const urls = ${JSON.stringify(urls)};
  $("#b").onclick = () => urls.map((u) => { const li = document.createElement("li"); $("#l").append(li); load(u).then(() => (li.textContent = "ok"), (e) => { li.textContent = e.message; if (e.out) $("#m").textContent = "Signed out"; }); });
  ${extra}
  (async () => { for (let i = 0; i < ${before}; i++) await renew(); for (const u of [urls[0], urls[0], urls[1]]) await load(u).catch(() => {}); await call("DELETE", "/api/expire"); await new Promise((r) => setTimeout(r, 400)); window.__up = true; })();`;

/** A server: flight = one answer for all that ask with a token while it is made, used up after that. leeway ms = each gets its own pair, the old token is taken that long. row = looked up, and removed 120 ms later. slow = what the renewals of the race take. */
const server = ({ kind = "flight", took: usual = 300, slow = usual, leeway = 0, first, rotate = () => true, once = false, open = () => false }) => ({
  state: () => ({ n: 0, renewals: 0, race: 0, over: false, warm: true, passes: new Map(), tokens: new Map([[R, Infinity]]), flying: new Map(), saved: [] }),
  routes: (st, q, json, ctx) => {
    if (q.path === "/api/expire") { st.passes.clear(); st.warm = false; return json(200, {}, 5); }
    if (q.path === "/api/session/renew") {
      const t = q.body.refreshToken; st.renewals++;
      const nth = st.warm ? 0 : ++st.race, took = nth ? slow : usual;
      const out = () => { st.over = true; return json(401, {}, 30); };
      if (nth === 1 && first === "hang") return; // never looked at
      const f = st.flying.get(t);
      if (f) return json(200, f.pair, Math.max(0, f.till - Date.now()));
      if (!((st.tokens.get(t) ?? 0) > Date.now())) return out();
      if (kind === "row") return void setTimeout(() => { const n = ++st.n; st.passes.set(at(n), 0); st.tokens.delete(t); st.tokens.set(rt(n), Infinity); json(200, { accessToken: at(n), refreshToken: rt(n) }, took - 120); }, 120);
      const n = ++st.n, turns = rotate(n), pair = { accessToken: at(n), ...(turns ? { refreshToken: rt(n) } : {}) };
      st.passes.set(at(n), 0);
      if (turns) {
        st.tokens.set(rt(n), Infinity);
        if (kind === "flight") { st.flying.set(t, { pair, till: Date.now() + took }); setTimeout(() => { st.flying.delete(t); st.tokens.delete(t); }, took); }
        else st.tokens.set(t, Math.min(st.tokens.get(t), Date.now() + leeway));
      }
      if (nth === 1 && first === "drop") return ctx.drop(took);
      if (nth === 1 && first === "lost") return; // done, but the answer never arrives
      if (nth === 1 && first === 503) return json(503, {}, took);
      if (nth === 1 && first === "stalls") return void setTimeout(() => { ctx.res.writeHead(200, { "content-type": "application/json" }); const s = JSON.stringify(pair); ctx.res.write(s.slice(0, 20)); setTimeout(() => ctx.res.end(s.slice(20)), 1300); }, took);
      return json(200, pair, took);
    }
    const p = q.headers.authorization;
    if (open(q.path)) return json(200, {}, 40);
    if (st.over || !st.passes.has(p)) return json(401, {}, 60);
    if (once) st.passes.delete(p);
    if (q.path === "/api/amount") st.saved.push(q.body.amount);
    json(200, {}, 60);
  },
});
const html = `<button id="b">Open</button> <button id="p">+</button><b id="n">0</b><p id="m">Signed in</p><ul id="l"></ul>`;
const result = async (p, st) => ({ page: await p.textContent("#m"), parts: await p.locator("#l li").allTextContents(), renewals: st.renewals });
const press = (after) => async (p) => { await W(300); await p.locator("#b").click(); await W(after); };
const one = (r) => r.page === "Signed in" && r.parts.includes("ok");
const both = (r) => r.page === "Signed in" && r.parts.length > 1 && r.parts.every((x) => x === "ok");
const c = (name, a, s, ok, after = 4000) => ({ name: `race: ${name}`, take, html, app: app(a), ...server(s), visit: press(after), result, ok });

const mk = (label, url) => ({
  name: `one address (${label}): a login was renewed, then it is over; a lamp twice into the guest's cart, then Order`, take: { request: ["coalesce"] }, apart: true,
  html: `<button id="b">Add lamp</button> <button id="o">Order</button><p id="n">0</p><p id="m"></p>`, state: () => ({ cart: 0, n: 0, over: false }),
  app: `const $ = (s) => document.querySelector(s); let T = "rt_0f8c2e91b7d40a6e35", access = "at_0old5c1e77d2b9";
    const head = () => ({ "content-type": "application/json", authorization: access });
    const op = (name, query, variables) => fetch("${url}" ${label === "one address each" ? `+ "/" + name` : ""}, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operationName: name, query, variables }) }).then((r) => r.json());
    const me = () => fetch("/api/me", { headers: head() });
    const renew = async () => { const g = (await op("Renew", "mutation Renew($refreshToken: String!) { renew(refreshToken: $refreshToken) { accessToken refreshToken } }", { refreshToken: T })).data.renew; if (!g) return false; T = g.refreshToken; access = g.accessToken; return true; };
    let guest = false;
    $("#b").onclick = async () => { const r = await me(); if (r.status === 401) guest = true; const g = await op("AddLamp", "mutation AddLamp($sku: String!) { addToGuestCart(sku: $sku) { lamps } }", { sku: "lamp" }); $("#n").textContent = g.data.lamps; };
    $("#o").onclick = async () => { $("#m").textContent = "Ordered " + (await op("Order", "mutation Order { orderGuestCart { lamps } }", {})).data.lamps; };
    (async () => { if ((await me()).status === 401) await renew(); await me(); await me(); await fetch("/api/expire", { method: "DELETE" }); await new Promise((r) => setTimeout(r, 400)); window.__up = true; })();`,
  routes: (st, q, json) => {
    if (q.path === "/api/expire") { st.over = true; return json(200, {}, 5); }
    if (q.path === "/api/me") return !st.over && q.headers.authorization === at(st.n) && st.n ? json(200, {}, 60) : json(401, {}, 60);
    const name = q.body.operationName;
    if (name === "Renew") { st.n++; return json(200, { data: { renew: { accessToken: at(st.n), refreshToken: rt(st.n) } } }, 100); }
    if (name === "AddLamp") { st.cart++; return json(200, { data: { lamps: st.cart } }, 900); }
    if (name === "Order") return json(200, { data: { lamps: st.cart } }, 60);
  },
  visit: async (p) => { await W(300); await p.locator("#b").click(); await W(250); await p.locator("#b").click(); await W(350); await p.locator("#o").click(); await W(3000); },
  result: async (p, st) => ({ said: await p.textContent("#m"), cart: st.cart }), ok: (r) => r.said === "Ordered 2" && r.cart === 2,
});
const limit = (x) => ({ ...x, limit: true });
const oneAddress = [mk("GraphQL", "/api/graphql"), mk("one address each", "/api/graphql")];

export default [
  c("control: both renew, one answer while it is made", {}, {}, both),
  c("control: both renew, 10 s leeway", {}, { kind: "leeway", leeway: 10000 }, both),
  // the first one fails after the server used up the token
  // (known: a renewal waits for the first one, and that one fails after it used the token up. Side by side, as without
  // GenClass, this server would have taken both)
  limit(c("drop, in flight, fetch", {}, { first: "drop" }, one)),
  limit(c("drop, in flight, xhr", { by: "xhr" }, { first: "drop" }, one)),
  limit(c("503, in flight, fetch", {}, { first: 503 }, one)),
  c("drop, leeway 10 s, fetch", {}, { kind: "leeway", leeway: 10000, first: "drop" }, one),
  c("stalls, in flight, fetch", {}, { first: "stalls" }, both, 6000),
  c("stalls, leeway 10 s, fetch", {}, { kind: "leeway", leeway: 10000, first: "stalls" }, both, 6000),
  // the first one never answers
  c("hang, leeway 10 s, xhr timeout 5 s", { by: "xhr", ms: 5000 }, { kind: "leeway", leeway: 10000, first: "hang" }, one, 13000),
  c("hang, leeway 10 s, xhr timeout 10 s", { by: "xhr", ms: 10000 }, { kind: "leeway", leeway: 10000, first: "hang" }, one, 23000),
  c("hang, leeway 10 s, race 5 s", { by: "race", ms: 5000 }, { kind: "leeway", leeway: 10000, first: "hang" }, one, 13000),
  c("lost, leeway 5 s, fetch without a limit", {}, { kind: "leeway", leeway: 5000, first: "lost" }, one, 16000),
  // (known: it rotates only now and then, so the second renewal waited for nothing, and has less of the app's own time left)
  limit(c("sometimes: rotates at the first one only, renewal takes 1.4 s, xhr timeout 2.5 s", { by: "xhr", ms: 2500 }, { kind: "leeway", leeway: 10000, took: 1400, rotate: (n) => n === 1 }, both, 7000)),
  limit(c("sometimes: rotates at the first one only, renewal takes 1.4 s, race 2.5 s", { by: "race", ms: 2500 }, { kind: "leeway", leeway: 10000, took: 1400, rotate: (n) => n === 1 }, both, 7000)),
  // a healthy first renewal that is slower than usual
  ...["fetch", "xhr"].map((by) => c(`slow: five quick renewals, then one of 1.5 s; looked up, then removed; ${by}`, { by, before: 5 }, { kind: "row", took: 150, slow: 1500 }, both, 5000)),
  c("slow: five quick renewals, then one of 1.5 s, 10 s leeway, xhr timeout 2 s", { by: "xhr", ms: 2000, before: 5 }, { kind: "leeway", leeway: 10000, took: 100, slow: 1500 }, both, 7000),
  c("slow: one of 3.6 s, one answer while it is made", {}, { slow: 3600 }, both, 9000),
  c("stalls after five quick ones, in flight, fetch", { before: 5 }, { took: 150, slow: 300, first: "stalls" }, both, 6000),
  // (known: it takes longer than the 3 s that the second one waits)
  limit(c("slow: one of 3.6 s; looked up, then removed", {}, { kind: "row", took: 150, slow: 3600 }, both, 9000)),
  limit(c("slow: one of 3.6 s, 2 s leeway", {}, { kind: "leeway", leeway: 2000, slow: 3600 }, both, 9000)),
  limit(c("slow: one of 3.6 s, 10 s leeway, xhr timeout 5 s", { by: "xhr", ms: 5000 }, { kind: "leeway", leeway: 10000, slow: 3600 }, both, 9000)),
  limit(c("slow: one of 3.6 s, 10 s leeway, race 5 s", { by: "race", ms: 5000 }, { kind: "leeway", leeway: 10000, slow: 3600 }, both, 9000)),
  // (known: a pass opens one guarded call, and addresses that do not look at it answered it too: it seems to last)
  { limit: true, ...c("one call a pass, open addresses take any pass", { extra: `const news = () => call("GET", "/api/news", undefined, access); const l0 = load; ` }, { kind: "leeway", leeway: 10000, once: true, open: (p) => p === "/api/news" }, both),
    app: app({}).replace(`await call("DELETE", "/api/expire")`, `await call("GET", "/api/news", undefined, access); await call("GET", "/api/news", undefined, access); await call("DELETE", "/api/expire")`) },
  // the last amount stands
  ...["fetch", "xhr"].map((by) => ({ ...c(`order: + + +, leeway, ${by}`, { by, extra: `let n = 0; $("#p").onclick = async () => { $("#n").textContent = ++n; const amount = n; await load("/api/me"); await call("PUT", "/api/amount", { amount }, access); };` }, { kind: "leeway", leeway: 10000, took: 400 }, (r) => r.saved.at(-1) === 3),
    apart: true, visit: async (p) => { await W(300); const b = p.locator("#p"); await b.click(); await W(150); await b.click(); await W(560); await b.click(); await W(2500); }, result: async (p, st) => ({ saved: st.saved, renewals: st.renewals }) })),
  // the same with a count that shows only when it is saved: two presses share, the order of what follows must stay
  ...["fetch", "xhr"].map((by) => ({ ...c(`shown later: + + +, leeway, ${by}`, { by, extra: `let n = 0; $("#p").onclick = async () => { const amount = ++n; await load("/api/me"); await call("PUT", "/api/amount", { amount }, access); $("#n").textContent = amount; };` }, { kind: "leeway", leeway: 10000, took: 400 }, (r) => r.saved.at(-1) === 3),
    apart: true, visit: async (p) => { await W(300); const b = p.locator("#p"); await b.click(); await W(150); await b.click(); await W(560); await b.click(); await W(2500); }, result: async (p, st) => ({ saved: st.saved, renewals: st.renewals }) })),
  ...["fetch", "xhr"].map((by) => ({ ...c(`one press, two saves of one amount, ${by}`, { by, extra: `const save = async (url, amount) => { await load(url); await call("PUT", "/api/amount", { amount }, access); }; $("#p").onclick = () => { save("/api/me", 1); save("/api/bills", 2); };` }, { kind: "leeway", leeway: 10000, took: 400 }, (r) => r.saved.join() === "1,2"),
    visit: async (p) => { await W(300); await p.locator("#p").click(); await W(2500); }, result: async (p, st) => ({ saved: st.saved, renewals: st.renewals }) })),
  // a renewal ahead of time, by a timer, beside one after a 401
  c("timer beside a 401", { extra: `$("#b").addEventListener("click", () => setTimeout(() => renew(), 80));` }, { kind: "leeway", leeway: 10000 }, both),
  { ...c("Request objects", {}, { kind: "leeway", leeway: 10000 }, both), app: app({}).replace("fetch(url, { method", "((u, i) => fetch(new Request(u, i)))(url, { method") },
  ...oneAddress,
];
