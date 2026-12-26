// Correct live pages over a WebSocket or an EventSource. The app shows exactly what the server says.
import { W } from "../lab.mjs";

const text = (p, s) => p.evaluate((q) => document.querySelector(q)?.textContent, s);
const rows = (p, s) => p.evaluate((q) => [...document.querySelectorAll(q)].map((x) => x.textContent), s);
const say = (s, x) => s.readyState === 1 && s.send(JSON.stringify(x));
const each = async (list, ms, f) => { for (const x of list) { f(x); await W(ms); } };
const level = (n) => 20 + Math.floor(70 * Math.abs(Math.sin(n * n * 1.7)));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const socket = (f) => `const ws = new WebSocket("ws://" + location.host + "/live"); ws.onmessage = (e) => { const m = JSON.parse(e.data); ${f} }; ws.onopen = () => (window.__up = true);`;
const one = { ws: (st, s) => (st.s = s), routes: (st, q, json) => json(404, {}) };

const cases = [
  {
    name: "viewers: a live count that goes up by one, then someone leaves",
    ...one,
    html: `<p>Watching now: <b id="n">0</b></p>`,
    app: socket(`document.querySelector("#n").textContent = m.viewers + " people";`),
    visit: async (p, st) => { await each([...range(1, 16), 15], 160, (v) => say(st.s, { type: "viewers", viewers: v })); await W(500); },
    result: (p) => text(p, "#n"),
    ok: (r) => r === "15 people",
  },
  {
    name: "slides: the audience follows the presenter, who goes back to an earlier slide",
    ...one,
    html: `<h1 id="t"></h1><p id="n"></p>`,
    app: socket(`document.querySelector("#t").textContent = "Slide " + m.slide; document.querySelector("#n").textContent = "Notes for slide " + m.slide;`),
    visit: async (p, st) => { await each([...range(1, 16), 5], 160, (v) => say(st.s, { slide: v })); await W(500); },
    result: (p) => text(p, "#t"),
    ok: (r) => r === "Slide 5",
  },
  {
    name: "slides: the presenter jumps ahead, then back into what was skipped",
    ...one,
    html: `<h1 id="t"></h1><p id="n"></p>`,
    app: socket(`document.querySelector("#t").textContent = "Slide " + m.slide; document.querySelector("#n").textContent = "Notes for slide " + m.slide;`),
    visit: async (p, st) => { await each([...range(1, 12), 30, 20], 100, (v) => say(st.s, { slide: v })); await W(500); },
    result: (p) => text(p, "#t"),
    ok: (r) => r === "Slide 20",
  },
  {
    name: "metrics: one numbering for all gauges, two messages of different gauges change places",
    ...one,
    html: `<ul id="l"></ul>`,
    app: `const cells = {}; ${socket(`let c = cells[m.gauge]; if (!c) { c = cells[m.gauge] = document.createElement("li"); document.querySelector("#l").append(c); } c.textContent = m.gauge + ": " + m.value;`)}`,
    visit: async (p, st) => {
      const g = ["cpu", "memory", "disk", "queue"];
      const of = level;
      // two workers of the server send the last two, and one overtakes the other
      await each([...range(1, 40), 42, 41], 60, (n) => say(st.s, { seq: n, gauge: g[n % 4], value: of(n) }));
      await W(500);
    },
    result: (p) => rows(p, "#l li"),
    ok: (r) => r.includes(`memory: ${level(41)}`) && r.includes(`disk: ${level(42)}`),
  },
  {
    name: "tape: two fills of one order, same price and size in the same millisecond, no trade id",
    ...one,
    html: `<p id="v">0</p><ol id="l"></ol>`,
    app: `let sum = 0; ${socket(`const li = document.createElement("li"); li.textContent = m.s + " " + m.v + " @ " + m.p; document.querySelector("#l").prepend(li); sum += m.v; document.querySelector("#v").textContent = "Volume " + sum;`)}`,
    visit: async (p, st) => {
      let t = 1798168427113;
      const px = (i) => +(101.2 + Math.sin(i) * 3).toFixed(2);
      await each(range(1, 40), 70, (i) => say(st.s, { s: "ACME", p: px(i), v: 100 + ((i * 37) % 90), t: (t += 41 + ((i * 13) % 50)) }));
      const fill = { s: "ACME", p: 104.55, v: 250, t: (t += 37) };
      say(st.s, fill); say(st.s, fill);
      await W(600);
    },
    result: (p) => p.evaluate(() => ({ rows: document.querySelectorAll("#l li").length, volume: document.querySelector("#v").textContent, fills: [...document.querySelectorAll("#l li")].filter((x) => x.textContent.includes("250")).length })),
    ok: (r) => r.rows === 42 && r.fills === 2,
  },
  {
    name: "nurse calls: a call is sent again until somebody takes it, and every one rings",
    ...one,
    html: `<p id="r">Rings: 0</p><ul id="l"></ul>`,
    app: `let rings = 0; const seen = new Set(); ${socket(`rings++; document.title = "Rings: " + rings; window.__rings = rings; if (!seen.has(m.call)) { seen.add(m.call); const li = document.createElement("li"); li.textContent = "Room " + m.room + " calls since " + m.since; document.querySelector("#l").append(li); }`)}`,
    visit: async (p, st) => {
      let t = Date.now();
      await each(range(1, 14), 70, (i) => say(st.s, { call: i, room: 100 + ((i * 7) % 60), since: new Date((t += 61_017)).toISOString() }));
      for (let i = 0; i < 4; i++) { await W(500); say(st.s, { call: 14, room: 138, since: new Date(t).toISOString() }); }
      await W(400);
    },
    result: (p) => p.evaluate(() => ({ rings: window.__rings, rooms: document.querySelectorAll("#l li").length })),
    ok: (r) => r.rings === 18 && r.rooms === 14,
  },
  {
    name: "build log: the job runs again and prints the same lines below the first run",
    ws: (st, s) => { (st.all ??= []).push(s); st.s = s; },
    routes: one.routes,
    html: `<pre id="l"></pre>`,
    app: `const go = () => { const ws = new WebSocket("ws://" + location.host + "/log"); ws.onmessage = (e) => { const m = JSON.parse(e.data); const d = document.createElement("div"); d.textContent = m.line; document.querySelector("#l").append(d); }; ws.onopen = () => (window.__up = true); ws.onclose = () => setTimeout(go, 150); }; go();`,
    visit: async (p, st) => {
      const lines = ["$ npm ci", "added 412 packages in 6 s", "$ npm run lint", "0 problems", "$ npm run build", "vite building for production", "transforming modules", "rendering chunks", "dist/index.html written", "dist/assets/index.js written", "$ npm test", "14 test files found", "running suite: cart", "running suite: login", "running suite: search"];
      await each([...lines, "Tests 212 passed in 9.31 s"], 60, (l) => say(st.s, { line: l }));
      await W(200); st.s.close();
      while (st.all.length < 2) await W(50); // (a busy machine takes its time to connect again)
      await W(300);
      await each([...lines, "Tests 212 passed in 9.12 s"], 8, (l) => say(st.s, { line: l }));
      await W(700);
    },
    result: (p) => p.evaluate(() => document.querySelectorAll("#l div").length),
    ok: (r) => r === 32,
  },
  {
    name: "build log: a third run of the same job, now that GenClass knows what the page does with copies",
    ...one,
    ws: (st, s) => (st.s = s),
    html: `<pre id="l"></pre>`,
    get app() { return cases.find((c) => c.name.startsWith("build log: the job")).app; },
    visit: async (p, st) => {
      const lines = ["$ npm ci", "added 412 packages in 6 s", "$ npm run lint", "0 problems", "$ npm run build", "vite building for production", "transforming modules", "rendering chunks", "dist/index.html written", "dist/assets/index.js written", "$ npm test", "14 test files found", "running suite: cart", "running suite: login", "running suite: search"];
      for (const t of ["9.31", "9.12", "9.44"]) { await each([`Run started at ${t}`, ...lines, `Tests 212 passed in ${t} s`].slice(t === "9.31" ? 0 : 1), t === "9.31" ? 60 : 8, (l) => say(st.s, { line: l })); await W(700); if (t !== "9.44") { st.s.close(); await W(500); } }
    },
    result: async (p) => ({ lines: (await rows(p, "#l div")).length }),
    ok: (r) => r.lines === 49,
  },
  {
    name: "build log: another job is opened on the same socket a moment after the second run began",
    ws: (st, s) => { st.s = s; s.on("message", (d) => { if (String(d).includes("deploy")) each(["deploying to eu-west", "health check passed"], 30, (l) => say(s, { line: l })); }); },
    routes: one.routes,
    html: `<button id="b">deploy</button><h1>build</h1><pre id="l"></pre>`,
    app: `let ws; const l = document.querySelector("#l"); const go = () => { ws = new WebSocket("ws://" + location.host + "/log"); ws.onmessage = (e) => { const m = JSON.parse(e.data); const d = document.createElement("div"); d.textContent = m.line; l.append(d); }; ws.onopen = () => (window.__up = true); ws.onclose = () => setTimeout(go, 150); }; go();
      document.querySelector("#b").onclick = () => { document.querySelector("h1").textContent = "deploy"; l.replaceChildren(); ws.send(JSON.stringify({ watch: "deploy" })); };`,
    visit: async (p, st) => {
      const lines = ["$ npm ci", "added 412 packages in 6 s", "$ npm run lint", "0 problems", "$ npm run build", "vite building for production", "transforming modules", "rendering chunks", "dist/index.html written", "dist/assets/index.js written", "$ npm test", "14 test files found"];
      await each([...lines, "Tests 212 passed in 9.31 s"], 70, (x) => say(st.s, { line: x }));
      await W(300); st.s.close(); await W(500);
      await each([...lines, "Tests 212 passed in 9.12 s"], 8, (x) => say(st.s, { line: x }));
      await W(120); await p.click("#b"); await W(2500);
    },
    result: (p) => rows(p, "#l div"),
    ok: (r) => r.length === 2,
  },
  {
    name: "history: a colleague restores an earlier revision of the text",
    ...one,
    html: `<article id="t"></article>`,
    app: socket(`document.querySelector("#t").textContent = m.text;`),
    visit: async (p, st) => {
      const t = (i) => `Terms, wording number ${i}: delivery within ${i + 3} days.`;
      await each(range(1, 14), 150, (i) => say(st.s, { doc: "terms", rev: i, text: t(i) }));
      say(st.s, { doc: "terms", rev: 7, text: t(7) });
      await W(500);
    },
    result: (p) => text(p, "#t"),
    ok: (r) => r.includes("number 7"),
  },
  {
    name: "history: a revision is restored a second after it was saved, and says when it was saved",
    ...one,
    html: `<article id="t"></article>`,
    app: socket(`document.querySelector("#t").textContent = m.text;`),
    visit: async (p, st) => {
      const revs = [];
      const save = (i) => (revs[i] = { doc: "terms", rev: i, text: `Terms, wording number ${i}: delivery within ${i + 3} days.`, savedAt: new Date().toISOString() });
      for (let i = 1; i <= 24; i++) { say(st.s, save(i)); await W(250); }
      say(st.s, revs[21]);
      await W(700);
    },
    result: (p) => text(p, "#t"),
    ok: (r) => r.includes("number 21"),
  },
  {
    name: "nurse calls: sent again every half second until taken, with the time each call began",
    ...one,
    html: `<ul id="l"></ul>`,
    app: `${socket(`const li = document.createElement("li"); li.textContent = "Room " + m.room + " rings"; document.querySelector("#l").append(li);`)}`,
    visit: async (p, st) => {
      for (let i = 1; i <= 12; i++) {
        const call = { call: i, room: 100 + ((i * 7) % 60), since: new Date().toISOString() };
        for (let k = 0; k < [1, 4, 2][i % 3]; k++) { say(st.s, call); await W(500); }
      }
      await W(400);
    },
    result: (p) => rows(p, "#l li"),
    ok: (r) => r.length === 28,
  },
  {
    name: "nurse calls: most are taken at the first ring, now and then one rings twice",
    ...one,
    html: `<ul id="l"></ul>`,
    app: `${socket(`const li = document.createElement("li"); li.textContent = "Room " + m.room + " rings"; document.querySelector("#l").append(li);`)}`,
    visit: async (p, st) => {
      for (let i = 1; i <= 36; i++) {
        const call = { call: i, room: 100 + i, since: new Date().toISOString() };
        say(st.s, call); await W(150);
        if (i === 12 || i === 30) { await W(350); say(st.s, call); await W(150); }
      }
      await W(400);
    },
    result: async (p) => ({ rings: (await rows(p, "#l li")).length }),
    ok: (r) => r.rings === 38,
  },
  {
    name: "shared text: two write, each message has the time of its writer's clock, and one of them is 2 s behind",
    ...one,
    html: `<p id="t">Text</p>`,
    app: `${socket(`document.querySelector("#t").textContent = m.text;`)}`,
    visit: async (p, st) => {
      for (let i = 1; i <= 30; i++) {
        const bo = i === 12 || i === 21 || i === 30;
        say(st.s, { doc: 7, text: "Wording " + i, editedAt: new Date(Date.now() - (bo ? 2000 : 0)).toISOString() });
        await W(250);
      }
      await W(400);
    },
    result: async (p) => ({ text: await p.textContent("#t") }),
    ok: (r) => r.text === "Wording 30",
  },
];

export default cases;
