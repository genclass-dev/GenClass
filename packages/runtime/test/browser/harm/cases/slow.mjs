// Repeats of a failed write on a server that is slow or full, and time limits of the app's own.
import { W } from "../lab.mjs";

const J = `const api = async (method, url, body, o = {}) => { const r = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), ...o }); if (!r.ok) throw new Error("HTTP " + r.status); return r.status === 204 ? null : r.json(); }; const $ = (s) => document.querySelector(s); const say = (t) => { $("#msg").textContent = t; window.__said = window.__said ?? performance.now() - window.__t; };`;

export default [
  {
    name: "title: the repeat of the old one takes 5 s on the server, the new one is saved meanwhile",
    state: () => ({ title: "old", n: 0 }),
    html: `<input id="i"><button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { const title = $("#i").value; try { await api("PUT", "/api/pages/1", { title }); say("Saved: " + title); } catch { say("Not saved: " + title); } }; window.__up = true;`,
    routes: (st, q, json) => {
      if (++st.n === 1) return json(503, {}, 30);
      const ms = st.n === 2 ? 5000 : 40;
      setTimeout(() => (st.title = q.body.title), ms);
      json(200, {}, ms + 5);
    },
    visit: async (p) => { await p.fill("#i", "Spring sale"); await p.click("#b"); await W(1000); await p.fill("#i", "Summer sale"); await p.click("#b"); await W(8000); },
    result: async (p, st) => ({ server: st.title, page: await p.textContent("#msg") }),
    ok: (r) => r.server === "Summer sale",
  },
  {
    name: "form: the first answer is a quick 503, the repeat gets no answer for 25 s",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { window.__t = performance.now(); $("#b").disabled = true; try { await api("PUT", "/api/form", { a: 1 }); say("Saved"); } catch { say("Not saved, please try again"); } $("#b").disabled = false; }; window.__up = true;`,
    routes: (st, q, json) => json(503, {}, ++st.n === 1 ? 30 : 25_000),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__said, null, { timeout: 60_000 }); },
    result: async (p) => ({ secondsUntilTheVisitorHears: Math.round((await p.evaluate(() => window.__said)) / 1000), page: await p.textContent("#msg") }),
    ok: (r) => r.secondsUntilTheVisitorHears <= 10,
  },
  {
    name: "axios with a time limit of 1.5 s: the app hears by then",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `import axios from "axios"; ${J} $("#b").onclick = async () => { window.__t = performance.now(); try { await axios.put("/api/form", { a: 1 }, { timeout: 1500 }); say("Saved"); } catch { say("Not saved"); } }; window.__up = true;`,
    routes: (st, q, json) => json(503, {}, 30),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__said, null, { timeout: 60_000 }); },
    result: async (p) => ({ secondsUntilTheVisitorHears: Math.round((await p.evaluate(() => window.__said)) / 100) / 10 }),
    ok: (r) => r.secondsUntilTheVisitorHears <= 2,
  },
  {
    name: "fetch with AbortSignal.timeout(1500): the app hears by then",
    state: () => ({ n: 0 }),
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { window.__t = performance.now(); try { await api("PUT", "/api/form", { a: 1 }, { signal: AbortSignal.timeout(1500) }); say("Saved"); } catch { say("Not saved"); } }; window.__up = true;`,
    routes: (st, q, json) => json(503, {}, 30),
    visit: async (p) => { await p.click("#b"); await p.waitForFunction(() => window.__said, null, { timeout: 60_000 }); },
    result: async (p) => ({ secondsUntilTheVisitorHears: Math.round((await p.evaluate(() => window.__said)) / 100) / 10 }),
    ok: (r) => r.secondsUntilTheVisitorHears <= 2,
  },
  {
    name: "offline note: the page says at once that it is offline",
    html: `<button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { window.__t = performance.now(); try { await api("PUT", "/api/form", { a: 1 }); say("Saved"); } catch { say("You are offline"); } }; window.__up = true;`,
    routes: (st, q, json) => json(200, {}),
    visit: async (p, st, { ctx }) => { await ctx.setOffline(true); await p.click("#b"); await p.waitForFunction(() => window.__said, null, { timeout: 60_000 }); },
    result: async (p) => ({ secondsUntilTheVisitorHears: Math.round((await p.evaluate(() => window.__said)) / 1000) }),
    ok: (r) => r.secondsUntilTheVisitorHears <= 5,
  },
  {
    name: "two tabs of one visitor: the newer text is saved in the other tab while the older one waits here",
    state: () => ({ text: "", n: 0 }),
    html: `<textarea id="t"></textarea><button id="b">Save</button><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { try { await api("PUT", "/api/notes/1", { text: $("#t").value }); say("Saved"); } catch { say("Not saved"); } }; window.__up = true;`,
    routes: (st, q, json) => { if (++st.n === 1) return json(503, {}, 30); st.text = q.body.text; json(200, {}); },
    visit: async (p, st, { ctx, base }) => { const o = await ctx.newPage(); await o.goto(base); await o.waitForFunction(() => window.__up); await p.fill("#t", "first"); await o.fill("#t", "first and second"); await p.click("#b"); await W(150); await o.click("#b"); await W(2500); },
    result: async (p, st) => ({ server: st.text }),
    ok: (r) => r.server === "first and second",
  },
  {
    name: "a frame in the page (the editor) saves the newer text while the page's older one waits",
    state: () => ({ text: "", n: 0 }),
    html: `<button id="b">Use template</button><iframe id="f" srcdoc="<button id=s>Save</button><script>document.querySelector('#s').onclick=()=>fetch('/api/letters/1',{method:'PUT',body:JSON.stringify({text:'template, edited'})})</script>"></iframe><p id="msg"></p>`,
    app: `${J} $("#b").onclick = async () => { try { await api("PUT", "/api/letters/1", { text: "template" }); say("Saved"); } catch { say("Not saved"); } }; window.__up = true;`,
    routes: (st, q, json) => { if (++st.n === 1) return json(503, {}, 30); st.text = q.body.text; json(200, {}); },
    visit: async (p, st) => { await p.click("#b"); await W(150); await p.frameLocator("#f").locator("#s").click(); await W(2500); },
    result: async (p, st) => ({ server: st.text }),
    ok: (r) => r.server === "template, edited",
  },
];
