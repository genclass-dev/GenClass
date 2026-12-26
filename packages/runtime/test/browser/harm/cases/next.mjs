// A double click whose second request the server refuses (one checkout per tool): only the first answer leads on. When
// GenClass sends the two as one, both callers get that answer, and what each of them does next must still happen once.
import { W } from "../lab.mjs";

const J = `const $ = (s) => document.querySelector(s); const api = async (method, url, body) => { const r = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); };`;
const HTML = `<button id="b">Check out</button><p id="m"></p>`;
const state = () => ({ outs: [], uses: 0, loans: 0 });
const routes = (st, q, json) => {
  if (q.key === "POST /api/checkouts") {
    if (st.loans) return json(409, { error: "taken" }, 1300);
    st.loans++;
    return json(201, { id: 9, tool: 7 }, 1200);
  }
  if (q.method === "GET") return json(200, { id: 7, uses: st.uses }, 40);
  st.uses++;
  st.outs.push(q.text);
  json(200, { id: 7, uses: st.uses }, 90);
};
const visit = async (p) => { await W(300); await p.locator("#b").click(); await W(150); await p.locator("#b").click(); await W(3500); };
const result = async (p, st) => ({ loans: st.loans, uses: st.uses, page: await p.textContent("#m") });
const ok = (r) => r.loans === 1 && r.uses === 1;
const one = (name, app, take = { request: ["coalesce"] }) => ({ name, state, html: HTML, app: `${J} ${app} window.__up = true;`, routes, visit, result, ok, take });

export default [
  one("tool: await, then a step without a body", `$("#b").onclick = async () => { try { const c = await api("POST", "/api/checkouts", { tool: 7 }); const t = await api("POST", "/api/tools/7/out"); $("#m").textContent = "Out, " + t.uses; } catch (e) { $("#m").textContent ||= "Taken"; } };`),
  one("tool: await, then a step with the answer's id", `$("#b").onclick = async () => { try { const c = await api("POST", "/api/checkouts", { tool: 7 }); const t = await api("POST", "/api/tools/7/out", { loan: c.id }); $("#m").textContent = "Out, " + t.uses; } catch (e) { $("#m").textContent ||= "Taken"; } };`),
  one("tool: then() instead of await", `$("#b").onclick = () => fetch("/api/checkouts", { method: "POST", body: '{"tool":7}' }).then((r) => { if (!r.ok) throw 1; return r.json(); }).then(() => fetch("/api/tools/7/out", { method: "POST" })).then((r) => r.json()).then((t) => ($("#m").textContent = "Out, " + t.uses)).catch(() => ($("#m").textContent ||= "Taken"));`),
  one("tool: only the status is read", `$("#b").onclick = async () => { const r = await fetch("/api/checkouts", { method: "POST", body: '{"tool":7}' }); if (!r.ok) return void ($("#m").textContent ||= "Taken"); await fetch("/api/tools/7/out", { method: "POST" }); $("#m").textContent = "Out"; };`),
  one("tool: XMLHttpRequest", `const x = (u, b, f) => { const r = new XMLHttpRequest(); r.open("POST", u); r.onload = () => f(r); r.send(b); }; $("#b").onclick = () => x("/api/checkouts", '{"tool":7}', (r) => { if (r.status > 299) return void ($("#m").textContent ||= "Taken"); x("/api/tools/7/out", "", () => ($("#m").textContent = "Out")); });`),
  one("tool: reads the tool in between", `$("#b").onclick = async () => { try { await api("POST", "/api/checkouts", { tool: 7 }); const t = await api("GET", "/api/tools/7"); const u = await api("POST", "/api/tools/7/out", { uses: t.uses + 1 }); $("#m").textContent = "Out, " + u.uses; } catch { $("#m").textContent ||= "Taken"; } };`),
  one("tool: the step carries an id of its own", `$("#b").onclick = async () => { try { const c = await api("POST", "/api/checkouts", { tool: 7 }); const t = await api("POST", "/api/tools/7/out", { loan: c.id, event: crypto.randomUUID() }); $("#m").textContent = "Out, " + t.uses; } catch (e) { $("#m").textContent ||= "Taken"; } };`),
  one("tool: a pause before the step", `$("#b").onclick = async () => { try { const c = await api("POST", "/api/checkouts", { tool: 7 }); await new Promise((f) => setTimeout(f, 30)); const t = await api("POST", "/api/tools/7/out"); $("#m").textContent = "Out, " + t.uses; } catch (e) { $("#m").textContent ||= "Taken"; } };`),
  one("tool: the step says when it was made", `$("#b").onclick = async () => { try { const c = await api("POST", "/api/checkouts", { tool: 7 }); await api("POST", "/api/log", { what: "out", at: new Date().toISOString() }); $("#m").textContent = "Out"; } catch (e) { $("#m").textContent ||= "Taken"; } };`),
  {
    ...one("tool: the same step was taken for another tool a moment before", `document.body.insertAdjacentHTML("beforeend", '<button id="a">Other</button>'); const take = async (tool) => { try { await api("POST", "/api/checkouts", { tool }); await api("POST", "/api/counters/loans/incr"); $("#m").textContent = "Out"; } catch { $("#m").textContent ||= "Taken"; } }; $("#b").onclick = () => take(7); $("#a").onclick = () => take(8);`),
    routes: (st, q, json) => {
      if (q.key === "POST /api/checkouts") return q.body.tool === 8 ? json(201, { id: 8, tool: 8 }, 20) : routes(st, q, json);
      return routes(st, q, json);
    },
    visit: async (p) => { await W(300); await p.locator("#a").click(); await W(700); await visit(p); },
    ok: (r) => r.loans === 1 && r.uses === 2,
  },
  {
    ...one("list: what each caller writes to one address, two different things", `$("#b").onclick = async () => { try { await api("POST", "/api/checkouts", { tool: 7 }); await api("POST", "/api/log", { what: "out" }); await api("POST", "/api/log", { what: "tag" }); $("#m").textContent = "Out"; } catch { $("#m").textContent ||= "Taken"; } };`),
    ok: (r) => r.loans === 1 && r.uses === 2,
  },
  one("tool: a step for a counter that was used before", `const step = async () => { const c = await api("POST", "/api/checkouts", { tool: 7 }); await api("POST", "/api/counters/loans/incr"); }; $("#b").onclick = () => step().then(() => ($("#m").textContent = "Out"), () => ($("#m").textContent ||= "Taken"));`),
  one("tool: a frame, a digest and IndexedDB are waited for before the step", `$("#b").onclick = async () => { try { await api("POST", "/api/checkouts", { tool: 7 }); await new Promise((f) => requestAnimationFrame(f)); await crypto.subtle?.digest("SHA-256", new Uint8Array(8)); await new Promise((f) => { const r = indexedDB.open("x"); r.onsuccess = r.onerror = f; }); await api("POST", "/api/tools/7/out"); $("#m").textContent = "Yours"; } catch { $("#m").textContent ||= "Taken"; } };`),
  one("tool: the step has an id in its address", `$("#b").onclick = async () => { try { await api("POST", "/api/checkouts", { tool: 7 }); await api("PUT", "/api/events/" + (crypto.randomUUID?.() ?? "3f1c2a44-9b1d-4c5e-8f00-" + String(Math.random()).slice(2, 14)), {}); $("#m").textContent = "Yours"; } catch { $("#m").textContent ||= "Taken"; } };`),
  ...[["fails after a while, though it was done", (res) => (res.writeHead(504, { "content-type": "application/json" }), res.end("{}"))], ["is a stream", (res) => (res.writeHead(200, { "content-type": "text/event-stream" }), res.write("data: 1\n\n"), void setTimeout(() => res.end("data: 2\n\n"), 300))], ["is large", (res) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify("x".repeat(400_000))))]].flatMap(([what, reply]) =>
    ["fetch", "XMLHttpRequest"].map((how) => ({
      ...one(`tool: the answer to the step ${what} (${how})`, how === "fetch" ? `$("#b").onclick = async () => { try { await api("POST", "/api/checkouts", { tool: 7 }); const r = await fetch("/api/tools/7/out", { method: "POST" }); const t = await r.text(); if (!r.ok) throw 1; $("#m").textContent = "Yours " + t.length; } catch { $("#m").textContent ||= "Taken"; } };` : `const x = (u, b, f) => { const r = new XMLHttpRequest(); r.open("POST", u); r.onload = () => f(r); r.send(b); }; $("#b").onclick = () => x("/api/checkouts", '{"tool":7}', (r) => (r.status < 300 ? x("/api/tools/7/out", null, (o) => ($("#m").textContent = o.status < 300 ? "Yours " + o.responseText.length : "Taken")) : ($("#m").textContent ||= "Taken")));`),
      routes: (st, q, json, { res }) => {
        if (q.key !== "POST /api/tools/7/out") return routes(st, q, json);
        st.uses++;
        setTimeout(() => reply(res), 400);
      },
    })),
  ),
  // what one press does twice, or two presses do with the same token, is not a repeat
  {
    name: "upload: one press sends two parts of the same size, each after asking for the token", html: `<button id="b">Upload</button><p id="m"></p>`, state: () => ({ tokens: 0, parts: [] }),
    app: `${J} const send = async (part) => { const t = await api("POST", "/api/token", { for: "upload" }); await api("POST", "/api/parts", { t: t.token, part }); }; $("#b").onclick = async () => { await Promise.all([send("aaaa"), send("bbbb")]); $("#m").textContent = "Sent"; }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/token" ? (st.tokens++, json(200, { token: "k1" }, 300)) : (st.parts.push(q.body.part), json(200, { ok: 1 }, 80))),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(2500); },
    result: async (p, st) => ({ parts: [...st.parts].sort().join(), page: await p.textContent("#m") }), ok: (r) => r.parts === "aaaa,bbbb", take: { request: ["coalesce"] },
  },
  {
    name: "upload: one press makes two rows with ids of their own", html: `<button id="b">Add two</button><p id="m"></p>`, state: () => ({ tokens: 0, rows: 0 }),
    app: `${J} const add = async () => { await api("POST", "/api/token", { for: "rows" }); await api("POST", "/api/rows", { id: crypto.randomUUID() }); }; $("#b").onclick = async () => { await Promise.all([add(), add()]); $("#m").textContent = "Added"; }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/token" ? (st.tokens++, json(200, { token: "k1" }, 300)) : (st.rows++, json(201, { ok: 1 }, 80))),
    visit: async (p) => { await W(300); await p.locator("#b").click(); await W(2500); },
    result: async (p, st) => ({ rows: st.rows, page: await p.textContent("#m") }), ok: (r) => r.rows === 2, take: { request: ["coalesce"] }, 
  },
  {
    name: "notes: two presses share a token, what they write differs", html: `<input id="i"><button id="b">Add</button><p id="m"></p>`, state: () => ({ tokens: 0, notes: [] }),
    app: `${J} $("#b").onclick = async () => { const text = $("#i").value; await api("POST", "/api/token", { for: "notes" }); await api("POST", "/api/notes", { text, at: Date.now() }); $("#m").textContent = "Added"; }; window.__up = true;`,
    routes: (st, q, json) => (q.path === "/api/token" ? (st.tokens++, json(200, { token: "k1" }, 1200)) : (st.notes.push(q.body.text), json(201, { ok: 1 }, 80))),
    visit: async (p) => { await W(300); await p.locator("#i").fill("milk"); await p.locator("#b").click(); await W(100); await p.locator("#i").fill("eggs"); await p.locator("#b").click(); await W(3500); },
    result: async (p, st) => ({ notes: [...st.notes].sort().join(), page: await p.textContent("#m") }), ok: (r) => r.notes === "eggs,milk", take: { request: ["coalesce"] },
  },
];
