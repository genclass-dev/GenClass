// The text model's side of the package that only loads when it is used (src/model/start.ts imports it on demand): the
// host with its options mapped, and the wrapper that unloads it after an idle time.

import type { Clock, DecisionProvider, DeviceEnv, EvaluateRequest, ModelOptions, ModelStatus } from "../types.js";
import { browserClock } from "../clock.js";
import { createModelHost } from "./host.js";

export { createModelHost } from "./host.js";

function hostOptions(m: ModelOptions, env: DeviceEnv): Record<string, unknown> {
  const { engine: _e, loadIf: _l, inlineFallback: _i, threads, timeoutMs, maxDecisionsPerMinute: _d, unloadAfterIdleMs: _u, ...rest } = m;
  const out: Record<string, unknown> = { ...rest };
  if (typeof threads === "number" && threads >= 1) out.maxThreads = Math.floor(threads);
  else if (threads === "auto" && typeof env.cores === "number") out.maxThreads = Math.min(4, Math.max(1, env.cores - 1));
  if (typeof timeoutMs === "number" && timeoutMs > 0) out.timeoutMs = timeoutMs;
  // inlineFallback:false: the host then never runs the model on the main thread (status "skipped", worker-unavailable)
  if (m.inlineFallback === false) out.inlineFallback = false;
  return out;
}

/** The model host for these options (device floor already checked: src/index.ts makeHost). */
export function createText(m: ModelOptions, env: DeviceEnv, fetchFn: typeof fetch | undefined, clock: Clock | undefined): DecisionProvider {
  const create = () => createModelHost({ ...(hostOptions(m, env) as ModelOptions), ...(fetchFn ? { fetch: fetchFn } : {}), ...(clock ? { clock } : {}) });
  const idle = m.unloadAfterIdleMs;
  return typeof idle === "number" && idle > 0 ? new IdleUnloadProvider(create, idle, clock ?? browserClock) : create();
}

/**
 * model.unloadAfterIdleMs (OPTIONS-SPEC §4.18): tears the host down after `idleMs` without an evaluation (state
 * "unloaded"); `ready()` or the next evaluation starts a reload from the cache (an evaluation that finds it unloaded is
 * itself rejected: fail open, released unchanged). The runtime asks for `ready()` at the next salient situation
 * (runtime.ts consultable / trigger), which in observe is then decided once the model is back.
 */
export class IdleUnloadProvider implements DecisionProvider {
  private host: DecisionProvider | null;
  private timer: unknown = null;
  private subs = new Set<(s: ModelStatus) => void>();
  private unsub: (() => void) | null = null;
  constructor(
    private readonly create: () => DecisionProvider,
    private readonly idleMs: number,
    private readonly clock: Clock,
  ) {
    this.host = this.attach(create());
    this.arm();
  }
  private attach(h: DecisionProvider): DecisionProvider {
    this.unsub = h.onStatus?.((s) => this.subs.forEach((f) => f(s))) ?? null;
    return h;
  }
  private arm(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => this.unload(), this.idleMs);
  }
  private unload(): void {
    this.timer = null;
    const h = this.host;
    if (!h) return;
    this.host = null;
    this.unsub?.();
    this.unsub = null;
    h.dispose?.();
    const s = this.status;
    this.subs.forEach((f) => f(s));
  }
  get status(): ModelStatus {
    return this.host ? this.host.status : { state: "unloaded" };
  }
  ready(): Promise<void> {
    // a reload asked for (the runtime's next salient situation, rt.ready): idle from now on until it is used
    if (!this.host) {
      this.host = this.attach(this.create());
      this.arm();
    }
    return this.host.ready();
  }
  evaluate(req: EvaluateRequest): ReturnType<DecisionProvider["evaluate"]> {
    this.arm();
    if (!this.host) {
      this.host = this.attach(this.create());
      return Promise.reject(new Error("model reloading after idle unload"));
    }
    return this.host.evaluate(req);
  }
  onStatus(fn: (s: ModelStatus) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  dispose(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.unsub?.();
    this.host?.dispose?.();
    this.host = null;
  }
}
