// Uncaught errors and rejections nobody handles: a report line each, as the fact it is, without the model and without an
// action (src/observe/errors.ts). What a browser would not call the app's error either gives none, the same error gives
// one line with a count, and telemetry, Live Watch and sinks that did not ask for it receive what they always did.
import { describe, expect, it, vi } from "vitest";
import { ERROR_AGAIN_MS, ERROR_LINES, REJECTION_MAX_MS, REJECTION_MS } from "../src/observe/errors.js";
import type { CreateOptions, Report, SinkRecord } from "../src/types.js";
import { scrub } from "../src/util.js";
import { choice, defaultScript, setup } from "./helpers.js";

const SEES = { fetch: true, xhr: false, user: false, errors: true, nav: false, storage: false, perf: false, websocket: false, timers: false };

function page(opts: Partial<CreateOptions> & Record<string, unknown> = {}) {
  const win = new EventTarget();
  const reports: Report[] = [];
  const s = setup({
    mode: "observe",
    observe: SEES,
    report: (r) => void (r.kind !== "status" && reports.push(r)),
    ...opts,
    extraGlobal: { crypto: globalThis.crypto, addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win), ...((opts.extraGlobal as object | undefined) ?? {}) },
  });
  const fire = (type: string, props: object) => {
    const e = Object.assign(new Event(type, { cancelable: true }), props);
    win.dispatchEvent(e);
    return e;
  };
  /** An error as Chrome tells of it: `at` is file:line:column. */
  const error = (e: unknown, at = "https://shop.example/js/app.js?v=3:12:7") => {
    const [, filename, lineno, colno] = /^(.*):(\d+):(\d+)$/.exec(at) ?? [, "", "0", "0"];
    return fire("error", { message: `Uncaught ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`, error: e instanceof Error ? e : undefined, filename, lineno: Number(lineno), colno: Number(colno) });
  };
  const reject = (reason: unknown, promise: object = {}) => fire("unhandledrejection", { reason, promise });
  const lines = () => reports.filter((r) => r.kind === "error");
  return { ...s, win, fire, error, reject, reports, lines, said: () => lines().map((r) => r.message) };
}

/** An error whose stack is `places`, innermost first. */
function thrown(message: string, places: string[] = ["https://shop.example/js/app.js:12:7"], name = "TypeError"): Error {
  const e = new Error(message);
  e.name = name;
  e.stack = `${name}: ${message}\n${places.map((p) => `    at f (${p})`).join("\n")}`;
  return e;
}

describe("an uncaught error gives a line of its own", () => {
  it.each(["observe", "guard", "heal"] as const)("%s: what, where and what it came after; no model asked, nothing done", async (mode) => {
    const s = page({ mode });
    s.server.on("GET", "/api/cart", { body: {}, latency: 30 });
    s.rt.user({ kind: "click", target: 'button "Remove"' }, () => void s.fetch("/api/cart"));
    await s.clock.advance(100);
    s.error(thrown("Cannot read properties of undefined (reading 'items')"));
    await s.clock.flush();
    expect(s.lines()).toHaveLength(1);
    const [r] = s.lines();
    expect(r.error).toMatchObject({ how: "uncaught", name: "TypeError", message: "Cannot read properties of undefined (reading 'items')", source: "app.js:12:7", at: s.clock.t, count: 1 });
    expect(r.error!.after.map((a) => [a.what, a.ms])).toEqual([["GET /api/cart ended (200)", 70], ['user clicked button "Remove"', 100]]);
    expect(r.message).toBe(`[GenClass] Uncaught error at app.js:12:7: TypeError: Cannot read properties of undefined (reading 'items'). It came 0.07s after GET /api/cart ended (200) (#2), 0.10s after user clicked button "Remove" (#1).`);
    expect(r.decision).toBeUndefined();
    expect(r.action).toBeUndefined();
    expect(s.rt.interventions()).toEqual([]);
    expect(s.decider.calls.filter((c) => c.trigger !== "error")).toEqual([]);
    expect(s.rt.summary().errors).toBe(1);
  });

  it("also while the model loads, and where there is none", async () => {
    for (const o of [{ decider: null }, { decider: { status: { state: "loading" }, ready: () => new Promise(() => undefined), evaluate: () => new Promise(() => undefined) } }]) {
      const s = page(o as never);
      s.error(thrown("early"));
      await s.clock.flush();
      expect(s.said()).toEqual(["[GenClass] Uncaught error at app.js:12:7: TypeError: early."]);
      s.rt.destroy();
    }
  });

  it("not where GenClass is off, paused or gone", async () => {
    const off = page({ enabled: false } as never);
    const paused = page();
    paused.rt.pause();
    const gone = page();
    gone.rt.destroy();
    const route = page({ routes: [{ match: "/search", mode: "off" }] } as never);
    for (const s of [off, paused, gone, route]) {
      s.error(thrown("x"));
      s.reject(thrown("y"));
      s.rt.reportError(thrown("z"));
      await s.clock.advance(1000);
      expect(s.lines()).toEqual([]);
    }
  });

  it("the place is the app's own code, not GenClass's wrapper of fetch above it; GenClass's own bug names its file", async () => {
    const s = page();
    const lib = "https://shop.example/assets/genclass.min.js:1:4000";
    s.reject(thrown("a", [lib, "https://shop.example/js/cart.js:7:3"]));
    s.reject(thrown("b", [lib]));
    await s.clock.advance(REJECTION_MS);
    expect(s.lines().map((r) => r.error!.source)).toEqual(["cart.js:7:3", "genclass.min.js:1:4000"]);
  });

  it("anything can be thrown", async () => {
    const s = page();
    s.reject("plain text");
    s.reject({ code: 7 });
    s.reject(undefined);
    s.reject(Object.defineProperty(new Error("odd"), "stack", { get: () => { throw new Error("no"); } }));
    await s.clock.advance(REJECTION_MS);
    expect(s.said()).toEqual(["plain text.", "{code: 7}.", "undefined.", "odd."].map((t) => `[GenClass] Unhandled promise rejection: ${t}`));
  });

  it("the address of the page is no name of a file: a token in it stays out of the line and of a sink's tags", async () => {
    const got: SinkRecord[] = [];
    const s = page({ sinks: [{ kinds: ["error"], send: (r: SinkRecord) => void got.push(r) }], extraGlobal: { location: { href: "https://shop.example/reset/tok_9f8e7d6c5b4a39281706", host: "shop.example", pathname: "/reset/tok_9f8e7d6c5b4a39281706", search: "" } } } as never);
    const inline = "https://shop.example/reset/tok_9f8e7d6c5b4a39281706:1:675";
    s.error(thrown("a", [inline]), inline);
    s.reject(thrown("b", ["https://shop.example/invite/jane.doe@shop.example?x=1:2:5"]));
    s.error(thrown("c", ["https://tags.example/gtag/js?id=G-1:3:9"]), "https://tags.example/gtag/js?id=G-1:3:9");
    s.error(thrown("d", ["webpack-internal:///./src/Cart.tsx:4:1"]), "webpack-internal:///./src/Cart.tsx:4:1");
    s.rt.reportError(thrown("e"), { source: "route /reset/tok_9f8e7d6c5b4a39281706" });
    await s.clock.advance(20_000);
    expect(s.lines().map((r) => r.error!.source).sort()).toEqual(["Cart.tsx:4:1", "page:1:675", "page:2:5", "route /reset/[redacted]", "tags.example:3:9"]);
    expect(got).toHaveLength(5);
    for (const x of [...s.said(), JSON.stringify(got)]) expect(x).not.toMatch(/tok_9f8e|jane/);
  });

  it("an error somebody else threw again is told with the place it came from", async () => {
    const s = page();
    s.error(thrown("rethrown", ["https://shop.example/js/cart.js:7:3"]), "https://shop.example/js/rxjs.js:90:9");
    // made by a helper, thrown by its caller: the browser's place is in the stack
    s.error(thrown("helped", ["https://shop.example/js/http.js:2:1", "https://shop.example/js/cart.js:30:5"]), "https://shop.example/js/cart.js:30:11");
    await s.clock.flush();
    expect(s.lines().map((r) => r.error!.source)).toEqual(["cart.js:7:3", "cart.js:30:11"]);
  });
});

describe("rt.reportError()", () => {
  it("the app reports one the same way; the same error thrown on is not told twice", async () => {
    const s = page();
    const e = thrown("boundary");
    s.rt.reportError(e, { source: "CartBoundary" });
    s.error(e);
    s.reject(e);
    await s.clock.advance(1000);
    expect(s.said()).toEqual(["[GenClass] The app reported an error at CartBoundary: TypeError: boundary."]);
    expect(s.rt.summary().errors).toBe(1);
  });
});

describe("what gives no line", () => {
  it("messages without details, notices, extensions, requests the app gave up, GenClass's own answers", async () => {
    const s = page();
    s.fire("error", { message: "Script error.", filename: "", lineno: 0, colno: 0 });
    s.fire("error", { message: "ResizeObserver loop completed with undelivered notifications.", filename: "https://shop.example/", lineno: 0 });
    s.fire("error", { message: "ResizeObserver loop limit exceeded", filename: "https://shop.example/", lineno: 0 });
    s.fire("error", {}); // an image that did not load
    s.error(thrown("ext", ["chrome-extension://abc/content.js:1:2"]), "chrome-extension://abc/content.js:1:2");
    s.reject(thrown("ext", ["moz-extension://abc/content.js:1:2", "https://shop.example/js/app.js:1:2"]));
    s.reject(new DOMException("The user aborted a request.", "AbortError"));
    s.reject(thrown("canceled", undefined, "CanceledError"));
    await s.rt.ask({ type: "noul", instructions: "?" }, { timeoutMs: 1 }).catch(() => undefined);
    s.reject(thrown("no model", undefined, "GenClassUnavailableError"));
    await s.clock.advance(1000);
    expect(s.said()).toEqual([]);
    expect(s.rt.summary().errors).toBe(0);
  });

  it("an error the app's own handler takes (preventDefault, onerror returning true), also when that handler runs later", async () => {
    const s = page();
    const take = (e: Event) => e.preventDefault();
    s.win.addEventListener("error", take);
    s.win.addEventListener("unhandledrejection", take);
    s.error(thrown("taken"));
    s.reject(thrown("taken too"));
    await s.clock.advance(1000);
    expect(s.said()).toEqual([]);
    s.win.removeEventListener("error", take);
    s.error(thrown("not taken"));
    await s.clock.flush();
    expect(s.said()).toHaveLength(1);
  });

  it("a rejection that gets its handler a moment later, at most as long as the request before it takes", async () => {
    const s = page();
    const p = {};
    s.reject(thrown("late"), p);
    await s.clock.advance(REJECTION_MS - 50);
    s.fire("rejectionhandled", { promise: p });
    await s.clock.advance(1000);
    expect(s.said()).toEqual([]);
    // const a = load("/a"), b = load("/b"); await a; await b: b's handler comes when a has answered
    s.server.on("GET", "/a", { body: 1, latency: 900 });
    void s.fetch("/a");
    s.reject(thrown("b failed"), p);
    await s.clock.advance(800);
    expect(s.said()).toEqual([]);
    s.fire("rejectionhandled", { promise: p });
    await s.clock.advance(3000);
    expect(s.said()).toEqual([]);
    // and one nobody ever looks at, behind a request that hangs
    s.server.on("GET", "/hang", { body: 1, latency: 60_000 });
    void s.fetch("/hang");
    const t = s.clock.t;
    s.reject(thrown("nobody"));
    await s.clock.advance(REJECTION_MAX_MS + REJECTION_MS);
    expect(s.lines().map((r) => [r.error!.message, r.error!.at])).toEqual([["nobody", t]]); // the time it was thrown
  });
});

describe("a rejection the page looks at later is no error", () => {
  const SEES_TIMERS = { ...SEES, timers: true };
  /** A page whose own timers GenClass sees. */
  const paused = (o: Record<string, unknown> = {}) => {
    const clock = { now: null as unknown as (f: () => void, ms: number) => unknown };
    const s = page({ observe: SEES_TIMERS, extraGlobal: { setTimeout: (f: () => void, ms: number) => clock.now(f, ms), setInterval: () => 0 }, ...o } as never);
    clock.now = (f, ms) => s.clock.setTimeout(f, ms);
    return { ...s, pause: (ms: number, f: () => void = () => undefined) => void (s.g.setTimeout as (f: () => void, ms: number) => unknown)(f, ms) };
  };

  it("after a pause without a request, short or a timer of the app's", async () => {
    // const p = load("/api/recs"); await pause(ms); try { await p } catch { … }
    for (const [ms, timer] of [[450, false], [450, true], [1000, true], [2000, true]] as const) {
      const s = paused();
      const p = {};
      const caught = () => s.fire("rejectionhandled", { promise: p });
      if (timer) s.pause(ms, caught);
      else s.clock.setTimeout(caught, ms);
      await s.clock.advance(20);
      s.reject(thrown("HTTP 404"), p);
      await s.clock.advance(20_000);
      expect(s.said(), `${ms} ms`).toEqual([]);
      expect(s.rt.summary().errors).toBe(0);
      s.rt.destroy();
    }
  });

  it("a pause that ends late on a busy computer, just before the next look", async () => {
    for (let late = 0; late <= 900; late += 25) {
      const s = paused();
      const p = {};
      // (the timer is due after 1 s and fires `late` ms after that; the browser says 20 ms later that there is a handler)
      const schedule = s.clock.setTimeout.bind(s.clock);
      s.clock.setTimeout = (f, ms) => schedule(f, ms === 1000 ? ms + late : ms);
      s.pause(1000, () => void schedule(() => s.fire("rejectionhandled", { promise: p }), 20));
      await s.clock.advance(30);
      s.reject(thrown("HTTP 404"), p);
      await s.clock.advance(20_000);
      expect(s.said(), `${late} ms late`).toEqual([]);
      s.rt.destroy();
    }
  });

  it("a timer the app has cleared holds it up for a moment only; many of them cost nothing", async () => {
    const s = paused();
    // (a debounce: none of them is ever heard of again)
    for (let i = 0; i < 5000; i++) s.clock.clearTimeout((s.g.setTimeout as (f: () => void, ms: number) => unknown)(() => undefined, 300));
    const t = performance.now();
    for (let i = 0; i < 100; i++) s.reject(thrown("nobody"));
    await s.clock.advance(1000);
    expect(s.said()).toEqual([]);
    await s.clock.advance(750);
    expect(performance.now() - t).toBeLessThan(500);
    expect(s.said()).toHaveLength(1);
  });

  it("a slow computer, whose timers come late, does not make it wait longer", async () => {
    const s = page();
    const slow = s.clock.setTimeout.bind(s.clock);
    s.clock.setTimeout = (f, ms) => slow(f, ms + 120);
    s.reject(thrown("nobody"));
    await s.clock.advance(REJECTION_MS + 300);
    expect(s.said()).toHaveLength(1);
  });

  it("a timer that takes longer than anybody would wait for holds nothing up", async () => {
    const s = paused();
    s.pause(60_000);
    s.pause(5000); // (nor the time limit of a request)
    s.reject(thrown("nobody"));
    await s.clock.advance(REJECTION_MS);
    expect(s.said()).toHaveLength(1);
  });

  it("one that is looked at later still is taken back, in the count and in the console", async () => {
    const said: string[] = [];
    const got: SinkRecord[] = [];
    const spy = vi.spyOn(console, "info").mockImplementation((x) => void said.push(String(x)));
    const s = page({ report: "console", sinks: [{ kinds: ["error"], send: (r: SinkRecord) => void got.push(structuredClone(r)) }] } as never);
    const heard: Report[] = [];
    s.rt.on("report", (r) => void (r.kind === "error" && heard.push(r)));
    const [p, q] = [{}, {}];
    s.reject(thrown("HTTP 404"), p);
    s.reject(thrown("HTTP 404"), q);
    await s.clock.advance(3000);
    expect([heard.length, heard[0].error!.count, s.rt.summary().errors]).toEqual([1, 2, 2]);
    s.fire("rejectionhandled", { promise: p });
    expect([heard.length, heard[0].error!.count, s.rt.summary().errors]).toEqual([1, 1, 1]); // the other one still stands
    s.fire("rejectionhandled", { promise: q });
    s.fire("rejectionhandled", { promise: q });
    spy.mockRestore();
    expect(s.rt.summary().errors).toBe(0);
    expect(heard).toHaveLength(2);
    expect(heard[1].error).toMatchObject({ handled: true, count: 0 });
    expect(said.filter((x) => /404/.test(x))).toEqual(["[GenClass] Unhandled promise rejection at app.js:12:7: TypeError: HTTP 404.", "[GenClass] No error after all: the promise rejection at app.js:12:7 (HTTP 404) was handled 3.00s later."]);
    await s.clock.advance(20_000);
    expect(got.map((r) => [r.error!.count, r.error!.handled])).toEqual([[1, undefined], [0, true]]);
  });

  it("not told because the tab is hidden or the page is left; told when it comes back and nobody handled it", async () => {
    for (const leave of [
      (s: ReturnType<typeof page>, doc: { visibilityState: string }) => ((doc.visibilityState = "hidden"), s.fire("visibilitychange", {})),
      (s: ReturnType<typeof page>) => s.fire("pagehide", { persisted: true }),
    ]) {
      const doc = { visibilityState: "visible" };
      const s = page({ extraGlobal: { document: doc } } as never);
      const p = {};
      s.reject(thrown("handled 100 ms later"), p);
      s.reject(thrown("nobody"));
      await s.clock.advance(20);
      leave(s, doc);
      expect(s.said()).toEqual([]);
      s.clock.t += 60_000; // (the page is frozen: its own timers have not run either)
      await s.clock.advance(80);
      expect(s.said()).toEqual([]);
      s.fire("rejectionhandled", { promise: p });
      await s.clock.advance(5000);
      expect(s.lines().map((r) => r.error!.message)).toEqual(["nobody"]);
      s.rt.destroy();
    }
  });
});

describe("React's development build (16 to 18) shows the browser errors on their way to a boundary", () => {
  // it runs a component inside an event of its own (invokeGuardedCallbackDev), renders it again when that failed, and
  // throws the error once more when no boundary took it
  function invokeGuardedCallbackDev(f: () => void) {
    f();
  }
  const at = "https://shop.example/js/Chart.js:12:7";

  it("one that a boundary takes gives no line", async () => {
    const s = page();
    for (let i = 0; i < 2; i++) invokeGuardedCallbackDev(() => void s.error(thrown("chart data missing", [at]), at));
    await s.clock.advance(1000);
    expect(s.said()).toEqual([]);
    expect(s.rt.summary().errors).toBe(0);
  });

  it("an error of the page's own listener, set off by a handler (el.click()), is told", async () => {
    const s = page();
    const callCallback = () => void s.error(thrown("a listener of the page's", [at]), at);
    invokeGuardedCallbackDev(callCallback);
    await s.clock.flush();
    expect(s.said()).toHaveLength(1);
  });

  it("one that nobody takes gives one, with the component's place", async () => {
    const s = page();
    const e = thrown("chart data missing", [at]);
    for (const x of [thrown("chart data missing", [at]), e]) invokeGuardedCallbackDev(() => void s.error(x, at));
    s.error(e, "https://shop.example/js/react-dom.development.js:12066:9");
    await s.clock.advance(1000);
    expect(s.said()).toEqual(["[GenClass] Uncaught error at Chart.js:12:7: TypeError: chart data missing."]);
    expect(s.rt.summary().errors).toBe(1);
  });
});

describe("the same error, many errors", () => {
  it("rejections by the thousand are all counted", async () => {
    const s = page();
    for (let i = 0; i < 3000; i++) s.reject(thrown(`item ${i} failed`));
    await s.clock.advance(1000);
    expect(s.lines()).toHaveLength(1);
    expect(s.rt.summary().errors).toBe(3000);
  });

  it("one error object thrown again and again (const FAILED = new Error()) is counted each time", async () => {
    const s = page();
    const e = thrown("same object");
    for (let i = 0; i < 5; i++) {
      s.error(e);
      await s.clock.advance(100);
    }
    expect(s.lines()).toHaveLength(1);
    expect(s.lines()[0].error!.count).toBe(5);
    expect(s.rt.summary().errors).toBe(5);
  });

  it("what a listener makes of a line is no new line: an async one that fails, one that reports an error itself", async () => {
    const words = ["ab", "cd", "ef", "gh", "ij", "kl"]; // (another text each time)
    const listeners: Record<string, (s: ReturnType<typeof page>, n: number) => unknown> = {
      fails: (s, n) => {
        const p = Promise.reject(new Error(`listener broke ${words[n]}`));
        p.catch(() => undefined); // (the browser tells the page of it)
        s.clock.afterTask(() => void s.reject(thrown(`listener broke ${words[n]}`), p));
        return p;
      },
      reports: (s, n) => s.rt.reportError(thrown(`listener again ${words[n]}`)),
    };
    for (const how of ["on", "function"] as const)
      for (const [name, listener] of Object.entries(listeners)) {
        let n = 0;
        let s!: ReturnType<typeof page>;
        const hear = (r: Report) => (r.kind === "error" && n < words.length ? listener(s, n++) : undefined);
        s = page(how === "function" ? { report: hear } : ({} as never));
        if (how === "on") s.rt.on("report", hear as never);
        s.error(thrown("first"));
        await s.clock.advance(10_000);
        expect(n, `${how} ${name}`).toBe(1);
        expect(s.rt.summary().errors, `${how} ${name}`).toBe(2); // it did happen
        // and the page's next error is told
        s.error(thrown("second"));
        await s.clock.flush();
        expect(n, `${how} ${name}`).toBe(2);
        s.rt.destroy();
      }
  });

  it("what else the model finds in it is told: state left half changed, and what heal mode would have done", async () => {
    for (const mode of ["observe", "guard"] as const) {
      const s = page({
        mode,
        script: (req) => ({
          diagnosis: choice(req.trigger === "error" ? "inconsistent" : "expected", Object.keys((req.questions.diagnosis as { criteria: object }).criteria)),
          action: choice(req.trigger === "error" ? "rollback" : Object.keys((req.questions.action as { criteria: object }).criteria)[0], Object.keys((req.questions.action as { criteria: object }).criteria)),
        }),
      });
      const a = s.rt.atom("cart", { items: 0, total: 0 });
      let items = 0;
      const checkout = () =>
        void s.rt.op("checkout", () => {
          a.set({ items: ++items, total: 0 });
          s.rt.reportError(thrown("half done"));
        });
      checkout();
      await s.clock.advance(100);
      expect(s.reports.map((r) => r.kind), mode).toEqual(["error", "detect"]);
      expect(s.reports[1].message).toMatch(/^\[GenClass\] Flagged an inconsistent error: .*would have done rollback/);
      // the same error again and again: told as often as the error itself, once a minute
      for (let i = 0; i < 4; i++) {
        checkout();
        await s.clock.advance(1000);
      }
      expect(s.reports.map((r) => r.kind), mode).toEqual(["error", "detect"]);
      await s.clock.advance(60_000);
      checkout();
      await s.clock.advance(100);
      expect(s.reports.map((r) => r.kind), mode).toEqual(["error", "detect", "error", "detect"]);
      s.rt.destroy();
    }
  });

  it("one line a minute with its count; what it counts goes on in the report", async () => {
    const s = page();
    for (let i = 0; i < 50; i++) {
      s.error(thrown(`tick ${i}`)); // (numbers do not make it another one)
      await s.clock.advance(100);
    }
    expect(s.lines()).toHaveLength(1);
    expect(s.lines()[0].error!.count).toBe(50);
    expect(s.rt.summary().errors).toBe(50);
    await s.clock.advance(ERROR_AGAIN_MS);
    s.error(thrown("tick 51"));
    await s.clock.flush();
    expect(s.said()[1]).toBe("[GenClass] Uncaught error at app.js:12:7: TypeError: tick 51. Seen 51 times on this page.");
  });

  it("the model's word on it (\"a duplicate error\") is no second line; a sink's records stay what they were", async () => {
    const got: SinkRecord[] = [];
    const s = page({ triage: "always", sinks: [(r) => void got.push(r)], script: defaultScript({ error: { diagnosis: "duplicate" } }) } as never);
    for (let i = 0; i < 3; i++) s.error(thrown(`tick ${i}`));
    s.fire("error", { message: "ResizeObserver loop limit exceeded", filename: "https://shop.example/", lineno: 0 });
    await s.clock.advance(20_000);
    expect(s.reports.map((r) => r.kind)).toEqual(["error"]);
    expect(s.rt.decisions().map((d) => d.detection)).toEqual(["likely", "likely", "likely", "likely"]);
    expect(got.map((r) => [r.kind, r.trigger])).toEqual([1, 2, 3, 4].map(() => ["detection", "error"]));
  });

  it(`at most ${ERROR_LINES} lines a page: the last one says so, the rest is counted`, async () => {
    const s = page();
    for (let i = 0; i < 60; i++) s.error(thrown("x", [`https://shop.example/js/app.js:${i + 1}:1`]), `https://shop.example/js/app.js:${i + 1}:1`);
    await s.clock.flush();
    expect(s.lines()).toHaveLength(ERROR_LINES);
    expect(s.said().at(-1)).toMatch(/Further errors on this page are only counted: rt\.summary\(\)\.errors\.$/);
    expect(s.said().slice(0, -1).filter((x) => /Further errors/.test(x))).toEqual([]);
    expect(s.rt.summary().errors).toBe(60);
  });

});

describe("where the line goes", () => {
  it("no secrets in it, and the app's own redact on top", async () => {
    const s = page({ redact: (path, v) => (path === "error.message" ? String(v).replace(/Jane/g, "…") : v) });
    s.rt.reportError(new Error("login of Jane jane@shop.example failed: token=abc123def, GET /api/me?key=sk_" + "live_51H8xyzABCDEFGHIJKLMN 4242 4242 4242 4242"));
    const line = s.said()[0];
    for (const secret of ["Jane", "jane@", "abc123def", "sk_live", "4242"]) expect(line).not.toContain(secret);
    expect(line).toContain("login of … ");
    for (const [said, secret] of [['bad password: "hunter 2", retry', "hunter"], ["failed: token: abc", "abc"], ["Authorization: Bearer abc.def", "abc"], ['{"api_key":"xyz"}', "xyz"], ["wrong secret = a=b", "a=b"]]) {
      s.rt.reportError(new Error(said));
      expect(s.said().at(-1), said).not.toContain(secret);
    }
    // what is no secret stays readable
    s.rt.reportError(new Error("id: 42, step: pay, file: main.js is not a function"));
    expect(s.said().at(-1)).toContain("id: 42, step: pay, file: main.js is not a function");
  });

  it("nor in what it came after: a button's words and a request's address are the app's text too", async () => {
    const s = page();
    s.server.on("GET", "/users/jane.doe@shop.example", { body: {}, latency: 5 });
    s.rt.user({ kind: "click", target: 'button "Resend to jane.doe@shop.example"' }, () => void s.fetch("/users/jane.doe@shop.example"));
    await s.clock.advance(10);
    s.error(thrown("oops"));
    await s.clock.flush();
    expect(s.said()[0]).toMatch(/after GET \/users\/\S+ ended \(200\) \(#2\), 0\.01s after user clicked button "Resend to \[redacted\]" \(#1\)\.$/);
    expect(JSON.stringify(s.lines()[0].error)).not.toContain("jane");
  });

  it("an object that is no error is told by its names; only what says what went wrong has its value", async () => {
    const s = page();
    s.reject({ error: "card declined", customer: { name: "Jane Doe", phone: "+1 604 555 0199", address: "12 Main St" } });
    s.reject({ password: 'ab"cd-ef' });
    s.reject([{ name: "Jane Doe" }]);
    s.reject(new Response("Jane Doe", { status: 404, statusText: "Not Found" }));
    await s.clock.advance(REJECTION_MS);
    expect(s.lines().map((r) => r.error!.message)).toEqual(["{error: card declined, customer}", "{password}", "[1 item]", "{status: 404, statusText: Not Found, type: default}"]);
  });

  it.each([
    ['{"password":"ab\\"cd-ef","x":1}', '{"password":[redacted],"x":1}'],
    ['{"secret":["a1","b2"],"x":1}', '{"secret":[redacted],"x":1}'],
    ['{"credentials":{"a":"}b","c":[1]},"x":1}', '{"credentials":[redacted],"x":1}'],
    ['bad answer {"name":"Jane Doe","phone":"604","address":"12 Main St","code":7}', 'bad answer {"name":[redacted],"phone":[redacted],"address":[redacted],"code":7}'],
    ["Invalid passphrase: correct horse battery staple", "Invalid passphrase: [redacted]"],
    ["password=hunter2 for step 3", "password=[redacted] for step 3"],
    ["No user jane.doe%40example.com here", "No user [redacted] here"],
    ["Token abc123def is expired", "Token [redacted] is expired"],
    ["apiKey 'sk_live_12' rejected", "apiKey '[redacted]' rejected"],
    ["Bearer abc123 refused", "Bearer [redacted] refused"],
    ["SSN 123-45-6789", "SSN [redacted]"],
    ["call +1 (604) 555-0199 or 604-555-0199", "call [redacted] or [redacted]"],
    ["account DE89 3704 0044 0532 0130 00 is closed", "account [redacted] is closed"],
    ["Your code 482913 is wrong", "Your code [redacted] is wrong"],
    ["GET https://api.example.com/reset/8f3k2j1h9d failed", "GET https://api.example.com/reset/:id failed"],
    ["https://jane:hunter2@example.com/x", "https://[redacted]@example.com/x"],
    [`Unexpected token 'j', ..."ne": jane doe, "x"... is not valid JSON`, `Unexpected token 'j', ..."…"... is not valid JSON`],
    // what is no secret
    [`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`, `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`],
    ["Unexpected token: punc (;)", "Unexpected token: punc (;)"],
    ["Unexpected token 5 in JSON at position 1024", "Unexpected token 5 in JSON at position 1024"],
    ["HTTP 500 at /api/orders/1234567890, attempt 2 of 3 on 2026-12-25 10:30", "HTTP 500 at /api/orders/1234567890, attempt 2 of 3 on 2026-12-25 10:30"],
    ["Column name: size is unknown in 'products.json'", "Column name: size is unknown in 'products.json'"],
    ["Failed to fetch dynamically imported module: https://shop.example/assets/Cart-Bx9a2Lw4f5.js", "Failed to fetch dynamically imported module: https://shop.example/assets/Cart-Bx9a2Lw4f5.js"],
  ])("scrub: %s", (said, told) => expect(scrub(said)).toBe(told));

  it("scrub takes no time to speak of, whatever it is given", () => {
    const t = performance.now();
    for (const x of ["a".repeat(2000), `a${" ".repeat(1999)}`, "a.".repeat(1000), 'a:"'.repeat(660), "a:[".repeat(660), "1 ".repeat(1000), "/a1".repeat(660), "token ".repeat(330)]) for (let i = 0; i < 10; i++) scrub(x);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it('console: printed with "console" and "interventions", not with "silent"; rt.on("report") hears of it always', async () => {
    for (const report of ["console", "interventions", "silent"] as const) {
      const said: string[] = [];
      const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation((x) => void said.push(String(x))));
      const s = page({ report } as never);
      const heard: Report[] = [];
      s.rt.on("report", (r) => void (r.kind === "error" && heard.push(r)));
      s.error(thrown("shown?"));
      await s.clock.flush();
      spies.forEach((x) => x.mockRestore());
      expect(said.filter((x) => /shown\?/.test(x)), report).toHaveLength(report === "silent" ? 0 : 1);
      expect(heard, report).toHaveLength(1);
      s.rt.destroy();
    }
  });

  it('sinks: only those whose `kinds` lists "error"; the message only as evidence', async () => {
    const got: Record<string, SinkRecord[]> = { all: [], some: [], plain: [] };
    const sink = (name: string, o: object) => ({ name, send: (r: SinkRecord) => void got[name].push(r), ...o });
    const s = page({ sinks: [sink("all", {}), sink("some", { kinds: ["error"], evidence: true }), sink("plain", { kinds: ["error"] })] } as never);
    s.error(thrown("for the sink"));
    await s.clock.advance(20_000);
    expect(got.all.filter((r) => r.kind === "error")).toEqual([]);
    expect(got.some).toHaveLength(1);
    expect(got.some[0]).toMatchObject({ kind: "error", error: { how: "uncaught", name: "TypeError", source: "app.js:12:7", count: 1 } });
    expect(got.some[0].evidence!.message).toContain("for the sink");
  });

  it("telemetry sends the same as without the line", async () => {
    const run = async (lines: boolean) => {
      const sent: { events: Record<string, unknown>[] }[] = [];
      const s = page({ telemetry: { transport: { send: (_u: string, body: string) => (sent.push(JSON.parse(body)), Promise.resolve()) }, decisionSample: 1 } } as never);
      if (!lines) Object.assign(s.rt.errorLines, { note: () => undefined });
      s.rt.user({ kind: "click", target: 'button "Go"' }, () => undefined);
      for (let i = 0; i < 3; i++) s.error(thrown(`boom ${i}`));
      s.reject(thrown("left"));
      await s.clock.advance(1000);
      await s.rt.telemetry!.flush();
      s.win.dispatchEvent(new Event("pagehide"));
      expect(s.lines().length > 0).toBe(lines);
      s.rt.destroy();
      return JSON.stringify(sent.flatMap((b) => b.events)).replace(/"(s|sid|session|sessionId|install|id)":"[^"]*"/g, "");
    };
    const without = await run(false);
    expect(without).toContain('"summary"');
    expect(await run(true)).toBe(without);
  });

  it("says when GenClass had acted on what it came after", async () => {
    const s = page({ mode: "guard", script: defaultScript({ request: { diagnosis: "overload", action: "delay" } }), triage: "always" });
    s.server.on("GET", "/api/x", { body: 1, latency: 5 });
    let p: Promise<unknown> | undefined;
    s.rt.user({ kind: "click", target: 'button "Go"' }, () => (p = s.fetch("/api/x")));
    await s.clock.advance(500);
    await p;
    expect(s.rt.interventions()).toHaveLength(1);
    s.error(thrown("after it"));
    await s.clock.flush();
    expect(s.lines()[0].error!.action).toEqual({ id: "a1", action: "delay" });
    expect(s.said()[0]).toContain("GenClass had acted there before it (delay, a1).");
  });

  it('the "error" decision of a rollback stays as it was: decided under its own trigger, with its own line', async () => {
    const s = page({
      mode: "heal",
      script: (req) => ({
        diagnosis: choice(req.trigger === "error" ? "inconsistent" : "expected", Object.keys((req.questions.diagnosis as { criteria: object }).criteria)),
        action: choice(req.trigger === "error" ? "rollback" : Object.keys((req.questions.action as { criteria: object }).criteria)[0], Object.keys((req.questions.action as { criteria: object }).criteria)),
      }),
    });
    const a = s.rt.atom("cart", { n: 0 });
    void s.rt.op("checkout", () => {
      a.set({ n: 1 });
      s.rt.reportError(thrown("half done"));
    });
    await s.clock.advance(100);
    expect(a.get()).toEqual({ n: 0 });
    expect(s.reports.map((r) => r.kind)).toEqual(["error", "intervene"]);
    s.rt.destroy();
  });
});
