// Whole visits, start to end, in real Chromium on virtual time: the same visit (app, flags, network, user, other users)
// without help and with the library as an app has it (its defaults, its own model, nothing forced). One JSON line per
// visit, then the report (visitsum.ts). An interrupted run goes on where it stopped: run the same command again.
//
//   node dist/harness/visits.js --out v.jsonl --rounds 3 [--seed 97000000] [--workers 3]
//   node dist/harness/visits.js --sum v.jsonl [--against heal@old]
//   options: --conds off,none,guard,heal,eager   the conditions. off: the library sees nothing; none: it watches and
//              nothing decides; cautious|heal|eager: heal at that aggressiveness; X@old: X with the apps of --build old=...;
//              once|oracle: no library, but the world skips every second press that could be, or those nobody meant;
//              careful: no library, and a visitor who never presses twice by accident
//            --sight wired|installed|mixed   how the page has GenClass (apps/_shared/way.ts): the app hands it its stores
//              (default), or one line and nothing handed over, or as the seed says. For one condition: heal:installed,
//              none:wired, off:bare (the same stores, no GenClass in the page); --sum compares X:installed with none:installed
//            --also conds.json   more of them: {"loose": {"mode": "heal", "model": "own", "init": {"policy": {...}}}}
//            --build old=<realapps/dist of another checkout>[,...]   the same visits with that build of the library. A build
//              from before there were ways runs wired only; for the others, build these apps with that library:
//              RW_RUNTIME_SRC=<that checkout>/packages/runtime/src RW_DIST=<dir> node build.mjs
//            --apps a,b   --split any|test|dev (default: everything that is not held out; the exam x2-... only with test)
//            --like v0.jsonl (the visits of that file)   --troubles (the newer troubles for every app)
//            --streams only|also   many copies, replays and older messages on every live topic; only: nothing else goes wrong.
//              What they do is the difference to a condition of --also whose page never gets them:
//              {"spared": {"mode": "observe", "model": "none", "without": "both"}} (or "copies", "older")
//            --earlier N (the visitor was there N times before)   --again N (every Nth visit twice, to see it is the same)
//            --show app:seed[,...]   what happened in these visits of --sum's file
// Seeds: a visit is named by its app and seed; an app's seeds do not depend on which other apps there are.

import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashAll } from "../../../sim/src/rng.js";
import { W } from "../../../sim/src/oracle/cost.js";
import { PASSIVE } from "../../../sim/src/types.js";
import type { RunConfig, RunResult, Way } from "../shared/types.js";
import { APPS } from "./apps.gen.js";
import { DIST, Runner } from "./browser.js";
import { clientDist, divergenceArea, pageKey, runCost, serverKey, stateAt, states, storesKey, type State } from "./cost.js";
import { buildScenario, poolOf, scenarioHead, type Scenario } from "./scenario.js";
import { earlierVisits, runConfig, runs } from "./trajectory.js";
import { report, wrong, type Outcome, type Visit } from "./visitsum.js";
import { devtoolsOf, sightArg, stateOf, wayOf, waysIn, type Sight } from "./way.js";

type VisitMode = NonNullable<RunConfig["visit"]>;
interface Opts {
  conds: string[];
  also: Record<string, VisitMode>;
  builds: Record<string, string>;
  troubles: boolean;
  streams?: "only" | "also";
  earlier: number;
  sight: Sight;
}

const MODES: Record<string, VisitMode> = {
  off: { mode: "observe", model: "none", off: true },
  none: { mode: "observe", model: "none" },
  guard: { mode: "guard", model: "own" },
  cautious: { mode: "heal", model: "own", init: { aggressiveness: "cautious" } },
  heal: { mode: "heal", model: "own" },
  eager: { mode: "heal", model: "own", init: { aggressiveness: "eager" } },
  // yardsticks: the world keeps second presses from the app, all that could be, or only those nobody meant
  once: { mode: "observe", model: "none", presses: "all" },
  oracle: { mode: "observe", model: "none", presses: "accidental" },
  careful: { mode: "observe", model: "none" },
};
/** "heal:installed@old" -> how the library runs, how it came into the page, and whose apps are served. */
function condition(c: string, o: Opts): { visit: VisitMode; way?: Way; apps?: string } {
  const [, name = "", way, build] = /^([^:@]+)(?::([^@]+))?(?:@(.+))?$/.exec(c) ?? [];
  const visit = o.also[name] ?? MODES[name];
  if (!visit) throw new Error(`unknown condition ${c}`);
  if (way !== undefined && !["wired", "installed", "bare"].includes(way)) throw new Error(`${c}: wired, installed or bare`);
  if (way === "bare" && !visit.off) throw new Error(`${c}: there is no GenClass in a bare page, only off:bare`);
  if (build !== undefined && !o.builds[build]) throw new Error(`--build ${build}=... is missing`);
  const dist = build === undefined ? DIST : o.builds[build]!;
  for (const w of way ? [way as Way] : o.sight === "mixed" ? (["wired", "installed"] as const) : [o.sight])
    if (!waysIn(dist).includes(w)) throw new Error(`${c}: the apps of ${dist} only run ${waysIn(dist).join(", ")}, not ${w}. Build today's apps with that library: RW_RUNTIME_SRC=<its packages/runtime/src> RW_DIST=<a directory> node build.mjs`);
  return { visit, ...(way ? { way: way as Way } : {}), ...(build !== undefined ? { apps: join(dist, "apps") } : {}) };
}

// ------------------------------------------------------------------------------------------------- one visit
const round = (x: number) => Math.round(x * 1e4) / 1e4;
const count = (xs: string[]): Record<string, number> => {
  const m: Record<string, number> = {};
  for (const x of xs) m[x] = (m[x] ?? 0) + 1;
  return m;
};
/** Lines of `a` that `b` has fewer of. */
function beyond(a: string[], b: string[]): string[] {
  const have = count(b);
  return a.filter((x) => (have[x] ?? 0) <= 0 || (have[x]!--, false)).map((x) => x.slice(0, 160)).slice(0, 12);
}
/** What the visitor can read, without the app's own state. */
const page = (xs: State[]): State[] => xs.map((x) => ({ ...x, stores: {} }));
const short = (x: string): string => createHash("sha1").update(x).digest("hex").slice(0, 10);
/** The requests of a run, in any order. */
const sentKey = (x: RunResult): string => JSON.stringify(x.net.filter((q) => q.dedupedOf === undefined).map((q) => q.sig).sort());
/** Everything about a run but its name and how long it took. */
const same = (x: RunResult): string => createHash("sha1").update(JSON.stringify({ ...x, runId: "", realMs: 0, decided: (x.decided ?? []).map((d) => ({ ...d, latencyMs: 0 })) })).digest("hex");

function troublesOf(scn: Scenario): string[] {
  const n = scn.net;
  const s = n.stream;
  return [
    ...(n.offline?.length ? ["offline"] : []),
    ...(n.savedLost ? ["saved but lost"] : []),
    ...(n.refusals ? ["refused"] : []),
    ...(n.revoke ? ["sign-in ends"] : []),
    ...(s?.dupP ? ["message twice"] : []),
    ...(s?.lateP ? ["message late"] : []),
    ...(s?.lostP ? ["message lost"] : []),
    ...(s?.restarts?.length ? ["stream restarts"] : []),
  ];
}

async function visit(runner: Runner, app: string, seed: number, twice: boolean, o: Opts): Promise<Visit> {
  const scn = buildScenario(seed, APPS.filter((a) => a.name === app), { ...(o.troubles ? { troubles: true } : {}), ...(o.streams ? { streams: o.streams } : {}) });
  const v: Visit = { app, seed, split: scn.split, chaos: scn.chaos, framework: scn.app.framework, troubles: troublesOf(scn), s: Math.round(scn.tEnd / 1000), state: stateOf(scn.app) };
  const devtools = devtoolsOf(seed, scn.app);
  if (devtools !== undefined) v.devtools = devtools;
  const ideal = await runner.run(runConfig(scn, { runId: "ideal", ideal: true }));
  if (!ideal.ok) return { ...v, error: `ideal: ${ideal.error ?? ideal.internalErrors[0]}` };
  if (!ideal.stepsRun || (!ideal.net.length && !ideal.wsMessages)) v.dead = true;
  const is = states(ideal);
  const ip = page(is);
  const words = { ...scn.app, relations: [] };
  // the ideal run's choices go to every condition: the user means the same item whatever is on the page
  const pins = { pins: ideal.pins ?? {}, altPicks: ideal.altPicks ?? {} };
  const kept = new Map<Way, string | undefined>();
  const careful = { ...pins.altPicks, ...Object.fromEntries(scn.steps.filter((s) => s.accidental).map((s) => [s.i, -2])) };
  v.res = {};
  // what the visitor saw in the run where GenClass only watched, for the page without it
  let came: string[] | undefined;
  for (const c of o.conds) {
    const { visit, apps, way = wayOf(seed, o.sight) } = condition(c, o);
    if (o.earlier && !kept.has(way)) kept.set(way, await earlierVisits((x) => runner.run(x), scn, o.earlier, runs(scn, way)));
    const learned = kept.get(way);
    const t0 = Date.now();
    const go = () => runner.run(runConfig(scn, { runId: "visit", visit, ...(visit.whatif ? { net: { ...scn.net, whatif: visit.whatif } } : {}), ...runs(scn, way), ...pins, ...(c === "careful" ? { altPicks: careful } : {}), ...(learned ? { learned } : {}), ...(way === "bare" && came ? { came } : {}) }), 180000, apps ? { apps } : {});
    const x = await go();
    const ms = Date.now() - t0;
    if (!x.ok) {
      v.res[c] = { error: String(x.error ?? x.internalErrors[0]).slice(0, 300) };
      continue;
    }
    if (visit === MODES.none) came ??= x.came;
    if (x.sight !== way) {
      v.res[c] = { error: `the page ran ${x.sight}, not ${way}` };
      continue;
    }
    const xs = states(x);
    const cost = runCost(x, ideal, xs, is, 0, scn.tEnd, scn.app);
    for (const k of Object.keys(cost) as (keyof typeof cost)[]) cost[k] = round(cost[k]!);
    const xp = page(xs);
    const end = stateAt(xp, scn.tEnd);
    const iend = stateAt(ip, scn.tEnd);
    const decided = x.decided ?? [];
    const kind = (d: { about: string }) => d.about;
    const passive = (d: { trigger: string }, a: string) => a === (PASSIVE as Record<string, string>)[d.trigger];
    const did = decided.filter((d) => d.ran && !passive(d, d.ran));
    const found = (x.found ?? []).filter((s) => s.source);
    const r: Outcome = {
      sight: way,
      cost,
      text: round(clientDist(end, iend, words)),
      textS: round(divergenceArea(xp, ip, 0, scn.tEnd, words)),
      errs: x.errorEpisodes.length,
      uncaught: x.uncaught.length,
      sent: x.net.filter((q) => q.dedupedOf === undefined).length,
      steps: [x.stepsRun, x.stepsSkipped],
      ...(x.wsMessages ? { heard: { all: x.wsMessages, ...x.heard } } : {}),
      asked: count(decided.map(kind)),
      ran: count(did.map((d) => `${kind(d)}/${d.ran}`)),
      why: count(decided.filter((d) => !passive(d, d.action) && d.ran !== d.action).map((d) => `${kind(d)}/${d.action}: ${(d.reason ?? "?").replace(/[\d.]+/g, "#").slice(0, 60)}`)),
      ...(x.again?.length ? { second: x.again } : {}),
      ...(x.odd ? { odd: x.odd } : {}),
      ...(did.length ? { acts: did.slice(0, 40).map((d) => ({ t: Math.round(d.t), kind: kind(d), ran: d.ran, subject: d.subject.slice(0, 120) })) } : {}),
      ...(found.length ? { found: found.map((s) => `${s.name} ${s.kind} ${s.source}`) } : {}),
      end: { page: short(pageKey(end)), server: short(serverKey(x.server)), stores: short(storesKey(stateAt(xs, scn.tEnd))), sent: short(sentKey(x)) },
      ms,
    };
    if (wrong(r)) r.diff = { extra: beyond(end.dom, iend.dom), missing: beyond(iend.dom, end.dom) };
    if (twice) r.again = same(await go()) === same(x);
    v.res[c] = r;
  }
  return v;
}

// ------------------------------------------------------------------------------------------------- the pool
const arg = (k: string, d = ""): string => {
  const i = process.argv.indexOf(`--${k}`);
  const x = process.argv[i + 1];
  return i < 0 ? d : x === undefined || x.startsWith("--") ? "true" : x;
};
const read = (f: string): Visit[] => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Visit) : []);

interface Job {
  app: string;
  seed: number;
  twice: boolean;
}

if (process.env.RW_VISITS) {
  const o = JSON.parse(process.env.RW_VISITS) as Opts;
  // a visit is judged from its start to its end, not over the seconds after one decision
  Object.assign(W as Record<string, unknown>, { horizonMs: 1e9, finalMs: 1e9 });
  const runner = new Runner();
  await runner.start();
  process.on("message", async (j: Job | null) => {
    if (!j) {
      await runner.close();
      process.exit(0);
    }
    const v = await visit(runner, j.app, j.seed, j.twice, o).catch((e) => ({ app: j.app, seed: j.seed, error: String((e as Error)?.stack ?? e).slice(0, 400) }) as Visit);
    process.send!({ v });
  });
  process.send!({});
} else {
  const sum = arg("sum");
  const out = sum || arg("out");
  if (!out) throw new Error("--out or --sum required");
  if (!sum) await run(out);
  const lines = read(out);
  const show = arg("show");
  if (show) {
    for (const v of lines.filter((x) => show.split(",").includes(`${x.app}:${x.seed}`))) console.log(JSON.stringify(v, null, 1));
    process.exit(0);
  }
  const conds = [...new Set(lines.flatMap((v) => Object.keys(v.res ?? {})))];
  console.log(report(lines, conds, arg("against") || (conds.some((c) => /^none(:|$)/.test(c)) ? "none" : conds[0]!)));
  process.exit(0);
}

async function run(out: string): Promise<void> {
  const o: Opts = {
    conds: arg("conds", "off,none,guard,heal,eager").split(","),
    also: arg("also") ? (JSON.parse(readFileSync(arg("also"), "utf8")) as Opts["also"]) : {},
    builds: Object.fromEntries(arg("build").split(",").filter(Boolean).map((b) => [b.slice(0, b.indexOf("=")), resolve(b.slice(b.indexOf("=") + 1))])),
    troubles: arg("troubles") === "true",
    ...(arg("streams") ? { streams: arg("streams") as "only" | "also" } : {}),
    earlier: Number(arg("earlier", "0")),
    sight: sightArg(arg("sight"), "wired"),
  };
  for (const c of o.conds) condition(c, o);
  const split = arg("split");
  const again = Number(arg("again", "10"));
  const seed0 = Number(arg("seed", "97000000"));
  const jobs: Job[] = [];
  const add = (app: string, seed: number) => jobs.push({ app, seed, twice: again > 0 && jobs.length % again === 0 });
  if (arg("like")) {
    for (const v of read(arg("like"))) add(v.app, v.seed);
  } else {
    const pool = poolOf(APPS, { ...(arg("apps") ? { apps: arg("apps").split(",") } : {}), split }).filter((a) => existsSync(join(DIST, "apps", a.name, "index.html")));
    const next = new Map(pool.map((a) => [a.name, seed0 + (hashAll("visits", a.name) % 100_000) * 10_000]));
    for (let r = 0; r < Number(arg("rounds", "3")); r++)
      for (const a of pool) {
        const from = next.get(a.name)!;
        for (let s = from; s < from + 2000; s++) {
          const is = scenarioHead(s, [a]).split;
          if (split === "any" || (split ? is === split : is !== "test")) {
            next.set(a.name, s + 1);
            add(a.name, s);
            break;
          }
        }
      }
  }
  const have = new Set(read(out).filter((v) => v.error || o.conds.every((c) => v.res?.[c])).map((v) => `${v.app}|${v.seed}`));
  const todo = jobs.filter((j) => !have.has(`${j.app}|${j.seed}`));
  const total = todo.length;
  console.log(`${total} visits to run (${jobs.length - total} there already), ${o.conds.length} conditions`);
  const t0 = Date.now();
  let n = 0;
  await Promise.all(
    Array.from({ length: Math.min(total, Number(arg("workers", String(Math.max(1, Math.min(3, cpus().length - 2)))))) }, () => new Promise<void>((done) => {
      const ch = fork(fileURLToPath(import.meta.url), [], { env: { ...process.env, RW_VISITS: JSON.stringify(o) }, stdio: ["ignore", "inherit", "inherit", "ipc"] });
      ch.on("message", ({ v }: { v?: Visit }) => {
        if (v) {
          appendFileSync(out, JSON.stringify(v) + "\n");
          if (++n % 50 === 0) console.log(`${n} of ${total}, ${Math.round((Date.now() - t0) / 1000)} s`);
        }
        ch.send((todo.shift() ?? null) as object);
      });
      ch.on("exit", () => done());
    })),
  );
  console.log(`${n} visits in ${Math.round((Date.now() - t0) / 1000)} s\n`);
}
