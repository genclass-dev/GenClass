// Dev tool: what a batch of trajectories teaches. How long it took, which questions it asked about which requests, what
// was offered, what the names of late answers were. For comparing the simulator before and after a change.
//   node sim/dist/shares.js --seed 700000000 --n 1000 [--shard 0/2] [--short] [--kinds record,booking] --out rows.jsonl
//   node sim/dist/shares.js --sum a.jsonl b.jsonl

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateTrajectory, type GenOptions } from "../gen/trajectory.js";
import type { FeatureFn } from "../run/runner.js";
import { realRuntimeFactory, setSenses } from "../run/rt.js";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? (args[i + 1] ?? "") : d;
};

interface Line {
  seed: number;
  ms: number;
  runs: number;
  skipped?: string;
  drops: Record<string, number>;
  p: { t: string; m?: string; key?: boolean; x?: boolean; d?: string; off: string[]; no?: Record<string, string>; best?: string; c?: Record<string, number>; f?: string; pat: string[]; late?: boolean; flip?: number; w?: Record<string, number> }[];
}

async function run(): Promise<void> {
  const chunk = join(dirname(fileURLToPath(import.meta.url)), "reflex", "index.js");
  const reflex = (await import(chunk)) as { reflexFeatures: FeatureFn };
  setSenses(reflex as never);
  const factory = await realRuntimeFactory();
  const kinds = opt("kinds");
  const o: GenOptions = { factory, runtimeName: "real", maxPoints: Number(opt("max-points", "6")), askRows: false, testKeep: 1, exploreScale: 1, features: reflex.reflexFeatures, ...(args.includes("--short") ? { short: true } : {}), ...(opt("earlier") ? { earlier: Number(opt("earlier")) } : {}), ...(opt("triggers") ? { triggers: opt("triggers").split(",") } : {}), ...(opt("split") ? { split: opt("split") } : {}), ...(opt("extra") ? { extra: Number(opt("extra")) } : {}), ...(kinds ? { kinds: kinds.split(",") } : {}) } as GenOptions;
  const [shard, shards] = opt("shard", "0/1").split("/").map(Number) as [number, number];
  const out = opt("out");
  writeFileSync(out, "");
  const seed0 = Number(opt("seed", "700000000"));
  for (let i = shard; i < Number(opt("n", "100")); i += shards) {
    const t0 = process.cpuUsage();
    const r = await generateTrajectory(seed0 + i, o);
    const line: Line = { seed: seed0 + i, ms: Math.round((process.cpuUsage(t0).user + process.cpuUsage(t0).system) / 1000), runs: r.runs, ...(r.skipped ? { skipped: r.skipped } : {}), drops: r.drops, p: [] };
    for (const row of r.rows) {
      const m = row.meta as { trigger: string; request?: { method: string; idempotencyKey: boolean }; diagnosis?: string; best?: string; costs?: Record<string, number>; not_offered?: Record<string, string>; subject_feature?: string; patterns: string[] };
      const f = row.features ?? {};
      const w: Record<string, number> = {};
      for (const [k, v] of Object.entries(f)) if (/^[wujr]\./.test(k)) w[k] = v;
      line.p.push({
        t: m.trigger,
        ...(m.request ? { m: m.request.method, ...(m.request.idempotencyKey ? { key: true } : {}) } : {}),
        ...(f["q.fetch"] === 0 ? { x: true } : {}),
        ...(m.diagnosis ? { d: m.diagnosis } : {}),
        off: Object.keys(m.costs ?? {}),
        ...(m.not_offered ? { no: m.not_offered } : {}),
        ...(m.best ? { best: m.best } : {}),
        ...(m.costs ? { c: m.costs } : {}),
        ...(m.subject_feature ? { f: m.subject_feature } : {}),
        pat: m.patterns.filter((x) => x.startsWith(`${m.subject_feature}/`)).map((x) => x.slice(x.indexOf("/") + 1)),
        ...(Object.keys(f).some((k) => k.startsWith("y.")) ? { late: true } : {}),
        ...(f["y.flipped"] ? { flip: 1 } : {}),
        ...(Object.keys(w).length ? { w } : {}),
      });
    }
    appendFileSync(out, JSON.stringify(line) + "\n");
  }
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
const count = <T,>(xs: T[], f: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(f(x), (m.get(f(x)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]);
};
const list = (xs: [string, number][], n = 12) => xs.slice(0, n).map(([k, v]) => `${k} ${v}`).join(", ");

function sum(files: string[]): void {
  const lines = files.flatMap((f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line));
  const ps = lines.flatMap((l) => l.p);
  const ran = lines.filter((l) => !l.skipped);
  console.log(`${lines.length} trajectories, ${lines.reduce((a, l) => a + l.runs, 0)} runs, ${ps.length} rows, ${(lines.reduce((a, l) => a + l.ms, 0) / 1000 / lines.length * 1000).toFixed(0)} processor seconds per 1,000 trajectories; skipped ${lines.length - ran.length}`);
  const drops: Record<string, number> = {};
  for (const l of lines) for (const [k, v] of Object.entries(l.drops)) drops[k] = (drops[k] ?? 0) + v;
  console.log(`drops ${JSON.stringify(drops)} skipped ${list(count(lines.filter((l) => l.skipped), (l) => l.skipped!.slice(0, 60)))}`);
  console.log(`rows by trigger: ${list(count(ps, (p) => p.t))}`);
  const F = ps.filter((p) => p.t === "failure" && p.m);
  const m = (p: Line["p"][number]) => `${p.m}${p.key ? "+key" : ""}`;
  console.log(`\nfailure rows ${F.length}; retry on offer ${pct(F.filter((p) => p.off.includes("retry")).length, F.length)}, check ${pct(F.filter((p) => p.off.includes("check")).length, F.length)}, nothing but deliver ${pct(F.filter((p) => p.off.length < 2).length, F.length)}`);
  for (const [k, n] of count(F, m)) {
    const g = F.filter((p) => m(p) === k);
    const gain = (a: string) => {
      const xs = g.filter((p) => p.c && a in p.c).map((p) => p.c!.deliver! - p.c![a]!);
      return xs.length ? `${a} offered ${xs.length}, mean gain ${(xs.reduce((x, y) => x + y, 0) / xs.length).toFixed(2)}, helps ${pct(xs.filter((x) => x > 0.3).length, xs.length)}, hurts ${pct(xs.filter((x) => x < -0.3).length, xs.length)}` : "";
    };
    console.log(`  ${k.padEnd(10)} ${String(n).padStart(5)}  xhr ${pct(g.filter((p) => p.x).length, n)}  ${["retry", "check", "serve_cached"].map(gain).filter(Boolean).join("; ")}`);
  }
  console.log(`  names: ${list(count(F, (p) => p.d ?? "-"))}`);
  console.log(`  why no retry (POST, PATCH): ${list(count(F.filter((p) => p.no?.retry && /POST|PATCH/.test(p.m!)), (p) => p.no!.retry!.slice(0, 70)), 8)}`);
  const L = ps.filter((p) => p.t === "delivery" && p.late);
  const unguarded = L.filter((p) => p.pat.some((x) => /noguard|guard:none|noseq|no-guard|parallel|apply-all/.test(x)));
  const names = (g: Line["p"]) => `${g.length} rows, healthy ${pct(g.filter((p) => (p.d ?? "expected") === "expected").length, g.length)}: ${list(count(g, (p) => p.d ?? "-"))}`;
  console.log(`\nlate answers: ${names(L)}`);
  console.log(`  apps without a guard: ${names(unguarded)}`);
  for (const [k] of count(unguarded, (p) => p.f ?? "?")) console.log(`    ${k.padEnd(14)} ${names(unguarded.filter((p) => (p.f ?? "?") === k))}`);
  console.log(`  seen flips: ${names(L.filter((p) => p.flip))}`);
  console.log(`writes among all rows with a request: ${pct(ps.filter((p) => p.m && p.m !== "GET").length, ps.filter((p) => p.m).length)}; XHR ${pct(ps.filter((p) => p.x).length, ps.filter((p) => p.m).length)}`);
}

if (args.includes("--sum")) sum(args.slice(args.indexOf("--sum") + 1));
else await run();
process.exit(0);
