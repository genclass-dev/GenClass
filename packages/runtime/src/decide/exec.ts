// The seam between the decision flow and the subject of a trigger. Each observer (fetch, XHR, hub, miner)
// implements a Controller for its subject: `passive()` lets it proceed unchanged, `run(action)` performs a
// built-in action and says exactly what changed.

import type { LateHandle } from "../reflex/late.js";
import type { Writes } from "../reflex/writes.js";
import type { Clock, OpScope } from "../types.js";
import type { Context } from "../trace/context.js";
import type { OpRec, StartOpts } from "../trace/ops.js";
import type { Redactor } from "../util.js";
import type { ReqMeta, SubjectSpec } from "../situation/env.js";
import type { ResponseCache } from "../observe/cache.js";

export interface ActionEffect {
  /** One sentence: exactly what GenClass altered. */
  changed: string;
  undo?: () => void;
  /** Resolves once it altered something, which may be never: only then it is told and counted. */
  when?: Promise<void>;
  /** Called with the ActionRecord once it exists (effects that keep acting later, e.g. delivery discard). */
  onRecord?: (r: import("../types.js").ActionRecord) => void;
}

export interface Controller {
  /** Run the passive action (let the subject proceed unchanged). Called at most once. */
  passive(): void;
  /** Run a built-in action. Throw (or reject) when it cannot be performed; the passive action then runs. */
  run(action: string): ActionEffect | Promise<ActionEffect>;
  /**
   * Late revert (held writes only): the hold budget expired and the write applied; a `discard` decided afterwards
   * reverts exactly that write. `revertable()` returns null when it can, else the reason it cannot.
   */
  revertable?(): string | null;
  revert?(): ActionEffect;
  /** The subject already proceeded (write applied, request sent, response delivered): actions (or this one) now come too late. */
  proceeded?(action?: string | null): boolean;
  /** A queued decision about this subject is no longer worth computing (delivered, superseded, aborted). */
  stale?(): boolean;
  /**
   * Gate steps 1–3 checked again when the answer arrives (a subject decided in the background can change meanwhile):
   * a block found then counts like TriggerOpts.block.
   */
  block?(): TriggerOpts["block"];
}

export interface TriggerOpts {
  /** The subject waits for the decision (held write/request/failure). */
  hold: boolean;
  priority: number;
  /**
   * When the subject started waiting (a deferred re-decision, a delivery that waited for its body, a request that
   * waited for its body to be read): holdBudgetMs is a ceiling on its total added latency.
   */
  heldSince?: number;
  /**
   * Gate steps 1–3 for a trigger with no subject op (an inconsistency): set when an op that is protected,
   * cross-origin or under an off/observe route scope wrote what its actions would change. Nothing non-passive runs.
   */
  block?: "protected" | "cross-origin" | "scope" | null;
}

export interface EndOpts {
  code?: number | string;
  errorText?: string;
  /** Counts as a failure in baselines (network error, timeout, 5xx/429/408). */
  failure?: boolean;
  /** Answered by GenClass (cache, coalesce, block): not a real round trip, kept out of latency baselines. */
  synthetic?: boolean;
}

/** What network observers need from the runtime. */
export interface NetHost {
  readonly clock: Clock;
  readonly ctx: Context;
  readonly global: Record<string, unknown>;
  readonly cache: ResponseCache;
  redact(): Redactor;
  baseHref(): string | undefined;
  startOp(kind: "fetch" | "xhr" | "ws", name: string, o: Omit<StartOpts, "startSeq" | "t">): OpRec;
  endOp(op: OpRec, status: "ok" | "error" | "aborted" | "blocked", o?: EndOpts): void;
  /** True when triggers may be raised for this op (not paused, not a GenClass-issued request). */
  gated(op: OpRec): boolean;
  /**
   * Whether a request trigger for this op could hold it at all: a ready model, guard or heal in force for it, and
   * the op neither protected, cross-origin nor created under an off/observe route scope. False: the request never
   * waits for anything, so it is sent at once (also before its body is read for its identity).
   */
  mayHold?(op: OpRec): boolean;
  /** The hold budget in ms (policy.holdBudgetMs): a wait before a held subject is decided never exceeds it. */
  holdBudgetMs?(): number;
  /** A request's scope (protect, labels, correlation), or "ignore": pass-through, no op (OPTIONS-SPEC §4.4). */
  scopeOf?(r: { url: string; method: string; channel: "fetch" | "xhr" | "ws" | "sse"; headers?: Record<string, string> }): OpScope | "ignore";
  trigger(spec: SubjectSpec, ctl: Controller, opts: TriggerOpts): void;
  /** Schedule the stall check for an in-flight request; returns a cancel function. */
  watchStall(op: OpRec, req: ReqMeta, ctl: () => Controller): () => void;
  failureStreak(sig: string): number;
  /** A newer write to the address of this one, or around it, went out: sending this one again would undo it. */
  overwritten?(op: OpRec): boolean;
  /** What is known about writes that fail (set by the Reflex chunk). */
  writes?(): Writes | null;
  /** How long `req` waits for the answer of the identical request `other` (coalesce) before it is sent itself. */
  patience(req: ReqMeta, other: OpRec): number;
  emit(name: string, data?: Record<string, unknown>, op?: OpRec): void;
  /** Run `f` after `ms`, or at once (`off`) when GenClass is turned off or paused before that. Returns what takes it back. */
  later(ms: number, f: (off: boolean) => void): () => void;
  /**
   * A response is about to reach the app: the delivery gate. `release` delivers it (now or after a decision);
   * called at most once; synchronously when nothing is salient.
   */
  deliver(o: { op: OpRec; req: ReqMeta; status: number; body?: () => Promise<unknown> } & Omit<LateHandle, "op" | "req" | "status">, release: () => void): void;
  /** A successful response arrived (any method): its parsed JSON body, read from a clone, for read-your-writes. */
  noteResponse?(o: { op: OpRec; req: ReqMeta; status: number; body: () => Promise<unknown> }): void;
  /** The app is about to hear how a request ended (src/reflex/press.ts). */
  heard?(op: OpRec, code: number | string | undefined): void;
  /** A request identity that matches nothing else (bodies that cannot be read cheaply). */
  uniqueId(): string;
  /** Set a request's identity once known (after reading its body) and register it. */
  setIdentity(op: OpRec, req: ReqMeta, identity: string): void;
}
