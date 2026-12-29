// Quick presses that are meant, less than 0.3 s apart: what the network (--model) must hear. Whether it does is a question of
// what the button says and what the page shows of it, so these are for --model only.
import { W } from "../lab.mjs";
const R = `import { useState } from "react"; import { createRoot } from "react-dom/client"; const api = async (method, url, body) => (await fetch(url, { method, body: body && JSON.stringify(body) })).json();`;
const UP = `createRoot(document.getElementById("app")).render(<App />); requestAnimationFrame(() => (window.__up = true));`;
const press = (sel, ...gaps) => async (p) => { await W(300); const b = await p.locator(sel).first().boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down(); await p.mouse.up(); for (const g of gaps) { await W(g); await p.mouse.down(); await p.mouse.up(); } await W(1800); };
/** A number and a button that counts it on, each step saved. `says`: how the button is written. */
const count = (name, says, gap, fast, n = 4) => ({
  name: `${name}: ${n} times, ${gap} ms apart, ${fast > 500 ? "a slow" : "a quick"} server`, lang: "jsx",
  app: `${R} const App = () => { const [n, set] = useState(1); return <main><h1>Tea</h1><b>{n}</b><button id="b" onClick={() => { set((x) => x + 1); api("POST", "/api/cart", { add: 1 }); }}>${says}</button></main>; }; ${UP}`,
  visit: press("#b", ...Array(n - 1).fill(gap)), result: async (p, st) => ({ page: await p.textContent("b"), server: st.log.length }), ok: (r) => r.page === String(n + 1) && r.server === n, fast,
});
export default [
  ...[60, 900].flatMap((fast) => [
    count("stepper +", "+", 250, fast), count("stepper +", "+", 170, fast), count("stepper −", "−", 200, fast), count("add one", "Add one", 230, fast), count("clap", "👏", 180, fast, 6), count("vote", "Vote", 260, fast, 3),
    count("raise the bid", "Bid +10", 280, fast, 3), count("volume up", "Louder", 200, fast), count("next page", "Next", 270, fast, 3),
  ]),
].map((c) => ({ model: true, state: () => ({ log: [] }), routes: (st, q, json) => (st.log.push(q.body ?? {}), json(200, {}, c.fast)), ...c }));
