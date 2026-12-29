// When the visitor did things, on a clock that is theirs. A page that computes for 240 ms hears of the next press 240 ms
// late, and sends what the first one asks for as late: how far two of them are apart, or an answer and the press after it,
// would say how fast the device is, not what the visitor did. Reflex is told the visitor's times (src/reflex/features.ts,
// second.ts, late.ts); the text model's facts say when the page got to it.

import type { Clock } from "../types.js";
import type { OpRec, OpRegistry } from "./ops.js";

/** Later acts than this many are not remembered: what lies before them is told by the page's own clock. */
const KEEP = 64;

/** One thing the visitor did, which may tell several events: when it was, when the page heard of it, and when the app's code for it was done. */
interface Act {
  at: number;
  heard: number;
  /** The first operation from then on. */
  from: number;
  over?: number;
}

/** When the visitor did it; `now` for an event that a program made, or whose time cannot be right. */
export const eventTime = (e: Event, now: number): number => (e.isTrusted && e.timeStamp > 0 && e.timeStamp <= now ? e.timeStamp : now);

export class Acts {
  private readonly list: Act[] = [];
  /** The one that this task is about. */
  private now: Act | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly ops: OpRegistry,
  ) {}

  /**
   * The visitor does something in this task: `e` is the key or the press. What follows from that (a form that is sent, a
   * field that changed) comes without it and is no act of its own. (A busy page takes the next press before anything else,
   * `afterTask` included: the one before is over then.)
   */
  add(e?: Event): void {
    const t = this.clock.now();
    const last = this.list.at(-1);
    const at = Math.max(e ? eventTime(e, t) : t, last?.at ?? 0);
    if (this.now) {
      if (!e || this.now.at === at) return;
      this.now.over ??= t;
    }
    const a: Act = (this.now = { at, heard: t, from: this.ops.peekNextId });
    this.list.push(a);
    if (this.list.length > KEEP) this.list.shift();
    this.clock.afterTask(() => {
      a.over ??= this.clock.now();
      if (this.now === a) this.now = undefined;
    });
  }

  /**
   * On the visitor's clock: now, the start of an operation, or a time that has passed. That is from when they last acted,
   * without the time that the app's own code for that took. `m`: as it was told at that moment (situation/past.ts).
   */
  when(x?: OpRec | number, m?: { t: number; next: number }): number {
    const past = typeof x === "number";
    const t = past ? x : (x?.start ?? m?.t ?? this.clock.now());
    for (let i = this.list.length; i--; ) {
      const { at, heard, from, over } = this.list[i];
      if (m && (heard > m.t || from > m.next)) continue;
      if (past ? heard < t : !x || from <= x.id) return at + Math.max(0, t - (over ?? t));
    }
    return t;
  }
}
