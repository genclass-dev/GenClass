// node parity.mjs <weights.ts> <parity.json>: largest difference from PyTorch over the same rounded weights, and the time
// per decision. Bundles src/reflex/net.ts as it is now, so it needs no build. Fails on a difference that is more than rounding.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const runtime = join(dirname(fileURLToPath(import.meta.url)), "../../packages/runtime");
const { buildSync } = createRequire(join(runtime, "package.json"))("esbuild");
const js = buildSync({ entryPoints: [join(runtime, "src/reflex/net.ts")], bundle: true, format: "esm", write: false }).outputFiles[0].text;
const { createNet } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const src = readFileSync(resolve(process.argv[2]), "utf8");
const WEIGHTS = JSON.parse(src.slice(src.indexOf("= {") + 2, src.lastIndexOf(";")));
const rows = JSON.parse(readFileSync(process.argv[3], "utf8"));
const t0 = performance.now();
const net = createNet(WEIGHTS);
const t1 = performance.now();
let dg = 0, dd = 0, heads = new Set();
for (const r of rows) {
  const o = net.run(r.features, r.trigger);
  for (const a in o.gain) if (a in r.gain) heads.add(`${r.trigger}/${a}`), (dg = Math.max(dg, Math.abs(o.gain[a] - r.gain[a])));
  for (const k in o.diagnosis) dd = Math.max(dd, Math.abs(o.diagnosis[k] - r.diagnosis[k]));
}
const ts = [];
for (let i = 0; i < 20; i++) for (const r of rows) { const a = performance.now(); net.run(r.features, r.trigger); ts.push(performance.now() - a); }
ts.sort((a, b) => a - b);
console.log(JSON.stringify({ rows: rows.length, heads: heads.size, maxGainDiff: +dg.toFixed(4), maxDiagDiff: +dd.toFixed(4), unpackMs: +(t1 - t0).toFixed(2), p50us: +(ts[ts.length >> 1] * 1000).toFixed(1), p99us: +(ts[Math.floor(ts.length * 0.99)] * 1000).toFixed(1), bytes: net.bytes }));
if (!(dg < 0.02 && dd < 0.005)) { console.error("JavaScript and PyTorch disagree"); process.exit(1); }
