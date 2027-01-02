// Every item a Sentry SDK sends, read and mapped to the platform's records (src/platform/sentry-items.ts): envelopes
// framed as sentry-javascript and sentry-python frame them, each item kind with the payloads those SDKs write, what is
// never kept, the limits, and hostile input with a time bound.
import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { filePath, inflate, SENTRY_MAX_DECODED, SENTRY_MAX_EVENT, SENTRY_MAX_HEADER, SENTRY_MAX_ITEMS } from "../src/sentry.js";
import { LIMITS, sidDigest, type PBatch } from "../src/platform/model.js";
import { readItems, sentryRateLimitHeader, sentryToBatch } from "../src/platform/sentry-items.js";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const S = NOW / 1000;
const EVENT_ID = "9ec79c33ec9942ab8353589fcb2e04dc";
const TRACE = "771a43a4192642f0b136d5159a501700";
const ROOT = "a1b2c3d4e5f60718";
const CHILD = "0f1e2d3c4b5a6978";
const enc = new TextEncoder();
const dec = new TextDecoder();

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

type Item = [Record<string, unknown>, Uint8Array | Record<string, unknown> | string];
const bytesOf = (p: Item[1]): Uint8Array => (p instanceof Uint8Array ? p : enc.encode(typeof p === "string" ? p : JSON.stringify(p)));

/**
 * As sentry-javascript writes an envelope (packages/core/src/utils/envelope.ts): the header, then per item "\n", its
 * header and its payload; a JSON payload has no `length`, a binary one does; no line break at the end.
 */
function jsEnvelope(header: Record<string, unknown>, items: Item[]): Uint8Array {
  const parts: Uint8Array[] = [enc.encode(JSON.stringify(header))];
  for (const [h, p] of items) {
    const bytes = bytesOf(p);
    const head = p instanceof Uint8Array ? { ...h, length: bytes.byteLength } : h;
    parts.push(enc.encode(`\n${JSON.stringify(head)}\n`), bytes);
  }
  return concat(parts);
}

/** As sentry-python writes one (sentry_sdk/envelope.py): every item header with `length`, a line break after every payload. */
function pyEnvelope(header: Record<string, unknown>, items: Item[]): Uint8Array {
  const parts: Uint8Array[] = [enc.encode(`${JSON.stringify(header)}\n`)];
  for (const [h, p] of items) {
    const bytes = bytesOf(p);
    parts.push(enc.encode(`${JSON.stringify({ ...h, length: bytes.byteLength })}\n`), bytes, enc.encode("\n"));
  }
  return concat(parts);
}

const map = (bytes: Uint8Array) => {
  const env = readItems(bytes);
  expect(env).not.toBeNull();
  return sentryToBatch(env!, NOW);
};

/** Every string in a batch, for "never kept" checks. */
const text = (b: unknown): string => JSON.stringify(b);

const jsHeader = { event_id: EVENT_ID, sent_at: "2026-12-05T12:00:00.000Z", sdk: { name: "sentry.javascript.browser", version: "11.23.0" }, dsn: "https://gc_0123456789abcdefghijkl@genclass.dev/1", trace: { trace_id: TRACE, public_key: "gc_0123456789abcdefghijkl", release: "shop@2.4.1", environment: "production", sample_rate: "1", sampled: "true", transaction: "/cart/:id" } };

/** An uncaught error in a shop's page as sentry-javascript 11 reports it, with what must never be kept. */
function jsError(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: EVENT_ID,
    timestamp: S - 0.5,
    platform: "javascript",
    level: "error",
    environment: "production",
    release: "shop@2.4.1",
    sdk: { name: "sentry.javascript.browser", version: "11.23.0", integrations: ["InboundFilters", "BrowserTracing"], packages: [{ name: "npm:@sentry/browser", version: "11.23.0" }] },
    exception: {
      values: [
        {
          type: "TypeError",
          value: "Cannot read properties of undefined (reading 'id')",
          mechanism: { type: "auto.browser.global_handlers.onerror", handled: false },
          stacktrace: {
            frames: [
              { filename: "https://shop.example.com/assets/vendor-1a2b3c4d.js", abs_path: "https://shop.example.com/assets/vendor-1a2b3c4d.js", function: "dispatch", lineno: 1, colno: 5000, in_app: false },
              {
                filename: "https://shop.example.com/assets/index-4f3a2b1c.js",
                abs_path: "https://shop.example.com/assets/index-4f3a2b1c.js",
                function: "renderCart",
                lineno: 1,
                colno: 2000,
                in_app: true,
                pre_context: ["SECRET PRE LINE"],
                context_line: "SECRET SOURCE LINE",
                post_context: ["SECRET POST LINE"],
                vars: { token: "SECRETVAR" },
              },
            ],
          },
        },
      ],
    },
    transaction: "/cart/:id",
    request: { url: "https://shop.example.com/cart/8812?coupon=SECRETCOUPON", headers: { "User-Agent": "Mozilla/5.0 SECRETUA", Cookie: "sid=SECRETCOOKIE" } },
    user: { id: "user-17", email: "jo@example.com", ip_address: "203.0.113.7" },
    contexts: { trace: { trace_id: TRACE, span_id: CHILD }, browser: { name: "Chrome", version: "131" }, os: { name: "macOS" } },
    tags: { plan: "SECRETTAG" },
    extra: { note: "SECRET EXTRA" },
    breadcrumbs: {
      values: [
        { timestamp: S - 7200, category: "navigation", data: { from: "/", to: "/very-old" } },
        { timestamp: S - 30, category: "navigation", data: { from: "/", to: "/cart/8812?coupon=SECRETCOUPON" } },
        { timestamp: S - 10, category: "ui.click", message: 'body > div#root > button.checkout[data-testid="pay"][aria-label="Pay SECRETNAME"]' },
        { timestamp: S - 8, category: "ui.input", message: "body > form > input#email" },
        { timestamp: S - 5, category: "fetch", type: "http", data: { method: "POST", url: "https://api.example.com/v1/orders/771?token=SECRETTOKEN", status_code: 500, request_body_size: 120 } },
        { timestamp: S - 2, category: "console", level: "warning", message: "SECRET console text", data: { arguments: ["SECRET arg"], logger: "console" } },
        { timestamp: S - 1, category: "sentry.event", message: "SECRET previous event", event_id: "0".repeat(32) },
      ],
    },
    debug_meta: {
      images: [
        { type: "sourcemap", code_file: "https://cdn.example.com/other.js", debug_id: "11111111-2222-4333-8444-555555555555" },
        { type: "sourcemap", code_file: "https://shop.example.com/assets/index-4f3a2b1c.js", debug_id: "A1B2C3D4-0000-4000-8000-123456789ABC" },
        { type: "macho", code_file: "/usr/lib/libSystem.dylib", debug_id: "22222222-2222-4333-8444-555555555555" },
      ],
    },
    fingerprint: ["{{ default }}"],
    ...over,
  };
}

/** An error in a desktop app as sentry-python reports it: a chain (the cause first), absolute paths, variables, source lines. */
function pyError(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: EVENT_ID,
    timestamp: "2026-12-05T11:59:58.120000Z",
    platform: "python",
    level: "error",
    server_name: "Marcos-MacBook-Pro.local",
    release: "diario@0.3.1",
    environment: "production",
    sdk: { name: "sentry.python", version: "3.0.2" },
    user: { id: "user-17", email: "marco@example.com", ip_address: "203.0.113.7" },
    request: { url: "https://mail.example.com/inbox/42?token=SECRETTOKEN", headers: { Cookie: "session=SECRETCOOKIE" } },
    extra: { note_text: "SECRET NOTE TEXT" },
    tags: { plan: "SECRETTAG" },
    modules: { pyside6: "6.8.0" },
    exception: {
      values: [
        { type: "KeyError", value: "'summary'", mechanism: { type: "chained", handled: false }, stacktrace: { frames: [{ filename: "diario/ai/client.py", abs_path: "/Users/marco/dev/diario/diario/ai/client.py", function: "parse", module: "diario.ai.client", lineno: 88, in_app: true, vars: { reply: "SECRET MODEL REPLY" } }] } },
        {
          type: "RuntimeError",
          value: "could not summarize /Users/marco/Notes/taxes.md for marco@example.com via https://api.example.com/v1/chat?key=SECRETKEY",
          mechanism: { type: "excepthook", handled: false },
          stacktrace: {
            frames: [
              { filename: "PySide6/QtCore.py", abs_path: "/Users/marco/dev/diario/.venv/lib/python3.12/site-packages/PySide6/QtCore.py", function: "exec", module: "PySide6.QtCore", lineno: 12, in_app: false },
              { filename: "diario/ui/bubble.py", abs_path: "/Users/marco/dev/diario/diario/ui/bubble.py", function: "on_click", lineno: 41, in_app: true, context_line: "SECRET SOURCE LINE", pre_context: ["SECRET PRE"], post_context: ["SECRET POST"], vars: { email_body: "SECRET EMAIL BODY" } },
              { filename: null, module: "diario.ai.summarize", abs_path: "/Users/marco/dev/diario/diario/ai/summarize.py", function: "summarize", lineno: 17, in_app: true, vars: { api_key: "SECRETKEY" } },
            ],
          },
        },
      ],
    },
    breadcrumbs: { values: [{ type: "log", category: "diario.ai", level: "warning", message: "SECRET log line", timestamp: "2026-12-05T11:59:57.000000Z" }, { type: "http", category: "httplib", data: { url: "https://api.example.com/v1/chat", method: "POST", status_code: 503, "http.query": "key=SECRETKEY" }, timestamp: "2026-12-05T11:59:57.500000Z" }] },
    ...over,
  };
}

describe("sentry items: framing (develop.sentry.dev envelopes)", () => {
  it("reads an envelope framed as sentry-javascript frames it: no length on JSON payloads, a length on binary ones, no final line break", () => {
    const binary = new Uint8Array([0x7b, 0x0a, 0x0a, 0x00, 0xff, 0x0a, 0x7d]);
    const env = readItems(jsEnvelope(jsHeader, [[{ type: "event" }, jsError()], [{ type: "attachment", filename: "log.bin" }, binary], [{ type: "client_report" }, { timestamp: S, discarded_events: [] }]]))!;
    expect(env.header).toEqual(jsHeader);
    expect(env.items.map((i) => i.type)).toEqual(["event", "attachment", "client_report"]);
    expect(JSON.parse(dec.decode(env.items[0]!.payload))).toEqual(jsError());
    expect([...env.items[1]!.payload]).toEqual([...binary]);
    expect(env.items[1]!.headers).toEqual({ type: "attachment", filename: "log.bin", length: 7 });
    expect(env.truncated).toBe(false);
  });

  it("reads an envelope framed as sentry-python frames it (a length on every item, a line break after every payload), also after gzip as it sends it", async () => {
    const bytes = pyEnvelope({ event_id: EVENT_ID, sdk: { name: "sentry.python", version: "3.0.2" } }, [
      [{ type: "event", content_type: "application/json" }, pyError()],
      [{ type: "session" }, { sid: "x", init: true, status: "ok", started: "2026-12-05T11:59:00Z", attrs: { release: "diario@0.3.1" } }],
    ]);
    expect(bytes[bytes.length - 1]).toBe(10);
    const decoded = await inflate(gzipSync(bytes), "gzip", SENTRY_MAX_DECODED);
    const env = readItems(decoded as Uint8Array)!;
    expect(env.items.map((i) => [i.type, i.headers.length])).toEqual([
      ["event", enc.encode(JSON.stringify(pyError())).byteLength],
      ["session", expect.any(Number)],
    ]);
    const { batch } = sentryToBatch(env, NOW);
    expect([batch.errors.length, batch.sessions.length]).toEqual([1, 1]);
  });

  it("an envelope of only a header is valid, with or without the line break and empty lines after it", () => {
    for (const s of ["{}", "{}\n", "{}\n\n\n", '{"event_id":"9ec79c33ec9942ab8353589fcb2e04dc"}\n']) {
      const env = readItems(enc.encode(s))!;
      expect(env.items, s).toEqual([]);
      expect(env.truncated).toBe(false);
    }
  });

  it("a length of 0 is an empty payload, a payload with a length may hold line breaks, and the last item may end the body with no payload", () => {
    const env = readItems(enc.encode('{}\n{"type":"a","length":0}\n\n{"type":"b","length":4}\n{\n\n}\n{"type":"c"}\npayload-to-eof'))!;
    expect(env.items.map((i) => [i.type, dec.decode(i.payload)])).toEqual([
      ["a", ""],
      ["b", "{\n\n}"],
      ["c", "payload-to-eof"],
    ]);
    const last = readItems(enc.encode('{}\n{"type":"d"}'))!;
    expect(last.items.map((i) => [i.type, i.payload.byteLength])).toEqual([["d", 0]]);
    // empty lines before an item header are passed over, as Relay's reader skips whitespace there
    expect(readItems(enc.encode('{}\n\n\n{"type":"e"}\n{}\n'))!.items.map((i) => i.type)).toEqual(["e"]);
    // a carriage return before a line break belongs to the payload before it
    expect(dec.decode(readItems(enc.encode('{}\n{"type":"f"}\nab\r\n'))!.items[0]!.payload)).toBe("ab\r");
  });

  it("unknown item types are kept as raw bytes for the caller to pass over", () => {
    const env = readItems(enc.encode('{}\n{"type":"made_up_kind","x":1}\nnot json at all\n'))!;
    expect(env.items).toHaveLength(1);
    expect(env.items[0]!.type).toBe("made_up_kind");
    expect(dec.decode(env.items[0]!.payload)).toBe("not json at all");
  });

  it("a malformed envelope is not read at all, as Relay rejects it", () => {
    const bad = [
      "", // an empty body
      "not json\n{}", // a first line that is not JSON
      "[1,2]\n", // nor an object
      "null",
      '{}\n{"type":"event","length":50}\n{"short":1}\n', // the payload ends before its length
      '{}\n{"type":"event","length":2}\n{}x\n', // the byte after a payload of that length is not a line break
      "{}\nnot a header\n{}\n", // an item header that is not JSON
      '{}\n{"length":2}\n{}\n', // an item header with no type
      '{}\n{"type":5}\n{}\n', // a type that is not text
      '{}\n{"type":"event","length":"2"}\n{}\n', // a length that is not a number
      '{}\n{"type":"event","length":-1}\n{}\n',
      '{}\n{"type":"event","length":1.5}\n{}\n',
      '{}\n["type","event"]\n{}\n',
    ];
    for (const s of bad) expect(readItems(enc.encode(s)), JSON.stringify(s)).toBeNull();
    // a length of null is no length
    expect(readItems(enc.encode('{}\n{"type":"event","length":null}\n{}\n'))!.items).toHaveLength(1);
  });

  it("header lines are at most SENTRY_MAX_HEADER bytes and at most SENTRY_MAX_ITEMS items are read", () => {
    const long = JSON.stringify({ pad: "x".repeat(SENTRY_MAX_HEADER) });
    expect(readItems(enc.encode(`${long}\n`))).toBeNull();
    expect(readItems(enc.encode(`{}\n{"type":"event","pad":"${"x".repeat(SENTRY_MAX_HEADER)}"}\n{}\n`))).toBeNull();
    const fits = JSON.stringify({ pad: "x".repeat(SENTRY_MAX_HEADER - 12) });
    expect(fits.length).toBeLessThanOrEqual(SENTRY_MAX_HEADER);
    expect(readItems(enc.encode(fits))).not.toBeNull();
    const session = { sid: "s", init: true, status: "ok", started: "2026-12-05T11:00:00Z" };
    const many = pyEnvelope({}, Array.from({ length: SENTRY_MAX_ITEMS + 5 }, () => [{ type: "session" }, session] as Item));
    const env = readItems(many)!;
    expect(env.items).toHaveLength(SENTRY_MAX_ITEMS);
    expect(env.truncated).toBe(true);
    expect(sentryToBatch(env, NOW).skipped).toEqual({ truncated: 1 });
    // exactly SENTRY_MAX_ITEMS with a final line break is not truncated
    expect(readItems(pyEnvelope({}, Array.from({ length: SENTRY_MAX_ITEMS }, () => [{ type: "session" }, session] as Item)))!.truncated).toBe(false);
  });

  it("payloads are views of the body, never copies", () => {
    const body = jsEnvelope({}, [[{ type: "event" }, jsError()]]);
    const env = readItems(body)!;
    expect(env.items[0]!.payload.buffer).toBe(body.buffer);
  });
});

describe("sentry items: errors and messages", () => {
  it("an uncaught error from sentry-javascript: its type, message, frames with columns, route, trace, crumbs and debug ids", () => {
    const { batch, eventId, skipped } = map(jsEnvelope(jsHeader, [[{ type: "event" }, jsError()]]));
    expect(eventId).toBe(EVENT_ID);
    expect(skipped).toEqual({});
    expect([batch.source, batch.sdk, batch.release, batch.environment, batch.platform]).toEqual(["sentry", "sentry.javascript.browser/11.23.0", "shop@2.4.1", "production", "javascript"]);
    expect(batch.errors).toHaveLength(1);
    const e = batch.errors[0]!;
    expect(e).toEqual({
      type: "TypeError",
      message: "Cannot read properties of undefined (reading 'id')",
      level: "error",
      handled: false,
      frames: [
        { fn: "dispatch", file: filePath("https://shop.example.com/assets/vendor-1a2b3c4d.js"), line: 1, col: 5000 },
        { fn: "renderCart", file: filePath("https://shop.example.com/assets/index-4f3a2b1c.js"), line: 1, col: 2000, app: true },
      ],
      ts: NOW - 500,
      route: "/cart/:id",
      traceId: TRACE,
      spanId: CHILD,
      first: true,
      crumbs: [
        { ago: 29_500, kind: "nav", label: "/cart/:id" },
        { ago: 9_500, kind: "click", label: 'body > div#root > button.checkout[data-testid="pay"]' },
        { ago: 7_500, kind: "input", label: "body > form > input#email" },
        { ago: 4_500, kind: "request", label: "POST /v1/orders/:id", status: 500 },
        { ago: 1_500, kind: "log", label: "warning" },
        { ago: 500, kind: "other", label: "sentry.event" },
      ],
      debugIds: { [filePath("https://shop.example.com/assets/index-4f3a2b1c.js")!]: "a1b2c3d4-0000-4000-8000-123456789abc", [filePath("https://cdn.example.com/other.js")!]: "11111111-2222-4333-8444-555555555555" },
    });
    expect(e.frames[1]!.file).toBe("assets/index-4f3a2b1c.js");
    // never kept: source lines, variables, the user, the request's query, headers and cookies, tags, extra, the old crumb
    for (const s of ["SECRET", "203.0.113.7", "jo@example.com", "user-17", "Mozilla", "abs_path", "very-old", "dylib", "8812"]) expect(text(batch), s).not.toContain(s);
  });

  it("an error from sentry-python: the last exception of the chain, frames by filename or else module, never abs_path, the message scrubbed", () => {
    const { batch } = map(pyEnvelope({ event_id: EVENT_ID, sdk: { name: "sentry.python", version: "3.0.2" } }, [[{ type: "event" }, pyError()]]));
    const e = batch.errors[0]!;
    expect(e.type).toBe("RuntimeError");
    expect(e.handled).toBe(false);
    expect(e.ts).toBe(Date.UTC(2026, 11, 5, 11, 59, 58, 120));
    expect(e.frames).toEqual([
      { fn: "exec", file: "PySide6/QtCore.py", line: 12 },
      { fn: "on_click", file: "diario/ui/bubble.py", line: 41, app: true },
      { fn: "summarize", file: "diario.ai.summarize", line: 17, app: true },
    ]);
    expect(e.message).toBe("could not summarize ~/Notes/taxes.md for <email> via <url>");
    expect(e.route).toBe("/inbox/:id");
    expect(e.crumbs).toEqual([
      { ago: 1_120, kind: "log", label: "warning" },
      { ago: 620, kind: "request", label: "POST /v1/chat", status: 503 },
    ]);
    expect([batch.platform, batch.sdk, batch.release]).toEqual(["python", "sentry.python/3.0.2", "diario@0.3.1"]);
    for (const s of ["SECRET", "marco", "203.0.113.7", "Marcos-MacBook", "pyside6", "/Users/"]) expect(text(batch), s).not.toContain(s);
  });

  it("a message event is type Message with its formatted text and its level; a thread's stack stands in for an exception's", () => {
    const { batch } = map(
      pyEnvelope({}, [
        [
          { type: "event" },
          {
            event_id: EVENT_ID,
            level: "warning",
            logentry: { message: "Payment %s failed for %s", params: ["42", "SECRET@example.com"], formatted: "Payment 42 failed for jo@example.com" },
            threads: { values: [{ id: 1, current: false, stacktrace: { frames: [{ function: "idle", filename: "x.py", lineno: 1 }] } }, { id: 2, current: true, stacktrace: { frames: [{ function: "charge", filename: "shop/pay.py", lineno: 9, in_app: true, vars: { card: "SECRETCARD" } }] } }] },
          },
        ],
        [{ type: "event" }, { message: "plain message", level: "info" }],
        [{ type: "event" }, { message: { formatted: "formatted message" } }],
      ]),
    );
    expect(batch.errors.map((e) => [e.type, e.message, e.level, e.frames])).toEqual([
      ["Message", "Payment 42 failed for <email>", "warning", [{ fn: "charge", file: "shop/pay.py", line: 9, app: true }]],
      ["Message", "plain message", "info", []],
      // no level: "error", as Relay sets it on every event but a transaction (review, 2026-12-05: was "info")
      ["Message", "formatted message", "error", []],
    ]);
    expect(text(batch)).not.toContain("SECRET");
  });

  it("a log message keeps the text before its values were filled in, to group it by; nothing else has one", () => {
    const { batch } = map(
      pyEnvelope({}, [
        [{ type: "event" }, { logentry: { message: "User %s not found", params: ["bob"], formatted: "User bob not found" } }],
        [{ type: "event" }, { message: { message: "Disk %s of ops@example.com full", formatted: "Disk 3 full" } }],
        // the same text twice, a text alone, and an exception that was logged with a message
        [{ type: "event" }, { logentry: { message: "queue is full", formatted: "queue is full" } }],
        [{ type: "event" }, { message: "plain message" }],
        [{ type: "event" }, { logentry: { message: "job %s", formatted: "job 3" }, exception: { values: [{ type: "ValueError", value: "bad row" }] } }],
      ]),
    );
    expect(batch.errors.map((e) => [e.message, e.template])).toEqual([
      ["User bob not found", "User %s not found"],
      ["Disk 3 full", "Disk %s of <email> full"],
      ["queue is full", undefined],
      ["plain message", undefined],
      ["bad row", undefined],
    ]);
  });

  it("an event that names no level is an error, a message as much as an exception (Relay's default)", () => {
    const { batch } = map(
      jsEnvelope({}, [
        [{ type: "event" }, { message: "hello" }],
        [{ type: "event" }, { logentry: { formatted: "queue is full" } }],
        [{ type: "event" }, { exception: { values: [{ type: "E", value: "v" }] } }],
        [{ type: "event" }, { message: "said so", level: "debug" }],
      ]),
    );
    expect(batch.errors.map((e) => [e.type, e.level])).toEqual([
      ["Message", "error"],
      ["Message", "error"],
      ["E", "error"],
      ["Message", "debug"],
    ]);
  });

  it("a frame whose filename is empty or not text is placed by its module", () => {
    const frames = [
      { filename: "", module: "app.billing", function: "charge", lineno: 3 },
      { filename: 7, module: "app.cart", function: "total", lineno: 4 },
      { filename: "   ", module: "app.orders", lineno: 5 },
      { filename: "app/views.py", module: "app.views", function: "view", lineno: 6 },
    ];
    const { batch } = map(jsEnvelope({}, [[{ type: "event" }, { exception: { values: [{ type: "E", value: "v", stacktrace: { frames } }] } }]]));
    expect(batch.errors[0]!.frames).toEqual([
      { fn: "charge", file: "app.billing", line: 3 },
      { fn: "total", file: "app.cart", line: 4 },
      { file: "app.orders", line: 5 },
      { fn: "view", file: "app/views.py", line: 6 },
    ]);
  });

  it("a fingerprint of only Sentry's default, written with or without spaces, is not kept", () => {
    const { batch } = map(
      jsEnvelope({}, [
        [{ type: "event" }, { message: "a", fingerprint: ["{{default}}"] }],
        [{ type: "event" }, { message: "b", fingerprint: ["{{ default }}", "{{default}}"] }],
        [{ type: "event" }, { message: "c", fingerprint: ["{{default}}", "checkout"] }],
      ]),
    );
    expect(batch.errors.map((e) => e.fingerprint)).toEqual([undefined, undefined, ["{{default}}", "checkout"]]);
  });

  it("a fingerprint the app set is kept, Sentry's default one is not; a method before a transaction's path is left out of the route", () => {
    const { batch } = map(
      jsEnvelope({}, [
        [{ type: "event" }, jsError({ fingerprint: ["checkout", "{{ default }}"], transaction: "POST /api/orders/123" })],
        [{ type: "event" }, jsError({ fingerprint: ["{{ default }}"], transaction: "myapp.views.checkout", request: { url: "http://localhost:8000/api/cart/99?x=1" } })],
        [{ type: "event" }, jsError({ fingerprint: [], transaction: undefined, request: undefined })],
      ]),
    );
    expect(batch.errors.map((e) => [e.fingerprint, e.route])).toEqual([
      [["checkout", "{{ default }}"], "/api/orders/:id"],
      [undefined, "/api/cart/:id"],
      [undefined, undefined],
    ]);
  });

  it("an event item with a type that is neither an error nor a transaction is skipped; one with neither exception nor message is dropped", () => {
    const { batch, skipped } = map(jsEnvelope({}, [[{ type: "event" }, { type: "csp", message: "x" }], [{ type: "event" }, { level: "error" }], [{ type: "event" }, "not json"]]));
    expect(skipped).toEqual({ event: 1 });
    expect(batch.errors).toEqual([]);
    expect(batch.dropped).toEqual({ errors: 2 });
  });

  it("the event id is the envelope header's, else the first event's, as 32 lower-case hex", () => {
    const dashed = "9EC79C33-EC99-42AB-8353-589FCB2E04DC";
    expect(map(jsEnvelope({ event_id: dashed }, [[{ type: "event" }, jsError({ event_id: "1".repeat(32) })]])).eventId).toBe(EVENT_ID);
    expect(map(jsEnvelope({}, [[{ type: "event" }, jsError({ event_id: dashed })]])).eventId).toBe(EVENT_ID);
    expect(map(jsEnvelope({ event_id: "nope" }, [[{ type: "session" }, { init: true, status: "ok" }]])).eventId).toBeNull();
  });
});

describe("sentry items: transactions and spans", () => {
  /** A page load as sentry-javascript 11 sends it, with child spans and page-speed measurements. */
  const pageload = (over: Record<string, unknown> = {}) => ({
    type: "transaction",
    event_id: EVENT_ID,
    platform: "javascript",
    release: "shop@2.4.1",
    environment: "production",
    transaction: "/products/:id",
    transaction_info: { source: "route" },
    start_timestamp: S - 3,
    timestamp: S - 1,
    contexts: {
      trace: { trace_id: TRACE, span_id: ROOT, op: "pageload", status: "ok", origin: "auto.pageload.browser", data: { "sentry.op": "pageload", "lcp.element": "body > main > img.hero", "lcp.url": "https://cdn.example.com/img/hero.jpg?sig=SECRETSIG", "cls.source.1": "body > div.banner" } },
    },
    request: { url: "https://shop.example.com/products/123?ref=SECRETREF", headers: { "User-Agent": "SECRETUA" } },
    user: { email: "jo@example.com", ip_address: "203.0.113.7" },
    spans: [
      {
        span_id: CHILD,
        parent_span_id: ROOT,
        trace_id: TRACE,
        op: "http.client",
        description: "GET https://api.example.com/v1/products/123?token=SECRETTOKEN",
        start_timestamp: S - 2.9,
        timestamp: S - 2.5,
        status: "ok",
        data: { "http.method": "GET", url: "https://api.example.com/v1/products/123?token=SECRETTOKEN", "http.query": "token=SECRETTOKEN", "http.response.status_code": 200, "server.address": "api.example.com", type: "fetch", "http.request.header.authorization": "Bearer SECRETBEARER" },
      },
      { span_id: "1111111111111111", parent_span_id: ROOT, trace_id: TRACE, op: "resource.script", description: "https://shop.example.com/assets/index-4f3a2b1c.js?v=SECRETV", start_timestamp: S - 2.95, timestamp: S - 2.7, data: { "http.response_content_length": 48213 } },
      { span_id: "2222222222222222", parent_span_id: ROOT, trace_id: TRACE, op: "ui.long-task", description: "Main UI thread blocked", start_timestamp: S - 2.2, timestamp: S - 2.0 },
    ],
    measurements: { lcp: { value: 2400, unit: "millisecond" }, fcp: { value: 900, unit: "millisecond" }, cls: { value: 0.03, unit: "" }, ttfb: { value: 0.2, unit: "second" }, fp: { value: 800, unit: "millisecond" } },
    ...over,
  });

  it("a page load: the root span on its route, child spans by kind and op, http spans by method and path, and page-speed vitals", () => {
    const { batch, eventId } = map(jsEnvelope({ event_id: EVENT_ID, sdk: { name: "sentry.javascript.browser", version: "11.23.0" } }, [[{ type: "transaction" }, pageload()]]));
    expect(eventId).toBe(EVENT_ID);
    expect(batch.spans).toEqual([
      { traceId: TRACE, spanId: ROOT, name: "/products/:id", kind: "browser", op: "pageload", start: (S - 3) * 1000, ms: 2000, status: "ok", attrs: { route: "/products/:id" } },
      { traceId: TRACE, spanId: CHILD, parentId: ROOT, name: "GET /v1/products/:id", kind: "client", op: "http", start: (S - 2.9) * 1000, ms: expect.closeTo(400, 3), status: "ok", attrs: { method: "GET", status: 200, host: "api.example.com", route: "/v1/products/:id" } },
      { traceId: TRACE, spanId: "1111111111111111", parentId: ROOT, name: "/assets/index-4f3a2b1c.js", kind: "internal", op: "resource", start: (S - 2.95) * 1000, ms: expect.closeTo(250, 3), status: "ok", attrs: { bytes: 48213 } },
      { traceId: TRACE, spanId: "2222222222222222", parentId: ROOT, name: "Main UI thread blocked", kind: "internal", op: "ui", start: (S - 2.2) * 1000, ms: expect.closeTo(200, 3), status: "ok" },
    ]);
    expect(batch.vitals).toEqual([
      { name: "LCP", value: 2400, route: "/products/:id", ts: (S - 1) * 1000, target: "body > main > img.hero", file: filePath("https://cdn.example.com/img/hero.jpg") },
      { name: "FCP", value: 900, route: "/products/:id", ts: (S - 1) * 1000 },
      { name: "CLS", value: 0.03, route: "/products/:id", ts: (S - 1) * 1000, target: "body > div.banner" },
      { name: "TTFB", value: 200, route: "/products/:id", ts: (S - 1) * 1000 },
    ]);
    expect(batch.errors).toEqual([]);
    for (const s of ["SECRET", "jo@example.com", "203.0.113.7", "123"]) expect(text(batch), s).not.toContain(s);
  });

  it("a page load named by its address keeps the path with its ids taken out", () => {
    const { batch } = map(jsEnvelope({}, [[{ type: "transaction" }, pageload({ transaction: "/reset-password/8f3a9b2c4d5e6f7a8b9c0d1e", transaction_info: { source: "url" } })]]));
    expect(batch.spans[0]!.name).toBe("/reset-password/:id");
    expect(batch.vitals[0]!.route).toBe("/reset-password/:id");
  });

  it("a server transaction from sentry-python: the root named by method and route template, database statements without literals, failures", () => {
    const tx = {
      type: "transaction",
      event_id: EVENT_ID,
      platform: "python",
      release: "api@1.4.2",
      environment: "production",
      server_name: "web-7.SECRETHOST",
      transaction: "/api/orders/{order_id}",
      transaction_info: { source: "route" },
      start_timestamp: "2026-12-05T11:59:59.000000Z",
      timestamp: "2026-12-05T11:59:59.450000Z",
      contexts: { trace: { trace_id: TRACE, span_id: ROOT, parent_span_id: "b7ad6b7169203331", op: "http.server", status: "internal_error", data: { "thread.id": "1", "thread.name": "MainThread" } }, response: { status_code: 500 } },
      request: { method: "POST", url: "http://api.internal:8000/api/orders/42", query_string: "token=SECRETTOKEN", headers: { Authorization: "Bearer SECRETBEARER" }, data: { card: "SECRETCARD" }, cookies: { sid: "SECRETCOOKIE" } },
      spans: [
        { span_id: "3333333333333333", parent_span_id: ROOT, trace_id: TRACE, op: "db", description: "SELECT * FROM orders WHERE id = 42 AND email = 'jo@example.com'", start_timestamp: S - 0.9, timestamp: S - 0.8, data: { "db.system": "postgresql", "db.name": "shop", "db.params": ["SECRETPARAM"] } },
        { span_id: "4444444444444444", parent_span_id: ROOT, trace_id: TRACE, op: "db.redis", description: "GET 'session:SECRETSESSION'", start_timestamp: S - 0.8, timestamp: S - 0.79, data: { "db.system": "redis", "db.operation": "GET" } },
        { span_id: "5555555555555555", parent_span_id: ROOT, trace_id: TRACE, op: "http.client", description: "POST https://payments.example.com/v1/charges", start_timestamp: S - 0.7, timestamp: S - 0.6, status: "failed_precondition", data: { "http.method": "POST", url: "https://payments.example.com/v1/charges", "http.response.status_code": 402, "http.query": "key=SECRETKEY" } },
        { span_id: "6666666666666666", parent_span_id: ROOT, trace_id: TRACE, op: "cache.get", description: "user:42", start_timestamp: S - 0.6, timestamp: S - 0.59, data: { "cache.hit": false, "cache.key": ["user:42"] } },
        { span_id: "7777777777777777", parent_span_id: ROOT, trace_id: TRACE, op: "queue.submit.celery", description: "app.tasks.send_receipt", start_timestamp: S - 0.5, timestamp: S - 0.49 },
        { span_id: "8888888888888888", parent_span_id: ROOT, trace_id: TRACE, op: "middleware.django", description: "django.middleware.csrf.CsrfViewMiddleware", start_timestamp: S - 1, timestamp: S - 0.99, status: "cancelled" },
      ],
    };
    const { batch } = map(pyEnvelope({ event_id: EVENT_ID, sdk: { name: "sentry.python", version: "3.0.2" }, trace: { trace_id: TRACE, release: "ignored@0", environment: "ignored" } }, [[{ type: "transaction" }, tx]]));
    expect(batch.spans.map((s) => [s.name, s.kind, s.op, s.status, s.attrs])).toEqual([
      ["POST /api/orders/{order_id}", "server", "http", "error", { route: "/api/orders/{order_id}", method: "POST", status: 500 }],
      ["SELECT * FROM orders WHERE id = ? AND email = ?", "internal", "db", "ok", { db: "postgresql", "db.name": "shop", "db.query": "SELECT * FROM orders WHERE id = ? AND email = ?" }],
      ["GET ?", "internal", "db", "ok", { db: "redis", "db.op": "GET", "db.query": "GET ?" }],
      ["POST /v1/charges", "client", "http", "error", { method: "POST", status: 402, route: "/v1/charges" }],
      ["cache.get", "internal", "cache", "ok", { cache: "miss" }],
      ["app.tasks.send_receipt", "producer", "queue", "ok", undefined],
      ["django.middleware.csrf.CsrfViewMiddleware", "internal", "middleware", "ok", undefined],
    ]);
    expect(batch.spans[0]!.parentId).toBe("b7ad6b7169203331");
    expect(batch.spans[0]!.ms).toBe(450);
    // the event's own release wins over the envelope header's trace
    expect([batch.release, batch.environment, batch.platform]).toEqual(["api@1.4.2", "production", "python"]);
    for (const s of ["SECRET", "jo@example.com", "api.internal", "orders/42", "= 42", "user:42"]) expect(text(batch), s).not.toContain(s);
  });

  it("span v2 containers (span streaming): typed attributes unwrapped, only the span attributes the model knows, links, and an INP vital", () => {
    const attr = (value: unknown, type = typeof value === "number" ? (Number.isInteger(value) ? "integer" : "double") : typeof value === "boolean" ? "boolean" : "string") => ({ type, value });
    const container = {
      version: 2,
      ingest_settings: { infer_ip: "never", infer_user_agent: "never" },
      items: [
        {
          trace_id: TRACE,
          span_id: ROOT,
          name: "GET /api/users/{id}",
          status: "ok",
          is_segment: true,
          start_timestamp: S - 2,
          end_timestamp: S - 1.75,
          attributes: {
            "sentry.op": attr("http.server"),
            "sentry.release": attr("api@1.4.2"),
            "sentry.environment": attr("staging"),
            "sentry.platform": attr("python"),
            "sentry.sdk.name": attr("sentry.python"),
            "sentry.sdk.version": attr("3.0.2"),
            "sentry.segment.name": attr("GET /api/users/{id}"),
            "http.request.method": attr("GET"),
            "http.route": attr("/api/users/{id}"),
            "http.response.status_code": attr(200),
            "url.full": attr("https://api.example.com/api/users/42?token=SECRETTOKEN"),
            "user.email": attr("jo@example.com"),
            "user.ip_address": attr("203.0.113.7"),
            "client.address": attr("203.0.113.8"),
            "user_agent.original": attr("SECRETUA"),
          },
        },
        {
          trace_id: TRACE,
          span_id: CHILD,
          parent_span_id: ROOT,
          name: "SELECT id, email FROM users WHERE id = %s",
          status: "error",
          is_segment: false,
          start_timestamp: S - 1.9,
          end_timestamp: S - 1.8,
          attributes: { "sentry.op": attr("db"), "db.system.name": attr("postgresql"), "db.namespace": attr("users_db"), "db.response.returned_rows": attr(1), "db.query.parameter.0": attr("SECRETPARAM") },
          links: [{ trace_id: "0af7651916cd43dd8448eb211c80319c", span_id: "b7ad6b7169203331", sampled: true, attributes: { "sentry.link.type": attr("previous_trace") } }],
        },
        {
          trace_id: TRACE,
          span_id: "9999999999999999",
          name: "click",
          status: "ok",
          is_segment: true,
          start_timestamp: S - 1,
          end_timestamp: S - 0.69,
          attributes: { "sentry.op": attr("ui.interaction.click"), "browser.web_vital.inp.value": attr(312.4), "browser.web_vital.inp.target": attr("body > main > button#buy"), "url.path": attr("/checkout/77812") },
        },
      ],
    };
    const { batch } = map(jsEnvelope({ sdk: { name: "sentry.python", version: "3.0.2" }, trace: { trace_id: TRACE, public_key: "k", release: "api@1.4.2" } }, [[{ type: "span", item_count: 3, content_type: "application/vnd.sentry.items.span.v2+json" }, container]]));
    expect(batch.spans).toEqual([
      { traceId: TRACE, spanId: ROOT, name: "GET /api/users/{id}", kind: "server", op: "http", start: (S - 2) * 1000, ms: 250, status: "ok", attrs: { route: "/api/users/{id}", method: "GET", status: 200, host: "api.example.com" } },
      { traceId: TRACE, spanId: CHILD, parentId: ROOT, link: { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" }, name: "SELECT id, email FROM users WHERE id = %s", kind: "internal", op: "db", start: (S - 1.9) * 1000, ms: expect.closeTo(100, 3), status: "error", attrs: { db: "postgresql", "db.name": "users_db", rows: 1, "db.query": "SELECT id, email FROM users WHERE id = %s" } },
      { traceId: TRACE, spanId: "9999999999999999", name: "click", kind: "internal", op: "ui", start: (S - 1) * 1000, ms: expect.closeTo(310, 3), status: "ok", attrs: { route: "/checkout/:id" } },
    ]);
    expect(batch.vitals).toEqual([{ name: "INP", value: 312.4, route: "/checkout/:id", ts: (S - 0.69) * 1000, target: "body > main > button#buy" }]);
    expect([batch.release, batch.environment, batch.platform, batch.sdk]).toEqual(["api@1.4.2", "staging", "python", "sentry.python/3.0.2"]);
    for (const s of ["SECRET", "jo@example.com", "203.0.113"]) expect(text(batch), s).not.toContain(s);
  });

  it("Sentry 11's browser spans: the page load named by its page, and LCP, CLS and INP sent apart with only their trace", () => {
    const attr = (value: unknown) => ({ type: typeof value === "number" ? "double" : "string", value });
    // as @sentry/browser 11.23 sends them in Chromium (bench/sentry/e2e-browser.mjs): the page load's own envelope,
    // then later envelopes whose vital spans name the page load only by its span id and "Pageload"
    const items = (list: unknown[]) => [{ type: "span", item_count: list.length, content_type: "application/vnd.sentry.items.span.v2+json" }, { version: 2, items: list }] as Item;
    const pageloadEnv = items([
      {
        trace_id: TRACE,
        span_id: ROOT,
        name: "Pageload",
        status: "ok",
        is_segment: true,
        start_timestamp: S - 3,
        end_timestamp: S - 1.75,
        attributes: { "sentry.op": attr("pageload"), "sentry.segment.name": attr("Pageload"), "sentry.segment.name.source": attr("url"), "url.path": attr("/checkout/77812"), "url.full": attr("https://shop.example.com/checkout/77812?token=SECRETTOKEN"), "browser.web_vital.ttfb.value": attr(42.5), "browser.web_vital.fcp.value": attr(180) },
      },
    ]);
    const later = items([
      { trace_id: TRACE, span_id: CHILD, parent_span_id: ROOT, name: "Largest contentful paint", status: "ok", is_segment: false, start_timestamp: S - 2.9, end_timestamp: S - 2.9, attributes: { "sentry.op": attr("ui.webvital.lcp"), "sentry.segment.name": attr("Pageload"), "sentry.segment.id": attr(ROOT), "browser.web_vital.lcp.value": attr(812), "browser.web_vital.lcp.element": attr("body > p") } },
      { trace_id: TRACE, span_id: "9999999999999999", parent_span_id: ROOT, name: "Layout shift", status: "ok", is_segment: false, start_timestamp: S - 1, end_timestamp: S - 1, attributes: { "sentry.op": attr("ui.webvital.cls"), "sentry.segment.name": attr("Pageload"), "browser.web_vital.cls.value": attr(0.04) } },
    ]);
    const first = map(jsEnvelope({ sdk: { name: "sentry.javascript.browser", version: "11.23.0" } }, [pageloadEnv])).batch;
    // a span envelope names no platform: the browser SDK's name gives it, so its requests count as a browser's
    expect([first.platform, first.sdk]).toEqual(["javascript", "sentry.javascript.browser/11.23.0"]);
    expect(map(jsEnvelope({ sdk: { name: "sentry.javascript.nextjs", version: "11.23.0" } }, [pageloadEnv])).batch.platform).toBeNull();
    expect(first.spans.map((s) => [s.name, s.kind, s.op, s.attrs?.route])).toEqual([["/checkout/:id", "browser", "pageload", "/checkout/:id"]]);
    expect(first.vitals.map((v) => [v.name, v.route, v.traceId])).toEqual([
      ["FCP", "/checkout/:id", undefined],
      ["TTFB", "/checkout/:id", undefined],
    ]);
    const second = map(jsEnvelope({}, [later])).batch;
    // no page in these spans: each vital carries its trace, which the vitals store turns into the page load's route
    expect(second.vitals).toEqual([
      { name: "LCP", value: 812, route: "", traceId: TRACE, ts: (S - 2.9) * 1000, target: "body > p" },
      { name: "CLS", value: 0.04, route: "", traceId: TRACE, ts: (S - 1) * 1000 },
    ]);
    for (const b of [first, second]) for (const x of ["SECRET", "77812", "?token"]) expect(text(b), x).not.toContain(x);
  });

  it("the older single span item (sentry-javascript's standalone INP span) is read the same way", () => {
    const span = { span_id: CHILD, trace_id: TRACE, op: "ui.interaction.click", description: "body > button.buy", start_timestamp: S - 1, timestamp: S - 0.8, data: { transaction: "/cart/:id", "sentry.op": "ui.interaction.click" }, measurements: { inp: { value: 200, unit: "millisecond" } }, exclusive_time: 200 };
    const { batch } = map(jsEnvelope({}, [[{ type: "span" }, span]]));
    expect(batch.spans.map((s) => [s.spanId, s.name, s.op])).toEqual([[CHILD, "body > button.buy", "ui"]]);
    expect(batch.vitals).toEqual([{ name: "INP", value: 200, route: "/cart/:id", ts: (S - 0.8) * 1000 }]);
  });

  it("a transaction's spans past the limit are counted, not mapped", () => {
    const spans = Array.from({ length: 1200 }, (_, i) => ({ span_id: (i + 1).toString(16).padStart(16, "0"), trace_id: TRACE, op: "function", description: `step ${i}`, start_timestamp: S - 1, timestamp: S - 0.5 }));
    const { batch } = map(jsEnvelope({}, [[{ type: "transaction" }, { ...pageload(), spans }]]));
    expect(batch.spans).toHaveLength(LIMITS.spans);
    expect(batch.dropped.spans).toBe(1201 - LIMITS.spans);
  });
});

describe("sentry items: sessions, check-ins, logs and metrics", () => {
  it("browser sessions: every record keeps a digest of the session's id (not the id) and whether it came after the start (update); releases.ts counts each once", () => {
    const sess = (o: Record<string, unknown>) => [{ type: "session" }, { sid: "fda00e933162466c849962eaa4d04e2a", did: "user-17", started: "2026-12-05T11:00:00.000Z", timestamp: "2026-12-05T11:30:00.000Z", attrs: { release: "shop@2.4.1", environment: "production", user_agent: "SECRETUA", ip_address: "203.0.113.7" }, ...o }] as Item;
    const { batch } = map(
      jsEnvelope({}, [
        sess({ init: true, status: "ok", errors: 0 }),
        sess({ init: false, status: "ok", errors: 1 }),
        sess({ init: false, status: "crashed", errors: 2 }),
        sess({ init: false, status: "exited", errors: 0 }),
        sess({ init: false, status: "abnormal" }),
        sess({ init: true, status: "exited", errors: 3 }),
        sess({ init: false, status: "unhandled" }),
        sess({ init: true, status: "nonsense" }),
      ]),
    );
    const at = Date.UTC(2026, 11, 5, 11, 30);
    const sid = sidDigest("fda00e933162466c849962eaa4d04e2a");
    expect(sid).toMatch(/^[0-9a-f]{32}$/);
    expect(batch.sessions).toEqual([
      { status: "ok", count: 1, ts: at, sid },
      { status: "errored", count: 1, ts: at, sid, update: true },
      { status: "crashed", count: 1, ts: at, sid, update: true },
      { status: "ok", count: 1, ts: at, sid, update: true },
      { status: "abnormal", count: 1, ts: at, sid, update: true },
      { status: "errored", count: 1, ts: at, sid },
      { status: "errored", count: 1, ts: at, sid, update: true },
    ]);
    expect(batch.dropped).toEqual({ sessions: 1 });
    expect(batch.release).toBe("shop@2.4.1");
    for (const s of ["SECRET", "203.0.113.7", "user-17", "fda00e93"]) expect(text(batch), s).not.toContain(s);
  });

  it("session aggregates from a server SDK: counts added up per outcome and day, exited as ok, unhandled as errored", () => {
    const agg = {
      aggregates: [
        { started: "2026-12-05T11:58:00Z", exited: 120, errored: 3, crashed: 1, did: "user-1" },
        { started: "2026-12-05T11:59:00Z", exited: 80, abnormal: 2, unhandled: 1, errored: 0, crashed: -4 },
        { started: "2026-12-04T23:59:00Z", exited: 5 },
        { started: "2026-12-05T11:57:00Z", exited: 1e12 },
      ],
      attrs: { release: "api@1.4.2", environment: "production" },
    };
    const { batch } = map(pyEnvelope({}, [[{ type: "sessions" }, agg]]));
    const at = Date.UTC(2026, 11, 5, 11, 58);
    expect(batch.sessions).toEqual([
      { status: "ok", count: 1_000_000, ts: at },
      { status: "errored", count: 4, ts: at },
      { status: "crashed", count: 1, ts: at },
      { status: "abnormal", count: 2, ts: Date.UTC(2026, 11, 5, 11, 59) },
      { status: "ok", count: 5, ts: Date.UTC(2026, 11, 4, 23, 59) },
    ]);
    expect([batch.release, batch.environment]).toEqual(["api@1.4.2", "production"]);
    expect(batch.dropped).toEqual({});
    // past the hundred read, the rest are counted as dropped, not left out in silence
    const many = map(pyEnvelope({}, [[{ type: "sessions" }, { aggregates: Array.from({ length: 150 }, () => ({ started: "2026-12-05T11:58:00Z", exited: 1 })) }]])).batch;
    expect(many.sessions).toEqual([{ status: "ok", count: 100, ts: at }]);
    expect(many.dropped).toEqual({ sessions: 50 });
  });

  it("check-ins: a start with its monitor's config, an end with its duration; a year's interval as 12 months; nothing of the owner", () => {
    const { batch } = map(
      pyEnvelope({}, [
        [
          { type: "check_in" },
          {
            check_in_id: "83a7c03e-d0a0-4e1b-97e2-e3b18d38f244",
            monitor_slug: "nightly-backup",
            status: "in_progress",
            release: "jobs@3.1.0",
            environment: "production",
            monitor_config: { schedule: { type: "crontab", value: "0 3 * * *" }, checkin_margin: 5, max_runtime: 30, timezone: "Europe/Vienna", failure_issue_threshold: 2, recovery_threshold: 1, owner: "user:jo@example.com" },
            contexts: { trace: { trace_id: TRACE } },
          },
        ],
        [{ type: "check_in" }, { check_in_id: "83a7c03ed0a04e1b97e2e3b18d38f244", monitor_slug: "nightly-backup", status: "ok", duration: 12.5 }],
        [{ type: "check_in" }, { check_in_id: "00000000000000000000000000000000", monitor_slug: "yearly-report", status: "error", duration: 3, monitor_config: { schedule: { type: "interval", value: 1, unit: "year" } } }],
        [{ type: "check_in" }, { monitor_slug: "x", status: "missed" }],
      ]),
    );
    expect(batch.checkins).toEqual([
      { slug: "nightly-backup", status: "in_progress", id: "83a7c03ed0a04e1b97e2e3b18d38f244", ts: NOW, config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5, maxRuntimeMin: 30, timezone: "Europe/Vienna" } },
      { slug: "nightly-backup", status: "ok", id: "83a7c03ed0a04e1b97e2e3b18d38f244", ms: 12_500, ts: NOW },
      { slug: "yearly-report", status: "error", id: "0".repeat(32), ms: 3000, ts: NOW, config: { schedule: { type: "interval", value: 12, unit: "month" } } },
    ]);
    expect(batch.dropped).toEqual({ checkins: 1 });
    expect(batch.release).toBe("jobs@3.1.0");
    expect(text(batch)).not.toContain("jo@example.com");
  });

  it("log containers: level, scrubbed body, typed attributes unwrapped without Sentry's own, the user's, the machine's or secret ones", () => {
    const attr = (value: unknown, type = "string") => ({ type, value });
    const logs = {
      version: 2,
      items: [
        {
          timestamp: S - 1.25,
          trace_id: TRACE,
          span_id: CHILD,
          level: "warn",
          severity_number: 13,
          body: "Payment for jo@example.com failed: card declined (https://pay.example.com/c?token=SECRETTOKEN)",
          attributes: {
            "sentry.release": attr("api@1.4.2"),
            "sentry.environment": attr("production"),
            "sentry.sdk.name": attr("sentry.javascript.node"),
            "sentry.sdk.version": attr("11.23.0"),
            "sentry.message.template": attr("Payment for %s failed: %s"),
            "sentry.message.parameter.0": attr("SECRET@example.com"),
            "user.id": attr("user-17"),
            "user.email": attr("SECRET@example.com"),
            "server.address": attr("SECRETHOST.local"),
            "host.name": attr("SECRETHOST"),
            api_key: attr("SECRETKEY"),
            access_token: attr("SECRETTOKEN2"),
            "order.id": attr(771, "integer"),
            retry: attr(true, "boolean"),
            "payment.provider": attr("stripe"),
            "duration.ms": attr(12.5, "double"),
            "cart.items": attr(["a", "b"], "array"),
          },
        },
        { timestamp: S - 1, trace_id: TRACE, severity_number: 17, body: "disk almost full" },
        { timestamp: S - 1, trace_id: "0".repeat(32), level: "info", body: "" },
      ],
    };
    const { batch } = map(jsEnvelope({ sdk: { name: "sentry.javascript.node", version: "11.23.0" } }, [[{ type: "log", item_count: 3, content_type: "application/vnd.sentry.items.log+json" }, logs]]));
    expect(batch.logs).toEqual([
      // model.ts scrub takes an address up to a space, its closing parenthesis too
      { ts: (S - 1.25) * 1000, level: "warning", body: "Payment for <email> failed: card declined (<url>", attrs: { "order.id": 771, retry: true, "payment.provider": "stripe", "duration.ms": 12.5 }, traceId: TRACE, spanId: CHILD },
      { ts: (S - 1) * 1000, level: "error", body: "disk almost full", traceId: TRACE },
    ]);
    expect(batch.dropped).toEqual({ logs: 1 });
    expect([batch.release, batch.environment, batch.sdk]).toEqual(["api@1.4.2", "production", "sentry.javascript.node/11.23.0"]);
    for (const s of ["SECRET", "user-17", "jo@example.com"]) expect(text(batch), s).not.toContain(s);
  });

  it("trace_metric containers and the retired statsd text: counters, gauges and distributions; a set is dropped", () => {
    const attr = (value: unknown) => ({ type: "string", value });
    const metrics = {
      version: 2,
      items: [
        { timestamp: S - 2, type: "counter", name: "checkout.completed", value: 1, trace_id: TRACE, attributes: { "payment.method": attr("card"), "user.id": attr("SECRETUSER"), "sentry.release": attr("shop@2.4.1") } },
        { timestamp: S - 2, type: "distribution", name: "cart.value", value: 42.5, unit: "none", trace_id: TRACE },
        { timestamp: S - 2, type: "gauge", name: "queue.depth", value: 17, unit: "millisecond", trace_id: TRACE },
        { timestamp: S - 2, type: "set", name: "visitors", value: 3, trace_id: TRACE },
      ],
    };
    const statsd = `page.load@millisecond:120:340|d|#route:/cart,user.email:SECRET@example.com|T${S - 3}\nbutton.click:1:2|c|#button:buy\nactive.users:17:10:20:47:3|g\nunique.visitors:123|s\n\nbroken line\n`;
    const { batch } = map(jsEnvelope({}, [[{ type: "trace_metric", item_count: 4, content_type: "application/vnd.sentry.items.trace-metric+json" }, metrics]]));
    expect(batch.metrics).toEqual([
      { name: "checkout.completed", type: "counter", value: 1, tags: { "payment.method": "card" }, ts: (S - 2) * 1000 },
      { name: "cart.value", type: "distribution", value: 42.5, ts: (S - 2) * 1000 },
      { name: "queue.depth", type: "gauge", value: 17, unit: "millisecond", ts: (S - 2) * 1000 },
    ]);
    expect(batch.dropped).toEqual({ metrics: 1 });
    expect(batch.release).toBe("shop@2.4.1");
    // statsd's payload has line breaks, so it travels with a length (sentry-python's framing)
    const withLength = map(pyEnvelope({}, [[{ type: "statsd" }, statsd]]));
    expect(withLength.batch.metrics).toEqual([
      { name: "page.load", type: "distribution", value: 120, unit: "millisecond", tags: { route: "/cart" }, ts: (S - 3) * 1000 },
      { name: "page.load", type: "distribution", value: 340, unit: "millisecond", tags: { route: "/cart" }, ts: (S - 3) * 1000 },
      { name: "button.click", type: "counter", value: 3, tags: { button: "buy" }, ts: NOW },
      { name: "active.users", type: "gauge", value: 17, ts: NOW },
    ]);
    // the set, and the line that is not one
    expect(withLength.batch.dropped).toEqual({ metrics: 2 });
    expect(text(batch) + text(withLength)).not.toContain("SECRET");
  });

  it("a peer's or a socket's address, as OpenTelemetry names it, is not kept of a log line's or a metric's attributes", () => {
    const attr = (value: unknown) => ({ type: "string", value });
    const ips = { "network.peer.address": attr("203.0.113.7"), "network.local.address": attr("10.0.0.2"), "net.peer.ip": attr("203.0.113.8"), "net.peer.name": attr("SECRETPEER"), "net.sock.peer.addr": attr("203.0.113.9"), "net.host.ip": attr("10.0.0.3"), "http.client_ip": attr("203.0.113.10"), "client.address": attr("203.0.113.11"), "network.protocol.name": attr("http") };
    const { batch } = map(
      jsEnvelope({}, [
        [{ type: "log" }, { items: [{ timestamp: S, trace_id: TRACE, level: "info", body: "connection closed", attributes: ips }] }],
        [{ type: "trace_metric" }, { items: [{ timestamp: S, type: "counter", name: "conn.closed", value: 1, trace_id: TRACE, attributes: ips }] }],
      ]),
    );
    expect(batch.logs[0]!.attrs).toEqual({ "network.protocol.name": "http" });
    expect(batch.metrics[0]!.tags).toEqual({ "network.protocol.name": "http" });
    for (const s of ["203.0.113", "10.0.0", "SECRET"]) expect(text(batch), s).not.toContain(s);
  });

  it("statsd: an empty value is no value (not 0), and blank lines past the limit are not counted as dropped", () => {
    const { batch } = map(pyEnvelope({}, [[{ type: "statsd" }, "empty:|c\nspaces: : |g\nmixed::5:|d\nok:2|c\n"]]));
    expect(batch.metrics).toEqual([
      { name: "mixed", type: "distribution", value: 5, ts: NOW },
      { name: "ok", type: "counter", value: 2, ts: NOW },
    ]);
    expect(batch.dropped).toEqual({ metrics: 2 });
    // past the limit: the lines left are counted, the blank ones between and after them are not
    const lines = Array.from({ length: LIMITS.metrics + 10 }, (_, i) => `m${i}:1|c`).join("\n\n\n") + "\n\n\n";
    const full = map(pyEnvelope({}, [[{ type: "statsd" }, lines]])).batch;
    expect(full.metrics).toHaveLength(LIMITS.metrics);
    expect(full.dropped).toEqual({ metrics: 10 });
  });

  it("client reports, replays, profiles, attachments, feedback and user reports are counted by type and never parsed; unknown types as unknown", () => {
    const replay = concat([enc.encode('{"segment_id":0}\n'), gzipSync(enc.encode(JSON.stringify([{ type: 2, data: { node: "SECRET PAGE TEXT" } }])))]);
    const { batch, skipped } = map(
      jsEnvelope({ event_id: EVENT_ID }, [
        [{ type: "client_report" }, { timestamp: S, discarded_events: [{ reason: "sample_rate", category: "transaction", quantity: 3 }] }],
        [{ type: "replay_event" }, { type: "replay_event", replay_id: EVENT_ID, urls: ["https://shop.example.com/SECRET"] }],
        [{ type: "replay_recording" }, replay],
        [{ type: "profile_chunk", platform: "javascript" }, { version: "2", profile: { samples: [] } }],
        [{ type: "profile" }, { version: "1" }],
        [{ type: "attachment", filename: "screenshot.png", attachment_type: "event.attachment" }, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0a, 0x00])],
        [{ type: "feedback" }, { contexts: { feedback: { message: "SECRET feedback", contact_email: "jo@example.com" } } }],
        [{ type: "user_report" }, { event_id: EVENT_ID, name: "Jo", email: "jo@example.com", comments: "SECRET" }],
        [{ type: "made_up" }, "{"],
        [{ type: "__proto__" }, "{}"],
        [{ type: "constructor" }, "{}"],
        [{ type: "toString" }, "{}"],
      ]),
    );
    expect(skipped).toEqual({ client_report: 1, replay_event: 1, replay_recording: 1, profile_chunk: 1, profile: 1, attachment: 1, feedback: 1, user_report: 1, unknown: 4 });
    expect(batch.dropped).toEqual({});
    expect(text(batch)).not.toContain("SECRET");
    expect(Object.getPrototypeOf(skipped)).toBe(Object.prototype);
  });
});

describe("sentry items: the batch's names and the rate-limit header", () => {
  it("names come from the event first, then the envelope header (sdk, trace.release, trace.environment), then any other item", () => {
    const fromHeader = map(jsEnvelope(jsHeader, [[{ type: "session" }, { init: true, status: "ok", attrs: { release: "other@9", environment: "other" } }]])).batch;
    // no item names a platform: the browser SDK's name gives "javascript", as its events say
    expect([fromHeader.sdk, fromHeader.release, fromHeader.environment, fromHeader.platform]).toEqual(["sentry.javascript.browser/11.23.0", "shop@2.4.1", "production", "javascript"]);
    const fromItem = map(jsEnvelope({}, [[{ type: "session" }, { init: true, status: "ok", attrs: { release: "other@9", environment: "other" } }]])).batch;
    expect([fromItem.sdk, fromItem.release, fromItem.environment]).toEqual([null, "other@9", "other"]);
    const named = map(jsEnvelope({ trace: { release: "https://ci.example.com/job?token=SECRET" } }, [])).batch;
    expect(named.release).toBe("<url>");
  });

  it("the X-Sentry-Rate-Limits value names Sentry's categories of the kinds over their quota", () => {
    expect(sentryRateLimitHeader({})).toBeNull();
    expect(sentryRateLimitHeader({ errors: 0, vitals: 4 })).toBeNull();
    expect(sentryRateLimitHeader({ errors: 3 })).toBe("60:default;error:project");
    expect(sentryRateLimitHeader({ logs: 2, spans: 1 }, 30.2)).toBe("31:transaction;span;log_item:project");
    expect(sentryRateLimitHeader({ errors: 1, spans: 1, logs: 1, metrics: 1, checkins: 1, sessions: 1 }, 3600)).toBe("3600:default;error;transaction;span;log_item;trace_metric;monitor;session:project");
    expect(sentryRateLimitHeader({ sessions: 1 }, 0)).toBe("1:session:project");
    expect(sentryRateLimitHeader({ checkins: 1 }, 1e12)).toBe("86400:monitor:project");
    expect(sentryRateLimitHeader({ metrics: 1 }, Number.NaN)).toBe("60:trace_metric:project");
    expect(sentryRateLimitHeader({ __proto__: 1, constructor: 1 } as Record<string, number>)).toBeNull();
  });
});

describe("sentry items: limits and hostile input", () => {
  it("records past each kind's limit are counted, not mapped; an event over SENTRY_MAX_EVENT is not parsed", () => {
    const errors = Array.from({ length: 30 }, (_, i) => [{ type: "event" }, jsError({ event_id: undefined, exception: { values: [{ type: `E${i}`, value: "x" }] } })] as Item);
    const big = jsError({ extra: { blob: "x".repeat(SENTRY_MAX_EVENT) } });
    const logs = { items: Array.from({ length: 2000 }, (_, i) => ({ timestamp: S, trace_id: TRACE, level: "info", body: `line ${i}` })) };
    const { batch } = map(pyEnvelope({}, [...errors, [{ type: "event" }, big], [{ type: "log", item_count: 2000 }, logs]]));
    expect(batch.errors).toHaveLength(LIMITS.errors);
    expect(batch.dropped.errors).toBe(30 - LIMITS.errors + 1);
    expect(batch.logs).toHaveLength(LIMITS.logs);
    expect(batch.dropped.logs).toBe(2000 - LIMITS.logs);
    // a container that cannot be read counts its item_count
    const broken = map(pyEnvelope({}, [[{ type: "log", item_count: 37 }, "{not json"], [{ type: "span", item_count: 5 }, "[]"]])).batch;
    expect(broken.dropped).toEqual({ logs: 37, spans: 5 });
  });

  it("no more than twice a kind's limit of invalid records is looked at", () => {
    const logs = { items: Array.from({ length: 50_000 }, () => ({ body: 5 })) };
    const { batch } = map(pyEnvelope({}, [[{ type: "log" }, logs]]));
    expect(batch.logs).toEqual([]);
    expect(batch.dropped.logs).toBe(50_000);
  });

  it("hostile envelopes neither throw nor hang: odd shapes, prototype keys, deep nesting, invalid UTF-8", () => {
    const odd: unknown[] = [null, 5, "x", [], { exception: 5 }, { exception: { values: [null, 5, { type: {}, stacktrace: { frames: "x" } }] } }, { breadcrumbs: { values: [null, { category: {} }, { data: null }] } }, { debug_meta: { images: [null, { type: "sourcemap", code_file: "__proto__", debug_id: "x" }] } }, JSON.parse('{"__proto__":{"type":"Polluted"},"message":"m"}'), { contexts: { trace: null }, timestamp: "2026-13-45T99:99:99Z" }];
    const items: Item[] = odd.map((p) => [{ type: "event" }, JSON.stringify(p)]);
    items.push([{ type: "transaction" }, { spans: [null, 7, { data: null, links: "x" }], contexts: { trace: { data: JSON.parse('{"__proto__":{"http.route":"/polluted"}}') } }, measurements: { lcp: null, cls: { value: "x" } } }]);
    items.push([{ type: "span" }, { items: [null, { attributes: JSON.parse('{"__proto__":{"type":"string","value":{"http.route":"/x"}}}') }] }]);
    items.push([{ type: "sessions" }, { aggregates: "x" }], [{ type: "check_in" }, { monitor_config: { schedule: { type: "interval", unit: "year", value: "1" } } }]);
    items.push([{ type: "trace_metric" }, { items: [{ type: "counter", name: {}, value: [] }] }], [{ type: "statsd" }, "::::|c\n|||\n@:1|d"]);
    items.push([{ type: "event" }, "[".repeat(200_000) + "]".repeat(200_000)]);
    items.push([{ type: "event" }, new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])]);
    const started = performance.now();
    const { batch } = map(pyEnvelope({ sdk: "x", trace: [] }, items));
    expect(performance.now() - started).toBeLessThan(3000);
    expect(({} as Record<string, unknown>).type).toBeUndefined();
    expect(text(batch)).not.toContain("olluted");
    expect(batch.errors.length).toBeLessThanOrEqual(LIMITS.errors);
    // sentryToBatch never throws, whatever it is handed
    expect(() => sentryToBatch(null as never, NOW)).not.toThrow();
    expect(() => sentryToBatch({ header: {}, items: [null, { type: "event" }] } as never, NOW)).not.toThrow();
  });

  /** Text of 2,000 characters (what the cleaners look at) made of one of the pieces the patterns read. */
  const UNITS = ["/", "\\", "a@", "a.", "/home/", "?a=", "token-", "eyJa-", "C:\\Users\\", "%40", "a ", "'a", "1,", "@" + "a".repeat(65), "Use.usersa-"];
  const worst = (k: number): string => UNITS[k % UNITS.length]!.repeat(Math.ceil(2000 / UNITS[k % UNITS.length]!.length)).slice(0, 2000);
  const FRAMES = 15;

  /** Items up to SENTRY_MAX_ITEMS and the decoded body limit, each under SENTRY_MAX_EVENT, made by `make`. */
  function fill(make: (k: number) => [string, unknown]): { body: Uint8Array; items: number } {
    const items: Item[] = [];
    let size = 0;
    for (let k = 0; items.length < SENTRY_MAX_ITEMS; k++) {
      const [type, payload] = make(k);
      const bytes = enc.encode(JSON.stringify(payload));
      expect(bytes.byteLength).toBeLessThanOrEqual(SENTRY_MAX_EVENT);
      if (size + bytes.byteLength + 100 > SENTRY_MAX_DECODED) break;
      size += bytes.byteLength + 100;
      items.push([{ type }, bytes]);
    }
    const body = pyEnvelope({}, items);
    expect(body.byteLength).toBeLessThanOrEqual(SENTRY_MAX_DECODED);
    expect(body.byteLength).toBeGreaterThan(3.5 * 1024 * 1024);
    return { body, items: items.length };
  }

  const timed = (body: Uint8Array): { batch: PBatch; ms: number } => {
    const started = performance.now();
    const { batch } = sentryToBatch(readItems(body)!, NOW);
    return { batch, ms: performance.now() - started };
  };

  it("a 4 MiB envelope of errors with the worst strings in every field a pattern reads is quick", () => {
    const { body, items } = fill((k) => {
      const v = worst(k);
      const frames = Array.from({ length: FRAMES }, () => ({ function: v, filename: v, lineno: 1, in_app: true }));
      const crumbs = Array.from({ length: 8 }, (_, i) => ({ timestamp: S - 1, category: ["fetch", "navigation", "ui.click", "custom"][i % 4], message: v, data: { url: v, to: v, method: "GET" } }));
      return ["event", { type: "error", message: v, transaction: v, release: v, environment: v, platform: v, exception: { values: [{ type: v, value: v, stacktrace: { frames } }] }, breadcrumbs: crumbs, fingerprint: [v, v, v, v] }];
    });
    const { batch, ms } = timed(body);
    expect(items).toBeGreaterThan(LIMITS.errors);
    expect(batch.errors).toHaveLength(LIMITS.errors);
    expect(batch.dropped).toEqual({ errors: items - LIMITS.errors });
    expect(batch.errors.every((e) => e.frames.length === FRAMES)).toBe(true);
    // 29 items, 4.1 MB: 28 ms on a 2026 laptop; the limit is loose for CI's slower machine
    expect(ms).toBeLessThan(8000);
  }, 60_000);

  it("a 4 MiB envelope of spans and logs with the worst strings in every field a pattern reads is quick", () => {
    const sent = { spans: 0, logs: 0 };
    const { body, items } = fill((k) => {
      const v = worst(k);
      const id = (i: number) => (k * 64 + i + 1).toString(16).padStart(16, "0");
      if (k % 3 === 0) {
        sent.spans += 21;
        return ["transaction", { type: "transaction", transaction: v, start_timestamp: S - 1, timestamp: S, contexts: { trace: { trace_id: TRACE, span_id: id(0), op: "http.server", data: { "url.path": v } } }, request: { method: "GET", url: v }, spans: Array.from({ length: 20 }, (_, i) => ({ span_id: id(i + 1), trace_id: TRACE, op: i % 2 ? "db" : "http.client", description: v, start_timestamp: S - 1, timestamp: S, data: { "server.address": v } })) }];
      }
      if (k % 3 === 1) {
        sent.logs += 40;
        return ["log", { items: Array.from({ length: 40 }, () => ({ timestamp: S, trace_id: TRACE, level: "info", body: v, attributes: { a: { type: "string", value: v.slice(0, 400) } } })) }];
      }
      sent.spans += 20;
      return ["span", { items: Array.from({ length: 20 }, (_, i) => ({ trace_id: TRACE, span_id: id(i), name: v, start_timestamp: S - 1, end_timestamp: S, attributes: { "sentry.op": { value: i % 2 ? "db" : "http.client" }, "http.route": { value: v } } })) }];
    });
    // fill() stops before the item that does not fit, which make() has counted already
    const { batch, ms } = timed(body);
    expect(batch.spans.length).toBeGreaterThan(300);
    expect(batch.logs.length).toBeGreaterThan(300);
    expect(batch.spans.length + (batch.dropped.spans ?? 0)).toBeLessThanOrEqual(sent.spans);
    expect(batch.logs.length + (batch.dropped.logs ?? 0)).toBeLessThanOrEqual(sent.logs);
    // 41 items, 4.1 MB, 500 spans and 500 log lines kept: 171 ms on a 2026 laptop
    expect(ms).toBeLessThan(8000);
  }, 60_000);
});
