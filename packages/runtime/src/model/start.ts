// The first-load side of the text model: a DecisionProvider that creates the host (src/model/lazy.ts, its own chunk)
// when it is wanted. Before that its status is "off", or "loading" once something waits for it.

import type { Answer, DecisionProvider, ModelStatus } from "../types.js";
import type { EvaluateOk, ModelEvaluateRequest, ModelHost, ModelHostOptions, ModelHostStats, ModelHostStatus } from "./host.js";

/** Where the text model is published (the @genclass/runtime-model npm package on jsDelivr). */
export const DEFAULT_MODEL_BASE_URL = "https://cdn.jsdelivr.net/npm/@genclass/runtime-model@0.2.0/files/";

/** Where its code comes from (ESM: ./lazy.js; the script tag sets `loader`). */
export const textRegistry: { loader?: () => Promise<TextCode> } = {};
type TextCode = typeof import("./lazy.js");
export const textCode = (): Promise<TextCode> => (textRegistry.loader ?? (() => import("./lazy.js")))();

/** The local text model for direct use: `ready()`, `evaluate()`, `measure()` and the rest wait for its code to load. */
export function createModelHost(o: ModelHostOptions = {}): ModelHost {
  return new TextProvider(() => textCode().then((x) => x.createModelHost(o)), o.preload === "lazy");
}

export class TextProvider implements ModelHost {
  private h: ModelHost | null = null;
  private p: Promise<ModelHost> | null = null;
  private gone = false;
  private subs = new Set<(s: ModelStatus) => void>();
  private st: ModelStatus = { state: "off" };
  constructor(
    private readonly make: () => Promise<DecisionProvider>,
    lazy?: boolean,
  ) {
    if (!lazy) this.host().catch(() => undefined);
  }
  private tell = (s: ModelStatus): void => this.subs.forEach((f) => f(s));
  private host(): Promise<ModelHost> {
    if (!this.p) {
      this.p = this.make().then(
        (x) => {
          const h = (this.h = x as ModelHost);
          h.onStatus?.(this.tell);
          if (this.gone) h.dispose?.();
          else if (this.status !== this.st) this.tell(h.status);
          return h;
        },
        (e) => {
          this.tell((this.st = { state: "error", error: `model host unavailable: ${(e as Error)?.message ?? e}` }));
          throw e;
        },
      );
    }
    return this.p;
  }
  get status(): ModelHostStatus {
    const s = this.h?.status;
    // the host is here and starts loading in this same moment
    return (s && (s.state !== "off" || this.st.state !== "loading") ? s : this.st) as ModelHostStatus;
  }
  get stats(): ModelHostStats {
    return this.h?.stats ?? { requests: 0, completed: 0, failed: 0, timeouts: 0, busy: 0, notReady: 0 };
  }
  load(): Promise<void> {
    return this.host().then((h) => h.load());
  }
  evaluateDetailed(r: ModelEvaluateRequest): Promise<EvaluateOk> {
    return this.host().then((h) => h.evaluateDetailed(r));
  }
  measure(state: unknown, questions?: unknown): ReturnType<ModelHost["measure"]> {
    return this.host().then((h) => h.measure(state, questions));
  }
  ready(): Promise<void> {
    if (!this.h && this.st.state === "off") this.tell((this.st = { state: "loading" }));
    return this.h ? this.h.ready() : this.host().then((h) => h.ready());
  }
  evaluate(r: ModelEvaluateRequest): Promise<Record<string, Answer>> {
    return this.h ? this.h.evaluate(r) : this.host().then((h) => h.evaluate(r));
  }
  onStatus(fn: (s: never) => void): () => void {
    this.subs.add(fn as (s: ModelStatus) => void);
    return () => void this.subs.delete(fn as (s: ModelStatus) => void);
  }
  dispose(): void {
    this.gone = true;
    this.h?.dispose?.();
  }
}
