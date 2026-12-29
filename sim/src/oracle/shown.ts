// What a page shows although it was not saved. A change shown before its save, whose save then failed, looks the same
// as in the ideal run, where it was saved: the comparison of the two pages alone calls it right, and calls the truth
// ("not liked") wrong. So the simulator keeps a list of its own: the items the page shows otherwise than the server has
// them while nothing is on its way. It is part of the snapshots the cost compares; the runtime never sees it.

import type { Item } from "../net/server.js";
import type { Knowledge, SimOp } from "./knowledge.js";

export interface Truth {
  /** Name in the snapshots: "~" and the feature. */
  name: string;
  weights: Record<string, number>;
  read(): Record<string, unknown>;
}

/**
 * What a second of it costs, next to 1 for a page that is wrong altogether. More than the one item costs that is not as
 * the visitor wanted it (it was not saved, that is so either way), less where a message says that it was not saved.
 */
export const UNSAVED = { unsaved: 0.5, told: 0.25 };

/** The items shown otherwise than the server has them. `busy`: a save of it is on its way, or the page says it waits. */
export function unsaved(shown: Item[], saved: Item[], fields: string[], busy: (id: string) => boolean): string[] {
  const has = new Map(saved.map((x) => [String(x.id), x]));
  const out: string[] = [];
  for (const x of shown) {
    const y = has.get(String(x.id));
    has.delete(String(x.id));
    if (!busy(String(x.id)) && (!y || fields.some((f) => JSON.stringify(x[f]) !== JSON.stringify(y[f])))) out.push(String(x.id));
  }
  for (const id of has.keys()) if (!busy(id)) out.push(id);
  return out;
}

/** An app that takes a change back by itself does it within this. */
const OWN_MS = 2000;

/**
 * The name of "the page still shows a change whose save failed" (trigger inconsistency on a request), asked at `t`:
 * "inconsistent" when it was so and the app did nothing about it by itself. `passive`: nothing was done at `t`, so that
 * what came after is the app's own doing.
 */
export function pressVerdict(know: Knowledge, snapshots: { t: number; state: Record<string, unknown> }[], op: SimOp, t: number, passive: boolean): string {
  const undone = know.writes.some((w) => w.role === "rollback" && w.op === op.id);
  const at = (when: number): string[] | undefined => {
    let s: Record<string, unknown> | undefined;
    for (const x of snapshots) {
      if (x.t > when) break;
      s = x.state;
    }
    const v = s?.[`~${op.feature}`] as { unsaved: string[]; told: string[] } | undefined;
    return v && [...v.unsaved, ...v.told];
  };
  const now = at(t);
  // (a feature without the list: a change was shown, never taken back, and never sent again)
  if (!now) {
    const mine = (x: { intent?: number }) => x.intent !== undefined && x.intent === op.intent;
    return !undone && know.writes.some((w) => w.role === "optimistic" && mine(w)) && !know.ops.some((x) => x.t0 > op.t0 && mine(x)) ? "inconsistent" : "expected";
  }
  const id = (op.key ?? "").split(".row.")[1] ?? "form";
  if (undone || !now.includes(id)) return "expected";
  return passive && !at(t + OWN_MS)?.includes(id) ? "expected" : "inconsistent";
}
