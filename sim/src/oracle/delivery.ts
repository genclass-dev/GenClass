// The name of an answer or a message that was handed over: what it did to the page, taken from all the writes it caused
// and not from the first one (which is often just `loading: false`). An answer that the app dropped did nothing: healthy.

import type { Knowledge, SimWrite } from "./knowledge.js";

/** Worst first. */
const ORDER = ["stale", "conflict", "duplicate", "inconsistent", "unusual", "failing", "overload", "slow", "transient"];

/** A field that weighs less than this in the damage (loading, saving, error, open) is a flag, not what the page says. */
const FLAG = 0.25;

/** The fields with data that this write changed (undefined: the store is one value). */
function data(w: SimWrite, weights: Record<string, number>): string[] {
  return (w.changed ?? w.fields ?? ["*"]).filter((f) => (weights[f] ?? 1) >= FLAG);
}

/** Was the write already older data at `t`? What the visitor did only after that, nobody could know at `t`. */
function staleBy(know: Knowledge, w: SimWrite, t: number, fields: string[]): boolean {
  const ops = [...(w.ops ?? []), ...(w.op !== undefined ? [w.op] : [])].map((id) => know.getOp(id)!);
  const intent = know.getIntent(w.intent ?? ops[0]?.intent);
  if (intent && know.superseded(intent.id) && !know.superseded(intent.id, t)) {
    const t0 = Math.min(...ops.map((o) => o.t0));
    return know.writes.some((x) => x.role === "input" && x.store === w.store && x.t > t0 && x.t <= t && x.fields?.some((f) => fields.includes(f)));
  }
  return true;
}

/**
 * Verdict of a delivery on the app operation `op` (or the live message `push`), asked at `t`: before the app got the
 * answer when it was held, some time after that (and after what the app did with it) when it was not.
 */
export function deliveryVerdict(know: Knowledge, from: { op?: number; push?: number }, t: number, weights: Map<string, Record<string, number>>): string {
  let worst = ORDER.length;
  const got = from.op === undefined ? 0 : (know.getOp(from.op)?.tEnd ?? t);
  for (const w of know.writes) {
    if (w.t < got || w.role === "input" || !w.diag || w.diag === "expected") continue;
    if (!(from.op !== undefined && (w.op === from.op || w.ops?.includes(from.op))) && !(from.push !== undefined && w.push === from.push)) continue;
    const fields = data(w, weights.get(w.store) ?? {});
    if (!fields.length) continue;
    if (w.diag === "stale" && w.t > t && !staleBy(know, w, t, fields)) continue;
    const i = ORDER.indexOf(w.diag);
    if (i >= 0 && i < worst) worst = i;
  }
  return ORDER[worst] ?? "expected";
}
