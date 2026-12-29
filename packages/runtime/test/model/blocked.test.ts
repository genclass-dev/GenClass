// A model download the browser blocked (a Content-Security-Policy, most often): src/model/blocked.ts classifies the
// load error (plus the page's and the worker's securitypolicyviolation events), the host puts it in status.blocked,
// and the runtime prints one warning that names the blocked origin and the fix (Troy trial, 2026-10-09: the model
// failed with a bare "Failed to fetch" at info level under `connect-src 'self'`).
import { describe, expect, it, vi } from "vitest";
import { createRuntime } from "../../src/index.js";
import { blockedFetch, blockedMessage, violationOf } from "../../src/model/blocked.js";
import { createModelHost, type WorkerLike } from "../../src/model/host.js";
import type { FromWorker, ToWorker } from "../../src/model/protocol.js";
import type { DecisionProvider, ModelStatus } from "../../src/types.js";
import { drain, FakeClock, FakeServer, makeGlobal } from "../helpers.js";

const CARD = "https://cdn.jsdelivr.net/npm/@genclass/runtime-model@0.2.0/files/model.json";
const CARD_ERR = `model card download failed for ${CARD}: Failed to fetch`;
const PAGE = "https://troy.example";

describe("blockedFetch", () => {
  it("a network-type failure of a cross-origin download is a probable block, named by origin", () => {
    expect(blockedFetch(CARD_ERR, [], PAGE)).toEqual({ url: CARD, origin: "https://cdn.jsdelivr.net", csp: false });
    // Firefox and Safari wording
    expect(blockedFetch(`download failed for ${CARD}: NetworkError when attempting to fetch resource.`, [], PAGE)?.origin).toBe("https://cdn.jsdelivr.net");
    expect(blockedFetch(`download failed for ${CARD}: Load failed`, [], PAGE)?.origin).toBe("https://cdn.jsdelivr.net");
  });

  it("names the URL the network error was about (the ORT wasm), not the first one in the message", () => {
    const wasm = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.wasm";
    const err = `onnxruntime-web wasm download failed for ${wasm}: Failed to fetch; no plan could run the model: q8/wasm: no available backend found`;
    expect(blockedFetch(err, [], PAGE)).toMatchObject({ url: wasm, csp: false });
  });

  it("a CSP violation for that origin confirms it (with the directive)", () => {
    const v = { blockedURI: CARD, directive: "connect-src" };
    expect(blockedFetch(CARD_ERR, [v], PAGE)).toEqual({ url: CARD, origin: "https://cdn.jsdelivr.net", csp: true, directive: "connect-src" });
    // a violation explains an error that names no URL (e.g. a blocked worker script)
    expect(blockedFetch("the model worker crashed: Script error", [{ blockedURI: "https://cdn.jsdelivr.net/x/worker.js", directive: "worker-src" }], PAGE)).toMatchObject({ csp: true, directive: "worker-src" });
  });

  it("anything else is not a block: HTTP errors, checksums, same-origin failures, WebGPU", () => {
    expect(blockedFetch(`download failed: HTTP 404 for ${CARD}`, [], PAGE)).toBeNull();
    expect(blockedFetch(`checksum mismatch for model.onnx`, [], PAGE)).toBeNull();
    expect(blockedFetch(`model card download failed for ${PAGE}/genclass-model/model.json: Failed to fetch`, [], PAGE)).toBeNull();
    expect(blockedFetch("WebGPU did not come up (timeout)", [], PAGE)).toBeNull();
    expect(blockedFetch(undefined, [], PAGE)).toBeNull();
    // a violation for another origin does not explain a 404
    expect(blockedFetch(`download failed: HTTP 404 for ${CARD}`, [{ blockedURI: "https://fonts.example/a.woff", directive: "font-src" }], PAGE)).toBeNull();
  });

  it("violationOf keeps http(s) blocks only and prefers effectiveDirective", () => {
    expect(violationOf({ blockedURI: CARD, effectiveDirective: "connect-src", violatedDirective: "default-src" })).toEqual({ blockedURI: CARD, directive: "connect-src" });
    expect(violationOf({ blockedURI: "inline", violatedDirective: "script-src" })).toBeNull();
    expect(violationOf({ blockedURI: "eval" })).toBeNull();
    expect(violationOf(null)).toBeNull();
  });

  it("violationOf drops report-only events: a policy in report-only mode blocks nothing", () => {
    expect(violationOf({ blockedURI: CARD, effectiveDirective: "connect-src", disposition: "report" })).toBeNull();
    expect(violationOf({ blockedURI: CARD, effectiveDirective: "connect-src", disposition: "enforce" })).toEqual({ blockedURI: CARD, directive: "connect-src" });
  });

  it("an error that names no URL is explained only by a blocked worker script, never by another download on the page", () => {
    const beacon = { blockedURI: "https://www.google-analytics.com/g/collect", directive: "connect-src" };
    const script = { blockedURI: "https://ads.example/tag.js", directive: "script-src-elem" };
    for (const err of [
      "the model worker crashed: RangeError: WebAssembly.Memory(): could not allocate memory",
      "the model worker stopped responding while loading (session)",
      "no plan could run the model: q8/wasm: wasm session creation timed out after 180000 ms",
    ]) {
      expect(blockedFetch(err, [beacon], PAGE), err).toBeNull();
      expect(blockedFetch(err, [script, beacon], PAGE), err).toBeNull();
    }
    // the blocked worker script still explains a worker that never ran
    expect(blockedFetch("the model worker crashed: Script error", [beacon, { blockedURI: "https://cdn.jsdelivr.net/x/worker.js", directive: "worker-src" }], PAGE)).toMatchObject({
      origin: "https://cdn.jsdelivr.net",
      csp: true,
      directive: "worker-src",
    });
  });

  it("a network failure of a named download is blamed only on a violation of its own origin, never on another origin's blocked beacon or script", () => {
    const script = { blockedURI: "https://ads.example/tag.js", directive: "script-src-elem" };
    const beacon = { blockedURI: "https://www.google-analytics.com/g/collect", directive: "connect-src" };
    expect(blockedFetch(CARD_ERR, [script], PAGE)).toEqual({ url: CARD, origin: "https://cdn.jsdelivr.net", csp: false });
    // an enforced connect-src block of another origin's beacon: the download stays a probable block of its own origin
    const selfHosted = "https://models.example.net/genclass/model.json"; // another origin, no CORS
    const wasm = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.wasm"; // offline
    for (const [err, url] of [
      [CARD_ERR, CARD],
      [`model card download failed for ${selfHosted}: Failed to fetch`, selfHosted],
      [`onnxruntime-web wasm download failed for ${wasm}: Failed to fetch; no plan could run the model: q8/wasm: no available backend found`, wasm],
    ]) {
      expect(blockedFetch(err, [beacon], PAGE), err).toEqual({ url, origin: new URL(url).origin, csp: false });
      expect(blockedFetch(err, [script, beacon], PAGE), err).toEqual({ url, origin: new URL(url).origin, csp: false });
    }
    // a blocked redirect is reported under the request's original URL (CSP3 never exposes the redirect target), so
    // the violation of the download the error names still confirms the block
    const release = "https://github.com/o/r/releases/download/v1/genclass-q8.onnx";
    expect(blockedFetch(`download failed for ${release}: Failed to fetch`, [beacon, script, { blockedURI: release, directive: "connect-src" }], PAGE)).toEqual({
      url: release,
      origin: "https://github.com",
      csp: true,
      directive: "connect-src",
    });
  });

  it("the message names the origin, both fixes and the blocked URL", () => {
    const m = blockedMessage({ url: CARD, origin: "https://cdn.jsdelivr.net", csp: true, directive: "connect-src" });
    expect(m).toContain("https://cdn.jsdelivr.net was blocked by this page's Content-Security-Policy (connect-src)");
    expect(m).toContain("npx @genclass/runtime fetch-model public/genclass-model");
    expect(m).toContain('model: { baseUrl: "/genclass-model/", ortWasmPaths: "/genclass-model/ort/" }');
    expect(m).toContain("allow https://cdn.jsdelivr.net in the CSP's connect-src");
    expect(m).toContain(CARD);
    expect(blockedMessage({ url: CARD, origin: "https://cdn.jsdelivr.net", csp: false })).toContain("most likely a Content-Security-Policy connect-src");
  });
});

class FakeWorker implements WorkerLike {
  sent: ToWorker[] = [];
  private listeners: Record<string, Array<(ev: any) => void>> = { message: [], error: [], messageerror: [] };
  postMessage(m: ToWorker): void {
    this.sent.push(m);
  }
  terminate(): void {}
  addEventListener(type: string, fn: (ev: any) => void): void {
    this.listeners[type].push(fn);
  }
  emit(m: FromWorker): void {
    for (const fn of this.listeners.message) fn({ data: m });
  }
}

describe("ModelHost status.blocked", () => {
  const host = () => {
    const w = new FakeWorker();
    const h = createModelHost({ preload: "eager", workerFactory: () => w, device: "wasm" });
    w.emit({ type: "hello" });
    return { h, w };
  };

  it("an error status from a blocked cross-origin download carries `blocked`", () => {
    const { h, w } = host();
    w.emit({ type: "status", status: { state: "error", error: CARD_ERR } });
    expect(h.status.blocked).toMatchObject({ origin: "https://cdn.jsdelivr.net", csp: false });
  });

  it("the worker's securitypolicyviolation (posted as `csp`) makes it a confirmed CSP block", () => {
    const { h, w } = host();
    w.emit({ type: "csp", violation: { blockedURI: CARD, directive: "connect-src" } });
    w.emit({ type: "status", status: { state: "error", error: CARD_ERR } });
    expect(h.status.blocked).toEqual({ url: CARD, origin: "https://cdn.jsdelivr.net", csp: true, directive: "connect-src" });
  });

  it("other errors stay without `blocked`", () => {
    const { h, w } = host();
    w.emit({ type: "status", status: { state: "error", error: `download failed: HTTP 404 for ${CARD}` } });
    expect(h.status.blocked).toBeUndefined();
  });
});

describe("ModelHost status.blocked names only a block of GenClass's own download (CONTRACT §10)", () => {
  /** A page `document` whose securitypolicyviolation listeners the test can fire and count. */
  function withPage(run: (fire: (ev: unknown) => void, listeners: Set<(ev: unknown) => void>) => void): void {
    const listeners = new Set<(ev: unknown) => void>();
    const g = globalThis as { document?: unknown };
    const had = Object.getOwnPropertyDescriptor(g, "document");
    g.document = { addEventListener: (_t: string, f: (ev: unknown) => void) => listeners.add(f), removeEventListener: (_t: string, f: (ev: unknown) => void) => listeners.delete(f) };
    try {
      run((ev) => listeners.forEach((f) => f(ev)), listeners);
    } finally {
      if (had) Object.defineProperty(g, "document", had);
      else delete g.document;
    }
  }
  const crash = "the model worker crashed: RangeError: WebAssembly.Memory(): could not allocate memory";

  it("a report-only violation of an analytics beacon does not turn a worker crash into a CSP block", () => {
    withPage((fire) => {
      const w = new FakeWorker();
      const h = createModelHost({ preload: "eager", workerFactory: () => w, device: "wasm" });
      w.emit({ type: "hello" });
      fire({ blockedURI: "https://www.google-analytics.com/g/collect", effectiveDirective: "connect-src", disposition: "report" });
      fire({ blockedURI: "https://ads.example/tag.js", effectiveDirective: "script-src-elem", disposition: "enforce" });
      w.emit({ type: "status", status: { state: "error", error: crash } });
      expect(h.status.state).toBe("error");
      expect(h.status.blocked).toBeUndefined();
      h.dispose();
    });
  });

  it("an enforced connect-src block of an analytics beacon never takes the place of the download the error names", () => {
    withPage((fire) => {
      const w = new FakeWorker();
      const h = createModelHost({ preload: "eager", workerFactory: () => w, device: "wasm" });
      w.emit({ type: "hello" });
      fire({ blockedURI: "https://www.google-analytics.com/g/collect", effectiveDirective: "connect-src", disposition: "enforce" });
      const wasm = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.wasm";
      w.emit({ type: "status", status: { state: "error", error: `onnxruntime-web wasm download failed for ${wasm}: Failed to fetch` } });
      expect(h.status.blocked).toEqual({ url: wasm, origin: "https://cdn.jsdelivr.net", csp: false });
      h.dispose();
    });
  });

  it("the page's violations are watched only while the model loads: an error ends the watch too", () => {
    withPage((_fire, listeners) => {
      const w = new FakeWorker();
      const h = createModelHost({ preload: "eager", workerFactory: () => w, device: "wasm" });
      w.emit({ type: "hello" });
      expect(listeners.size).toBe(1);
      w.emit({ type: "status", status: { state: "error", error: crash } });
      expect(listeners.size).toBe(0);
      h.dispose();
    });
  });

  it("a second load() watches again, and is not blamed on what was blocked during the first", () => {
    withPage((fire, listeners) => {
      const w = new FakeWorker();
      const h = createModelHost({ preload: "eager", workerFactory: () => w, device: "wasm" });
      w.emit({ type: "hello" });
      fire({ blockedURI: "https://cdn.example/worker.js", effectiveDirective: "worker-src" });
      w.emit({ type: "status", status: { state: "error", error: "no backend could be started" } });
      expect(h.status.blocked).toMatchObject({ origin: "https://cdn.example", csp: true });
      h.load().catch(() => undefined);
      expect(listeners.size).toBe(1);
      w.emit({ type: "status", status: { state: "error", error: "no backend could be started" } });
      expect(h.status.blocked).toBeUndefined();
      h.dispose();
    });
  });
});

describe("runtime warning", () => {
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
  const run = () => {
    const clock = new FakeClock();
    const warn: string[] = [];
    const info: string[] = [];
    const con = { warn: (...a: unknown[]) => warn.push(a.join(" ")), info: (...a: unknown[]) => info.push(a.join(" ")), log: (...a: unknown[]) => info.push(a.join(" ")), debug() {}, error() {}, groupCollapsed() {}, groupEnd() {} };
    const decider = new StatusDecider();
    createRuntime({ clock, global: makeGlobal(new FakeServer(clock), { console: con }), decider, report: (r) => info.push(r.message), telemetry: false });
    return { decider, warn, info };
  };

  it("a blocked model download prints ONE warning naming the origin and the fix (and no bare 'Model unavailable')", async () => {
    const { decider, warn, info } = run();
    const blocked = { url: CARD, origin: "https://cdn.jsdelivr.net", csp: true, directive: "connect-src" };
    decider.set({ state: "error", error: CARD_ERR, blocked });
    decider.set({ state: "error", error: CARD_ERR, blocked }); // a retry fails the same way
    await vi.waitFor(() => expect(warn).not.toEqual([])); // the sentence is a lazy file (src/model/why.ts)
    await drain();
    expect(warn.length).toBe(1);
    expect(warn[0]).toContain("[GenClass] The model could not load: https://cdn.jsdelivr.net was blocked by this page's Content-Security-Policy (connect-src)");
    expect(warn[0]).toContain("fetch-model");
    expect(info.join("\n")).not.toContain("Model unavailable");
  });

  it("other load errors keep the 'Model unavailable' status line and no warning", () => {
    const { decider, warn, info } = run();
    decider.set({ state: "error", error: "bad model" });
    expect(warn).toEqual([]);
    expect(info.join("\n")).toContain("Model unavailable (bad model); observing only.");
  });
});
