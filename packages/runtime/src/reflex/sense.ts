// What every sense of the Reflex chunk gets from the runtime, and the few things they all need. A sense gathers evidence,
// says what can be done without hurting a correct app, and carries out what the model chose. It decides nothing (AGENTS.md
// rule 2).

import type { ActionEffect, Controller } from "../decide/exec.js";
import type { Clock, UserAction } from "../types.js";
import type { LateHost } from "./late.js";
import type { Read, Sent } from "./writes.js";
import type { SubjectSpec } from "../situation/env.js";
import { isRead, type OpRec } from "../trace/ops.js";

export type Put = (name: string, v: number | boolean | undefined | null) => void;

/** Times and counts as the model is told them. */
export const lg = (x: number): number => Math.log1p(Math.max(0, x));

/** A request that changes something at the server. */
export const isWrite = (o: { method?: string } | undefined): boolean => !!o?.method && !isRead(o.method);

/** What the user did, when it is that. */
export const actionOf = (o: OpRec | undefined): UserAction | undefined => (o?.meta as { action?: UserAction } | undefined)?.action;

/** What an event hit (what is in a shadow root is told only while the event is on its way). */
export const hit = (e: Event): EventTarget | null => e.composedPath?.()[0] ?? e.target;

/** What an observer is told: every text and attribute, with what it said before. */
export const ALL = { subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true, attributeOldValue: true };

export function observer(global: Record<string, unknown>, f: (rs: MutationRecord[]) => void): MutationObserver | undefined {
  const Obs = global.MutationObserver as typeof MutationObserver | undefined;
  return typeof Obs === "function" ? new Obs(f) : undefined;
}

/**
 * Do `f` when the page has had `ms` for itself. The time runs from the end of the code that runs now: how long that takes
 * says how fast the device is, not what the page does. Returns how to call it off.
 */
export function free(clock: Clock, ms: number, f: () => void): () => void {
  let t = clock.setTimeout(() => (t = clock.setTimeout(f, ms)), 0);
  return () => clock.clearTimeout(t);
}

/** What goes wrong in `f` ends the sense, not more. */
export function guard<T>(s: { off(): void }, f: () => T): T | undefined {
  try {
    return f();
  } catch {
    s.off();
    return undefined;
  }
}

/** `LateHost`: env, clock, global, and storage that outlives the page (`keep`; a sense adds its own suffix to `keep.key`). */
export interface SenseHost extends LateHost {
  /** Ask about a subject the sense found itself; nothing waits for the answer. */
  trigger?(spec: SubjectSpec, ctl: Controller): void;
  /** Run the resync handlers of these stores. */
  resync?(stores: string[]): Promise<ActionEffect>;
  /** The app sends a request, or gets a good answer to a read; a request of its own failed, and it is about to hear so (src/visit/index.ts). */
  sent?(s: Sent | Read): void;
  failed?(op: OpRec, answer: Response): void;
  /** Do something of GenClass's own: what it sends is recorded as that, and never asked about. */
  quiet?<T>(name: string, f: () => T): T;
  /** Nothing the visitor could see has changed since the press that made the app send this (src/reflex/press.ts). */
  still?(op: OpRec): boolean;
  /** A request of the app's waited so long for something other than its decision (`rt.summary().heldMs`). */
  held?(ms: number): void;
}

export interface Sense {
  /** Its numbers about a subject (called for every subject; returns at once when it has nothing to say). */
  features(s: SubjectSpec, now: number, put: Put): void;
  /** Take every listener and timer back (rt.destroy, the text model takes over). */
  off(): void;
}
