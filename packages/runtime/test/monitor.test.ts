// The monitor (InitOptions.monitor, TELEMETRY.md "Monitor", docs/platform/PROTOCOL.md): on with telemetry and the
// app's token, off with any opt-out; errors with their stack, crumbs that never hold text, failed requests, traces
// linked to the server, page speed, freezes, one session per page load, its own sender with the 60 kB cut and the
// request budget; and a session whose event log and situation are the same with it on and off (AGENTS.md rules 1, 3).

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the telemetry transport keeps the page's fetch and sendBeacon from when it loaded: these stand-ins are put in place
// first, so nothing here reaches the network
const net = vi.hoisted(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  const real = { fetch: g.fetch, navigator: Object.getOwnPropertyDescriptor(g, "navigator") };
  const calls: { url: string; body: string; type?: string; beacon: boolean }[] = [];
  const state = { status: 202, headers: {} as Record<string, string> };
  g.fetch = async (url: unknown, init?: { body?: unknown; headers?: Record<string, string> }) => {
    calls.push({ url: String(url), body: String(init?.body ?? ""), type: init?.headers?.["content-type"], beacon: false });
    return new Response(null, { status: state.status, headers: state.headers });
  };
  const beacon = (url: string, body?: unknown) => {
    calls.push({ url: String(url), body: String(body ?? ""), beacon: true });
    return true;
  };
  Object.defineProperty(g, "navigator", { value: { userAgent: "node", sendBeacon: beacon }, configurable: true, writable: true });
  return { calls, state, real };
});

import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { stateText } from "../src/situation/serialize.js";
import * as chunk from "../src/monitor/index.js";
import { EARLY_MAX, monitorRegistry } from "../src/monitor/start.js";
import type { MonitorChunk } from "../src/monitor/index.js";
import { watchRegistry } from "../src/watch/start.js";
import { MONITOR_NOTICE } from "../src/telemetry/config.js";
import { FakeClock, FakeServer, ScriptedDecider } from "./helpers.js";

afterAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.fetch = net.real.fetch;
  if (net.real.navigator) Object.defineProperty(g, "navigator", net.real.navigator);
});

const TOKEN = "gc_abcdefghijklmnopqrstuv";
const T0 = 1_760_000_000_000;
const TR = "4bf92f3577b34da6a3ce929d0e0e4736";
const SP = "00f067aa0ba902b7";
const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };
const ALL_TYPES = ["navigation", "resource", "paint", "largest-contentful-paint", "layout-shift", "event", "first-input", "long-animation-frame", "longtask"];

type Fn = (e: unknown) => void;
/** An event target that runs capture listeners first at the target, as browsers do (DOM, 2021). */
class Target {
  ls = new Map<string, { fn: Fn; capture: boolean; once: boolean }[]>();
  addEventListener(type: string, fn: Fn, o?: boolean | { capture?: boolean; once?: boolean }) {
    const capture = typeof o === "boolean" ? o : !!o?.capture;
    const list = this.ls.get(type) ?? [];
    if (!list.some((x) => x.fn === fn && x.capture === capture)) list.push({ fn, capture, once: typeof o === "object" && !!o?.once });
    this.ls.set(type, list);
  }
  removeEventListener(type: string, fn: Fn, o?: boolean | { capture?: boolean }) {
    const capture = typeof o === "boolean" ? o : !!o?.capture;
    this.ls.set(
      type,
      (this.ls.get(type) ?? []).filter((x) => !(x.fn === fn && x.capture === capture)),
    );
  }
  /** The event being dispatched, as browsers expose it (window.event). */
  event: unknown;
  /** `bubbleFirst`: non-capture listeners first, as Chromium runs the window's error listeners. */
  dispatch(type: string, e: Record<string, unknown> = {}, bubbleFirst = false) {
    const ev = { type, target: this, ...e };
    const list = this.ls.get(type) ?? [];
    const cap = list.filter((l) => l.capture);
    const bub = list.filter((l) => !l.capture);
    this.event = ev;
    for (const x of bubbleFirst ? [...bub, ...cap] : [...cap, ...bub]) {
      if (x.once) this.removeEventListener(type, x.fn, { capture: x.capture });
      x.fn(ev);
    }
    this.event = undefined;
    return ev;
  }
  count(type: string, capture?: boolean) {
    return (this.ls.get(type) ?? []).filter((x) => capture === undefined || x.capture === capture).length;
  }
}

function fakePO(types: string[]) {
  const cbs = new Map<string, ((l: { getEntries(): unknown[] }) => void)[]>();
  const opts: Record<string, unknown>[] = [];
  let live = 0;
  class PO {
    static supportedEntryTypes = types;
    constructor(private fn: (l: { getEntries(): unknown[] }) => void) {}
    observe(x: { type: string }) {
      live++;
      opts.push(x);
      cbs.set(x.type, [...(cbs.get(x.type) ?? []), this.fn]);
    }
    disconnect() {
      live--;
    }
  }
  return {
    PO,
    opts,
    give(type: string, ...entries: unknown[]) {
      for (const fn of cbs.get(type) ?? []) fn({ getEntries: () => entries });
    },
    get live() {
      return live;
    },
  };
}

/** An element as the browser gives it: text and a value are there, and must never be read. */
function el(tag: string, attrs: Record<string, string> = {}, parent?: unknown) {
  const e: Record<string, unknown> = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    textContent: "Card 4242 4242 4242 4242 for jane@example.com",
    value: "hunter2",
    parentElement: parent ?? null,
    getAttribute: (n: string) => attrs[n] ?? null,
    closest: (s: string) => {
      for (let x: Record<string, unknown> | null = e; x; x = x.parentElement as Record<string, unknown> | null) if (s.split(",").includes(String(x.tagName).toLowerCase())) return x;
      return null;
    },
  };
  return e;
}

interface PageOpts {
  monitor?: unknown;
  token?: string | null;
  telemetry?: unknown;
  release?: string;
  metaRelease?: string;
  search?: string;
  storage?: Record<string, string>;
  gpc?: boolean;
  enabled?: false;
  types?: string[];
  hidden?: boolean;
  nav?: Record<string, unknown> | null;
  resources?: Record<string, unknown[]>;
  visibility?: unknown[];
  memory?: number;
  media?: Record<string, boolean>;
  loader?: (() => Promise<MonitorChunk>) | null;
  /** false: the runtime's own error observer is off (only the monitor reads a thrown value). */
  errorsObserver?: false;
}

const settle = () => new Promise((r) => setTimeout(r, 0));
let pages: RuntimeImpl[] = [];

async function page(o: PageOpts = {}) {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const win = new Target() as Target & Record<string, unknown>;
  const doc = new Target() as Target & Record<string, unknown>;
  doc.visibilityState = o.hidden ? "hidden" : "visible";
  doc.querySelector = (s: string) => (o.metaRelease && s.includes("genclass-release") ? { getAttribute: () => o.metaRelease } : null);
  const po = fakePO(o.types ?? ALL_TYPES);
  const nav = o.nav === null ? [] : [{ name: "http://app.test/search", responseStart: 200, activationStart: 0, loadEventEnd: 1500, ...(o.nav ?? {}) }];
  const perf: Record<string, unknown> = {
    timeOrigin: T0,
    now: () => clock.now(),
    getEntriesByType: (t: string) => (t === "navigation" ? nav : t === "visibility-state" ? (o.visibility ?? []) : []),
    getEntriesByName: (n: string) => o.resources?.[n] ?? [],
    ...(o.memory ? { memory: { usedJSHeapSize: o.memory } } : {}),
  };
  const info = vi.fn();
  Object.assign(win, {
    fetch: (input: unknown, init?: Record<string, unknown>) => server.fetch(input, init),
    Response,
    location: { href: `http://app.test/search${o.search ?? ""}`, pathname: "/search", search: o.search ?? "", origin: "http://app.test", hostname: "app.test" },
    document: doc,
    performance: perf,
    PerformanceObserver: po.PO,
    crypto: globalThis.crypto,
    navigator: { globalPrivacyControl: !!o.gpc, userAgent: "test" },
    localStorage: { getItem: (k: string) => o.storage?.[k] ?? null, setItem: () => undefined, removeItem: () => undefined },
    matchMedia: (q: string) => ({ matches: !!o.media?.[q] }),
    requestAnimationFrame: (fn: () => void) => clock.setTimeout(fn, 16),
    console: { info, warn: vi.fn(), log: vi.fn(), error: vi.fn(), debug: vi.fn() },
  });
  if (o.loader === null) delete monitorRegistry.loader;
  else monitorRegistry.loader = o.loader ?? (() => Promise.resolve(chunk as MonitorChunk));
  const from = net.calls.length;
  const rt = createRuntime({
    clock,
    global: win,
    decider: new ScriptedDecider(),
    report: "silent",
    observe: { ...OFF, fetch: true, errors: o.errorsObserver !== false },
    telemetry: ("telemetry" in o ? o.telemetry : {}) as never,
    ...(o.token === null ? {} : { token: o.token ?? TOKEN }),
    // the monitor is opt-in: these pages ask for it unless the test passes `monitor` (undefined = not set)
    monitor: ("monitor" in o ? o.monitor : true) as boolean,
    ...(o.release ? { release: o.release } : {}),
    ...(o.enabled === false ? { enabled: false } : {}),
  }) as RuntimeImpl;
  pages.push(rt);
  await clock.flush();
  const fetch = (u: string, i?: RequestInit) => (win.fetch as typeof globalThis.fetch)(u, i).catch(() => null);
  /** Bodies sent to the collector's ingest address since this page started. */
  const ingest = () =>
    net.calls
      .slice(from)
      .filter((c) => c.url.endsWith("/v1/ingest"))
      .map((c) => ({ ...(JSON.parse(c.body) as Record<string, unknown> & { errors?: Rec[]; spans?: Rec[]; vitals?: Rec[]; sessions?: Rec[] }), beacon: c.beacon, url: c.url, type: c.type }));
  const all = <K extends "errors" | "spans" | "vitals" | "sessions">(k: K): Rec[] => ingest().flatMap((b) => (b[k] ?? []) as Rec[]);
  const hide = () => {
    doc.visibilityState = "hidden";
    doc.dispatch("visibilitychange");
  };
  const show = () => {
    doc.visibilityState = "visible";
    doc.dispatch("visibilitychange");
  };
  const throwError = (e: unknown) => win.dispatch("error", { message: e instanceof Error ? e.message : String(e), error: e });
  return { clock, server, win, doc, po, rt, info, fetch, ingest, all, hide, show, throwError, monitor: (rt as unknown as { monitor: { enabled: boolean; reason?: string } }).monitor };
}
type Rec = Record<string, unknown> & { attrs?: Record<string, unknown>; crumbs?: Rec[]; parts?: Record<string, number> };

beforeEach(() => {
  chunk.resetMonitorNotice();
  net.state.status = 202;
  net.state.headers = {};
});
afterEach(() => {
  for (const rt of pages) rt.destroy();
  pages = [];
  delete monitorRegistry.loader;
  watchRegistry.c = null;
});

// -----------------------------------------------------------------------------------------------------------------

describe("opt-in: on with monitor set, telemetry and the app's token; every opt-out turns it off (TELEMETRY.md Monitor, OPTIONS-SPEC monitor)", () => {
  it("on with monitor: true: errors go to the sibling /v1/ingest as text/plain, with the batch header", async () => {
    const p = await page({ release: "web@1.4.2" });
    expect(p.monitor).toEqual({ enabled: true });
    expect(p.info).toHaveBeenCalledWith(MONITOR_NOTICE);
    p.throwError(new TypeError("boom"));
    await p.clock.advance(2_000);
    const [b] = p.ingest();
    expect(b.url).toBe("https://genclass.dev/api/v1/ingest");
    expect(b.type).toBe("text/plain;charset=UTF-8");
    expect(b).toMatchObject({ schema: "genclass-ingest/1", token: TOKEN, source: "browser", sdk: expect.stringMatching(/^genclass-runtime\/\d/), release: "web@1.4.2", platform: "browser" });
    expect(b.errors?.length).toBe(1);
  });

  const off: [string, PageOpts, string][] = [
    ["monitor not set (the default)", { monitor: undefined }, "option"],
    ["monitor: false", { monitor: false }, "option"],
    ["telemetry: false", { telemetry: false }, "telemetry-off"],
    ["?genclass=no-telemetry", { search: "?genclass=no-telemetry" }, "telemetry-off"],
    ["localStorage genclass.telemetry=off", { storage: { "genclass.telemetry": "off" } }, "telemetry-off"],
    ["Global Privacy Control", { gpc: true }, "telemetry-off"],
    ["enabled: false", { enabled: false }, "telemetry-off"],
    ["no token on the default endpoint", { token: null }, "no-token"],
    ["the app's own telemetry transport, monitor not set", { monitor: undefined, telemetry: { transport: { send: () => Promise.resolve() } } }, "option"],
  ];
  for (const [name, o, reason] of off)
    it(`off: ${name} (no listener, no import, nothing sent)`, async () => {
      const loader = vi.fn(() => Promise.resolve(chunk as MonitorChunk));
      const p = await page({ ...o, loader });
      expect(p.monitor).toEqual({ enabled: false, reason });
      expect(loader).not.toHaveBeenCalled();
      expect(p.win.count("error", true)).toBe(0);
      expect(p.win.count("unhandledrejection", true)).toBe(0);
      p.throwError(new Error("x"));
      p.hide();
      await p.clock.advance(5_000);
      expect(p.ingest()).toEqual([]);
      expect(p.info).not.toHaveBeenCalledWith(MONITOR_NOTICE);
    });

  it("a custom endpoint needs no token; the app's own transport carries the batches when monitor is set", async () => {
    const a = await page({ token: null, telemetry: { endpoint: "https://collector.example/v1/events" } });
    expect(a.monitor.enabled).toBe(true);
    a.throwError(new Error("x"));
    await a.clock.advance(2_000);
    expect(a.ingest().map((b) => b.url)).toEqual(["https://collector.example/v1/ingest"]);
    expect(a.ingest()[0].token).toBeUndefined();
    const got: { url: string; body: string; beacon: boolean }[] = [];
    const b = await page({ monitor: true, telemetry: { transport: { send: (url: string, body: string, x: { beacon: boolean }) => (got.push({ url, body, beacon: x.beacon }), Promise.resolve()) } } });
    expect(b.monitor.enabled).toBe(true);
    b.throwError(new Error("y"));
    await b.clock.advance(2_000);
    const mine = got.filter((g) => g.url.endsWith("/v1/ingest"));
    expect(mine.length).toBe(1);
    expect(JSON.parse(mine[0].body).errors[0].message).toBe("y");
  });

  it("the console notice is shown once per page, by the chunk", async () => {
    const a = await page();
    const b = await page();
    expect(a.info.mock.calls.filter((c) => c[0] === MONITOR_NOTICE).length + b.info.mock.calls.filter((c) => c[0] === MONITOR_NOTICE).length).toBe(1);
  });

  it("the real lazy import loads the chunk; a chunk that fails to load leaves nothing behind", async () => {
    const real = await page({ loader: null });
    for (let i = 0; i < 200 && !real.info.mock.calls.length; i++) await settle();
    expect(real.info).toHaveBeenCalledWith(MONITOR_NOTICE);
    const p = await page({ loader: () => Promise.reject(new Error("404")) });
    await settle();
    expect(p.monitor).toEqual({ enabled: false, reason: "error" });
    expect(p.win.count("error", true)).toBe(0);
    expect(Object.prototype.hasOwnProperty.call(p.rt, "reportError") && p.rt.reportError !== Object.getPrototypeOf(p.rt).reportError).toBe(false);
  });

  it("destroy removes every listener and observer and puts the runtime's methods back", async () => {
    const p = await page({ monitor: { traces: 1 } });
    expect(p.win.count("error", true)).toBe(1);
    expect(p.po.live).toBeGreaterThan(0);
    expect(Object.prototype.hasOwnProperty.call(p.rt, "scopeOf")).toBe(true);
    p.rt.destroy();
    expect(p.win.count("error", true)).toBe(0);
    expect(p.win.count("pagehide")).toBe(0);
    expect(p.doc.count("click")).toBe(0);
    expect(p.po.live).toBe(0);
    expect(Object.prototype.hasOwnProperty.call(p.rt, "scopeOf")).toBe(false);
    expect(p.rt.reportError).toBe(Object.getPrototypeOf(p.rt).reportError);
  });
});

describe("errors with their stack (TELEMETRY.md Monitor: errors)", () => {
  it("an unhandled error: once (the runtime's own observer reports it too), unhandled, scrubbed, with frames, route, trace and wall time", async () => {
    const p = await page();
    const e = new TypeError("no order for jane@example.com at /api/orders?id=7");
    e.stack = "TypeError: x\n    at render (http://app.test/assets/app.js?v=3:10:5)\n    at main (http://app.test/assets/app.js:2:1)";
    await p.clock.advance(500);
    p.throwError(e);
    await p.clock.advance(2_000);
    const errors = p.all("errors");
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatchObject({
      type: "TypeError",
      message: "no order for [email] at /api/orders",
      level: "error",
      handled: false,
      first: true,
      route: "/search",
      ts: T0 + 1_500,
      frames: [
        { fn: "main", file: "http://app.test/assets/app.js", line: 2, col: 1, app: true },
        { fn: "render", file: "http://app.test/assets/app.js", line: 10, col: 5, app: true },
      ],
    });
    expect(errors[0].traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(errors[0].spanId).toMatch(/^[0-9a-f]{16}$/);
    // the runtime's own error handling saw it as before
    expect(p.rt.history().filter((x) => x.kind === "error").length).toBe(1);
  });

  it("the runtime's observer before the window listener (as Chromium runs them): still once, unhandled; a later reportError of it is handled", async () => {
    const p = await page();
    const e = new TypeError("Cannot read properties of undefined (reading 'total')");
    const r = new RangeError("order total out of range");
    p.win.dispatch("error", { message: e.message, error: e }, true);
    p.win.dispatch("unhandledrejection", { reason: r }, true);
    await p.clock.advance(2_000);
    expect(p.all("errors").map((x) => [x.type, x.handled])).toEqual([
      ["TypeError", false],
      ["RangeError", false],
    ]);
    // the runtime saw each once too
    expect(p.rt.history().filter((x) => x.kind === "error").length).toBe(2);
    // the app passing the same error to reportError later is a handled report of its own
    p.rt.reportError(e, { source: "app" });
    await p.clock.advance(2_000);
    expect(p.all("errors").map((x) => [x.type, x.handled])).toEqual([
      ["TypeError", false],
      ["RangeError", false],
      ["TypeError", true],
    ]);
  });

  it("an unhandled rejection is unhandled; runtime.reportError is handled; a failed image (no message) is nothing", async () => {
    const p = await p0();
    p.win.dispatch("unhandledrejection", { reason: new Error("rejected") });
    p.rt.reportError(new RangeError("caught"), { source: "app" });
    p.win.dispatch("error", { target: el("img") }); // a resource load error: a plain Event without message
    await p.clock.advance(2_000);
    const errors = p.all("errors");
    expect(errors.map((x) => [x.type, x.message, x.handled])).toEqual([
      ["Error", "rejected", false],
      ["RangeError", "caught", true],
    ]);
  });

  it(`errors before the chunk loaded are kept, at most ${EARLY_MAX}, with their own times`, async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p = await page({ loader: () => gate.then(() => chunk as MonitorChunk) });
    for (let i = 0; i < EARLY_MAX + 2; i++) {
      p.throwError(new Error(`early ${i}`));
      await p.clock.advance(100);
    }
    expect(p.ingest()).toEqual([]);
    release();
    await settle();
    await p.clock.advance(2_000);
    const errors = p.all("errors");
    expect(errors.map((x) => x.message)).toEqual(Array.from({ length: EARLY_MAX }, (_, i) => `early ${i}`));
    expect(errors.map((x) => x.ts)).toEqual(Array.from({ length: EARLY_MAX }, (_, i) => T0 + 1_000 + i * 100));
  });

  it("caps: the same error at most 3 times (first only once), at most 20 per page load", async () => {
    const p = await page();
    const same = new Error("again");
    same.stack = "Error: again\n    at tick (http://app.test/a.js:1:1)";
    for (let i = 0; i < 5; i++) p.throwError(same);
    for (let i = 0; i < 30; i++) p.throwError(new Error(`distinct ${i}`));
    await p.clock.advance(5_000);
    const errors = p.all("errors");
    expect(errors.length).toBe(20);
    const again = errors.filter((x) => x.message === "again");
    expect(again.length).toBe(3);
    expect(again.map((x) => x.first ?? false)).toEqual([true, false, false]);
  });

  it("past the cap an error loop costs nothing: the thrown value is not read again (the session still knows)", async () => {
    const p = await page({ errorsObserver: false });
    for (let i = 0; i < 20; i++) p.throwError(new Error(`distinct ${i}`));
    let reads = 0;
    const loud = {
      get message() {
        reads++;
        return "loop";
      },
      get stack() {
        reads++;
        return "Error: loop\n    at tick (http://app.test/a.js:1:1)";
      },
    };
    for (let i = 0; i < 1_000; i++) p.win.dispatch("error", { message: "loop", error: loud });
    expect(reads).toBe(0);
    // the session's outcome is unchanged by skipping them: it was already "crashed"
    p.hide();
    expect(p.all("errors").length).toBe(20);
    expect(p.all("sessions").map((s) => s.status)).toEqual(["crashed"]);
  });

  it("crumbs: routes, clicks as selectors, requests as method and route with status and ms; never text, values or queries", async () => {
    const p = await page();
    p.server.on("GET", "/api/orders/123", { body: { email: "jane@example.com" }, latency: 80 });
    p.rt.events.push(p.clock.now(), "nav", "/orders/123?coupon=SAVE10#pay", { data: { route: "/orders/123?coupon=SAVE10#pay" } });
    await p.clock.advance(10);
    const form = el("form", { id: "checkout" });
    const button = el("button", { id: "pay", "data-testid": "pay-btn", class: "btn primary wide" }, form);
    p.doc.dispatch("click", { target: el("span", {}, button) });
    p.doc.dispatch("click", { target: el("input", { name: "card", class: "field" }, form) });
    void p.fetch("/api/orders/123?secret=abc");
    await p.clock.advance(100);
    p.throwError(new Error("first"));
    await p.clock.advance(250);
    p.throwError(new Error("second"));
    await p.clock.advance(2_000);
    const [, second] = p.all("errors");
    expect(second.crumbs).toEqual([
      { ago: 360, kind: "nav", label: "/orders/:id" },
      { ago: 350, kind: "click", label: 'button#pay[data-testid="pay-btn"].btn.primary' },
      { ago: 350, kind: "click", label: "input.field" },
      { ago: 270, kind: "request", label: "GET /api/orders/:id", status: 200, ms: 80 },
      { ago: 250, kind: "error", label: "Error" },
    ]);
    const text = JSON.stringify(p.ingest());
    for (const secret of ["4242", "jane", "hunter2", "Card", "SAVE10", "secret=abc", "coupon", "#pay\""]) expect(text).not.toContain(secret);
  });

  it("crumbs: a changed field is an input step, named by its selector, never by what it holds", async () => {
    const p = await page();
    p.doc.dispatch("change", { target: el("input", { id: "email", name: "email", class: "field" }) });
    await p.clock.advance(40);
    p.doc.dispatch("change", { target: el("select", { "data-testid": "country" }) });
    await p.clock.advance(10);
    p.throwError(new Error("after typing"));
    await p.clock.advance(2_000);
    expect(p.all("errors")[0].crumbs).toEqual([
      { ago: 50, kind: "input", label: "input#email.field" },
      { ago: 10, kind: "input", label: 'select[data-testid="country"]' },
    ]);
    const text = JSON.stringify(p.ingest());
    for (const secret of ["hunter2", "Card", "jane"]) expect(text).not.toContain(secret);
    p.rt.destroy();
    expect(p.doc.count("change")).toBe(0);
  });

  it("what the page holds never leaves through a side door: a thrown object's fields, a frame-less stack's header, a data: address", async () => {
    const p = await page();
    p.win.dispatch("unhandledrejection", { reason: { name: "Jane Doe", card: "4242 4242 4242 4242" } });
    const bare = Object.assign(new Error("no account for jane@example.com"), { stack: "Error: no account for jane@example.com" });
    p.rt.reportError(bare);
    const svg = "data:image/svg+xml,<svg><text>Jane Doe owes 4242</text></svg>";
    p.po.give("largest-contentful-paint", { startTime: 900, element: el("img", { class: "avatar" }), url: svg });
    p.po.give("long-animation-frame", { startTime: 1_000, duration: 260, scripts: [{ duration: 240, sourceURL: "data:text/javascript,alert('Jane')", sourceFunctionName: "boot" }] });
    p.hide();
    const errors = p.all("errors");
    expect(errors.map((x) => [x.message, x.frames])).toEqual([
      ["Non-Error value (object)", []],
      ["no account for [email]", []],
    ]);
    expect(p.all("vitals").find((x) => x.name === "LCP")?.file).toBe("data:image/svg+xml");
    expect(p.all("vitals").find((x) => x.name === "FREEZE")?.scripts).toEqual([{ file: "data:text/javascript", fn: "boot", ms: 240 }]);
    const text = JSON.stringify(p.ingest());
    for (const secret of ["Jane", "jane", "4242", "owes", "alert"]) expect(text).not.toContain(secret);
  });

  it("while Live Watch records, an error names the recording and the ms into it", async () => {
    const p = await page();
    const id = "0123456789abcdef";
    watchRegistry.c = { id, at: () => 5_000 } as never;
    Object.defineProperty(p.rt.watch, "recording", { get: () => id, configurable: true });
    p.throwError(new Error("seen"));
    await p.clock.advance(2_000);
    expect(p.all("errors")[0]).toMatchObject({ rec: id, recAt: 5_000 });
  });
});

/** A page with the defaults. */
const p0 = () => page();

describe("failed and slow requests, linked to the server's trace (PROTOCOL.md section 5)", () => {
  it("500 and no answer are RequestFailed errors (handled) with their span; 404 and an abort are not errors", async () => {
    const p = await page({ monitor: { traces: 0 } });
    p.server.on("GET", "/api/orders/123", { status: 500, body: {}, latency: 40 });
    p.server.on("POST", "/api/pay", { error: "network", latency: 30 });
    p.server.on("GET", "/api/missing", { status: 404, body: {}, latency: 20 });
    p.server.on("GET", "/api/slow", { body: {}, latency: 5_000 });
    void p.fetch("/api/orders/123");
    void p.fetch("/api/pay", { method: "POST", body: "{}" });
    void p.fetch("/api/missing");
    const ac = new AbortController();
    void p.fetch("/api/slow", { signal: ac.signal });
    await p.clock.advance(100);
    ac.abort();
    await p.clock.advance(3_000);
    p.hide();
    const errors = p.all("errors");
    expect(errors.map((x) => [x.type, x.message, x.handled, x.fingerprint])).toEqual([
      ["RequestFailed", "POST /api/pay got no response", true, ["request", "POST /api/pay", "network"]],
      ["RequestFailed", "GET /api/orders/:id answered 500", true, ["request", "GET /api/orders/:id", "5xx"]],
    ]);
    const spans = p.all("spans");
    const http = spans.filter((s) => s.op === "http");
    expect(http.map((s) => [s.name, s.status, s.kind, s.attrs])).toEqual([
      ["POST /api/pay", "error", "client", { method: "POST", route: "/api/pay" }],
      ["GET /api/orders/:id", "error", "client", { method: "GET", route: "/api/orders/:id", status: 500 }],
    ]);
    // each error points at its request's span; the spans hang under the page load's span, which is sent too
    for (const e of errors) expect(http.some((s) => s.spanId === e.spanId && s.traceId === e.traceId)).toBe(true);
    const root = spans.find((s) => s.op === "pageload")!;
    expect(root).toMatchObject({ kind: "browser", name: "/search", start: T0, ms: 1_500, attrs: { route: "/search" } });
    for (const s of http) expect([s.traceId, s.parentId]).toEqual([root.traceId, root.spanId]);
  });

  it("the server's Server-Timing traceparent links the span (even unsampled and fast); bytes from resource timing", async () => {
    const at = 1_000;
    const p = await page({
      monitor: { traces: 0 },
      resources: { "http://app.test/api/items": [{ name: "http://app.test/api/items", startTime: at, initiatorType: "fetch", transferSize: 1234, serverTiming: [{ name: "traceparent", description: `00-${TR}-${SP}-01` }] }] },
    });
    p.server.on("GET", "/api/items", { body: [], latency: 30 });
    p.server.on("GET", "/api/other", { body: [], latency: 30 });
    void p.fetch("/api/items");
    void p.fetch("/api/other");
    await p.clock.advance(2_100);
    p.hide();
    const http = p.all("spans").filter((s) => s.op === "http");
    expect(http.length).toBe(1);
    expect(http[0]).toMatchObject({ name: "GET /api/items", status: "ok", link: { traceId: TR, spanId: SP }, attrs: { method: "GET", route: "/api/items", status: 200, bytes: 1234 } });
  });

  it("an app-set traceparent or sentry-trace header: the span joins that trace under that parent; the header is not changed", async () => {
    const p = await page({ monitor: { traces: 0 } });
    const seen: (string | null)[] = [];
    p.server.on("GET", "/api/a", { body: {}, latency: 10 });
    p.server.on("GET", "/api/b", { body: {}, latency: 10 });
    const before = p.server.fetch;
    p.server.fetch = (input: unknown, init?: Record<string, unknown>) => {
      seen.push(new Headers(init?.headers as HeadersInit).get("traceparent"));
      return before(input, init);
    };
    void p.fetch("/api/a", { headers: { traceparent: `00-${TR}-${SP}-01` } });
    void p.fetch("/api/b", { headers: { "sentry-trace": `${TR}-${SP}-0` } });
    await p.clock.advance(100);
    p.hide();
    const http = p.all("spans").filter((s) => s.op === "http");
    // the sampled traceparent is sent; the unsampled sentry-trace request, fast and fine, is not
    expect(http.map((s) => [s.name, s.traceId, s.parentId])).toEqual([["GET /api/a", TR, SP]]);
    expect(seen).toEqual([`00-${TR}-${SP}-01`, null]);
  });

  it("traces: 0 sends only failed, slow and linked requests; traces: 1 sends every request; at most 60 spans, 10 kept for views", async () => {
    const a = await page({ monitor: { traces: 0 } });
    a.server.on("GET", "/api/fast", { body: {}, latency: 20 });
    a.server.on("GET", "/api/slow", { body: {}, latency: 1_200 });
    void a.fetch("/api/fast");
    void a.fetch("/api/slow");
    await a.clock.advance(1_300);
    a.hide();
    expect(a.all("spans").filter((s) => s.op === "http").map((s) => s.name)).toEqual(["GET /api/slow"]);
    const b = await page({ monitor: { traces: 1 } });
    b.server.on("GET", "/api/fast", { body: {}, latency: 5 });
    for (let i = 0; i < 80; i++) {
      void b.fetch("/api/fast");
      await b.clock.advance(10);
    }
    await b.clock.advance(3_000);
    b.hide();
    const spans = b.all("spans");
    expect(spans.filter((s) => s.op === "http").length).toBe(50);
    expect(spans.filter((s) => s.op === "pageload").length).toBe(1);
    expect(spans.length).toBeLessThanOrEqual(60);
  });

  it("a soft navigation starts a trace of its own (op navigation, named by its route) for the requests after it", async () => {
    const p = await page({ monitor: { traces: 1 } });
    p.server.on("GET", "/api/orders/42", { body: {}, latency: 300 });
    p.rt.events.push(p.clock.now(), "nav", "/orders/42?tab=2", { data: { route: "/orders/42?tab=2" } });
    void p.fetch("/api/orders/42");
    await p.clock.advance(400);
    p.hide();
    const spans = p.all("spans");
    const navSpan = spans.find((s) => s.op === "navigation")!;
    expect(navSpan).toMatchObject({ kind: "browser", name: "/orders/:id", start: T0 + 1_000, ms: 300 });
    const req = spans.find((s) => s.op === "http")!;
    expect([req.traceId, req.parentId]).toEqual([navSpan.traceId, navSpan.spanId]);
    const root = spans.find((s) => s.op === "pageload")!;
    expect(root.traceId).not.toBe(navSpan.traceId);
  });
});

describe("one session per page load (PROTOCOL.md 2.6)", () => {
  it("ok, errored (a handled error), crashed (an unhandled one); sent once, by sendBeacon when the page is hidden", async () => {
    // every page sends to the same address here: each is read before the next one starts
    const ok = await page();
    ok.hide();
    ok.show();
    ok.hide();
    expect(ok.all("sessions")).toEqual([{ status: "ok", count: 1, ts: T0 }]);
    expect(ok.ingest().every((b) => b.beacon)).toBe(true);
    const errored = await page();
    errored.rt.reportError(new Error("caught"));
    errored.hide();
    expect(errored.all("sessions").map((s) => s.status)).toEqual(["errored"]);
    const crashed = await page();
    crashed.rt.reportError(new Error("caught"));
    crashed.throwError(new Error("uncaught"));
    crashed.win.dispatch("pagehide", { persisted: false });
    expect(crashed.all("sessions").map((s) => s.status)).toEqual(["crashed"]);
  });

  it("a ResizeObserver notice, an extension's script and a request given up are no error and no crash; the app's own still are", async () => {
    const p = await page();
    const loop = "ResizeObserver loop completed with undelivered notifications.";
    p.win.dispatch("error", { message: loop, error: null, filename: "http://app.test/search", lineno: 0 });
    const ext = Object.assign(new TypeError("Cannot read properties of null"), { stack: "TypeError: Cannot read properties of null\n    at hook (chrome-extension://aapbdbdo/content.js:3:9)" });
    p.throwError(ext);
    p.win.dispatch("unhandledrejection", { reason: Object.assign(new Error("The user aborted a request."), { name: "AbortError" }) });
    p.hide();
    expect(p.all("errors")).toEqual([]);
    expect(p.all("sessions").map((s) => s.status)).toEqual(["ok"]);
    // what the app reports itself is kept, whatever it is; an error of its own is a crash
    const q = await page();
    q.rt.reportError(ext);
    q.throwError(new Error(loop));
    q.hide();
    expect(q.all("errors").map((e) => [e.type, e.handled])).toEqual([["TypeError", true], ["Error", false]]);
    expect(q.all("sessions").map((s) => s.status)).toEqual(["crashed"]);
  });

  it("sessions: false, errors: false, requests: false and vitals: false each leave their part out", async () => {
    const p = await page({ monitor: { sessions: false, errors: false, requests: false, vitals: false, traces: 1 } });
    p.server.on("GET", "/api/x", { status: 500, body: {}, latency: 10 });
    p.throwError(new Error("x"));
    void p.fetch("/api/x");
    p.po.give("paint", { name: "first-contentful-paint", startTime: 800 });
    await p.clock.advance(100);
    p.hide();
    const b = p.ingest();
    expect(p.all("errors")).toEqual([]);
    expect(p.all("sessions")).toEqual([]);
    expect(p.all("vitals")).toEqual([]);
    expect(p.all("spans").filter((s) => s.op === "http")).toEqual([]);
    expect(b.length).toBe(1); // the page load's own span (sampled)
  });
});

describe("page speed with its cause (TELEMETRY.md Monitor: page speed)", () => {
  it("TTFB, FCP, LCP with its parts and element, CLS with its element, INP with its parts and scripts, MEM, once per page load", async () => {
    const img = "http://app.test/img/hero.jpg?w=800";
    const p = await page({ memory: 52_428_800, resources: { [img]: [{ name: img, startTime: 300, requestStart: 350, responseEnd: 900 }] }, media: { "(max-width: 767.98px)": true, "(pointer: coarse)": true } });
    p.po.give("paint", { name: "first-paint", startTime: 700 }, { name: "first-contentful-paint", startTime: 800 });
    p.po.give("largest-contentful-paint", { startTime: 1_000, element: el("h1"), url: "" }, { startTime: 1_200, element: el("img", { class: "hero" }), url: img });
    p.po.give("layout-shift", { startTime: 1_300, value: 0.05, sources: [{ node: el("div", { id: "banner" }) }] }, { startTime: 1_600, value: 0.1, sources: [{ node: el("div", { id: "ad" }) }] }, { startTime: 1_700, value: 0.4, hadRecentInput: true });
    const button = el("button", { id: "add" });
    p.po.give("long-animation-frame", { startTime: 2_000, duration: 120, scripts: [{ duration: 90, sourceURL: "http://app.test/assets/cart.js?v=9", sourceFunctionName: "addToCart" }] });
    p.po.give("event", { name: "pointerdown", startTime: 2_000, duration: 112, processingStart: 2_010, processingEnd: 2_060, interactionId: 70, target: button }, { name: "click", startTime: 2_010, duration: 104, processingStart: 2_060, processingEnd: 2_090, interactionId: 70, target: button });
    p.hide();
    p.show();
    p.hide();
    const v = Object.fromEntries(p.all("vitals").map((x) => [x.name, x]));
    expect(Object.keys(v).sort()).toEqual(["CLS", "FCP", "INP", "LCP", "MEM", "TTFB"]);
    expect(v.TTFB).toMatchObject({ value: 200, route: "/search", device: "mobile" });
    expect(v.FCP.value).toBe(800);
    expect(v.LCP).toMatchObject({ value: 1_200, target: "img.hero", file: "http://app.test/img/hero.jpg", parts: { ttfb: 200, loadDelay: 150, loadTime: 550, renderDelay: 300 } });
    expect(v.CLS).toMatchObject({ value: 0.15, target: "div#ad" });
    expect(v.INP).toMatchObject({ value: 112, target: "button#add", parts: { inputDelay: 10, processing: 80, presentation: 22 }, scripts: [{ file: "http://app.test/assets/cart.js", fn: "addToCart", ms: 90 }] });
    expect(v.MEM.value).toBe(50);
    expect(p.all("vitals").filter((x) => x.name === "LCP").length).toBe(1);
  });

  it("a page that started hidden reports no FCP or LCP; LCP stops at the first input", async () => {
    const a = await page({ hidden: true });
    a.po.give("paint", { name: "first-contentful-paint", startTime: 800 });
    a.po.give("largest-contentful-paint", { startTime: 1_200, element: el("h1"), url: "" });
    a.win.dispatch("pagehide", { persisted: false });
    expect(a.all("vitals").map((x) => x.name).sort()).toEqual(["CLS", "TTFB"]);
    const b = await page({ visibility: [{ name: "visible", startTime: 0 }, { name: "hidden", startTime: 900 }] });
    b.po.give("paint", { name: "first-contentful-paint", startTime: 800 });
    b.po.give("largest-contentful-paint", { startTime: 1_200, element: el("h1"), url: "" });
    b.hide();
    expect(b.all("vitals").map((x) => x.name).sort()).toEqual(["CLS", "FCP", "TTFB"]);
    const c = await page();
    c.po.give("largest-contentful-paint", { startTime: 1_000, element: el("h1"), url: "" });
    c.win.dispatch("click", {});
    c.po.give("largest-contentful-paint", { startTime: 3_000, element: el("img"), url: "" });
    c.hide();
    expect(c.all("vitals").find((x) => x.name === "LCP")?.value).toBe(1_000);
  });

  it("INP per view: a soft navigation reports the view it leaves; the 98th percentile of many interactions", async () => {
    const p = await page();
    // 100 interactions on /search: durations 1..100, so INP is the (100 / 50) = 3rd longest: 98
    for (let i = 1; i <= 100; i++) p.po.give("event", { name: "click", startTime: i * 300, duration: i, processingStart: i * 300, processingEnd: i * 300, interactionId: i * 7 });
    p.rt.events.push(p.clock.now(), "nav", "/cart", { data: { route: "/cart" } });
    p.po.give("event", { name: "keydown", startTime: 40_000, duration: 300, processingStart: 40_000, processingEnd: 40_250, interactionId: 7_000 });
    p.hide();
    const inp = p.all("vitals").filter((x) => x.name === "INP");
    expect(inp.map((x) => [x.route, x.value])).toEqual([
      ["/search", 98],
      ["/cart", 300],
    ]);
  });

  it("INP once per view: hidden and shown again, the view does not report a second INP; a view with no interaction yet waits", async () => {
    const p = await page();
    p.hide(); // no interaction yet: nothing to report, the view stays open
    p.show();
    p.po.give("event", { name: "click", startTime: 100, duration: 120, processingStart: 100, processingEnd: 150, interactionId: 7 });
    p.hide();
    p.show();
    p.po.give("event", { name: "click", startTime: 5_000, duration: 300, processingStart: 5_000, processingEnd: 5_200, interactionId: 14 });
    p.hide();
    p.rt.events.push(p.clock.now(), "nav", "/cart", { data: { route: "/cart" } });
    p.po.give("event", { name: "keydown", startTime: 9_000, duration: 64, processingStart: 9_000, processingEnd: 9_010, interactionId: 21 });
    p.hide();
    expect(p.all("vitals").filter((x) => x.name === "INP").map((x) => [x.route, x.value])).toEqual([
      ["/search", 120],
      ["/cart", 64],
    ]);
  });

  it("back/forward cache: a restore is a new page load (FCP and LCP to the second frame, its own session and trace); no TTFB again", async () => {
    const p = await page({ monitor: { traces: 1 } });
    p.po.give("paint", { name: "first-contentful-paint", startTime: 800 });
    p.po.give("layout-shift", { startTime: 1_300, value: 0.2 });
    p.win.dispatch("pagehide", { persisted: true });
    await p.clock.advance(10_000);
    p.win.dispatch("pageshow", { persisted: true });
    await p.clock.advance(40);
    p.po.give("layout-shift", { startTime: 11_100, value: 0.03 });
    p.hide();
    const vitals = p.all("vitals");
    expect(vitals.map((x) => [x.name, x.value])).toEqual([
      ["TTFB", 200],
      ["FCP", 800],
      ["CLS", 0.2],
      ["FCP", 32],
      ["LCP", 32],
      ["CLS", 0.03],
    ]);
    expect(p.all("sessions").map((s) => [s.status, s.ts])).toEqual([
      ["ok", T0],
      ["ok", T0 + 11_000],
    ]);
    const traces = new Set(p.all("spans").map((s) => s.traceId));
    expect(traces.size).toBe(2);
  });

  it("freezes: long animation frames of 200 ms or more with their scripts, at most 10; long tasks where frames are not supported", async () => {
    const p = await page();
    p.po.give("long-animation-frame", { startTime: 100, duration: 150, scripts: [] });
    for (let i = 0; i < 12; i++) p.po.give("long-animation-frame", { startTime: 1_000 + i * 1_000, duration: 250 + i, scripts: [{ duration: 200, sourceURL: "http://app.test/assets/grid.js?v=1", sourceFunctionName: "layoutRows" }, { duration: 30, sourceURL: "http://app.test/a.js" }] });
    p.hide();
    const freezes = p.all("vitals").filter((x) => x.name === "FREEZE");
    expect(freezes.length).toBe(10);
    expect(freezes[0]).toMatchObject({ value: 250, ts: T0 + 1_000, route: "/search", scripts: [{ file: "http://app.test/assets/grid.js", fn: "layoutRows", ms: 200 }, { file: "http://app.test/a.js", ms: 30 }] });
    const q = await page({ types: ["longtask", "paint"] });
    q.po.give("longtask", { startTime: 500, duration: 320 });
    q.hide();
    const f = q.all("vitals").filter((x) => x.name === "FREEZE");
    expect(f.map((x) => [x.value, x.scripts])).toEqual([[320, undefined]]);
    expect(q.po.opts.map((x) => x.type)).not.toContain("long-animation-frame");
  });

  it("RENDERS: React commits in the busiest second, from state discovery's own counter", async () => {
    const p = await page();
    const commits = [0, 4, 30, 33];
    let i = 0;
    vi.spyOn(p.rt, "discoveryStats").mockImplementation(() => ({ react: { commits: commits[Math.min(i++, commits.length - 1)] } }) as never);
    await p.clock.advance(4_500);
    p.hide();
    expect(p.all("vitals").find((x) => x.name === "RENDERS")?.value).toBe(26);
  });

  it("RENDERS: commits while the page was hidden are in no one second; a late tick counts per second that passed", async () => {
    const p = await page();
    let commits = 0;
    vi.spyOn(p.rt, "discoveryStats").mockImplementation(() => ({ react: { commits } }) as never);
    await p.clock.advance(1_000);
    commits = 5;
    await p.clock.advance(1_000); // 5 in this second
    p.doc.visibilityState = "hidden";
    p.doc.dispatch("visibilitychange");
    commits = 600; // a minute in the background
    await p.clock.advance(60_000);
    p.show();
    await p.clock.advance(1_000); // the first tick after: a new start
    commits = 608;
    await p.clock.advance(1_000);
    const a = p.all("vitals").filter((x) => x.name === "RENDERS");
    expect(a.map((x) => x.value)).toEqual([5]); // reported at the first hidden
    const q = await page();
    let c2 = 0;
    vi.spyOn(q.rt, "discoveryStats").mockImplementation(() => ({ react: { commits: c2 } }) as never);
    await q.clock.advance(1_000);
    c2 = 40;
    // the page is busy for 5 s and the next tick runs 4 s late: 40 commits over 5 s is 8 a second, not 40
    q.clock.t += 5_000;
    await q.clock.advance(0);
    q.hide();
    expect(q.all("vitals").find((x) => x.name === "RENDERS")?.value).toBe(8);
  });
});

describe("batches: when they go, how big, how many (PROTOCOL.md sections 1 and 3)", () => {
  it("2 s after the last error, or at 20 records at once", async () => {
    const p = await page();
    p.throwError(new Error("a"));
    await p.clock.advance(1_500);
    p.throwError(new Error("b"));
    await p.clock.advance(1_900);
    expect(p.ingest().length).toBe(0);
    await p.clock.advance(100);
    expect(p.ingest().map((b) => b.errors?.length)).toEqual([2]);
    const q = await page();
    for (let i = 0; i < 20; i++) q.throwError(new Error(`n${i}`));
    expect(q.ingest().map((b) => b.errors?.length)).toEqual([20]);
  });

  it("at most 60 kB per request: the oldest spans are left out first", async () => {
    const p = await page({ monitor: { traces: 1 } });
    p.server.on("GET", "/api/x", { body: {}, latency: 5 });
    for (let i = 0; i < 15; i++) void p.fetch("/api/x");
    await p.clock.advance(2_100);
    const long = "http://app.test/" + "p".repeat(150) + ".js";
    for (let i = 0; i < 5; i++) {
      const e = new Error(`big ${i}`);
      e.stack = `Error: big\n${Array.from({ length: 60 }, (_, j) => `    at f${j} (${long}:${j + 1}:1)`).join("\n")}`;
      p.throwError(e);
    }
    const [b] = p.ingest();
    expect(new TextEncoder().encode(JSON.stringify({ ...b, beacon: undefined, url: undefined, type: undefined })).length).toBeLessThanOrEqual(60_000);
    expect(b.errors?.length).toBe(5);
    expect((b.spans ?? []).length).toBeLessThan(15);
  });

  it(`hidden: one batch of at most ${chunk.HIDE_MAX} bytes, so the app's own last sendBeacon still fits; the session is in it`, async () => {
    const p = await page({ monitor: { traces: 1 } });
    p.server.on("GET", "/api/fast", { body: {}, latency: 5 });
    for (let i = 0; i < 30; i++) void p.fetch("/api/fast");
    for (let i = 0; i < 12; i++) {
      const stack = Array.from({ length: 40 }, (_, j) => `    at step${j} (http://app.test/assets/${"m".repeat(60)}.js:${i + 1}:${j + 1})`).join("\n");
      p.throwError(Object.assign(new Error(`failed ${i}`), { stack: `Error: failed ${i}\n${stack}` }));
    }
    await p.clock.advance(10);
    const before = net.calls.length;
    p.hide();
    // the monitor's own requests: telemetry sends its batch to /v1/events at the same moment, as before
    const sent = net.calls.slice(before).filter((c) => c.url.endsWith("/v1/ingest"));
    expect(sent.map((c) => c.beacon)).toEqual([true]);
    expect(sent[0].body.length).toBeLessThanOrEqual(chunk.HIDE_MAX);
    const body = JSON.parse(sent[0].body) as { errors: { message: string }[]; sessions: { status: string }[] };
    expect(body.sessions.map((s) => s.status)).toEqual(["crashed"]);
    expect(body.errors[body.errors.length - 1].message).toBe("failed 11");
  });

  it("at most 30 requests per page load", async () => {
    const p = await page({ monitor: { traces: 1 } });
    p.server.on("GET", "/api/x", { body: {}, latency: 10 });
    for (let i = 0; i < 20; i++) {
      p.throwError(new Error(`e${i}`));
      await p.clock.advance(2_000);
    }
    expect(p.ingest().length).toBe(20);
    for (let i = 0; i < 15; i++) {
      void p.fetch("/api/x");
      await p.clock.advance(100);
      p.hide();
      p.show();
    }
    expect(p.ingest().length).toBe(30);
  });

  it("a 429 pauses sending for its Retry-After and drops what was held; a 403 stops the monitor", async () => {
    const p = await page();
    net.state.status = 429;
    net.state.headers = { "retry-after": "10" };
    p.throwError(new Error("a"));
    await p.clock.advance(2_000);
    await settle();
    net.state.status = 202;
    net.state.headers = {};
    p.throwError(new Error("b"));
    await p.clock.advance(2_000);
    expect(p.ingest().map((b) => b.errors?.[0]?.message)).toEqual(["a"]);
    await p.clock.advance(8_000);
    p.throwError(new Error("c"));
    await p.clock.advance(2_000);
    expect(p.ingest().map((b) => b.errors?.[0]?.message)).toEqual(["a", "c"]);
    net.state.status = 403;
    p.throwError(new Error("d"));
    await p.clock.advance(2_000);
    await settle();
    expect(p.monitor).toEqual({ enabled: false, reason: "rejected" });
    expect(p.win.count("error", true)).toBe(0);
    p.throwError(new Error("e"));
    p.hide();
    expect(p.ingest().length).toBe(3);
  });

  it(`a collector it cannot reach: after ${chunk.FAIL_MAX} failed sends in a row it sends nothing more this page; a success resets the count`, async () => {
    let calls = 0;
    let fail = true;
    const send = (url: string) => {
      if (!url.endsWith("/v1/ingest")) return Promise.resolve();
      calls++;
      return fail ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve();
    };
    const p = await page({ monitor: true, telemetry: { transport: { send } } });
    const one = async (i: number) => {
      p.throwError(new Error(`e${i}`));
      await p.clock.advance(2_000);
      await settle();
    };
    await one(0);
    await one(1);
    fail = false;
    await one(2); // two failures, then a success: the count starts over
    fail = true;
    for (let i = 3; i < 12; i++) await one(i);
    expect(calls).toBe(3 + chunk.FAIL_MAX);
    p.hide();
    expect(calls).toBe(3 + chunk.FAIL_MAX);
  });
});

describe("read-only: the same event log, decisions and situation with the monitor on and off (AGENTS.md rules 1 and 3)", () => {
  async function session(monitor: boolean) {
    const p = await page({ monitor: monitor ? { traces: 1 } : false });
    p.server.on("GET", "/api/items", { body: { items: [1, 2] }, latency: 80 });
    p.server.on("POST", "/api/cart", { status: 500, body: {}, latency: 120 });
    p.server.on("GET", "/api/down", { error: "network", latency: 30 });
    const cart = p.rt.atom("cart", { items: [] as number[] });
    for (let i = 0; i < 3; i++) {
      void p.fetch("/api/items", { headers: { traceparent: `00-${TR}-${SP}-01` } }).then((r) => r?.json()).then(() => cart.set({ items: [i] }));
      p.doc.dispatch("click", { target: el("button", { id: "add" }) });
      await p.clock.advance(700);
      void p.fetch("/api/cart", { method: "POST", body: JSON.stringify({ i }) });
      void p.fetch("/api/down");
      p.throwError(new Error(`e${i}`));
      p.win.dispatch("unhandledrejection", { reason: new Error(`r${i}`) });
      p.rt.reportError(new Error(`h${i}`));
      p.rt.events.push(p.clock.now(), "nav", `/step/${i}`, { data: { route: `/step/${i}` } });
      p.po.give("long-animation-frame", { startTime: p.clock.now(), duration: 400 });
      await p.clock.advance(500);
    }
    await p.clock.advance(3_000);
    p.hide();
    const out = {
      history: p.rt.history().map((e) => `${e.seq} ${e.t} ${e.kind} ${e.name} ${JSON.stringify(e.data ?? {})}`),
      decisions: p.rt.decisions().map((d) => `${d.id} ${d.trigger} ${d.diagnosis} ${d.ran}`),
      situation: stateText(p.rt.situation("ask").state),
      sent: p.ingest().length,
      requests: p.server.log.map((l) => `${l.method} ${l.path} ${l.t}`),
    };
    return out;
  }

  it("history, decisions, situation text and the requests the server saw do not change", async () => {
    const off = await session(false);
    const on = await session(true);
    expect(on.sent).toBeGreaterThan(0);
    expect(off.sent).toBe(0);
    expect(on.history.length).toBeGreaterThan(10);
    expect(on.history).toEqual(off.history);
    expect(on.decisions).toEqual(off.decisions);
    expect(on.situation).toBe(off.situation);
    expect(on.requests).toEqual(off.requests);
  });
});
