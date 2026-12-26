// Whole visits, start to end, through the library as an app has it (its defaults, nothing forced): what a visitor
// ends up with when nothing decides, and when a model does. One JSON line per visit.
//
//   node dist/visits.js --out v.jsonl --seed 970000000 --n 400 [--shard 0/4] [--split test]
//        --model none|reflex|<r17 export dir> [--mode guard|heal] [--level balanced] [--ms 332] [--no-late] [--short]
//        [--extra 0.25] (share of the visits with a later feature kind)
//   node dist/visits.js --sum none.jsonl [with.jsonl]   what went wrong per kind of app, how much of it was repaired,
//                                                       how many right visits were made wrong
//
// GENCLASS_RUNTIME=<dist/index.js> runs another build of the library (the released one).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashAll, Rng } from "./rng.js";
import { buildScenario, splitOf } from "./world/scenario.js";

import { PASSIVE } from "./types.js";
import { runScenario } from "./run/runner.js";
import { runCost } from "./oracle/cost.js";
import { realRuntimeFactory, setSenses } from "./run/rt.js";
import { visitTable, type Visit } from "./visit-table.js";
import type { DecisionProvider, EvaluateRequest, Answer } from "./types.js";

const arg = (k: string, d = ""): string => {
  const i = process.argv.indexOf(`--${k}`);
  return i < 0 ? d : (process.argv[i + 1] ?? "");
};
const out = arg("out");
const seed0 = Number(arg("seed", "970000000"));
const n = Number(arg("n", "100"));
const [shard, shards] = arg("shard", "0/1").split("/").map(Number) as [number, number];
const want = arg("split", "test");
const which = arg("model", "none");
const mode = arg("mode", "guard") as "observe" | "guard" | "heal";
const level = arg("level");
const ms = Number(arg("ms", "0"));
const short = process.argv.includes("--short");
const extra = Number(arg("extra", "0"));

if (process.argv.includes("--sum")) {
  const files = process.argv.slice(process.argv.indexOf("--sum") + 1);
  const [a, b] = files.map((f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visit)) as [Visit[], Visit[]?];
  console.log(visitTable(a, b));
  process.exit(0);
}

const factory = await realRuntimeFactory();
let model: DecisionProvider | null = null;
let late = false;
const chunk = join(dirname(fileURLToPath(import.meta.url)), "reflex", "index.js");
if (which === "reflex") {
  const c = (await import(process.env.REFLEX_CHUNK ?? chunk)) as {
    decide(f: unknown, t: string, q: unknown): Record<string, Answer>;
    reflexFeatures(e: unknown, s: unknown): unknown;
    load(): Promise<{ gate: unknown; version: string }>;
    Late: unknown;
  };
  const info = await c.load();
  setSenses(c as never);
  late = !process.argv.includes("--no-late");
  const now = (r: EvaluateRequest, x: { env: unknown; spec: unknown }) => c.decide(c.reflexFeatures(x.env, x.spec), r.trigger, r.questions);
  model = { status: { state: "ready", model: "GenClass Reflex", ...info }, ready: () => Promise.resolve(), senses: true, now, evaluate: async () => ({}) } as unknown as DecisionProvider;
} else if (which !== "none") {
  const { loadModelDecider } = await import("./run/onpolicy.js");
  model = (await loadModelDecider(which)).host;
}
if (out && !existsSync(out)) writeFileSync(out, "");
let done = 0;
for (let i = 0; done < n; i++) {
  const seed = seed0 + i;
  const scn = buildScenario(seed, { ...(short ? { duration: new Rng(hashAll("short", seed)).float(4000, 20000) } : {}), ...(extra ? { extra } : {}) });
  if (splitOf(scn) !== want) continue;
  if (done++ % shards !== shard) continue;
  try {
    const ideal = await runScenario(scn, { ideal: true, serverTimeline: true });
    const ran: Record<string, number> = {};
    let asked = 0;
    const real = await runScenario(scn, {
      ideal: false, factory,
      visit: {
        model, mode, late, ...(level ? { aggressiveness: level } : {}), ...(ms ? { ms } : {}),
        onDecide: (d) => {
          asked++;
          const r = (d.ran ?? (d.executed ? d.action : undefined)) as string | undefined;
          if (r && r !== PASSIVE[d.trigger as string]) ran[`${d.trigger}/${r}`] = (ran[`${d.trigger}/${r}`] ?? 0) + 1;
        },
      },
    });
    if (ideal.internalErrors.length || real.internalErrors.length) continue;
    const c = runCost(real, ideal, 0, real.tStop, true);
    appendFileSync(out, JSON.stringify({ seed, sight: scn.sight ?? "atoms", family: scn.family, kinds: scn.features.map((f) => f.kind), s: Math.round(real.tStop / 1000), cost: c, asked, ran }) + "\n");
  } catch (e) {
    appendFileSync(out, JSON.stringify({ seed, error: String((e as Error)?.stack ?? e).slice(0, 300) }) + "\n");
  }
}
process.exit(0);
