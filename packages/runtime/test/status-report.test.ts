// The "[GenClass] Model ready" status line (runtime.ts -> the decider's onStatus listener). The model host notifies
// again while it stays ready (src/model/host.ts -> recordLatency: after the first decision, then every 5 s), and the
// compat matrix (compat/, 2026-10-10) found the line printed again after the first decision in every React app with
// discovered state. It is printed once per transition into ready.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "../src/index.js";
import { reflexRegistry } from "../src/reflex/start.js";
import type { DecisionProvider, ModelStatus } from "../src/types.js";
import { drain, FakeClock, FakeServer, makeGlobal } from "./helpers.js";

class StatusDecider implements DecisionProvider {
  status: ModelStatus = { state: "loading" };
  private fns = new Set<(s: ModelStatus) => void>();
  ready = () => Promise.resolve();
  evaluate = () => Promise.reject(new Error("no model"));
  onStatus(fn: (s: ModelStatus) => void) {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
  set(s: ModelStatus) {
    this.status = s;
    for (const f of this.fns) f(s);
  }
}

function run() {
  const clock = new FakeClock();
  const lines: string[] = [];
  const events: ModelStatus[] = [];
  const decider = new StatusDecider();
  const rt = createRuntime({ clock, global: makeGlobal(new FakeServer(clock)), decider, report: (r) => lines.push(r.message), telemetry: false });
  rt.on("status", (s) => events.push(s));
  return { decider, lines, events };
}

const READY: ModelStatus = { state: "ready", model: "genclass-runtime-r17", device: "wasm", variant: "q8", loadMs: 780 };
const readyLines = (lines: string[]) => lines.filter((l) => l.includes("[GenClass] Model ready"));

describe("status report: Model ready (CONTRACT §10, model status)", () => {
  it("is printed once when the model becomes ready, not on later status updates while it stays ready", () => {
    const { decider, lines, events } = run();
    decider.set(READY);
    decider.set({ ...READY, latency: { p50: 40, p90: 60, n: 1, tokensP50: 300, msPerToken: 0.13, source: "evaluations" } } as ModelStatus);
    decider.set({ ...READY, latency: { p50: 42, p90: 70, n: 9, tokensP50: 310, msPerToken: 0.13, source: "evaluations" } } as ModelStatus);
    expect(readyLines(lines)).toEqual(["[GenClass] Model ready (genclass-runtime-r17, wasm, q8, 0.78s). Mode: observe."]);
    // every update still reaches status listeners (devtools)
    expect(events.length).toBe(3);
  });

  it("is printed again after the model reloads (ready, then not ready, then ready)", () => {
    const { decider, lines } = run();
    decider.set(READY);
    decider.set({ state: "loading" });
    decider.set(READY);
    expect(readyLines(lines).length).toBe(2);
  });

  it("errors keep their own lines", () => {
    const { decider, lines } = run();
    decider.set({ state: "error", error: "bad model" });
    expect(lines.join("\n")).toContain("Model unavailable (bad model); observing only.");
    expect(readyLines(lines)).toEqual([]);
  });

  it("a model running inline says so in the ready line", () => {
    const { decider, lines } = run();
    decider.set({ ...READY, worker: false, workerError: "CSP" });
    expect(readyLines(lines)).toEqual(["[GenClass] Model ready (genclass-runtime-r17, wasm, q8, 0.78s; inline on the main thread). Mode: observe."]);
  });

  it("inlineFallback: false with an unavailable worker: one warning naming the worker error and the CSP directive, no ready line", async () => {
    const warned: string[] = [];
    const clock = new FakeClock();
    const decider = new StatusDecider();
    const lines: string[] = [];
    const g = makeGlobal(new FakeServer(clock), { console: { warn: (...a: unknown[]) => warned.push(a.map(String).join(" ")), info() {}, log() {}, error() {} } });
    createRuntime({ clock, global: g, decider, report: (r) => lines.push(r.message), telemetry: false });
    decider.set({ state: "skipped", reason: "worker-unavailable", worker: false, workerError: "CSP: worker-src 'none'" });
    decider.set({ state: "skipped", reason: "worker-unavailable", worker: false, workerError: "CSP: worker-src 'none'" });
    await vi.waitFor(() => expect(warned).not.toEqual([])); // the sentence is a lazy file (src/model/why.ts)
    await drain();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("The model worker could not start (CSP: worker-src 'none') and model.inlineFallback is false");
    expect(warned[0]).toContain("worker-src 'self'");
    expect(readyLines(lines)).toEqual([]);
  });

  it("inlineFallback: false with preload eager and no Worker: the host is skipped before the runtime subscribes, and the same one warning is printed", async () => {
    const warned: string[] = [];
    const clock = new FakeClock();
    const lines: string[] = [];
    const g = makeGlobal(new FakeServer(clock), { console: { warn: (...a: unknown[]) => warned.push(a.map(String).join(" ")), info() {}, log() {}, error() {} } });
    const model = {
      engine: "text",
      preload: "eager",
      inlineFallback: false,
      loadIf: () => true,
      workerFactory: () => {
        throw new Error("CSP: worker-src 'none'");
      },
    } as never;
    const rt = createRuntime({ clock, global: g, model, report: (r) => lines.push(r.message), telemetry: false, observe: { fetch: false, timers: false } });
    await vi.waitFor(() => expect(rt.status.state).toBe("skipped"));
    expect(rt.status).toMatchObject({ state: "skipped", reason: "worker-unavailable", workerError: "CSP: worker-src 'none'" });
    await vi.waitFor(() => expect(warned).not.toEqual([]));
    await drain();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("The model worker could not start (CSP: worker-src 'none') and model.inlineFallback is false");
    expect(lines.filter((l) => l.includes("Model not loaded"))).toEqual([]);
    rt.destroy();
  });
});

describe("status report: why there is no text model (src/model/why.ts, a file loaded when there is something to say)", () => {
  afterEach(() => {
    delete reflexRegistry.loader;
    vi.doUnmock("../src/model/why.js");
    vi.resetModules();
  });
  const start = (create: typeof createRuntime, o: Record<string, unknown>) => {
    const clock = new FakeClock();
    const lines: string[] = [];
    const warned: string[] = [];
    const g = makeGlobal(new FakeServer(clock), { navigator: { deviceMemory: 2 }, console: { warn: (...a: unknown[]) => warned.push(a.map(String).join(" ")), info() {}, log() {}, error() {} } });
    const rt = create({ clock, global: g, report: (r: { message: string }) => lines.push(r.message), telemetry: false, observe: { fetch: false, timers: false }, ...o } as never);
    return { rt, lines, warned };
  };

  it("the default model cannot load where the text model is skipped: one warning, then the reason", async () => {
    reflexRegistry.loader = () => Promise.reject(new Error("blocked"));
    const { rt, lines, warned } = start(createRuntime, { model: {} });
    await vi.waitFor(() => expect(lines).not.toEqual([]));
    expect(warned).toEqual(["[GenClass] GenClass 1 could not load (blocked); using the text model."]);
    expect(lines).toEqual([expect.stringMatching(/^\[GenClass\] Model not loaded: this device reports 2 GB of memory and model\.loadIf asks for at least 4 GB\./)]);
    rt.destroy();
  });

  it("without that file (offline, an old deploy) a short line still says it, and nothing is thrown", async () => {
    vi.resetModules();
    vi.doMock("../src/model/why.js", () => {
      throw new Error("offline");
    });
    const { createRuntime: create } = await import("../src/index.js");
    const { rt, lines } = start(create, { model: { engine: "text" } });
    await vi.waitFor(() => expect(lines).toEqual(["[GenClass] Model unavailable (device-memory); observing only."]));
    const decider = new StatusDecider();
    const w = start(create, { decider });
    decider.set({ state: "skipped", reason: "worker-unavailable", worker: false, workerError: "CSP: worker-src 'none'" });
    await vi.waitFor(() => expect(w.warned).toEqual(["[GenClass] Model unavailable (CSP: worker-src 'none'); observing only."]));
    rt.destroy();
    w.rt.destroy();
  });

  it("says nothing about a runtime that is gone by then", async () => {
    const { rt, lines, warned } = start(createRuntime, { model: { engine: "text" } });
    rt.destroy();
    await import("../src/model/why.js");
    await drain();
    expect([...lines, ...warned]).toEqual([]);
  });
});
