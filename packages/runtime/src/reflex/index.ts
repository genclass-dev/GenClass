// The Reflex chunk (dist/reflex/index.js): the default model of @genclass/runtime. It reads the runtime's own numbers
// instead of a text about them, so it answers in the same task, before a request goes out or an answer lands. Loaded
// by src/reflex/start.ts. The weights are a file of their own next to it (dist/reflex/weights.js, `load`): this part is
// small and arrives first, so what happens while they download is already read as it happens.

import type { Answer, ModelGate, Question, TriggerKind } from "../types.js";
import { BUILTIN_ACTIONS, DEFAULT_DIAGNOSES, PASSIVE } from "../situation/questions.js";
import type { FeatureMap } from "./features.js";
import { createNet, type Net } from "./net.js";

export { Late, pageText, wordsOf, type LateHandle, type LateInfo } from "./late.js";
export { reflexFeatures, type FeatureMap } from "./features.js";
export { SENSES, type Senses } from "./senses.js";
export { createNet, type Net, type Weights } from "./net.js";

/** Gains become probabilities as p ∝ exp(gain / TAU), which the runtime's gate turns back: gain = TAU · ln(p / p₀). */
const TAU = 4;

let net: Net | null = null;

export interface NetInfo {
  version: string;
  gate: ModelGate;
  bytes: number;
}

/** Fetches the weights (once) and unpacks them: `decide` works from then on. */
export async function load(): Promise<NetInfo> {
  const { WEIGHTS: w } = await import("./weights.js");
  net ??= createNet(w);
  return { version: w.version, gate: { ...(w.gate as ModelGate), kind: "gain", tauGain: TAU }, bytes: net.bytes };
}

function choice(p: Record<string, number>): Answer {
  const names = Object.keys(p);
  let best = names[0];
  for (const n of names) if (p[n] > p[best]) best = n;
  const k = names.length;
  return { type: "choice", choice: best, confidence: k > 1 ? Math.max(0, (k * p[best] - 1) / (k - 1)) : 1, probabilities: p };
}

function normal(p: Record<string, number>): Record<string, number> {
  let s = 0;
  for (const k in p) s += p[k];
  for (const k in p) p[k] = s > 0 ? p[k] / s : 1 / Object.keys(p).length;
  return p;
}

/** Whether the questions offer a name Reflex has never seen: only its description says what it means. */
export function unknown(questions: Record<string, Question>): boolean {
  const own = (q: string, known: Record<string, unknown>) => Object.keys((questions[q] as { criteria?: Record<string, string> } | undefined)?.criteria ?? {}).some((k) => !(k in known));
  return own("action", BUILTIN_ACTIONS) || own("diagnosis", DEFAULT_DIAGNOSES);
}

/**
 * The answers to a built-in decision's two questions (`action`, `diagnosis`), in their criteria's order, from the
 * numbers of a situation (`reflexFeatures`). An action the network has no head for is never chosen; null when it does not
 * know the trigger at all (weights from before there was one).
 */
export function decide(f: FeatureMap, trigger: TriggerKind, questions: Record<string, Question>): Record<string, Answer> | null {
  if (!net!.knows(trigger)) return null;
  const r = net!.run(f, trigger);
  const out: Record<string, Answer> = {};
  const A = questions.action;
  if (A?.type === "choice") {
    const p: Record<string, number> = {};
    for (const a of Object.keys(A.criteria)) p[a] = a === PASSIVE[trigger] ? 1 : a in r.gain ? Math.exp(Math.min(50, r.gain[a]) / TAU) : 0;
    out.action = choice(normal(p));
  }
  const Q = questions.diagnosis;
  if (Q?.type === "choice") {
    const p: Record<string, number> = {};
    for (const d of Object.keys(Q.criteria)) p[d] = r.diagnosis[d] ?? 0;
    out.diagnosis = choice(normal(p));
  }
  return out;
}
