// What a batch of whole visits (visits.ts) says, per kind of app: how many visits had trouble, how many ended wrong
// (the page or the server not as in the ideal visit), and, beside a second batch over the same visits, how many of the
// wrong ones ended right and how many of the right ones ended wrong.

import type { CostBreakdown } from "./oracle/cost.js";

export interface Visit {
  seed: number;
  family: string;
  kinds?: string[];
  cost?: Pick<CostBreakdown, "total" | "finalClient" | "finalServer" | "shownErrors" | "uncaught">;
  ran?: Record<string, number>;
  error?: string;
}

/** The end is not what it should be: a noticeable part of what the page shows, or anything on the server. */
export const wrongEnd = (v: Visit): boolean => v.cost!.finalClient > 0.05 || v.cost!.finalServer > 0.05;
/** One error shown costs 1.5, an entry too many or too few on the server 25. */
const CLEAR = 1;
/** The visitor met trouble on the way: a wrong end, an error shown or an error that nobody caught. */
export const trouble = (v: Visit): boolean => wrongEnd(v) || v.cost!.shownErrors > 0 || v.cost!.uncaught > 0;

export interface FamilyRow {
  kind: string;
  visits: number;
  trouble: number;
  wrong: number;
  repaired: number;
  broken: number;
  /** Visits that cost at least CLEAR less, or more, than without. */
  better: number;
  worse: number;
  /** Visits in which something was done. */
  touched: number;
  /** Mean cost of a visit without and with. */
  cost: number;
  costWith: number;
}

export function familyRows(none: Visit[], withIt?: Visit[]): FamilyRow[] {
  const other = new Map((withIt ?? []).filter((v) => v.cost).map((v) => [v.seed, v]));
  const rows = new Map<string, FamilyRow>();
  for (const v of none) {
    const w = withIt ? other.get(v.seed) : v;
    if (!v.cost || !w) continue;
    for (const kind of ["all", ...new Set(v.kinds ?? [v.family])]) {
      let r = rows.get(kind);
      if (!r) rows.set(kind, (r = { kind, visits: 0, trouble: 0, wrong: 0, repaired: 0, broken: 0, better: 0, worse: 0, touched: 0, cost: 0, costWith: 0 }));
      r.visits++;
      if (trouble(v)) r.trouble++;
      if (wrongEnd(v)) r.wrong++;
      if (wrongEnd(v) && !wrongEnd(w)) r.repaired++;
      if (!wrongEnd(v) && wrongEnd(w)) r.broken++;
      if (v.cost.total - w.cost!.total >= CLEAR) r.better++;
      if (w.cost!.total - v.cost.total >= CLEAR) r.worse++;
      if (withIt && Object.keys(w.ran ?? {}).length) r.touched++;
      r.cost += v.cost.total;
      r.costWith += w.cost!.total;
    }
  }
  for (const r of rows.values()) {
    r.cost /= r.visits;
    r.costWith /= r.visits;
  }
  return [...rows.values()].sort((a, b) => b.visits - a.visits || (a.kind < b.kind ? -1 : 1));
}

export function visitTable(none: Visit[], withIt?: Visit[]): string {
  const head = ["app", "visits", "trouble", "wrong end", ...(withIt ? ["touched", "repaired", "made wrong", "better", "worse"] : []), "cost", ...(withIt ? ["cost with"] : [])];
  const body = familyRows(none, withIt).map((r) => [r.kind, r.visits, r.trouble, r.wrong, ...(withIt ? [r.touched, r.repaired, r.broken, r.better, r.worse] : []), r.cost.toFixed(2), ...(withIt ? [r.costWith.toFixed(2)] : [])].map(String));
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)));
  return [head, ...body].map((r) => r.map((c, i) => (i ? c.padStart(w[i]!) : c.padEnd(w[i]!))).join("  ")).join("\n");
}
