// Reflex inference: a small fully connected network in plain JavaScript. No WebAssembly, no worker: the weights, one
// character each, are a script file of their own (weights.ts, written by training/reflex/export.py) and are unpacked once.
//
// The first layer is sparse. Every input is a number the runtime may not know: a known one contributes z · W[j], an
// unknown one a learned "unknown" vector U[j]. Those are summed once for "everything unknown", so an evaluation only
// touches the facts this situation has.

import type { TriggerKind } from "../types.js";
import type { FeatureMap } from "./features.js";

export interface Weights {
  version: string;
  /** Feature names, in input order. */
  cols: string[];
  /** Per feature: middle and spread (z = (x - mid) / scale, clipped to ±4). */
  mid: number[];
  scale: number[];
  /**
   * Per feature that has them (by input index): the edges of its steps. Between two edges its effect is a line of its
   * own, so 0.17 s and 1.7 s between two clicks can mean different things.
   */
  steps: Record<string, number[]>;
  triggers: TriggerKind[];
  /** Outputs of the gain head: "trigger/action". Cost units better than the passive action; harm counts three times. */
  pairs: string[];
  diagnoses: string[];
  /** Hidden widths. */
  h: [number, number, number];
  /**
   * The matrices in order: W, U, T (triggers), S (steps), A2, A3, G, D; one character per weight, -31 to 31 (`#` to `a`,
   * with `~` for the backslash), times one scale per input (W, U, T, S) or output row.
   */
  q: string;
  /** The scales of those matrices, then the biases (b1, b2, b3, bG, bD), per pair the output scale, and b1 plus every row of U (older weights: without it): float32, base64. */
  f: string;
  /** The gate: margins in cost units per trigger and level (ModelGate, kind "gain"). */
  gate: unknown;
}

const CLIP = 4;

function bytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** b += W·x for a row-major matrix, four rows' sums at a time are not worth it at this size: plain loops. */
function dense(W: Float32Array, x: Float32Array, b: Float32Array, out: Float32Array): void {
  const n = x.length;
  for (let r = 0, k = 0; r < out.length; r++) {
    let s = b[r];
    for (let c = 0; c < n; c++, k++) s += W[k] * x[c];
    out[r] = s;
  }
}
const relu = (x: Float32Array): void => {
  for (let i = 0; i < x.length; i++) if (x[i] < 0) x[i] = 0;
};

export interface Net {
  readonly bytes: number;
  /** Whether it was trained on this trigger. */
  knows(trigger: TriggerKind): boolean;
  /** Gains per action of the trigger (cost units) and the diagnosis probabilities. */
  run(f: FeatureMap, trigger: TriggerKind): { gain: Record<string, number>; diagnosis: Record<string, number> };
}

export function createNet(w: Weights): Net {
  const [h1, h2, h3] = w.h;
  const n = w.cols.length;
  const nT = w.triggers.length;
  const nG = w.pairs.length;
  const nD = w.diagnoses.length;
  const f = new Float32Array(bytes(w.f).buffer);
  let qi = 0;
  let fi = 0;
  const floats = (len: number) => f.subarray(fi, (fi += len));
  // one scale per row of the stored matrix
  const mat = (rows: number, cols: number): Float32Array => {
    const s = floats(rows);
    const out = new Float32Array(rows * cols);
    for (let r = 0, k = 0; r < rows; r++)
      for (let c = 0; c < cols; c++, k++) {
        const v = w.q.charCodeAt(qi++);
        out[k] = ((v === 126 ? 92 : v) - 66) * s[r];
      }
    return out;
  };
  const W = mat(n, h1); // one row per feature: its contribution to the first layer
  const U = mat(n, h1);
  const T = mat(nT, h1);
  // the steps of a feature, with the sums up to each: a value touches one step and one sum. Summed when first needed, so
  // that unpacking stays short
  const steps: ({ e: number[]; S: Float32Array; P?: Float32Array } | undefined)[] = [];
  const sums = (S: Float32Array): Float32Array => {
    const P = new Float32Array(S.length + h1);
    for (let k = 0; k < S.length; k++) P[k + h1] = P[k] + S[k];
    return P;
  };
  const S = mat(Object.values(w.steps).reduce((a, e) => a + e.length - 1, 0), h1);
  let at0 = 0;
  for (const j in w.steps) {
    const e = w.steps[j];
    const m = e.length - 1;
    steps[+j] = { e, S: S.subarray(at0 * h1, (at0 += m) * h1) };
  }
  const A2 = mat(h2, h1);
  const A3 = mat(h3, h2);
  const G = mat(nG, h3);
  const D = mat(nD, h3);
  const b1 = floats(h1);
  const b2 = floats(h2);
  const b3 = floats(h3);
  const bG = floats(nG);
  const bD = floats(nD);
  const outScale = floats(nG);
  // first layer when nothing is known, per trigger: b1 and every row of U. export.py has added it up, for it is as many
  // sums as U has numbers, at every load (weights without it: added up here)
  let zero = floats(h1);
  if (!zero.length) {
    zero = Float32Array.from(b1);
    for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < h1; i++, k++) zero[i] += U[k];
  }
  const none = w.triggers.map((_, t) => zero.map((x, i) => x + T[t * h1 + i]));
  const at = new Map(w.cols.map((c, i) => [c, i]));
  const pairs = w.pairs.map((p) => p.split("/") as [TriggerKind, string]);
  const x1 = new Float32Array(h1);
  const x2 = new Float32Array(h2);
  const x3 = new Float32Array(h3);
  const g = new Float32Array(nG);
  const d = new Float32Array(nD);
  return {
    bytes: w.q.length + f.length * 4,
    knows: (trigger) => w.triggers.includes(trigger),
    run(feat, trigger) {
      const t = w.triggers.indexOf(trigger);
      if (t < 0) throw new Error(`reflex: no head for ${trigger}`);
      x1.set(none[t]);
      for (const name in feat) {
        const j = at.get(name);
        const v = feat[name];
        if (j === undefined || !Number.isFinite(v)) continue;
        const z = Math.min(CLIP, Math.max(-CLIP, (v - w.mid[j]) / w.scale[j]));
        const st = steps[j];
        if (!st) for (let i = 0, k = j * h1; i < h1; i++, k++) x1[i] += z * W[k] - U[k];
        else {
          const { e, S } = st;
          const P = (st.P ??= sums(S));
          const m = e.length - 1;
          let s = 0;
          while (s < m && v >= e[s + 1]) s++;
          const r = s < m ? Math.max(0, (v - e[s]) / (e[s + 1] - e[s])) : 0;
          for (let i = 0, k = j * h1, p = s * h1; i < h1; i++, k++, p++) x1[i] += z * W[k] - U[k] + P[p] + (r && r * S[p]);
        }
      }
      relu(x1);
      dense(A2, x1, b2, x2);
      relu(x2);
      dense(A3, x2, b3, x3);
      relu(x3);
      if (h3 === h2) for (let i = 0; i < h3; i++) x3[i] += x2[i];
      dense(G, x3, bG, g);
      dense(D, x3, bD, d);
      const gain: Record<string, number> = {};
      pairs.forEach(([tr, a], i) => {
        if (tr === trigger) gain[a] = g[i] * outScale[i];
      });
      const top = Math.max(...d);
      let sum = 0;
      for (let i = 0; i < nD; i++) sum += d[i] = Math.exp(d[i] - top);
      const diagnosis: Record<string, number> = {};
      w.diagnoses.forEach((k, i) => (diagnosis[k] = d[i] / sum));
      return { gain, diagnosis };
    },
  };
}
