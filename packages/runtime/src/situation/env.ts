// What situation building reads from the runtime, and the subject of each trigger. The runtime implements
// SitEnv from its live trace; nothing in src/situation/* mutates runtime state (situation() is side-effect free
// apart from caching field versions in op.reads).

import type { Profiles, Shape, Unusual } from "../learn/profiles.js";
import type { Baselines } from "../learn/baselines.js";
import type { MutationRec, RecentChange, StoreHub } from "../state/hub.js";
import type { EventLog } from "../trace/events.js";
import type { OpRec, OpRegistry } from "../trace/ops.js";
import type { RtEvent } from "../types.js";
import type { Conflict, Predicted } from "./conflicts.js";
import type { ContentResult } from "./content.js";
import type { CadenceInfo } from "../learn/cadence.js";
import type { Redactor } from "../util.js";
import type { LateInfo } from "../reflex/late.js";
import type { PressInfo } from "../reflex/press.js";
import type { SecondPress } from "../reflex/second.js";
import type { WriteInfo } from "../reflex/writes.js";

export interface ReqMeta {
  method: string;
  url: string;
  signature: string;
  identity: string;
  idempotent: boolean;
  replayable: boolean;
  bodyBytes?: number;
  /** A GraphQL request: the size of its variables, without the query's own text, and what stands for its operation. */
  said?: number;
  part?: string | undefined;
  /** Stands for the login its headers show (OpRec.pass). */
  pass?: string | undefined;
  asks?: boolean | undefined;
  transport: "fetch" | "xhr";
  /** Request header names, lower-cased (idempotency keys for `retry`). */
  headers?: string[];
  /** Top-level keys of a JSON object body, lower-cased (`policy.idempotencyBodyFields` for `retry`). */
  bodyKeys?: string[];
  /** The app passed an AbortSignal of its own. */
  signal?: boolean;
}

export interface FailureInfo {
  kind: "network" | "timeout" | "http";
  status?: number;
  statusText?: string;
  message?: string;
  /** The answer's Retry-After (XHR: all of its headers). */
  after?: string | null | undefined;
  durMs: number;
}

export interface Violation {
  id: string;
  text: string;
  fields: string[];
  values: string;
  /** Settled points at which it held before. */
  held: number;
  developer?: boolean;
}

export interface ErrorInfo {
  name: string;
  message: string;
  source?: string;
  raw: unknown;
  key: string;
}

export interface DeliverySpec {
  trigger: "delivery";
  /** The fetch op whose response arrived, or the message op. */
  op: OpRec;
  channel: "response" | "websocket" | "eventsource";
  req?: ReqMeta;
  /** Response status (responses). */
  status?: number;
  /** Message summary and channel path (messages). */
  message?: { path: string; summary: string };
  predicted: Predicted;
  /** Concrete fields matching the prediction. */
  matched: string[];
  conflicts: Conflict[];
  /** Times this delivery was already deferred. */
  defers: number;
  /** Messages of the same channel already held ahead of this one. */
  queuedAhead: number;
  /** The parsed JSON body of the response/message, when it was read (salient deliveries only). */
  body?: unknown;
  /** Its comparison with the predicted fields (computed once at the gate). */
  content?: ContentResult;
  /** Requests of the same resource that overlap this response (src/reflex/late.ts; only while the Reflex model runs). */
  late?: LateInfo;
  can?: Can;
}

/** What a sense says about single actions here: null = possible, else why not. Actions it does not name keep their own rules. */
export type Can = Record<string, string | null>;

/** A create response seen recently (read-your-writes). */
export interface CreateRec {
  op: OpRec;
  /** When the response arrived. */
  t: number;
  status: number;
  ids: string[];
  /** Keys of the created object (to match the lists it belongs to). */
  keys: string[];
}

/** A completed request (any signature), for failure scope across endpoints. */
export interface OutcomeRec {
  t: number;
  sig: string;
  part?: string | undefined;
  /** "same-origin" or the host of a cross-origin request. */
  host: string;
  ok: boolean;
  outcome: string;
}

export type SubjectSpec =
  | { trigger: "mutation"; m: MutationRec }
  | { trigger: "request"; op: OpRec; req: ReqMeta }
  | DeliverySpec
  | { trigger: "failure"; op: OpRec; req: ReqMeta; failure: FailureInfo; /** (src/reflex/writes.ts) */ write?: WriteInfo; can?: Can }
  | { trigger: "stall"; op: OpRec; req: ReqMeta; can?: Can }
  | { trigger: "inconsistency"; violations: Violation[]; /** A change shown before it was saved, and the save failed (src/reflex/press.ts): no violations then. */ press?: PressInfo; can?: Can }
  | { trigger: "transition"; op: OpRec; unusual: Unusual[]; shape: Shape }
  | { trigger: "error"; error: ErrorInfo; op: OpRec | null }
  | { trigger: "ask"; about: "now" | number | string }
  /** The same thing pressed once more, before the app hears of it (src/reflex/second.ts). `op`: the user op of this press. */
  | { trigger: "press"; op: OpRec; press2: SecondPress; can?: Can };

export interface CachedInfo {
  t: number;
  status: number;
  /** The server let it be kept for a while (Cache-Control). */
  keeps?: boolean;
}

export interface SitEnv {
  /** What the senses of the Reflex chunk add to a subject's numbers (src/reflex/features.ts). */
  senses?(s: SubjectSpec, put: (name: string, v: number | boolean | undefined | null) => void): void;
  now(): number;
  ops: OpRegistry;
  hub: StoreHub;
  base: Baselines;
  /** The same for Reflex: single GraphQL operations, by `part`, and identical requests on the visitor's clock. */
  parts: Baselines;
  profiles: Profiles;
  events: EventLog;
  redact: Redactor;
  app(): { title?: string; route?: string };
  /** Cached good response for a GET identity. */
  cached(identity: string): CachedInfo | undefined;
  /** Recent ops (last 10 s, in flight or finished) with this request identity, oldest first. */
  identical(identity: string): OpRec[];
  /** Last snapshot at which all learned invariants held. */
  lastConsistent(): { t: number; seq: number } | null;
  /** Latest consistent snapshot taken at or before global mutation sequence `seq`. */
  consistentBefore(seq: number): { t: number; seq: number } | null;
  /** signature -> store -> times its chain wrote the store. */
  storeWriters: Map<string, Map<string, number>>;
  /** Recent errors (last 10 s). */
  recentErrors(): { key: string; t: number; op?: number }[];
  /** Currently violated learned invariants (for ask). */
  violations(): Violation[];
  /** Learned invariants that involve any of these fields, evaluated on hypothetical leaves (mutation preview). */
  previewInvariants?(m: MutationRec): Violation[];
  /** An identical request is in flight or just finished with a shareable response. */
  canCoalesce(identity: string, selfId: number): boolean;
  /** An identical request is in flight or just finished, and nothing says that this one is another: a repeat, whoever sent it. */
  isRepeat?(identity: string, selfId: number): boolean;
  /** The store has a resync handler. */
  resyncable(store: string): boolean;
  /** GenClass can write the store directly (rollback). */
  writable(store: string): boolean;
  /**
   * The store is observed only (kind "observed": discovered React state, a store connected through the Redux DevTools
   * API): its writes already happened in the app, so they can never be held, dropped or reverted.
   */
  observedOnly?(store: string): boolean;
  /** Fields written by an op's causal chain (its root's chain) since the root started. */
  chainWrites(op: OpRec): ChainWriteInfo[];
  /** Normalised fields the last completed op of this signature (its chain) wrote, if any. */
  lastChain(sig: string): string[] | undefined;
  /** Create responses of the last 10 s (read-your-writes). */
  creates(): CreateRec[];
  /** Learned schedule / debounce of a request signature. */
  cadence(sig: string, now: number): CadenceInfo | undefined;
  /** Completed requests of the last 30 s across signatures. */
  outcomes(): OutcomeRec[];
  /** navigator.onLine, when the global has it. */
  online(): boolean | undefined;
  /** Now, the start of an operation or a time, on the visitor's clock (src/trace/acts.ts): for Reflex, never for the text model's facts. */
  when(x?: OpRec | number, m?: Moment): number;
  /** policy.idempotencyHeaders, lower-cased. */
  idempotencyHeaders(): Set<string>;
  /** policy.idempotencyBodyFields, lower-cased (default none). */
  idempotencyBodyFields?(): Set<string>;
  /** Numbers about a delivery's overlapping requests (src/reflex/late.ts), for reflexFeatures. */
  lateFeatures?(s: DeliverySpec, put: (name: string, v: number | boolean | undefined | null) => void): void;
}

export interface ChainWriteInfo {
  path: string;
  /** Writes by the chain. */
  count: number;
  /** The chain made the latest write to the field (nobody overwrote it since). */
  lastIsChain: boolean;
  /** The value before the chain's first write (unknown when that write is older than the 16-entry history). */
  before?: { value: unknown; removed: boolean };
}

/**
 * A moment noted before the code that reads situations (or Reflex's part of it) was here: the numbers the trace does not
 * keep. src/situation/past.ts puts the rest back to how it was.
 */
export interface Moment {
  spec: SubjectSpec;
  t: number;
  /** The last write, operation (its id + 1) and event until then, and the operations in flight. */
  seq: number;
  next: number;
  event: number;
  /** The typing under way, as it was (one event, which each key press changes). */
  typed: RtEvent | undefined;
  flying: Set<number>;
  errors: { key: string; t: number; op?: number }[];
  creates: CreateRec[];
  outcomes: OutcomeRec[];
  /** SitEnv.lastConsistent */
  steady: { t: number; seq: number } | null;
  app: { title?: string; route?: string };
  online: boolean | undefined;
  /** A request: SitEnv.cached, canCoalesce and isRepeat for it. */
  cached?: CachedInfo | undefined;
  share?: boolean;
  repeat?: boolean;
  /** A write: the same change made before it (StoreHub.recent) and SitEnv.previewInvariants. */
  again?: RecentChange[];
  broken?: Violation[];
}
