// Types shared by the in-page world (src/world) and the Node harness (src/harness).

import type { AgainHow } from "../../../sim/src/app/again.js";

// ------------------------------------------------------------------------------------------- mock server

export type IdStyle = "num" | "uuid" | "slug" | "prefixed";
export type Envelope = "items" | "data" | "bare" | "results";

export interface CollectionSpec {
  name: string;
  /** URL segment (default: name). */
  path?: string;
  seed: Record<string, unknown>[];
  idStyle?: IdStyle;
  /** PUT/PATCH must carry the current `version` (body.version or If-Match), else 409 with the current item. */
  versioned?: boolean;
  /** Fields matched by ?q= (case-insensitive substring). */
  search?: string[];
  /** Fields filterable by ?<field>=<value>. */
  filters?: string[];
  /** Page size for ?page= / ?offset=&limit= (default 20). */
  pageSize?: number;
  envelope?: Envelope;
  /** Relative, non-idempotent actions: POST <base>/<path>/:id/<verb>. */
  actions?: Record<string, { inc?: string; by?: number; toggle?: string; set?: Record<string, unknown> }>;
  /** Publish changes on the WebSocket topic `<name>`. */
  live?: boolean;
  /** Requests need a valid bearer token (spec.auth). */
  protected?: boolean;
  /** Fields whose value must be unique across items: a create/update that collides answers 409. */
  unique?: string[];
  /** Fields a create must carry (non-empty): otherwise 422. */
  required?: string[];
  /** What PUT/PATCH answer: the whole item (default), only the fields sent, or nothing (204). */
  echo?: "item" | "sent" | "none";
  /** What POST answers: the item (default), only {id}, or nothing (201 without a body). */
  createEcho?: "item" | "id" | "none";
  /** PATCH body fields that ADD to an item field instead of setting it: { "delta": "qty" }. */
  adds?: Record<string, string>;
  /** Fields the server rewrites on create/update: trimmed, lower-cased, rounded to cents. */
  normal?: Record<string, "trim" | "lower" | "round2">;
}

/** How the messages of one live topic look and what a new connection gets. Key in ServerSpec.streams: the topic
 * ("orders", "docs/plan", "counters/likes"). A topic without an entry sends one JSON object {type, collection, id,
 * item, by?} per change and nothing on connect. */
export interface StreamSpec {
  /** Marks carried by each message, under the app's own field names. Absent = not carried. */
  seq?: string;
  mid?: string;
  rev?: string;
  at?: string;
  atUnit?: "ms" | "s" | "iso";
  /** The payload sits under this field, the marks beside it. Default: all in one object. */
  wrap?: string;
  /** "string": the payload under `wrap` is JSON inside a string. "array": the frame is [event, payload, ...marks]. */
  encode?: "object" | "string" | "array";
  /** Only the changed fields of an item are sent (with its id). */
  patch?: boolean;
  /** What a new connection receives before live messages. "since": what came after the cursor the client sends. */
  onConnect?: "nothing" | "since" | "all" | "snapshot" | { last: number };
  /** A {type:"ready"} message after what onConnect sends. */
  ready?: boolean;
  /** The client answers each message with {type:"ack", <seq|mid name>: value}; unanswered ones come again after 3 s. */
  ack?: boolean;
  /** Append-only: "created" messages only. */
  log?: boolean;
  /** EventSource: `event:` carries the type. */
  sseEvent?: boolean;
}

export interface ServerSpec {
  /** API prefix, e.g. "/api". */
  base: string;
  collections: CollectionSpec[];
  docs?: { name: string; init: Record<string, unknown>; versioned?: boolean; live?: boolean; protected?: boolean }[];
  counters?: { name: string; init: number; live?: boolean }[];
  auth?: { ttlMs: number; rotate: boolean };
  /** Cart summary endpoints over a cart collection with {productId, qty, price}. */
  cart?: { collection: string };
  /** Named server extensions implemented in src/world/ext (e.g. "conduit"). */
  ext?: string[];
  /** Extension options. */
  extOpts?: Record<string, unknown>;
  /** Response envelope for collections without their own. */
  envelope?: Envelope;
  /** The look of live topics that differ from the default (src/world/streams.ts). */
  streams?: Record<string, StreamSpec>;
}

// ------------------------------------------------------------------------------------------ chaos profile

export interface Lat {
  median: number;
  sigma: number;
}
export type OutageMode = "503" | "500" | "502" | "neterr" | "hang" | "empty";
export interface Window {
  start: number;
  end: number;
}
export interface NetProfile {
  ideal: boolean;
  byKind: Record<"read" | "write" | "auth" | "bulk", Lat>;
  /** Per-signature latency personalities. */
  latency: Record<string, Lat>;
  spikeP: number;
  spikeMul: [number, number];
  /** Random 5xx probability per request. */
  transientP: number;
  /** Probability a transient 5xx on a write happens after the write committed. */
  postCommitP: number;
  netErrP: number;
  /** A hung request answers 504 after this long. */
  gatewayMs: number;
  outages: (Window & { endpoints: string[] | "*"; mode: OutageMode })[];
  slow: (Window & { endpoints: string[] | "*"; mul: number })[];
  capacity?: { perSec: number; mode: "503" | "429" | "latency" };
  rateLimits: Record<string, { perSec: number; retryAfter: boolean }>;
  replicaLag?: { ms: number; p: number };
  bugs: (Window & { endpoint: string; kind: "drop-field" | "null-field" | "empty-list" | "html"; field: string })[];
  push: Lat;
  /** WebSocket drops (server closes with 1006 and refuses reconnects while down). */
  wsDrops: { t: number; downMs: number }[];
  // The troubles below are drawn only for apps that use the newer parts of the world (scenario.ts usesNewWorld).
  /** The page has no network: requests fail at once, sockets close, navigator.onLine is false. */
  offline?: Window[];
  /** The write was saved, its answer is lost or replaced by a gateway error. */
  savedLost?: { p: number; codes: ("502" | "503" | "504" | "neterr")[] };
  /** The business says no (ideal run too: the page of a truthful app says so). `p`: share of the different
   * writes, on about half of the endpoints. */
  refusals?: { p: number; kinds: { status: number; message: string }[] };
  /** Access tokens stop working at these times, their time to live not over (ideal run too). */
  revoke?: number[];
  /** What goes wrong between the server and one connection, per message; `restarts`: the numbering begins again. */
  stream?: { dupP: number; lateP: number; lostP: number; fillP: number; overlap: number; restarts: number[]; /** So many of the last messages come again after a reconnect that asks for nothing. */ again?: number };
  /** Yardsticks for a design, never an ordinary run (src/world/whatif.ts). */
  whatif?: string[];
}

// ----------------------------------------------------------------------------------------- user session

export type StepKind = "click" | "dblclick" | "type" | "clear" | "select" | "check" | "key" | "hover";

export interface Step {
  i: number;
  /** Scheduled virtual time (ms). The driver runs a step at max(t, previous step done). */
  t: number;
  kind: StepKind;
  /** CSS selector; ">>>" descends into shadow roots. */
  sel: string;
  /** Keep only elements whose text contains this. */
  text?: string;
  /** Which match (index into the matches, modulo their count); default 0. */
  nth?: number;
  /** type: text to type; select: option value or label. */
  value?: string;
  key?: string;
  /** Per-key delays for typing (ms between keystrokes). */
  keyMs?: number[];
  /** Typing: clear the field first. */
  clear?: boolean;
  /** Typing: press Enter at the end. */
  enter?: boolean;
  intent: { key: string; mode: "replace" | "accumulate"; affordance: string };
  /** A repeat with no new intent (double click, impatient re-click). Skipped in the ideal run. */
  accidental?: boolean;
  repeatOf?: number;
  /** A repeat that is meant (sim/src/app/again.ts): the same spot pressed again, `of` the first of these presses.
   * `look`: only once the page shows something new there (or nothing for a long time). */
  again?: { of: number; how: AgainHow; look?: boolean };
  /** Only run if a request is in flight (impatient re-click), or if nothing came of the press before it: its request
   * failed, or is still not answered after a long time (never in the ideal run). */
  when?: "inflight" | "failed";
  /** Wait up to this long (ms) for the element to appear. Default 2000. */
  waitMs?: number;
  /** Visible-element precondition checked when the step runs (skip at once when absent). */
  requires?: string;
  requiresText?: string;
  /** Index of the first step of this follow-up chain: when that step was skipped, this one is skipped too. */
  head?: number;
  /** Affordances one of which must have actually run before (manifest `after`); otherwise skipped at run time. */
  after?: string[];
  /** Affordances made unavailable again once this step ran (manifest `resets`). */
  resets?: string[];
  /** Alternatives the ideal run's user takes, in order, when this step cannot be taken (precondition, missing
   * element, `after`); every other run reuses the ideal run's pick (RunConfig.altPicks). */
  alts?: Omit<Step, "i" | "t" | "alts">[];
}

export interface ExternalEvent {
  t: number;
  /** Only items whose fields match (e.g. { kind: "sensor" }). */
  where?: Record<string, unknown>;
  kind: "create" | "update" | "delete" | "action" | "doc" | "counter";
  target: string;
  /** update/delete/action: index of the item (modulo the collection size at that time). */
  index?: number;
  data?: Record<string, unknown>;
  verb?: string;
  by?: number;
}

// ------------------------------------------------------------------------------------------- run config

/** How a page runs GenClass (apps/_shared/way.ts). wired: the app hands it its stores; installed: one line, nothing is
 * handed over, automatic state discovery is on; bare: the same plain stores without GenClass. */
export type Way = "wired" | "installed" | "bare";

export interface RunConfig {
  runId: string;
  seed: number;
  app: string;
  ideal: boolean;
  /** decision index -> forced action. */
  forced: [number, string][];
  /** Exploration probability (diagnosis != expected; a quarter elsewhere). 0 = none. */
  explore: number;
  /** Record full decision states (base run). */
  record: boolean;
  /** Second presses that nobody meant are kept from the app, but for some of a base run; in a counterfactual run those
   * after decision `fpUpTo` (sim/src/run/runner.ts RunOptions.handled). */
  handled?: boolean;
  /** Record fingerprints of decisions <= this index (counterfactual runs). -1: none. */
  fpUpTo: number;
  tStop: number;
  /** Record snapshots from this virtual time (earlier ones only as the latest state before it). */
  snapFrom: number;
  future?: { k: number; salt: number; t: number };
  server: ServerSpec;
  net: NetProfile;
  steps: Step[];
  external: ExternalEvent[];
  vocab: { diagnoses?: Record<string, string>; actions?: Record<string, string> } | null;
  budget: number;
  modelMs: number;
  /** The runtime's holdBudgetMs (sim/src/run/rt.ts uses the same value). */
  holdMs: number;
  variant: Record<string, unknown>;
  domRoot: string;
  errorSelector: string;
  /** The page's text says what is pressed, checked, selected or current (apps of the newer world). */
  marks?: boolean;
  epoch: number;
  /** Runtime observers (real ones, minus nondeterministic perf). */
  observe: Record<string, boolean>;
  /** Integration of the runtime for this app ("stores" | "observe"). */
  integration: string;
  /** Default "wired". Any other: the harness reads the app's own stores itself (world/own.ts). */
  sight?: Way;
  /** Not wired: the app was built with its Redux or Zustand devtools on. */
  devtools?: boolean;
  /**
   * What the visitor learned in another run of this visit (its `came`). A bare page has no trace that says which requests
   * his press started, so there he would not notice that nothing came of it.
   */
  came?: string[];
  /** Run the initial load at this time (ms). */
  loadAt: number;
  /** Runtime mode for non-ideal runs (default "heal"; debugging only). */
  mode?: string;
  /** Divergence weights from the manifest ("store" or "store.field"); diagnosis ignores fields weighted <= 0.1. */
  weights?: Record<string, number>;
  /** Intent pins from the ideal run: step index -> identity tokens of the item the ideal user acted on. Other runs
   * act on the visible element whose item matches best (the same intent), not on the same list position. */
  pins?: Record<number, string[]>;
  /** Recovery chains (manifest `recover` affordances). */
  recover?: Step[][];
  /** Ideal run's alternative picks: step index -> alt index (-1 = the step itself, -2 = not done: a press again on
   * purpose with nothing left to press). */
  altPicks?: Record<number, number>;
  /** The visitor has a touch screen: the same presses, by finger. */
  touch?: boolean;
  /** The visitor uses the keyboard: Enter on a button or a link, Space on a box. */
  keys?: boolean;
  /** A whole visit with the library as an app has it: its defaults, this mode, nothing forced. `model`: "none" (nothing
   * decides), "own" (the library's default model, in the page) or "remote" (Runner.run's `decide` answers, `ms` of
   * virtual time after the question; `gate`: that model's own thresholds). `off`: the library sees nothing, as if it
   * were not there; `init`: more options of the app's own init (aggressiveness, policy). */
  visit?: { mode: "observe" | "guard" | "heal"; model: "none" | "own" | "remote"; ms?: number; gate?: unknown; off?: boolean; init?: Record<string, unknown>; /** Yardsticks: the world itself keeps second presses from the app (sim/src/run/presses.ts), all that could be, the accidental ones, or of these only those less than (quick) or from 0.3 s on (slow). */ presses?: "all" | "accidental" | "quick" | "slow"; /** What the world itself does, as a ceiling for a design (src/world/whatif.ts). */ whatif?: string[]; /** The page never gets these pushed messages: what they do. Numbers: their places in RunResult.odd. */ without?: "copies" | "older" | "both" | number[] };
  /** What the runtime kept of earlier visits in this tab (RunResult.learned of those runs). */
  learned?: string;
  /** Base run: probe runtime.situation("ask") at these times (developer-question rows). */
  askTimes?: number[];
}

/** Facts about the trace at an ask probe (same shape as sim/src/run/runner.ts AskFacts). */
export interface AskFacts {
  now: number;
  inflight: { sig: string; method: string; age: number; write: boolean; feature: string }[];
  recent: { sig: string; method: string; status?: number; outcome: string; t: number; td: number }[];
  lastUserAt: number;
  userWaitingMs: number;
  stores: Record<string, unknown>;
  errorsShown: number;
  lastSave?: { ok: boolean; t: number };
  route: string;
}

// ------------------------------------------------------------------------------------------- run result

export interface SnapshotRec {
  t: number;
  /** Changed stores only (JSON strings); reconstruct by carrying forward. */
  s?: Record<string, string>;
  /** Visible DOM text lines (when changed). */
  d?: string[];
  /** Error UI elements present. */
  e?: number;
}

export interface NetRec {
  id: number;
  method: string;
  url: string;
  sig: string;
  t0: number;
  /** Arrival at the server. */
  ta?: number;
  /** Delivered to the client. */
  td?: number;
  status?: number;
  outcome: "pending" | "ok" | "http-error" | "neterr" | "aborted" | "hang" | "timeout";
  cause?: string;
  committed?: boolean;
  slowCause?: string;
  idempotent: boolean;
  transport: "fetch" | "xhr";
  /** Runtime op id (when correlated). */
  rtOp?: number;
  /** Harness step that is the root cause (when known). */
  step?: number;
  bodyKey: string;
  dedupedOf?: number;
  /** The request carried an Idempotency-Key header. */
  idem?: boolean;
}

export interface DecisionRec {
  k: number;
  t: number;
  trigger: string;
  actions: string[];
  chosen: string;
  explored: boolean;
  diagnosis?: string;
  diagWhy?: string;
  diagTrace?: string;
  /** The subject repeats an accidental user step (double click, impatient re-click). */
  repeat?: boolean;
  /** request: an identical request is in flight or answered in the last 10 s. */
  twin?: boolean;
  /** Hash of JSON([trigger, state, questions]). */
  fp: string;
  state?: Record<string, unknown>;
  questions?: Record<string, unknown>;
  /** The Reflex model's inputs (packages/runtime/src/reflex/features.ts); unknown quantities are absent. */
  features?: Record<string, number>;
  subject: Record<string, unknown>;
}

/** A press that came again on the same spot. */
export interface PressAgain {
  step: number;
  t: number;
  /** "double" and "impatient": by accident. "own": a step of its own, on the same spot by chance (only when asked about). */
  how: "double" | "impatient" | "own" | AgainHow;
  /** Since the press before it on that spot. */
  gap: number;
  /** What was pressed: its kind, and whether another element stands there by now. */
  on: string;
  moved?: boolean;
  /** It was disabled: the app hears nothing of the press. */
  off?: boolean;
  /** Requests the presses before it on this spot had caused by then; `later`: none, and there was one afterwards. */
  sent?: number;
  later?: boolean;
  /** The library was asked about it, and did this. */
  ran?: string;
}
/** Nobody meant it. */
export const accidental = (p: Pick<PressAgain, "how">): boolean => p.how === "double" || p.how === "impatient";

export interface RunResult {
  runId: string;
  ok: boolean;
  error?: string;
  tStop: number;
  tasks: number;
  realMs: number;
  decisions: DecisionRec[];
  snapshots: SnapshotRec[];
  initial: SnapshotRec;
  net: NetRec[];
  server: ServerSnap;
  serverTimeline?: { t: number; server: ServerSnap }[];
  errorEpisodes: number[];
  /** Proposed writes that put an error message into a store (counted even when GenClass drops the write). */
  errorWrites?: number[];
  /** Steps skipped because their element never appeared (blocked user intents). */
  skippedAt?: number[];
  uncaught: number[];
  /** Pending intervals of requests rooted in a user step: [start, end|null]. */
  userOps: [number, number | null][];
  stepsRun: number;
  stepsSkipped: number;
  /** Skipped steps by reason (missing = blocked intent; precondition, chain, not-inflight = harmless). */
  skipWhy?: Record<string, number>;
  /** Per step that ran: index, virtual time and the element it acted on (debugging). */
  stepLog?: string[];
  internalErrors: string[];
  wsMessages: number;
  /** Of these, on topics with marks: copies, older than one heard before, about an item a list had already. */
  heard?: { copy: number; older: number; held: number };
  /** The copies and the older ones, one by one; `kept`: the page did not get it (visit.without). */
  odd?: { t: number; topic: string; type: string; id: string; copy: boolean; older: boolean; after: number; conn: number; kept: boolean }[];
  asks?: { t: number; state: Record<string, unknown>; facts: AskFacts }[];
  /** Whole visits: every decision of the library, as its "decide" event tells it. */
  decided?: { t: number; trigger: string; /** What it was about (diagnose.ts aboutOf). */ about: string; action: string; ran: string; executed: boolean; /** What it could choose from. */ offered?: string[]; reason?: string; diagnosis: string; subject: string; ref?: unknown; gain?: number; margin?: number; latencyMs: number }[];
  /** The presses that came again on the same spot. */
  again?: PressAgain[];
  /** The way this page really ran, as its bundle says (one from before there were ways says nothing: wired). */
  sight?: Way;
  /** The steps of which the visitor saw that nothing came, "step@when he looked". */
  came?: string[];
  /** The stores GenClass knew at the end, what they are to it and how it came by those that the app did not hand over. */
  found?: { name: string; kind: string; source?: string }[];
  /** What the runtime keeps for the next page: its evidence about overlapping requests. */
  learned?: string;
  /** Ideal run: identity tokens of the item each step acted on (see RunConfig.pins). */
  pins?: Record<number, string[]>;
  /** Ideal run: alternative picks (see RunConfig.altPicks). */
  altPicks?: Record<number, number>;
}

export interface ServerSnap {
  collections: Record<string, Record<string, unknown>>;
  docs: Record<string, Record<string, unknown>>;
  counters: Record<string, number>;
}
