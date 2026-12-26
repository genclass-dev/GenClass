// The first-load side of Reflex (the chunk is src/reflex/index.ts): a DecisionProvider that imports the chunk, answers
// the built-in questions with it in the same task (`now`), and creates the text model only for what needs words: an
// app's own questions (rt.ask, standing questions) and situations that offer an action or a diagnosis of its own. If
// the chunk cannot load, the text model takes over as before 0.4.

import type { Answer, DecisionProvider, EvaluateRequest, LiveTrace, ModelStatus } from "../types.js";
import type { SitEnv, SubjectSpec } from "../situation/env.js";
import type { FeatureMap } from "./features.js";
import type { RuntimeImpl } from "../runtime.js";
import { REFLEX_ACTIONS } from "../situation/questions.js";

export type ReflexChunk = typeof import("./index.js");

/** Where the chunk comes from (ESM: ./index.js; the script tag sets `loader`, src/cdn/global.ts). */
export const reflexRegistry: { loader?: () => Promise<ReflexChunk> } = {};

/** The question as the text model knows it: without the actions only Reflex can choose. */
function worded(r: EvaluateRequest): EvaluateRequest {
  const a = r.questions.action;
  const no = REFLEX_ACTIONS[r.trigger];
  if (!no || a?.type !== "choice" || !no.some((k) => k in a.criteria)) return r;
  const { action: _, ...rest } = r.questions;
  const criteria = Object.fromEntries(Object.entries(a.criteria).filter(([k]) => !no.includes(k)));
  return { ...r, questions: Object.keys(criteria).length > 1 ? { ...r.questions, action: { ...a, criteria } } : rest };
}

export class ReflexProvider implements DecisionProvider {
  private text: DecisionProvider | null = null;
  private subs = new Set<(s: ModelStatus) => void>();
  private p: Promise<void> | null = null;
  private failed = false;
  private gone = false;
  private st: ModelStatus = { state: "off" };
  /** Situations offer what only Reflex can choose (REFLEX_ACTIONS). */
  get senses(): boolean {
    return !this.failed;
  }
  /** The runtime this answers for: the chunk's request-order evidence is installed on it. */
  rt?: RuntimeImpl;
  /** Set once the chunk is here, before its weights are: a situation of that moment is judged by these numbers later. */
  read?: (x: LiveTrace) => FeatureMap;
  /** Set once the weights are here: its presence tells the runtime that decisions take no time. */
  now?: (r: EvaluateRequest, x: LiveTrace) => Record<string, Answer> | null;
  constructor(
    private readonly makeText: () => DecisionProvider,
    lazy?: boolean,
  ) {
    if (!lazy) this.ready().catch(() => undefined);
  }
  get status(): ModelStatus {
    return this.failed ? this.base().status : this.st;
  }
  private set(s: ModelStatus): void {
    this.st = s;
    this.tell(s);
  }
  private tell(s: ModelStatus): void {
    this.subs.forEach((f) => f(s));
  }
  private base(): DecisionProvider {
    if (!this.text) {
      this.text = this.makeText();
      const heard = (s: ModelStatus): void => {
        if (this.failed) this.tell(s);
        else if (s.state === "error" || s.state === "skipped") this.rt?.textGone(s);
      };
      this.text.onStatus?.(heard);
      if (!this.failed && this.text.status.state === "skipped") heard(this.text.status);
    }
    return this.text;
  }
  ready(): Promise<void> {
    return (this.p ??= this.load());
  }
  private async load(): Promise<void> {
    this.set({ state: "loading" });
    // Not within the caller's own run: for a request made there, Chrome looks up the lines of every script on the stack,
    // which means parsing the page's whole bundle once more (about 10 ms, 35 ms on a slow phone, before the first paint).
    await null;
    if (this.gone) return;
    try {
      const c = await (reflexRegistry.loader ?? (() => import("./index.js")))();
      if (this.gone) return;
      this.read = (x) => c.reflexFeatures(x.env as SitEnv, x.spec as SubjectSpec);
      this.rt?.useSenses(c.SENSES);
      const i = await c.load();
      if (this.gone) return;
      this.now = (r, x) => {
        // (a press cannot wait for words)
        if (r.trigger !== "press" && c.unknown(r.questions)) {
          const b = this.base();
          if (b.status.state === "ready") return null;
          // until the text model is here (or where it never comes), Reflex decides without the app's own names
          b.ready().catch(() => undefined);
        }
        return c.decide((x.seen as FeatureMap | undefined) ?? this.read!(x), r.trigger, r.questions);
      };
      this.set({ state: "ready", model: "GenClass Reflex", version: i.version, gate: i.gate, bytes: i.bytes, worker: false });
    } catch (e) {
      if (this.gone) return;
      this.failed = true;
      this.read = undefined;
      const b = this.base();
      this.rt?.modelFallback(e, b.status);
      const r = b.ready();
      if (b.status.state !== "loading") this.tell(b.status); // it says "loading" itself
      return r;
    }
  }
  /** An app's own question waits here for the text model: its download may take longer than an answer is allowed to. */
  asks(): Promise<void> {
    return this.base().ready();
  }
  /** What `now` does not answer: the text model does. */
  async evaluate(r: EvaluateRequest): Promise<Record<string, Answer>> {
    const b = this.base();
    if (!this.failed && b.status.state !== "ready") await b.ready();
    return b.evaluate(worded(r));
  }
  onStatus(fn: (s: ModelStatus) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  dispose(): void {
    this.gone = true;
    this.text?.dispose?.();
  }
}
