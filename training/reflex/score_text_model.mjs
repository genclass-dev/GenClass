// Score the shipped text model (the baseline) on simulator rows: node score_text_model.mjs <rows.jsonl> <model dir> <out.jsonl> [shard] [shards] [limit]
// Writes {id, action: {name: p}, diagnosis: {name: p}, ms} per decision row, through the runtime's own model host.
import { createReadStream, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const [rows, dir, out, shard = "0", shards = "1", limit = "1e9"] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const { loadModelDecider } = await import(join(here, "../../sim/dist", process.env.ONPOLICY ?? "onpolicy.js"));
const { host } = await loadModelDecider(dir);
const w = createWriteStream(out);
let i = 0, n = 0;
for await (const line of createInterface({ input: createReadStream(rows) })) {
  if (!line || i++ % Number(shards) !== Number(shard)) continue;
  const r = JSON.parse(line);
  if (r.meta.trigger === "ask") continue;
  const t = performance.now();
  const a = await host.evaluate({ trigger: r.meta.trigger, state: r.state, questions: r.questions });
  w.write(JSON.stringify({ id: r.id, action: a.action?.probabilities ?? null, diagnosis: a.diagnosis?.probabilities ?? null, ms: Math.round((performance.now() - t) * 100) / 100 }) + "\n");
  if (++n >= Number(limit)) break;
}
await new Promise((r) => w.end(r));
host.dispose?.();
console.log(`${n} rows scored`);
process.exit(0);
