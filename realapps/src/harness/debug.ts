// Development probe for one scenario:
//   node dist/harness/debug.js --app react-search --seed 3            ideal + base run summary, first situations
//   node dist/harness/debug.js --app react-search --seed 3 --twice    determinism: base run twice, compare
//   node dist/harness/debug.js --app react-search --seed 3 --traj     full trajectory (rows) for this seed
//   node dist/harness/debug.js --app react-search --seed 3 --ways     the ideal run and a visit without help wired, as
//                             installed and without GenClass: where they part, and what GenClass found by itself
//   node dist/harness/debug.js --app react-search --seed 3 --ways heal      the same visit with GenClass acting, wired and as
//                             installed: every question with a choice (--show: every question), what it could choose from,
//                             what ran, the damage
//   --sight installed   run it that way: every use above (apps/_shared/way.ts; default wired)
//   --earlier N   (with --det, --interference) N earlier visits first, whose evidence the runtime starts with
//   --show N   print N decision situations    --steps   print the session    --clean   clean scenario

import { createHash } from "node:crypto";
import { APPS } from "./apps.gen.js";
import { Runner } from "./browser.js";
import { W } from "../../../sim/src/oracle/cost.js";
import { pageKey, runCost, serverDist, serverKey, stateAt, states } from "./cost.js";
import { buildScenario, type Scenario } from "./scenario.js";
import { earlierVisits, generateTrajectory, runConfig, runs } from "./trajectory.js";
import { sightArg, wayOf } from "./way.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** --variant k=v[,k2=v2]: force feature flags (numbers and booleans parsed). */
function applyVariant(sc: { variant: Record<string, unknown>; patterns: string[]; app: { name: string } }): void {
  const v = process.argv[process.argv.indexOf("--variant") + 1];
  if (!process.argv.includes("--variant") || !v) return;
  for (const kv of v.split(",")) {
    const [k, raw] = kv.split("=");
    if (!k || raw === undefined) continue;
    const val: unknown = raw === "true" ? true : raw === "false" ? false : raw !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
    sc.variant[k] = val;
    sc.patterns = sc.patterns.filter((p) => !p.startsWith(`${sc.app.name}/${k}:`)).concat(`${sc.app.name}/${k}:${raw}`);
  }
}
const arg = (n: string, d?: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? d : process.argv[i + 1] && !process.argv[i + 1]!.startsWith("--") ? process.argv[i + 1] : "true";
};
const appName = arg("app");
const seed = Number(String(arg("seed", "1")).split("-")[0]);
const sight = sightArg(arg("sight"), "wired");
/** The same as the generator and visits.js make of --sight. */
const how = (sc: Scenario) => runs(sc, wayOf(sc.seed, sight));
const runner = new Runner();
await runner.start();
/** What the runtime kept of --earlier N visits before this one. */
const kept = async (sc: Scenario): Promise<{ learned?: string }> => {
  const learned = await earlierVisits((c) => runner.run(c), sc, Number(arg("earlier", "0")), how(sc));
  return learned ? { learned } : {};
};
if (arg("det")) {
  // determinism sweep: base run twice per seed, every app (or --app), report any difference
  const [a0, b0] = String(arg("det")).split("-").map(Number);
  const pool = appName ? APPS.filter((a) => appName.split(",").includes(a.name)) : APPS;
  const hash2 = (x: unknown) => createHash("sha1").update(JSON.stringify(x)).digest("hex").slice(0, 12);
  let bad = 0;
  let n = 0;
  for (let sd = a0!; sd <= b0!; sd++) {
    for (const app of pool) {
      const sc = buildScenario(sd, [app]);
      applyVariant(sc);
      const id0 = await runner.run(runConfig(sc, { ...how(sc), runId: "d0", ideal: true }));
      const r1 = await runner.run(runConfig(sc, { ...how(sc), runId: "d1", ...(await kept(sc)), record: true, explore: sc.explore, pins: id0.pins ?? {}, altPicks: id0.altPicks ?? {} }));
      const r2 = await runner.run(runConfig(sc, { ...how(sc), runId: "d2", ...(await kept(sc)), record: true, explore: sc.explore, pins: id0.pins ?? {}, altPicks: id0.altPicks ?? {} }));
      n++;
      if (arg("earlier")) console.log(`  ${app.name} seed ${sd}: late answers ${r1.decisions.filter((d) => d.features?.["y.newer"] || d.features?.["y.older"]).length}, with flips ${r1.decisions.filter((d) => (d.features?.["y.flips"] ?? 0) > 0).length}, with kept ${r1.decisions.filter((d) => (d.features?.["y.kept"] ?? 0) > 0).length}`);
      const same = r1.learned === r2.learned && r1.ok && r2.ok && hash2(r1.decisions.map((d) => [d.fp, d.features])) === hash2(r2.decisions.map((d) => [d.fp, d.features])) && hash2(r1.snapshots) === hash2(r2.snapshots) && hash2(r1.net) === hash2(r2.net) && hash2(r1.server) === hash2(r2.server);
      if (!same) {
        const la = r1.stepLog ?? [];
        const lb = r2.stepLog ?? [];
        const di = la.findIndex((x, j) => x !== lb[j]);
        if (di >= 0) console.log(`  first step difference: A ${la[di]} | B ${lb[di]}`);
        const na = r1.net.map((r) => `${Math.round(r.t0)} ${r.method} ${r.url}`);
        const nb = r2.net.map((r) => `${Math.round(r.t0)} ${r.method} ${r.url}`);
        const ni = na.findIndex((x, j) => x !== nb[j]);
        if (ni >= 0) {
          console.log(`  first net difference: A ${na[ni]} | B ${nb[ni]}`);
          const tt = Math.min(Number(na[ni]?.split(" ")[0] ?? 1e9), Number(nb[ni]?.split(" ")[0] ?? 1e9));
          const near = (l: string[]) => l.filter((x) => Math.abs(Number(x.split("@")[1]!.split(" ")[0]) - tt) < 4000);
          console.log(`  A steps near: ${near(la).join(" || ")}`);
          console.log(`  B steps near: ${near(lb).join(" || ")}`);
          console.log(`  A net near: ${na.filter((x) => Math.abs(Number(x.split(" ")[0]) - tt) < 4000).join(" || ")}`);
          console.log(`  B net near: ${nb.filter((x) => Math.abs(Number(x.split(" ")[0]) - tt) < 4000).join(" || ")}`);
        }
        bad++;
        console.log(`MISMATCH app=${app.name} seed=${sd} ok=${r1.ok}/${r2.ok} decisions=${r1.decisions.length}/${r2.decisions.length} err=${r1.error ?? ""}${r2.error ?? ""}`);
      }
    }
  }
  console.log(`determinism: ${n - bad}/${n} identical`);
  console.log(`runner: ${runner.totalRuns} runs, ${runner.realMs} ms, phases ${JSON.stringify(runner.phases)}`);
  await runner.close();
  process.exit(0);
}
if (arg("interference")) {
  // GenClass must not change an app when its model always picks the passive action: compare the same scenario with
  // the runtime in observe mode (never changes execution) and in heal mode with an all-passive decider.
  const [a0, b0] = String(arg("interference")).split("-").map(Number);
  const pool = appName ? APPS.filter((a) => appName.split(",").includes(a.name)) : APPS;
  const per: Record<string, { n: number; diff: number; dom: number; server: number; note: string[] }> = {};
  for (let sd = a0!; sd <= b0!; sd++) {
    for (const app of pool) {
      const sc = buildScenario(sd, [app], arg("clean") ? { clean: true } : {});
      applyVariant(sc);
      const id0 = await runner.run(runConfig(sc, { ...how(sc), runId: "i0", ideal: true }));
      const learned = await kept(sc);
      const obs = await runner.run(runConfig(sc, { ...how(sc), runId: "obs", mode: "observe", pins: id0.pins ?? {}, altPicks: id0.altPicks ?? {} }));
      const heal = await runner.run(runConfig(sc, { ...how(sc), runId: "heal", mode: "heal", ...learned, pins: id0.pins ?? {}, altPicks: id0.altPicks ?? {} }));
      const r = (per[app.name] ??= { n: 0, diff: 0, dom: 0, server: 0, note: [] });
      r.n++;
      const so = states(obs);
      const sh = states(heal);
      const fo = so[so.length - 1]!;
      const fh = sh[sh.length - 1]!;
      const domDiff = JSON.stringify(fo.dom) !== JSON.stringify(fh.dom);
      // content comparison (timestamps ignored): holds shift createdAt/updatedAt without changing what was stored
      const srvDiff = serverDist(obs.server, heal.server) > 0;
      if (domDiff || srvDiff) {
        const na = obs.net.map((x) => `${Math.round(x.t0)} ${x.method} ${x.url}`);
        const nb = heal.net.map((x) => `${Math.round(x.t0)} ${x.method} ${x.url}`);
        const ni = na.findIndex((x, j) => x.split(" ").slice(1).join(" ") !== (nb[j] ?? "").split(" ").slice(1).join(" "));
        if (r.note.length < 2 && ni >= 0) r.note.push(`seed ${sd}: first differing request #${ni}: observe ${na[ni]} | heal ${nb[ni] ?? "-"}`);
        r.diff++;
        if (domDiff) r.dom++;
        if (srvDiff) r.server++;
        if (r.note.length < 2) r.note.push(`seed ${sd}: steps ${obs.stepsRun}/${obs.stepsSkipped} vs ${heal.stepsRun}/${heal.stepsSkipped}; dom ${fo.dom.length} vs ${fh.dom.length} lines`);
      }
    }
  }
  let tot = 0;
  let bad = 0;
  for (const [a, r] of Object.entries(per)) {
    tot += r.n;
    bad += r.diff;
    console.log(`${a.padEnd(28)} ${r.diff}/${r.n} changed (dom ${r.dom}, server ${r.server}) ${r.note.join(" | ")}`);
  }
  console.log(`interference: ${bad}/${tot} runs changed by GenClass with an all-passive model`);
  await runner.close();
  process.exit(0);
}
if (arg("ways")) {
  const pick = (stores: Record<string, unknown>, path: string) => path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], stores);
  /** "store.field" of every field in which two values of a store differ. */
  const fieldsApart = (store: string, p: unknown, q: unknown): string[] => {
    if (JSON.stringify(p) === JSON.stringify(q)) return [];
    if (!p || !q || typeof p !== "object" || typeof q !== "object") return [store];
    return [...new Set([...Object.keys(p), ...Object.keys(q)])].filter((k) => JSON.stringify((p as Record<string, unknown>)[k]) !== JSON.stringify((q as Record<string, unknown>)[k])).map((k) => `${store}.${k}`);
  };
  const [a0, b0] = String(arg("seed", "1")).split("-").map(Number);
  const pool = appName ? APPS.filter((a) => appName.split(",").includes(a.name)) : APPS;
  let [n, same] = [0, 0];
  // the damage of the whole visit, as visits.js has it
  Object.assign(W as Record<string, unknown>, { horizonMs: 1e9, finalMs: 1e9 });
  for (let sd = a0!; sd <= (b0 ?? a0!); sd++)
    for (const app of pool) {
      const sc = buildScenario(sd, [app]);
      applyVariant(sc);
      const watch = { mode: "observe", model: "none" } as const;
      const ideal = await runner.run(runConfig(sc, { runId: "ideal", ideal: true }));
      const pins = { pins: ideal.pins ?? {}, altPicks: ideal.altPicks ?? {} };
      const idealI = await runner.run(runConfig(sc, { runId: "ideal", ideal: true, ...runs(sc, "installed") }));
      const wired = await runner.run(runConfig(sc, { runId: "visit", visit: watch, ...pins, ...runs(sc, "wired") }));
      const installed = await runner.run(runConfig(sc, { runId: "visit", visit: watch, ...pins, ...runs(sc, "installed") }));
      const bare = await runner.run(runConfig(sc, { runId: "visit", visit: { ...watch, off: true }, ...pins, ...runs(sc, "bare"), came: wired.came ?? [] }));
      for (const [what, x, y] of [["ideal, installed", ideal, idealI], ["visit, installed", wired, installed], ["visit, bare", wired, bare]] as const) {
        const [xs, ys] = [states(x), states(y)];
        const [xe, ye] = [xs[xs.length - 1]!, ys[ys.length - 1]!];
        const sent = (r: typeof x) => r.net.map((q) => `${Math.round(q.t0)} ${q.sig}`);
        const parted: string[] = [];
        if (!y.ok) parted.push(`failed: ${y.error}`);
        if (pageKey(xe) !== pageKey(ye)) parted.push("page");
        if (serverKey(x.server) !== serverKey(y.server)) parted.push("server");
        for (const k of new Set([...Object.keys(xe.stores), ...Object.keys(ye.stores)])) if (JSON.stringify(xe.stores[k]) !== JSON.stringify(ye.stores[k])) parted.push(`store ${k}`);
        const i = sent(x).findIndex((q, j) => q !== sent(y)[j]);
        const did = (r: typeof x) => r.stepLog ?? [];
        const j = did(x).findIndex((q, k) => q !== did(y)[k]);
        if (j >= 0 || did(x).length !== did(y).length) parted.push(`the visitor: ${did(x)[j]} | ${did(y)[j]}`);
        if (i >= 0 || x.net.length !== y.net.length) parted.push(`request ${i}: ${sent(x)[i]} | ${sent(y)[i]}`);
        // how long the two were apart on the way, and what was apart first
        const ts = [...new Set([...xs, ...ys].map((q) => q.t))].sort((p, q) => p - q);
        let ms = 0;
        const apart: Record<string, number> = {};
        ts.forEach((t, n) => {
          const [p, q] = [stateAt(xs, t), stateAt(ys, t)];
          const f = [...(pageKey(p) === pageKey(q) ? [] : ["page"]), ...Object.keys({ ...p.stores, ...q.stores }).flatMap((k) => fieldsApart(k, p.stores[k], q.stores[k]))];
          if (f.length) ms += (ts[n + 1] ?? sc.tEnd) - t;
          for (const k of f) apart[k] ??= t;
        });
        if (ms > 0) parted.push(`apart for ${ms.toFixed(1)} ms: ${Object.entries(apart).slice(0, 6).map(([k, t]) => `${k} from ${t.toFixed(1)}`).join(", ")}`);
        const c = [x, y].map((r) => runCost(r, ideal, states(r), states(ideal), 0, sc.tEnd, sc.app).total.toFixed(3));
        n++;
        if (!parted.length) same++;
        if (parted.length || arg("show")) console.log(`${app.name}:${sd} ${what}: damage ${c.join(" | ")}; ${parted.join("; ") || "the same"}`);
        const first = Object.entries(apart)[0];
        if (arg("show") && first) {
          const at = (q: typeof xs) => (first[0] === "page" ? stateAt(q, first[1]).dom : pick(stateAt(q, first[1]).stores, first[0]));
          console.log(`    ${first[0]}\n      ${JSON.stringify(at(xs))?.slice(0, 1200)}\n      ${JSON.stringify(at(ys))?.slice(0, 1200)}`);
        }
      }
      const mode = arg("ways");
      if (mode === "heal" || mode === "guard")
        for (const way of ["wired", "installed"] as const) {
          const r = await runner.run(runConfig(sc, { runId: "visit", visit: { mode, model: "own" }, ...pins, ...runs(sc, way) }));
          const c = [way === "wired" ? wired : installed, r].map((q) => runCost(q, ideal, states(q), states(ideal), 0, sc.tEnd, sc.app).total.toFixed(2));
          console.log(`${app.name}:${sd} ${mode}, ${way}: damage ${c.join(" -> ")}`);
          for (const d of r.decided ?? []) if ((d.offered?.length ?? 0) > 1 || arg("show")) console.log(`  ${d.t.toFixed(0).padStart(6)} ${d.about.padEnd(20)} ${d.subject.slice(0, 70).padEnd(70)} [${d.offered!.join(" ")}] ${d.action}${d.ran === d.action ? "" : ` -> ${d.ran} (${d.reason})`} ${d.diagnosis}${d.gain === undefined ? "" : ` gain ${d.gain.toFixed(2)} of ${d.margin?.toFixed(2)}`}`);
        }
      if (arg("show")) console.log(`  found: ${(installed.found ?? []).map((f) => `${f.name} ${f.kind} ${f.source ?? "handed over"}`).join(", ") || "nothing"}`);
    }
  console.log(`${same} of ${n} runs the same as the wired one, all the way`);
  await runner.close();
  process.exit(0);
}
const scn = buildScenario(seed, appName ? APPS.filter((a) => appName.split(",").includes(a.name)) : APPS, arg("clean") ? { clean: true } : {});
applyVariant(scn);
console.log(`app=${scn.app.name} split=${scn.split} chaos=${scn.chaos} variant=${JSON.stringify(scn.variant)} tEnd=${Math.round(scn.tEnd)} steps=${scn.steps.length} ext=${scn.external.length} budget=${scn.budget} explore=${scn.explore}`);
if (arg("steps")) for (const s of scn.steps) console.log(`  step ${s.i} t=${Math.round(s.t)} ${s.kind} ${s.sel}${s.text ? ` "${s.text}"` : ""}${s.value !== undefined ? ` value=${JSON.stringify(s.value)}` : ""}${s.accidental ? " ACCIDENTAL" : ""}${s.when ? ` when=${s.when}` : ""}`);
const hash = (x: unknown) => createHash("sha1").update(JSON.stringify(x)).digest("hex").slice(0, 12);
if (arg("traj") && (String(arg("seed", "1")).includes("-") || (appName ?? "").includes(","))) {
  // lists: --app a,b,c --seed 1-5 --traj  -> one summary line per (app, seed)
  const [s0, s1] = String(arg("seed", "1")).split("-").map(Number);
  let rows = 0;
  let dead = 0;
  let nearly = 0;
  let drops = 0;
  for (const a of (appName ?? "").split(",").filter(Boolean)) {
    for (let sd = s0!; sd <= (s1 ?? s0)!; sd++) {
      const t = await generateTrajectory(sd, APPS, runner, { maxPoints: 6, futures: 3, adaptive: true, testKeep: 1, sight, apps: [a], ...(arg("clean") ? { clean: true } : {}) });
      const st = t.steps;
      const flag = !st ? "" : st.ran === 0 ? " DEAD SESSION" : st.skipped > 3 * st.ran && st.idealSkipped * 2 < st.ran + st.skipped ? " NEARLY DEAD" : "";
      if (flag.includes("DEAD SESSION")) dead++;
      if (flag.includes("NEARLY")) nearly++;
      rows += t.rows.length;
      drops += Object.values(t.drops).reduce((x, y) => x + y, 0);
      console.log(`${a} seed ${sd}: rows=${t.rows.length} decisions=${t.decisions} drops=${JSON.stringify(t.drops)} notes=${JSON.stringify(t.notes)} steps ran=${st?.ran} skipped=${st?.skipped} ${JSON.stringify(st?.why ?? {})} ideal-skipped=${st?.idealSkipped}${flag}${t.skipped ? ` skipped=${t.skipped}` : ""}`);
    }
  }
  console.log(`traj summary: rows=${rows} drops=${drops} dead=${dead} nearly-dead=${nearly}`);
  await runner.close();
  process.exit(0);
}
if (arg("traj")) {
  const t = await generateTrajectory(seed, APPS, runner, { maxPoints: 6, futures: 3, adaptive: true, testKeep: 1, sight, ...(appName ? { apps: [appName] } : {}), ...(arg("clean") ? { clean: true } : {}) });
  const st = t.steps;
  console.log(`traj runs=${t.runs} realMs=${t.realMs} runMs=${t.runMs} decisions=${t.decisions} rows=${t.rows.length} drops=${JSON.stringify(t.drops)} notes=${JSON.stringify(t.notes)} skipped=${t.skipped ?? ""}`);
  if (st) console.log(`steps base ran=${st.ran} skipped=${st.skipped} ${JSON.stringify(st.why)}; ideal skipped=${st.idealSkipped} ${JSON.stringify(st.idealWhy)}${st.ran === 0 ? "  DEAD SESSION" : st.skipped > 3 * st.ran && st.idealSkipped * 2 < st.ran + st.skipped ? "  NEARLY DEAD (> 75% of base steps skipped, ideal healthy)" : ""}`);
  for (const p of t.points) console.log(`   ${p.trigger} diag=${p.diagnosis} best=${p.best} npm=${p.nonPassiveMass} harm=${JSON.stringify(p.harm)} gain=${p.gain} K=${p.futures}`);
  for (const r of t.rows.slice(0, Number(arg("show", "3")))) {
    console.log("----", r.id, JSON.stringify(r.labels), JSON.stringify((r.meta as Record<string, unknown>).costs), (r.meta as Record<string, unknown>).diag_why);
    console.log(JSON.stringify(r.state, null, 1).slice(0, 3000));
  }
} else {
  const ideal = await runner.run(runConfig(scn, { ...how(scn), runId: "ideal", ideal: true }));
  if (arg("dom-at")) {
    const ist = states(ideal);
    for (const t of String(arg("dom-at")).split(",").map(Number)) {
      const s0 = ist.filter((x) => x.t <= t).pop();
      console.log(`ideal dom@${t}: ${s0?.dom.slice(0, 40).join(" | ")}`);
    }
    for (const r of ideal.net.slice(0, 30)) console.log(`  net ${Math.round(r.t0)} ${r.method} ${r.url} -> ${r.status ?? r.outcome}`);
  }
  console.log(`ideal ok=${ideal.ok} err=${ideal.error ?? ""} tasks=${ideal.tasks} realMs=${ideal.realMs} snaps=${ideal.snapshots.length} net=${ideal.net.length} steps=${ideal.stepsRun}/${ideal.stepsSkipped} ${JSON.stringify(ideal.skipWhy ?? {})} internal=${ideal.internalErrors.slice(0, 3).join(" | ")}`);
  const base = await runner.run(runConfig(scn, { ...how(scn), runId: "base", record: true, explore: scn.explore, pins: ideal.pins ?? {}, altPicks: ideal.altPicks ?? {}, ...(arg("ask-check") ? {} : { askTimes: scn.askTimes }), ...(arg("mode") ? { mode: String(arg("mode")) } : {}) }));
  console.log(`base ok=${base.ok} err=${base.error ?? ""} tasks=${base.tasks} realMs=${base.realMs} snaps=${base.snapshots.length} net=${base.net.length} decisions=${base.decisions.length} steps=${base.stepsRun}/${base.stepsSkipped} ${JSON.stringify(base.skipWhy ?? {})} ws=${base.wsMessages} uncaught=${base.uncaught.length} errEp=${base.errorEpisodes.length} internal=${base.internalErrors.slice(0, 3).join(" | ")}`);
  if (arg("steps")) {
    console.log(`ideal steps:\n  ${(ideal.stepLog ?? []).join("\n  ")}`);
    console.log(`base steps:\n  ${(base.stepLog ?? []).join("\n  ")}`);
  }
  const trig: Record<string, number> = {};
  const diag: Record<string, number> = {};
  for (const d of base.decisions) {
    trig[d.trigger] = (trig[d.trigger] ?? 0) + 1;
    diag[`${d.trigger}:${d.diagnosis ?? "?"}(${d.diagWhy})`] = (diag[`${d.trigger}:${d.diagnosis ?? "?"}(${d.diagWhy})`] ?? 0) + 1;
  }
  console.log("triggers", JSON.stringify(trig));
  console.log("diagnoses", JSON.stringify(diag));
  const corr = base.net.filter((r) => r.rtOp !== undefined).length;
  console.log(`net correlated ${corr}/${base.net.length}; user-rooted ${base.net.filter((r) => r.step !== undefined).length}`);
  const st = states(base);
  console.log(`final stores: ${JSON.stringify(st[st.length - 1]!.stores).slice(0, 600)}`);
  console.log(`final dom: ${st[st.length - 1]!.dom.slice(0, 12).join(" | ")}`);
  for (const d of base.decisions.slice(0, Number(arg("show", "2")))) {
    console.log(`---- #${d.k} t=${Math.round(d.t)} ${d.trigger} actions=${d.actions.join(",")} chosen=${d.chosen} diag=${d.diagnosis} (${d.diagWhy}${d.diagTrace ? ` ${d.diagTrace}` : ""}) subject=${JSON.stringify(d.subject)}`);
    console.log(JSON.stringify(d.state, null, 1).slice(0, 2500));
  }
  if (arg("force")) {
    // run the counterfactual with action A forced at decision K (--force K:A) and print its DOM over time
    const [k, a] = String(arg("force")).split(":");
    const d = base.decisions[Number(k)]!;
    const forced: [number, string][] = [...base.decisions.filter((x) => x.k < Number(k) && x.explored).map((x) => [x.k, x.chosen] as [number, string]), [Number(k), a!]];
    const cf = await runner.run(runConfig(scn, { runId: "cf", forced, fpUpTo: Number(k), pins: ideal.pins ?? {}, altPicks: ideal.altPicks ?? {}, askTimes: scn.askTimes, tStop: Math.min(scn.tEnd, d.t + 15000) }));
    const cst = states(cf);
    const ist = states(ideal);
    const bst = states(base);
    for (const t of [d.t + 1000, d.t + 5000, d.t + 14000]) {
      const pick = (ss: typeof cst) => ss.filter((x) => x.t <= t).pop()?.dom.slice(0, 14).join(" | ");
      console.log(`@${Math.round(t)} ideal: ${pick(ist)}`);
      console.log(`@${Math.round(t)} base : ${pick(bst)}`);
      console.log(`@${Math.round(t)} ${a}: ${pick(cst)}`);
    }
    const cfd = cf.decisions.find((x) => x.k === Number(k));
    console.log(`prefix: base fp ${d.fp} cf fp ${cfd?.fp} ${cfd?.fp === d.fp ? "SAME" : "DIFFERENT"} (cf decisions ${cf.decisions.length})`);
    if (cfd && cfd.fp !== d.fp) console.log(`cf trigger: ${cfd.trigger} t=${Math.round(cfd.t)} subject=${JSON.stringify(cfd.subject)}`);
    console.log(`cf steps ${cf.stepsRun}/${cf.stepsSkipped} skippedAt ${JSON.stringify(cf.skippedAt)}; base skippedAt ${JSON.stringify(base.skippedAt)}; ideal skippedAt ${JSON.stringify(ideal.skippedAt)}`);
  }
  if (arg("ask-check")) {
    // runtime.situation("ask") must be side-effect free: the same run with and without ask probes
    const withAsk = await runner.run(runConfig(scn, { runId: "ask", record: true, explore: scn.explore, pins: ideal.pins ?? {}, altPicks: ideal.altPicks ?? {}, askTimes: scn.askTimes }));
    const a = base.decisions.map((d) => d.fp);
    const b = withAsk.decisions.map((d) => d.fp);
    const i = a.findIndex((x, j) => x !== b[j]);
    console.log(`ask-check: probes at ${scn.askTimes.map(Math.round).join(",")}; decisions ${a.length} vs ${b.length}; first diff ${i}${i >= 0 ? ` at t=${Math.round(base.decisions[i]!.t)}` : ""}`);
    if (i >= 0) {
      console.log("without:", JSON.stringify(base.decisions[i]!.state).slice(0, 1500));
      console.log("with   :", JSON.stringify(withAsk.decisions[i]!.state).slice(0, 1500));
    }
  }
  if (arg("twice")) {
    const again = await runner.run(runConfig(scn, { runId: "base2", record: true, explore: scn.explore, pins: ideal.pins ?? {}, altPicks: ideal.altPicks ?? {}, ...(arg("ask-check") ? {} : { askTimes: scn.askTimes }), ...(arg("mode") ? { mode: String(arg("mode")) } : {}) }));
    const a = base.decisions.map((d) => d.fp);
    const b = again.decisions.map((d) => d.fp);
    let firstDiff = -1;
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      if (a[i] !== b[i]) {
        firstDiff = i;
        break;
      }
    console.log(`determinism: decisions ${a.length} vs ${b.length}, first diff ${firstDiff}; snapshots ${hash(base.snapshots)} vs ${hash(again.snapshots)}; net ${hash(base.net)} vs ${hash(again.net)}; server ${hash(base.server)} vs ${hash(again.server)}`);
    if (firstDiff >= 0) {
      console.log("A:", JSON.stringify(base.decisions[firstDiff]?.state).slice(0, 1500));
      console.log("B:", JSON.stringify(again.decisions[firstDiff]?.state).slice(0, 1500));
    }
  }
}
console.log(`runner: ${runner.totalRuns} runs, ${runner.realMs} ms, phases ${JSON.stringify(runner.phases)}`);
await runner.close();
process.exit(0);
