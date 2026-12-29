// Second presses, kept from the app by the world itself. Two uses:
//
// - a yardstick for whole visits (realapps/src/harness/visits.ts, conditions `once` and `oracle`): what it is worth when
//   every second press that could be skipped is, and when only those nobody meant are;
// - until the library asks about them (its trigger `press`), it asks the recording decider in its place, so that both
//   generators already explore, force and label `hear` and `skip`. A library that has the trigger: never used there.

/** Visits as with a good network, which keeps from the app what nobody meant (`handled`): elsewhere a "+" too many is
 * made good when the next, meant one is skipped, and that says nothing about skipping. Half of all, and most when only
 * presses are labelled: not all, for where nothing is skipped yet the presses before are slips too. */
export const handledVisit = (rng: { bool(p: number): boolean }, triggers?: readonly string[]): boolean => rng.bool(triggers?.length && triggers.every((t) => t.startsWith("press")) ? 0.7 : 0.5);
export const HEARD = 0.1;

/** Requests of the presses so far. */
export interface Sent {
  t0: number;
  td?: number;
  write: boolean;
  failed: boolean;
}
export interface Second {
  /** The user operations of this press and of the first one. */
  op: number;
  first: number;
  gap: number;
  same: "element" | "place";
  /** What the app would get to know anyway: the contract's numbers, as far as the world has them. */
  numbers: Record<string, number>;
  name: string;
}
export interface PressHost {
  now(): number;
  /** The requests this user operation caused. */
  sent(op: number): Sent[];
  /** `skip` keeps it from the app; anything else lets it through. */
  decide(s: Second): string | undefined;
}

/** Longer after the first press it is a new one. */
const LATER = 3000;
/** The same place: no hand is steadier. */
const NEAR = 12;
/** Who presses once more this long after a skip (from, to) means it: that control is left alone from then on. Later it
 * is a new errand, and people who double-click do it every time. */
const INSIST = [500, 6000] as const;
const CONTROL = "button,a,label,input,[role]";
const lg = (x: number): number => Math.log1p(Math.max(0, x));

type El = { closest?(sel: string): El | null; getAttribute?(k: string): string | null; textContent?: string | null };

export class Presses {
  private op: { id: number; seen: boolean } | null = null;
  private last: { ops: number[]; el: El; t: number; x: number; y: number } | null = null;
  private skipped: { el: El; t: number } | null = null;
  private readonly alone = new WeakSet<object>();

  /** `on`: hears clicks after the library, which makes the user operation, and before the app. */
  constructor(on: { addEventListener(type: string, fn: (e: Event) => void, capture: boolean): void }, private readonly host: PressHost) {
    on.addEventListener("click", (e) => this.heard(e as MouseEvent), true);
  }

  /** The library made a user operation: that of the event under way. One press can have several, and the request hangs
   * on the last: a click, and then the submit or change that the browser makes of it. */
  user(id: number): void {
    this.op = { id, seen: false };
    if (this.last?.t === this.host.now()) this.last.ops.push(id);
  }

  private heard(e: MouseEvent): void {
    const target = e.target as El | null;
    const el = target?.closest?.(CONTROL) ?? target;
    if (!el || !this.op || this.op.seen) return;
    this.op.seen = true;
    const op = this.op.id;
    const t = this.host.now();
    if (this.skipped?.el === el) {
      const since = t - this.skipped.t;
      if (since > INSIST[0]) this.skipped = null;
      if (since > INSIST[0] && since < INSIST[1]) this.alone.add(el);
    }
    const l = this.last;
    const same = !l || t - l.t > LATER ? null : l.el === el ? "element" : Math.hypot(e.clientX - l.x, e.clientY - l.y) <= NEAR ? "place" : null;
    if (!l || !same) return void (this.last = { ops: [op], el, t, x: e.clientX, y: e.clientY });
    const gap = t - l.t;
    const sent = l.ops.flatMap((o) => this.host.sent(o));
    Object.assign(l, { el, t });
    if (sent.length && !sent.every((s) => s.failed) && !this.alone.has(el)) {
      const back = sent.filter((s) => s.td !== undefined);
      const numbers = { "k.gap": lg(gap), "k.clicks": e.detail, "k.same": +(same === "element"), "k.sent": sent.length, "k.writes": sent.filter((s) => s.write).length, "k.open": sent.length - back.length, "k.failed": sent.filter((s) => s.failed).length, ...(back.length ? { "k.answered": lg(t - Math.max(...back.map((s) => s.td!))) } : {}) };
      const name = (el.getAttribute?.("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      if (this.host.decide({ op, first: l.ops[0]!, gap, same, numbers, name }) === "skip") {
        this.skipped = { el, t };
        e.stopImmediatePropagation();
        e.preventDefault();
        return;
      }
    }
    l.ops.push(op);
  }
}

/** What the library would ask, for the recording deciders. */
export const question = (s: Second) => ({
  trigger: "press" as const,
  state: { now: `The visitor pressed ${JSON.stringify(s.name)} again ${(s.gap / 1000).toFixed(2)} s after the press before, ${s.same === "element" ? "on the same control" : "where something else stands by now"}.` },
  questions: {
    action: { type: "choice" as const, instructions: "", criteria: { hear: "pass the press on to the page", skip: "keep this second press from the page: it was not meant" } },
    diagnosis: { type: "choice" as const, instructions: "What is happening here?", criteria: { expected: "nothing is wrong", duplicate: "the same thing happened twice" } },
  },
  subject: { kind: "press" as const, op: s.op, first: s.first },
});
