// One trajectory = one scenario. Ideal run (intended outcome) → base run on the real runtime with an exploration
// policy (records every decision's state/questions) → for each sampled decision point k and each applicable action
// a: a counterfactual run with the base run's choices before k, `a` forced at k and the passive action after k →
// cost → soft action label; diagnosis from the sim's knowledge at decision time; ask rows from probes.

import { askQuestions } from "../ask/questions.js";
import { clientDivergenceAt, divergedFieldsAt, actionLabel, endsWrong, runCost, serverDist, swallowed, TIER, asWanted, W, type CostBreakdown } from "../oracle/cost.js";
import { hashAll, Rng } from "../rng.js";
import { idealRepeatSkips, S2, type FutureSpec } from "../run/latent.js";
import { runScenario, type DecisionRec, type ExplorePolicy, type FeatureFn, type RunResult } from "../run/runner.js";
import type { Knowledge } from "../oracle/knowledge.js";
import type { RuntimeFactory } from "../run/rt.js";
import { transformQuestions } from "../run/transform.js";
import { named } from "./named.js";
import { PASSIVE, TRIGGER_ACTIONS, type Label, type Row } from "../types.js";
import { handledVisit } from "../run/presses.js";
import { buildScenario, PAGE_SEEDS, splitOf, type Scenario } from "../world/scenario.js";

export interface GenOptions {
  factory: RuntimeFactory;
  runtimeName: string;
  /** Max labelled decision points per trajectory. */
  maxPoints: number;
  askRows: boolean;
  /** Keep only this fraction of test trajectories (test is large because of hold-outs). */
  testKeep: number;
  /** Share of the visits with one of the later feature kinds (world/scenario.ts). */
  extra?: number;
  /** Only these feature kinds (measurements). */
  kinds?: string[];
  /** Only visits of this split (train, dev or test). */
  split?: string;
  /** Probability of an exploratory (non-passive) action per decision in the base run (per-trajectory scale). */
  exploreScale: number;
  /** Counterfactual futures per labelled decision (paired across actions). Default 3. */
  futures?: number;
  /** Label only these decisions (more rows of the rare ones; `named` says how they are written). Default: all. */
  triggers?: string[];
  /** Label only writes that could be answered by an equal one before them (a double click, or meant twice). */
  repeats?: boolean;
  /** Short visits, 4 to 20 seconds: nearly every write is the first of its kind. */
  short?: boolean;
  /**
   * Share of the visits that are not the first one: the app was used 1 to 3 times before in this tab, at other speeds,
   * and the runtime still has the evidence of those visits. Only visits that reach a labelled decision are replayed.
   */
  earlier?: number;
  /** Only run the extra futures when some non-passive action beats passive by > 0.05 in the first. Default true. */
  adaptive?: boolean;
  /**
   * "gold": counterfactual action labels (default). "unlabeled": base run only; every decision point becomes a row
   * with its state/questions and the gold diagnosis (sim knowledge) but no action label (~10x cheaper), for teacher
   * labelling and distillation.
   */
  mode?: "gold" | "unlabeled" | "onpolicy";
  /** On-policy mode: the model (runtime model host) that decides in the base run. */
  model?: import("../types.js").DecisionProvider;
  /** On-policy mode: the runtime gate the model acts through (default "shipping"). */
  gate?: "shipping" | "explore";
  /** On-policy mode: name@version of the deciding model (meta.policy_model). */
  modelName?: string;
  /** The structured model's feature extractor: every decision row then carries `features`. */
  features?: FeatureFn;
  /** Unlabeled mode: max decision rows per trajectory (default 40). */
  maxUnlabeled?: number;
}

export interface PointStat {
  trigger: string;
  diagnosis?: string;
  best: string;
  passiveBest: boolean;
  /** cost increase vs passive for each non-passive action (for harm reporting). */
  harm: Record<string, number>;
  costs: Record<string, number>;
  split: string;
  explored: boolean;
  correlated: boolean;
  /** Label mass on non-passive actions. */
  nonPassiveMass: number;
  /** Mean raw cost of passive minus the cheapest action's (≥ 0). */
  gain: number;
  futures: number;
}

export interface TrajectoryOut {
  seed: number;
  rows: Row[];
  points: PointStat[];
  drops: Record<string, number>;
  runs: number;
  decisions: number;
  ms: number;
  split: string;
  skipped?: string;
}

const TRIGGER_W: Record<string, number> = { mutation: 1, delivery: 1.2, request: 1, failure: 1.6, stall: 2.2, inconsistency: 3, transition: 3, error: 2.2, press: 2 };

function explorePolicy(scale: number, rngT: Rng): ExplorePolicy | undefined {
  const eps = rngT.weighted([[0, 4], [0.08, 3], [0.2, 2]] as const) * scale;
  if (eps <= 0) return undefined;
  return {
    choose(rec, rng) {
      const passive = PASSIVE[rec.trigger] ?? rec.actions[0];
      const others = rec.actions.filter((a) => a !== passive);
      if (!others.length) return undefined;
      // Exploration is concentrated where the sim sees a problem (keeps fake-diagnosis answers rare).
      // Delivery diagnoses are only known after the run; the runtime asks only on salient deliveries.
      const p = rec.trigger === "delivery" ? eps / 2 : rec.diagnosis && rec.diagnosis !== "expected" ? eps : eps / 4;
      return rng.next() < p ? rng.pick(others) : undefined;
    },
  };
}

/** On-policy: the model decides the first this-many decisions of a base run (bounds long sessions' cost). */
export const ONPOLICY_MAX_CALLS = 80;

/** Runtime build the rows come from (meta.runtime_tag; SIM_RUNTIME_TAG overrides). */
export const RUNTIME_TAG = (typeof process !== "undefined" && process.env.SIM_RUNTIME_TAG) || "situation-v2.3";

/** On-policy: favour points where the model acted (false-intervention candidates) or stayed passive on a problem. */
function pickOnPolicy(decs: DecisionRec[], max: number, rng: Rng): DecisionRec[] {
  const cands = decs.filter((d) => d.actions.length >= 2);
  const w = (d: DecisionRec) => {
    const passive = PASSIVE[d.trigger] ?? d.actions[0];
    if (d.ran && d.ran !== passive) return 4;
    if (d.modelChoice && d.modelChoice !== passive) return 3;
    if (d.diagnosis && d.diagnosis !== "expected") return 2;
    return 1;
  };
  const chosen: DecisionRec[] = [];
  const pool = cands.slice();
  while (chosen.length < max && pool.length) {
    const ws = pool.map(w);
    let r = rng.next() * ws.reduce((a, b) => a + b, 0);
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= ws[i]!;
      if (r < 0) break;
    }
    chosen.push(pool[i]!);
    pool.splice(i, 1);
  }
  return chosen.sort((a, b) => a.k - b.k);
}

/** Dense trajectories (storms) are labelled only in their first DENSE_K decisions: replay cost grows with k. */
const DENSE_K = 600;

function pickPoints(decs: DecisionRec[], max: number, rng: Rng): DecisionRec[] {
  const cands = decs.filter((d) => d.actions.length >= 2 && d.k < DENSE_K);
  if (cands.length <= max) return cands;
  const chosen: DecisionRec[] = [];
  const pool = cands.slice();
  while (chosen.length < max && pool.length) {
    const w = pool.map((d) => (TRIGGER_W[d.trigger] ?? 1) * (d.diagnosis && d.diagnosis !== "expected" ? 1.5 : 1));
    let r = rng.next() * w.reduce((a, b) => a + b, 0);
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= w[i]!;
      if (r < 0) break;
    }
    chosen.push(pool[i]!);
    pool.splice(i, 1);
  }
  return chosen.sort((a, b) => a.k - b.k);
}

export async function generateTrajectory(seed: number, o: GenOptions): Promise<TrajectoryOut> {
  const t0 = performance.now();
  const scn: Scenario = buildScenario(seed, { ...(o.short ? { duration: new Rng(hashAll("short", seed)).float(4000, 20000) } : {}), ...(o.extra ? { extra: o.extra } : {}), ...(o.kinds ? { kinds: o.kinds } : {}) });
  const split = splitOf(scn);
  const out: TrajectoryOut = { seed, rows: [], points: [], drops: {}, runs: 0, decisions: 0, ms: 0, split };
  const drop = (k: string) => (out.drops[k] = (out.drops[k] ?? 0) + 1);
  const R = new Rng(hashAll("traj", seed));
  if (o.split && split !== o.split) {
    out.skipped = "other-split";
    return out;
  }
  if (split === "test" && R.fork("testkeep").next() >= o.testKeep) {
    out.skipped = "test-subsample";
    return out;
  }
  if (o.mode === "unlabeled") return unlabeledTrajectory(scn, split, out, R, o, t0);
  const wanted = (d: DecisionRec) => (!o.triggers?.length || named(d, o.triggers)) && (!o.repeats || (d.trigger === "request" && d.actions.includes("coalesce") && !d.features?.["q.get"]));
  const ideal = await runScenario(scn, { ideal: true, serverTimeline: true });
  out.runs++;
  if (ideal.internalErrors.length) {
    drop("ideal-internal-error");
    out.skipped = "ideal-error";
    return out;
  }
  const onp = o.mode === "onpolicy" && o.model;
  const explore = onp ? undefined : explorePolicy(o.exploreScale, R.fork("explore"));
  const handled = !onp && seed >= PAGE_SEEDS && handledVisit(R.fork("handled"), o.triggers) ? { handled: true } : {};
  let learned: string | undefined;
  let visits = 0;
  let base = onp
    ? await runScenario(scn, { ideal: false, factory: o.factory, record: true, ...(o.features ? { features: o.features } : {}), probeAsk: false, onPolicy: { model: o.model!, gate: o.gate ?? "shipping", maxCalls: ONPOLICY_MAX_CALLS } })
    : await runScenario(scn, { ideal: false, factory: o.factory, record: true, ...(o.features ? { features: o.features } : {}), probeAsk: o.askRows, ...handled, ...(explore ? { explore } : {}) });
  out.runs++;
  out.decisions = base.decisions.length;
  if (base.internalErrors.length) {
    drop("base-internal-error");
    out.skipped = `base-error: ${String((base.internalErrors[0] as Error)?.stack ?? base.internalErrors[0]).slice(0, 300)}`;
    return out;
  }
  const E = R.fork("earlier");
  if (!onp && o.earlier && E.next() < o.earlier && base.decisions.some(wanted)) {
    visits = 1 + Math.floor(E.next() * 3);
    for (let i = 0; i < visits; i++) {
      learned = (await runScenario(scn, { ideal: false, factory: o.factory, occasion: hashAll("earlier", seed, i), ...(learned ? { learned } : {}) })).learned ?? learned;
      out.runs++;
    }
    if (learned) {
      base = await runScenario(scn, { ideal: false, factory: o.factory, record: true, learned, ...(o.features ? { features: o.features } : {}), probeAsk: o.askRows, ...handled, ...(explore ? { explore } : {}) });
      out.runs++;
      if (base.internalErrors.length) {
        drop("base-internal-error");
        out.skipped = "base-error: after an earlier visit";
        return out;
      }
    }
  }
  const meta0 = { ...metaOf(scn, o), ...(visits ? { earlier: visits } : {}) };
  // -------------------------------------------------------------------------------------- decision rows
  const points = onp ? pickOnPolicy(base.decisions.filter((d) => d.k < ONPOLICY_MAX_CALLS), o.maxPoints, R.fork("points")) : pickPoints(base.decisions.filter(wanted), o.maxPoints, R.fork("points"));
  for (const p of points) {
    const passive = PASSIVE[p.trigger] ?? p.actions[0]!;
    const forcedPrefix = new Map<number, string>();
    for (const d of base.decisions) if (d.k < p.k && d.explored) forcedPrefix.set(d.k, d.chosen);
    const pc = await pointCosts(scn, ideal, base, p, o.factory, o.futures ?? 3, o.adaptive ?? process.env.SIM_ADAPTIVE !== "0", learned, !!handled.handled || p.trigger === "press");
    if (p.probe) p.probe.l_div_now = Math.round(clientDivergenceAt(base, ideal, p.t) * 1000) / 1000;
    out.runs += pc.runs;
    if (pc.fallbacks) out.drops["info:latent-fallback"] = (out.drops["info:latent-fallback"] ?? 0) + pc.fallbacks;
    if (pc.drop) drop(pc.drop);
    const ok = !pc.drop;
    const futures = pc.costs;
    const parts = pc.parts;
    if (!ok) continue;
    const costs: Record<string, number> = {};
    for (const [a, xs] of Object.entries(futures)) costs[a] = Math.round((xs.reduce((x, y) => x + y, 0) / xs.length) * 1e4) / 1e4;
    const lab = actionLabel(futures, passive);
    const harm: Record<string, number> = {};
    for (const a of p.actions) if (a !== passive) harm[a] = Math.round((costs[a]! - costs[passive]!) * 1e3) / 1e3;
    const tr = transformQuestions(p.questions, lab.dist, passive, lab.best, R.fork("transform", p.k));
    const labels: Record<string, Label> = { action: { type: "choice", dist: tr.dist ?? lab.dist } };
    // S1: never `expected` where acting clearly wins; name what the action repairs or prevents.
    let diag = p.diagnosis;
    let diagS1: string | undefined;
    if ((diag === undefined || diag === "expected") && p.subject.kind !== "unknown" && !lab.passiveBest && (lab.adjusted[passive] ?? 0) >= S1_GAP) {
      const c = diagnosisFromOutcome(base, ideal, p, lab.best);
      diag = c.diag;
      diagS1 = c.source;
    }
    const dq = tr.questions.diagnosis;
    if (diag && dq && dq.type === "choice" && diag in dq.criteria && p.subject.kind !== "unknown") labels.diagnosis = { type: "choice", label: diag };
    else if (diag && dq && dq.type === "choice" && !(diag in dq.criteria)) drop("diagnosis-not-in-vocab");
    else if (!diag || p.subject.kind === "unknown") drop("diagnosis-uncorrelated");
    const row: Row = {
      id: `${onp ? "p" : "sim"}-${seed}-d${p.k}`,
      split,
      family: `${scn.family}/${p.trigger}`,
      state: p.state,
      questions: tr.questions,
      labels,
      ...(p.features ? { features: p.features } : {}),
      meta: {
        ...meta0,
        trigger: p.trigger,
        passive,
        subject_feature: p.feature ?? null,
        decision: p.k,
        t: Math.round(p.t),
        explored_before: [...forcedPrefix.keys()].length,
        best: lab.best,
        passive_best: lab.passiveBest,
        costs,
        cost_futures: futures,
        ends_wrong: pc.ends,
        futures: futures[passive]?.length ?? 1,
        adjusted: lab.adjusted,
        se: lab.se,
        non_passive_mass: lab.nonPassiveMass,
        cost_parts: Object.fromEntries(Object.entries(parts).map(([a, c]) => [a, { area: r3(c.area), final_client: r3(c.finalClient), final_server: r3(c.finalServer), relation_s: r3(c.relationS), relation_final: c.relationFinal, errors: c.shownErrors, uncaught: c.uncaught, wasted: c.wasted, latency_s: r3(c.latencyS), ...(c.swallowed ? { swallowed: r3(c.swallowed) } : {}) }])),
        tiers: Object.fromEntries(p.actions.map((a) => [a, TIER[a] ?? "heal"])),
        diagnosis: diag ?? null,
        ...(p.trigger === "press" ? { diag_why: pressWhy(base.know, p) } : {}),
        ...requestMeta(base.know, p),
        ...(diagS1 ? { diagnosis_s1: diagS1, diagnosis_subject: p.diagnosis ?? null } : {}),
        subject: p.subject,
        transform: tr.variant,
        ...(p.fakeDiagnosis ? { fake_diagnosis: true } : {}),
        ...(p.probe ? { probe: p.probe } : {}),
        ...(onp
          ? {
              on_policy: true,
              gate: o.gate ?? "shipping",
              policy_model: o.modelName ?? null,
              ...(p.gate ? { gate_threshold: p.gate.threshold, gate_source: p.gate.source, gate_mass: p.gate.mass, gate_candidate: p.gate.candidate } : {}),
              model_probs: p.modelProbs ?? null,
              model_choice: p.modelChoice ?? null,
              model_diagnosis: p.modelDiagnosis ?? null,
              ran: p.ran ?? passive,
              false_intervention: (p.ran ?? passive) !== passive && lab.passiveBest,
              miss: (p.ran ?? passive) === passive && !lab.passiveBest && lab.nonPassiveMass >= 0.9,
              // Cost of what ran minus passive (mean over futures; > 0 = the model's action made things worse).
              ran_harm: (p.ran ?? passive) !== passive && costs[p.ran!] !== undefined ? Math.round((costs[p.ran!]! - costs[passive]!) * 1e3) / 1e3 : 0,
            }
          : {}),
      },
    };
    out.rows.push(row);
    out.points.push({ trigger: p.trigger, ...(diag ? { diagnosis: diag } : {}), best: lab.best, passiveBest: lab.passiveBest, harm, costs, split, explored: forcedPrefix.size > 0, correlated: p.subject.kind !== "unknown", nonPassiveMass: lab.nonPassiveMass, gain: Math.round((costs[passive]! - Math.min(...Object.values(costs))) * 1e3) / 1e3, futures: futures[passive]?.length ?? 1 });
  }
  // ------------------------------------------------------------------------------- diagnosis-only rows
  // Decisions with a single applicable action (e.g. a harmless uncaught error whose chain wrote nothing) carry
  // only the diagnosis question: no counterfactuals needed. Keep up to 3 per trajectory.
  const single = base.decisions.filter((d) => d.actions.length < 2 && d.diagnosis && d.subject.kind !== "unknown" && (!o.triggers?.length || named(d, o.triggers)));
  for (const d of R.fork("single").sample(single, 3)) {
    const dq = d.questions.diagnosis;
    if (!dq || dq.type !== "choice" || !(d.diagnosis! in dq.criteria)) continue;
    out.rows.push({
      id: `sim-${seed}-s${d.k}`,
      split,
      family: `${scn.family}/${d.trigger}`,
      state: d.state,
      questions: d.questions,
      labels: { diagnosis: { type: "choice", label: d.diagnosis! } },
      ...(d.features ? { features: d.features } : {}),
      meta: { ...meta0, trigger: d.trigger, passive: PASSIVE[d.trigger] ?? d.actions[0] ?? null, subject_feature: d.feature ?? null, decision: d.k, t: Math.round(d.t), diagnosis: d.diagnosis, diagnosis_only: true, subject: d.subject, ...requestMeta(base.know, d) },
    });
  }
  // ------------------------------------------------------------------------------------------- ask rows
  if (o.askRows && !onp) {
    base.asks.forEach((a, i) => {
      const qs = askQuestions(a, R.fork("ask", i));
      if (!qs.length) return;
      const questions: Row["questions"] = {};
      const labels: Record<string, Label> = {};
      for (const q of qs) {
        questions[q.qid] = q.question;
        labels[q.qid] = q.label;
      }
      out.rows.push({
        id: `sim-${seed}-a${i}`,
        split,
        family: `${scn.family}/ask`,
        state: a.state,
        questions,
        labels,
        meta: { ...meta0, trigger: "ask", t: Math.round(a.t), kinds: qs.map((q) => q.kind) },
      });
    });
  }
  out.ms = performance.now() - t0;
  return out;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const writes = (r: RunResult) => r.netLog.filter((e) => e.method !== "GET").map((e) => ({ key: e.identity, done: e.committed }));

/** Who meant a second press (as realapps/src/world/diagnose.ts says it). */
function pressWhy(know: Knowledge, d: DecisionRec): string {
  const it = know.getIntent(d.subject.ref as number | undefined);
  return !it ? "uncorrelated" : it.accidental ? "accidental-step" : it.again ? `meant-${it.again}` : "meant";
}

/**
 * Counterfactual costs of every applicable action at decision point `p` of the base run, over K paired futures:
 * future 0 keeps all randomness; futures 1..K-1 re-seed everything drawn after the decision (network, pushes,
 * model latency, other users' timing) with a salt shared by all actions (common random numbers). Each future is a
 * separate run whose decision prefix must be byte-identical to the base run.
 */
/** Wall time spent in runCost (profiling). */
export let costMs = 0;
export function resetCostMs(): void {
  costMs = 0;
}

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);

/**
 * meta.request (the subject request: method, HTTP idempotency, idempotency key header) and meta.not_offered (built-in
 * actions of the trigger the runtime did not offer, name -> reason). The runtime's own Situation.notOffered is copied
 * verbatim when the evaluate request carries it; otherwise the names are exact (built-ins minus what the runtime
 * offered, before any wording transform) and the reasons follow the runtime's applicability rules (situation-v2.2).
 */
export function requestMeta(know: Knowledge, d: DecisionRec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const op = d.subject.kind === "op" ? know.getOp(d.subject.ref) : undefined;
  if (op) {
    const method = op.method.toUpperCase();
    out.request = { method, idempotent: IDEMPOTENT_METHODS.has(method), idempotencyKey: op.idemKey === true };
  }
  const builtins = TRIGGER_ACTIONS[d.trigger];
  if (builtins) {
    if (d.notOffered) out.not_offered = d.notOffered;
    else {
      const no: Record<string, string | null> = {};
      for (const a of builtins) {
        // The passive action always runs when nothing else does (no action question when it is the only one).
        if (d.actions.includes(a) || a === PASSIVE[d.trigger]) continue;
        let why: string | null = null;
        if (op) {
          const m = op.method.toUpperCase();
          if ((a === "retry" || a === "hedge") && !IDEMPOTENT_METHODS.has(m) && !op.idemKey) why = `${m} is not idempotent and the request has no idempotency key header`;
          else if (a === "hedge" && m !== "GET") why = `only GET requests are hedged (${m})`;
          else if (a === "serve_cached") why = m !== "GET" ? `${m} responses are never served from cache` : "no cached response exists for this request";
        }
        no[a] = why;
      }
      if (Object.keys(no).length) out.not_offered = no;
    }
  }
  return out;
}

/** S1: a clear non-passive win (passive's label gap, premiums included) at least this large never keeps `expected`. */
export const S1_GAP = 1.0;

/**
 * S1 diagnosis for a point whose subject looks normal but where an action clearly wins: the cause of what the action
 * repairs or prevents.
 *   a) fields already wrong at the decision (vs the ideal run): the verdict of the last non-`expected` write to them;
 *   b) the subject repeats an accidental user action (any body, e.g. a toggle clicked back): duplicate;
 *   c) coalesce/block of a request with an identical one in flight or just answered: duplicate;
 *   d) fields already wrong with no named cause: inconsistent (inconsistency/transition) or stale (the client holds
 *      older data than the intended state);
 *   e) otherwise: unusual.
 */
export function diagnosisFromOutcome(base: RunResult, ideal: RunResult, p: DecisionRec, best: string): { diag: string; source: string } {
  // (all that a skip prevents is that a thing happens twice)
  if (p.trigger === "press") return { diag: "duplicate", source: "c-press" };
  const know = base.know;
  const fields = divergedFieldsAt(base, ideal, p.t);
  let bestW: { t: number; diag: string } | undefined;
  for (const f of fields) {
    const [store, field] = f.split(".");
    for (let i = know.writes.length - 1; i >= 0; i--) {
      const w = know.writes[i]!;
      if (w.t > p.t || w.store !== store) continue;
      if (field && w.fields && !w.fields.includes(field)) continue;
      if (w.diag && w.diag !== "expected" && (!bestW || w.t > bestW.t)) bestW = { t: w.t, diag: w.diag };
      break;
    }
  }
  if (bestW) return { diag: bestW.diag, source: "a-write" };
  const ref = p.subject.ref;
  const op = p.subject.kind === "op" ? know.getOp(ref) : p.subject.kind === "write" ? know.getOp(know.getWrite(ref)?.op) : undefined;
  const it = know.getIntent(op?.intent ?? (p.subject.kind === "write" ? know.getWrite(ref)?.intent : undefined));
  if (it?.accidental || it?.repeatOf !== undefined || op?.dupOf !== undefined) return { diag: "duplicate", source: "b-repeat" };
  if (op && p.trigger === "request" && (best === "coalesce" || best === "block")) {
    const twin = know.ops.some((x) => x.id !== op.id && x.method === op.method && x.url === op.url && x.body === op.body && x.t0 <= op.t0 && (x.tEnd === undefined || x.tEnd > p.t - 10000));
    if (twin) return { diag: "duplicate", source: "c-twin" };
  }
  if (fields.length) return { diag: p.trigger === "inconsistency" || p.trigger === "transition" ? "inconsistent" : "stale", source: "d-diverged" };
  return { diag: "unusual", source: "e-other" };
}

/** Futures whose latent re-draw changed an observed prefix and were re-run with network/timing randomness only. */
export let latentFallbacks = 0;

export async function pointCosts(
  scn: Scenario,
  ideal: RunResult,
  base: RunResult,
  p: DecisionRec,
  factory: RuntimeFactory,
  K = 3,
  adaptive = true,
  learned?: string,
  handled = false,
): Promise<{ costs: Record<string, number[]>; ends: Record<string, number[]>; parts: Record<string, CostBreakdown>; runs: number; drop?: string; results: Record<string, RunResult>; fallbacks?: number }> {
  const forcedPrefix = new Map<number, string>();
  for (const d of base.decisions) if (d.k < p.k && d.explored) forcedPrefix.set(d.k, d.chosen);
  const costs: Record<string, number[]> = {};
  const ends: Record<string, number[]> = {};
  const parts: Record<string, CostBreakdown> = {};
  const results: Record<string, RunResult> = {};
  let runs = 0;
  const passive = PASSIVE[p.trigger] ?? p.actions[0]!;
  // what failed without a network can end well only when it is back: look at the end after that (all actions alike)
  const off = p.trigger === "failure" ? scn.net.offline?.find((w) => w.start <= p.t && p.t < w.end) : undefined;
  const finalMs = Math.max(W.finalMs, off ? Math.min(off.end - p.t, 30000) + 5000 : 0);
  const laterExternal = scn.external.some((e) => e.t > p.t);
  let fallbacks = 0;
  /** One paired future: every action under the same world. "mismatch" when a replayed prefix differs. */
  const runFuture = async (j: number, noLatent: boolean): Promise<Record<string, { c: CostBreakdown; r: RunResult }> | string> => {
    const future: FutureSpec | undefined = j === 0 ? undefined : { k: p.k, salt: hashAll("future", scn.seed, p.k, j), t: p.t, ...(noLatent ? { noLatent } : {}) };
    let idealJ = ideal;
    const it = p.trigger === "press" ? base.know.getIntent(p.subject.ref) : undefined;
    let meant = it && !it.accidental;
    // S2 re-draws the user's later steps and hidden intents, so the ideal of a re-seeded future is re-run.
    if (future && (laterExternal || (S2 && !noLatent))) {
      const f = { ...future, k: -1, fired: base.firedSteps.filter((i) => scn.steps[i]!.t <= p.t) };
      idealJ = await runScenario(scn, { ideal: true, serverTimeline: true, future: f });
      // (what this future's visitor meant)
      const not = it?.step === undefined ? undefined : idealRepeatSkips(scn.steps, f, scn.seed >= PAGE_SEEDS).get(it.step);
      if (not !== undefined) meant = !not;
      runs++;
    }
    const out: Record<string, { c: CostBreakdown; r: RunResult }> = {};
    for (const a of p.actions) {
      const forced = new Map(forcedPrefix);
      forced.set(p.k, a);
      let cf: RunResult;
      try {
        cf = await runScenario(scn, { ideal: false, factory, forced, fpUpTo: p.k, tStop: p.t + finalMs, ...(handled ? { handled } : {}), ...(learned ? { learned } : {}), ...(future ? { future } : {}) });
      } catch {
        return "cf-exception";
      }
      runs++;
      if (cf.internalErrors.length) return "cf-internal-error";
      // Replay check: every decision up to k must be byte-identical to the base run.
      const mine = cf.decisions.filter((d) => d.k <= p.k);
      if (mine.length !== p.k + 1 || mine.some((d) => d.fp !== base.decisions[d.k]?.fp)) return "prefix-mismatch";
      const tc = performance.now();
      out[a] = { c: runCost(cf, idealJ, p.t, scn.tEnd, false, finalMs), r: cf };
      costMs += performance.now() - tc;
    }
    if (it && out.skip && out.hear) {
      const w = asWanted({ skip: out.skip.c, hear: out.hear.c }, !!meant, { skip: writes(out.skip.r), hear: writes(out.hear.r) }, serverDist(out.skip.r.server, out.hear.r.server));
      out.hear.c = w.hear;
      out.skip.c = meant ? swallowed(w.skip, w.hear) : w.skip;
    }
    return out;
  };
  /** Whether it matters in future j what is done. */
  const differs = (j: number): boolean => {
    const cp = costs[passive]?.[j];
    return cp !== undefined && p.actions.some((a) => Math.abs(cp - (costs[a]?.[j] ?? cp)) > 0.05);
  };
  for (let j = 0; j < Math.max(1, K); j++) {
    if (adaptive && j >= 1) {
      // S2: always look at one re-seeded future (the hidden state may favour an action the base world does not);
      // the third and later futures only when it mattered in one seen so far what was done, for better or for worse: to
      // look again only at what helped makes acting look worse than it is.
      if (j >= (S2 ? 2 : 1) && !Array.from({ length: j }, (_, i) => differs(i)).some(Boolean)) break;
    }
    let res = await runFuture(j, false);
    if (res === "prefix-mismatch" && j > 0 && S2) {
      latentFallbacks++;
      fallbacks++;
      res = await runFuture(j, true);
    }
    if (typeof res === "string") return { costs, ends, parts, runs, drop: res, results, fallbacks };
    for (const a of p.actions) {
      const { c, r } = res[a]!;
      (costs[a] ??= []).push(Math.round(c.total * 1e4) / 1e4);
      (ends[a] ??= []).push(endsWrong(c));
      if (j === 0) {
        parts[a] = c;
        results[a] = r;
      }
    }
  }
  return { costs, ends, parts, runs, results, fallbacks };
}

/** Meta shared by every row of a trajectory (TRAIN reads domain, program_family, clean, chaos, budget). */
export function metaOf(scn: Scenario, o: GenOptions): Record<string, unknown> {
  return {
    seed: scn.seed,
    domain: scn.domain,
    sight: scn.sight ?? "atoms",
    family: scn.family,
    program_family: scn.family,
    chaos: scn.chaos,
    clean: scn.clean === true,
    persona: scn.persona.kind,
    budget: scn.budget,
    runtime: o.runtimeName,
    runtime_tag: RUNTIME_TAG,
    features: scn.features.map((f) => f.kind),
    patterns: scn.patterns,
  };
}

/** Unlabeled mode: one base run; every decision point is a row (gold diagnosis, no action label); ask rows too. */
async function unlabeledTrajectory(scn: Scenario, split: string, out: TrajectoryOut, R: Rng, o: GenOptions, t0: number): Promise<TrajectoryOut> {
  const explore = explorePolicy(o.exploreScale * 1.5, R.fork("explore"));
  const base = await runScenario(scn, { ideal: false, factory: o.factory, record: true, probeAsk: o.askRows, ...(o.features ? { features: o.features } : {}), ...(explore ? { explore } : {}) });
  out.runs++;
  out.decisions = base.decisions.length;
  if (base.internalErrors.length) {
    out.drops["base-internal-error"] = (out.drops["base-internal-error"] ?? 0) + 1;
    out.skipped = `base-error: ${String((base.internalErrors[0] as Error)?.stack ?? base.internalErrors[0]).slice(0, 300)}`;
    return out;
  }
  const meta0 = { ...metaOf(scn, o), unlabeled: true };
  const decs = base.decisions.length > (o.maxUnlabeled ?? 40) ? R.fork("unl").sample(base.decisions, o.maxUnlabeled ?? 40).sort((a, b) => a.k - b.k) : base.decisions;
  for (const d of decs) {
    const passive = PASSIVE[d.trigger] ?? d.actions[0] ?? "";
    // rows for teaching the Reflex model keep the runtime's own questions
    const tr = o.features ? { questions: d.questions, variant: "none" } : transformQuestions(d.questions, undefined, passive, passive, R.fork("transform", d.k));
    const labels: Record<string, Label> = {};
    const dq = tr.questions.diagnosis;
    if (d.diagnosis && dq && dq.type === "choice" && d.diagnosis in dq.criteria && d.subject.kind !== "unknown") labels.diagnosis = { type: "choice", label: d.diagnosis };
    out.rows.push({
      id: `u-${scn.seed}-d${d.k}`,
      split: split as Row["split"],
      family: `${scn.family}/${d.trigger}`,
      state: d.state,
      questions: tr.questions,
      labels,
      meta: { ...meta0, trigger: d.trigger, passive, subject_feature: d.feature ?? null, decision: d.k, t: Math.round(d.t), diagnosis: d.diagnosis ?? null, actions: d.actions, ran: d.chosen, explored: d.explored, subject: d.subject, transform: tr.variant, ...requestMeta(base.know, d) },
      ...(d.features ? { features: d.features } : {}),
    });
  }
  base.asks.forEach((a, i) => {
    const qs = askQuestions(a, R.fork("ask", i));
    if (!qs.length) return;
    const questions: Row["questions"] = {};
    const labels: Record<string, Label> = {};
    for (const q of qs) {
      questions[q.qid] = q.question;
      labels[q.qid] = q.label;
    }
    out.rows.push({ id: `u-${scn.seed}-a${i}`, split: split as Row["split"], family: `${scn.family}/ask`, state: a.state, questions, labels, meta: { ...meta0, trigger: "ask", t: Math.round(a.t), kinds: qs.map((q) => q.kind) } });
  });
  out.ms = performance.now() - t0;
  return out;
}
