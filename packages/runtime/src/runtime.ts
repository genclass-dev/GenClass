// Runtime: wires trace, state, learn, situation and decide together (CONTRACT §2-§9).

import type {
  TelemetryStatus,
  AnalyticsStatus, WatchStatus,
  ActionContext,
  ActionDef,
  AdapterHandle,
  AdapterIO,
  ActionRecord,
  Answer,
  AnswerOf,
  AskOptions,
  Atom,
  ChoiceAnswer,
  Clock,
  CreateOptions,
  LearnOptions,
  Decision,
  DecisionProvider,
  EvaluateRequest,
  Explanation,
  Guarded,
  Mode,
  ModelStatus,
  Op,
  OpKind,
  OpStatus,
  Plugin,
  PluginApi,
  Question,
  Report,
  RtEvent,
  Runtime,
  StoreInfo,
  RuntimeEvents,
  RuntimeHooks,
  Situation,
  SituationDraft,
  StandingQuestion,
  StoreIO,
  StoreOptions,
  Tier,
  TriggerKind,
  UserAction,
  Vocabulary,
  EffectiveGates,
  Aggressiveness,
  ActionRequest,
  ModeOrOff,
  OpScope,
  RouteRule,
  RequestScope,
  SessionSummary,
  SinkRecord,
  SinkKind,
  EnabledSource,
  AuditEntry,
  AuditKind,
  AuditModel,
  Expectation,
  Learned,
  LearnedFlow,
  CheckFinding,
} from "./types.js";
import type { VisualStub } from "./visual/start.js";
import { AuditLog, type AuditDraft } from "./decide/audit.js";
import { expandPresets } from "./presets.js";
import { Breaker, breakerConfig } from "./decide/breaker.js";
import { SinkDispatcher, SummaryTracker } from "./decide/summary.js";
import { compileMatchers, compileValued, hash32, normalizeRoute, routeMatches, sanitizeLabel, type CompiledMatcher, type MatchInput } from "./util/match.js";
import { browserClock } from "./clock.js";
import { GenClassUnavailableError } from "./errors.js";
import { EventLog } from "./trace/events.js";
import { blockOf, isRead, OpRegistry, type OpRec, type StartOpts } from "./trace/ops.js";
import { Acts } from "./trace/acts.js";
import { Context, LazyOp } from "./trace/context.js";
import { changeKey, StoreHub, toChanges, type FieldState, type MutationRec, type StoreRec, type Verdict } from "./state/hub.js";
import { cloneValue, flatten, normalizeLeafKind, type FieldChange, type Leaf } from "./state/fields.js";
import { InvariantMiner } from "./state/invariants.js";
import { Baselines } from "./learn/baselines.js";
import { Cadence } from "./learn/cadence.js";
import { analyzeBody, answerOf, bookkeeping, createdIds, holdsTyped, vhash } from "./situation/content.js";
import { commitAmbiguity, failureOf, hostOfSig } from "./situation/evidence.js";
import { Profiles, shapeOf } from "./learn/profiles.js";
// flow expectations: opt-in (learn.expectations) and loaded with a dynamic import only then, so they cost no first-load
// bytes; only their types are imported here
import type { FlowEnv, FlowProfiles } from "./learn/flows.js";
import { RUNTIME_VERSION } from "./version.js";
import { deliveryDroppable, relatedInFlight, repeatUnsafe, type BuildOptions, type BuiltSituation } from "./situation/build.js";
import { NO_BASELINE_STALL_MS } from "./situation/facts.js";
import type { SituationChunk, SituationCode } from "./situation/index.js";
import type { ChainWriteInfo, CreateRec, DeliverySpec, Moment, OutcomeRec, ReqMeta, SitEnv, SubjectSpec, Violation } from "./situation/env.js";
import { conflictsOn, matchFields, netChanged, predictedWrites } from "./situation/conflicts.js";
import { installEventSource } from "./observe/eventsource.js";
import { opLabel } from "./situation/describe.js";
import type { Asking, Late, LateHandle, LateHost, LateInfo } from "./reflex/late.js";
import type { Press } from "./reflex/press.js";
import type { Second } from "./reflex/second.js";
import type { SenseHost } from "./reflex/sense.js";
import type { Senses } from "./reflex/senses.js";
import type { Visit } from "./visit/index.js";
import type { MessageDelivery, MessageGate } from "./observe/messages.js";
import type { Writes } from "./reflex/writes.js";
import { BUILTIN_ACTIONS, PASSIVE, TRIGGER_ACTIONS } from "./situation/questions.js";
import { STATE_CHAR_BUDGET } from "./situation/serialize.js";
import { DeciderQueue, typicalLatency, type DecideResult } from "./decide/decider.js";
import { aggressivenessLevel, detectionTier, effectiveGates, HOLD_MAX_MS, holdBudget, parseGate, permittedActions, policyConfig, possibleGate, profileGate, reportAt, RateLimiter, restriction, type PolicyConfig } from "./decide/policy.js";
import { Reporter } from "./decide/report.js";
import type { ActionEffect, Controller, EndOpts, NetHost, TriggerOpts } from "./decide/exec.js";
import { ResponseCache } from "./observe/cache.js";
import { COALESCE_MAX_WAIT_MS, installFetch } from "./observe/fetch.js";
import { installXHR } from "./observe/xhr.js";
import { installDomUser } from "./observe/dom-user.js";
import { type Before, ERROR_AGAIN_MS, ErrorLines, installErrors, normalizeError } from "./observe/errors.js";
import { installNav } from "./observe/nav.js";
import { installStorage } from "./observe/storage.js";
import { allText, numbersIn } from "./observe/page.js";
import { installPerf } from "./observe/perf.js";
import { installWebSocket } from "./observe/websocket.js";
import { deviceEnv, memoryFloor } from "./model/device.js";
import { installTimers } from "./observe/timers.js";
import { defaultRedact, normalizeFieldPath, normalizePath, plural, ratio, redactUrlText, scrub, secs, truncate, type Redactor } from "./util.js";
import type { ReactDiscovery } from "./discover/react.js";
import type { ReduxDiscovery } from "./discover/redux.js";
import { discoveryRegistry } from "./discover/registry.js";
import type { Captured, DiscoveryHost, ObservedStore, WalkStats } from "./discover/types.js";

const DECISIONS_KEPT = 200;
/**
 * A write that applied before its decision arrived (not held, or its hold budget expired) can still be reverted this
 * long after it applied. 800 ms (the hold budget's ceiling, HOLD_MAX_MS) since heal/overnight, was 2,000 ms: in the
 * demos benchmark every late revert decided ≥ 0.88 s after its write ended in a user-visible bug (5 of 5, two of
 * them on clean runs where the reverted write was the right answer), while those decided ≤ 0.65 s were mostly fixes.
 * After about a second the user has been looking at the new value; reverting it is a second visible change.
 */
export const LATE_REVERT_MS = 800;
/**
 * Non-held triggers (stall, inconsistency, transition, error) are not worth answering after this long, and a held
 * subject's answer arriving this long after it was asked is no longer recorded.
 */
export const BACKGROUND_DEADLINE_MS = 5000;
/** A delivery `discard` keeps dropping the chain's writes over newer data for this long. */
const DISCARD_MARK_MS = 10_000;
/** A salient delivery waits at most this long for its body (a buffered clone) before deciding without it. */
const BODY_WAIT_MS = 100;
/** A press that the app heard is reported this much later: a finding about what it sends may be surer, or what is done about that the report. */
const PRESS_REPORT_MS = 1000;
/** So many wait for that at most, and so many are known, for what they send later. */
const PRESSES_UNTOLD = 10;
const PRESSES_KEPT = 100;
/**
 * Observe: a report about a delivered response waits this long after its body was read for what the page does with it
 * (CONTRACT §8). The last first write measured came 416 ms after the answer (docs/runtime/STALE-REPORT-WAIT.md).
 */
export const ANSWER_WAIT_MS = 1000;
/**
 * A browser breaks off the open requests of a page that is left, and the page hears a network error. Chromium does it in
 * the task that fires pagehide, before or after it; Firefox and WebKit as soon as the navigation starts (1 to 330 ms
 * after beforeunload), long before pagehide. So a network error is told on the next task, and one this soon after a navigation
 * began when the page is still there LEAVE_MS after that (a download, a navigation that was broken off). WebKit says
 * nothing before when the address was typed, and too late on the way back: its errors ("Load failed") wait BROKEN_MS.
 */
const BROKEN_MS = 1000;
const LEAVE_MS = 10_000;
/**
 * What happened while the model loads (or reloads after model.unloadAfterIdleMs) or, in observe, while the tab is
 * hidden, kept to be decided once the model is ready and the tab visible (oldest dropped beyond this many).
 */
export const DEFERRED_MAX = 32;
/**
 * A deferred situation's deadline once it is submitted (one at a time, after the model is ready). Its decision can
 * only detect and report, so it may wait behind fresh ones.
 */
export const DEFERRED_DEADLINE_MS = 30_000;
/** Where GenClass acts, a model that takes time for its answers gets the next deferred one this much later: what is held then has it to itself. */
const DEFERRED_GAP_MS = 1000;
/** Reading what was kept (Deferred.moment) takes no longer than this at a time. */
const DEVELOP_MS = 8;
/** Writes sent by presses before the Reflex chunk is here whose page is noted: how many, and how big a page (elements) and how long (ms) at most. */
const ASKED_MAX = 16;
const ASKED_NODES = 8000;
const ASKED_MS = 5;
/** What was seen while the model loaded is one report with what is the same within this time. */
const SAME_MS = 60_000;
/** Stores the user wrote this recently are not checked for relations at a settled point (typing bursts). */
const TYPING_BURST_SETTLE_MS = 1000;
const STALL_MIN_MS = 500;
const LONG_RUNNING_MS = 10_000;
const PROFILED: ReadonlySet<OpKind> = new Set<OpKind>(["fetch", "xhr", "user", "task", "ws"]);
const TYPING_BURST_MS = 1000;
/** Format of the stored learned state; a value of another format (or runtime version) is discarded, never migrated. */
const LEARN_FORMAT = 2;
/** learn.maxBytes default: the stored learned state (profiles and flows) is trimmed to this many characters. */
const LEARN_MAX_BYTES = 200_000;
/**
 * With learn.expectations on, src/learn/flows.ts is imported this long after init, on the injected clock: a 0 ms timer,
 * so the next task after init (not an idle callback; the import itself is asynchronous).
 */
const FLOWS_LOAD_MS = 0;

/** A situation that could not be decided when it was there (DEFERRED_MAX): decided later, never acting. */
interface Deferred {
  spec: SubjectSpec;
  /** Missing as long as the code that reads situations is (develop). */
  built?: BuiltSituation;
  /** The numbers of its moment, until it is read. */
  moment?: Moment | undefined;
  ctl: Controller;
  /** Already ran (nothing waits for a model that is not here). */
  passive: () => void;
  opts: TriggerOpts;
  subjectOp: OpRec | null;
  block: "protected" | "cross-origin" | "scope" | null;
  fn: string | undefined;
  /** What Reflex read (DecisionProvider.read): at the trigger, or of its moment. */
  seen?: unknown;
  /** A delivery whose chain's writes it covers while it waits (see trigger: deliveryPending). */
  delivery: OpRec | null;
  /** What it waited for, and the counter a drop goes to: failOpen "not-ready", or summary.model.hiddenSkipped. */
  why: "not-ready" | "hidden";
  /** The model was not here: reported as if it had been. One that waited for the tab only is possible at most. */
  loading: boolean;
  /** Telemetry has always been told of this kind (observe, its possible tier, everything loaded that reads it). */
  told: boolean;
  /** The page path at the trigger: its decision record's route (telemetry), not the page it is decided on. */
  route?: string;
}

interface ExplainRec {
  decision: Decision;
  situationText: string;
  facts: string[];
  timeline: string[];
  answers: Record<string, Answer>;
  action?: ActionRecord;
  gates: EffectiveGates;
  /** The subject waited for this decision (false: decided in the background). */
  held: boolean;
  budget: number;
  compact: boolean;
  /** Automatically discovered state had been recorded when this situation was built (telemetry leaves its text out). */
  autoState: boolean;
  /** A deferred situation's page path at its trigger (Deferred.route). */
  route?: string;
}

/** Internal observation points for telemetry (src/telemetry): counts only, never input to a decision. */
export interface RuntimeTap {
  modelError?(e: unknown): void;
  /** A salient situation ran the passive action without an answer: "not-ready", "no-answer", "error". */
  failOpen?(reason: string, trigger: TriggerKind): void;
}

type Listeners = { [K in keyof RuntimeEvents]: Set<(v: RuntimeEvents[K]) => void> };

const MODE_RANK: Record<ModeOrOff, number> = { off: 0, observe: 1, guard: 2, heal: 3 };
function minMode(a: ModeOrOff, b: ModeOrOff): ModeOrOff {
  return MODE_RANK[a] <= MODE_RANK[b] ? a : b;
}
/** Actions this recent can still be rolled back by rt.disable({ undo: true }). */
const UNDO_WINDOW_MS = 60_000;

/** The queue request for a built situation (fresh in trigger, or deferred in drainDeferred). */
function evalRequest(built: BuiltSituation, priority: number): EvaluateRequest {
  const sit = built.situation;
  return { trigger: built.spec.trigger, state: sit.state, questions: sit.questions, priority, subject: built.subjectRef, ...(sit.notOffered ? { notOffered: { ...sit.notOffered } } : {}) };
}

/**
 * Gate steps 1–3 for whole-store and chain actions: the `why` of the first of `fields` whose last write by an op that
 * is never acted on (FieldState.blocked) came after `since`, or null.
 */
function blockedSince(fields: Iterable<FieldState | undefined>, since: number): TriggerOpts["block"] {
  for (const f of fields) if (f?.blocked && f.blocked.seq > since) return f.blocked.why;
  return null;
}

/** The op a decision's subject is about (its trigger op, a write's cause, an error's ambient op). */
function subjectOpOf(spec: SubjectSpec): OpRec | null {
  switch (spec.trigger) {
    case "mutation":
      return spec.m.cause ?? null;
    case "request":
    case "failure":
    case "stall":
    case "delivery":
    case "transition":
    case "press":
      return spec.op;
    case "error":
      return spec.op ?? null;
    case "inconsistency":
      return spec.press?.op ?? null;
    default:
      return null;
  }
}

export interface RuntimeInternals {
  readonly hub: StoreHub;
  readonly ops: OpRegistry;
  readonly events: EventLog;
  readonly base: Baselines;
  readonly profiles: Profiles;
  readonly miner: InvariantMiner;
  readonly ctx: Context;
  readonly clock: Clock;
}


/** Fan-out siblings start within this window of each other (one callback issuing several requests). */
export const FANOUT_WINDOW_MS = 100;

/**
 * A writer that is x's fan-out sibling: a request of the same kind (fetch, xhr) started by the same direct cause
 * within FANOUT_WINDOW_MS of x (one timer tick or user action fetching several items at once). See runDelivery.
 */
export function fanOutSibling(
  x: { cause?: number | null; kind: string; start: number },
  w: { cause?: number | null; kind: string; start: number } | undefined,
): boolean {
  return !!w && x.cause !== undefined && x.cause !== null && w.cause === x.cause && w.kind === x.kind && Math.abs(w.start - x.start) <= FANOUT_WINDOW_MS;
}

/** Where the situation code comes from when Reflex does not bring it (ESM: ./situation/index.js; the script tag sets `loader`). */
export const situationRegistry: { loader?: () => Promise<SituationChunk> } = {};
/** The flow expectations' code, likewise (ESM: ./learn/flows.js). */
export const flowsRegistry: { loader?: () => Promise<typeof import("./learn/flows.js")> } = {};


export class RuntimeImpl implements Runtime {
  readonly clock: Clock;
  readonly global: Record<string, unknown>;
  readonly events: EventLog;
  readonly ops = new OpRegistry();
  readonly ctx: Context;
  private readonly acts: Acts;
  readonly hub: StoreHub;
  readonly base = new Baselines();
  /** For Reflex: GraphQL operations, which all share one signature, each on its own; identical requests on the visitor's clock. */
  readonly parts = new Baselines();
  readonly profiles = new Profiles();
  /**
   * Flow expectations (src/learn/flows.ts; reporting only): null until loaded, and never loaded unless
   * learn.expectations is true (opt-in until their false-report rate is measured).
   */
  flows: FlowProfiles | null = null;
  /** Settles once the flow expectations are loaded (or failed to load, or are off): tests, devtools. */
  readonly flowsReady: Promise<void>;
  private flowsReadyResolve: () => void = () => undefined;
  /** learn.expectations: true. */
  private readonly flowsWanted: boolean;
  private flowsLoading = false;
  private flowsTimer: unknown = null;
  /** The learn options the flow layer is configured from when it loads. */
  private readonly learnOpts: LearnOptions | undefined;
  /** This page load's session ordinal on the origin (the flow layer gets it when it loads). */
  private flowSession = 1;
  /** Flows read from storage before the flow layer loaded (it takes them then; a save before that keeps them). */
  private storedFlows: unknown = undefined;
  readonly miner: InvariantMiner;
  readonly cache: ResponseCache;

  private readonly queue: DeciderQueue;
  private readonly reporter: Reporter;
  private readonly policy: PolicyConfig;
  private readonly rate: RateLimiter;
  private readonly redactFn: Redactor;
  private readonly triage: "salient" | "always";
  private readonly vocab: Vocabulary | undefined;
  private readonly hooks: RuntimeHooks;
  private readonly settleMs: number;
  private readonly budgetOpt: number | "auto";
  private budgetScale = 1;
  private memoryFloor: number | undefined;
  private uniq = 0;
  private rateWarnedAt = -Infinity;
  private readonly appFn: (() => { title?: string; route?: string }) | undefined;
  private readonly debug: boolean;
  /** InitOptions.scope: "functions" raises decisions only for activity inside protect()ed functions. */
  readonly scope: "app" | "functions";
  /** Transition profiles are stored too (an explicit learn.persist; they feed the model, CONTRACT §4). */
  private readonly persistProfiles: boolean;
  /** Sessions the stored learned state counted when it was loaded. */
  private storedSessions = 0;
  /** Signatures with a `response` expectation reported and no answer since (one line per run of hangs). */
  private readonly respMissed = new Set<string>();
  private _mode: Mode;
  private paused = false;
  private destroyed = false;
  /** Automatic state discovery (InitOptions.autoState; src/discover). */
  private discovered: { react: ReactDiscovery | null; redux: ReduxDiscovery | null } | null = null;
  private captureSeq = 0;
  private decider: DecisionProvider | null;
  private _ready: Promise<void> | null = null;
  private readonly ownsDecider: boolean;
  /** What writes a situation down (src/situation/index.ts). Until it is here every subject goes its way undecided. */
  private sit: SituationCode | null;
  private sitWait: Promise<void> | null = null;
  private listeners: Listeners = {
    detect: new Set(),
    decide: new Set(),
    act: new Set(),
    event: new Set(),
    status: new Set(),
    report: new Set(),
    shadow: new Set(),
    breaker: new Set(),
    limit: new Set(),
    modelBudget: new Set(),
    expectation: new Set(),
    check: new Set(),
  };
  // ---- configuration extensions (OPTIONS-SPEC)
  /** "on", "pending" (an async enabled predicate: pass-through), "off" (an EnabledSource flipped off), "disabled". */
  private enabledState: "on" | "pending" | "off" | "disabled" = "on";
  private sampled = true;
  private routes: RouteRule[] = [];
  private routeScope: { route?: string; rule?: number; mode: ModeOrOff; aggressiveness: number } = { mode: "heal", aggressiveness: 1 };
  private requestsOpt: RequestScope = {};
  private mIgnore!: CompiledMatcher<true>;
  private mProtect!: CompiledMatcher<true>;
  private mLabels!: CompiledMatcher<string>;
  private breakerImpl: Breaker | null = null;
  private shadowMode: "guard" | "heal" | false = false;
  private onBeforeAction: ((a: ActionRequest) => boolean | void) | undefined;
  private vetoMode: "enforce" | "report" = "enforce";
  private hookWarnedAt = -Infinity;
  private limitWarned = new Map<string, number>();
  private sinks!: SinkDispatcher;
  private auditLog!: AuditLog;
  private sum!: SummaryTracker;
  private sessionId = "";
  private sessionTags: Record<string, string | number | boolean> = {};
  /** Held subjects' passive callbacks, a deferred delivery's release too: released unchanged on disable, breaker trip, hidden tab. */
  private heldPassives = new Set<() => void>();
  /** The ones released because the tab was hidden: their decisions only report (no late revert). */
  private hiddenReleased = new WeakSet<() => void>();
  /** Pauses of actions under way (a retry, a delay): over at once when GenClass is turned off. */
  private pauses = new Set<() => void>();
  private learnStore: "local" | "session" | null = null;
  private learnKey = "genclass:learn";
  private learnVersion: string | undefined;
  private learnMaxBytes = LEARN_MAX_BYTES;
  /**
   * The runtime is writing its own state (learned state; the analytics chunk's visit flag, src/analytics/index.ts): the
   * storage observer must not record it. Internal.
   */
  selfStorage = false;
  reportMode: "console" | "interventions" | "silent" | "fn" = "console";
  private uninstall: (() => void)[] = [];
  private teardowns: (() => void)[] = [];
  /** Telemetry observation points (src/telemetry). */
  tap: RuntimeTap | null = null;
  /** Measured visual checks (src/visual/start.ts), set by createRuntime when InitOptions.visual allows them. Internal. */
  vis: VisualStub | null = null;
  /** runtime.telemetry (set by createRuntime). */
  telemetry?: TelemetryStatus;
  /** runtime.analytics (set by createRuntime; src/analytics/start.ts). */
  analytics?: AnalyticsStatus;
  /** runtime.watch (set by createRuntime; src/watch/start.ts). */
  watch?: WatchStatus;
  private plugins = new Map<Plugin, { cleanup?: () => void }>();
  private customActions: ActionDef[] = [];
  private standing: StandingQuestion[] = [];
  /** The latest deliveries whose writes are filtered (`discard`): only their answers are kept to compare with. */
  private marked: NonNullable<OpRec["discardMark"]>[] = [];
  /** The last few answers that were weighed against newer data, for the writes that follow them. */
  private weighed: { op: OpRec; body: unknown }[] = [];
  private decisionsBuf: Decision[] = [];
  /** What the model found in uncaught errors, and when it was told. */
  private errorsFound = new Map<string, number>();
  private actionsBuf: ActionRecord[] = [];
  private explainMap = new Map<string, ExplainRec>();
  private lastBuilt: Partial<Record<TriggerKind, BuiltSituation>> = {};
  private storeWriters = new Map<string, Map<string, number>>();
  private lastChainMap = new Map<string, string[]>();
  private identicalMap = new Map<string, OpRec[]>();
  private errorsRecent: { key: string; t: number; op?: number }[] = [];
  private settleTimer: unknown = null;
  private toProfile: OpRec[] = [];
  /** Recent snapshots at which every learned invariant held (newest last). */
  private snaps: { t: number; seq: number; values: Map<string, unknown> }[] = [];
  private get lastConsistentSnap(): { t: number; seq: number; values: Map<string, unknown> } | null {
    return this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
  }
  private snapshotBefore(seq: number): { t: number; seq: number; values: Map<string, unknown> } | null {
    for (let i = this.snaps.length - 1; i >= 0; i--) if (this.snaps[i].seq <= seq) return this.snaps[i];
    return null;
  }
  private episode = new Set<string>();
  /** Violations whose rollback the developer undid: not raised again until they hold at a settled point. */
  private muted = new Set<string>();
  private nextDecision = 0;
  private nextAction = 0;
  private lastTyping: { e: RtEvent; target: string; t: number } | null = null;
  private persistTimer: unknown = null;
  private readonly env: SitEnv;
  /** Learned schedules / debounces of request signatures (F6). */
  private readonly cadence = new Cadence();
  /** Create responses of the last 10 s (read-your-writes). */
  private createsBuf: CreateRec[] = [];
  /** Completed requests of the last 30 s across signatures (failure scope, F5). */
  private outcomesBuf: OutcomeRec[] = [];
  /** Live channels that went down: path -> when and why (F9 marks when they come back). */
  private channelsDown = new Map<string, { t: number; code: number | string; channel: "websocket" | "eventsource" }>();
  /** Deliveries released without waiting whose background decision is pending: it covers their chain's writes. */
  private deliveryPending = new WeakSet<OpRec>();
  /** Deliveries released without a hold whose content analysis waits for the body: cut short at their chain's first write. */
  private deliveryAnalysis = new Map<OpRec, () => void>();
  /** InitOptions.detect (undefined: "possible" in observe without policy.thresholds.report, else "likely"). */
  private readonly detectOpt: "likely" | "possible" | undefined;
  /** Situations waiting for the model (loading, reloading) or, in observe, a visible tab, oldest first (DEFERRED_MAX). */
  private deferred: Deferred[] = [];
  /** Reports about delivered responses that wait for what the page does with them (observe), oldest first. */
  private readonly answers = new Set<(now?: boolean) => void>();
  /** A look at them on the next task is due. */
  private looking: unknown = null;
  /** Network errors that are told once the page is known to stay (`stays`; `false`: it was left), and their requests. */
  private readonly broken = new Map<(stays: boolean) => void, OpRec>();
  /** When a navigation to another document began. */
  private going = -Infinity;
  /** When the page was last left, and whether it is away still (it can come back from the back/forward cache). */
  private left = -Infinity;
  private away?: boolean;
  /** A deferred situation is being decided (they are submitted one at a time). */
  private deferring = false;
  /** A `ready` subscription that drains the deferred situations is pending. */
  private deferWait = false;
  /** Decisions about what happened while the model loaded, and what telemetry hears of them (told). */
  private early = new WeakMap<Decision, number>();

  constructor(o: CreateOptions & { decider?: DecisionProvider | null; ownsDecider?: boolean; situationCode?: SituationCode } = {}) {
    this.sit = o.situationCode ?? null;
    this.clock = o.clock ?? browserClock;
    this.global = (o.global ?? globalThis) as Record<string, unknown>;
    this.events = new EventLog(o.historySize ?? 500);
    this.ctx = new Context(this.clock);
    this.acts = new Acts(this.clock, this.ops);
    // built-in secret-name redaction always runs first; a custom function can only redact further (OPTIONS-SPEC §4.10)
    const custom = o.redact;
    this.redactFn = custom
      ? (path: string, value: unknown, kind?: "state" | "url" | "header" | "input") => {
          const b = defaultRedact(path, value);
          try {
            return custom(path, b, kind);
          } catch {
            return "[redacted]";
          }
        }
      : defaultRedact;
    this.hub = new StoreHub(this.clock, this.ctx, this.events, () => this.redactFn);
    this.miner = new InvariantMiner(
      () => this.redactFn,
      (p) => this.hub.busy(p),
    );
    this.cache = new ResponseCache(this.clock, this.ops, (op) => this.acts.when(op), () => !!this.second);
    this.policy = policyConfig(o.policy);
    this.hub.holdUserWrites = this.policy.holdUserWrites;
    this.hub.holdWrites = this.policy.holdWrites;
    this.rate = new RateLimiter(() => this.policy.actionLimits);
    this.debug = !!o.debug;
    this.scope = o.scope === "functions" ? "functions" : "app";
    // URL overrides only lower, on every host (OPTIONS-SPEC §3); `debug` is console logging only and never raises them
    const url = this.urlParams();
    // the mode option itself is validated: anything but the three modes runs as observe (an unknown value used to fall
    // through minMode and modeAllows as heal)
    const om = o.mode as unknown;
    this._mode = om === "observe" || om === "guard" || om === "heal" ? om : "observe";
    if (om !== undefined && om !== this._mode) this.warn(`mode must be "observe", "guard" or "heal" (got ${typeof om === "string" ? JSON.stringify(om) : typeof om}); running in observe.`);
    const um = url.get("genclass-mode");
    if (um === "observe" || um === "guard" || um === "heal") if (MODE_RANK[um] <= MODE_RANK[this._mode]) this._mode = um;
    if (o.policy?.maxActionsPerMinute !== undefined && o.policy?.actionLimits?.perMinute !== undefined) this.warn("policy.maxActionsPerMinute is deprecated and ignored when actionLimits.perMinute is set.");
    this.triage = o.triage ?? "salient";
    // anything but "likely" / "possible" means the default
    this.detectOpt = o.detect === "likely" || o.detect === "possible" ? o.detect : undefined;
    this.vocab = o.vocabulary;
    this.hooks = o.hooks ?? {};
    this.settleMs = o.settleMs ?? 60;
    // aggressiveness: the URL override (?genclass-aggr=…) may only lower it, on every host
    this._aggr = aggressivenessLevel(o.aggressiveness);
    const ua = url.get("genclass-aggr");
    if (ua) {
      const v = aggressivenessLevel(ua);
      if (v <= this._aggr) this._aggr = v;
    }
    this.budgetOpt = o.situation?.budget ?? "auto";
    this.appFn = o.app;
    // learned state (EXPECTATIONS.md §4): by default nothing is stored. With learn.expectations on (opt-in), the flows
    // (reporting only) are stored in localStorage; transition profiles, which feed the model, only with an explicit
    // learn.persist (CONTRACT §4); false stores nothing. A DOM test environment (by default) or storage that does not
    // work keeps everything in memory.
    const lp = o.learn?.persist;
    if (o.learn?.key) this.learnKey = o.learn.key;
    this.learnOpts = o.learn;
    this.flowsWanted = o.learn?.expectations === true && o.enabled !== false;
    this.flowsReady = new Promise<void>((r) => (this.flowsReadyResolve = r));
    if (!this.flowsWanted) this.flowsReadyResolve();
    const want = lp === false || o.enabled === false || (lp === undefined && (!this.flowsWanted || testDom(this.global))) ? null : lp === "session" ? "session" : "local";
    this.learnStore = want && this.storageWorks(want) ? want : null;
    if (want && !this.learnStore) this.log("learned state is kept in memory: storage is unavailable");
    this.persistProfiles = this.learnStore !== null && lp !== undefined;
    if (typeof o.learn?.maxBytes === "number" && o.learn.maxBytes > 0) this.learnMaxBytes = Math.floor(o.learn.maxBytes);
    const rel = o.session?.tags?.release;
    this.learnVersion = o.learn?.version ?? (rel !== undefined ? String(rel) : undefined);
    this.decider = o.decider ?? null;
    this.ownsDecider = !!o.ownsDecider;
    this.queue = new DeciderQueue(this.clock, () => this.decider, (e) => {
      // the model could not fit the situation: use smaller automatic budgets from now on
      if ((e as { code?: string })?.code === "max_tokens_exceeded") this.budgetScale = Math.max(0.5, this.budgetScale * 0.8);
      this.log("model error", e);
      try {
        this.tap?.modelError?.(e);
      } catch {
        /* telemetry never breaks the runtime */
      }
    });
    // model.maxDecisionsPerMinute: default 30 for the built-in model; custom providers only when set
    const mo = o.model && typeof o.model === "object" ? o.model : undefined;
    const mdpm = mo?.maxDecisionsPerMinute ?? (mo && o.ownsDecider ? 30 : undefined);
    if (typeof mdpm === "number" && mdpm > 0) this.queue.perMinute = mdpm;
    // items may be held only in guard and heal: in observe the queue computes superseded items and ages priorities
    this.queue.holds = () => {
      const m = this.sessionMode();
      return m === "guard" || m === "heal";
    };
    this.queue.onBudget = (b) => {
      this.sum.s.model.dropped = b.dropped;
      this.fire("modelBudget", b);
    };
    this.reportMode = typeof o.report === "function" ? "fn" : (o.report ?? "console");
    this.reporter = new Reporter(o.report === "interventions" ? "console" : o.report ?? "console", this.clock, (id) => this.explain(id), (r) => this.fire("report", r));
    // session, sinks, summary
    this.sum = new SummaryTracker(this.clock);
    this.sessionId = typeof o.session?.id === "string" && o.session.id ? o.session.id.slice(0, 128) : this.newSessionId();
    this.sessionTags = this.cleanTags(o.session?.tags ?? {});
    this.sinks = new SinkDispatcher(o.sinks, this.clock, this.global, (m) => this.warn(m));
    this.auditLog = new AuditLog(o.audit, this.clock, (m) => this.warn(m));
    // sample: the session's bucket is decided once and frozen (sessionStorage)
    this.sampled = this.sampleBucket(o.sample, url.get("genclass-sample"));
    // routes, requests
    this.routes = Array.isArray(o.routes) ? o.routes : [];
    this.requestsOpt = o.requests ?? {};
    // ignore and protect also match the path a server routes on (util/match.ts normalizeRequestUrl): both only take
    // interventions away, and "/api/check%6Fut" or "/api/checkout;jsessionid=1" reach the same handler as "/api/checkout"
    this.mIgnore = compileMatchers(this.requestsOpt.ignore as never, "nomatch", true);
    // "preset:payments" / "preset:auth" strings stand for those presets' matchers (src/presets.ts)
    this.mProtect = compileMatchers(expandPresets(this.requestsOpt.protect, (m) => this.warn(m)) as never, "match", true);
    const labels: { match: never; value: string }[] = [];
    let labelWarned = false;
    for (const l of this.requestsOpt.labels ?? []) {
      const { label, changed } = sanitizeLabel(l?.label ?? "");
      if (changed && !labelWarned) {
        labelWarned = true;
        this.warn("requests.labels: labels are names only ([A-Za-z0-9 _-], ≤ 5 words, ≤ 40 chars); other characters were stripped.");
      }
      if (label) labels.push({ match: l.match as never, value: label });
    }
    this.mLabels = compileValued(labels, "nomatch");
    // breaker, shadow, veto
    const bc = breakerConfig(o.breaker);
    if (bc)
      this.breakerImpl = new Breaker(bc, this.clock, () => this.storage("session"), (t, counts) => this.onBreakerTrip(t.reason, t.decisionIds, counts));
    this.shadowMode = o.shadow === "guard" || o.shadow === "heal" ? o.shadow : false;
    this.onBeforeAction = typeof o.onBeforeAction === "function" ? o.onBeforeAction : undefined;
    this.vetoMode = o.vetoMode === "report" ? "report" : "enforce";
    this.computeScope();
    this.env = this.makeEnv();
    this.hub.hooks = {
      gate: (m) => this.gateMutation(m),
      mayHold: (op) => this.hub.holdWrites && this.requestHoldable(op),
      observeWrite: (m) => this.observeWrite(m),
      filter: (m) => this.dropFilter(m),
      dropped: (m, dropped, applied) => this.onDropped(m, dropped, applied),
      appError: (e, source) => this.takeError(e, "uncaught", { source }),
      waitRelated: (m) => this.waitRelated(m),
      applied: (m, s, changes, writer) => this.onApplied(m, s, changes, writer),
      discarded: () => this.scheduleSettle(),
      proposed: (m) => {
        if (this.deliveryAnalysis.size) this.finalizeDeliveries(m.cause);
        // flow expectations: a response handler that wrote (even an unchanged value, or a write GenClass then held or
        // dropped) handled its response; the fields it changed are added when the write applies
        const by = m.cause;
        if (by && !m.genclass && this.flows?.isOpen(by.root)) this.flow((f) => f.onWrite(by, [by, ...this.ops.ancestors(by, 8)], []));
        try {
          const h: { id: number; store: string; paths: string[]; cause?: number; changes: ReturnType<typeof toChanges> } = {
            id: m.id,
            store: m.store,
            paths: m.changes.map((c) => c.path),
            changes: toChanges(m.changes),
          };
          if (m.cause) h.cause = m.cause.id;
          this.hooks.mutationProposed?.(h);
        } catch {
          /* hooks never break the app */
        }
      },
    };
    this.events.onEvent((e) => this.fire("event", e));
    if (this.decider?.onStatus) {
      // the model host also notifies while it stays ready (latency stats after the first decision, then every 5 s):
      // the "Model ready" line is printed when the model becomes ready, not on each of those updates
      let wasReady = false;
      const off = this.decider.onStatus((s) => {
        if (s.state === "loading" || s.state === "ready") this.wantSit();
        this.fire("status", s);
        const becameReady = s.state === "ready" && !wasReady;
        wasReady = s.state === "ready";
        if (becameReady)
          this.emitReport({
            kind: "status",
            message: `[GenClass] Model ready (${[s.model, s.device, s.variant].filter(Boolean).join(", ")}${s.loadMs !== undefined ? `, ${secs(s.loadMs)}` : ""}${s.worker === false && s.device ? "; inline on the main thread" : ""}). Mode: ${this._mode}.`,
          });
        // deferred observe situations: decided once ready; dropped (counted) when the model will not come
        // (after the notification: the host may still be finishing its own update)
        if (becameReady) void Promise.resolve().then(() => this.drainDeferred());
        else if (s.state === "error" || s.state === "skipped" || s.state === "disabled") this.dropDeferred();
        // a blocked download (CSP, most often): one warning naming the origin and the fix, instead of the bare error
        if (s.state === "error" && s.blocked) this.sayWhy(s);
        else if (s.state === "error") this.emitReport({ kind: "status", message: `[GenClass] Model unavailable (${s.error ?? "error"}); observing only.` });
        else if (s.state === "skipped" && s.reason === "worker-unavailable") this.sayWhy(s);
      });
      this.uninstall.push(off);
    }
    // not loaded before the runtime could subscribe: the device floor (model.loadIf, src/model/device.ts) or, with
    // preload "eager", a worker that could not be created under inlineFallback: false. Say so once.
    this.memoryFloor = memoryFloor(mo);
    const st0 = this.decider?.status;
    if (this.ownsDecider && st0?.state === "skipped") this.sayWhy(st0);
    if ((o.enabled ?? true) === true && (st0?.state === "ready" || st0?.state === "loading")) this.wantSit();
    if (this.learnStore) this.loadLearn();
    // enabled (OPTIONS-SPEC §4.1): false installs nothing; a predicate, Promise or flag runs pass-through until true
    const en = o.enabled;
    if (en === false) {
      this.enabledState = "disabled";
      return;
    }
    // flow expectations (opt-in): imported on the next task after init (a 0 ms timer), never on the first load
    if (this.flowsWanted)
      this.flowsTimer = this.clock.setTimeout(() => {
        this.flowsTimer = null;
        this.loadFlows();
      }, FLOWS_LOAD_MS);
    this.installObservers(o.observe ?? {});
    if (o.autoState) this.installDiscovery(o.autoState);
    for (const p of o.plugins ?? []) this.use(p);
    if (en !== undefined && en !== true) this.followEnabled(en);
    let sent = false;
    const end = (e?: Event) => {
      // before the counts go out
      this.tellPresses();
      for (const look of this.answers) look(true);
      this.flushLearn();
      if (e?.type === "pagehide") {
        // left: what the model did not come for in time is not decided any more
        this.deferred = this.deferred.filter((x) => {
          if (x.loading && x.delivery) this.deliveryPending.delete(x.delivery);
          return !x.loading;
        });
        this.away = true;
        this.left = this.clock.now();
        this.going = -Infinity; // (that navigation is over, should the page come back)
        for (const tell of this.broken.keys()) tell(false);
      }
      // a report made just now leaves with the page (the summary drains the sinks too)
      if (sent) return this.sinks.drain();
      sent = true;
      this.emitSummary();
    };
    const vis = () => {
      // visible again: observe situations deferred while hidden are decided now (a model unloaded meanwhile reloads)
      if (!this.hidden()) return this.wake();
      // hidden (OPTIONS-SPEC §5.1): what is held goes its way unchanged at once, so nothing waits behind throttled
      // timers or a throttled worker; the answers can only report (onDecision)
      for (const p of this.heldPassives) this.hiddenReleased.add(p);
      this.releaseHeld();
      this.flow((f) => f.onHidden());
      end();
    };
    const go = (e?: Event) => {
      if (!(e as { destination?: { sameDocument?: boolean } }).destination?.sameDocument) this.going = this.clock.now();
    };
    const on = (t: unknown, type: string, f: (e?: Event) => void) => {
      (t as EventTarget | undefined)?.addEventListener?.(type, f);
      this.uninstall.push(() => (t as EventTarget | undefined)?.removeEventListener?.(type, f));
    };
    try {
      on(this.global, "pagehide", end);
      on(this.global, "pageshow", () => {
        this.away = false;
      });
      on(this.global, "beforeunload", go);
      on(this.global.navigation, "navigate", go); // (iPhones have no beforeunload)
      on(this.global.document, "visibilitychange", vis);
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------- configuration extensions (OPTIONS-SPEC)

  private urlParams(): URLSearchParams {
    try {
      const search = (this.global.location as { search?: unknown } | undefined)?.search;
      if (typeof search === "string" && search) return new URLSearchParams(search);
    } catch {
      /* no URL */
    }
    return new URLSearchParams();
  }

  private warn(msg: string): void {
    const con = (this.global.console as Console | undefined) ?? (globalThis as { console?: Console }).console;
    con?.warn?.(`[GenClass] ${msg}`);
  }

  private storage(kind: "local" | "session"): Storage | undefined {
    try {
      return (kind === "local" ? this.global.localStorage : this.global.sessionStorage) as Storage | undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Consent withdrawn (analytics and Live Watch `stop()`): remove every entry under `prefix`, whatever token wrote it
   * and whether or not that feature ran in this page load. The runtime's own write: the storage observer skips it.
   * Internal.
   */
  unstore(kind: "local" | "session", prefix: string): void {
    const st = this.storage(kind);
    this.selfStorage = true;
    try {
      for (const k of Object.keys(st!)) if (k.startsWith(prefix)) st!.removeItem(k);
    } catch {
      /* no storage */
    }
    this.selfStorage = false;
  }

  private newSessionId(): string {
    try {
      const c = this.global.crypto as { randomUUID?: () => string } | undefined;
      if (typeof c?.randomUUID === "function") return c.randomUUID();
    } catch {
      /* fall through */
    }
    return `s${hash32(`${this.clock.now()}:${String(this.global.location ? (this.global.location as { href?: string }).href : "")}`).toString(36)}`;
  }

  /** Session tags: redacted by name, ≤ 20 keys, keys and values ≤ 64 chars. */
  private cleanTags(t: Record<string, string | number | boolean>): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};
    for (const [k0, v] of Object.entries(t ?? {})) {
      if (Object.keys(out).length >= 20) break;
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
      const k = k0.slice(0, 64);
      const r = this.redactFn(`session.tags.${k}`, v, "state");
      out[k] = typeof r === "string" ? r.slice(0, 64) : typeof r === "number" || typeof r === "boolean" ? r : "[redacted]";
    }
    return out;
  }

  /**
   * The session's act/observe bucket (OPTIONS-SPEC §4.2): hash(session id) < sample, frozen in sessionStorage as
   * `act@<sample>` / `observe@<sample>`, so a verdict drawn under another `sample` (a deploy changed it) is drawn again.
   * `?genclass-sample=0` and `sample: 0` put it in the observe bucket without reading storage; no URL value puts it in
   * the act bucket.
   */
  private sampleBucket(sample: number | undefined, urlSample: string | null): boolean {
    if (urlSample === "0") return false;
    if (sample === undefined) return true;
    let p = Number(sample);
    if (!Number.isFinite(p) || p < 0 || p > 1) {
      this.warn(`sample must be between 0 and 1 (got ${sample}); clamped.`);
      p = Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 1;
    }
    if (p >= 1) return true;
    if (p <= 0) return false;
    const ss = this.storage("session");
    const actAt = `act@${p}`;
    const observeAt = `observe@${p}`;
    try {
      const saved = ss?.getItem("genclass:bucket");
      if (saved === actAt || saved === observeAt) return saved === actAt;
    } catch {
      /* deterministic within the page */
    }
    const act = hash32(this.sessionId) / 4294967296 < p;
    try {
      ss?.setItem("genclass:bucket", act ? actAt : observeAt);
    } catch {
      /* ignore */
    }
    return act;
  }

  private currentRoute(): string {
    const loc = this.global.location as { pathname?: string } | undefined;
    return typeof loc?.pathname === "string" ? loc.pathname : "/";
  }

  /**
   * Route scope (OPTIONS-SPEC §4.3): the first rule that matches the raw path or its normalised form (percent-decoded,
   * no `;` parameters, dot segments and repeated slashes resolved, no trailing slash), demote only. Recomputed on
   * navigation. `scope.route` stays the raw path.
   */
  computeScope(): void {
    const route = this.currentRoute();
    const norm = normalizeRoute(route);
    let mode: ModeOrOff = "heal";
    let aggr = 1;
    let rule: number | undefined;
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      if (!r || !(routeMatches(r.match, route) || (norm !== route && routeMatches(r.match, norm)))) continue;
      rule = i;
      if (r.mode === "off" || r.mode === "observe" || r.mode === "guard" || r.mode === "heal") {
        if (MODE_RANK[r.mode] > MODE_RANK[this._mode]) {
          if (!this.routeWarned.has(i)) {
            this.routeWarned.add(i);
            this.warn(`routes[${i}] asks for mode ${r.mode} above the global mode ${this._mode}: route rules can only lower it.`);
          }
        } else mode = r.mode;
      }
      if (r.aggressiveness !== undefined) aggr = aggressivenessLevel(r.aggressiveness);
      break;
    }
    this.routeScope = { route, ...(rule !== undefined ? { rule } : {}), mode, aggressiveness: aggr };
  }
  private routeWarned = new Set<number>();

  /** min(global mode, sample cap, breaker cap): the session-wide part of the effective mode. */
  private sessionMode(): ModeOrOff {
    if (this.enabledState !== "on") return "off";
    let m: ModeOrOff = this._mode;
    if (!this.sampled) m = minMode(m, "observe");
    if (this.breakerImpl?.tripped) m = minMode(m, this.breakerImpl.cfg.downgradeTo);
    return m;
  }

  /** The effective mode for a subject: the session part and the op's snapshotted route scope. */
  effectiveMode(op?: OpRec | null): ModeOrOff {
    return minMode(this.sessionMode(), op?.scope?.mode ?? this.routeScope.mode);
  }

  /** The effective aggressiveness for a subject: min(global, route scope). */
  private effectiveAggr(op?: OpRec | null): number {
    return Math.min(this._aggr, op?.scope?.aggressiveness ?? this.routeScope.aggressiveness);
  }

  /** Scope of a new op (snapshotted). Network ops pass what their observer computed. */
  private defaultScope(): OpScope {
    const rs = this.routeScope;
    return { mode: rs.mode, aggressiveness: rs.aggressiveness, protected: false, crossOrigin: false, ...(rs.route ? { route: rs.route } : {}) };
  }

  /** A network request's scope, or "ignore" (pass-through, OPTIONS-SPEC §4.4). */
  scopeOf(r: MatchInput & { headers?: Record<string, string> }): OpScope | "ignore" {
    const cross = this.isCrossOrigin(r.url);
    if (cross && this.requestsOpt.crossOrigin === "ignore") return "ignore";
    if (this.mIgnore.match(r)) return "ignore";
    const sc = this.defaultScope();
    sc.crossOrigin = cross && !this.isOwn(r.url);
    sc.protected = !!this.mProtect.match(r);
    const label = this.mLabels.match(r);
    if (label) {
      sc.label = label;
      if (this.requestsOpt.labelsToModel === true) sc.labelToModel = true;
    }
    if (this.requestsOpt.correlate) {
      try {
        const v = this.requestsOpt.correlate({ url: r.url, method: r.method, headers: r.headers ?? {} });
        if (typeof v === "string" && v) {
          const red = this.redactFn("correlationId", v, "header");
          sc.correlationId = String(red).slice(0, 128);
        }
      } catch {
        /* undefined */
      }
    }
    return sc;
  }

  /** requests.crossOrigin `own`: a host the app named as its own, over the page's protocol. */
  private isOwn(url: string): boolean {
    const own = (this.requestsOpt.crossOrigin as { own?: string[] } | undefined)?.own;
    if (!Array.isArray(own)) return false;
    try {
      const base = this.global.location as { href: string; protocol?: string };
      const u = new URL(url, base.href);
      return u.protocol === new URL(base.href).protocol && own.some((h) => typeof h === "string" && (h.toLowerCase() === u.host || h.toLowerCase() === u.hostname));
    } catch {
      return false;
    }
  }

  private isCrossOrigin(url: string): boolean {
    try {
      const loc = this.global.location as { href?: string } | undefined;
      if (!loc?.href) return false;
      const base = new URL(loc.href);
      const u = new URL(url, base);
      if (/^wss?:$/.test(u.protocol)) return u.host !== base.host;
      return u.origin !== base.origin;
    } catch {
      return false;
    }
  }

  private hidden(): boolean {
    try {
      return (this.global.document as { visibilityState?: string } | undefined)?.visibilityState === "hidden";
    } catch {
      return false;
    }
  }

  /** Release every held subject unchanged (pause, observe mode, disable, breaker trip, destroy). */
  private releaseHolds(): void {
    this.writes?.release();
    this.press?.release();
    this.releaseHeld(this.pauses);
    this.second?.release();
    this.tellPresses();
  }

  /** Release what waits for a decision unchanged, after `more`. */
  private releaseHeld(more: Iterable<() => void> = []): void {
    for (const p of [...more, ...this.heldPassives]) {
      try {
        p();
      } catch {
        /* ignore */
      }
    }
    this.heldPassives.clear();
    this.late?.release();
    for (const s of this.hub.stores.values()) if (s.queue.length) this.hub.flushQueue(s);
  }

  private followEnabled(en: Exclude<NonNullable<CreateOptions["enabled"]>, boolean>): void {
    const set = (on: boolean) => {
      if (this.destroyed || this.enabledState === "disabled") return;
      const from = this.enabledState;
      if (on) {
        this.enabledState = "on";
        if (from !== "on") this.auditControl("enabled", from, "on");
        this.fire("status", this.status);
        return;
      }
      this.enabledState = "off";
      if (from !== "off") this.auditControl("enabled", from, "off");
      this.releaseHolds();
      this.fire("status", this.status);
    };
    if (typeof en === "function") {
      this.enabledState = "pending";
      let r: boolean | Promise<boolean>;
      try {
        r = en();
      } catch (e) {
        this.warn(`enabled() threw (${(e as Error)?.message ?? e}); GenClass stays disabled.`);
        this.enabledState = "off";
        return;
      }
      if (r && typeof (r as Promise<boolean>).then === "function")
        (r as Promise<boolean>).then(
          (v) => set(!!v),
          (e) => {
            this.warn(`enabled() rejected (${(e as Error)?.message ?? e}); GenClass stays disabled.`);
            set(false);
          },
        );
      else set(!!r);
      return;
    }
    const src = en as EnabledSource;
    try {
      set(!!src.get());
      const off = src.subscribe((v) => set(!!v));
      if (typeof off === "function") this.uninstall.push(off);
    } catch (e) {
      this.warn(`enabled source failed (${(e as Error)?.message ?? e}); GenClass stays disabled.`);
      this.enabledState = "off";
    }
  }

  // ------------------------------------------------------------------------------------------- audit trail

  /** The model in force now, for audit entries (never throws). */
  private auditModel(): AuditModel {
    const st = this.decider?.status;
    if (!st) return { name: "none", state: "off" };
    const m: AuditModel = { name: st.model ?? st.variant ?? "custom", state: st.state };
    if (st.version) m.version = st.version;
    if (st.variant) m.variant = st.variant;
    if (st.device) m.device = st.device;
    if (st.sha256) m.sha256 = st.sha256;
    return m;
  }

  /** The common part of an audit entry. */
  private auditBase(kind: AuditKind, mode: ModeOrOff, aggr: number, op?: OpRec | null): AuditDraft {
    const profile = aggr === 0 ? "cautious" : aggr === 0.5 ? "balanced" : aggr === 1 ? "eager" : undefined;
    const d: AuditDraft = { at: this.clock.now(), kind, sessionId: this.sessionId, mode, requestedMode: this._mode, aggressiveness: aggr, model: this.auditModel() };
    if (profile) d.profile = profile;
    if (op?.scope?.label) d.label = op.scope.label;
    if (op?.scope?.correlationId) d.correlationId = op.scope.correlationId;
    return d;
  }

  /** Record an audit entry built by `make` (the audit trail never breaks the runtime). */
  private pushAudit(make: () => AuditDraft): void {
    try {
      this.auditLog.push(make());
    } catch (e) {
      this.log("audit entry failed", e);
    }
  }

  private auditControl(what: NonNullable<AuditEntry["control"]>["what"], from?: string | number, to?: string | number): void {
    this.pushAudit(() => ({ ...this.auditBase("control", this.sessionMode(), this._aggr), control: { what, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) } }));
  }

  private onBreakerTrip(reason: "undos" | "errors", ids: string[], counts: { undos: number; errors: number }): void {
    this.releaseHolds();
    this.pushAudit(() => ({ ...this.auditBase("breaker", this.sessionMode(), this._aggr), breaker: { tripped: true, reason, decisionIds: [...ids], counts: { ...counts } } }));
    this.fire("breaker", { tripped: true, reason, decisionIds: ids, counts });
    const msg = `[GenClass] Circuit breaker tripped (${reason}: ${counts.undos} undos, ${counts.errors} errors after actions); mode capped at ${this.breakerImpl?.cfg.downgradeTo}. rt.breaker.reset() clears it.`;
    this.warn(msg.replace(/^\[GenClass\] /, ""));
    this.emitReport({ kind: "breaker", message: msg });
    this.fire("status", this.status);
  }

  /** Subject keys an action or an error is attributed to (breaker, perSubject limits): op signatures and stores. */
  private subjectKeys(spec: SubjectSpec): string[] {
    const keys: string[] = [];
    const op = subjectOpOf(spec);
    if (op) keys.push(op.name);
    if (spec.trigger === "mutation") keys.push(`store:${spec.m.store}`);
    return keys;
  }

  /** Every report goes through here: decorated (mode, session, labels), printed, counted and sent to sinks. */
  private emitReport(r: Report, op?: OpRec | null): void {
    const sub = op ?? (r.decision ? this.opOfDecision(r.decision) : null);
    const out: Report = { ...r, mode: r.decision?.effectiveMode ?? this.effectiveMode(sub), session: { id: this.sessionId, tags: { ...this.sessionTags } } };
    if (sub?.scope?.correlationId) out.correlationId = sub.scope.correlationId;
    if (sub?.scope?.label) out.label = sub.scope.label;
    // a possible detection reaches "report" listeners and a report function only with detect: "possible" asked for
    // (the console prints it with console.debug either way; sinks need possible: true)
    const quiet = r.kind === "detect" && !this.loud(r.decision);
    const found = r.kind === "detect" ? r.decision : undefined;
    if (found) {
      // (counted as each decision is)
      this.sum.inc(found.detection === "possible" ? this.sum.s.possibleDetections : this.sum.s.detections, found.diagnosis);
      if (this.toldBefore(found)) return;
    }
    // an uncaught error that comes again ("a duplicate", "failing") is no second line: its own said it as the fact it is,
    // with its count, or it is none. A sink's records stay what they were; what else the model finds in it (state left
    // half changed) or would do about it is news, once a minute as the error itself
    if (found?.trigger === "error" && ((found.tier === "passive" && /^(duplicate|failing)$/.test(found.diagnosis)) || this.foundBefore(found))) {
      // nothing
    } else if (this.reportMode === "interventions" && !(r.kind === "intervene" || r.kind === "undo" || r.kind === "breaker" || r.kind === "error")) {
      if (!quiet) this.fire("report", out);
    } else {
      const answer = this.reporter.emit(out, quiet);
      if (r.error) this.errorLines.answered(answer);
    }
    if (r.kind === "intervene" && r.action) {
      this.sum.inc(this.sum.s.interventions, r.action.action);
      if (r.action.late) this.sum.s.lateReverts++;
    }
    if (r.kind === "undo") this.sum.s.undos++;
    const kind: SinkKind | null = r.kind === "detect" ? "detection" : r.kind === "intervene" ? "intervention" : r.kind === "status" ? null : r.kind;
    if (kind) this.sinks.push(this.toSinkRecord(kind, out, sub));
  }

  private foundBefore(d: Decision): boolean {
    const key = `${this.sameKey(d)}|${d.candidate}`;
    const before = this.errorsFound.get(key);
    if (before !== undefined && d.at - before < ERROR_AGAIN_MS) return true;
    if (this.errorsFound.size > 99) this.errorsFound.clear();
    this.errorsFound.set(key, d.at);
    return false;
  }

  private opOfDecision(d: Decision): OpRec | null {
    const id = d.subjectRef?.op ?? d.subjectRef?.cause;
    return typeof id === "number" ? this.ops.get(id) ?? null : null;
  }

  private toSinkRecord(kind: SinkKind, r: Report, op: OpRec | null | undefined): SinkRecord {
    const d = r.decision;
    const a = r.action;
    const rec: SinkRecord = { schema: 1, kind, id: this.sinks.nextId(), ts: (r.error?.handled ? undefined : r.error?.at) ?? (d?.loading && !a ? d.at : this.clock.now()), sessionId: this.sessionId, tags: { ...this.sessionTags }, mode: r.mode ?? this.sessionMode(), sampled: this.sampled };
    if (r.correlationId) rec.correlationId = r.correlationId;
    if (r.label) rec.label = r.label;
    // the route normalised as telemetry sends it (id-like segments as ":id"), segments holding an "@" (an email) as
    // ":id" too, at most 200 chars: no tokens or addresses in a sink's tags
    const route = op?.scope?.route ?? this.routeScope.route;
    if (route) rec.route = normalizePath(route).replace(/[^/]*(?:@|%40)[^/]*/gi, ":id").slice(0, 200);
    if (d) {
      rec.diagnosis = d.diagnosis;
      rec.p = d.confidence;
      if (kind === "detection" && d.detection) rec.detection = d.detection;
      rec.trigger = d.trigger;
      if (d.reason) rec.reason = d.reason;
      if (d.shadow) rec.shadow = { ...d.shadow };
    }
    if (a) {
      rec.action = a.action;
      rec.tier = a.tier;
      const paths = a.dropped ?? (d?.subjectRef?.paths ?? []);
      if (paths.length) rec.changed = [...paths];
    }
    if (kind === "undo") rec.undone = true;
    if (r.expectation) {
      const e = r.expectation;
      rec.expectation = { kind: e.kind, route: e.route, ...(e.signature ? { signature: e.signature } : {}), ...(e.field ? { field: e.field } : {}), ...(e.after ? { after: e.after } : {}), ...(e.to ? { to: e.to } : {}), seen: e.seen, of: e.of, sessions: e.sessions, waitedMs: e.waitedMs };
    }
    if (r.error) rec.error = { how: r.error.how, name: r.error.name, ...(r.error.source ? { source: r.error.source } : {}), count: r.error.count, ...(r.error.handled ? { handled: true } : {}) };
    if (this.sinks.wantsEvidence()) {
      const ex = a ? this.explain(a.id) : d ? this.explain(d.id) : null;
      rec.evidence = {
        message: redactUrlText(r.message),
        ...(d ? { trigger: d.trigger, subject: redactUrlText(d.subject) } : {}),
        ...(ex ? { timeline: ex.timeline.map(redactUrlText) } : {}),
      };
    }
    return rec;
  }

  private emitSummary(): void {
    const summary = this.summary();
    this.sinks.push({ schema: 1, kind: "summary", id: this.sinks.nextId(), ts: this.clock.now(), sessionId: this.sessionId, tags: { ...this.sessionTags }, mode: this.sessionMode(), sampled: this.sampled, summary });
    void this.sinks.flush();
  }

  summary(): SessionSummary {
    const s = this.sum.snapshot(this.decider?.status.state ?? "off");
    s.model.dropped = this.queue.budget().dropped;
    return s;
  }

  checks(n = 200): CheckFinding[] {
    return this.vis?.b.slice(-n) ?? [];
  }

  checkNow(): Promise<CheckFinding[]> {
    return this.vis?.now() ?? Promise.resolve([]);
  }

  setSession(p: { id?: string; tags?: Record<string, string | number | boolean> }): void {
    if (typeof p?.id === "string" && p.id) this.sessionId = p.id.slice(0, 128);
    if (p?.tags) this.sessionTags = this.cleanTags({ ...this.sessionTags, ...p.tags });
  }

  get breaker(): { reset(): void; readonly tripped: boolean } {
    const b = this.breakerImpl;
    return {
      reset: () => {
        if (!b) return;
        const was = !!b.tripped;
        b.reset();
        if (was) {
          this.pushAudit(() => ({ ...this.auditBase("breaker", this.sessionMode(), this._aggr), breaker: { tripped: false, reason: "reset", decisionIds: [], counts: { undos: 0, errors: 0 } } }));
          this.fire("breaker", { tripped: false, reason: "reset", decisionIds: [], counts: { undos: 0, errors: 0 } });
          this.fire("status", this.status);
        }
      },
      get tripped() {
        return !!b?.tripped;
      },
    };
  }

  learned(): Learned {
    const route = this.currentRoute();
    let flows: LearnedFlow[] = [];
    let relations: Learned["relations"] = [];
    try {
      flows = this.flows?.learned(route) ?? [];
      relations = this.miner.learned().map(({ text, held }) => ({ text, held }));
    } catch (e) {
      this.log("learned() failed", e);
    }
    return { route: routeKey(route), expectations: this.flowsWanted, session: this.flows?.session ?? this.flowSession, flows, deviations: [...(this.flows?.deviations ?? [])], relations };
  }

  get learn(): { clear(): void } {
    return {
      clear: () => {
        this.profiles.bySig.clear();
        this.late?.clear();
        this.writes?.clear();
        this.flows?.clear();
        this.storedFlows = undefined;
        this.respMissed.clear();
        this.storedSessions = 0;
        if (this.persistTimer !== null) this.clock.clearTimeout(this.persistTimer);
        this.persistTimer = null;
        this.selfStorage = true;
        for (const k of ["local", "session"] as const) {
          try {
            this.storage(k)?.removeItem(this.learnKey);
            this.storage(k)?.removeItem(`${this.learnKey}:late`); // (also when nothing has read it yet)
          } catch {
            /* ignore */
          }
        }
        this.selfStorage = false;
      },
    };
  }

  /** Turn GenClass off for this page (OPTIONS-SPEC §4.1). `undo: true` rolls back actions still in their undo window. */
  disable(o: { undo?: boolean } = {}): void {
    if (this.enabledState === "disabled" && this.destroyed) return;
    if (o.undo) {
      const now = this.clock.now();
      for (const a of [...this.actionsBuf].reverse()) {
        if (!a.undo || now - a.at > UNDO_WINDOW_MS) continue;
        this.internalUndo = true;
        try {
          a.undo();
        } catch {
          /* ignore */
        } finally {
          this.internalUndo = false;
        }
      }
    }
    this.releaseHolds();
    this.auditControl("disable", this.enabledState, o.undo ? "disabled (undo)" : "disabled");
    this.enabledState = "disabled";
    this.destroy();
  }
  private internalUndo = false;

  // ------------------------------------------------------------------------------------------ observers

  private installObservers(obs: Partial<Record<string, boolean>>): void {
    const g = this.global;
    const on = (k: string, def = true) => (obs[k] === undefined ? def : !!obs[k]);
    const host = this.netHost();
    // init must never throw: a failing installer (read-only global, exotic environment) is skipped
    const add = (f: (() => void) | null) => {
      if (f) this.uninstall.push(f);
    };
    const tryAdd = (name: string, install: () => (() => void) | null) => {
      try {
        add(install());
      } catch (e) {
        this.log(`the ${name} observer could not be installed; skipped`, e);
      }
    };
    const browserLike = typeof g.document === "object" && g.document !== null;
    if (on("timers", browserLike)) tryAdd("timers", () => installTimers(this.timerHost()));
    if (on("fetch")) tryAdd("fetch", () => installFetch(host));
    if (on("xhr")) tryAdd("xhr", () => installXHR(host));
    if (on("websocket")) tryAdd("websocket", () => installWebSocket(this.wsHost()));
    if (on("eventsource")) tryAdd("eventsource", () => installEventSource(this.wsHost()));
    if (on("user"))
      tryAdd("user", () =>
        installDomUser(g, {
          untrusted: on("untrustedEvents", false),
          acts: (e) => this.acts.add(e),
          user: (a, e, el) => void this.user(a, undefined, e, el),
          ambientKind: () => {
            const c = this.ctx.peek();
            if (!c) return null;
            return c instanceof LazyOp ? "timer" : c.kind;
          },
          runningKind: () => {
            const c = this.ctx.running;
            if (!c) return null;
            return c instanceof LazyOp ? "timer" : c.kind;
          },
          newTask: () => this.ctx.running || this.ctx.clear(),
        }),
      );
    if (on("errors")) tryAdd("errors", () => installErrors(g, this));
    if (on("nav"))
      tryAdd("nav", () =>
        installNav(g, this, (route) => {
          this.events.push(this.clock.now(), "nav", route, { data: { route } });
          this.computeScope();
          // the flow whose causal chain navigated (peek: a lazy timer op is not materialised for this)
          const amb = this.ctx.peek();
          const near = amb instanceof LazyOp ? amb.nearest : amb;
          this.flow((f) => f.onNav(route, near ? near.root ?? near.id : undefined));
        }),
      );
    if (on("storage")) tryAdd("storage", () => installStorage(g, (area, op, key) => this.onStorage(area, op, key)));
    if (on("perf")) tryAdd("perf", () => installPerf(g, (name, duration) => this.events.push(this.clock.now(), "perf", name, { data: { duration } })));
  }

  // ------------------------------------------------------------------------------- automatic state discovery

  /**
   * InitOptions.autoState: React (DevTools hook), Redux / RTK (Redux DevTools compose/enhancer: full adapters),
   * Zustand and other Redux DevTools `connect` clients (observed only). Installed synchronously, in a browser only.
   */
  private installDiscovery(opt: NonNullable<CreateOptions["autoState"]>): void {
    const g = this.global;
    if (typeof g.document !== "object" || g.document === null || typeof g.window !== "object") return;
    const inst = discoveryRegistry.installers;
    if (!inst) {
      this.warn('autoState needs the discovery code: use @genclass/runtime/auto or the script tag, or import "@genclass/runtime/discover" before GenClass.init().');
      return;
    }
    const on = (k: "react" | "redux" | "zustand") => (typeof opt === "object" ? opt[k] !== false : true);
    const hub = this.hub;
    const host: DiscoveryHost & { runtime: Runtime } = {
      global: g,
      clock: this.clock,
      runtime: this,
      capture: (set, args) => {
        const a = this.ctx.peek();
        if (set) this.late?.called(set, args![0], a instanceof LazyOp ? a.nearest : a);
        return { amb: a, user: a !== null && !(a instanceof LazyOp) && this.ctx.isUserSync(a), seq: ++this.captureSeq };
      },
      get hub() {
        return hub;
      },
      observed: (base, initial, source, raw) => this.observedStore(base, initial, source, raw),
      freeName: (base) => this.freeStoreName(base),
      tag: (name, source) => {
        const s = this.hub.get(name);
        if (s) s.source = source;
      },
      log: (m, e) => this.log(m, e),
    };
    const d: { react: ReactDiscovery | null; redux: ReduxDiscovery | null } = { react: null, redux: null };
    const early = discoveryRegistry.early;
    if (early && !early.host.attached) {
      // installed when @genclass/runtime/discover was evaluated (before the framework): attach to it
      early.host.attach(host);
      if (on("react")) d.react = early.react;
      else early.react?.uninstall();
      d.redux = early.redux;
      early.redux?.configure({ redux: on("redux"), connect: on("zustand") });
      if (on("redux")) early.redux?.attached();
      this.discovered = d;
      this.uninstall.push(() => early.host.detach(host));
      return;
    }
    try {
      if (on("react")) d.react = inst.react(host);
    } catch (e) {
      this.log("React state discovery could not be installed; skipped", e);
    }
    try {
      if (on("redux") || on("zustand")) d.redux = inst.redux(host, { redux: on("redux"), connect: on("zustand") });
    } catch (e) {
      this.log("Redux state discovery could not be installed; skipped", e);
    }
    this.discovered = d;
    this.uninstall.push(() => {
      d.react?.uninstall();
      d.redux?.uninstall();
    });
  }

  /** Internal (the Redux and Zustand adapters): functions of the app's store registered as `name` (StoreHub.knownBy). */
  knownBy(name: string, ...fns: unknown[]): void {
    this.hub.knownBy(this.hub.get(name), ...fns);
  }

  /** A store name derived from `base` that no store uses yet (`base`, `base_2`, ... `base_99`). */
  private freeStoreName(base: string): string | null {
    const b = base || "store";
    if (!this.hub.get(b)) return b;
    for (let i = 2; i < 100; i++) if (!this.hub.get(`${b}_${i}`)) return `${b}_${i}`;
    return null;
  }

  /** Register an observed-only store (kind "observed") under a free name; null after 80 discovered stores (React's take at most 64). */
  private observedStore(base: string, initial: unknown, source: string, raw?: unknown): ObservedStore | null {
    if (this.destroyed) return null;
    let n = 0;
    for (const s of this.hub.stores.values()) if (s.kind === "observed") n++;
    if (n >= 80) return null;
    const name = this.freeStoreName(base);
    if (!name) return null;
    const s = this.hub.register(name, "observed", initial, {});
    s.source = source;
    if (raw !== undefined) s.raw = raw;
    this.miner.noteValues(s.leaves);
    const hub = this.hub;
    const rt = this;
    return {
      name,
      shape(value) {
        if (rt.destroyed || hub.get(name) !== s) return;
        hub.shape(s, value);
        rt.miner.noteValues(s.leaves);
      },
      write(value: unknown, w: Captured | null, raw?: unknown) {
        // gone when the runtime was destroyed or the app registered a store with this name since
        if (rt.destroyed || hub.get(name) !== s) return;
        if (raw !== undefined) s.raw = raw;
        let op: OpRec | null = null;
        let user = false;
        if (w) {
          const a = w.amb as OpRec | LazyOp | null;
          op = a instanceof LazyOp ? a.materialize() : a;
          user = w.user;
        }
        hub.observe(s, value, op, user);
        // flow expectations: an observed write that changed nothing still handled its response (the hub raises no
        // `proposed` for it; the fields it changed, if any, were added when it applied)
        const by = op;
        if (by && !by.genclass && rt.flows?.isOpen(by.root)) rt.flow((f) => f.onWrite(by, [by, ...rt.ops.ancestors(by, 8)], []));
      },
    };
  }

  /** Registered and discovered stores (introspection; the devtools overlay lists them). */
  stores(): StoreInfo[] {
    const out: StoreInfo[] = [];
    for (const s of this.hub.stores.values()) {
      const i: { name: string; kind: StoreRec["kind"]; source?: string; writable: boolean; fields: number; version: number } = {
        name: s.name,
        kind: s.kind,
        writable: s.writable,
        fields: s.leaves.size,
        version: s.version,
      };
      if (s.source) i.source = s.source;
      out.push(i);
    }
    return out;
  }

  /** State discovery counters (internal: tests, benchmarks): React commit walks and the stores found. */
  discoveryStats(): { react: (WalkStats & { renderers: number; tapped: number; components: number }) | null; redux: { reduxStores: string[]; connected: string[] } | null } | null {
    const d = this.discovered;
    if (!d) return null;
    return { react: d.react?.stats() ?? null, redux: d.redux?.stats() ?? null };
  }

  private netHost(): NetHost {
    return {
      clock: this.clock,
      ctx: this.ctx,
      global: this.global,
      cache: this.cache,
      redact: () => this.redactFn,
      baseHref: () => {
        const loc = this.global.location as { href?: string } | undefined;
        return typeof loc?.href === "string" ? loc.href : undefined;
      },
      startOp: (kind, name, o) => this.startOp(kind, name, o),
      endOp: (op, status, o) => this.endOp(op, status, o),
      gated: (op) => !this.paused && !this.destroyed && !op.genclass && this.enabledState === "on" && op.scope?.mode !== "off",
      mayHold: (op) => this.requestHoldable(op),
      holdBudgetMs: () => this.holdBudgetMs(),
      scopeOf: (r) => this.scopeOf(r),
      trigger: (spec, ctl, opts) => this.trigger(spec, ctl, opts),
      watchStall: (op, req, ctl) => this.watchStall(op, req, ctl),
      failureStreak: (sig) => this.base.stats(sig)?.failStreak ?? 0,
      overwritten: (op) => this.ops.overwritten(op),
      writes: () => this.writes,
      patience: (req, other) => this.patience(req, other),
      uniqueId: () => `uniq:${++this.uniq}`,
      deliver: (o, release) => {
        this.writes?.read(o);
        // an observer whose body is already in memory (XHR) exposes it synchronously as `body.now`
        const now = (o.body as { now?: () => unknown } | undefined)?.now;
        this.runDelivery({ op: o.op, channel: "response", req: o.req, status: o.status, ...(o.body ? { body: o.body } : {}), ...(typeof now === "function" ? { bodyNow: now } : {}), h: o }, release);
      },
      noteResponse: (o) => this.noteResponse(o),
      heard: (op, code) => {
        this.press?.heard(op, code);
        this.late?.comes(op);
      },
      setIdentity: (op, req, identity) => {
        if (op.identity === identity) return;
        op.identity = identity;
        req.identity = identity;
        this.registerIdentity(op);
      },
      emit: (name, data, op) => this.events.push(this.clock.now(), "custom", name, { ...(op ? { op: op.id } : {}), ...(data ? { data } : {}) }),
      later: (ms, f) => {
        const over = () => {
          this.clock.clearTimeout(h);
          this.pauses.delete(stop);
        };
        const stop = () => (over(), f(true));
        const h = this.clock.setTimeout(() => (over(), f(false)), ms);
        this.pauses.add(stop);
        return over;
      },
    };
  }

  private timerHost() {
    return {
      global: this.global,
      ctx: this.ctx,
      lazyTimer: (parent: OpRec | null, label: string) => new LazyOp(parent, (cause) => this.startOp("timer", label, { cause, instant: true })),
      long: (ms: number) => this.errorLines.timer(ms),
    };
  }

  private wsHost() {
    return {
      global: this.global,
      ctx: this.ctx,
      scopeOf: (r: MatchInput) => this.scopeOf(r),
      redact: () => this.redactFn,
      baseHref: () => (this.global.location as { href?: string } | undefined)?.href,
      startOp: (name: string, o: Omit<StartOpts, "startSeq" | "t">) => this.startOp("ws", name, o),
      endOp: (op: OpRec, status: OpStatus, eo?: EndOpts) => this.endOp(op, status, eo),
      event: (name: string, data: Record<string, unknown>, op?: OpRec) => this.events.push(this.clock.now(), "custom", name, { op: op?.id, data }),
      deliverMessage: (
        o: MessageDelivery,
        release: () => void,
      ) => this.runDelivery(o, release, 0, o.op.start), // held since it arrived: the wait behind a held message counts
      channel: (state: "down" | "up", channel: "websocket" | "eventsource", path: string, code?: number | string) => this.onChannel(state, channel, path, code),
    };
  }

  private onStorage(area: string, op: string, key: string): void {
    if (this.selfStorage) return; // the runtime saving its learned state is not app activity
    const amb = this.ctx.op();
    const redacted = this.redactFn(key, key) !== key ? "[redacted]" : key;
    this.events.push(this.clock.now(), "storage", `${area}.${op}`, { ...(amb ? { op: amb.id } : {}), data: { key: redacted } });
  }

  // ---------------------------------------------------------------------------------------------- ops

  startOp(kind: OpKind, name: string, o: Omit<StartOpts, "startSeq" | "t"> = {}): OpRec {
    const t = this.clock.now();
    const cause = o.cause !== undefined ? o.cause : this.ctx.op();
    const op = this.ops.start(kind, name, { ...o, cause, startSeq: this.hub.seq, t });
    op.scope = o.scope ?? this.defaultScope();
    // requests.protect covers a protected request's causal chain: what its response callbacks do (writes, timers,
    // follow-up requests) is observed only, like the request itself (snapshotted here, as every scope)
    if (cause && cause.scope?.protected && !op.scope.protected) op.scope = { ...op.scope, protected: true };
    // instant user / ws-message / GenClass ops have their own events (user, custom, action)
    if (!op.instant || kind === "timer" || kind === "task") {
      const data: Record<string, unknown> = { kind };
      if (op.detail) data.detail = op.detail;
      if (op.instant) data.instant = true;
      this.events.push(t, "op.start", name, { op: op.id, ...(op.cause !== undefined ? { cause: op.cause } : {}), data });
    }
    if ((kind === "fetch" || kind === "xhr") && !op.genclass) {
      this.base.start(name, t);
      if (op.part) this.parts.start(op.part, t);
      if (op.identity) this.registerIdentity(op);
      // cadence: background (schedule) vs a steady delay after a user action through a timer (debounce)
      const u = this.ops.userOf(op);
      const viaTimer = !!cause && cause.kind === "timer";
      for (const sig of op.part ? [name, op.part] : [name]) this.cadence.note(sig, t, { user: !!u, ...(u && viaTimer ? { userDelay: t - u.start } : {}) });
    }
    // instant ops are complete at creation: profile them at the next settled point (their chains finish by then)
    if (op.instant && PROFILED.has(kind) && !op.genclass) this.queueProfile(op);
    // flow expectations: a user action opens a flow (`user`); the requests under it are its steps
    if (this.enabledState === "on" && !op.genclass && (kind === "fetch" || kind === "xhr") && op.root !== op.id) this.flow((f) => f.onChild(op));
    try {
      this.hooks.opCreated?.(op);
    } catch {
      /* hooks never break the app */
    }
    return op;
  }

  endOp(op: OpRec, status: OpStatus, o: EndOpts = {}): void {
    if (op.end !== undefined && !this.ops.inFlight.has(op)) return;
    const t = this.clock.now();
    // the page is gone, and its requests with it: given up, not failed
    if (this.away && o.code === "network") {
      status = "aborted";
      o = { code: status };
    }
    this.ops.end(op, t, status, o.code, o.errorText);
    const data: Record<string, unknown> = { status };
    if (o.code !== undefined) data.code = o.code;
    if (o.synthetic) data.synthetic = true;
    this.events.push(t, "op.end", op.name, { op: op.id, data });
    if ((op.kind === "fetch" || op.kind === "xhr") && !o.synthetic && !op.genclass) {
      const outcome = status === "aborted" ? "aborted" : o.code !== undefined ? String(o.code) : status;
      const ok = status === "ok" && (typeof o.code !== "number" || o.code < 400);
      for (const a of this.ops.ancestors(op)) if (a.delivery) a.delivery.more = true;
      this.base.end(op.name, t, t - op.start, ok, outcome, !!o.failure);
      if (op.part) this.parts.end(op.part, t, t - op.start, ok, outcome, !!o.failure);
      // breaker: a failed request (≥ 500 or a network error) on a recently acted-on subject
      if (o.failure && (typeof o.code !== "number" || o.code >= 500)) this.breakerImpl?.error([op.name], op.start);
      if (status !== "aborted") {
        this.outcomesBuf.push({ t, sig: op.name, part: op.part, host: hostOfSig(op.name), ok: !o.failure, outcome });
        while (this.outcomesBuf.length > 128 || (this.outcomesBuf.length && t - this.outcomesBuf[0].t > 30_000)) this.outcomesBuf.shift();
      }
    }
    if (PROFILED.has(op.kind) && !op.genclass && status !== "aborted" && !o.synthetic) this.queueProfile(op);
    if ((op.kind === "fetch" || op.kind === "xhr") && !op.genclass) {
      if (status === "ok") this.respMissed.delete(op.name);
      this.flow((f) => f.onChildEnd(op));
    }
    this.scheduleSettle();
  }

  /** Register a request op under its identity (identical-request facts, gaps between identical requests). */
  private registerIdentity(op: OpRec): void {
    const id = op.identity;
    if (!id || op.genclass || id.startsWith("uniq:")) return;
    this.base.noteIdentity(id, op.start);
    if (!this.late && this.decider?.senses && !isRead(op.method ?? "GET") && this.consultable()) this.askedEarly(op);
    this.parts.noteIdentity(id, this.acts.when(op));
    const list = this.identicalMap.get(id) ?? [];
    list.push(op);
    while (list.length > 12 || (list.length && this.clock.now() - list[0].start > 10_000 && list[0].end !== undefined)) list.shift();
    this.identicalMap.set(id, list);
    if (this.identicalMap.size > 512) {
      const first = this.identicalMap.keys().next().value;
      if (first !== undefined) this.identicalMap.delete(first);
    }
  }

  /** Writes that presses sent before the Reflex chunk was here, with the numbers the page showed then. */
  private asked: Asking[] = [];
  /** The page is too much to read inside a press: not tried again. */
  private big = false;
  /** Writes of presses on such a page: whether one is the one before once more is not known, so nothing is said about it. */
  private unread = new WeakSet<OpRec>();

  /**
   * A press that sends the same again is a wish of its own when the page has counted the one before (+1, +1: late.ts).
   * The page cannot be asked afterwards what it showed, so its numbers are noted while that file is on its way.
   */
  private askedEarly(op: OpRec): void {
    if (!this.ops.userOf(op)) return;
    const t = this.clock.now();
    const doc = this.global.document as Document | undefined;
    let text: string | null = null;
    try {
      this.big ||= (doc?.getElementsByTagName?.("*").length ?? 0) > ASKED_NODES;
      if (!this.big) text = allText(this.global);
      this.big ||= this.clock.now() - t > ASKED_MS; // (this once, not again)
    } catch {
      /* a page that cannot be read */
    }
    if (doc && text === null) {
      this.big = true;
      this.unread.add(op);
    }
    const numbers = text === null ? null : numbersIn(text);
    this.asked.push({ op, numbers: () => numbers });
    if (this.asked.length > ASKED_MAX) this.asked.shift();
  }

  private queueProfile(op: OpRec): void {
    this.toProfile.push(op);
    if (this.toProfile.length > 2000) this.toProfile.shift();
  }

  // ------------------------------------------------------------------------------------------- triggers

  private buildOpts(): BuildOptions {
    const pluginFacts: BuildOptions["pluginFacts"] = [];
    const diag: Record<string, string>[] = [];
    for (const p of this.plugins.keys()) {
      if (p.facts) pluginFacts.push({ name: p.name, fn: p.facts.bind(p) });
      if (p.diagnoses) diag.push(p.diagnoses);
    }
    const o: BuildOptions = {
      diagnoses: this.sit!.diagnosisVocabulary(this.vocab, diag),
      customActions: this.customActions,
      questions: this.standing,
      pluginFacts,
      triage: this.triage,
      budget: this.situationBudget(),
    };
    if (this.vocab) o.vocab = this.vocab;
    if (this.decider?.senses) o.senses = true;
    return o;
  }

  /**
   * Situation size in characters: the configured number, or "auto" by the model's device: webgpu 2,400 (≈ 1,000
   * tokens); wasm 1,000 at 1 thread to 2,000 at 4 threads (linear); unknown device (custom providers) 2,400; a model
   * not ready yet whose device is unknown (situations deferred while it loads) 1,000, the smallest automatic size.
   */
  situationBudget(): number {
    if (typeof this.budgetOpt === "number") return this.budgetOpt;
    const st = this.decider?.status;
    let b: number = STATE_CHAR_BUDGET;
    if (st?.device === "wasm") {
      const threads = Math.min(4, Math.max(1, st.threads ?? 1));
      b = 1000 + Math.round(((threads - 1) * 1000) / 3);
    } else if (st && !st.device && st.state !== "ready") b = 1000; // not loaded yet (a deferred situation): the smallest
    return Math.round(b * this.budgetScale);
  }

  /** The current hold budget in ms (policy.holdBudgetMs, "auto" by default). */
  holdBudgetMs(): number {
    // a model that answers in the same task is not what a held subject waits for: the whole budget goes to the action
    // it chose (a late answer waited for, a write let finish)
    return this.holdBudget(!!this.decider?.now);
  }
  private holdBudget(instant: boolean): number {
    if (instant && typeof this.policy.holdBudgetMs !== "number") return HOLD_MAX_MS;
    return holdBudget(this.policy, this.queue.latencies(), this.warmLatency());
  }

  /**
   * The answers of a model that decides in this task (Reflex), read before the subject goes its way: undefined when
   * there is none or it leaves this situation to the queue (an action of the app's own), null when it failed.
   */
  private instantly(built: BuiltSituation, req: EvaluateRequest, seen?: unknown): DecideResult | null | undefined {
    const p = this.decider;
    if (!p?.now || p.status.state !== "ready") return undefined;
    const t = this.clock.now();
    try {
      const s = built.spec;
      const answers = p.now(req, { env: this.env, spec: s, ...(seen !== undefined ? { seen } : {}) });
      return answers ? { answers, latencyMs: this.clock.now() - t, waitMs: 0, cached: false } : undefined;
    } catch (e) {
      this.log("model failed", e);
      return null;
    }
  }

  /** The app's own questions about a situation Reflex has decided: the text model answers them on its own time. */
  private askOwn(built: BuiltSituation, req: EvaluateRequest): Promise<DecideResult | null> | undefined {
    if (!built.standing.length) return undefined;
    const questions: Record<string, Question> = {};
    for (const q of built.standing) if (req.questions[q.id]) questions[q.id] = req.questions[q.id];
    const send = () => this.queue.submit({ ...req, questions, priority: 0 });
    return Promise.resolve(this.decider?.asks?.()).then(send, () => null);
  }

  /**
   * The situation code as a file of its own: for the text model and an app's own decider, and where the Reflex chunk,
   * which brings it along, does not come. One that cannot load leaves the app as it is without GenClass: said once.
   */
  private loadSit(): Promise<void> {
    if (this.sit) return Promise.resolve();
    return (this.sitWait ??= (situationRegistry.loader ?? (() => import("./situation/index.js")))().then(
      (m) => {
        this.sit ??= m.situationCode;
        this.develop();
      },
      (e) => {
        this.dropDeferred();
        this.warnOnce("situation-load", `a part of GenClass could not load (${(e as Error)?.message ?? e}); observing only.`);
        throw e;
      },
    ));
  }
  /** Something needs it soon. Reflex brings it, while it loads. */
  private wantSit(): void {
    if (!this.sit && !(this.decider?.senses && this.decider.status.state === "loading")) this.loadSit().catch(() => undefined);
  }

  /** Side-effect free situation building (apart from caching op.reads). */
  build(spec: SubjectSpec): BuiltSituation {
    return this.sit!.buildSituation(this.env, spec, this.buildOpts());
  }

  /**
   * Whether triggers should even be built: a provider exists and could answer now or once it has loaded. "off" (lazy
   * preload) and "unloaded" (model.unloadAfterIdleMs, OPTIONS-SPEC §4.18) start loading at the first salient
   * situation. Until the model is ready every subject goes its way at once, and what it was is kept to be reported
   * (Deferred). Never "error", "skipped" or "disabled".
   */
  private consultable(): boolean {
    if (this.paused || this.destroyed || !this.decider || this.enabledState !== "on") return false;
    const st = this.decider.status.state;
    return st === "ready" || st === "off" || st === "unloaded" || st === "loading";
  }

  /**
   * Situations of a hidden tab are deferred (OPTIONS-SPEC §5.3) only in observe where its possible tier is in force:
   * their decisions are reported at that tier at most (onDecision), so `detect: "likely"` (or policy.thresholds.report)
   * keeps 0.2.x's skipping.
   */
  private defers(mode: ModeOrOff): boolean {
    return mode === "observe" && this.possibleOn(mode);
  }

  /** A detection that goes to the "detect" event, "report" listeners and a report function: likely, or possible ones when asked for. */
  private loud(d: Decision | undefined): boolean {
    return d?.detection === "likely" || (!!d?.detection && this.detectOpt === "possible");
  }

  trigger(spec: SubjectSpec, ctl: Controller, opts: TriggerOpts): void {
    let passiveRan = false;
    const passive = () => {
      if (passiveRan) return;
      passiveRan = true;
      try {
        ctl.passive();
      } catch (e) {
        this.log("passive action failed", e);
      }
    };
    const subjectOp = subjectOpOf(spec);
    const press = spec.trigger === "press";
    if (!this.consultable() || (this.away && spec.trigger === "failure" && spec.failure.kind === "network")) return passive();
    // the protect()ed function the subject ran inside; scope "functions": nothing else is decided (explicit asks are)
    const fn = this.protectedFnOf(subjectOp ?? this.ambientNoMaterialize());
    if (this.scope === "functions" && fn === undefined && spec.trigger !== "ask") return passive();
    const effMode = this.effectiveMode(subjectOp);
    // a route scope "off": ops there are recorded, never decided
    if (effMode === "off") return passive();
    // hidden tab (OPTIONS-SPEC §5.1): in guard and heal, held subjects are released at once and background
    // situations are not evaluated; in observe (nothing is held) the situation is built now and decided once the tab
    // is visible again (below; `defers`)
    const defers = spec.trigger !== "ask" && this.defers(effMode);
    // (a model that answers in the same task has nothing to wait for: observe decides in a hidden tab too)
    const hidden = this.hidden() && spec.trigger !== "ask" && !(defers && this.decider!.now);
    const state = this.decider!.status.state;
    if (hidden && !defers) {
      if (!opts.hold && state !== "loading") this.sum.s.model.hiddenSkipped++;
      return passive();
    }
    const notReady = state !== "ready";
    const overlapped = spec.trigger === "delivery" && !!(spec.late || spec.can);
    /** Not decided now: the subject goes its way, and the situation is kept as it is. */
    const keep = (built?: BuiltSituation, seen?: unknown, told = false): void =>
      this.defer({
        spec,
        ...(built ? { built } : {}),
        // (what is read now needs nothing kept)
        ...(built && (seen !== undefined || !this.decider!.senses) ? {} : { moment: this.moment(spec) }),
        ctl,
        passive,
        opts,
        subjectOp,
        block: opts.block || blockOf(subjectOp),
        fn,
        ...(seen !== undefined ? { seen } : {}),
        delivery: spec.trigger === "delivery" && !writesAct() ? spec.op : null,
        why: hidden ? "hidden" : "not-ready",
        // (the text model cannot tell a hidden tab's late timers from a slow app: such a one stays a possible one)
        loading: (notReady || !built) && (!hidden || !!this.decider!.senses),
        told,
      });
    /** A delivery that does not wait, where its chain's writes are decided on their own (below). */
    const writesAct = (): boolean => spec.trigger === "delivery" && this.writesCanAct(effMode as Mode) && deliveryDroppable(this.env, spec.matched);
    /** Whether it is one to report later though it cannot be decided now (an uncaught error is reported as the fact it is). */
    const later = (): boolean => spec.trigger !== "ask" && spec.trigger !== "error" && !(spec.trigger === "request" && this.unread.has(spec.op)) && (overlapped || this.triage === "always" || !writesAct());
    const sit = this.sit;
    if (!sit) {
      this.wantSit();
      try {
        if (later() && this.mayMatter(spec)) return keep();
      } catch (e) {
        this.log("keeping a situation failed", e);
      }
      return passive();
    }
    let built: BuiltSituation;
    try {
      // cheap first pass: facts only; the full situation is built only when it will be used
      const facts = sit.computeFacts(this.env, spec);
      const forced = this.standing.some((q) => q.always && q.on.includes(spec.trigger)) || overlapped;
      if (this.triage === "salient" && !forced && facts.every((f) => f.neutral)) return passive();
      built = sit.buildSituation(this.env, spec, this.buildOpts(), facts);
    } catch (e) {
      this.log("situation build failed", e);
      return passive();
    }
    this.lastBuilt[spec.trigger] = built;
    if (!built.salient && !built.forced && !overlapped) return passive();
    // lazy preload, or a reload after an idle unload: the first salient situation starts loading, but not in a hidden
    // tab (hidden time is idle, OPTIONS-SPEC §4.18): the tab becoming visible asks for the model then (wake)
    if (notReady && !hidden) void this.ready;
    // gate steps 1–3: protected, cross-origin or off/observe-scoped subjects are never acted on (nor held)
    const block = opts.block || blockOf(subjectOp);
    this.notOffered(built, block);
    const request = evalRequest(built, opts.priority);
    if (notReady || hidden) {
      try {
        // the situation as it is now, decided once the model is ready and the tab visible (it can only detect)
        const read = this.decider!.read;
        const seen = read?.({ env: this.env, spec });
        // (Reflex decides by what it read; before it can read, telemetry counts what it always counted)
        const told = defers && (!!read || !this.decider!.senses);
        if (!told && hidden) this.sum.s.model.hiddenSkipped++;
        else if (!told && (defers || state !== "loading")) this.tapFailOpen("not-ready", spec.trigger);
        if (told || later()) return keep(built, seen, told);
      } catch (e) {
        this.log("keeping a situation failed", e); // (what the app hands GenClass may throw: CreateOptions.app)
      }
      return passive();
    }
    // Never hold when no non-passive action is permitted for this trigger in this mode (and policy): the subject
    // proceeds at once and the decision is still made in the background, for detection.
    const permitted = block ? [] : permittedActions(this.policy, effMode as Mode, built.actions);
    // holdBudgetMs is a hard ceiling on a subject's total added latency, deferred re-decisions included
    const t0 = this.clock.now();
    const quick = this.instantly(built, request);
    if (press) {
      // over before its listener returns: what is not answered now, the app hears
      if (quick) {
        this.onDecision(built, quick.answers, quick.latencyMs, ctl, passive, { waits: false, covers: false, expired: false, passiveRan: () => passiveRan, hold: false, block, subjectOp, ...(fn !== undefined ? { fn } : {}) });
      } else if (quick === null) this.tapFailOpen("error", spec.trigger);
      return;
    }
    const most = this.holdBudget(quick !== undefined);
    const budget = Math.min(most, opts.heldSince !== undefined ? most - (t0 - opts.heldSince) : Infinity);
    if (opts.hold && opts.heldSince !== undefined && budget <= 0) {
      this.sum.inc(this.sum.s.denied, "limit:hold");
      return passive();
    }
    // Never hold when nothing could be done (policy.actionLimits used up: the gate refuses every action), or when the
    // model is not expected to answer within the hold budget (decide in the background instead: detection, late revert)
    const could = opts.hold && permitted.length > 0;
    const limited = could && this.rate.check(t0, this.subjectKeys(spec)[0]) !== null;
    const waits = could && !limited && !this.paused && (quick !== undefined || this.expectedLatency() <= budget);
    // A delivery that does not wait while its chain's writes can still be discarded or late-reverted by their own
    // decisions (guard, heal: it was not held only because the model would not answer in time): those writes are
    // decided on their own, as before, and the delivery itself only when a question forces it (covering nothing).
    // Not when the limits stopped the hold: the delivery is decided in the background then, as below.
    const apart = !waits && !limited && writesAct();
    if (apart && !built.forced && !overlapped && this.triage !== "always") return passive();
    // Otherwise (observe, no permitted action) it is decided in the background: while that decision is pending, its
    // chain's predicted writes are covered by it (no second, mutation decision about the same writes). Registered
    // before the passive action, which may run the app's listeners (and their writes) synchronously.
    const background = !waits && spec.trigger === "delivery" && !apart ? spec.op : null;
    if (background) this.deliveryPending.add(background);
    if (!waits) passive();
    else this.heldPassives.add(passive);
    let expired = false;
    let budgetTimer: unknown = null;
    if (waits) {
      budgetTimer = this.clock.setTimeout(() => {
        expired = true;
        passive();
      }, budget);
    }
    // deadline for the answer: held subjects need it within the hold budget (a held write may still be reverted
    // shortly after it applied); background decisions within a few seconds. At the deadline the queue moves on
    // (fail-open, the subject released); the answer that arrives later is not thrown away, see `late` below.
    const lateOk = waits && !!ctl.revert;
    const deadline = waits ? t0 + budget + (lateOk ? LATE_REVERT_MS : 0) : t0 + BACKGROUND_DEADLINE_MS;
    // A held subject's controller is stale once the subject was released: its queued decision can only report
    // (see onDecision), so the queue runs it behind fresh ones. A delivery released without waiting is still
    // decided (detection, reports, standing questions) at its own priority; the decision cannot act any more.
    const stale = ctl.stale && (waits || spec.trigger !== "delivery") ? () => !!ctl.stale!() : undefined;
    // A held request's or write's answer that arrives after its deadline (the queue already moved on and released
    // it) is still a decision: recorded, reported ("the decision arrived after the hold budget expired") and a
    // latency sample. Until 0.2.1 it was ignored: the first decision of a page load, 30 ms over a budget sized to
    // the warm-up pass, was lost with its detection, and the queue read as stuck until some other answer arrived.
    // A held delivery released at its budget is not covered: its chain's writes get their own decisions (and late
    // reverts), so its own late answer stays ignored rather than reporting one incident twice.
    const late = waits && spec.trigger !== "delivery"
      ? (res: DecideResult) => {
          try {
            if (this.destroyed || this.clock.now() - t0 > BACKGROUND_DEADLINE_MS) return;
            this.sum.decision(res.latencyMs);
            this.onDecision(built, res.answers, this.clock.now() - t0, ctl, passive, { waits, covers: false, expired: true, passiveRan: () => passiveRan, hold: opts.hold, budget, block, subjectOp, ...(fn !== undefined ? { fn } : {}) });
          } catch (e) {
            this.log("late decision failed", e);
          }
        }
      : undefined;
    if (!waits) request.priority = Math.min(opts.priority, 1);
    const own = quick ? this.askOwn(built, request) : undefined;
    (quick !== undefined ? Promise.resolve(quick) : this.queue.submit(request, deadline, stale, late))
      .then((res) => {
        if (budgetTimer !== null) this.clock.clearTimeout(budgetTimer);
        this.heldPassives.delete(passive);
        if (waits) this.sum.held(this.clock.now() - (opts.heldSince ?? t0));
        try {
          if (this.destroyed) return passive();
          if (!res) {
            this.tapFailOpen("no-answer", spec.trigger);
            return passive();
          }
          this.sum.decision(res.latencyMs);
          this.onDecision(built, res.answers, this.clock.now() - t0, ctl, passive, { waits, covers: background !== null, expired, passiveRan: () => passiveRan, hold: opts.hold, budget, block, subjectOp, ...(fn !== undefined ? { fn } : {}), ...(own ? { own } : {}) });
        } finally {
          // decided (onDecision marked the delivery decided) or dropped (its later writes are decided on their own)
          if (background) this.deliveryPending.delete(background);
        }
      })
      .catch((e) => {
        this.log("decision failed", e);
        if (background) this.deliveryPending.delete(background);
        this.tapFailOpen("error", spec.trigger);
        passive();
      });
  }

  /** Gate steps 1–3 in the situation: `block` stands behind every action. */
  private notOffered(built: BuiltSituation, block: Deferred["block"]): void {
    if (!block) return;
    const no: Record<string, string> = { ...(built.situation.notOffered ?? {}) };
    for (const a of built.actions) if (a.tier !== "passive") no[a.name] = block;
    built.situation.notOffered = no;
  }

  // --------------------------------------------------------------------------------- deferred situations

  /** Before the code that reads situations is here: whether this one could be salient (facts.ts), from what is known at once. */
  private mayMatter(spec: SubjectSpec): boolean {
    if (this.triage === "always") return true;
    if (spec.trigger === "request") return (this.identicalMap.get(spec.req.identity)?.length ?? 0) > 1 || (this.base.stats(spec.req.signature)?.failStreak ?? 0) > 1;
    if (spec.trigger !== "mutation") return true;
    const { m } = spec;
    return this.createsBuf.length > 0 || m.changes.some((c) => !!this.hub.field(c.path)?.log.length) || (!!m.cause && !!this.base.latency(m.cause.name));
  }

  /** What the trace does not keep of this moment (src/situation/past.ts puts the rest back). Before the subject goes its way. */
  private moment(spec: SubjectSpec): Moment {
    const { env } = this;
    const typing = this.lastTyping?.e;
    const m: Moment = {
      spec,
      t: this.clock.now(),
      seq: this.hub.seq,
      next: this.ops.peekNextId,
      event: this.events.last(1)[0]?.seq ?? 0,
      typed: typing && { ...typing, data: { ...typing.data } },
      flying: new Set([...this.ops.inFlight].map((o) => o.id)),
      errors: env.recentErrors(),
      creates: [...this.createsBuf],
      outcomes: [...this.outcomesBuf],
      steady: env.lastConsistent(),
      app: this.appInfo(),
      online: this.online(),
    };
    if ("req" in spec && spec.req) {
      m.cached = env.cached(spec.req.identity);
      m.share = env.canCoalesce(spec.req.identity, spec.op.id);
      m.repeat = env.isRepeat!(spec.req.identity, spec.op.id);
    }
    if (spec.trigger === "mutation") {
      const key = changeKey(spec.m.changes);
      m.again = this.hub.recent.filter((r) => r.key === key);
      m.broken = env.previewInvariants!(spec.m);
    }
    return m;
  }

  /**
   * Keep a situation that could not be decided yet (the model is loading or reloading, or in observe the tab is hidden)
   * to decide it once the model is ready and the tab visible, in order. It is the situation of now (built now, or put
   * back from its moment: injected clock; same inputs, same text), and its subject goes its way at once: the decision
   * can only detect and report. A delivery covers its chain's writes while it waits, as a background delivery decision
   * does. Beyond DEFERRED_MAX the oldest is dropped (first a write that nobody has looked at yet), counted as failOpen
   * "not-ready" (or summary.model.hiddenSkipped for one that waited for the tab).
   */
  private defer(e: Deferred): void {
    // registered before the passive action, which may run the app's listeners (and their writes) synchronously
    if (e.delivery) this.deliveryPending.add(e.delivery);
    e.route = this.currentRoute();
    e.passive();
    const q = this.deferred;
    q.push(e);
    if (q.length > DEFERRED_MAX) this.dropOne(q.splice(Math.max(0, q.findIndex((x) => !x.built && x.spec.trigger === "mutation")), 1)[0]);
    this.wake();
  }

  /**
   * What was kept before the code that reads it was here is read now, as of its moment: what is not salient goes, the
   * rest is a situation like one built at once. From the arrival of that code (loadSit, useSenses).
   */
  private develop(): void {
    const { sit, decider } = this;
    if (!sit || !decider || this.destroyed) return;
    const t0 = this.clock.now();
    for (const e of [...this.deferred]) {
      const m = e.moment;
      if (!m || (e.built && !decider.read)) continue;
      if (this.clock.now() - t0 > DEVELOP_MS) return void this.clock.setTimeout(() => this.develop(), 0);
      try {
        const { env, spec } = sit.past(this.env, m, { base: new Baselines(), parts: new Baselines(), cadence: new Cadence() });
        if (!e.built) {
          const facts = sit.computeFacts(env, spec);
          if (this.triage === "always" || facts.some((f) => !f.neutral) || (spec.trigger === "delivery" && (spec.late || spec.can))) {
            e.built = sit.buildSituation(env, spec, this.buildOpts(), facts);
            this.notOffered(e.built, e.block);
          } else {
            this.forget(e);
            continue;
          }
        }
        if (decider.read) e.seen = decider.read({ env, spec });
        // (Reflex decides by what it read: this one is still needed when it is not here to read it)
        if (decider.read || !decider.senses) e.moment = undefined;
      } catch (x) {
        this.log("situation build failed", x);
        this.forget(e);
      }
    }
    this.wake();
  }

  /**
   * Decide the deferred situations once the model is ready and the tab visible: now, or when `ready` resolves, asking
   * for the model (a lazy or idle-unloaded one loads; never from a hidden tab). From defer, develop, the tab becoming
   * visible and resume(); the model's "ready" status drains them too. Never from trigger(): a fresh situation is not
   * queued behind them (a held one waits at most for the one deferred decision being computed, as for any background one).
   */
  private wake(): void {
    if (!this.sit || !this.deferred.length || this.hidden() || !this.consultable()) return;
    if (this.decider!.status.state === "ready") return this.drainDeferred();
    if (this.deferWait) return;
    this.deferWait = true;
    this.ready.then(
      () => {
        this.deferWait = false;
        this.drainDeferred();
      },
      () => {
        this.deferWait = false;
        this.dropDeferred();
      },
    );
  }

  /** Taken out of the queue. */
  private forget(e: Deferred): void {
    this.deferred = this.deferred.filter((x) => x !== e);
    if (e.delivery) this.deliveryPending.delete(e.delivery);
  }

  private dropOne(e: Deferred): void {
    if (e.delivery) this.deliveryPending.delete(e.delivery);
    if (!e.told) return;
    if (e.why === "hidden") this.sum.s.model.hiddenSkipped++;
    else this.tapFailOpen("not-ready", e.spec.trigger);
  }

  /** The model will not come (error, skipped, disabled) or the runtime is going away: every deferred one is dropped. */
  private dropDeferred(): void {
    for (const e of this.deferred.splice(0)) this.dropOne(e);
  }

  /**
   * Decide the deferred situations, one at a time and oldest first, once the model is ready and the tab visible.
   * Each is a background decision with DEFERRED_DEADLINE_MS from its submission that never acts, whatever the mode is
   * (`detectOnly`). A subject whose effective mode is off by then is dropped, and so is one that waited for the tab
   * where observe's possible tier is not in force any more.
   */
  private drainDeferred(): void {
    if (this.deferring || !this.sit || !this.deferred.length || !this.consultable() || this.hidden() || this.decider?.status.state !== "ready") return;
    // (one whose moment is not read yet: develop comes back here)
    if (!this.deferred[0].built || (this.deferred[0].moment && this.decider.read)) return;
    const e = this.deferred.shift()!;
    const built = e.built!;
    const mode = this.effectiveMode(e.subjectOp);
    // (a model that reads the live trace judges a past situation only by what it read of it)
    if (mode === "off" || (!e.loading && mode !== "observe") || (this.decider.now && e.seen === undefined)) {
      this.dropOne(e);
      return this.drainDeferred();
    }
    if (e.told && mode !== "observe") {
      this.tapFailOpen("not-ready", e.spec.trigger);
      e.told = false;
    }
    this.deferring = true;
    const trig = e.spec.trigger;
    const t1 = this.clock.now();
    const req = evalRequest(built, Math.min(e.opts.priority, 1));
    const quick = this.instantly(built, req, e.seen);
    // (the app's own questions are asked about what telemetry always knew of: never about more than before)
    const own = quick && e.told ? this.askOwn(built, req) : undefined;
    (quick !== undefined ? Promise.resolve(quick) : this.queue.submit(req, t1 + DEFERRED_DEADLINE_MS, e.ctl.stale && trig !== "delivery" ? () => !!e.ctl.stale!() : undefined))
      .then((res) => {
        if (this.destroyed) return;
        if (!res) return e.told && this.tapFailOpen("no-answer", trig);
        this.sum.decision(res.latencyMs, e.told);
        this.onDecision(built, res.answers, this.clock.now() - t1, e.ctl, e.passive, { waits: false, covers: e.delivery !== null, expired: false, passiveRan: () => true, hold: e.opts.hold, block: e.block, subjectOp: e.subjectOp, detectOnly: true, loading: e.loading, told: e.told, fn: e.fn, route: e.route, ...(own ? { own } : {}) });
      })
      .catch((err) => {
        this.log("deferred decision failed", err);
        if (e.told) this.tapFailOpen("error", trig);
      })
      .finally(() => {
        if (e.delivery) this.deliveryPending.delete(e.delivery);
        this.deferring = false;
        if (quick === undefined && mode !== "observe") this.clock.setTimeout(() => this.drainDeferred(), DEFERRED_GAP_MS);
        else this.drainDeferred();
      });
  }

  /**
   * What telemetry and the dashboard hear of a decision ("decide") or a detection ("detect"). About what happened while
   * the model loaded that is what they heard before such moments were kept in every mode: in observe, those it could
   * read at once, as possible ones. The others are the app's own reports until the owner says otherwise. Internal.
   */
  told(d: Decision, heard: "decide" | "detect"): Decision | null {
    const at = this.early.get(d);
    if (at === undefined) return d;
    if (!at || (heard === "detect" && this.detectOpt !== "possible")) return null;
    const { loading: _, ...rest } = d;
    return d.detection ? { ...rest, at, detection: "possible" } : { ...rest, at };
  }

  /** How many decisions `told` kept back. */
  get untold(): number {
    return this.sum.untold;
  }

  /** What a detection says, without the numbers of the one time (operation ids, how long it waited). */
  private sameKey(d: Decision): string {
    return `${d.trigger}|${d.diagnosis}|${d.subject.replace(/#\d+|waiting .*/g, "")}`;
  }

  /**
   * What went wrong again and again while the model loaded is one report: this one was told of already, as clearly as
   * now. What comes once the model is there is always told, as ever: that it goes on, or by then keeps failing, is news.
   */
  private toldBefore(d: Decision): boolean {
    if (!d.loading) return false;
    const key = this.sameKey(d);
    return this.decisionsBuf.some((x) => x !== d && x.detection && (x.detection === "likely" || d.detection === "possible") && Math.abs(x.at - d.at) < SAME_MS && this.sameKey(x) === key);
  }

  private onDecision(
    built: BuiltSituation,
    answers: Record<string, Answer>,
    latencyMs: number,
    ctl: Controller,
    passive: () => void,
    st: {
      waits: boolean;
      covers: boolean;
      expired: boolean;
      passiveRan: () => boolean;
      hold: boolean;
      budget?: number;
      block?: "protected" | "cross-origin" | "scope" | null;
      subjectOp?: OpRec | null;
      fn?: string;
      /** A deferred situation (drainDeferred): gated as observe whatever the mode is, so it never acts. */
      detectOnly?: boolean;
      /**
       * It happened while the model loaded: reported as it would have been then. Without it, one that waited for the
       * tab is reported at the possible tier at most (OPTIONS-SPEC §5.3: timers of a hidden tab are not on time).
       */
      loading?: boolean;
      /** Deferred: whether telemetry hears of it (Deferred.told). */
      told?: boolean;
      /** Its page path at the trigger (Deferred.route). */
      route?: string;
      /** Answers to the app's own questions that come later than the decision (askOwn). */
      own?: Promise<DecideResult | null>;
    },
  ): void {
    const trigger = built.spec.trigger;
    const subjectOp = st.subjectOp ?? subjectOpOf(built.spec);
    const effMode = this.effectiveMode(subjectOp);
    const subjectKey = this.subjectKeys(built.spec)[0];
    const passiveName = PASSIVE[trigger];
    const act = answers.action as ChoiceAnswer | undefined;
    const dg = answers.diagnosis as ChoiceAnswer | undefined;
    const probabilities: Record<string, number> = act?.probabilities ? { ...act.probabilities } : { [passiveName]: 1 };
    const top = act?.choice && built.actions.some((a) => a.name === act.choice) ? act.choice : passiveName;
    const diagnosis = dg?.choice ?? "expected";
    const diagnosisProbabilities: Record<string, number> = dg?.probabilities ? { ...dg.probabilities } : { expected: 1 };
    const diagnosisConfidence = diagnosisProbabilities[diagnosis] ?? dg?.confidence ?? 0;
    const now = this.clock.now();
    /** Nothing but the app's own report: no count that telemetry reads. */
    const apart = st.told === false;
    const offered = built.actions.map((a) => ({ name: a.name, tier: a.tier }));
    const gates = this.withPossible(this.gatesAt(trigger, this.effectiveAggr(subjectOp), effMode), st.detectOnly && !st.loading ? "observe" : effMode);
    // gate steps 1–3: the block at the trigger, or one the subject gained while the decision was made in the background
    const block = st.block || ctl.block?.();
    const gin = {
      actions: offered,
      probabilities,
      top,
      diagnosis,
      mode: (effMode === "off" || st.detectOnly ? "observe" : effMode) as Mode,
      paused: this.paused,
      now,
      thresholds: gates,
      expected: diagnosisProbabilities.expected,
      kind: gates.kind,
      ...(gates.tauGain !== undefined ? { tauGain: gates.tauGain } : {}),
      ...(block ? { block } : {}),
      ...(subjectKey !== undefined ? { subject: subjectKey } : {}),
    };
    const sit = this.sit!; // (it built the situation)
    const g = sit.gate(this.policy, this.rate, gin);
    // shadow (OPTIONS-SPEC §4.6): the same answer through gate steps 1–6 at a higher mode, dry run
    let shadow: Decision["shadow"];
    if (!apart && this.shadowMode && MODE_RANK[this.shadowMode] > MODE_RANK[effMode]) {
      // gin carries the block (trigger() adds an off/observe-scoped subject's "scope" to it)
      const sg = sit.gate(this.policy, this.rate, { ...gin, mode: this.shadowMode });
      const sa = sg.candidate ?? top;
      const stier = built.actions.find((a) => a.name === sa)?.tier ?? "passive";
      if (stier !== "passive" || sg.run) {
        shadow = { action: sa, tier: stier, wouldPass: !!sg.run, ...(sg.reason ? { reason: sg.reason } : {}) };
        this.sum.inc(this.sum.s.shadow, sg.run ? `would-${sa}` : `blocked:${sg.reason ?? "gate"}`);
      }
    }
    if (g.limitKind) this.onLimit(g.limitKind, subjectKey ?? built.situation.subject);
    let reason: string | null = g.reason;
    if (reason && st.loading && effMode !== "observe" && !block) reason = "the model was still loading";
    let run: string | null = g.run;
    let late = false;
    // the subject already went its way (write applied, response delivered, request sent): an action now is late
    const proceeded = ctl.proceeded ? ctl.proceeded(run) : st.hold && (st.expired || st.passiveRan());
    // a delivery decided while held, or decided in the background when it covers its chain's writes (see trigger):
    // its chain's predicted writes are covered by this decision (a held delivery released at its budget is not: its
    // writes are decided on their own)
    if (trigger === "delivery" && (!proceeded || st.covers)) {
      const op = (built.spec as DeliverySpec).op;
      if (op.delivery) op.delivery.decided = true;
    }
    const custom = run ? built.actions.find((a) => a.name === run)?.custom : undefined;
    // a delivery that was already released can only take the passive action (custom actions included)
    if (run && proceeded && (!custom || trigger === "delivery")) {
      const hiddenRelease = this.hiddenReleased.has(passive);
      if (run === "discard" && ctl.revert && ctl.revertable && !hiddenRelease) {
        // late revert: the write already applied; revert exactly that write when nothing depends on it
        const why = ctl.revertable();
        if (why) {
          reason = why;
          run = null;
        } else late = true;
      } else {
        reason = hiddenRelease ? "the tab was hidden" : st.waits ? "the decision arrived after the hold budget expired" : "the subject was not held (decided in the background)";
        run = null;
      }
    }
    if (reason?.startsWith("limit:perMinute") && now - this.rateWarnedAt > 60_000) {
      this.rateWarnedAt = now;
      this.emitReport({ kind: "status", message: `[GenClass] Rate limit reached (${this.policy.actionLimits.perMinute} actions/minute): running passive actions until it clears.` });
    }
    const decisionId = `d${++this.nextDecision}`;
    // onBeforeAction (OPTIONS-SPEC §4.7): the app's synchronous last veto; its time counts against the hold budget
    let hookMs = 0;
    if (run && this.onBeforeAction) {
      const rtier = (built.actions.find((a) => a.name === run)?.tier ?? "guard") as "guard" | "heal";
      const req: ActionRequest = { action: run, tier: rtier, trigger, subject: built.situation.subject, diagnosis, p: probabilities[run] ?? 0, decisionId };
      if (subjectOp?.scope?.route) req.route = subjectOp.scope.route;
      if (subjectOp?.scope?.label) req.label = subjectOp.scope.label;
      const h0 = this.clock.now();
      let veto = false;
      try {
        const r = this.onBeforeAction(req);
        if (r === false) veto = true;
        else if (r !== true && r !== undefined) this.warnOnce("hook-return", "onBeforeAction must return true, false or undefined synchronously; the action proceeds.");
      } catch (e) {
        veto = true;
        this.warn(`onBeforeAction threw (${(e as Error)?.message ?? e}); the action is vetoed.`);
      }
      hookMs = this.clock.now() - h0;
      if (hookMs > 5 && this.clock.now() - this.hookWarnedAt > 60_000) {
        this.hookWarnedAt = this.clock.now();
        this.warn(`onBeforeAction took ${hookMs} ms (keep it under 5 ms: it adds latency to held requests).`);
      }
      if (veto && this.vetoMode === "enforce") {
        run = null;
        reason = "vetoed";
      } else if (veto) reason = "would-veto";
    }
    // the hold budget is a hard ceiling (OPTIONS-SPEC §4.9): a held subject whose answer (plus the hook) came past it
    // is released unchanged, also when the budget timer that releases it has not run yet (a long task, a hidden tab's
    // throttled timers)
    if (run && st.waits && !late && st.budget !== undefined && latencyMs + hookMs > st.budget) {
      run = null;
      reason = "limit:hold";
    }
    if (trigger === "press" && st.told === undefined) this.sum.decision(latencyMs); // (one that is not waited for, and so not counted there)
    if (!run && reason && !apart) this.sum.inc(this.sum.s.denied, reason.startsWith("the model") ? "expected" : reason.split(" ")[0]);
    const action = run ?? top;
    const opt = built.actions.find((a) => a.name === action);
    const tier: Tier = opt?.tier ?? "passive";
    const decision: Decision = {
      id: decisionId,
      trigger,
      subject: built.situation.subject,
      at: st.loading ? built.draft.now : now,
      latencyMs,
      model: this.decider?.status.model ?? this.decider?.status.variant ?? "custom",
      diagnosis,
      diagnosisConfidence,
      diagnosisProbabilities,
      action,
      confidence: probabilities[action] ?? 0,
      probabilities,
      executed: run !== null || tier === "passive",
      facts: built.situation.facts,
      tier,
      ran: run ?? passiveName,
      answers,
      subjectRef: built.subjectRef,
      mass: g.mass,
    };
    if (g.candidate) decision.candidate = g.candidate;
    decision.effectiveMode = effMode;
    if (shadow) decision.shadow = shadow;
    decision.gateKind = gates.kind;
    if (g.threshold !== undefined && g.thresholdTier) {
      if (gates.kind === "gain") {
        decision.margin = g.threshold;
        if (g.gain !== undefined) decision.gain = g.gain;
      } else decision.threshold = g.threshold;
      decision.thresholdSource = gates.source[g.thresholdTier];
    }
    if (reason) decision.reason = reason;
    if (st.fn !== undefined) decision.fn = st.fn;
    if (st.loading) decision.loading = true;
    if (st.loading || apart) this.early.set(decision, apart ? 0 : now);
    // likely (≥ the report gate) or possible (observe's lower tier; one that waited for the tab at most): reporting
    // only, nothing above reads it
    const flip = (built.spec as Partial<DeliverySpec>).late?.flipped ? gates.reportFlip : undefined;
    const dt = detectionTier(diagnosis, diagnosisConfidence, flip === undefined ? gates : { ...gates, report: flip, reportOwn: undefined });
    let detection = dt && st.detectOnly && !st.loading ? "possible" : dt;
    // one press, one report: about the press, or about what it sent if that is the surer finding, or what is done about it
    // (merged was only one of the things it sent: another one may still be a finding)
    const x =
      trigger === "request" && diagnosis === "duplicate" && subjectOp && this.extra.length
        ? this.extra.find((p) => p.ids.has(this.ops.userOf(subjectOp)?.id ?? 0) || p.ids === this.second?.by(subjectOp))
        : undefined;
    if (x) {
      const surer = detection === "likely" && (x.d.detection === "possible" || (!run && !x.d.detection));
      if (surer || run) x.tell?.(false);
      if (surer) x.d = decision;
      else detection = undefined;
    }
    // a request that goes out though the last ones failed: their failure said so, and its own will, should it fail too.
    // A loop that asks without end is one finding, not one a round
    const before = diagnosis === "failing" ? "failure" : diagnosis === "overload" ? trigger : undefined;
    if (trigger === "request" && before && !run && this.decisionsBuf.some((x) => x.trigger === before && (before !== trigger || x.diagnosis === diagnosis) && x.detection === "likely" && now - x.at < SAME_MS && this.opOfDecision(x)?.name === subjectOp?.name)) detection = undefined;
    // observe: a report about a delivered response waits for what the page does with it (CONTRACT §8). A correct page
    // that ignores an old answer and a page that puts it over newer data look the same until the answer is used, and the
    // decision can come before that. Whatever the diagnosis; not when no field it writes can be seen or the page is being
    // left, and only where the possible tier is in force, since that is what a report about an ignored answer becomes.
    // Until then the decision is recorded without a tier; "decide" is fired once, with the final one
    const sp = built.spec as DeliverySpec; // no other spec has a channel
    const wait = detection && !run && sp.channel === "response" && sp.matched.length && this.defers(effMode) && !this.hidden();
    // a request that broke off, or what comes of one (its error, the app asking again), and the page may be on its way
    // out: told when it stays
    const cut = this.brokeOff(trigger === "failure" ? subjectOp : trigger === "error" ? this.beforeError(now)?.after[0] : diagnosis === "failing" ? [...this.broken.values()].pop() : undefined);
    if (cut === null || (this.away && diagnosis === "failing")) detection = undefined;
    if (detection && !wait) decision.detection = detection;
    this.decisionsBuf.push(decision);
    if (this.decisionsBuf.length > DECISIONS_KEPT) this.decisionsBuf.shift();
    const auditAggr = gates.aggressiveness;
    this.pushAudit(() => {
      const ag: NonNullable<AuditEntry["gate"]> = { kind: gates.kind, thresholds: { report: reportAt(gates, diagnosis), guard: gates.guard, heal: gates.heal }, source: { ...gates.source } };
      if (g.candidate) ag.candidate = g.candidate;
      if (gates.kind === "gain") {
        if (g.gain !== undefined) ag.gain = g.gain;
        if (g.threshold !== undefined) ag.margin = g.threshold;
      } else {
        ag.mass = g.mass;
        if (g.threshold !== undefined) ag.threshold = g.threshold;
      }
      return {
        ...this.auditBase("decision", effMode, auditAggr, subjectOp),
        decisionId: decision.id,
        trigger,
        subject: redactUrlText(decision.subject),
        diagnosis,
        diagnosisConfidence,
        proposed: top,
        probabilities: { ...probabilities },
        ran: decision.ran,
        executed: decision.executed,
        tier,
        ...(reason ? { reason } : {}),
        gate: ag,
        held: st.waits,
        ...(st.budget !== undefined ? { holdBudgetMs: st.budget } : {}),
        latencyMs,
        ...(shadow ? { shadow: { ...shadow } } : {}),
      };
    });
    const rec: ExplainRec = {
      decision,
      situationText: this.sit!.stateText(built.situation.state),
      facts: built.situation.facts,
      timeline: built.parts.timeline,
      answers,
      gates,
      held: st.waits,
      budget: built.situation.budget,
      compact: built.situation.compact,
      autoState: this.discoveredWrites(),
    };
    // a report that waits is about the page it was decided on, not the one the user has moved to meanwhile
    rec.route = st.route ?? (wait ? this.currentRoute() : undefined);
    this.explainMap.set(decision.id, rec);
    // (one that acted is there twice)
    while (this.explainMap.size > DECISIONS_KEPT * 2) this.explainMap.delete(this.explainMap.keys().next().value!);
    this.events.push(now, "decision", trigger, { data: { id: decision.id, diagnosis, action, executed: decision.executed } });
    if (this.debug) this.log(`decision ${decision.id}`, decision);
    const report = () => this.emitReport({ kind: "detect", message: sit.detectionLine(decision), decision });
    const shadowed = () => {
      if (!shadow) return;
      this.fire("shadow", { decisionId: decision.id, ...shadow });
      if (this.debug) this.log(`shadow ${this.shadowMode}: ${shadow.wouldPass ? `would run ${shadow.action}` : `would not act (${shadow.reason ?? "gate"})`}`);
    };
    // a possible one only with detect: "possible" asked for (the devtools and telemetry read Decision.detection on "decide")
    const detected = () => {
      if (this.loud(decision)) this.fire("detect", decision);
    };
    const announce = () => {
      this.fire("decide", decision);
      shadowed();
      detected();
    };
    // a second press that the app hears: whether it is a finding is known once what it sends was judged (`extra`)
    const press2 = !run && detection && built.spec.trigger === "press" ? built.spec.press2 : null;
    if (press2) shadowed();
    else if (wait)
      this.lookAtAnswer(sp, (ignored) => {
        decision.detection = ignored ? "possible" : detection!;
        if (ignored) decision.wroteNothing = true;
        announce();
        report();
      });
    else if (cut)
      this.whenStaying(cut, (stays) => {
        if (!stays) return void delete decision.detection;
        announce();
        if (!run && detection) report();
      });
    else announce();
    // standing questions
    const tell = (all: Record<string, Answer>) => {
      for (const q of built.standing) {
        const a = all[q.id];
        if (a && q.onAnswer) {
          try {
            q.onAnswer(a, { decision, situation: built.draft, runtime: this });
          } catch (e) {
            this.log(`standing question ${q.id} failed`, e);
          }
        }
      }
    };
    if (!apart) tell(answers);
    if (st.own) void st.own.then((r) => r && !this.destroyed && tell(r.answers));
    if (!run) {
      passive();
      if (!press2) return void (detection && !wait && !cut && report());
      const x: RuntimeImpl["extra"][number] = {
        ids: press2.ids,
        d: decision,
        tell: (found = true) => {
          x.tell = null;
          if (!found) delete decision.detection;
          this.fire("decide", decision);
          if (found) detected(), report();
        },
      };
      this.extra.push(x);
      this.extra.at(-1 - PRESSES_UNTOLD)?.tell?.();
      if (this.extra.length > PRESSES_KEPT) this.extra.shift();
      this.clock.setTimeout(() => !this.destroyed && x.tell?.(), PRESS_REPORT_MS);
      return;
    }
    // execute the non-passive action
    this.rate.take(now, subjectKey);
    this.breakerImpl?.action(decision.id, this.subjectKeys(built.spec), built.spec.trigger === "delivery");
    const def = opt?.custom;
    const finish = (eff: ActionEffect | null, err?: unknown) => {
      const record: ActionRecord = {
        id: `a${++this.nextAction}`,
        decisionId: decision.id,
        action,
        tier,
        trigger,
        subject: decision.subject,
        at: this.clock.now(),
        ok: !err,
        changed: eff?.changed ?? (err ? `Tried to ${action} ${decision.subject} but it failed; the passive action ran instead.` : `Ran ${action}.`),
      };
      if (err) record.error = err instanceof Error ? err.message : String(err);
      if (late) record.late = true;
      eff?.onRecord?.(record);
      if (eff?.undo) {
        const undo = eff.undo;
        let undone = false;
        record.undo = () => {
          if (undone) return;
          undone = true;
          this.runAsGenClass("undo", () => undo());
          this.events.push(this.clock.now(), "action", "undo", { data: { text: `undid ${action} (${record.id})`, id: record.id } });
          this.emitReport({ kind: "undo", message: `[GenClass] Undid ${action} (${record.id}).`, decision, action: record }, subjectOp);
          const byRuntime = this.internalUndo;
          this.pushAudit(() => ({ ...this.auditBase("undo", this.effectiveMode(subjectOp), auditAggr, subjectOp), decisionId: decision.id, actionId: record.id, trigger, subject: redactUrlText(record.subject), ran: action, tier, byRuntime }));
          // an undo by the app or the user is a signal for the breaker (not rt.disable({ undo: true }))
          if (!this.internalUndo) this.breakerImpl?.undo(decision.id);
        };
      }
      this.pushAudit(() => ({
        ...this.auditBase("action", effMode, auditAggr, subjectOp),
        decisionId: decision.id,
        actionId: record.id,
        trigger,
        subject: redactUrlText(record.subject),
        ran: action,
        tier,
        ok: record.ok,
        ...(record.error ? { error: redactUrlText(record.error) } : {}),
        changed: redactUrlText(record.changed),
        undoable: !!record.undo,
        ...(record.late ? { late: true } : {}),
        ...(record.dropped ? { dropped: [...record.dropped] } : {}),
      }));
      this.actionsBuf.push(record);
      if (this.actionsBuf.length > DECISIONS_KEPT) this.actionsBuf.shift();
      rec.action = record;
      this.explainMap.set(record.id, rec);
      this.events.push(record.at, "action", action, { data: { text: record.changed, id: record.id, decision: decision.id, ok: record.ok } });
      const tell = () => {
        this.fire("act", record);
        this.emitReport({ kind: "intervene", message: sit.interventionLine(decision, record), decision, action: record });
      };
      if (cut) this.whenStaying(cut, (stays) => stays && tell());
      else tell();
    };
    try {
      let r: ActionEffect | Promise<ActionEffect>;
      if (late) r = ctl.revert!();
      else if (def) r = this.runCustom(def, decision, built, ctl);
      else r = ctl.run(action);
      if (trigger === "press") return finish(r as ActionEffect);
      Promise.resolve(r).then(
        (eff) => (eff.when ? void eff.when.then(() => finish(eff)) : finish(eff)),
        (e) => {
          passive();
          finish(null, e);
        },
      );
    } catch (e) {
      passive();
      finish(null, e);
    }
  }

  /** The request whose network error it is about, for that may be the page being left; null: it was. */
  private brokeOff(op: OpRec | null | undefined): OpRec | null | undefined {
    const cut = op?.code === "network" ? op : undefined;
    return op && op.start <= this.left && (cut || op.end! >= this.left) ? null : cut;
  }

  /** What a network error led to is told when the page stays (BROKEN_MS), in its order. */
  private whenStaying(op: OpRec, tell: (stays: boolean) => void): void {
    const since = op.end! - this.going;
    const wait = (since >= 0 && since < BROKEN_MS ? this.going + LEAVE_MS : op.errorText === "Load failed" ? op.end! + BROKEN_MS : 0) - this.clock.now();
    if (this.away) return tell(false);
    const told = (stays: boolean) => {
      this.clock.clearTimeout(timer);
      if (!this.broken.delete(told)) return;
      try {
        tell(stays);
      } catch {
        /* a console that throws must not reach the app, or stop destroy() */
      }
    };
    this.broken.set(told, op);
    const timer = this.clock.setTimeout(() => told(true), wait);
  }

  // ------------------------------------------------------------------------- what the page did with an answer

  /**
   * Make a report about a delivered response once its causal chain wrote state, or the page was seen to show it in
   * place of the newer one (late.ts looks within 120 ms, and says so in a question of its own); at the latest
   * ANSWER_WAIT_MS after the body was read (twice that when a request the chain started was answered meanwhile), or when
   * the page is left. It is then told that the page ignored the answer (`ignored`), but only where that is known: the
   * body was read, no request of its chain is still on its way, and since the answer came none of the fields it writes
   * was written by nothing known, by a request sent together with it (Promise.all), or with the value it carried (through
   * a throttle or a queue that something else started).
   */
  private lookAtAnswer({ op, matched, content, late }: DeliverySpec, report: (ignored: unknown) => void): void {
    const d = op.delivery!;
    let timer: unknown;
    const look = (now?: boolean) => {
      this.clock.clearTimeout(timer);
      const open = !now && !d.wrote && !late?.flipped;
      const left = (d.readAt ?? d.at) + ANSWER_WAIT_MS * (d.more ? 2 : 1) - this.clock.now();
      if (open && left > 0) timer = this.clock.setTimeout(look, left);
      else if (this.answers.delete(look)) {
        const ignored =
          open &&
          d.readAt &&
          ![...this.ops.inFlight].some((o) => this.ops.isAncestorOrSelf(op, o)) &&
          !matched.some(
            (p) =>
              this.hub.get(p.split(".")[0])?.unknownAt! >= d.at ||
              this.hub
                .field(p)
                ?.hist.some(
                  (h) =>
                    h.t >= d.at &&
                    (fanOutSibling(op, this.ops.get(h.writer)) || content?.cmps.some((c) => c.path === p && vhash(c.incoming) === vhash(h.after))),
                ),
          );
        // a write that comes later still is decided on its own (covered)
        if (ignored) d.known = false;
        try {
          report(ignored);
        } catch {
          /* a console that throws must not reach the app, or stop destroy() */
        }
      }
    };
    this.answers.add(look);
    look();
  }

  private runCustom(def: ActionDef, decision: Decision, built: BuiltSituation, ctl: Controller): Promise<ActionEffect> {
    let changed = "";
    let undo: (() => void) | undefined;
    let tookOver = false;
    const ctx: ActionContext = {
      trigger: built.spec.trigger,
      decision,
      situation: built.draft,
      runtime: this,
      builtin: async (name: string) => {
        const b = BUILTIN_ACTIONS[name];
        if (!b || !built.actions.some((a) => a.name === name)) return false;
        if (name === PASSIVE[built.spec.trigger]) {
          ctl.passive();
          tookOver = true;
          return true;
        }
        // the same policy as the model's own choices: mode tier, deny/allow, rate limit; and the subject must not
        // have proceeded already (a write that applied cannot be discarded by a custom action)
        const sop = subjectOpOf(built.spec);
        const em = this.effectiveMode(sop);
        if (this.paused || em === "off" || blockOf(sop) || restriction(this.policy, em as Mode, { name, tier: b.tier }) !== null) return false;
        if (ctl.proceeded?.()) return false;
        const t = this.clock.now();
        const key = this.subjectKeys(built.spec)[0];
        if (this.rate.check(t, key)) return false;
        this.rate.take(t, key);
        const eff = await ctl.run(name);
        tookOver = true;
        if (!changed) changed = eff.changed;
        if (eff.undo && !undo) undo = eff.undo;
        return true;
      },
      describe: (c: string) => {
        changed = c;
      },
      onUndo: (fn: () => void) => {
        undo = fn;
      },
    };
    return Promise.resolve()
      .then(() => this.runAsGenClass(def.name, () => def.run(ctx)))
      .then(() => {
        if (!tookOver) ctl.passive();
        const eff: ActionEffect = { changed: changed || `Ran the custom action ${def.name}.` };
        if (undo) eff.undo = undo;
        return eff;
      });
  }

  /** Evidence about overlapping requests, and the actions on them: set by the Reflex chunk (src/reflex/late.ts). */
  private late: Late | null = null;
  /** The other senses of the chunk: src/reflex/{press,second,writes}.ts. */
  private press: Press | null = null;
  private second: Second | null = null;
  private visit: Visit | null = null;
  /**
   * The last presses that were one too many, and that the app heard: their user ops, the decision that says so, and, until
   * that is out, what tells everybody who counts of it: as a finding, or not (false: what it sent is the finding, or was merged).
   */
  private extra: { ids: Set<number>; d: Decision; tell: ((found?: boolean) => void) | null }[] = [];
  private tellPresses(): void {
    for (const x of this.extra) x.tell?.();
  }
  private writes: Writes | null = null;

  /** The Reflex chunk could not load (blocked, offline, an old deploy): say why once; the text model takes over. */
  modelFallback(e: unknown, s: ModelStatus): void {
    this.warnOnce("reflex-load", `GenClass 1 could not load (${(e as Error)?.message ?? e}); using the text model.`);
    // the text model cannot read what the senses know
    for (const x of [this.late, this.press, this.second, this.writes]) x?.off();
    this.late = this.press = this.second = this.writes = null;
    this.asked = [];
    this.wantSit();
    if (s.state === "skipped") this.sayWhy(s);
  }

  /** Reflex decides, but the text model that the app's own questions need cannot come: said once. */
  textGone(s: ModelStatus): void {
    if (this.warned.has("text")) return;
    this.warned.add("text");
    this.sayWhy(s, true);
  }

  useSenses(s: Senses): void {
    this.sit ??= s.situation;
    this.useLate(s.Late);
    const h = this.senseHost();
    this.press ??= new s.Press(h);
    this.writes ??= new s.Writes(h);
    this.second ??= new s.Second(h);
    if (this.vis && !this.visit) {
      const v = (this.visit = new s.Visit(h, this, this.vis.o));
      this.addTeardown(() => v.off());
    }
    for (const x of [this.press, this.second, this.writes]) this.addTeardown(() => x.off());
    this.develop();
  }

  useLate(L: new (h: LateHost) => Late): void {
    if (!this.late) (this.late = new L(this.senseHost())).before(this.asked.splice(0));
    this.addTeardown(this.late.off);
  }

  private senseHost(): SenseHost {
    return {
      trigger: (spec, ctl) => this.trigger(spec, ctl, { hold: false, priority: 1 }),
      resync: (stores) => this.resync(stores),
      user: () => this.ctx.user,
      held: (ms) => this.sum.held(ms),
      sent: (x) => this.visit?.sent(x),
      failed: (op, answer) => this.visit?.failed(op, answer),
      says: (op) => this.writes?.says(op),
      env: this.env,
      clock: this.clock,
      global: this.global,
      keep: {
        persist: this.learnOpts?.persist ?? (testDom(this.global) ? false : "session"),
        key: `${this.learnKey}:late`,
        version: `${RUNTIME_VERSION} ${this.learnVersion ?? ""}`,
        // (writes of the runtime itself are not the app's)
        own: (kind, f) => {
          this.selfStorage = true;
          try {
            return f(this.storage(kind));
          } finally {
            this.selfStorage = false;
          }
        },
      },
    };
  }

  /** Run fn inside a GenClass op: its writes and requests are never gated. */
  runAsGenClass<T>(name: string, fn: () => T): T {
    const op = this.startOp("genclass", name, { cause: null, instant: true });
    return this.ctx.run(op, fn);
  }

  // ------------------------------------------------------------------------------------------ mutations

  /** The controller of a write: discard/defer while held, late revert once applied. */
  private mutationController(m: MutationRec, settle: ((v: Verdict) => void) | null): Controller {
    const superseded = (): boolean => {
      if (m.outcome === "discarded") return true;
      if (m.outcome !== "applied" || !m.applied) return false;
      for (const c of m.applied) {
        const f = this.hub.field(c.path);
        const last = f?.log[f.log.length - 1];
        if (!last || last.mutation !== m.id) return true;
      }
      return false;
    };
    return {
      passive: () => settle?.("apply"),
      proceeded: () => m.state === "done",
      stale: superseded,
      run: (action) => {
        if (!settle) throw new Error("the write was not held");
        if (action === "discard") {
          settle("discard");
          const paths = m.changes.map((c) => c.path).join(", ");
          const s = this.hub.get(m.store);
          return {
            changed: `Dropped the write to ${paths}${m.cause ? ` from ${opLabel(m.cause)}` : ""}; ${m.store} stays at version ${s?.version ?? 0}.`,
            undo: () => {
              const st = this.hub.get(m.store);
              if (st) this.hub.commit(st, { ...m, userSync: false, genclass: true, state: "resolved" }, false);
            },
          };
        }
        if (action === "defer") {
          settle("defer");
          return { changed: `Held the write to ${m.changes.map((c) => c.path).join(", ")} until the related in-flight operations finish, to decide again.` };
        }
        throw new Error(`unsupported action ${action}`);
      },
      revertable: () => {
        if (m.appliedAt === undefined) return "the write has not applied yet";
        const age = this.clock.now() - m.appliedAt;
        if (age > LATE_REVERT_MS) return `too late to revert: decided ${secs(age)} after the write applied`;
        const why = this.hub.revertable(m);
        return why ?? (this.steps(m).own.size === m.applied!.length ? "the write only keeps the app's own count" : null);
      },
      revert: () => {
        const age = this.clock.now() - (m.appliedAt ?? this.clock.now());
        const stay = this.steps(m).own;
        const changes = this.runAsGenClass("revert", () => this.hub.revert(m, this.ctx.op(), stay));
        if (!changes) throw new Error("the write could not be reverted");
        const paths = (m.applied ?? []).map((c) => c.path).filter((p) => !stay.has(p));
        const shown = paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");
        const back = changes
          .slice(0, 2)
          .map((c) => `${c.path} is back to ${this.hub.describeValue(c.path, c.after)}`)
          .join("; ");
        return {
          changed: `Reverted the write to ${shown}${m.cause ? ` from ${opLabel(m.cause)}` : ""} (decided ${secs(age)} after it applied)${back ? `; ${back}` : ""}.`,
          undo: () => {
            this.hub.reapply(m, this.ctx.op(), stay);
          },
        };
      },
    };
  }

  /** policy.holdWrites (opt-in): a salient write waits for the model (never reordering the store's writes). */
  private gateMutation(m: MutationRec): { held?: Promise<Verdict> } {
    if (!this.consultable() || this.covered(m) || this.onlySteps(m)) return {};
    let resolveV!: (v: Verdict) => void;
    const held = new Promise<Verdict>((r) => (resolveV = r));
    let sync = true;
    let syncVerdict: Verdict | null = null;
    const settle = (v: Verdict) => {
      if (sync) syncVerdict = v;
      resolveV(v);
    };
    // holdBudgetMs is a ceiling on the write's total added latency: a deferred write's re-decisions share its budget
    m.heldSince ??= this.clock.now();
    this.trigger({ trigger: "mutation", m }, this.mutationController(m, settle), { hold: true, priority: 2, ...(m.defers > 0 ? { heldSince: m.heldSince } : {}) });
    sync = false;
    if (syncVerdict === "apply") return {};
    if (syncVerdict) return { held: Promise.resolve(syncVerdict) };
    return { held };
  }

  /** Default (no store holds): a write about to apply is triaged now and decided in the background. */
  private observeWrite(m: MutationRec): void {
    if (!this.consultable() || m.genclass || this.covered(m) || this.onlySteps(m)) return;
    this.trigger({ trigger: "mutation", m }, this.mutationController(m, null), { hold: false, priority: 1 });
  }

  /**
   * The write's causal chain went through the delivery gate, which predicted these fields and decided in time (or
   * is deciding in the background: the delivery did not wait for its decision).
   */
  private covered(m: MutationRec): boolean {
    if (this.triage === "always") return false; // every trigger is asked
    let op: OpRec | undefined = m.cause ?? undefined;
    for (let n = 0; op && n < 16; n++) {
      // its answer was dropped: `dropFilter` looked at each of these writes, and what it let through is meant to stay
      if (op.discardMark && op.discardMark.until >= this.clock.now()) return true;
      const d = op.delivery;
      if (d) {
        if (!d.known) return false;
        const all = m.changes.every((c) => d.patterns.has(c.path) || d.patterns.has(normalizeFieldPath(c.path)));
        return all && (!d.salient || d.decided || this.deliveryPending.has(op));
      }
      op = this.ops.get(op.cause);
    }
    return false;
  }

  /** What it writes over newer data takes nothing of that away (its own rows, a count, a word in a history): nothing to ask. */
  private onlySteps(m: MutationRec): boolean {
    if (this.triage === "always") return false;
    const { over, own } = this.steps(m, m.changes);
    return over > 0 && own.size === over;
  }

  /**
   * Expected time for a new decision: the usual provider latency for it and every decision queued ahead of it, plus
   * the one being computed (at least as long as it has already taken). Infinite while the provider is not answering
   * (its last evaluation timed out): holding would only add latency.
   */
  /**
   * The model's latency before any real decision: the second, warm warm-up pass (the first is cold on every device:
   * WebGPU compiles its pipelines and would read as seconds; on WASM its per-token cost was 4-7x a real decision's,
   * which kept the first salient request after load from being held on CPUs a little slower than the train VM's),
   * else the warm-up pass itself. The warm pass is a small situation, so its time alone under-states a real decision by about 2.5× (61 ms
   * vs 172 ms on genclass.dev); a budget derived from it expired before the first answer, which was then dropped
   * unseen. Scale it by the per-token cost to a typical situation when the host reports one.
   */
  private warmLatency(): number {
    return typicalLatency(this.decider?.status);
  }

  private expectedLatency(): number {
    if (this.queue.stuck) return Infinity;
    const lat = this.queue.latencies();
    let base: number;
    if (lat.length) {
      const a = [...lat].sort((x, y) => x - y);
      base = a[Math.floor((a.length - 1) / 2)];
    } else base = this.warmLatency();
    const current = this.queue.computing ? Math.max(base, this.clock.now() - this.queue.computingSince) : 0;
    return base * (1 + this.queue.waiting) + current;
  }

  // ----------------------------------------------------------------------------------------------- delivery

  /**
   * The delivery gate: a response (or push message) for op X is about to reach the app. Salient when a field X's
   * signature writes has newer data or a pending local change; then the delivery waits for the model (only extra
   * latency). discard: deliver, but drop the writes X's chain makes over newer data; defer: wait for the related
   * in-flight operations, then decide again (twice at most).
   *
   * When no hold is possible (observe mode, no permitted action, the model not ready or not expected to answer within
   * the hold budget), the delivery is released synchronously, before any body read: the app gets it exactly as
   * without GenClass. The content analysis and the decision follow in the background (detection, reports, standing
   * questions), still on the state the delivery was released into: a body already in memory (`bodyNow`: XHR,
   * WebSocket, EventSource) is analyzed right away, before the app's listeners run; a body still being read (fetch)
   * is not waited for past the first write of the delivery's chain (decided without it then). In guard or heal mode
   * (the model too slow to hold for), the chain's writes keep their own decisions (late revert) instead: see trigger().
   */
  runDelivery(
    o: {
      op: OpRec;
      channel: "response" | "websocket" | "eventsource";
      req?: ReqMeta;
      status?: number;
      message?: { path: string; summary: string };
      queuedAhead?: number;
      body?: () => Promise<unknown>;
      /** The same body, synchronously, when it is already in memory. */
      bodyNow?: () => unknown;
      h?: LateHandle;
      /** Set here (a push message): release it now, unchanged (MessageDelivery). */
      letGo?: () => void;
    },
    release: () => void,
    defers = 0,
    heldSince?: number,
  ): void {
    let released = false;
    let late: LateInfo | null = null;
    const rel = () => {
      if (released) return;
      released = true;
      if (o.h) this.late?.delivered(o.h, late);
      release();
    };
    const op = o.op;
    // protected / ignored-scope / off-scope subjects pass at once: no body read, no hold, zero added latency
    if (!this.consultable() || op.genclass || op.scope?.protected || op.scope?.mode === "off") return rel();
    // scope "functions": deliveries outside protect()ed functions are only observed
    if (this.scope === "functions" && this.protectedFnOf(op) === undefined) return rel();
    const since = heldSince ?? this.clock.now();
    const now = this.clock.now();
    const predicted = predictedWrites(this.env, op);
    const matched = matchFields(this.env, predicted.patterns);
    const conflicts = conflictsOn(this.env, op, matched, now);
    // salience (situation v2): newer data that is already applied (a newer request of the same signature still in
    // flight makes newer-data conflicts neutral, see conflicts.ts); a pending local change or text the user typed
    // only when the body shows the response would overwrite it (put back the older value / replace the text)
    // Triage: a newer-data conflict whose writer is a fan-out sibling (a request started by the same operation at the
    // same moment: one timer tick or user action fetching several items) is not salient. Siblings are concurrent peers
    // of one intent, so their completion order is arbitrary rather than older vs newer (a status board polling six
    // services that each also write a shared `updatedAt` made every round look stale). Only salience changes: when the
    // delivery is decided for another reason, its situation still lists every conflict.
    const newer = conflicts.filter((c) => c.kind === "newer" && !fanOutSibling(op, c.writer));
    const pending = conflicts.filter((c) => c.kind === "pending");
    op.delivery = { patterns: new Set(predicted.patterns), known: predicted.source !== "unknown", salient: newer.length > 0, decided: false, at: now };
    const spec: DeliverySpec = { trigger: "delivery", op, channel: o.channel, predicted, matched, conflicts, defers, queuedAhead: o.queuedAhead ?? 0 };
    if (o.req) spec.req = o.req;
    if (o.status !== undefined) spec.status = o.status;
    if (o.message) spec.message = o.message;
    late = (o.h && this.late?.look(o.h)) || null;
    if (late) {
      spec.late = late;
      spec.can = late.can;
      // it did damage after all: a question of its own, about what was delivered
      const l = late;
      l.tell = () =>
        this.trigger(spec, { passive: () => undefined, proceeded: () => false, run: () => this.runAsGenClass("again", () => this.late!.again(l)) }, { hold: true, priority: 2 });
    }
    const what = () => (o.channel === "response" ? `the response to ${opLabel(op)}` : `message ${opLabel(op)}`);
    /**
     * Delivered over newer data (or a pending local change) without a decision to drop it: its chain's writes to
     * those fields are marked as possibly stale (F9).
     */
    const markOverNewer = () => {
      if (!conflicts.length || !op.delivery?.salient) return;
      const c0 = conflicts[0];
      op.delivery.overNewer = { paths: new Set(conflicts.map((c) => c.path)), by: c0.writer ? opLabel(c0.writer) : "a newer operation", kind: c0.kind };
    };
    const ctl: Controller = {
      passive: () => {
        if (!released) markOverNewer();
        rel();
      },
      proceeded: () => released,
      stale: () => released,
      run: (action) => {
        if (released) throw new Error("already delivered");
        if (action === "discard" && late?.newer && !(conflicts.length && deliveryDroppable(this.env, conflicts.map((c) => c.path)))) {
          released = true;
          return this.late!.act(late!).catch((e) => {
            released = false; // the app was not answered: it gets the response as it came
            throw e;
          });
        }
        if (action === "discard") {
          const protect = new Set(conflicts.map((c) => c.path));
          const mark: NonNullable<OpRec["discardMark"]> = { protect, until: this.clock.now() + DISCARD_MARK_MS, body: spec.body, dropped: [] };
          op.discardMark = mark;
          this.marked.push(mark);
          if (this.marked.length > 8) delete this.marked.shift()!.body;
          const did = (paths: string[]) => `Delivered ${what()} and dropped the state changes it makes over newer data${paths.length ? ` (${paths.slice(0, 3).join(", ")})` : ""}.`;
          const eff: ActionEffect = {
            changed: did([...protect]),
            // (an app that passes over a late answer by itself writes nothing: then nothing was done)
            when: new Promise((f) => {
              mark.onDrop = (paths) => {
                eff.changed = did(paths);
                f();
              };
            }),
            onRecord: (r) => {
              r.dropped = [...new Set(mark.dropped.map((d) => d.path))];
              mark.onDrop = (paths) => r.dropped!.push(...paths.filter((p) => !r.dropped!.includes(p)));
            },
            undo: () => {
              mark.until = 0;
              const values = new Map<string, { value: unknown; removed: boolean }>();
              for (const d of mark.dropped) values.set(d.path, { value: d.after, removed: d.removed });
              if (values.size) this.hub.restoreFields(values, this.ctx.op());
            },
          };
          rel();
          return eff;
        }
        if (action === "defer") {
          // its own timeout could run out while it waits, and turn an answer that is here into an error
          if (o.h?.abortable) {
            rel();
            return { changed: `Delivered ${what()} at once.` };
          }
          const related = relatedInFlight(this.env, op, matched);
          const t0 = this.clock.now();
          // (one that `late.run` holds is known there already)
          if (o.h && (!late || conflicts.length || typed.length || always)) this.late?.waits(op, rel);
          // the wait is part of the hold: it never exceeds what is left of the hold budget
          const remaining = Math.max(0, this.holdBudgetMs() - (t0 - since));
          const wait = this.waitOps(related, remaining);
          // (turned off or the tab hidden meanwhile, it goes at once; `late` knows of an answer)
          if (!o.h || !this.late) {
            this.heldPassives.add(rel);
            void wait.then(() => this.heldPassives.delete(rel));
          }
          const left = () => Math.max(0, this.holdBudgetMs() - (this.clock.now() - since));
          return (late ? wait.then(() => this.late!.handled(related, Math.min(60, left()))) : wait).then(() => {
            if (released) return { changed: `Held ${what()} for ${secs(this.clock.now() - t0)}, then delivered it.` };
            if (this.clock.now() - since >= this.holdBudgetMs()) {
              this.sum.inc(this.sum.s.denied, "limit:hold");
              rel();
            } else this.runDelivery(o, release, defers + 1, since);
            return { changed: `Held ${what()} for ${secs(this.clock.now() - t0)} until ${plural(related.length, "related operation")} finished, then decided again.` };
          });
        }
        throw new Error(`unsupported action ${action}`);
      },
    };
    o.letGo = ctl.passive;
    // text fields the user typed into after this op started: salient only if the body would replace that text (F2)
    const typed = matched.filter((p) => typeof this.hub.valueAt(p) === "string" && this.hub.writesSince(p, op.startSeq).some((h) => h.user && !this.inChainOf(op, h.writer) && holdsTyped(this.ops.get(h.root), h.after)));
    const always = this.triage === "always" || this.standing.some((q) => q.always && q.on.includes("delivery"));
    /** While held, a wait for the body is bounded by what is left of the hold budget too. */
    const bodyWait = () => Math.min(BODY_WAIT_MS, Math.max(0, this.holdBudgetMs() - (this.clock.now() - since)));
    if (!conflicts.length && !typed.length && !always) {
      if (!late) return rel();
      // nothing GenClass can see of the state conflicts, but requests of the same resource overlap (src/reflex/late.ts)
      return this.late!.run(late, rel, this.deliveryHoldable(op, matched, defers, since, late), bodyWait(), o.body, (hold) =>
        this.trigger(spec, ctl, { hold, priority: 2, heldSince: since }),
      );
    }
    // No hold is possible: deliver now, before any body read; analyze and decide in the background (see above)
    const background = !this.deliveryHoldable(op, matched, defers, since, late);
    if (background) rel();
    /** Decide without (more) content: newer applied data is salient; pending changes and typed text need the body. */
    const settle = (salient: boolean) => {
      if (late) late.read = true;
      if (op.delivery) op.delivery.salient = salient;
      if (background) {
        // already delivered: the passive action, then the decision for detection only (it cannot act)
        markOverNewer();
        if (salient || always) this.trigger(spec, ctl, { hold: false, priority: 2 });
        return;
      }
      // (what GenClass sees of the state says nothing against it, but the page may: late.ts)
      if (!salient && !always) return rel();
      if (released) return;
      // holdBudgetMs is a ceiling on the delivery's total added latency: the wait for its body above counts against it.
      // Nothing left of it: deliver now and decide in the background (detection), like a delivery that cannot be held
      if (defers === 0 && this.holdBudgetMs() - (this.clock.now() - since) <= 0) {
        markOverNewer();
        rel();
        this.trigger(spec, ctl, { hold: false, priority: 2 });
        return;
      }
      this.trigger(spec, ctl, { hold: true, priority: 2, heldSince: since });
    };
    if (!o.body) return settle(newer.length > 0);
    let done = false;
    let timer: unknown = null;
    const finish = (body: unknown) => {
      if (body !== undefined) op.delivery!.readAt = this.clock.now(); // also a body that came too late to be decided with
      if (done) return;
      done = true;
      if (timer !== null) this.clock.clearTimeout(timer);
      if (background) this.deliveryAnalysis.delete(op);
      if (body === undefined || this.destroyed) return settle(newer.length > 0);
      try {
        spec.body = body;
        this.weighed.push({ op, body });
        if (this.weighed.length > 8) this.weighed.shift();
        spec.content = analyzeBody(this.env, op, body, matched);
        const by = new Map(spec.content.cmps.map((c) => [c.path, c]));
        // newer data: unless the response already equals it (F3); not located → assume it would change it
        const liveNewer = newer.filter((c) => !by.get(c.path)?.same);
        // a pending local change: only when the response puts back the value the user's change replaced (F1)
        const livePending = pending.filter((c) => {
          const cmp = by.get(c.path);
          if (!cmp || cmp.same || !c.writer) return false;
          const hist = this.hub.field(c.path)?.hist ?? [];
          let h: (typeof hist)[number] | undefined;
          for (let i = hist.length - 1; i >= 0 && !h; i--) if (hist[i].root === c.writer.id) h = hist[i];
          return !!h && vhash(h.before) === vhash(cmp.incoming);
        });
        // text typed since the request started: only when the response would replace it (F2)
        const liveTyped = typed.filter((p) => by.has(p) && !by.get(p)!.same);
        const salient = liveNewer.length > 0 || livePending.length > 0 || liveTyped.length > 0;
        if (!salient && conflicts.length && conflicts.every((c) => by.get(c.path)?.same)) this.events.push(this.clock.now(), "custom", "delivery.unchanged", { op: op.id, data: { paths: conflicts.map((c) => c.path) } });
        return settle(salient);
      } catch (e) {
        this.log("content analysis failed", e);
        return settle(newer.length > 0);
      }
    };
    if (background && o.bodyNow) {
      // the body is in memory: analyze it now, before the app's listeners run (and never break the delivery)
      let body: unknown;
      try {
        body = o.bodyNow();
      } catch {
        body = undefined;
      }
      try {
        finish(body);
      } catch (e) {
        this.log("background delivery analysis failed", e);
      }
      return;
    }
    // read the body first (a clone, bounded in time)
    const wait = background ? BODY_WAIT_MS : bodyWait();
    timer = this.clock.setTimeout(() => {
      timer = null;
      // Only a pending local change or typed text (no newer data): only the body can tell whether the delivery
      // overwrites them, and it is late. When the chain's writes cannot act (observe), the delivery stays salient and
      // undecided, as at a write before its body (below), so those writes are decided on their own (mutation triggers)
      // instead of being covered by a delivery that was never decided. Guard and heal keep deciding without the body.
      const mode = this.effectiveMode(op);
      if (background && !newer.length && !always && (mode === "off" || !this.writesCanAct(mode))) {
        if (done) return;
        done = true;
        this.deliveryAnalysis.delete(op);
        if (op.delivery) op.delivery.salient = true;
        return;
      }
      finish(undefined);
    }, wait);
    // the delivery's chain is about to write: decide now, without the body (see finalizeDeliveries). Without newer
    // data, only the body could tell whether it puts back what a pending local change replaced or replaces typed
    // text (F1/F2): the delivery is not decided then, and its chain's writes are decided on their own (mutation
    // triggers: covered() never covers a salient, undecided delivery's writes)
    if (background)
      this.deliveryAnalysis.set(op, () => {
        if (newer.length || always) return finish(undefined);
        if (done) return;
        done = true;
        if (timer !== null) this.clock.clearTimeout(timer);
        if (op.delivery) op.delivery.salient = true;
      });
    let p: Promise<unknown>;
    try {
      p = o.body();
    } catch {
      p = Promise.resolve(undefined);
    }
    p.then(finish, () => finish(undefined));
  }

  /**
   * Whether a delivery could wait for its decision at all (what trigger() requires before holding): never in observe
   * mode or while paused, nor while the model is not ready, nor when mode and policy permit no non-passive delivery
   * action, nor when the model is not expected to answer within the hold budget.
   */
  private deliveryHoldable(op: OpRec, matched: string[], defers: number, since: number, late: LateInfo | null): boolean {
    const mode = this.effectiveMode(op);
    if (mode === "off" || mode === "observe" || this.paused || this.decider?.status.state !== "ready" || blockOf(op) || this.hidden()) return false;
    const permitted = (name: string, tier: Tier) => tier !== "passive" && restriction(this.policy, mode, { name, tier }) === null;
    let any = false;
    for (const name of TRIGGER_ACTIONS.delivery) {
      const b = BUILTIN_ACTIONS[name];
      if (!b || !permitted(name, b.tier)) continue;
      // defer is offered only when related work is in flight (and twice at most)
      // (and never for an answer the app can abort)
      if (name === "defer" && (defers >= 2 || late?.h.abortable || !relatedInFlight(this.env, op, matched).length)) continue;
      // discard drops writes at the store: never for fields that are all in observed-only stores
      if (name === "discard" && !late?.h.swap && !deliveryDroppable(this.env, matched)) continue;
      any = true;
      break;
    }
    // custom actions: their applicable() needs the situation, so a permitted one counts as possible
    if (!any) any = this.customActions.some((d) => d.on.includes("delivery") && permitted(d.name, d.tier ?? "heal"));
    // the hold budget is a ceiling on the delivery's total added latency, deferred re-decisions and the wait of a
    // push message queued behind a held one included (since = when it arrived; now for a fresh delivery)
    const budget = this.holdBudgetMs() - (this.clock.now() - since);
    return any && budget > 0 && (!!this.decider.now || this.expectedLatency() <= budget);
  }

  /**
   * Whether a request or a store write could wait for its decision at all (fetch reads a Request body for its identity
   * only then; an in-place updater is detached only then): never where the op's effective mode is observe or off
   * (route scope, sample, breaker) or while paused, hidden or the model is not ready, nor for a protected,
   * cross-origin or off/observe-scoped op. Conservative: trigger() may still decide not to hold it.
   */
  private requestHoldable(op: OpRec | null): boolean {
    if (!this.consultable() || this.hidden() || this.decider?.status.state !== "ready") return false;
    const mode = this.effectiveMode(op);
    return mode !== "off" && mode !== "observe" && !blockOf(op);
  }

  /** Whether a write's own decision could still change it (discard while held, late revert once applied). */
  private writesCanAct(mode: Mode): boolean {
    return !this.paused && mode !== "observe" && restriction(this.policy, mode, BUILTIN_ACTIONS.discard) === null;
  }

  /**
   * A write is about to apply: deliveries in its causal chain that were released without a hold and whose content
   * analysis still waits for the body are decided now, without it, so the situation shows the state they were
   * delivered into (not their own writes).
   */
  private finalizeDeliveries(cause: OpRec | null): void {
    let op: OpRec | undefined = cause ?? undefined;
    for (let n = 0; op && n < 16; n++) {
      const cut = this.deliveryAnalysis.get(op);
      if (cut) {
        this.deliveryAnalysis.delete(op);
        try {
          cut();
        } catch (e) {
          this.log("background delivery analysis failed", e);
        }
      }
      op = this.ops.get(op.cause);
    }
  }

  private inChainOf(x: OpRec, writer: number | null): boolean {
    const w = writer === null ? undefined : this.ops.get(writer);
    return !!w && (this.ops.isAncestorOrSelf(x, w) || this.ops.isAncestorOrSelf(w, x));
  }

  /** A successful response to a create (POST, or 201): remember the ids it returned (read-your-writes). */
  private noteResponse(o: { op: OpRec; req: ReqMeta; status: number; body: () => Promise<unknown> }): void {
    if (o.req.method !== "POST" && o.status !== 201) return;
    const t = this.clock.now();
    let p: Promise<unknown>;
    try {
      p = o.body();
    } catch {
      return;
    }
    p.then(
      (b) => {
        const c = createdIds(b);
        if (!c || this.destroyed) return;
        this.createsBuf.push({ op: o.op, t, status: o.status, ids: c.ids, keys: c.keys });
        const now = this.clock.now();
        while (this.createsBuf.length > 16 || (this.createsBuf.length && now - this.createsBuf[0].t > 30_000)) this.createsBuf.shift();
      },
      () => undefined,
    );
  }

  /** A live channel went down / came back: fields its messages wrote may have missed updates meanwhile (F9). */
  private onChannel(state: "down" | "up", channel: "websocket" | "eventsource", path: string, code?: number | string): void {
    const key = `${channel} ${path}`;
    const now = this.clock.now();
    if (state === "down") {
      if (!this.channelsDown.has(key)) this.channelsDown.set(key, { t: now, code: code ?? "closed", channel });
      return;
    }
    const d = this.channelsDown.get(key);
    if (!d) return;
    this.channelsDown.delete(key);
    const sigs = channel === "websocket" ? [`WS message ${path}`] : [...this.lastChainMap.keys()].filter((k) => k.startsWith("SSE ") && k.endsWith(` ${path}`));
    const fields = new Set<string>();
    for (const sig of sigs) for (const f of matchFields(this.env, this.lastChainMap.get(sig) ?? [])) fields.add(f);
    const how = typeof d.code === "number" ? `closed ${d.code}` : d.code === "network" ? "connection error" : String(d.code);
    const why = `by ${channel === "websocket" ? "WebSocket" : "server-sent"} messages on ${path}; the channel then was down for ${secs(now - d.t)} (${how}), so updates sent meanwhile may be missing`;
    for (const f of fields) {
      const st = this.hub.field(f);
      if (st && st.t <= d.t) this.hub.markField(f, { t: st.t, op: st.writer, why });
    }
  }

  /** F9: marks on the fields a write just set when its chain makes the value suspicious. */
  private markWrites(changes: FieldChange[], writer: OpRec): void {
    const now = this.clock.now();
    const chain = [writer, ...this.ops.ancestors(writer, 8)];
    for (const op of chain) {
      let paths = changes.filter((c) => c.afterLeaf !== undefined).map((c) => c.path);
      if (!paths.length) return;
      let why: string | null = null;
      const d = op.delivery?.overNewer;
      if (d) {
        const hit = paths.filter((p) => d.paths.has(p));
        if (hit.length) {
          paths = hit;
          const src = op.kind === "fetch" || op.kind === "xhr" ? `the response to ${opLabel(op)}` : `the message ${opLabel(op)}`;
          why = `by ${src}, which was delivered over ${d.kind === "pending" ? "a pending local change of" : "newer data from"} ${d.by}`;
        }
      }
      if (!why && (op.kind === "fetch" || op.kind === "xhr") && op.end !== undefined && !op.genclass) {
        const lat = this.base.latency(op.name);
        const dur = op.end - op.start;
        if (op.status === "ok" && lat && dur >= 5 * lat.median && dur - lat.median >= 300) why = `by the response to ${opLabel(op)}, which took ${secs(dur)} (${ratio(dur, lat.median)} its usual ${secs(lat.median)})`;
        else if (op.status === "error") {
          const f = failureOf(op);
          const c = f ? commitAmbiguity(op.method ?? op.name.split(" ")[0], f, lat) : null;
          if (f && c?.ambiguous) why = `after ${opLabel(op)} failed (${f.kind === "http" ? `HTTP ${f.status}` : f.kind === "timeout" ? "timed out" : "network error"} after ${secs(f.durMs)}), although the server may have applied it`;
        }
      }
      if (why) {
        for (const p of paths) this.hub.markField(p, { t: now, op: op.id, why });
        return;
      }
    }
  }

  /** Writes of a chain marked by delivery `discard` that would land over newer data. */
  private dropFilter(m: MutationRec): Set<string> | null {
    if (m.genclass || m.userSync) return null;
    const now = this.clock.now();
    let x: OpRec | undefined = m.cause ?? undefined;
    for (let n = 0; x && n < 16; n++) {
      if (x.discardMark && x.discardMark.until >= now) break;
      x = this.ops.get(x.cause);
    }
    if (!x || !x.discardMark || x.discardMark.until < now) return null;
    // the mark continues an action: once interventions are off for it (pause(), observe, `enabled` false, the
    // breaker's cap, rt.disable()) its chain's later writes apply unchanged
    const em = this.effectiveMode(x);
    if (em === "off" || !this.writesCanAct(em)) return null;
    const mark = x.discardMark;
    const drop = new Set<string>();
    for (const c of m.changes) if ((mark.protect.has(c.path) || this.writtenOver(x, c.path)) && !bookkeeping(this.env, x, c, mark.body)) drop.add(c.path);
    return drop;
  }

  /** Of a write of a late answer: how many of its changes lie over newer data, and which of those are steps of the app's own (`bookkeeping`). */
  private steps(m: MutationRec, changes = m.applied ?? []): { over: number; own: Set<string> } {
    const out = { over: 0, own: new Set<string>() };
    const x = answerOf(this.env, m.cause);
    if (!x || x.kind === "ws") return out;
    const body = this.weighed.find((a) => a.op === x)?.body;
    for (const c of changes) {
      if (!this.newerWriter(x, c.path)) continue;
      out.over++;
      if (bookkeeping(this.env, x, c, body, m.id)) out.own.add(c.path);
    }
    return out;
  }

  /**
   * Since x started, a user action or a newer operation (outside x's chain) wrote this field. GenClass's own writes
   * (a late revert, a rollback, an undo) are not newer data: counting them made one revert drop every later write of
   * x's chain to the field for the whole mark. A field that is back at the value it had then holds nothing newer
   * (`conflictsOn` says the same).
   */
  private writtenOver(x: OpRec, path: string): boolean {
    return netChanged(this.env, path, this.hub.logSince(path, x.startSeq)) && this.newerWriter(x, path);
  }

  private newerWriter(x: OpRec, path: string): boolean {
    for (const e of this.hub.logSince(path, x.startSeq)) {
      if (e.writer === null) continue;
      const w = this.ops.get(e.writer);
      if (!w || w.genclass || this.ops.isAncestorOrSelf(x, w) || this.ops.isAncestorOrSelf(w, x)) continue;
      if (e.user || w.kind === "user" || w.start > x.start) return true;
      const root = this.ops.get(e.root);
      if (root && root.kind === "user" && root.start > x.start) return true;
    }
    return false;
  }

  private onDropped(m: MutationRec, dropped: FieldChange[], applied: boolean): void {
    let x: OpRec | undefined = m.cause ?? undefined;
    for (let n = 0; x && n < 16 && !x.discardMark; n++) x = this.ops.get(x.cause);
    const paths = dropped.map((c) => c.path);
    if (x?.discardMark) {
      for (const c of dropped) x.discardMark.dropped.push({ path: c.path, after: c.after, removed: c.afterLeaf === undefined });
      x.discardMark.onDrop?.(paths);
    }
    const text = `dropped the write of ${paths.join(", ")}${m.cause ? ` by ${opLabel(m.cause)}` : ""} over newer data${applied ? " (its other changes applied)" : ""}`;
    this.events.push(this.clock.now(), "action", "dropped", { ...(m.cause ? { op: m.cause.id } : {}), data: { text, paths, op: x?.id ?? null, mutation: m.id } });
  }

  /** Resolves when all these ops ended (10 s at most). */
  private waitOps(ops: OpRec[], maxMs: number = LONG_RUNNING_MS): Promise<void> {
    const pending = new Set(ops.filter((o) => o.end === undefined));
    if (!pending.size) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        off();
        this.clock.clearTimeout(timer);
        resolve();
      };
      const off = this.ops.onEnd((op) => {
        pending.delete(op);
        if (!pending.size) finish();
      });
      const timer = this.clock.setTimeout(finish, Math.min(maxMs, LONG_RUNNING_MS));
    });
  }

  /** A deferred write waits for its related in-flight ops, at most what is left of its hold budget (10 s at most). */
  private waitRelated(m: MutationRec): Promise<void> {
    const left = m.heldSince !== undefined ? Math.max(0, this.holdBudgetMs() - (this.clock.now() - m.heldSince)) : LONG_RUNNING_MS;
    const C = m.cause;
    const related = [...this.ops.inFlight].filter((o) => {
      if (C && (this.ops.isAncestorOrSelf(o, C) || this.ops.isAncestorOrSelf(C, o))) return false;
      if (C && o.name === C.name && o.kind === C.kind) return true;
      return (this.storeWriters.get(o.name)?.get(m.store) ?? 0) > 0;
    });
    if (!related.length) return Promise.resolve();
    return new Promise((resolve) => {
      const pending = new Set(related);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        off();
        this.clock.clearTimeout(timer);
        resolve();
      };
      const off = this.ops.onEnd((op) => {
        pending.delete(op);
        if (!pending.size) finish();
      });
      const timer = this.clock.setTimeout(finish, Math.min(left, LONG_RUNNING_MS));
    });
  }

  private onApplied(m: MutationRec | null, s: StoreRec, changes: FieldChange[], writer: OpRec | null): void {
    // what the page does with a delivered response (lookAtAnswer); a timer alone does not say where a value came from
    let known = false;
    const chain = writer ? [writer, ...this.ops.ancestors(writer, 16)] : [];
    for (const o of chain) {
      if (o.kind !== "timer" && o.kind !== "task") known = true;
      if (o.delivery) o.delivery.wrote = true;
    }
    if (!known) s.unknownAt = this.clock.now();
    // on the next task, never inside the app's own write
    if (this.answers.size)
      this.looking ??= this.clock.setTimeout(() => {
        this.looking = null;
        for (const look of this.answers) look();
      }, 0);
    if (writer) {
      writer.wrote++;
      (writer.storesWritten ??= new Set()).add(s.name);
      // learned associations: which op signatures' chains write which stores; transition-profile accumulators
      const sigs = new Set<string>();
      for (const op of chain.slice(0, 9)) {
        if (op.genclass) continue;
        if (!sigs.has(op.name)) {
          sigs.add(op.name);
          const mm = this.storeWriters.get(op.name) ?? new Map<string, number>();
          mm.set(s.name, (mm.get(s.name) ?? 0) + 1);
          this.storeWriters.set(op.name, mm);
          if (this.storeWriters.size > 1000) {
            const first = this.storeWriters.keys().next().value;
            if (first !== undefined) this.storeWriters.delete(first);
          }
        }
        if (!PROFILED.has(op.kind) || op.profiled) continue;
        const acc = (op.chain ??= new Map());
        op.chainWrites = (op.chainWrites ?? 0) + 1;
        for (const c of changes) {
          if (!c.afterLeaf) continue; // a container that became expanded (or a removed field) is not a write target
          const key = normalizeFieldPath(c.path);
          const prev = acc.get(key);
          const k1 = normalizeLeafKind(c.afterLeaf);
          acc.set(key, { kind: k1, len0: prev ? prev.len0 : c.beforeLeaf?.len ?? -1, len1: c.afterLeaf?.len ?? -1 });
        }
        if (op.kind !== "user") {
          this.lastChainMap.set(op.name, [...acc.keys()]);
          if (this.lastChainMap.size > 1000) {
            const first = this.lastChainMap.keys().next().value;
            if (first !== undefined) this.lastChainMap.delete(first);
          }
        }
      }
    }
    if (writer && !writer.genclass) {
      try {
        this.markWrites(changes, writer);
      } catch (e) {
        this.log("marking writes failed", e);
      }
      // flow expectations: which part of the flow (the action's handler, or a response's) wrote these fields
      // (normalised like transition profiles)
      const fields = this.flows?.isOpen(writer.root) ? changes.filter((c) => !!c.afterLeaf).map((c) => normalizeFieldPath(c.path)) : [];
      if (fields.length) this.flow((f) => f.onWrite(writer, [writer, ...this.ops.ancestors(writer, 8)], fields));
    }
    this.miner.noteChanged(changes.map((c) => c.path));
    this.miner.noteValues(changes.map((c) => [c.path, c.afterLeaf] as [string, Leaf | undefined]));
    void m;
    this.scheduleSettle();
  }

  // ------------------------------------------------------------------------------------- settled points

  private scheduleSettle(): void {
    if (this.destroyed) return;
    if (this.settleTimer !== null) this.clock.clearTimeout(this.settleTimer);
    this.settleTimer = this.clock.setTimeout(() => {
      this.settleTimer = null;
      this.settled();
    }, this.settleMs);
  }

  private busy(): boolean {
    const now = this.clock.now();
    for (const op of this.ops.inFlight) if (now - op.start < LONG_RUNNING_MS) return true;
    return this.hub.pending().length > 0;
  }

  /** A settled point: learn invariants and transition profiles, raise inconsistency/transition triggers. */
  settled(): void {
    if (this.destroyed || this.busy()) return;
    const now = this.clock.now();
    // stores written by typing within the last second (a typing burst): relations on them are neither checked nor
    // learned now; another settled point follows once the burst is over
    const typing = new Set<string>();
    let lastUserWrite = -Infinity;
    for (const r of this.hub.recent) {
      if (!r.user || now - r.t > TYPING_BURST_SETTLE_MS) continue;
      const root = this.ops.get(r.root);
      if ((root?.meta as { action?: UserAction } | undefined)?.action?.kind !== "type") continue;
      typing.add(r.store);
      lastUserWrite = Math.max(lastUserWrite, r.t);
    }
    if (typing.size) {
      if (this.settleTimer !== null) this.clock.clearTimeout(this.settleTimer);
      this.settleTimer = this.clock.setTimeout(() => {
        this.settleTimer = null;
        this.settled();
      }, Math.max(1, lastUserWrite + TYPING_BURST_SETTLE_MS + 1 - now));
    }
    // invariants
    const leaves = this.hub.allLeaves();
    const res = this.miner.observe(leaves, now, typing);
    const ids = new Set(res.violations.map((v) => v.id));
    for (const id of this.episode) if (res.skipped.has(id)) ids.add(id); // an episode lasts through a skipped check
    for (const id of [...this.muted]) if (!ids.has(id)) this.muted.delete(id);
    // fresh: violated now but not at the previous settled point (a new episode)
    const brokeNow = res.violations.filter((v) => !this.episode.has(v.id));
    const fresh = brokeNow.filter((v) => !this.muted.has(v.id));
    this.episode = ids;
    // A consistent snapshot is a settled state where nothing newly broke: violations that already lingered at the
    // previous settled point (reported once, then accepted) do not block later snapshots, so a rollback never
    // restores an ancient state because of one benign lingering violation.
    if (brokeNow.length === 0) {
      const last = this.lastConsistentSnap;
      if (last && last.seq === this.hub.seq) last.t = now;
      else {
        this.snaps.push({ t: now, seq: this.hub.seq, values: this.hub.snapshot() });
        if (this.snaps.length > 8) this.snaps.shift();
      }
    }
    if (fresh.length) this.raiseInconsistency(fresh);
    // transition profiles
    const list = this.toProfile;
    this.toProfile = [];
    const flagged: { op: OpRec; unusual: ReturnType<Profiles["check"]>; shape: ReturnType<typeof shapeOf> }[] = [];
    for (const op of list) {
      if (op.profiled || op.end === undefined) continue;
      op.profiled = true;
      const shape = shapeOf(this.withoutBusy(op.chain), op.chainWrites ?? 0, this.statusClass(op), op.end - op.start);
      const sig = op.kind === "user" ? `user ${op.name}` : op.name;
      const unusual = this.profiles.check(sig, shape);
      this.profiles.add(sig, shape);
      if (unusual.length && !op.triggered?.has("transition")) flagged.push({ op, unusual, shape });
    }
    // one anomaly, one trigger: when an op and one of its descendants are both unusual, keep the descendant
    for (const f of flagged) {
      if (flagged.some((g) => g !== f && this.ops.isAncestorOrSelf(f.op, g.op))) continue;
      (f.op.triggered ??= new Set()).add("transition");
      this.raiseTransition(f.op, f.unusual, f.shape);
    }
    if (this.persistProfiles && list.length) this.saveProfilesSoon();
  }

  /** A chain's write set without busy scalar counters that are not explicitly derived (sum/len relations keep theirs). */
  private withoutBusy(chain: OpRec["chain"]): OpRec["chain"] {
    if (!chain) return chain;
    let out: OpRec["chain"] | undefined;
    for (const k of chain.keys()) {
      if (k.includes(":") || !this.miner.busyCounter(k)) continue;
      out ??= new Map(chain);
      out.delete(k);
    }
    return out ?? chain;
  }

  private statusClass(op: OpRec): string {
    if (typeof op.code === "number") return `${Math.floor(op.code / 100)}xx`;
    if (op.code === "timeout" || op.code === "network") return op.code;
    return op.status ?? "ok";
  }

  private raiseInconsistency(vs: Violation[]): void {
    const stores = [...new Set(vs.flatMap((v) => v.fields.map((f) => f.split(".")[0])))];
    // rollback and resync replace whole stores: when any write to them since the last consistent snapshot was made by
    // an op that is never acted on (a protected request's response handler, OPTIONS-SPEC §4.4), neither is offered.
    // The decision is made in the background, so it is checked again when the answer arrives (such a chain can write
    // meanwhile); the hub keeps each field's last such write, so an earlier one overwritten since, or one whose op
    // left the registry, still counts. A newer snapshot only has a higher seq: checking since this one covers it.
    const since = this.lastConsistentSnap?.seq ?? 0;
    const blocked = () => blockedSince(stores.flatMap((n) => [...(this.hub.get(n)?.fields.values() ?? [])]), since);
    const ctl: Controller = {
      passive: () => undefined,
      run: (action) => {
        if (action === "rollback") return this.rollback(stores, vs.map((v) => v.id));
        if (action === "resync") return this.resync(stores);
        throw new Error(`unsupported action ${action}`);
      },
      block: blocked,
    };
    this.trigger({ trigger: "inconsistency", violations: vs }, ctl, { hold: false, priority: 1, block: blocked() });
  }

  private raiseTransition(op: OpRec, unusual: ReturnType<Profiles["check"]>, shape: ReturnType<typeof shapeOf>): void {
    const stores = [...new Set([...(op.chain?.keys() ?? [])].map((f) => f.split(".")[0]))].filter((s) => this.hub.get(s));
    const ctl: Controller = {
      passive: () => undefined,
      run: (action) => {
        if (action === "rollback") return this.revertChain(op, "transition");
        if (action === "resync") return this.resync(stores);
        throw new Error(`unsupported action ${action}`);
      },
      block: () => this.chainBlock(op),
    };
    this.trigger({ trigger: "transition", op, unusual, shape }, ctl, { hold: false, priority: 0 });
  }

  /** Fields written by an op's causal chain since its root started (see SitEnv.chainWrites). */
  chainWrites(op: OpRec): ChainWriteInfo[] {
    return this.hub.chainOf(this.ops.rootOf(op));
  }

  /** The fields revertChain would restore: written last by the op's root chain, with a known earlier value. */
  private revertTargets(op: OpRec): ChainWriteInfo[] {
    return this.chainWrites(op).filter((w) => w.lastIsChain && w.before !== undefined && this.hub.get(w.path.split(".")[0])?.writable);
  }

  /**
   * Gate steps 1–3 for revertChain (the error and transition controllers' `block`): a request that is never acted on
   * (protected, cross-origin, off/observe-scoped; OPTIONS-SPEC §4.4) started by the same user action shares the
   * chain's root, so restoring the root chain's writes would undo its response handler's writes. The hub keeps each
   * field's last such write (seq), so one overwritten since by the chain still counts.
   */
  private chainBlock(op: OpRec): TriggerOpts["block"] {
    return blockedSince(this.revertTargets(op).map((w) => this.hub.field(w.path)), this.ops.rootOf(op).startSeq);
  }

  /**
   * Rollback for error/transition triggers: restore exactly the fields the op's own causal chain wrote (and that
   * nobody overwrote since) to their values before the chain's first write. Other chains' writes (user input in
   * another field, other requests) are never touched, nor are writes by a protected request of the same chain
   * (the controllers' gate block: chainBlock). Undo restores the values replaced.
   */
  revertChain(op: OpRec, why: string): ActionEffect {
    const targets = this.revertTargets(op);
    if (!targets.length) throw new Error("the chain wrote nothing that can be restored");
    const values = new Map<string, { value: unknown; removed: boolean }>();
    const current = new Map<string, { value: unknown; removed: boolean }>();
    for (const w of targets) {
      values.set(w.path, w.before!);
      const leaf = this.hub.leaf(w.path);
      current.set(w.path, { value: leaf?.value, removed: leaf === undefined });
    }
    const restored = this.runAsGenClass("rollback", () => this.hub.restoreFields(values, this.ctx.op()));
    if (!restored.length) throw new Error("nothing to restore: the fields already hold their earlier values");
    const root = this.ops.rootOf(op);
    return {
      changed: `Restored ${restored.slice(0, 4).join(", ")}${restored.length > 4 ? ` and ${restored.length - 4} more` : ""} to their values before ${opLabel(root)} (the ${why}'s chain wrote them).`,
      undo: () => {
        this.hub.restoreFields(current, this.ctx.op());
      },
    };
  }

  /** Restore stores to the last consistent snapshot (cause = a GenClass op); undo restores the values replaced. */
  rollback(stores: string[], violationIds: string[] = [], beforeSeq?: number): ActionEffect {
    const snap = beforeSeq === undefined ? this.lastConsistentSnap : this.snapshotBefore(beforeSeq);
    if (!snap) throw new Error("no consistent snapshot");
    const targets = stores.length ? stores : [...snap.values.keys()];
    const before = new Map<string, unknown>();
    const restored: string[] = [];
    this.runAsGenClass("rollback", () => {
      const all = targets.map((name) => this.hub.get(name)).filter((s): s is StoreRec => !!s?.writable && snap.values.has(s.name));
      // copies first: one that cannot be made (cloneValue throws) ends the rollback before it wrote anything
      for (const s of all) before.set(s.name, cloneValue(this.hub.read(s)));
      for (const s of all) {
        const { name } = s;
        const changes = this.hub.write(s, cloneValue(snap.values.get(name)), this.ctx.op(), null);
        if (changes && changes.length) restored.push(`${name} (${changes.map((c) => c.path).slice(0, 3).join(", ")})`);
      }
    });
    if (!restored.length) throw new Error("nothing to restore: the affected stores already match the snapshot");
    return {
      changed: `Restored ${restored.join("; ")} to the consistent state from ${secs(this.clock.now() - snap.t)} ago.`,
      undo: () => {
        for (const id of violationIds) this.muted.add(id);
        for (const [name, v] of before) {
          const s = this.hub.get(name);
          if (s) this.hub.write(s, v, this.ctx.op(), null);
        }
      },
    };
  }

  resync(stores: string[]): Promise<ActionEffect> {
    const targets = stores.map((n) => this.hub.get(n)).filter((s): s is StoreRec => !!s && typeof s.opts.resync === "function");
    if (!targets.length) return Promise.reject(new Error("no resync handler"));
    return Promise.all(targets.map((s) => this.runAsGenClass("resync", () => Promise.resolve(s.opts.resync!())))).then(() => ({
      changed: `Reloaded ${targets.map((s) => s.name).join(", ")} from ${targets.length === 1 ? "its" : "their"} source (resync handler).`,
    }));
  }

  // ---------------------------------------------------------------------------------------------- stall

  /**
   * How long a request waits for the answer of an identical one instead of being sent. Where a repeat would do its work
   * twice, up to COALESCE_MAX_WAIT_MS. Where a repeat is safe, only as long as the endpoint usually needs: one that hangs
   * must not hold up the next. Nor may the renewal of a login (after a 401), but that gets 3 s at least: sent late, beside
   * a first one that is only slow, it can end the session.
   */
  private patience(req: ReqMeta, other: OpRec): number {
    const renewal = this.ops.get(other.cause)?.code === 401;
    if (!renewal && repeatUnsafe(this.env, req) !== null) return COALESCE_MAX_WAIT_MS;
    const lat = this.base.latency(req.signature);
    const usual = Math.max(lat ? 2 * lat.p95 : 0, renewal || !lat ? 3000 : 2 * STALL_MIN_MS);
    return Math.min(COALESCE_MAX_WAIT_MS, Math.max(STALL_MIN_MS, other.start + usual - this.clock.now()));
  }

  private watchStall(op: OpRec, req: ReqMeta, ctl: () => Controller): () => void {
    const lat = this.base.latency(req.signature);
    // without a latency baseline (fewer than 5 completions) a request is checked once it has been in flight 10 s
    const at = lat ? Math.max(4 * lat.median, 2 * lat.p95, STALL_MIN_MS) : NO_BASELINE_STALL_MS;
    // the response expectation (reporting only) rides on the same timer: a request that usually answers is reported
    // once it has waited past max(2 × p99, 1 s), whether or not the model was asked about the stall
    const bound = this.responseDeadline(req.signature);
    let h2: unknown = null;
    const h = this.clock.setTimeout(() => {
      if (op.end !== undefined || this.destroyed || op.triggered?.has("stall")) return;
      (op.triggered ??= new Set()).add("stall");
      this.trigger({ trigger: "stall", op, req, ...this.writes?.second(req) }, ctl(), { hold: false, priority: 1 });
      if (bound === null) return;
      const left = op.start + bound - this.clock.now();
      if (left <= 0) this.flow(() => this.expectResponse(op, bound));
      else h2 = this.clock.setTimeout(() => this.flow(() => this.expectResponse(op, bound)), left);
    }, at);
    return () => {
      this.clock.clearTimeout(h);
      if (h2 !== null) this.clock.clearTimeout(h2);
    };
  }

  /** The learned response bound of a signature (src/learn/flows.ts responseBound), or null (flows off or not loaded). */
  private responseDeadline(sig: string): number | null {
    const f = this.flows;
    if (!f) return null;
    const s = this.base.stats(sig);
    return s ? f.responseBound(s.lat, this.base.failureCounts(sig)) : null;
  }

  /**
   * The request is still in flight past its learned bound: one `expectation` report (kind "response"), and none
   * for this signature again until one of its requests answers.
   */
  private expectResponse(op: OpRec, bound: number): void {
    const f = this.flows;
    if (!f || op.end !== undefined || this.destroyed || this.paused || op.genclass || op.scope?.protected || this.hidden() || this.online() === false || this.respMissed.has(op.name)) return;
    const s = this.base.stats(op.name);
    if (!s) return;
    this.respMissed.add(op.name);
    f.expectResponse(op, s.lat, this.base.failureCounts(op.name), bound, this.clock.now());
  }

  /** Flow expectations are reporting only: whatever goes wrong in them never reaches the app's call. */
  private flow(fn: (f: FlowProfiles) => void): void {
    const f = this.flows;
    if (!f) return;
    try {
      fn(f);
    } catch (e) {
      this.log("flow expectations failed", e);
    }
  }

  /**
   * learn.expectations: import src/learn/flows.ts (a lazy chunk; inlined in the script-tag build) and start the flow
   * layer with this page load's session ordinal and the flows read from storage. Activity before it loads is not
   * learned. A failed import leaves the layer off (one debug line); nothing else changes.
   */
  private loadFlows(): void {
    if (this.flows || this.flowsLoading || this.destroyed) return;
    this.flowsLoading = true;
    const env: FlowEnv = {
      now: () => this.clock.now(),
      setTimeout: (fn, ms) => this.clock.setTimeout(fn, ms),
      clearTimeout: (h) => this.clock.clearTimeout(h),
      hidden: () => this.hidden(),
      online: () => this.online(),
      quiet: () => this.paused,
      startedSince: (sig, t) => this.startedSince(sig, t),
      report: (e) => this.emitExpectation(e),
      changed: () => {
        if (this.learnStore) this.saveProfilesSoon();
      },
    };
    (flowsRegistry.loader ?? (() => import("./learn/flows.js")))()
      .then((m) => {
        if (this.destroyed) return;
        // only localStorage outlives a tab: otherwise no flow can ever be seen in another session
        const f = m.createFlows(env, this.learnOpts, this.learnStore === "local");
        f.session = this.flowSession;
        f.load(this.storedFlows);
        this.storedFlows = undefined;
        this.flows = f;
        this.reporter.expect = m.printExpectation;
      })
      .catch((e) => this.log("flow expectations could not be loaded", e))
      .finally(() => this.flowsReadyResolve());
  }

  /** A request with this signature (not GenClass's own) is in flight, or started at or after `t`, whatever caused it. */
  private startedSince(sig: string, t: number): boolean {
    const st = this.base.stats(sig)?.starts;
    if (st?.length && st[st.length - 1] >= t) return true;
    for (const op of this.ops.inFlight) if (op.name === sig && !op.genclass && (op.kind === "fetch" || op.kind === "xhr")) return true;
    return false;
  }

  /** An expectation report: the `expectation` event, then the report path (console, listeners, sinks). */
  private emitExpectation(e: Expectation): void {
    if (this.destroyed || this.enabledState !== "on" || !this.flowsWanted) return;
    this.fire("expectation", e);
    this.emitReport({ kind: "expectation", message: e.message, expectation: e }, this.ops.get(e.op) ?? null);
  }

  private online(): boolean | undefined {
    const n = this.global.navigator as { onLine?: unknown } | undefined;
    return typeof n?.onLine === "boolean" ? n.onLine : undefined;
  }

  // ------------------------------------------------------------------------------------------ situation env

  private makeEnv(): SitEnv {
    return {
      now: () => this.clock.now(),
      ops: this.ops,
      hub: this.hub,
      base: this.base,
      parts: this.parts,
      profiles: this.profiles,
      events: this.events,
      redact: this.redactFn,
      app: () => this.appInfo(),
      cached: (id) => {
        const b = this.cache.peek(id);
        return b ? { t: b.t, status: b.status, keeps: b.kind === "body" && b.headers.some(([k, v]) => /^cache-control$/i.test(k) && /^(?!.*no-(store|cache)).*((max-?age|revalidate)=[1-9]|immutable)/i.test(v)) } : undefined;
      },
      identical: (id) => (this.identicalMap.get(id) ?? []).filter((o) => this.clock.now() - o.start <= 10_000 || o.end === undefined),
      lastConsistent: () => (this.lastConsistentSnap ? { t: this.lastConsistentSnap.t, seq: this.lastConsistentSnap.seq } : null),
      consistentBefore: (seq) => {
        const sn = this.snapshotBefore(seq);
        return sn ? { t: sn.t, seq: sn.seq } : null;
      },
      storeWriters: this.storeWriters,
      // read-only (situation building never changes runtime state): pruning happens when errors are recorded
      recentErrors: () => {
        const now = this.clock.now();
        return this.errorsRecent.filter((e) => now - e.t <= 10_000);
      },
      violations: () => this.miner.current(),
      previewInvariants: (m) => {
        const leaves = this.hub.allLeaves();
        const store = m.store;
        for (const k of [...leaves.keys()]) if (k === store || k.startsWith(store + ".")) leaves.delete(k);
        for (const [k, l] of m.leaves ?? flatten(store, m.preview, this.hub.get(store)?.leaves)) leaves.set(k, l);
        return this.miner.preview(leaves, m.changes.map((c) => c.path));
      },
      canCoalesce: (id, self) => !!this.cache.shareable(id, self, this.clock.now()),
      isRepeat: (id, self) => !!this.cache.twin(id, self, this.clock.now()),
      resyncable: (store) => typeof this.hub.get(store)?.opts.resync === "function",
      chainWrites: (op) => this.chainWrites(op),
      lastChain: (sig) => this.lastChainMap.get(sig),
      writable: (store) => !!this.hub.get(store)?.writable,
      observedOnly: (store) => this.hub.get(store)?.kind === "observed",
      lateFeatures: (s, put) => void (s.late && this.late?.features(s.late, this.clock.now(), put)),
      senses: (s, put) => {
        const now = this.clock.now();
        this.press?.features(s, now, put);
        this.second?.features(s, now, put);
        this.writes?.features(s, now, put);
      },
      creates: () => this.createsBuf,
      cadence: (sig, now) => this.cadence.get(sig, now),
      outcomes: () => this.outcomesBuf,
      online: () => this.online(),
      when: (x, m) => this.acts.when(x, m),
      idempotencyHeaders: () => this.policy.idempotencyHeaders,
      idempotencyBodyFields: () => this.policy.idempotencyBodyFields,
    };
  }

  private appInfo(): { title?: string; route?: string } {
    if (this.appFn) return this.appFn();
    const doc = this.global.document as { title?: string } | undefined;
    const loc = this.global.location as { pathname?: string } | undefined;
    const r: { title?: string; route?: string } = {};
    if (typeof doc?.title === "string") r.title = doc.title;
    if (typeof loc?.pathname === "string") r.route = loc.pathname;
    return r;
  }

  // ------------------------------------------------------------------------------------------ public API

  get ready(): Promise<void> {
    if (!this.decider) return Promise.resolve();
    // a model torn down after idle (model.unloadAfterIdleMs) reloads when it is asked for again (OPTIONS-SPEC §4.18)
    if (!this._ready || this.decider.status.state === "unloaded") {
      let p: Promise<void>;
      try {
        p = Promise.resolve(this.decider.ready());
      } catch (e) {
        p = Promise.reject(e);
      }
      if (!this.sit) p = p.then(() => this.loadSit());
      p.catch(() => undefined);
      this._ready = p;
    }
    return this._ready;
  }

  get status(): ModelStatus {
    const base: ModelStatus = this.decider ? this.decider.status : { state: "off" };
    const out: ModelStatus = {
      ...base,
      aggressiveness: this._aggr,
      effectiveMode: this.effectiveMode(),
      sampled: this.sampled,
      breaker: this.breakerImpl?.tripped ? { tripped: true, at: this.breakerImpl.tripped.at, reason: this.breakerImpl.tripped.reason } : { tripped: false },
      // what is in force on the current route: the effective mode and aggressiveness (route rules can only lower
      // them), plus the matching routes[] rule and its cap. routeScope.mode alone is a ceiling ("heal" without a
      // rule), which read as if the page ran in heal mode.
      scope: {
        ...(this.routeScope.route ? { route: this.routeScope.route } : {}),
        mode: this.effectiveMode(),
        aggressiveness: this.effectiveAggr(),
        ...(this.routeScope.rule !== undefined ? { rule: this.routeScope.rule, ceiling: this.routeScope.mode } : {}),
      },
      modelBudget: this.queue.budget(),
    };
    if (this.enabledState === "disabled" || this.enabledState === "off") {
      out.state = "disabled";
      out.reason = this.enabledState === "off" ? "enabled is false" : "disabled";
    }
    return out;
  }

  /** The gate thresholds in force for a trigger kind: policy overrides, else the model's meta gate, else defaults. */
  gates(trigger?: TriggerKind): EffectiveGates {
    const mode = this.effectiveMode();
    return { ...this.withPossible(this.gatesAt(trigger, this.effectiveAggr(), mode), mode), mode };
  }

  private gatesAt(trigger: TriggerKind | undefined, level: number, mode: ModeOrOff): EffectiveGates {
    return effectiveGates(this.policy, parseGate(this.decider?.status.gate), trigger, level, mode);
  }

  /**
   * The gates with observe's "possible" detection tier where it is in force (InitOptions.detect): by default where
   * the subject's effective mode is observe and the app set no policy.thresholds.report; its value is the eager
   * profile's report gate from the same meta. Reporting only: the action gate never reads `possible`.
   */
  private withPossible(g: EffectiveGates, mode: ModeOrOff): EffectiveGates {
    if (!this.possibleOn(mode)) return g;
    const raw = parseGate(this.decider?.status.gate);
    const possible = possibleGate(raw, g.report, g.trigger);
    const possibleOwn = profileGate(raw, 1)?.reportOwn;
    return { ...g, ...(possible === undefined ? {} : { possible }), ...(possibleOwn ? { possibleOwn } : {}) };
  }

  /** InitOptions.detect in force for a subject in this mode: "possible" by default in observe without policy.thresholds.report. */
  private possibleOn(mode: ModeOrOff): boolean {
    return (this.detectOpt ?? (mode === "observe" && this.policy.overrides.report === undefined ? "possible" : "likely")) === "possible";
  }

  private onLimit(kind: "perMinute" | "perSubject" | "perSession", subject: string): void {
    this.fire("limit", { kind, subject });
    const now = this.clock.now();
    if (now - (this.limitWarned.get(kind) ?? -Infinity) < 60_000) return;
    this.limitWarned.set(kind, now);
    this.warn(`action limit reached (${kind}); running passive actions until it clears.`);
  }

  private warned = new Set<string>();
  /**
   * Says why there is no text model, with the fix: one warning for a blocked download or worker, a status line for the
   * device floor. The sentences load when they are needed (src/model/why.ts); if even they cannot, a short line.
   */
  private sayWhy(s: ModelStatus, reflex?: boolean): void {
    const once = s.blocked ? "model-blocked" : s.reason === "worker-unavailable" ? s.reason : "";
    if (once) {
      if (this.warned.has(once)) return;
      this.warned.add(once);
    }
    const say = (m: string): void => {
      if (this.destroyed) return;
      if (once) this.warn(m);
      else this.emitReport({ kind: "status", message: `[GenClass] ${m}` });
    };
    import("./model/why.js")
      .then(
        (w) => say(w.why(s, deviceEnv(this.global), this.memoryFloor, reflex)),
        () => say(`Model unavailable (${s.error ?? s.workerError ?? s.reason})${reflex ? "" : "; observing only"}.`),
      )
      .catch(() => undefined);
  }

  private warnOnce(key: string, msg: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.warn(msg);
  }

  private _aggr = 0.5;

  get aggressiveness(): number {
    return this._aggr;
  }

  setAggressiveness(a: Aggressiveness): void {
    const from = this._aggr;
    this._aggr = aggressivenessLevel(a);
    this.auditControl("setAggressiveness", from, this._aggr);
    this.emitReport({ kind: "status", message: `[GenClass] Aggressiveness set to ${this._aggr}.` });
    this.fire("status", this.status);
  }

  get mode(): Mode {
    return this._mode;
  }

  get internals(): RuntimeInternals {
    return { hub: this.hub, ops: this.ops, events: this.events, base: this.base, profiles: this.profiles, miner: this.miner, ctx: this.ctx, clock: this.clock };
  }

  atom<T>(name: string, initial: T, opts: StoreOptions<T> = {}): Atom<T> {
    const existing = this.hub.get(name);
    let s: StoreRec;
    if (existing && existing.kind === "atom") {
      s = existing;
      if (opts.resync || opts.describe || opts.hold !== undefined) s.opts = { ...s.opts, ...(opts as StoreOptions<unknown>) };
    } else {
      s = this.hub.register(name, "atom", initial, opts as StoreOptions<unknown>);
      this.miner.noteValues(s.leaves);
    }
    return this.handle<T>(s);
  }

  guard<T>(name: string, io: StoreIO<T>, opts: StoreOptions<T> = {}): Guarded<T> {
    const s = this.hub.register(name, "guard", io.get(), opts as StoreOptions<unknown>, io as StoreIO<unknown>);
    this.miner.noteValues(s.leaves);
    return this.handle<T>(s);
  }

  adapter<T>(name: string, io: AdapterIO<T>, opts: StoreOptions<T> = {}): AdapterHandle<T> {
    const sio: StoreIO<unknown> = {
      get: () => io.get(),
      set: (v) => {
        if (!io.set) throw new Error(`store ${name} cannot be written by GenClass`);
        io.set(v as T);
      },
    };
    if (io.subscribe) sio.subscribe = (fn) => io.subscribe!(fn);
    const s = this.hub.register(name, "adapter", io.get(), opts as StoreOptions<unknown>, sio);
    this.miner.noteValues(s.leaves);
    s.writable = typeof io.set === "function";
    const hub = this.hub;
    const rt = this;
    return {
      name,
      propose(w) {
        const commit = (next: unknown) => w.commit(next as T);
        if (rt.destroyed) {
          const next = w.fn ? w.fn(io.get()) : (w.value as T);
          hub.write(s, next, null, null, commit);
          return;
        }
        const pw: { fn?: (p: unknown) => unknown; value?: unknown; commit: (n: unknown) => void } = { commit };
        if (w.fn) pw.fn = w.fn as (p: unknown) => unknown;
        else pw.value = w.value;
        hub.propose(s, pw);
      },
      flush() {
        if (hub.holdWrites && s.queue.length) hub.flushQueue(s);
      },
      dispose() {
        if (hub.get(name) === s) hub.unregister(name);
      },
    };
  }

  private handle<T>(s: StoreRec): Atom<T> {
    const hub = this.hub;
    const rt = this;
    const atom: Atom<T> = {
      name: s.name,
      get: () => {
        // holdWrites: inside the writing chain, read your own pending writes
        if (hub.holdWrites && s.queue.length) {
          const amb = rt.ctx.peek();
          const op = amb instanceof LazyOp ? amb.nearest : amb;
          const v = hub.pendingView(s, op ? op.root ?? op.id : null);
          if (v !== undefined) return v as T;
        }
        return hub.read(s) as T;
      },
      set(next: T | ((prev: T) => T)) {
        if (rt.destroyed) {
          const v = typeof next === "function" ? (next as (p: T) => T)(hub.read(s) as T) : next;
          hub.write(s, v, null, null);
          return;
        }
        if (typeof next === "function") hub.propose(s, { fn: next as (p: unknown) => unknown });
        else hub.propose(s, { value: next });
      },
      update(fn: (prev: T) => T) {
        this.set(fn);
      },
      subscribe(fn: (v: T) => void) {
        const f = fn as (v: unknown) => void;
        s.subs.add(f);
        return () => s.subs.delete(f);
      },
    };
    hub.knownBy(s, atom.subscribe);
    return atom;
  }

  expect(name: string, predicate: () => boolean): () => void {
    return this.miner.addExpect(name, predicate);
  }

  async ask<Q extends Question>(q: Q, opts: AskOptions = {}): Promise<AnswerOf<Q>> {
    if (this.destroyed) throw new GenClassUnavailableError("destroyed", "this GenClass runtime was destroyed");
    const p = this.decider;
    if (!p) throw new GenClassUnavailableError("off", "GenClass has no model (model: false)");
    const wait = p.status.state !== "ready" || !this.sit ? this.ready.then(() => p.asks?.()) : p.asks?.();
    if (wait) {
      if (opts.timeoutMs !== undefined) {
        let h: unknown;
        const to = new Promise<never>((_, rej) => {
          h = this.clock.setTimeout(() => rej(new GenClassUnavailableError("timeout", "the model did not load in time")), opts.timeoutMs!);
        });
        try {
          await Promise.race([wait, to]);
        } finally {
          this.clock.clearTimeout(h);
        }
      } else await wait.catch((e) => Promise.reject(new GenClassUnavailableError("error", `the model failed to load: ${(e as Error)?.message ?? e}`)));
    }
    if (this.destroyed) throw new GenClassUnavailableError("destroyed", "this GenClass runtime was destroyed");
    if (p.status.state !== "ready") throw new GenClassUnavailableError("error", `the model is ${p.status.state}`);
    const about = opts.about ?? "now";
    const built = this.build({ trigger: "ask", about });
    const questions = { answer: q } as Record<string, Question>;
    const sub = this.queue.submit(
      { trigger: "ask", state: built.situation.state, questions, priority: 1, subject: built.subjectRef },
      opts.timeoutMs !== undefined ? this.clock.now() + opts.timeoutMs : undefined,
    );
    let res;
    if (opts.timeoutMs !== undefined) {
      let h: unknown;
      const to = new Promise<null>((resolve) => {
        h = this.clock.setTimeout(() => resolve(null), opts.timeoutMs!);
      });
      res = await Promise.race([sub, to]);
      this.clock.clearTimeout(h);
      if (!res) throw new GenClassUnavailableError("timeout", "the model did not answer in time");
    } else res = await sub;
    if (!res || !res.answers.answer) throw new GenClassUnavailableError("error", "the model could not answer");
    return res.answers.answer as AnswerOf<Q>;
  }

  async decide<L extends string>(question: string, options: Record<L, string>, opts?: AskOptions): Promise<L> {
    const a = await this.ask({ type: "choice", instructions: question, criteria: options as Record<string, string> }, opts);
    return (a as ChoiceAnswer).choice as L;
  }

  on<K extends keyof RuntimeEvents>(type: K, fn: (v: RuntimeEvents[K]) => void): () => void {
    const set = this.listeners[type] as Set<(v: RuntimeEvents[K]) => void>;
    set.add(fn);
    if (type === "report") {
      // route reports to listeners too
    }
    return () => set.delete(fn);
  }

  private fire<K extends keyof RuntimeEvents>(type: K, v: RuntimeEvents[K]): void {
    for (const fn of [...(this.listeners[type] as Set<(v: RuntimeEvents[K]) => void>)]) {
      try {
        const r = fn(v) as unknown;
        if (type === "report" && (v as Report).error) this.errorLines.answered(r);
      } catch (e) {
        this.log(`listener for ${type} failed`, e);
      }
    }
  }

  op<T>(name: string, fn: () => Promise<T> | T, meta?: Record<string, unknown>): Promise<T> {
    const detail = typeof meta?.detail === "string" ? meta.detail : undefined;
    const o = this.startOp("task", name, { ...(detail ? { detail } : {}), ...(meta ? { meta } : {}) });
    let r: Promise<T> | T;
    try {
      r = this.ctx.run(o, fn);
    } catch (e) {
      this.endOp(o, "error", { errorText: (e as Error)?.message ?? String(e) });
      return Promise.reject(e);
    }
    return Promise.resolve(r).then(
      (v) => {
        this.endOp(o, "ok");
        this.ctx.stick(o);
        return v;
      },
      (e) => {
        this.endOp(o, "error", { errorText: (e as Error)?.message ?? String(e) });
        this.ctx.stick(o);
        throw e;
      },
    );
  }

  /**
   * One call of a protect()ed function (src/protect.ts): runs fn inside a "task" op named `name`, like op(), but
   * keeps sync results sync. A sync value or a non-native thenable is returned as it is; a native promise is replaced
   * by a new one that settles the same way (as op() does). Never throws on its own: anything that goes wrong in the
   * bookkeeping falls back to calling fn directly.
   */
  runProtected<R>(name: string, fn: (...a: unknown[]) => R, self: unknown, args: unknown[]): R {
    let o: OpRec | null = null;
    try {
      if (!this.destroyed) {
        o = this.startOp("task", name);
        o.fn = name;
      }
    } catch {
      o = null;
    }
    if (!o) return fn.apply(self, args);
    const op = o;
    const end = (status: "ok" | "error", e?: unknown) => {
      try {
        this.endOp(op, status, status === "error" ? { errorText: (e as Error)?.message ?? String(e) } : {});
      } catch {
        /* bookkeeping never breaks the app */
      }
    };
    let r: R;
    try {
      r = this.ctx.run(op, () => fn.apply(self, args));
    } catch (e) {
      end("error", e);
      throw e;
    }
    // A native promise (any async function): return the promise its settlement chains to, as op() does, so an
    // unhandled rejection still surfaces as one and a handled one never does. Other thenables (query builders that
    // run on .then(), custom deferreds) are returned untouched and never touched: the op ends now.
    if (!(r instanceof Promise)) {
      end("ok");
      return r;
    }
    try {
      return (r as Promise<unknown>).then(
        (v) => {
          end("ok");
          this.stickSafe(op);
          return v;
        },
        (e: unknown) => {
          end("error", e);
          this.stickSafe(op);
          throw e;
        },
      ) as R;
    } catch {
      end("ok");
      return r;
    }
  }

  private stickSafe(op: OpRec): void {
    try {
      this.ctx.stick(op);
    } catch {
      /* ignore */
    }
  }

  /** The ambient op without materializing a lazy timer op (no op ids consumed). */
  private ambientNoMaterialize(): OpRec | null {
    const c = this.ctx.peek();
    return c instanceof LazyOp ? c.nearest : c;
  }

  /** The outermost protect()ed function in op's cause chain, or undefined. */
  protectedFnOf(op: OpRec | null | undefined): string | undefined {
    let found: string | undefined;
    let x: OpRec | undefined = op ?? undefined;
    for (let n = 0; x && n < 256; n++) {
      if (x.fn !== undefined) found = x.fn;
      x = x.cause !== undefined ? this.ops.get(x.cause) : undefined;
    }
    return found;
  }

  emit(name: string, data?: Record<string, unknown>): void {
    const op = this.ctx.op();
    const d: Record<string, unknown> = {};
    if (data) {
      for (const [k, v] of Object.entries(data)) d[k] = this.redactFn(k, v);
      d.summary = truncate(
        Object.entries(d)
          .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
          .join(" "),
        80,
      );
    }
    this.events.push(this.clock.now(), "custom", name, { ...(op ? { op: op.id } : {}), ...(data ? { data: d } : {}) });
  }

  /** `e`, `el`: the event it was and the element, where the page told it (observe/dom-user.ts). */
  user<T>(action: UserAction, handler?: () => T, e?: Event, el?: Element | null): T | undefined {
    const t = this.clock.now();
    const a: UserAction = { ...action, kind: action.kind ?? (action as { action?: string }).action ?? "action" };
    const target = a.target ?? "";
    let value = a.value;
    if (value !== undefined && (a.sensitive || this.redactFn(target, value, "input") !== value)) value = "[redacted]";
    const detail = value !== undefined ? JSON.stringify(truncate(String(value), 40)) : undefined;
    const name = `${a.kind}${target ? ` ${target}` : ""}`;
    this.acts.add();
    const op = this.startOp("user", name, { cause: null, instant: true, ...(detail ? { detail } : {}), meta: { action: { ...a, ...(value !== undefined ? { value } : {}) } } });
    // a second press that is kept from the app is nothing the visitor did
    if (e && this.second?.heard(op, a, e, el)) return undefined;
    this.visit?.did(op, a, e, el);
    if (this.enabledState === "on") this.flow((f) => f.onUser(op));
    const last = this.lastTyping;
    if (a.kind === "type" && last && last.target === target && t - last.t <= TYPING_BURST_MS && this.lastUserEvent === last.e) {
      const e = last.e;
      const d = e.data as Record<string, unknown>;
      d.count = (d.count as number) + 1;
      d.value = detail;
      d.lastT = t;
      e.op = op.id;
      last.t = t;
      this.events.touch(e);
    } else {
      const e = this.events.push(t, "user", name, { op: op.id, data: { kind: a.kind, target, ...(detail ? { value: detail } : {}), count: 1, first: op.id } });
      this.lastUserEvent = e;
      this.lastTyping = a.kind === "type" ? { e, target, t } : null;
    }
    this.ctx.stickUser(op);
    if (!handler) return undefined;
    return this.ctx.run(op, handler);
  }
  private lastUserEvent: RtEvent | null = null;

  reportError(error: unknown, info: { source?: string } = {}): void {
    this.takeError(error, "reported", info);
  }

  /** An error the page's own events do not bring: its report line, then what an error always was here. */
  private takeError(error: unknown, how: "uncaught" | "reported", info: { source?: string }): void {
    if (this.destroyed) return;
    try {
      this.errorLines.note(error, how, info.source)?.();
    } catch (e) {
      this.log("reporting an error failed", e);
    }
    this.noteError(error, info);
  }

  /** The report lines of errors (src/observe/errors.ts): a fact, told without the model and without an action. */
  readonly errorLines = new ErrorLines({
    clock: { now: () => this.clock.now(), setTimeout: (f, ms) => this.clock.setTimeout(f, ms), clearTimeout: (h) => this.clock.clearTimeout(h), afterTask: (f) => this.clock.afterTask(f) },
    host: () => (this.global.location as Location | undefined)?.host,
    before: (now) => this.beforeError(now),
    waiting: (t) => [...this.ops.inFlight].some((o) => o.start <= t && (o.kind === "fetch" || o.kind === "xhr")),
    clean: (t) => String(this.redactFn("error.message", scrub(t))),
    tell: (r, line, op, n = 1) => {
      const say = (stays?: boolean) => {
        if (this.destroyed || stays === false) return;
        this.sum.s.errors += n;
        if (line) this.emitReport({ kind: "error", message: line, error: r! }, op);
        else if (r) this.reporter.again(r);
      };
      // nobody caught what broke off as the page was left
      const cut = this.brokeOff(this.ops.get(r?.after[0]?.op ?? 0));
      if (cut) this.whenStaying(cut, say);
      else if (cut !== null) say();
    },
  });

  /**
   * What an error came after: the request and the visitor's action it was thrown under. With no operation known (the
   * browser tells of a rejection in a task of its own), the last request that ended and the last action, a second ago
   * at most.
   */
  private beforeError(now: number): Before | null {
    const op = this.ctx.op();
    if (this.paused || this.destroyed || this.enabledState !== "on" || this.effectiveMode(op) === "off") return null;
    if (this.scope === "functions" && this.protectedFnOf(op) === undefined) return null;
    const chain = op ? [op, ...this.ops.ancestors(op)] : [];
    if (!op)
      for (let id = this.ops.peekNextId - 1, n = 0; n < 200 && chain.length < 2; id--, n++) {
        const o = this.ops.get(id);
        if (!o || o.genclass || now - (o.end ?? -Infinity) > 1000 || (o.kind === "user") === !chain.length) continue;
        chain.push(o, ...this.ops.ancestors(o));
      }
    const after = [chain.find((o) => o.kind === "fetch" || o.kind === "xhr" || o.kind === "ws"), chain.find((o) => o.kind === "user")].filter((o) => o !== undefined);
    const ids = new Set(chain.map((o) => o.id));
    const act = [...this.actionsBuf].reverse().find((a) => a.ok && ids.has((this.explainMap.get(a.id)?.decision.subjectRef?.op ?? -1) as number));
    return { op, after, action: act && { id: act.id, action: act.action } };
  }

  /** What an error is to the trace, the breaker and the model: the "error" decision (a rollback of what it left half done). */
  noteError(error: unknown, info: { source?: string } = {}): void {
    if (this.destroyed) return;
    const e = normalizeError(error, info.source);
    const op = this.ctx.op();
    const t = this.clock.now();
    const rec: { key: string; t: number; op?: number } = { key: e.key, t };
    if (op) rec.op = op.id;
    this.errorsRecent.push(rec);
    while (this.errorsRecent.length > 64 || (this.errorsRecent.length && t - this.errorsRecent[0].t > 10_000)) this.errorsRecent.shift();
    this.events.push(t, "error", e.name, { ...(op ? { op: op.id } : {}), data: { message: `${e.name}: ${truncate(e.message, 120)}`, ...(e.source ? { source: e.source } : {}) } });
    const ctl: Controller = {
      passive: () => undefined,
      run: (action) => {
        if (action === "rollback" && op) return this.revertChain(op, "error");
        throw new Error(`unsupported action ${action}`);
      },
      block: () => (op ? this.chainBlock(op) : null),
    };
    if (op) this.breakerImpl?.error([op, ...this.ops.ancestors(op, 8)].map((x) => x.name));
    this.trigger({ trigger: "error", error: e, op: op ?? null }, ctl, { hold: false, priority: 0 });
  }

  use(plugin: Plugin): () => void {
    if (this.plugins.has(plugin)) return () => this.unuse(plugin);
    const entry: { cleanup?: () => void } = {};
    this.plugins.set(plugin, entry);
    for (const a of plugin.actions ?? []) this.customActions.push(a);
    for (const q of plugin.questions ?? []) this.standing.push(q);
    if (plugin.setup) {
      try {
        const c = plugin.setup(this.pluginApi());
        if (typeof c === "function") entry.cleanup = c;
      } catch (e) {
        this.log(`plugin ${plugin.name} setup failed`, e);
      }
    }
    return () => this.unuse(plugin);
  }

  private unuse(plugin: Plugin): void {
    const entry = this.plugins.get(plugin);
    if (!entry) return;
    this.plugins.delete(plugin);
    this.customActions = this.customActions.filter((a) => !(plugin.actions ?? []).includes(a));
    this.standing = this.standing.filter((q) => !(plugin.questions ?? []).includes(q));
    try {
      entry.cleanup?.();
    } catch {
      /* ignore */
    }
  }

  private pluginApi(): PluginApi {
    return {
      runtime: this,
      clock: this.clock,
      emit: (name, data) => this.emit(name, data),
      recordOp: (kind, name, meta) => {
        const o: Omit<StartOpts, "startSeq" | "t"> = {};
        if (meta?.detail) o.detail = meta.detail;
        if (meta?.identity) o.identity = meta.identity;
        if (meta?.data) o.meta = meta.data;
        return this.startOp(kind, name, o).id;
      },
      endOp: (id, status = "ok", info) => {
        const op = this.ops.get(id);
        if (!op) return;
        const eo: EndOpts = {};
        if (info?.code !== undefined) eo.code = info.code;
        if (info?.error !== undefined) eo.errorText = (info.error as Error)?.message ?? String(info.error);
        this.endOp(op, status, eo);
      },
      runInOp: (id, fn) => {
        const op = this.ops.get(id);
        return op ? this.ctx.run(op, fn) : fn();
      },
      user: (a, h) => this.user(a, h),
      reportError: (e, i) => this.reportError(e, i),
      on: (t, fn) => this.on(t, fn),
      stores: { names: () => [...this.hub.stores.keys()], get: (n) => (this.hub.get(n) ? this.hub.read(this.hub.get(n)!) : undefined) },
    };
  }

  action(def: ActionDef): () => void {
    this.customActions.push(def);
    return () => {
      this.customActions = this.customActions.filter((a) => a !== def);
    };
  }

  question(def: StandingQuestion): () => void {
    this.standing.push(def);
    return () => {
      this.standing = this.standing.filter((q) => q !== def);
    };
  }

  situation(trigger?: TriggerKind): Situation {
    if (trigger && trigger !== "ask" && this.lastBuilt[trigger]) return this.lastBuilt[trigger]!.situation;
    if (!this.sit) {
      this.wantSit();
      const say = "GenClass is still loading what writes a situation down; ask again in a moment";
      return { trigger: trigger ?? "ask", subject: "the app right now", state: { trigger: say }, questions: {}, actions: [], salient: false, facts: [], compact: false, budget: this.situationBudget() };
    }
    const built = this.build({ trigger: "ask", about: "now" });
    if (trigger && trigger !== "ask") return { ...built.situation, trigger };
    return built.situation;
  }

  /**
   * Telemetry (src/telemetry): what explain() has plus whether the subject waited, and whether automatically
   * discovered state had been recorded (its text then stays out of telemetry: it was not registered by the app). Internal.
   */
  decisionInfo(id: string): { situationText: string; held: boolean; budget: number; compact: boolean; gates: EffectiveGates; autoState: boolean; route?: string } | null {
    const r = this.explainMap.get(id);
    return r ? { situationText: r.situationText, held: r.held, budget: r.budget, compact: r.compact, gates: r.gates, autoState: r.autoState, route: r.route } : null;
  }

  /** Some automatically discovered store has recorded a write. */
  private discoveredWrites(): boolean {
    if (!this.discovered) return false;
    for (const s of this.hub.stores.values()) if (s.source && s.version > 0) return true;
    return false;
  }

  /** Run fn first when the runtime is destroyed (telemetry's final flush). Internal. */
  addTeardown(fn: () => void): void {
    this.teardowns.push(fn);
  }

  private tapFailOpen(reason: string, trigger: TriggerKind): void {
    try {
      this.tap?.failOpen?.(reason, trigger);
    } catch {
      /* telemetry never breaks the runtime */
    }
  }

  explain(id: string): Explanation | null {
    const r = this.explainMap.get(id);
    if (!r) return null;
    const d = r.decision;
    // the tier recorded at decision time (the gates it was decided with): the same as the "detect" event and the console
    const sit = this.sit!; // (a decision was made)
    const message = r.action ? sit.interventionLine(d, r.action) : d.detection ? sit.detectionLine(d) : sit.decisionLine(d);
    const e: Explanation = { message, decision: d, situationText: r.situationText, facts: r.facts, timeline: r.timeline, answers: r.answers, gates: r.gates };
    if (r.action) {
      e.action = r.action;
      e.changed = r.action.changed;
    }
    return e;
  }

  history(n?: number): RtEvent[] {
    return this.events.last(n);
  }

  decisions(n = DECISIONS_KEPT): Decision[] {
    return this.decisionsBuf.slice(-n);
  }

  interventions(n = DECISIONS_KEPT): ActionRecord[] {
    return this.actionsBuf.slice(-n);
  }

  audit(n?: number): AuditEntry[] {
    return this.auditLog.list(n);
  }

  inflight(): Op[] {
    return [...this.ops.inFlight];
  }

  setMode(mode: Mode): void {
    if (mode !== "observe" && mode !== "guard" && mode !== "heal") return;
    const from = this._mode;
    this._mode = mode;
    this.computeScope();
    if (mode === "observe") this.releaseHolds();
    this.auditControl("setMode", from, mode);
    this.emitReport({ kind: "status", message: `[GenClass] Mode set to ${mode}.` });
    this.fire("status", this.status);
  }

  pause(): void {
    if (!this.paused && !this.destroyed) this.auditControl("pause");
    this.paused = true;
    this.hub.gating = false;
    this.releaseHolds();
  }

  resume(): void {
    if (this.destroyed) return;
    if (this.paused) this.auditControl("resume");
    this.paused = false;
    this.hub.gating = true;
    this.wake();
  }

  get isPaused(): boolean {
    return this.paused;
  }

  destroy(): void {
    if (this.destroyed) return;
    for (const look of this.answers) look(true);
    for (const tell of this.broken.keys()) tell(true);
    this.flushLearn(); // a pending save is written, not lost (an SPA that re-inits)
    this.paused = true; // (what the app does when it hears of what was held is not held any more)
    this.hub.gating = false;
    this.releaseHolds();
    for (const t of this.teardowns.splice(0)) {
      try {
        t();
      } catch {
        /* ignore */
      }
    }
    this.destroyed = true;
    this.queue.dispose();
    this.cache.clear();
    this.deliveryAnalysis.clear();
    this.deferred = [];
    this.errorLines.dispose();
    this.reporter.dispose();
    this.flows?.dispose();
    if (this.flowsTimer !== null) this.clock.clearTimeout(this.flowsTimer);
    this.flowsTimer = null;
    this.flowsReadyResolve();
    this.auditLog.drain(); // entries recorded so far reach the audit sink (rt.audit() keeps working after destroy)
    if (this.settleTimer !== null) this.clock.clearTimeout(this.settleTimer);
    if (this.persistTimer !== null) this.clock.clearTimeout(this.persistTimer);
    for (const u of this.uninstall.reverse()) {
      try {
        u();
      } catch {
        /* ignore */
      }
    }
    this.uninstall = [];
    for (const p of [...this.plugins.keys()]) this.unuse(p);
    for (const s of this.hub.stores.values()) s.unsubscribeIO?.();
    this.ctx.clear();
    if (this.ownsDecider) {
      try {
        this.decider?.dispose?.();
      } catch {
        /* ignore */
      }
    }
  }

  // ---------------------------------------------------------------------------------------------- misc

  private log(msg: string, e?: unknown): void {
    if (!this.debug) return;
    const con = (globalThis as { console?: Console }).console;
    con?.debug?.(`[GenClass] ${msg}`, e ?? "");
  }

  /** Storage of this kind can be written (a probe key, set and removed; privacy modes and quotas throw). */
  private storageWorks(kind: "local" | "session"): boolean {
    const st = this.storage(kind);
    const k = `${this.learnKey}:probe`;
    try {
      if (!st) return false;
      st.setItem(k, "1");
      st.removeItem(k);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The stored learned state, when it has this format, this runtime version and this learn.version (anything else
   * is discarded, never migrated): flows always, transition profiles only when they are persisted (explicit
   * learn.persist). Then this page load's session ordinal.
   */
  private loadLearn(): void {
    const st = this.storage(this.learnStore ?? "local");
    let stored = 0;
    let raw: string | null | undefined;
    let w: { format?: unknown; lib?: unknown; version?: unknown; sessions?: unknown; profiles?: unknown; flows?: unknown } | null = null;
    try {
      raw = st?.getItem(this.learnKey);
      w = raw ? JSON.parse(raw) : null;
    } catch {
      /* unreadable: discarded below */
    }
    try {
      if (w && typeof w === "object" && w.format === LEARN_FORMAT && w.lib === RUNTIME_VERSION && w.version === this.learnVersion) {
        if (this.persistProfiles) this.profiles.load(w.profiles);
        this.storedFlows = w.flows;
        if (typeof w.sessions === "number" && Number.isFinite(w.sessions) && w.sessions >= 0) stored = Math.floor(w.sessions);
      } else if (raw) {
        this.selfStorage = true;
        st?.removeItem(this.learnKey);
      }
    } catch {
      /* start over */
    } finally {
      this.selfStorage = false;
    }
    this.startSession(stored);
  }

  /**
   * This page load's session ordinal: a reload in the same tab continues the tab's session (its ordinal is kept in
   * sessionStorage), anything else is a new one (1 + the sessions stored). Without sessionStorage every page load is
   * a session.
   */
  private startSession(stored: number): void {
    this.storedSessions = stored;
    let s = stored + 1;
    const ss = this.learnStore === "local" ? this.storage("session") : undefined;
    const k = `${this.learnKey}:session`;
    try {
      const m = Number(ss?.getItem(k));
      if (Number.isInteger(m) && m >= 1 && m <= stored) s = m;
      else ss?.setItem(k, String(s));
    } catch {
      /* page loads count as sessions */
    }
    this.flowSession = s;
    if (this.flows) this.flows.session = s;
    // a new session is counted even when nothing is learned in it (the `response` kind needs the origin's sessions)
    if (s > stored) this.saveProfilesSoon();
  }

  private saveProfilesSoon(): void {
    if (this.persistTimer !== null || this.destroyed || !this.learnStore) return;
    this.persistTimer = this.clock.setTimeout(() => {
      this.persistTimer = null;
      this.writeLearn();
    }, 5000);
  }

  /** A pending save runs now (the page is hidden or unloading: the 5 s timer may never fire). */
  private flushLearn(): void {
    if (this.persistTimer === null) return;
    this.clock.clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.writeLearn();
  }

  private writeLearn(): void {
    if (!this.learnStore) return;
    const st = this.storage(this.learnStore);
    this.selfStorage = true;
    try {
      const json = this.serializeLearn();
      // a cap below the header stores nothing (and leaves no stale value behind)
      if (json === null) st?.removeItem(this.learnKey);
      else st?.setItem(this.learnKey, json);
    } catch {
      /* quota or privacy mode */
    } finally {
      this.selfStorage = false;
    }
  }

  /**
   * The learned state as stored (format, runtime version, learn.version, sessions, then profiles with hashed
   * user-action signatures when they are persisted, and flows without labels), within learn.maxBytes: the most-used
   * flows and the profiles with the most completions are kept, taken in turn. Only the stored copy is trimmed; what
   * is in memory stays as it is.
   */
  private serializeLearn(): string | null {
    const ver = this.learnVersion !== undefined ? `"version":${JSON.stringify(this.learnVersion)},` : "";
    const head = `{"format":${LEARN_FORMAT},"lib":${JSON.stringify(RUNTIME_VERSION)},${ver}"sessions":${Math.max(this.storedSessions, this.flowSession)},`;
    let left = this.learnMaxBytes - head.length - '"profiles":[],"flows":[]}'.length;
    if (left < 0) return null;
    // before the flow layer loads, the stored flows are written back as they were read
    const flows: { used?: unknown }[] = this.flows ? this.flows.toJSON() : Array.isArray(this.storedFlows) ? (this.storedFlows as { used?: unknown }[]).filter((f) => !!f && typeof f === "object") : [];
    const used = (f: { used?: unknown }) => (typeof f.used === "number" ? f.used : 0);
    const lists = [
      flows.sort((a, b) => used(b) - used(a)).map((f) => JSON.stringify(f)),
      this.persistProfiles ? this.profiles.toJSON().sort((a, b) => b.n - a.n).map((p) => JSON.stringify(p)) : [],
    ];
    const keep: string[][] = [[], []];
    const at = [0, 0];
    const open = [true, true];
    for (let turn = 0; open[0] || open[1]; turn = 1 - turn) {
      if (!open[turn]) continue;
      const item = lists[turn][at[turn]++];
      const cost = item === undefined ? Infinity : item.length + (keep[turn].length ? 1 : 0);
      if (cost > left) {
        open[turn] = false;
        continue;
      }
      keep[turn].push(item);
      left -= cost;
    }
    return `${head}"profiles":[${keep[1].join(",")}],"flows":[${keep[0].join(",")}]}`;
  }
}

/** A flow's route key (src/learn/flows.ts flowRoute, which is not loaded while the flow layer is off). */
function routeKey(route: string | undefined): string {
  return normalizePath((route ?? "/").split("?")[0].split("#")[0] || "/");
}

/** jsdom or happy-dom (an app's unit tests): learned state is not stored by default, so tests never share it. */
function testDom(glob: Record<string, unknown>): boolean {
  try {
    const ua = (glob.navigator as { userAgent?: unknown } | undefined)?.userAgent;
    return typeof ua === "string" && /\b(jsdom|happydom)\//i.test(ua);
  } catch {
    return false;
  }
}

export type { SituationDraft, BuiltSituation };
