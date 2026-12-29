// Executes one scenario: either the ideal world (no runtime, zero latency, no failures, exactly-once, only
// intended user actions) or the real world on the real runtime with a recording decider that forces actions by
// decision index. Records client-state snapshots (for time-integrated divergence), the final client and server
// state, decisions (state + questions exactly as handed to the decider), ask probes and the sim's knowledge.

import { AppEnv, PlainBackend, type SimGlobal, type StoreBackend } from "../app/env.js";
import { FEATURES } from "../app/features/index.js";
import type { FeatureClient, Relation, WorldCtx } from "../app/feature.js";
import { Kit } from "../app/kit.js";
import { VirtualLoop } from "../loop.js";
import { BASE_URL, IDEAL_PROFILE, Network, type NetEntry } from "../net/network.js";
import { makeXHR } from "../net/xhr.js";
import { API_STYLES, Db, VirtualServer, type ServerSnapshot } from "../net/server.js";
import { hubOf, type Conn, type StreamHub } from "../net/streams.js";
import { deliveryVerdict } from "../oracle/delivery.js";
import { diagnose, type Subject } from "../oracle/diagnose.js";
import { Knowledge, type SimOp, type SimWrite } from "../oracle/knowledge.js";
import { pressVerdict } from "../oracle/shown.js";
import { PROBE, ProbeState, probeAfter, probeDecision, type Probe } from "../oracle/probe.js";
import { futureProfile, futureStepTimes, idealRepeatSkips, S2, type FutureSpec } from "./latent.js";
import { hashAll, Rng } from "../rng.js";
import { PASSIVE, type Answer, type DecisionProvider, type EvaluateRequest, type JevState, type Question } from "../types.js";
import { PAGE_SEEDS, type Scenario } from "../world/scenario.js";
import { asksPresses, installSenses, sensesOf, type RuntimeFactory, type RuntimeLike, type SituationLike } from "./rt.js";
import { dispatch, observerClass, VDocument } from "./dom.js";
import { Page, type Doing } from "./page.js";
import { HEARD, Presses, question } from "./presses.js";
import { eventSourceClass, give, knowRef, sentRef } from "./push.js";
import { sightBackend } from "./sight.js";

export interface Snapshot {
  t: number;
  state: Record<string, unknown>;
}

export interface DecisionRec {
  k: number;
  t: number;
  trigger: string;
  state: JevState;
  questions: Record<string, Question>;
  actions: string[];
  chosen: string;
  explored: boolean;
  diagnosis?: string;
  subject: { kind: Subject["kind"]; ref?: number; how: string };
  fakeDiagnosis?: boolean;
  /** JSON of state+questions for prefix-equality checks. */
  fp: string;
  /** On-policy runs: the model's answers, its own action choice, and what the runtime's gate actually ran. */
  modelProbs?: Record<string, number>;
  modelDiagnosis?: string;
  modelChoice?: string;
  ran?: string;
  subjKey?: string;
  /** Feature kind the subject belongs to (sim knowledge), for per-feature stats. */
  feature?: string;
  /** `delivery` decisions: diagnosis = worst verdict over the writes this op / push caused (filled after the run). */
  diagFrom?: { op?: number; push?: number };
  /** On-policy: the gate's threshold for this decision and where it came from (policy / model / default). */
  gate?: { threshold: number; source: string | null; mass: number | null; candidate: string | null };
  /** The runtime's Situation.notOffered, when the evaluate request carries it (copied verbatim into meta). */
  notOffered?: Record<string, string>;
  /** The numeric inputs of the structured model (packages/runtime/src/reflex/features.ts), when they are recorded. */
  features?: Record<string, number>;
  /** SIM_PROBE=1: separability probes (oracle/probe.ts). */
  probe?: Probe;
  probeSubj?: { op?: number; write?: number };
}

export interface AskRec {
  t: number;
  state: JevState;
  /** Facts about the trace at that instant (sim knowledge), for programmatic questions. */
  facts: AskFacts;
}

export interface AskFacts {
  now: number;
  inflight: { sig: string; method: string; age: number; write: boolean; feature: string }[];
  recent: { sig: string; method: string; status?: number; outcome: string; t: number; td: number }[];
  lastUserAt: number;
  userWaitingMs: number;
  stores: Record<string, unknown>;
  errorsShown: number;
  lastSave?: { ok: boolean; t: number };
  searchFresh?: boolean;
  route: string;
}

export interface ExplorePolicy {
  /** Return an action (must be applicable) for decision k, or undefined for passive. */
  choose(rec: Omit<DecisionRec, "chosen" | "explored" | "fp">, rng: Rng): string | undefined;
}

export type FeatureFn = (env: unknown, spec: unknown) => Record<string, number>;

export interface RunOptions {
  ideal: boolean;
  factory?: RuntimeFactory;
  /** Forced actions by decision index (real runs). */
  forced?: Map<number, string>;
  /** Decisions >= this index take the passive action (counterfactual future). Default: none forced. */
  explore?: ExplorePolicy;
  /**
   * Second presses that nobody meant are kept from the app, but for some of a base run (presses.ts); in a counterfactual
   * run those after decision `fpUpTo`: what one press costs must not hang on the next one taking it back.
   */
  handled?: boolean;
  /** Record decision states (base run). */
  record?: boolean;
  /** Numeric inputs of each recorded decision, computed from the runtime's live trace. */
  features?: FeatureFn;
  /** Probe runtime.situation("ask") at the scenario's ask times. */
  probeAsk?: boolean;
  /** Stop recording fingerprints after this index (cf runs check the prefix up to k). */
  fpUpTo?: number;
  /** Stop the run at this virtual time (counterfactual runs end at decision + horizon). Default scn.tEnd. */
  tStop?: number;
  /** Record the server state over time (ideal run: costs compare the server at decision + horizon). */
  serverTimeline?: boolean;
  /** On-policy: answers come from this model through the runtime's production gate (heal mode, default thresholds). */
  onPolicy?: { model: DecisionProvider; gate?: "shipping" | "explore"; maxCalls?: number };
  /** A whole visit with this provider and the library's defaults (null: nothing decides). `ms`: its answer time. */
  visit?: { model: DecisionProvider | null; mode: "observe" | "guard" | "heal"; aggressiveness?: string; ms?: number; late?: boolean; onDecide?: (d: Record<string, unknown>) => void };
  /**
   * Re-seeded future: from decision `k` on (ideal runs: k = -1, i.e. from time `t`), network draws, push latencies,
   * model latencies and the times of other users' events after `t` use `salt`. The prefix stays byte-identical.
   */
  future?: FutureSpec;
  /** The same app and user on another occasion: every network draw, step time and outside event uses this salt. */
  occasion?: number;
  /** What the runtime kept from earlier visits in this tab (RunResult.learned of those runs). */
  learned?: string;
}

/** What the runtime remembers in the tab starts with this: overlapping requests, failed writes and so on, one key per sense. */
export const EVIDENCE_KEY = "genclass:learn:";

export interface RunResult {
  /** What the runtime's senses remember at the end, for a later visit (JSON, by key); undefined when they kept nothing. */
  learned?: string;
  ideal: boolean;
  snapshots: Snapshot[];
  final: Record<string, unknown>;
  server: ServerSnapshot;
  decisions: DecisionRec[];
  asks: AskRec[];
  know: Knowledge;
  /** Conditional user steps (impatient re-clicks) that fired. */
  firedSteps: number[];
  netLog: NetEntry[];
  shownErrors: number;
  uncaught: number;
  shownErrorTimes: number[];
  uncaughtTimes: number[];
  userOpMs: number;
  serverCounts: Map<string, number>;
  internalErrors: unknown[];
  tasks: number;
  tEnd: number;
  /** Time the run stopped (tEnd or tStop). */
  tStop: number;
  serverTimeline?: { t: number; server: ServerSnapshot }[];
  weights: Map<string, Record<string, number>>;
  relations: Relation[];
  storeFeature: Map<string, string>;
}

/** A WebSocket over the network's push channel (`wss://host/ws/<topic path>`); instrumentable by the runtime. */
function makeWebSocketClass(loop: VirtualLoop, net: Network, ideal: boolean, hub: StreamHub): unknown {
  class VirtualWebSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly url: string;
    readonly protocol = "";
    readonly extensions = "";
    bufferedAmount = 0;
    binaryType = "blob";
    readyState = 0;
    onopen: ((e: Event) => void) | null = null;
    onmessage: ((e: MessageEvent) => void) | null = null;
    onclose: ((e: Event) => void) | null = null;
    onerror: ((e: Event) => void) | null = null;
    private unsub: (() => void) | null = null;
    /** The connection to a topic with a log of its own (net/streams.ts). */
    private conn: Conn | null = null;
    constructor(url: string | URL) {
      super();
      this.url = String(url);
      const topic = new URL(this.url).pathname.replace(/^\/ws\//, "").split("/").map(decodeURIComponent).join("/");
      const connectMs = ideal ? 0 : 40 + (topic.length % 7) * 10;
      const stream = hub.get(topic);
      const drops = ideal ? [] : stream ? stream.drops(net.profile.socketDrops) : net.profile.socketDrops ?? [];
      loop.schedule(connectMs, () => {
        if (this.readyState !== 0) return;
        const now = loop.now();
        if (drops.some((w) => now >= w.start && now < w.end)) {
          // the server refuses connections during a drop window
          this.readyState = 3;
          const err = new Event("error");
          this.dispatchEvent(err);
          this.onerror?.(err);
          const ev = Object.assign(new Event("close"), { code: 1006 });
          this.dispatchEvent(ev);
          this.onclose?.(ev);
          return;
        }
        for (const w of drops) {
          if (w.start > now) {
            loop.at(w.start, () => this.gone(), "net");
            break;
          }
        }
        this.readyState = 1;
        if (stream) {
          this.conn = stream.open(new URL(this.url).searchParams.get("since"), (data, sent) => this.readyState === 1 && give(this, "message", data, sent, this.onmessage), () => this.gone());
          this.unsub = () => this.conn?.close();
        } else this.unsub = net.subscribe(topic, (msg) => {
          if (this.readyState !== 1) return;
          give(this, "message", JSON.stringify(msg), undefined, this.onmessage);
        });
        const ev = new Event("open");
        this.dispatchEvent(ev);
        this.onopen?.(ev);
      }, "net");
    }
    /** The server closed the connection. */
    private gone(): void {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      this.unsub?.();
      const ev = Object.assign(new Event("close"), { code: 1006 });
      this.dispatchEvent(ev);
      this.onclose?.(ev);
    }
    send(data: unknown): void {
      this.conn?.receive(String(data)); // (the plain push channel does not listen)
    }
    close(): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.unsub?.();
      const ev = Object.assign(new Event("close"), { code: 1000 });
      this.dispatchEvent(ev);
      this.onclose?.(ev);
    }
  }
  return VirtualWebSocket;
}

class MemStorage {
  private m = new Map<string, string>();
  onWrite: ((key: string | null, oldValue: string | null, newValue: string | null) => void) | null = null;
  get length(): number {
    return this.m.size;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, String(v));
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  clear(): void {
    this.m.clear();
  }
  /** A write by another tab: update the shared value without this tab's own observer seeing a local write. */
  external(k: string, v: string | null): { oldValue: string | null } {
    const oldValue = this.getItem(k);
    if (v === null) this.m.delete(k);
    else this.m.set(k, v);
    return { oldValue };
  }
}

/** BroadcastChannel hub: channels by name; messages from other tabs are delivered in a later task. */
function makeBroadcast(loop: VirtualLoop): { cls: unknown; post(name: string, msg: unknown): void } {
  const subs = new Map<string, Set<{ onmessage: ((e: MessageEvent) => void) | null; listeners: Set<(e: MessageEvent) => void> }>>();
  class VirtualBroadcastChannel {
    onmessage: ((e: MessageEvent) => void) | null = null;
    listeners = new Set<(e: MessageEvent) => void>();
    constructor(readonly name: string) {
      if (!subs.has(name)) subs.set(name, new Set());
      subs.get(name)!.add(this);
    }
    postMessage(_m: unknown): void {
      /* other tabs are simulated; this tab's own posts reach no one in the sim */
    }
    addEventListener(_t: string, fn: (e: MessageEvent) => void): void {
      this.listeners.add(fn);
    }
    close(): void {
      subs.get(this.name)?.delete(this);
    }
  }
  return {
    cls: VirtualBroadcastChannel,
    post(name, msg) {
      const text = JSON.stringify(msg);
      loop.schedule(1, () => {
        for (const c of subs.get(name) ?? []) {
          const ev = new MessageEvent("message", { data: JSON.parse(text) });
          c.onmessage?.(ev);
          for (const fn of c.listeners) fn(ev);
        }
      }, "app");
    },
  };
}

function makeGlobal(loop: VirtualLoop, net: Network, title: string, ideal: boolean, seed: number): SimGlobal {
  const intervals = new Set<{ cancelled: boolean; task: unknown }>();
  const url = new URL(BASE_URL);
  const salt = (...k: (string | number)[]) => new Rng(net.future === null ? hashAll(seed, "stream", ...k) : hashAll(seed, net.future, "stream", ...k));
  const hub = hubOf(net.server).wired({ loop, ideal, delay: (...k) => salt(...k).lognormal(net.profile.push.median, net.profile.push.sigma) });
  const doc = new VDocument(title);
  doc.onError = (e) => loop.onAppError?.(e);
  const G: SimGlobal = {
    addEventListener: (type: string, fn: (e: Event) => void, o?: boolean | AddEventListenerOptions) => doc.window.add(type, fn, o),
    removeEventListener: (type: string, fn: (e: Event) => void, o?: boolean | EventListenerOptions) => doc.window.remove(type, fn, o),
    dispatchEvent: (e: Event): boolean => dispatch(e, [{ on: G, heard: doc.window }], doc.onError),
    navigator: { onLine: true, userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" },
    localStorage: new MemStorage() as unknown as Storage,
    fetch: net.fetch,
    setTimeout: (fn: () => void, ms?: number) => loop.schedule(ms ?? 0, fn, "app"),
    clearTimeout: (h: unknown) => loop.cancel(h),
    setInterval: (fn: () => void, ms?: number) => {
      const h = { cancelled: false, task: null as unknown };
      const period = Math.max(1, ms ?? 0);
      const tick = () => {
        if (h.cancelled) return;
        h.task = loop.schedule(period, tick, "app");
        fn();
      };
      h.task = loop.schedule(period, tick, "app");
      intervals.add(h);
      return h;
    },
    clearInterval: (h: unknown) => {
      const x = h as { cancelled: boolean; task: unknown } | null;
      if (!x) return;
      x.cancelled = true;
      loop.cancel(x.task);
    },
    location: { href: `${url.origin}/`, pathname: "/", search: "", origin: url.origin, host: url.host },
    document: doc,
    MutationObserver: observerClass(doc),
    Event,
    CustomEvent,
    MessageEvent,
    WebSocket: makeWebSocketClass(loop, net, ideal, hub),
    EventSource: eventSourceClass(loop, hub, ideal, () => net.profile.socketDrops ?? [], (n) => salt("retry", n).float(1000, 3000)),
  };
  doc.global = G;
  return G;
}

function answerFor(q: Question, choice?: string): Answer {
  if (q.type === "noul") return { type: "noul", noul: 0.5 };
  if (q.type === "score") {
    const probs: Record<string, number> = {};
    q.criteria.forEach((c, i) => (probs[String(i)] = i === 0 ? 1 : 0));
    return { type: "score", score: 0, confidence: 1, probabilities: probs };
  }
  const keys = Object.keys(q.criteria);
  const c = choice && keys.includes(choice) ? choice : keys[0]!;
  const probabilities: Record<string, number> = {};
  for (const k of keys) probabilities[k] = k === c ? 1 : 0;
  return { type: "choice", choice: c, confidence: 1, probabilities };
}

export async function runScenario(scn: Scenario, o: RunOptions): Promise<RunResult> {
  const loop = new VirtualLoop();
  const db = new Db(scn.idStyle, `db-${scn.seed}`);
  const server = new VirtualServer(db);
  const relations: Relation[] = [];
  for (const f of scn.features) {
    const def = FEATURES[f.kind]!;
    def.server(f.spec, server, db);
    if (def.relations) relations.push(...def.relations(f.spec));
  }
  const network = new Network(loop, server, o.ideal ? IDEAL_PROFILE : futureProfile(scn.net, o.future ?? (o.occasion === undefined ? undefined : { k: -1, t: 0, salt: o.occasion })), hashAll("net", scn.seed, ...(o.occasion === undefined ? [] : [o.occasion])));
  if (!o.ideal && o.future && !o.future.noLatent && S2) network.latent = { salt: o.future.salt, t: o.future.t };
  const G = makeGlobal(loop, network, scn.appTitle, o.ideal, hashAll("net", scn.seed, ...(o.occasion === undefined ? [] : [o.occasion])));
  const hub = makeBroadcast(loop);
  G.BroadcastChannel = hub.cls;
  if (scn.transport === "xhr") Object.assign(G, makeXHR(loop, network));
  const storage = G.localStorage as unknown as MemStorage;
  const tab = new MemStorage();
  if (o.occasion !== undefined || o.learned !== undefined) {
    for (const [k, v] of Object.entries(JSON.parse(o.learned ?? "{}") as Record<string, string>)) tab.setItem(EVIDENCE_KEY + k, v);
    (G as { sessionStorage?: unknown }).sessionStorage = tab;
  }
  const know = new Knowledge();
  know.now = () => loop.now();
  knowRef.current = know;
  sentRef.current = new Map();
  const probeState = PROBE && o.record && !o.ideal ? new ProbeState(know, (store) => env.stores.find((x) => x.name === store)?.weights ?? {}) : null;
  if (probeState) know.probe = probeState;
  // Every write gets its diagnosis at proposal time (the mutation rules); delivery decisions reuse it.
  know.onWrite = (w) => {
    try {
      const d = diagnose("mutation", { kind: "write", write: w }, { know, network, relations, now: loop.now(), stores: () => env.snapshot() });
      if (d) w.diag = d;
    } catch {
      /* ignore */
    }
  };
  network.onSend = (e) => {
    if (e.simOp !== undefined) {
      const op = know.getOp(e.simOp);
      if (op) (op.net ??= []).push(e.id);
    }
  };
  const decisions: DecisionRec[] = [];
  const asks: AskRec[] = [];
  let runtime: RuntimeLike | null = null;
  let lastError: unknown = null;
  let env: AppEnv;
  const appRng = new Rng(hashAll("app", scn.seed));

  // ------------------------------------------------------------------------------------- decider (real)
  let k = 0;
  /** On-policy: decisions awaiting the runtime's `decide` event (what the gate actually ran). */
  const pendingRan: DecisionRec[] = [];
  const exploreRng = new Rng(hashAll("explore", scn.seed));
  const numbers = new WeakMap<object, Record<string, number>>();
  const simStatus: DecisionProvider["status"] = { state: "ready", model: "genclass-sim" };
  const decider: DecisionProvider = {
    // On-policy: the model host's own status, so the runtime gates with the model's meta.json `gate` (situation-v2.1+);
    // explicit policy.thresholds (explore gate, forced branches) still win.
    get status(): DecisionProvider["status"] {
      return o.onPolicy?.model.status ?? simStatus;
    },
    ready: () => Promise.resolve(),
    senses: !!sensesOf() && !o.onPolicy,
    // the structured model's numbers, read when the runtime reads them (at the trigger); the answer still comes from
    // `evaluate`, with the simulated latency
    ...((o.record && o.features) || asksPresses()
      ? {
          now: (req: EvaluateRequest, x: { env: unknown; spec: unknown }) => {
            if (o.record && o.features) numbers.set(req.state as object, o.features(x.env, x.spec));
            // a press cannot wait: its event is on its way
            return req.trigger === "press" ? answer(req).answers : null;
          },
        }
      : {}),
    evaluate: (req: EvaluateRequest) => {
      const { idx, answers, ms } = answer(req);
      // On-policy: decisions past the model-call cap are answered passive without the model (never labelled).
      if (o.onPolicy && idx < (o.onPolicy.maxCalls ?? Infinity)) {
        const rec = decisions[decisions.length - 1];
        const subj = req.subject && typeof req.subject === "object" ? { ...(req.subject as Record<string, unknown>) } : {};
        delete subj.error;
        const key = `${req.trigger}|${JSON.stringify(subj)}`;
        if (rec && rec.k === idx) {
          rec.subjKey = key;
          pendingRan.push(rec);
        }
        const p = o.onPolicy.model.evaluate({ trigger: req.trigger, state: req.state, questions: req.questions, ...(req.subject !== undefined ? { subject: req.subject } : {}) });
        loop.hold(p);
        return p.then((ans) => {
          if (rec && rec.k === idx) {
            const a = ans.action;
            if (a && a.type === "choice") {
              rec.modelProbs = a.probabilities;
              rec.modelChoice = a.choice;
            }
            const dg = ans.diagnosis;
            if (dg && dg.type === "choice") rec.modelDiagnosis = dg.choice;
          }
          return new Promise<Record<string, Answer>>((resolve) => loop.schedule(ms, () => resolve(ans), "runtime"));
        });
      }
      return new Promise((resolve) => loop.schedule(ms, () => resolve(answers), "runtime"));
    },
  };

  /** What the sim says to decision k: the forced action, or an explored one, or the passive one. */
  function answer(req: EvaluateRequest): { idx: number; answers: Record<string, Answer>; ms: number } {
    const idx = k++;
    const t = loop.now();
    const questions = req.questions;
    const aq = questions.action;
    const actions = aq && aq.type === "choice" ? Object.keys(aq.criteria) : [];
    const subject = correlate(req);
    let diag: string | undefined;
    try {
      diag = diagnose(req.trigger, subject.s, { know, network, relations, now: t, stores: () => env.snapshot() });
    } catch {
      diag = undefined;
    }
    const passive = PASSIVE[req.trigger] ?? actions[0] ?? "";
    let chosen = o.forced?.get(idx);
    let explored = false;
    const diagFrom = req.trigger === "delivery" ? (subject.how === "push" ? { push: subject.ref! } : subject.s.op ? { op: subject.s.op.id } : undefined) : undefined;
    const fid = subject.s.write?.feature ?? subject.s.op?.feature ?? subject.s.chain?.[0]?.feature ?? (subject.s.error && typeof subject.s.error === "object" ? know.errors.get(subject.s.error as object)?.feature : undefined);
    const featureKind = scn.features.find((f) => f.id === fid)?.kind;
    const base = { k: idx, t, trigger: req.trigger, state: req.state, questions, actions, subject: { kind: subject.s.kind, how: subject.how, ...(subject.ref !== undefined ? { ref: subject.ref } : {}) }, ...(diag !== undefined ? { diagnosis: diag } : {}), ...(featureKind ? { feature: featureKind } : {}), ...(diagFrom ? { diagFrom } : {}) };
    if (chosen === undefined && o.handled && req.trigger === "press" && diag === "duplicate" && idx > (o.fpUpTo ?? -1) && actions.includes("skip") && !(o.record && exploreRng.fork("heard", idx).next() < HEARD)) {
      chosen = "skip";
      explored = true;
    }
    if (chosen === undefined && o.explore) {
      const c = o.explore.choose(base, exploreRng.fork(idx));
      if (c && actions.includes(c) && c !== passive) {
        chosen = c;
        explored = true;
      }
    }
    if (chosen === undefined || !actions.includes(chosen)) chosen = actions.includes(passive) ? passive : actions[0] ?? passive;
    // The guard/heal gate requires a non-"expected" top diagnosis for non-passive actions (unless the runtime
    // supports policy.requireDiagnosis = false). Answer with the sim's label; when it is "expected" and a
    // non-passive action is forced, answer with another label and flag it.
    let ansDiag = diag ?? "expected";
    let fake = false;
    const dq = questions.diagnosis;
    if (chosen !== passive && ansDiag === "expected" && dq && dq.type === "choice") {
      const keys = Object.keys(dq.criteria).filter((x) => x !== "expected");
      ansDiag = keys.includes("unusual") ? "unusual" : keys[0] ?? "expected";
      fake = true;
    }
    const answers: Record<string, Answer> = {};
    for (const [qid, q] of Object.entries(questions)) {
      if (qid === "action") answers[qid] = answerFor(q, chosen);
      else if (qid === "diagnosis") answers[qid] = answerFor(q, ansDiag);
      else answers[qid] = answerFor(q);
    }
    if (o.record || (o.fpUpTo !== undefined && idx <= o.fpUpTo)) {
      const rec: DecisionRec = { ...base, chosen, explored, fp: o.fpUpTo !== undefined || o.record ? JSON.stringify([req.trigger, req.state, questions]) : "" };
      const no = (req as { notOffered?: unknown }).notOffered;
      if (no && typeof no === "object") rec.notOffered = no as Record<string, string>;
      const f = numbers.get(req.state as object);
      if (o.record && f) rec.features = f;
      if (probeState) {
        try {
          rec.probe = probeDecision(req.trigger, subject.s, know, network, probeState, t);
          rec.probeSubj = { ...(subject.s.op ? { op: subject.s.op.id } : {}), ...(subject.s.write ? { write: subject.s.write.id } : {}) };
        } catch {
          /* analysis only */
        }
      }
      if (fake) rec.fakeDiagnosis = true;
      if (!o.record) {
        rec.state = {};
        rec.questions = {};
      }
      decisions.push(rec);
    }
    if (o.future && idx === o.future.k) network.future = o.future.salt;
    const fut = o.future && idx > o.future.k ? o.future.salt : undefined;
    const ms = new Rng(fut === undefined ? hashAll("model-latency", scn.seed, idx) : hashAll("model-latency", scn.seed, idx, fut)).lognormal(scn.modelMs, 0.35);
    return { idx, answers, ms };
  }

  /** A real provider on the virtual clock: `now` answers in the same task, `evaluate` after its answer time. */
  function visitDecider(m: DecisionProvider | null, ms = 0): DecisionProvider {
    if (!m) return { status: { state: "off" }, ready: () => Promise.resolve(), evaluate: () => Promise.reject(new Error("off")) } as unknown as DecisionProvider;
    let n = 0;
    return {
      get status() {
        return m.status;
      },
      ready: () => Promise.resolve(),
      // (what only a model with senses can choose is offered to it alone)
      senses: !!m.senses && !!o.visit?.late,
      ...((m as { now?: unknown }).now ? { now: (r: EvaluateRequest, x: unknown) => (m as unknown as { now(r: EvaluateRequest, x: unknown): Record<string, Answer> | null }).now(r, x) } : {}),
      evaluate: (req: EvaluateRequest) => {
        const wait = new Rng(hashAll("visit-latency", scn.seed, n++)).lognormal(ms || scn.modelMs, 0.35);
        const p = m.evaluate(req);
        loop.hold(p);
        return p.then((a) => new Promise<Record<string, Answer>>((resolve) => loop.schedule(wait, () => resolve(a), "runtime")));
      },
    } as DecisionProvider;
  }

  /** Runtime-issued ops (retry, hedge, resync) map to the app op of their causal parent when it is a request. */
  const rtParents = new Map<number, number>();
  function rtOpViaCause(id: number): number | undefined {
    let cur: number | undefined = id;
    for (let i = 0; i < 6 && cur !== undefined; i++) {
      const sim = know.rtOps.get(cur);
      if (sim !== undefined) return sim;
      cur = rtParents.get(cur);
    }
    return undefined;
  }
  function correlate(req: EvaluateRequest): { s: Subject; how: string; ref?: number } {
    const sub = (req.subject && typeof req.subject === "object" ? req.subject : null) as Record<string, unknown> | null;
    const trig = req.trigger;
    if (trig === "mutation") {
      if (sub && typeof sub.mutation === "number" && know.rtMutations.has(sub.mutation)) {
        const w = know.getWrite(know.rtMutations.get(sub.mutation));
        if (w) return { s: { kind: "write", write: w }, how: "subject", ref: w.id };
      }
      if (know.writing) return { s: { kind: "write", write: know.writing }, how: "sync", ref: know.writing.id };
      return { s: { kind: "unknown" }, how: "none" };
    }
    if (trig === "request" || trig === "failure" || trig === "stall" || trig === "transition") {
      if (sub && typeof sub.op === "number") {
        const simId = know.rtOps.get(sub.op) ?? rtOpViaCause(sub.op);
        const op = know.getOp(simId);
        if (op) {
          const net = trig === "failure" && network.lastDelivered && network.lastDelivered.simOp === op.id ? network.lastDelivered : undefined;
          return { s: { kind: "op", op, ...(net ? { net } : {}) }, how: "subject", ref: op.id };
        }
      }
      if (trig === "transition" && sub && typeof sub.op === "number") {
        // A user action or timer op: its chain's app ops are the ops whose runtime op descends from it.
        const root = sub.op;
        const chain = know.ops.filter((x) => {
          let cur = x.rtOp;
          for (let i = 0; i < 8 && cur !== undefined; i++) {
            if (cur === root) return true;
            cur = know.rtParents.get(cur);
          }
          return false;
        });
        const intent = know.rtUserOps.get(root);
        return { s: { kind: "chain", chain, ...(intent !== undefined ? { intent } : {}) }, how: "chain" };
      }
      if (trig === "request" && know.callingOp) return { s: { kind: "op", op: know.callingOp }, how: "sync", ref: know.callingOp.id };
      if (trig === "failure" && network.lastDelivered) {
        const e = network.lastDelivered;
        const op = e.simOp !== undefined ? know.getOp(e.simOp) : undefined;
        if (op) return { s: { kind: "op", op, net: e }, how: "delivered", ref: op.id };
      }
      return { s: { kind: "unknown" }, how: "none" };
    }
    if (trig === "press") {
      const intent = sub && typeof sub.op === "number" ? know.rtUserOps.get(sub.op) : undefined;
      return intent === undefined ? { s: { kind: "unknown" }, how: "none" } : { s: { kind: "chain", intent }, how: "intent", ref: intent };
    }
    if (trig === "delivery") {
      if (sub && typeof sub.op === "number") {
        const simId = know.rtOps.get(sub.op) ?? rtOpViaCause(sub.op);
        const op = know.getOp(simId);
        if (op) return { s: { kind: "op", op }, how: "subject", ref: op.id };
        const push = know.rtPushOps.get(sub.op);
        if (push !== undefined) return { s: { kind: "push" as Subject["kind"] }, how: "push", ref: push };
      }
      return { s: { kind: "unknown" }, how: "none" };
    }
    if (trig === "error") {
      const err = sub && "error" in sub ? sub.error : lastError;
      return { s: { kind: "error", error: err }, how: sub && "error" in sub ? "subject" : "last" };
    }
    if (trig === "inconsistency") {
      // a change shown before its save, which failed (runtime src/reflex/press.ts): about that request
      const op = sub && typeof sub.op === "number" ? know.getOp(know.rtOps.get(sub.op) ?? rtOpViaCause(sub.op)) : undefined;
      if (op) return { s: { kind: "op", op }, how: "press", ref: op.id };
      const paths = sub && Array.isArray(sub.paths) ? (sub.paths as string[]).join(" ") : "";
      const inv = sub && typeof sub.invariant === "string" ? `${sub.invariant} ${paths}` : extractTriggerText(req.state);
      return { s: { kind: "invariant", invariant: inv }, how: sub ? "subject" : "text" };
    }
    return { s: { kind: "unknown" }, how: "none" };
  }

  // --------------------------------------------------------------------------------------------- world
  let backend: StoreBackend;
  let presses: Presses | null = null;
  /** The requests of an intent so far. */
  const sentBy = (intent: number | undefined) =>
    (intent === undefined ? [] : know.ops.filter((op) => op.intent === intent)).map((op) => ({ t0: op.t0, ...(op.tEnd !== undefined ? { td: op.tEnd } : {}), write: op.method.toUpperCase() !== "GET", failed: op.tEnd !== undefined && op.outcome !== "ok" && op.outcome !== "aborted" && !(op.outcome === "http-error" && op.status! < 500 && op.status !== 429 && op.status !== 408) }));
  /** Nothing came of it: the last write of the press (or all it asked for) failed, and not with a "no"; nor of one that
   * slipped in after it. So a second press that a skip took away, and that would have got through, is missed here: the
   * visitor has to notice and press again. (Who presses while there is no answer yet is impatient, however long he waited:
   * two names for one press teach nothing.) */
  const cameToNothing = (intent: number | undefined): boolean => {
    if (intent === undefined) return false;
    const sent = know.intents.filter((x) => x.id === intent || (x.accidental && x.repeatOf === intent)).map((x) => sentBy(x.id)).filter((mine) => mine.length);
    if (!sent.length || sent.flat().some((r) => r.td === undefined)) return false;
    return sent.every((mine) => {
      const writes = mine.filter((r) => r.write);
      return writes.length ? writes[writes.length - 1]!.failed : mine.every((r) => r.failed);
    });
  };
  if (o.ideal) backend = new PlainBackend();
  else {
    if (!o.factory) throw new Error("real runs need a runtime factory");
    runtime = o.factory({
      clock: loop.clockFor("runtime"),
      global: G,
      decider: o.visit ? visitDecider(o.visit.model, o.visit.ms) : decider,
      ...(o.visit ? { visit: { mode: o.visit.mode, ...(o.visit.aggressiveness ? { aggressiveness: o.visit.aggressiveness } : {}) } } : {}),
      ...(scn.diagnoses && !o.visit ? { diagnoses: scn.diagnoses } : {}),
      ...(scn.actionWords && !o.visit ? { actions: scn.actionWords } : {}),
      budget: scn.budget,
      ...(o.onPolicy ? { production: true, gate: o.onPolicy.gate ?? "shipping" } : {}),
      // Exact correlation: the runtime creates the fetch op synchronously inside the app's fetch call and the
      // mutation synchronously inside atom.set, while the sim's ambient tag (callingOp / writing) is set.
      hooks: {
        opCreated(op) {
          if (know.deliveringPush !== null && op.kind === "ws") know.rtPushOps.set(op.id, know.deliveringPush);
          if (op.cause !== undefined) {
            rtParents.set(op.id, op.cause);
            know.rtParents.set(op.id, op.cause);
          }
          if (op.kind === "user" && know.callingIntent !== null) know.rtUserOps.set(op.id, know.callingIntent);
          if (op.kind === "user") presses?.user(op.id);
          const c = know.callingOp;
          if (c && (op.kind === "fetch" || op.kind === "xhr") && c.rtOp === undefined) {
            know.rtOps.set(op.id, c.id);
            c.rtOp = op.id;
          }
        },
        mutationProposed(m) {
          const w = know.writing;
          if (w && w.store === m.store && w.rtMutation === undefined) {
            know.rtMutations.set(m.id, w.id);
            w.rtMutation = m.id;
          }
        },
      },
      app: () => ({ title: scn.appTitle, route: env?.route ?? "/" }),
    });
    const rt = runtime;
    // the runtime's evidence about overlapping requests (packages/runtime/src/reflex/late.ts)
    const late = !o.visit || o.visit.late;
    if (o.visit?.onDecide) rt.on("decide", (v) => o.visit!.onDecide!(v as Record<string, unknown>));
    if (late) installSenses(rt);
    // until the library asks about second presses itself (presses.ts)
    if (sensesOf() && !o.visit && !o.onPolicy && !asksPresses() && scn.seed >= PAGE_SEEDS)
      presses = new Presses(G.document as unknown as VDocument, {
        now: () => loop.now(),
        sent: (op) => sentBy(know.rtUserOps.get(op)),
        decide: (s) => {
          const req = question(s);
          numbers.set(req.state, s.numbers);
          return (answer(req).answers.action as { choice: string }).choice;
        },
      });
    backend = sightBackend(rt as never, scn.seed, scn.sight ?? "atoms");
    if (o.onPolicy) {
      rt.on("decide", (v: unknown) => {
        const d = v as { trigger: string; subjectRef?: Record<string, unknown>; ran?: string; executed?: boolean; action?: string; threshold?: number; thresholdSource?: string; mass?: number; candidate?: string };
        const subj = d.subjectRef ? { ...d.subjectRef } : {};
        delete subj.error;
        const key = `${d.trigger}|${JSON.stringify(subj)}`;
        const i = pendingRan.findIndex((r) => r.subjKey === key);
        if (i < 0) return;
        const rec = pendingRan.splice(i, 1)[0]!;
        const passive = PASSIVE[rec.trigger] ?? rec.actions[0] ?? "";
        const ran = d.ran ?? (d.executed && d.action ? d.action : passive);
        rec.ran = ran;
        if (d.threshold !== undefined) rec.gate = { threshold: d.threshold, source: d.thresholdSource ?? null, mass: d.mass ?? null, candidate: d.candidate ?? null };
        // Replays force what actually ran, exactly like explored actions in base runs.
        rec.chosen = ran;
        rec.explored = ran !== passive;
      });
    }
  }
  env = new AppEnv(o.ideal, G, backend, know, appRng, (topic, fn) => network.subscribe(topic, fn), () => loop.now());
  env.db = db;
  const page = runtime ? new Page(G.document as unknown as VDocument, env, scn.seed, loop) : null;
  const storeFeature = new Map<string, string>();
  env.onUncaught = (err, source) => {
    lastError = err;
    if (runtime) runtime.reportError(err, { source });
  };
  loop.onAppError = (e) => {
    if (e && typeof e === "object" && !know.errors.has(e)) know.tagError(e, { cause: "handler-threw", feature: "?", diagnosis: "failing" });
    env.uncaught(e, "window.onerror");
  };
  const clients = new Map<string, FeatureClient>();
  const api = API_STYLES.find((a) => a.name === scn.api) ?? API_STYLES[0]!;
  env.setRoute(scn.features[0]?.route ?? "/");
  for (const f of scn.features) {
    const def = FEATURES[f.kind]!;
    const kit = new Kit(env, f.id, api);
    clients.set(f.id, def.client(f.spec, env, kit));
  }
  for (const s of env.stores) storeFeature.set(s.name, s.feature);
  page?.ready(Object.assign({}, ...[...clients.values()].map((c) => c.views ?? {})), scn.steps);
  env.skewMs = o.ideal ? 0 : scn.skewMs ?? 0;
  env.blocker = (ms) => loop.advance(ms);
  const world: WorldCtx = {
    db,
    server,
    publish: (t, m) => network.publish(t, m),
    now: () => loop.now(),
    otherTab: {
      setItem: (key, value) => {
        const { oldValue } = storage.external(key, value);
        G.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: value, oldValue, url: G.location.href }));
      },
      removeItem: (key) => {
        const { oldValue } = storage.external(key, null);
        G.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: null, oldValue, url: G.location.href }));
      },
      broadcast: (channel, msg) => hub.post(channel, msg),
    },
  };
  // Connectivity: offline windows flip navigator.onLine and fire offline/online events.
  if (!o.ideal) {
    for (const w of network.profile.offline ?? []) {
      loop.at(w.start, () => {
        if (!G.navigator.onLine) return;
        G.navigator.onLine = false;
        G.dispatchEvent(new Event("offline"));
      }, "sim");
      loop.at(w.end, () => {
        // (windows overlap: another one may not be over)
        if (network.offlineAt(w.end) || G.navigator.onLine) return;
        G.navigator.onLine = true;
        G.dispatchEvent(new Event("online"));
      }, "sim");
    }
  }
  // Tab visibility / focus changes (the user switching tabs).
  for (const ev of scn.windowEvents ?? []) {
    loop.at(ev.t, () => {
      const hidden = ev.type === "blur";
      G.document.visibilityState = hidden ? "hidden" : "visible";
      G.document.hidden = hidden;
      G.document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      G.dispatchEvent(new Event(hidden ? "blur" : "focus"));
    }, "sim");
  }

  // Snapshots of the client-visible state after every settled macrotask that changed it.
  const snapshots: Snapshot[] = [];
  const serverTimeline: { t: number; server: ServerSnapshot }[] | undefined = o.serverTimeline ? [] : undefined;
  let lastWrites = -1;
  loop.onSettled = () => {
    if (env.dirty) {
      env.dirty = false;
      snapshots.push({ t: loop.now(), state: env.recorded() });
    }
    if (serverTimeline && db.writes !== lastWrites) {
      lastWrites = db.writes;
      serverTimeline.push({ t: loop.now(), server: db.snapshot() });
    }
  };
  if (serverTimeline) {
    lastWrites = db.writes;
    serverTimeline.push({ t: 0, server: db.snapshot() });
  }

  // Initial load.
  loop.at(0, () => {
    for (const c of clients.values()) c.init?.();
  }, "app");
  // User steps.
  const lastIntent = new Map<string, number>();
  const firedSteps: number[] = [];
  const touch = scn.seed >= PAGE_SEEDS && scn.persona.kind === "mobile";
  const lastClick = new Map<string, { t: number; clicks: number }>();
  const stepT = futureStepTimes(scn.steps, o.future ?? (o.occasion === undefined ? undefined : { k: -1, t: 0, salt: o.occasion }));
  const idealSkip = o.ideal ? idealRepeatSkips(scn.steps, o.future, scn.seed >= PAGE_SEEDS) : new Map<number, boolean>();
  for (const [si, st] of scn.steps.entries()) {
    if (o.ideal && (idealSkip.get(si) ?? (st.intent.accidental || !!st.when))) continue;
    loop.at(stepT[si]!, () => {
      const client = clients.get(st.feature);
      if (!client) return;
      const lk = `${st.feature}|${st.action}|${st.intent.key}`;
      if (st.when && !(st.when === "failed" ? cameToNothing(lastIntent.get(lk)) : client.cond?.(st.when) ?? false)) return;
      if (st.when) firedSteps.push(si);
      const rep = st.intent.accidental ? lastIntent.get(lk) : undefined;
      const it = know.intent({ feature: st.feature, kind: st.intent.kind, key: st.intent.key, mode: st.intent.mode, accidental: st.intent.accidental, step: si, ...(rep !== undefined ? { repeatOf: rep } : {}), ...(st.again ? { again: st.again } : {}) });
      if (!st.intent.accidental) lastIntent.set(lk, it.id);
      const act: { kind: string; target?: string; value?: string; clicks?: number } = { kind: st.ui.kind, target: st.ui.target };
      if (st.ui.value !== undefined) act.value = st.ui.value;
      let clicks = 0;
      if (st.ui.kind === "click" || st.ui.kind === "submit" || st.ui.kind === "change") {
        // The browser's click count (MouseEvent.detail): consecutive clicks on the same element within 500 ms.
        const now = loop.now();
        const lc = lastClick.get(st.ui.target);
        clicks = lc && now - lc.t <= 500 ? lc.clicks + 1 : 1;
        lastClick.set(st.ui.target, { t: now, clicks });
        if (st.ui.kind === "click") act.clicks = clicks;
      }
      if (runtime) {
        const user = (body: () => void, by?: Doing) => {
          know.callingIntent = it.id;
          const { e, el, ...a } = by ?? { ...act, e: undefined, el: undefined };
          const go = () => {
            know.callingIntent = null;
            body();
          };
          if (e) runtime!.user(a, go, e, el);
          else runtime!.user(act, go);
        };
        try {
          page!.act(st, clicks, user, () => client.handle(st, it.id), touch, asksPresses() && scn.seed >= PAGE_SEEDS);
        } finally {
          know.callingIntent = null;
        }
      } else client.handle(st, it.id);
    }, "user");
  }
  // External events (other users, metric changes). In a re-seeded future, events after the decision time move
  // later by 0-600 ms (other people's timing is part of the future's randomness).
  scn.external.forEach((ev, i) => {
    let t = ev.t;
    if (o.occasion !== undefined) t += new Rng(hashAll("ext-jitter", o.occasion, i)).float(-600, 600);
    if (o.future && t > o.future.t) t += new Rng(hashAll("ext-jitter", o.future.salt, i)).float(0, 600);
    loop.at(t, () => ev.apply(world), "sim");
  });
  // Ask probes.
  if (!o.ideal && o.probeAsk && runtime) {
    const rt = runtime;
    for (const t of scn.askTimes) {
      loop.at(t, () => {
        let sit: SituationLike;
        try {
          sit = rt.situation("ask");
        } catch (e) {
          loop.internalErrors.push(e);
          return;
        }
        asks.push({ t: loop.now(), state: sit.state, facts: askFacts(loop.now(), know, network, env) });
      }, "sim");
    }
  }

  const tStop = Math.min(scn.tEnd, o.tStop ?? scn.tEnd);
  await loop.settle();
  await loop.runUntil(tStop);
  const weights = new Map<string, Record<string, number>>();
  for (const s of [...env.stores, ...env.truths]) weights.set(s.name, s.weights);
  // Delivery decisions: the diagnosis is the worst verdict over what the delivered op / push wrote on the page.
  for (const d of decisions) if (d.diagFrom) d.diagnosis = deliveryVerdict(know, d.diagFrom, d.t, weights);
  for (const d of decisions) {
    if (d.subject.how !== "push" || d.feature) continue;
    const id = know.writes.find((w) => w.push === d.subject.ref)?.feature;
    // (an app that left it out wrote nothing: then whose topic it was)
    const topic = sentRef.current.get(d.subject.ref!)?.topic;
    const kind = scn.features.find((f) => f.id === id || (!id && topic !== undefined && (f.spec as { stream?: { topic: string } }).stream?.topic === topic))?.kind;
    if (kind) d.feature = kind;
  }
  for (const d of decisions) if (d.subject.how === "press") d.diagnosis = pressVerdict(know, snapshots, know.getOp(d.subject.ref)!, d.t, d.chosen === "ignore");
  if (probeState) for (const d of decisions) if (d.probe && d.probeSubj) probeAfter(d.trigger, d.t, d.probe, d.probeSubj, know, probeState);
  // Final state.
  const final = env.snapshot();
  const userOpMs = know.ops.filter((op) => !op.background).reduce((a, op) => a + ((op.tEnd ?? tStop) - op.t0), 0);
  const res: RunResult = {
    ideal: o.ideal,
    snapshots,
    final,
    server: db.snapshot(),
    decisions,
    asks,
    know,
    firedSteps,
    netLog: network.log,
    shownErrors: know.shownErrors,
    uncaught: env.uncaughtCount,
    shownErrorTimes: know.shownErrorTimes,
    uncaughtTimes: env.uncaughtTimes,
    userOpMs,
    serverCounts: network.serverCounts(),
    internalErrors: loop.internalErrors,
    tasks: loop.tasksRun,
    tEnd: scn.tEnd,
    tStop,
    ...(serverTimeline ? { serverTimeline } : {}),
    weights,
    relations,
    storeFeature,
  };
  try {
    runtime?.destroy();
  } catch {
    /* ignore */
  }
  const learned = Array.from({ length: tab.length }, (_, i) => tab.key(i)!).filter((k) => k.startsWith(EVIDENCE_KEY)).sort().map((k) => [k.slice(EVIDENCE_KEY.length), tab.getItem(k)!]);
  if (learned.length) res.learned = JSON.stringify(Object.fromEntries(learned));
  return res;
}

function extractTriggerText(state: JevState): string {
  const t = state.trigger;
  const f = state.facts;
  return [typeof t === "string" ? t : "", Array.isArray(f) ? f.join(" ") : typeof f === "string" ? f : ""].join(" ");
}

function askFacts(now: number, know: Knowledge, net: Network, env: AppEnv): AskFacts {
  const inflight = net.log
    .filter((e) => e.td === undefined)
    .map((e) => ({ sig: e.signature, method: e.method, age: now - e.t0, write: e.method !== "GET", feature: e.feature }));
  const recent = net.log
    .filter((e) => e.td !== undefined && e.td >= now - 15000)
    .map((e) => ({ sig: e.signature, method: e.method, ...(e.status !== undefined ? { status: e.status } : {}), outcome: e.outcome, t: e.t0, td: e.td! }));
  const userIntents = know.intents.filter((i) => i.t <= now);
  const lastUserAt = userIntents.length ? userIntents[userIntents.length - 1]!.t : -1;
  const pendingUser = know.ops.filter((op) => !op.background && op.tEnd === undefined);
  const userWaitingMs = pendingUser.length ? Math.max(...pendingUser.map((op) => now - op.t0)) : 0;
  const saves = know.ops.filter((op) => op.role === "save" && op.tEnd !== undefined);
  const lastSave = saves.length ? { ok: saves[saves.length - 1]!.outcome === "ok", t: saves[saves.length - 1]!.tEnd! } : undefined;
  const out: AskFacts = { now, inflight, recent, lastUserAt, userWaitingMs, stores: env.snapshot(), errorsShown: know.shownErrors, route: env.route };
  if (lastSave) out.lastSave = lastSave;
  return out;
}

export type { SimOp, SimWrite };
