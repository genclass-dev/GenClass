// `again` (late.ts): an older answer took the newer one off the page. What it wrote over is put back, by the app's own
// means: the React state setters it called (discover/react.ts tells of every call), or the fields of a store that
// GenClass can write. No input is made up, no request is sent, and what it did besides (a spinner stopped, a count of
// what is under way) stays done.
//
//   state set to a value     gets the value it had right before the older answer, once React had shown that
//   state set by a function  a number is a count that each answer moves for itself: left alone. Anything else: no repair
//   a reducer                gets the newer answer's actions once more, only when that ends in the state it had
//   a number                 when both answers say theirs. One that moved by one is a count: left alone. Any other: no
//                            repair, half of one would be worse than none
//   a flag                   when the newer answer set it, else it may mark what is under way
//
// Not possible when anything else wrote that state since, or when nothing of it came from the newer answer.

import type { OpRec } from "../trace/ops.js";
import type { SenseHost } from "./sense.js";

/** A React state setter as the app got it; `s`: what the hook last returned to a render, `r`: its reducer. */
export interface Setter {
  (v: unknown): unknown;
  s?: unknown[];
  r?: (state: unknown, action: unknown) => unknown;
}

interface Call {
  set: Setter;
  arg: unknown;
  op: OpRec | null;
  was: unknown[] | undefined;
}

const MAX_CALLS = 64;
/** A number above this counts nothing that is under way. */
const MAX_COUNT = 1000;
const { is, keys } = Object;

const alike = (a: unknown, b: unknown): boolean => {
  if (is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const k = keys(a);
  return k.length === keys(b).length && k.every((x) => is((a as Record<string, unknown>)[x], (b as Record<string, unknown>)[x]));
};

/** Whether an answer says this number or flag: as a value, or as the length of a list. */
export function says(body: string | undefined, v: unknown): boolean {
  try {
    const stack: unknown[] = [JSON.parse(body!)];
    for (let n = 0; stack.length && n < 2000; n++) {
      const x = stack.pop();
      if (is(x, v) || (Array.isArray(x) && x.length === v)) return true;
      if (x && typeof x === "object") stack.push(...Object.values(x).slice(0, 200));
    }
  } catch {
    /* not JSON */
  }
  return false;
}

export class Redo {
  private calls: Call[] = [];

  constructor(private readonly h: SenseHost) {}

  /** The app calls a state setter. */
  called(set: Setter, arg: unknown, op: OpRec | null): void {
    this.calls.push({ set, arg, op, was: set.s });
    if (this.calls.length > MAX_CALLS) this.calls.shift();
  }

  clear(): void {
    this.calls = [];
  }

  /**
   * Whether a store shows what the app keeps. One whose getter makes its objects anew each time may show less of them
   * than there is, and the rest would be gone once they are put back.
   */
  private whole(path: string): boolean {
    const { hub } = this.h.env;
    const s = hub.stores.get(path.split(".")[0])!;
    const [x, y] = [hub.read(s), hub.read(s)] as Record<string, unknown>[];
    return is(x, y) || (!!x && !!y && Object.keys(x).every((k) => is(x[k], y[k])));
  }

  /** How the page gets back what the older answer `a` took from `b` (`A`, `B`: their bodies): 1 by React's setters, 2 by the store. */
  plan(a: OpRec, b: OpRec, A: string | undefined, B: string | undefined): { way: 1 | 2; run: () => void } | undefined {
    const { ops } = this.h.env;
    const by = (o: OpRec, c: { op?: OpRec | null; writer?: number | null }) => {
      const w = c.op ?? ops.get(c.writer);
      return !!w && ops.isAncestorOrSelf(o, w);
    };
    /** 1: put it back, 0: leave it, -1: no repair. `own`: the newer answer set it. */
    const fate = (was: unknown, now: unknown, own: boolean): number => {
      if (typeof was === "boolean") return own ? 1 : 0;
      if (typeof was === "number") {
        if (Math.abs(was) > MAX_COUNT || ((was !== 1 || now !== 0) && says(B, was) && says(A, now))) return 1;
        return Math.abs(was - (now as number)) === 1 ? 0 : -1;
      }
      // in an object all of it goes back, or nothing
      const [x, y] = [was, now] as Record<string, unknown>[];
      if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x)) for (const k of keys(x)) if (!is(x[k], y[k]) && typeof x[k] !== "object" && fate(x[k], y[k], own) < 1) return -1;
      return 1;
    };
    const { calls } = this;
    const out: [Setter, unknown][] = [];
    const done = new Set<Setter>();
    let real = false;
    for (const [i, c] of calls.entries()) {
      const { set } = c;
      if (done.has(set) || !by(a, c)) continue;
      done.add(set);
      const before = calls.slice(0, i).filter((x) => x.set === set);
      const since = calls.slice(i).filter((x) => x.set === set);
      const was = c.was?.[0];
      const now = set.s?.[0];
      if (!c.was || since.some((x) => !by(a, x))) return undefined;
      if (is(now, was)) continue;
      const theirs = before.filter((x) => by(b, x));
      if (set.r) {
        if (!theirs.length || !alike(theirs.reduce((s, x) => set.r!(s, x.arg), now), was)) return undefined;
        for (const x of theirs) out.push([set, x.arg]);
        real = true;
        continue;
      }
      if (since.some((x) => typeof x.arg === "function") || typeof was === "function") {
        if (typeof was === "number") continue;
        return undefined;
      }
      if (before.some((x) => x.was === c.was && !is(x.arg, was))) return undefined; // written, and not shown yet
      const own = theirs.some((x) => is(x.arg, was));
      const f = fate(was, now, own);
      if (f < 0) return undefined;
      if (f) out.push([set, was]);
      real ||= own && !!f;
    }
    if (real) return { way: 1, run: () => out.forEach(([set, v]) => set(v)) };
    const { env } = this.h;
    const fields = new Map<string, { value: unknown; removed: boolean }>();
    for (const { path } of env.chainWrites(a)) {
      if (!env.writable(path.split(".")[0])) continue;
      const hist = env.hub.field(path)?.hist ?? [];
      const i = hist.findIndex((x) => by(a, x));
      if (i < 0) continue;
      const own = i > 0 && by(b, hist[i - 1]);
      const f = fate(hist[i].before, env.hub.valueAt(path), own);
      if (!i || f < 0 || hist.slice(i).some((x) => !by(a, x)) || !this.whole(path)) return undefined;
      if (f) fields.set(path, { value: hist[i].before, removed: hist[i].beforeLeaf === undefined });
      real ||= own && !!f;
    }
    return real ? { way: 2, run: () => void env.hub.restoreFields(fields, null) } : undefined;
  }
}
