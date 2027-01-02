// @vitest-environment happy-dom
// The page's settings set after the zero-code entry ran (docs/runtime/API.md; src/cdn/auto-start.ts): a build
// that puts node_modules in a chunk of its own evaluates `@genclass/runtime/auto` before the app's genclass.config,
// although the app imports genclass.config first. Both run in one go, so each test sets GENCLASS_CONFIG right after
// startAuto(), as such a build does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TELEMETRY_NOTICE } from "../src/telemetry/config.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { TelemetryClient } from "../src/telemetry/client.js";

const W = globalThis as unknown as Record<string, unknown>;
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const TOKEN = "gc_0123456789abcdefghijkl";
const nativeFetch = W.fetch;
const tick = () => new Promise((r) => setTimeout(r, 5));
/** What the vendor chunk does. The model is off through the meta tag: no test loads one. */
const vendorChunk = (defaults = {}) => startAuto(defaults) as RuntimeImpl;
let GenClass: typeof import("../src/index.js").GenClass;
let startAuto: typeof import("../src/cdn/auto-start.js").startAuto;

let sent: { url: string; body: string }[];
let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  sent = [];
  W.fetch = vi.fn(async (url: unknown, init?: { body?: unknown }) => {
    sent.push({ url: String(url), body: String(init?.body ?? "") });
    return new Response("{}", { status: 200 });
  });
  info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  document.head.innerHTML = '<meta name="genclass" content="model=off, report=silent">';
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL("https://shop.example.com/");
  // loaded once the network is a fake: the diagnostics keep the fetch they find at import, so nothing leaves this test
  vi.resetModules();
  ({ GenClass } = await import("../src/index.js"));
  ({ startAuto } = await import("../src/cdn/auto-start.js"));
});

afterEach(async () => {
  GenClass.destroy();
  await tick(); // (the wait for the settings is over)
  delete W[HOOK];
  delete W.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__;
  delete W.__REDUX_DEVTOOLS_EXTENSION__;
  delete W.GENCLASS_CONFIG;
  W.fetch = nativeFetch;
  localStorage.clear();
  sessionStorage.clear();
  document.head.innerHTML = "";
  vi.restoreAllMocks();
});

describe("GENCLASS_CONFIG set after the zero-code entry ran (CONTRACT §2, API.md)", () => {
  it("the app's key arrives, on the same runtime", () => {
    const rt = vendorChunk();
    expect((rt.telemetry as TelemetryClient).token).toBeUndefined();
    W.GENCLASS_CONFIG = { token: TOKEN };
    expect(GenClass.runtime).toBe(rt);
    expect((rt.telemetry as TelemetryClient).token).toBe(TOKEN);
  });

  it("the mode, the policy and the protected requests arrive", () => {
    const rt = vendorChunk();
    expect(rt.mode).toBe("observe");
    W.GENCLASS_CONFIG = { mode: "guard", policy: { deny: ["delay"] }, requests: { protect: ["/api/pay"] }, scope: "functions" };
    expect(rt.mode).toBe("guard");
    expect(rt.scope).toBe("functions");
    expect([...(rt as unknown as { policy: { deny: Iterable<string> } }).policy.deny]).toContain("delay");
    const scope = (rt as unknown as { scopeOf(r: object): { protect?: boolean } | "ignore" | undefined }).scopeOf({ url: "https://shop.example.com/api/pay", method: "POST", channel: "fetch" });
    expect(JSON.stringify(scope)).toContain("protect");
  });

  it("the entry's own mode stays where the settings name none, and theirs wins where they do", async () => {
    const rt = vendorChunk({ mode: "guard" });
    W.GENCLASS_CONFIG = { token: TOKEN };
    expect(rt.mode).toBe("guard");
    GenClass.destroy();
    await tick();
    delete W.GENCLASS_CONFIG;
    const rt2 = vendorChunk({ mode: "guard" });
    W.GENCLASS_CONFIG = { mode: "observe" };
    expect(rt2.mode).toBe("observe");
  });

  it("telemetry: false is kept: nothing is sent, and the page never says that something is", async () => {
    const rt = vendorChunk();
    const before = rt.telemetry as TelemetryClient;
    W.GENCLASS_CONFIG = { telemetry: false, token: TOKEN };
    expect(rt.telemetry?.enabled).toBe(false);
    expect(before.stopped).toBe(true);
    await tick();
    GenClass.destroy();
    window.dispatchEvent(new Event("pagehide"));
    await tick();
    expect(sent).toEqual([]);
    expect(info.mock.calls.flat()).not.toContain(TELEMETRY_NOTICE);
  });

  it("one client sends, and the notice comes once, with the sentence about the app's key", async () => {
    const rt = vendorChunk();
    W.GENCLASS_CONFIG = { token: TOKEN };
    await tick();
    const notices = info.mock.calls.flat().filter((m) => String(m).startsWith(TELEMETRY_NOTICE));
    expect(notices).toHaveLength(1);
    expect(String(notices[0]).length).toBeGreaterThan(TELEMETRY_NOTICE.length);
    GenClass.destroy();
    await tick();
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) expect(s.body).toContain(TOKEN);
    void rt;
  });

  it("without settings the notice still comes", async () => {
    vendorChunk();
    await tick();
    expect(info.mock.calls.flat().filter((m) => m === TELEMETRY_NOTICE)).toHaveLength(1);
  });

  it("what packages took in between stays watched: a kept fetch, a timer, React's hook", async () => {
    const rt = vendorChunk();
    const kept = W.fetch as typeof fetch;
    const hook = W[HOOK] as { inject: unknown };
    W.GENCLASS_CONFIG = { token: TOKEN };
    expect(W.fetch).toBe(kept);
    expect(W[HOOK]).toBe(hook);
    expect(rt.discoveryStats()).not.toBeNull();
    await kept("/api/items");
    await tick();
    expect(rt.history().some((e) => JSON.stringify(e).includes("/api/items"))).toBe(true);
    expect(sent.filter((s) => s.url.includes("/api/items"))).toHaveLength(1);
  });

  it("observe, autoState and enabled: false take back what was installed", async () => {
    const native = W.fetch;
    let rt = vendorChunk();
    expect(W.fetch).not.toBe(native);
    W.GENCLASS_CONFIG = { observe: { fetch: false }, autoState: false };
    expect(W.fetch).toBe(native);
    expect(rt.discoveryStats()).toBeNull();
    GenClass.destroy();
    await tick();
    delete W.GENCLASS_CONFIG;
    sent.length = 0;
    rt = vendorChunk();
    W.GENCLASS_CONFIG = { enabled: false, token: TOKEN };
    expect(W.fetch).toBe(native);
    expect(rt.telemetry?.enabled).toBe(false);
    expect(GenClass.runtime).toBe(rt);
    await tick();
    expect(sent).toEqual([]);
  });

  it("the kill switch still wins", () => {
    localStorage.setItem("genclass", "off");
    const native = W.fetch;
    const rt = vendorChunk();
    W.GENCLASS_CONFIG = { mode: "guard", token: TOKEN };
    expect(rt.mode).toBe("observe");
    expect(W.fetch).toBe(native);
    expect(rt.telemetry?.enabled).toBe(false);
    GenClass.destroy();
    localStorage.setItem("genclass", "observe");
    delete W.GENCLASS_CONFIG;
    const rt2 = vendorChunk();
    W.GENCLASS_CONFIG = { mode: "guard" };
    expect(rt2.mode).toBe("observe");
  });

  it("GENCLASS_CONFIG is a plain value afterwards, and Object.assign onto what is there works", async () => {
    const rt = vendorChunk();
    expect(W.GENCLASS_CONFIG).toBeUndefined();
    W.GENCLASS_CONFIG = Object.assign({ token: TOKEN }, W.GENCLASS_CONFIG);
    expect(W.GENCLASS_CONFIG).toEqual({ token: TOKEN });
    expect(Object.getOwnPropertyDescriptor(W, "GENCLASS_CONFIG")).toMatchObject({ writable: true, enumerable: true, configurable: true });
    W.GENCLASS_CONFIG = { mode: "guard" }; // a second one is not read
    expect(rt.mode).toBe("observe");
  });

  it("settings that come after the page's start change nothing", async () => {
    const rt = vendorChunk();
    await tick();
    expect(Object.getOwnPropertyDescriptor(W, "GENCLASS_CONFIG")).toBeUndefined();
    W.GENCLASS_CONFIG = { mode: "guard", token: TOKEN };
    expect(rt.mode).toBe("observe");
    expect((rt.telemetry as TelemetryClient).token).toBeUndefined();
  });

  it("settings that were there in time are not waited for", () => {
    W.GENCLASS_CONFIG = { token: TOKEN };
    const rt = vendorChunk();
    expect((rt.telemetry as TelemetryClient).token).toBe(TOKEN);
    W.GENCLASS_CONFIG = { mode: "guard" };
    expect(rt.mode).toBe("observe");
  });

  it("a runtime the app started itself is left alone", () => {
    const own = GenClass.init({ model: false, telemetry: false, report: "silent" });
    expect(vendorChunk()).toBe(own);
    W.GENCLASS_CONFIG = { mode: "guard" };
    expect(own.mode).toBe("observe");
  });

  it("a wrong mode is said once and runs as observe; nothing is thrown at the app", () => {
    const rt = vendorChunk();
    expect(() => (W.GENCLASS_CONFIG = { mode: "gaurd", token: TOKEN })).not.toThrow();
    expect(() => (W.GENCLASS_CONFIG = 7)).not.toThrow();
    expect(rt.mode).toBe("observe");
    expect(warn.mock.calls.flat().filter((m) => String(m).includes("GENCLASS_CONFIG.mode"))).toHaveLength(1);
  });
});
