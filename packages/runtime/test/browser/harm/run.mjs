// Runs the cases of cases/*.mjs: see lab.mjs. Exit code 1 when a correct app was harmed.
import { readdirSync } from "node:fs";
import { close, visit } from "./lab.mjs";

const args = process.argv.slice(2);
/** --name value, or undefined. */
const opt = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined);
/** --times 3: every case that often. --mode observe: what is reported counts too (`quiet`). --level eager. --slow 6: the CPU. --engine 500: its files come so much later. */
const times = Number(opt("--times") ?? 1), workers = Number(opt("--workers") ?? 1);
const [mode, level, slow, engine] = [opt("--mode"), opt("--level"), opt("--slow"), opt("--engine")];
/** --not whole: without the files or cases that have this in their name. */
const not = opt("--not");
const show = args.includes("--show");
/** --model: only the network decides, with the weights and the gate of src/reflex/weights.ts. */
const model = args.includes("--model");
// (a case with `model: true` is for --model only: what is offered there is only right when it is judged)
/** --auto: every case with the one-line install (dist/auto.js), not only those that say so. --trace: what the page showed when. */
/** --checks: with the checks of a visit (src/visit); what they find is printed as "TOLD <case>: <message>", and somebody has to look at it. A case that `tells` has the bug of that check: only with --checks, "MISSED" when it is not found. */
const o = { checks: args.includes("--checks"), auto: args.includes("--auto"), trace: args.includes("--trace"), mode, level, ...(slow ? { slow: Number(slow) } : {}), ...(engine ? { engine: Number(engine) } : {}) };
const want = args.filter((a) => !a.startsWith("--")).join(" ");
const here = new URL("cases/", import.meta.url);

/** What the page showed only with GenClass, or more than 100 ms later: [after event, ms since it, for how long, text]. */
function apart(a, b) {
  const out = [];
  const first = new Map();
  for (const [n, ms, text] of a) if (!first.has(text)) first.set(text, [n, ms]);
  b.forEach(([n, ms, text], i) => {
    const next = b[i + 1];
    const f = first.get(text);
    const long = next ? (next[0] === n ? next[1] - ms : `until event ${next[0]}`) : "to the end";
    if (!f) out.push(`only with it, after event ${n} +${ms} ms, ${long}: ${text.slice(0, 160)}`);
    else if (f[0] < n || ms - f[1] > 100) out.push(`later: event ${n} +${ms} ms, without it event ${f[0]} +${f[1]} ms: ${text.slice(0, 160)}`);
    first.set(text, [Infinity, Infinity]);
  });
  for (const [text, [n, ms]] of first) if (n !== Infinity) out.push(`only without it, after event ${n} +${ms} ms: ${text.slice(0, 160)}`);
  return out;
}

let harmed = 0, all = 0, limits = 0;
const todo = [];
for (const f of readdirSync(here).filter((x) => x.endsWith(".mjs")).sort())
  for (const c of (await import(new URL(f, here))).default) if ((!c.model || model) && (!c.tells || o.checks) && (!want || `${f} ${c.name}`.includes(want)) && !(not && `${f} ${c.name}`.includes(not))) for (let k = 0; k < times; k++) todo.push([f, c]);

async function one(f, c) {
  const out = [];
  const say = (x) => out.push(x);
  all++;
  let a, b;
  try {
    [a, b] = await Promise.all([visit(c, false, false, o), visit(c, true, model, o)]);
  } catch (e) {
    return console.log(`ERROR   ${f} ${c.name}: ${String(e).slice(0, 300)}`);
  }
  // where GenClass did nothing it may have been the busy machine: then it has to go wrong once more, in two tries
  for (let i = 0; i < 2 && a.ok && !b.ok && !b.did.length; i++) {
    const [x, y] = await Promise.all([visit(c, false, false, o), visit(c, true, model, o)]);
    if (!x.ok || !y.ok) { [a, b] = [x, y]; break; }
    if (i) { say(`(once wrong, twice right, nothing done: ${c.name})`); b = y; }
  }
  // (in observe nothing is done: what is reported of an app where nothing is wrong is the harm)
  const loud = mode === "observe" && c.quiet && b.told.length > 0;
  const word = !a.ok ? "INVALID" : !b.ok ? (c.limit ? "LIMIT  " : "HARMED ") : loud ? "TOLD   " : "same   ";
  if (a.ok && !b.ok && c.limit) limits++;
  else if (a.ok && (!b.ok || loud)) harmed++;
  say(`${word} ${f} ${c.name}`);
  const right = (d) => c.tells && d.includes(c.tells);
  for (const d of b.checks) say(`${right(d) ? "FOUND" : "TOLD"} ${f} ${c.name}: ${d}`);
  if (c.tells && !b.checks.some(right)) (harmed++, say(`MISSED ${f} ${c.name}: ${c.tells}`));
  if (show || word !== "same   ") {
    say(`   without: ${JSON.stringify(a.result)}\n   with:    ${JSON.stringify(b.result)}`);
    for (const d of b.did) say(`   GenClass: ${d}`);
    for (const d of b.told) if (mode === "observe" || show) say(`   told: ${d}`);
    if (show) say(`   asked: ${JSON.stringify(b.asked)}\n   decided:\n     ${b.decided.join("\n     ")}\n   not done: ${JSON.stringify(b.why)}\n   found: ${JSON.stringify(b.found)}\n   stores: ${b.stores.join(", ")}\n   requests with:\n     ${b.hits.map((h) => h.replace(/[^\x20-\x7e]+/g, "?").slice(0, 300)).join("\n     ")}\n   errors: ${[...a.errors, ...b.errors]}`);
  } else say(`   ${JSON.stringify(b.result)}${b.did.length ? ` (${b.did.length} repairs)` : " (nothing done)"}`);
  if (o.trace) for (const x of apart(a.shown, b.shown)) say(`   page: ${x}`);
  console.log(out.join("\n"));
}
// --workers 2: so many cases side by side (two visits each)
await Promise.all(Array.from({ length: workers }, async () => { while (todo.length) await one(...todo.shift()); }));
console.log(`${harmed} of ${all} correct apps harmed${limits ? `, and ${limits} that is a known limit` : ""}`);
await close();
process.exit(harmed ? 1 : 0);
