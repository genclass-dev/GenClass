// The monitor chunk's pure parts (TELEMETRY.md "Monitor", docs/platform/PROTOCOL.md): stack formats of the three
// engines, message scrubbing, selectors without text, trace headers, the 60 kB cut, and the page-speed arithmetic
// (LCP parts, CLS session windows, INP's 98th percentile and parts, long-frame scripts, device classes).

import { describe, expect, it, vi } from "vitest";
import {
  ClsWindows,
  deviceOf,
  fileOf,
  fitBatch,
  headerTrace,
  ingestEndpoint,
  InpTracker,
  inpParts,
  inpPick,
  lcpParts,
  normalizeError,
  NOTICE,
  notTheApps,
  parseSentryTrace,
  parseStack,
  parseTraceparent,
  requestOf,
  resolveOptions,
  scrubMessage,
  selectorOf,
  serverLink,
  topScripts,
} from "../src/monitor/index.js";
import { utf8Length, type IngestBody } from "../src/monitor/text.js";
import { MONITOR_NOTICE, TELEMETRY_NOTICE } from "../src/telemetry/config.js";

const O = "https://shop.example";

describe("stack frames (TELEMETRY.md Monitor: errors with their stack)", () => {
  it("V8: caller first, query and fragment cut, async/new/[as] dropped, eval's real file, app frames marked", () => {
    const stack = [
      "TypeError: Cannot read properties of undefined (reading 'id')",
      "    at OrderList.render (https://shop.example/assets/app.js?v=12#x:10:5)",
      "    at async loadOrders (https://shop.example/assets/app.js:20:7)",
      "    at new Cart (https://shop.example/assets/cart.js:3:1)",
      "    at https://cdn.example.com/lib.min.js:1:999",
      "    at Object.dispatch [as handle] (https://shop.example/node_modules/react/index.js:5:2)",
      "    at eval (eval at run (https://shop.example/assets/app.js:30:9), <anonymous>:1:1)",
      "    at <anonymous>",
    ].join("\n");
    expect(parseStack(stack, O)).toEqual([
      { fn: "eval", file: "https://shop.example/assets/app.js", line: 30, col: 9, app: true },
      { fn: "Object.dispatch", file: "https://shop.example/node_modules/react/index.js", line: 5, col: 2 },
      { file: "https://cdn.example.com/lib.min.js", line: 1, col: 999 },
      { fn: "Cart", file: "https://shop.example/assets/cart.js", line: 3, col: 1, app: true },
      { fn: "loadOrders", file: "https://shop.example/assets/app.js", line: 20, col: 7, app: true },
      { fn: "OrderList.render", file: "https://shop.example/assets/app.js", line: 10, col: 5, app: true },
    ]);
  });

  it("SpiderMonkey (Firefox): fn@file:line:col, anonymous frames, the eval's calling line", () => {
    const stack = ["render@https://shop.example/assets/app.js:10:5", "loadOrders@https://shop.example/assets/app.js?x=1:20:7", "@https://shop.example/assets/app.js:1:1", "run@https://shop.example/assets/app.js line 30 > eval:1:1", ""].join("\n");
    expect(parseStack(stack, O)).toEqual([
      { fn: "run", file: "https://shop.example/assets/app.js", line: 30, app: true },
      { file: "https://shop.example/assets/app.js", line: 1, col: 1, app: true },
      { fn: "loadOrders", file: "https://shop.example/assets/app.js", line: 20, col: 7, app: true },
      { fn: "render", file: "https://shop.example/assets/app.js", line: 10, col: 5, app: true },
    ]);
  });

  it("JavaScriptCore (Safari): global code, [native code] frames keep their name only", () => {
    const stack = ["render@https://shop.example/assets/app.js:10:5", "forEach@[native code]", "global code@https://shop.example/assets/app.js:1:1"].join("\n");
    expect(parseStack(stack, O)).toEqual([
      { fn: "global code", file: "https://shop.example/assets/app.js", line: 1, col: 1, app: true },
      { fn: "forEach" },
      { fn: "render", file: "https://shop.example/assets/app.js", line: 10, col: 5, app: true },
    ]);
  });

  it("bounded: at most 50 frames from a huge stack, nothing from a non-string", () => {
    const stack = Array.from({ length: 500 }, (_, i) => `    at f${i} (https://shop.example/a.js:${i + 1}:1)`).join("\n");
    const frames = parseStack(`Error: x\n${stack}`, O);
    expect(frames.length).toBe(50);
    expect(frames[49].fn).toBe("f0"); // the frame that raised is last
    expect(parseStack(undefined)).toEqual([]);
    expect(parseStack(42)).toEqual([]);
  });

  it("a thrown value: type, scrubbed message, frames; the ErrorEvent's file when there is no stack; no empty 'Script error.'", () => {
    const e = new RangeError("bad size for jane@example.com at https://shop.example/x?token=abc");
    const n = normalizeError(e, undefined, O)!;
    expect(n.type).toBe("RangeError");
    expect(n.message).toBe("bad size for [email] at https://shop.example/x");
    expect(n.frames.length).toBeGreaterThan(0);
    expect(normalizeError("plain words", { message: "plain words", filename: "https://shop.example/app.js?v=1", lineno: 4, colno: 2 }, O)).toEqual({ type: "Error", message: "plain words", frames: [{ file: "https://shop.example/app.js", line: 4, col: 2, app: true }] });
    expect(normalizeError({ secret: "card 4242" }, undefined, O)).toEqual({ type: "Error", message: "Non-Error value (object)", frames: [] });
    expect(normalizeError(42, undefined, O)?.message).toBe("Non-Error value (number)");
    expect(normalizeError(null, undefined, O)?.message).toBe("Non-Error value (null)");
    expect(normalizeError("Script error.", { message: "Script error.", error: null }, O)).toBeUndefined();
    const odd = Object.assign(new Error("m"), { name: "not a <type>" });
    expect(normalizeError(odd, undefined, O)?.type).toBe("Error");
  });

  it("a string the app threw, rejected with or reported is named by its class only; the browser's own message is sent", () => {
    // `throw "..."`: the ErrorEvent carries the string as its error value
    expect(normalizeError("card 4242 4242 4242 4242 declined", { message: "Uncaught card 4242 4242 4242 4242 declined", error: "card 4242 4242 4242 4242 declined" }, O)?.message).toBe("Non-Error value (string)");
    // Promise.reject("..."), reportError("..."): no event
    expect(normalizeError("user Alice Smith not allowed", undefined, O)?.message).toBe("Non-Error value (string)");
    // an event whose message is not the value
    expect(normalizeError("order 991", { message: "something else" }, O)?.message).toBe("Non-Error value (string)");
    // the browser's own text, with no error value
    expect(normalizeError("ResizeObserver loop completed", { message: "ResizeObserver loop completed", error: null }, O)?.message).toBe("ResizeObserver loop completed");
  });

  it("what the window reports but is not the app's: the ResizeObserver notice, an extension's script, a request given up", () => {
    const judge = (raw: unknown, ev?: unknown) => notTheApps(raw, normalizeError(raw, ev, O)!);
    const thrown = (stack: string, name = "TypeError") => Object.assign(new Error("x is undefined"), { name, stack: `${name}: x is undefined\n${stack}` });
    const EXT = "    at hook (chrome-extension://aapbdbdomjkkjkaonfhkkikfgjllcleb/content.js:3:9)";
    const APP = "    at save (https://shop.example/assets/app.js:10:5)";
    // the browser's own text, on an event with no thrown value
    for (const m of ["ResizeObserver loop completed with undelivered notifications.", "ResizeObserver loop limit exceeded"]) {
      expect(judge(m, { message: m, error: null })).toBe(true);
      expect(judge(m, { message: m })).toBe(true);
      // the same words in an error the app threw are the app's
      expect(judge(new Error(m), { message: `Uncaught Error: ${m}`, error: new Error(m) })).toBe(false);
    }
    // an extension's own script, in every browser's address form, from the stack or the event's file
    expect(judge(thrown(EXT))).toBe(true);
    expect(judge(Object.assign(new Error("x"), { stack: "hook@moz-extension://0a1b2c3d-1111-4222-8333-444455556666/content.js:3:9\n" }))).toBe(true);
    expect(judge(Object.assign(new Error("x"), { stack: "hook@safari-web-extension://0A1B2C3D/content.js:3:9\n" }))).toBe(true);
    expect(judge(Object.assign(new Error("x"), { stack: "hook@webkit-masked-url://hidden/:3:9\n" }))).toBe(true);
    expect(judge("Script error in extension", { message: "Script error in extension", error: null, filename: "chrome-extension://aapb/content.js", lineno: 3 })).toBe(true);
    // called by the app's code, or calling it: the app is part of it
    expect(judge(thrown(`${EXT}\n${APP}`))).toBe(false);
    expect(judge(thrown(`${APP}\n${EXT}`))).toBe(false);
    // a script of another site (a tag, a CDN) is the app's choice, and counts
    expect(judge(thrown("    at t (https://cdn.example/tag.js:1:1)"))).toBe(false);
    expect(judge(thrown("    at t (https://shop.example/chrome-extension:/x.js:1:1)"))).toBe(false);
    // a request the app gave up
    for (const name of ["AbortError", "CanceledError", "CancelledError"]) expect(judge(thrown(APP, name))).toBe(true);
    expect(judge(thrown(APP, "TimeoutError"))).toBe(false);
  });

  // review fixes: what is not code never comes back as a frame or a message
  it("a value that is not an Error is named by its class only, never by its own fields (a `name` included)", () => {
    expect(normalizeError({ name: "Jane Doe 4242 4242", balance: 3 }, undefined, O)?.message).toBe("Non-Error value (object)");
    class Order {
      constructor(public name: string) {}
    }
    expect(normalizeError(new Order("jane@example.com"), undefined, O)?.message).toBe("Non-Error value (Order)");
    expect(normalizeError(Object.create(null), undefined, O)?.message).toBe("Non-Error value (object)");
  });

  it("a V8 stack with no frames left: its header (the message) never becomes a frame; Firefox's async* is cut", () => {
    for (const s of ["Error: no user jane@example.com", "Error: user jane@example.com:8080 failed", "Error: card 4242@x.js:1:1 rejected", "TypeError: a@b"]) expect(parseStack(s, O)).toEqual([]);
    const e = Object.assign(new Error("no user jane@example.com"), { stack: "Error: no user jane@example.com" });
    expect(JSON.stringify(normalizeError(e, undefined, O))).not.toContain("jane");
    expect(parseStack("render@https://shop.example/a.js:1:1\nasync*load@https://shop.example/a.js:2:2\neval code@\nmodule code@https://shop.example/m.js:3:4", O)).toEqual([
      { fn: "module code", file: "https://shop.example/m.js", line: 3, col: 4, app: true },
      { fn: "eval code" },
      { fn: "load", file: "https://shop.example/a.js", line: 2, col: 2, app: true },
      { fn: "render", file: "https://shop.example/a.js", line: 1, col: 1, app: true },
    ]);
    // a long inner-function name (Firefox's "outer/inner/<") is still a frame, its name cut to 100
    const inner = `${"outer/".repeat(60)}<`;
    expect(parseStack(`${inner}@https://shop.example/a.js:9:9`, O)).toEqual([{ fn: inner.slice(0, 100), file: "https://shop.example/a.js", line: 9, col: 9, app: true }]);
  });

  it("a data: address is its media type only (its content is the page's); a user and password in an address are cut", () => {
    expect(fileOf("data:image/svg+xml,<svg><text>Jane Doe 4242</text></svg>")).toBe("data:image/svg+xml");
    expect(fileOf("data:,hello")).toBe("data:unknown");
    expect(fileOf("DATA:text/javascript;base64,YWxlcnQoJ0phbmUnKQ==")).toBe("data:text/javascript");
    expect(fileOf("https://user:secret@shop.example/a.js?v=1")).toBe("https://shop.example/a.js");
    expect(fileOf("https://cdn.example/npm/lib@1.2.3/x.js")).toBe("https://cdn.example/npm/lib@1.2.3/x.js");
    expect(parseStack("    at x (data:text/javascript,alert('Jane'):1:2)", O)).toEqual([{ fn: "x", file: "data:text/javascript", line: 1, col: 2 }]);
    expect(topScripts([{ startTime: 0, duration: 300, scripts: [{ duration: 250, sourceURL: "data:text/javascript,document.title='Jane'", sourceFunctionName: "f" }] }])).toEqual([{ file: "data:text/javascript", fn: "f", ms: 250 }]);
  });
});

describe("scrubbing and selectors: never text or values (TELEMETRY.md Monitor: what never is sent)", () => {
  it("messages lose e-mail addresses and query strings and are cut to 300 characters", () => {
    expect(scrubMessage("Failed for jane.doe@example.com at /api/orders?id=55&token=abc")).toBe("Failed for [email] at /api/orders");
    expect(scrubMessage("GET https://shop.example/api/x?q=secret#frag failed")).toBe("GET https://shop.example/api/x failed");
    expect(scrubMessage("bad input ?session=abc123 here")).toBe("bad input here");
    expect(scrubMessage("Why? Because")).toBe("Why? Because");
    expect(scrubMessage("x".repeat(5000)).length).toBe(300);
    expect(scrubMessage(undefined)).toBe("");
  });

  it("query removal: an address's query and fragment, a bare ?key=value, nothing else; linear work on the worst input", () => {
    expect(scrubMessage("see a?k=v/x?y now")).toBe("see a now");
    expect(scrubMessage("open /docs/page#section-2 and /x/?")).toBe("open /docs/page and /x/");
    expect(scrubMessage("?a?b=c")).toBe("?a");
    expect(scrubMessage("a?b/c?d")).toBe("a?b/c");
    expect(scrubMessage("x = 1? y = 2")).toBe("x = 1? y = 2");
    expect(scrubMessage('url "https://a.example/p?t=1" quoted')).toBe('url "https://a.example/p" quoted');
    // each of these took milliseconds with a pattern that scans ahead from every slash; now one pass per word
    const worst = ["/".repeat(2_000), "/a".repeat(1_000), "/".repeat(1_999) + "?", "?a".repeat(1_000), "//" + "a".repeat(1_998)];
    const t = performance.now();
    for (let i = 0; i < 40; i++) for (const w of worst) scrubMessage(w);
    expect(performance.now() - t).toBeLessThan(400);
  });

  const el = (tag: string, attrs: Record<string, string>, parent?: unknown, text = "Pay $45 for jane@example.com") => {
    const e: Record<string, unknown> = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      textContent: text,
      value: "4242 4242 4242 4242",
      parentElement: parent ?? null,
      getAttribute: (n: string) => attrs[n] ?? null,
      closest: (s: string) => {
        for (let x: Record<string, unknown> | null = e; x; x = x.parentElement as Record<string, unknown> | null)
          if (s.split(",").includes(String(x.tagName).toLowerCase())) return x;
        return null;
      },
    };
    return e;
  };

  it("tag, #id, [data-testid] and two classes; parts that look like data are left out; a click names its button", () => {
    expect(selectorOf(el("button", { id: "buy", "data-testid": "buy-btn", class: "btn primary big" }))).toBe('button#buy[data-testid="buy-btn"].btn.primary');
    expect(selectorOf(el("div", { id: "user-123456", class: "css-1a2b3c4d5e6f7 row", "data-testid": "a b" }))).toBe("div.row");
    expect(selectorOf(el("a", { id: "jane@example.com", class: "https://x" }))).toBe("a");
    const button = el("button", { class: "pay" });
    const icon = el("svg", {}, button);
    expect(selectorOf(icon, true)).toBe("button.pay");
    expect(selectorOf(icon)).toBe("svg");
    const textNode = { nodeType: 3, parentElement: button };
    expect(selectorOf(textNode)).toBe("button.pay");
    expect(selectorOf(null)).toBeUndefined();
    expect(selectorOf({ nodeType: 1 })).toBeUndefined();
    const out = JSON.stringify([selectorOf(button), selectorOf(icon, true)]);
    for (const secret of ["Pay", "$45", "jane", "4242"]) expect(out).not.toContain(secret);
  });
});

describe("trace headers and the ingest address (PROTOCOL.md sections 1 and 5)", () => {
  const T = "4bf92f3577b34da6a3ce929d0e0e4736";
  const S = "00f067aa0ba902b7";
  it("traceparent and sentry-trace are read; all-zero ids and version ff are not", () => {
    expect(parseTraceparent(`00-${T}-${S}-01`)).toEqual({ traceId: T, spanId: S, sampled: true });
    expect(parseTraceparent(`00-${T}-${S}-00`)?.sampled).toBe(false);
    expect(parseTraceparent(`00-${"0".repeat(32)}-${S}-01`)).toBeUndefined();
    expect(parseTraceparent(`ff-${T}-${S}-01`)).toBeUndefined();
    expect(parseTraceparent("garbage")).toBeUndefined();
    expect(parseSentryTrace(`${T}-${S}-0`)).toEqual({ traceId: T, spanId: S, sampled: false });
    expect(parseSentryTrace(`${T}-${S}`)?.sampled).toBe(true);
    expect(headerTrace({ "content-type": "x", Traceparent: `00-${T}-${S}-01` })?.traceId).toBe(T);
    expect(headerTrace({ "sentry-trace": `${T}-${S}-1` })?.spanId).toBe(S);
    expect(headerTrace({ accept: "*/*" })).toBeUndefined();
  });

  it("the server's span from Server-Timing", () => {
    expect(serverLink({ serverTiming: [{ name: "db", description: "" }, { name: "traceparent", description: `00-${T}-${S}-01` }] })).toEqual({ traceId: T, spanId: S });
    expect(serverLink({ serverTiming: [] })).toBeUndefined();
    expect(serverLink(undefined)).toBeUndefined();
  });

  it("a request as a span names it: method and route, and another site's host name without its port (PROTOCOL.md 2.2)", () => {
    const t = { route: (p?: string) => p?.replace(/\/\d+(?=\/|$)/g, "/:id") };
    expect(requestOf(t, "get", "https://api.example.com:8443/v1/orders/123?token=abc", "https://shop.example/cart")).toEqual({ method: "GET", route: "/v1/orders/:id", host: "api.example.com" });
    expect(requestOf(t, "POST", "/api/pay", "https://shop.example/cart")).toEqual({ method: "POST", route: "/api/pay" });
    expect(requestOf(t, undefined, undefined, "https://shop.example/")).toBeUndefined();
  });

  it("/v1/events becomes /v1/ingest; another address gets /ingest", () => {
    expect(ingestEndpoint("https://genclass.dev/api/v1/events")).toBe("https://genclass.dev/api/v1/ingest");
    expect(ingestEndpoint("https://c.example/v1/events/")).toBe("https://c.example/v1/ingest");
    expect(ingestEndpoint("https://c.example/collect/")).toBe("https://c.example/collect/ingest");
  });

  it("options: all on, traces 0.1 by default and clamped; release from monitor.release, then release, then the meta tag", () => {
    expect(resolveOptions(undefined, undefined)).toEqual({ errors: true, vitals: true, requests: true, sessions: true, traces: 0.1 });
    expect(resolveOptions({ traces: 3, vitals: false }, " web@1.2 ").traces).toBe(1);
    expect(resolveOptions({ traces: -1 }, undefined).traces).toBe(0.1);
    expect(resolveOptions({ traces: Number.NaN }, undefined).traces).toBe(0.1);
    expect(resolveOptions({ release: "a@1" }, "b@2", "c@3").release).toBe("a@1");
    expect(resolveOptions(true, "b@2", "c@3").release).toBe("b@2");
    expect(resolveOptions(true, "", "c@3").release).toBe("c@3");
    expect(resolveOptions(true, "x".repeat(100)).release?.length).toBe(64);
  });

  it("the console notice is the one in telemetry/config.ts, and TELEMETRY_NOTICE is unchanged", () => {
    expect(NOTICE).toBe(MONITOR_NOTICE);
    expect(TELEMETRY_NOTICE).toBe("[GenClass] Sends anonymous diagnostics (decisions and counts, no page text) to improve the model. Opt out: GenClass.init({ telemetry: false }) or ?genclass=no-telemetry.");
  });
});

describe("the 60 kB cut (PROTOCOL.md section 1: at most 60 kB per browser request)", () => {
  const base = (): IngestBody => ({ schema: "genclass-ingest/1", source: "browser", sdk: "genclass-runtime/0", platform: "browser" });
  it("the oldest spans go first, then page-speed records, then crumbs, then the oldest errors", () => {
    const span = (i: number) => ({ traceId: "a".repeat(32), spanId: i.toString(16).padStart(16, "0"), name: `GET /${"p".repeat(900)}`, kind: "client", start: i, ms: 1, status: "ok" });
    const err = (i: number) => ({ type: "E", message: `m${i}`, level: "error", handled: false, frames: [], ts: i, crumbs: [{ ago: 1, kind: "click", label: "x".repeat(2000) }] });
    const b = { ...base(), spans: Array.from({ length: 80 }, (_, i) => span(i)), errors: Array.from({ length: 5 }, (_, i) => err(i)) };
    const fit = fitBatch(b, 60_000)!;
    expect(utf8Length(fit.json)).toBeLessThanOrEqual(60_000);
    const sent = JSON.parse(fit.json) as { spans: { start: number }[]; errors: unknown[] };
    expect(sent.errors.length).toBe(5); // errors keep their crumbs while spans can go
    expect(sent.spans[sent.spans.length - 1].start).toBe(79); // the newest stay
    expect(sent.spans[0].start).toBe(80 - sent.spans.length);
    expect(fit.dropped).toBe(80 - sent.spans.length);
    // errors alone over the limit: crumbs go before any error does
    const big = { ...base(), errors: Array.from({ length: 40 }, (_, i) => err(i)) };
    const fit2 = fitBatch(big, 60_000)!;
    const sent2 = JSON.parse(fit2.json) as { errors: { crumbs?: unknown }[] };
    expect(sent2.errors.length).toBe(40);
    expect(sent2.errors.every((e) => !e.crumbs)).toBe(true);
    expect(fitBatch(base(), 60_000)).toBeNull();
    expect(utf8Length("é€😀")).toBe(2 + 3 + 4);
  });

  it("each record is measured once: a 700 kB batch is cut without serialising it again for every record left out", () => {
    const file = "https://shop.example/" + "p".repeat(480);
    const err = (i: number) => ({ type: "E", message: "m".repeat(300), level: "error", handled: false, ts: i, frames: Array.from({ length: 50 }, (_, j) => ({ fn: "f".repeat(100), file, line: j + 1, col: 1 })), crumbs: Array.from({ length: 30 }, () => ({ ago: 1, kind: "click", label: "x".repeat(100) })) });
    const span = (i: number) => ({ traceId: "a".repeat(32), spanId: (i + 1).toString(16).padStart(16, "0"), name: "GET /x", kind: "client", start: i, ms: 1, status: "ok" });
    const b = { ...base(), errors: Array.from({ length: 20 }, (_, i) => err(i)), spans: Array.from({ length: 60 }, (_, i) => span(i)), vitals: [{ name: "LCP", value: 1, route: "/" }] };
    const whole = JSON.stringify(b).length;
    expect(whole).toBeGreaterThan(700_000);
    let chars = 0;
    const real = JSON.stringify;
    const spy = vi.spyOn(JSON, "stringify").mockImplementation((...a: Parameters<typeof JSON.stringify>) => {
      const s = real(...a);
      chars += s?.length ?? 0;
      return s;
    });
    try {
      const fit = fitBatch(b, 60_000)!;
      expect(utf8Length(fit.json)).toBeLessThanOrEqual(60_000);
      const sent = JSON.parse(fit.json) as { errors: { ts: number; crumbs?: unknown }[]; spans?: unknown[]; vitals?: unknown[] };
      // spans, then page speed, then crumbs, then the oldest errors went
      expect(sent.spans).toBeUndefined();
      expect(sent.vitals).toBeUndefined();
      expect(sent.errors.every((e) => !e.crumbs)).toBe(true);
      expect(sent.errors[sent.errors.length - 1].ts).toBe(19);
      expect(fit.dropped).toBe(60 + 1 + (20 - sent.errors.length));
    } finally {
      spy.mockRestore();
    }
    // serialised about twice (each record, each error again without crumbs) instead of once per record left out
    expect(chars).toBeLessThan(whole * 3);
  });
});

describe("page-speed arithmetic (TELEMETRY.md Monitor: page speed with its cause)", () => {
  it("LCP parts add up to LCP: ttfb, loadDelay, loadTime, renderDelay; a text element has no load parts", () => {
    const nav = { responseStart: 200, activationStart: 0 };
    expect(lcpParts(1200, nav, { startTime: 300, requestStart: 350, responseEnd: 900 })).toEqual({ ttfb: 200, loadDelay: 150, loadTime: 550, renderDelay: 300 });
    expect(lcpParts(1000, nav)).toEqual({ ttfb: 200, loadDelay: 0, loadTime: 0, renderDelay: 800 });
    // a prerendered page counts from activation
    expect(lcpParts(1500, { responseStart: 100, activationStart: 1000 })).toEqual({ ttfb: 0, loadDelay: 0, loadTime: 0, renderDelay: 500 });
  });

  it("LCP parts add up to LCP when the image painted before its last byte (the response end is held at LCP)", () => {
    const sum = (p: Record<string, number>) => Object.values(p).reduce((a, b) => a + b, 0);
    const p = lcpParts(1000, { responseStart: 200, activationStart: 0 }, { startTime: 300, requestStart: 300, responseEnd: 2000 });
    expect(p).toEqual({ ttfb: 200, loadDelay: 100, loadTime: 700, renderDelay: 0 });
    expect(sum(p)).toBe(1000);
    // a request that (by its timing entry) starts after the paint: every part stays at or under LCP, none negative
    const q = lcpParts(500, { responseStart: 100 }, { startTime: 800, responseEnd: 900 });
    expect(sum(q)).toBe(500);
    expect(Object.values(q).every((x) => x >= 0)).toBe(true);
  });

  it("CLS: shifts after input are ignored; windows break at a 1 s gap or 5 s length; the largest window counts", () => {
    const c = new ClsWindows();
    const node = { nodeType: 1 };
    c.add({ startTime: 0, value: 0.1 });
    c.add({ startTime: 500, value: 0.1, hadRecentInput: true });
    c.add({ startTime: 900, value: 0.1 });
    c.add({ startTime: 1800, value: 0.15, sources: [{ node: { nodeType: 3 } }, { node }] }); // 900 ms gap: same window
    expect(c.value).toBeCloseTo(0.35, 10);
    c.add({ startTime: 5200, value: 0.05 }); // past 5 s from the first: a new window
    expect(c.value).toBeCloseTo(0.35, 10);
    expect(c.node()).toBe(node); // the element of the largest shift of the largest window
    c.add({ startTime: 9000, value: 0.2 });
    c.add({ startTime: 9500, value: 0.2 });
    expect(c.value).toBeCloseTo(0.4, 10);
  });

  it("INP: the longest event per interaction; with n interactions the (n / 50)th longest of the 10 kept", () => {
    const t = new InpTracker();
    // 120 interactions (ids step 7, as Chrome counts), durations 1..120 ms, each with a short second event
    for (let i = 1; i <= 120; i++) {
      t.add({ startTime: i * 100, duration: i, interactionId: i * 7, processingStart: i * 100 + 1, processingEnd: i * 100 + 2 });
      t.add({ startTime: i * 100, duration: 1, interactionId: i * 7 });
    }
    expect(t.longest.length).toBe(10);
    expect(t.longest[0].latency).toBe(120);
    expect(t.total()).toBe(120);
    expect(t.pick()?.latency).toBe(118); // floor(120 / 50) = 2: the third longest
    expect(t.pick(30)?.latency).toBe(120); // the browser's own count
    expect(t.pick(1000)?.latency).toBe(111); // past the kept ones: the last kept
    expect(inpPick([], 5)).toBeUndefined();
    t.reset();
    expect(t.pick()).toBeUndefined();
    t.add({ startTime: 0, duration: 64, interactionId: 9_000 });
    expect(t.pick()?.latency).toBe(64);
  });

  it("INP parts: input delay, processing (first start to last end of the frame's handlers), presentation", () => {
    const parts = inpParts({ id: 1, latency: 120, entries: [{ startTime: 100, duration: 120, processingStart: 130, processingEnd: 160 }, { startTime: 100, duration: 112, processingStart: 160, processingEnd: 180 }] });
    expect(parts).toEqual({ inputDelay: 30, processing: 50, presentation: 40 });
  });

  it("long frames: the three longest scripts, file without query, function name", () => {
    const s = topScripts([
      { startTime: 0, duration: 300, scripts: [{ duration: 40, sourceURL: "https://shop.example/a.js?v=1", sourceFunctionName: "a" }, { duration: 150, sourceURL: "https://shop.example/b.js", sourceFunctionName: "" }] },
      { startTime: 400, duration: 250, scripts: [{ duration: 90, sourceURL: "", sourceFunctionName: "onClick" }, { duration: 10, sourceURL: "https://shop.example/c.js" }, { duration: 200 }] },
    ]);
    expect(s).toEqual([{ file: "https://shop.example/b.js", ms: 150 }, { fn: "onClick", ms: 90 }, { file: "https://shop.example/a.js", fn: "a", ms: 40 }]);
  });

  it("device: from the viewport width and a coarse pointer", () => {
    expect(deviceOf(375, true)).toBe("mobile");
    expect(deviceOf(700, false)).toBe("mobile");
    expect(deviceOf(800, true)).toBe("tablet");
    expect(deviceOf(800, false)).toBe("desktop");
    expect(deviceOf(1440, true)).toBe("desktop");
    expect(deviceOf(undefined, true)).toBe("mobile");
    expect(deviceOf(undefined, false)).toBe("desktop");
  });
});
