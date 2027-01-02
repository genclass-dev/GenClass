// Tracing through Node's diagnostics channels (PROTOCOL.md 2.2 and 5): server spans, client spans for fetch and
// http.request, the request's context through the app's async work, traceparent in and out, Server-Timing.

import { AsyncResource } from "node:async_hooks";
import http from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activeTrace, captureException, init, logger, setRoute, startSpan, withSpan, type GenClassClient } from "../src/index.js";
import { appendServerTiming } from "../src/http.js";
import { randomIds } from "../src/util.js";
import { HELD_ALL, HELD_MAX, Tracer, type SpanRecord } from "../src/trace.js";
import { KEY, closedPort, serve, settle as settleOn, startCollector, testClock, type Collector, type Served } from "./helpers.js";

interface SentSpan {
  traceId: string;
  spanId: string;
  parentId?: string;
  name: string;
  kind: string;
  op?: string;
  start: number;
  ms: number;
  status: string;
  attrs?: Record<string, unknown>;
}

let collector: Collector;
let client: GenClassClient | null = null;
const servers: Served[] = [];

beforeAll(async () => {
  collector = await startCollector();
});
afterAll(async () => {
  await collector.close();
});
beforeEach(async () => {
  await collector.reset();
});
afterEach(async () => {
  await client?.close();
  client = null;
  for (const s of servers.splice(0)) await s.close();
});

const start = (extra: Record<string, unknown> = {}, internals = {}) => {
  client = init({ key: KEY, endpoint: collector.url, flushMs: 60_000, tracesSampleRate: 1, checks: false, ...extra }, internals);
  return client;
};
const app = async (handler: http.RequestListener) => {
  const s = await serve(handler);
  servers.push(s);
  return s;
};
const spans = () => collector.all<SentSpan>("spans");
const server = (route?: string) => spans().filter((s) => s.kind === "server" && (!route || s.attrs?.route === route));
const settle = (pred: () => boolean) => settleOn(client!, pred);
const tp = (trace: string, span: string, flags = "01") => `00-${trace}-${span}-${flags}`;
const T1 = "11111111111111111111111111111111";
const T2 = "22222222222222222222222222222222";
const P = "aaaaaaaaaaaaaaaa";

describe("PROTOCOL 2.2 the request's context through the app's async work", () => {
  it("an error captured after awaits, timers and Promise.all carries its own request's trace and route", async () => {
    start();
    const a = await app(async (req, res) => {
      setRoute("/orders/:id");
      await null;
      await new Promise((r) => setTimeout(r, 5));
      await Promise.all([
        (async () => {
          await new Promise((r) => setImmediate(r));
          captureException(new Error(`failed ${req.url}`));
        })(),
        new Promise((r) => setTimeout(r, 3)),
      ]);
      setTimeout(() => {
        logger.info(`done ${req.url}`, { n: 1 });
        res.end("ok");
      }, 2);
    });
    await Promise.all([
      fetch(`${a.url}/orders/1`, { headers: { traceparent: tp(T1, P) } }).then((r) => r.text()),
      fetch(`${a.url}/orders/2`, { headers: { traceparent: tp(T2, P) } }).then((r) => r.text()),
    ]);
    await settle(() => collector.all("errors").length === 2 && server("/orders/:id").length === 2);
    const errors = collector.all<{ message: string; traceId: string; spanId: string; route: string; first?: boolean; handled: boolean }>("errors");
    const e1 = errors.find((e) => e.message === "failed /orders/1")!;
    const e2 = errors.find((e) => e.message === "failed /orders/2")!;
    expect(e1).toMatchObject({ traceId: T1, route: "/orders/:id", first: true, handled: true });
    expect(e2).toMatchObject({ traceId: T2, route: "/orders/:id", first: true });
    const s1 = server("/orders/:id").find((s) => s.traceId === T1)!;
    expect(e1.spanId).toBe(s1.spanId);
    const logs = collector.all<{ body: string; traceId: string; spanId: string; attrs: unknown }>("logs");
    expect(logs.find((l) => l.body === "done /orders/2")).toMatchObject({ traceId: T2, attrs: { n: 1 } });
  });

  it("continues an incoming traceparent and names the server span by method and route", async () => {
    start();
    const a = await app((req, res) => {
      (req as unknown as { baseUrl: string }).baseUrl = "/api";
      (req as unknown as { route: { path: string } }).route = { path: "/users/:id" };
      res.statusCode = 201;
      res.end();
    });
    await fetch(`${a.url}/api/users/42?token=secret`, { method: "POST", headers: { traceparent: tp(T1, P, "00") } }).then((r) => r.text());
    await settle(() => server().length === 1);
    expect(server()[0]).toMatchObject({ traceId: T1, parentId: P, name: "POST /api/users/:id", kind: "server", op: "http", status: "ok", attrs: { method: "POST", route: "/api/users/:id", status: 201 } });
    expect(collector.received.some((r) => r.text.includes("secret"))).toBe(false);
  });

  it("a path without a template is sent with its ids replaced and without its query", async () => {
    start();
    const a = await app((_req, res) => res.end());
    await fetch(`${a.url}/users/12345/files/0f3c9a7b2e5d4c11?q=x`).then((r) => r.text());
    await settle(() => server().length === 1);
    expect(server()[0]!.attrs).toMatchObject({ route: "/users/:id/files/:id", status: 200 });
  });

  it("a 5xx response makes the server span an error and sends its trace whatever the sample rate", async () => {
    start({ tracesSampleRate: 0 });
    const a = await app((req, res) => {
      res.statusCode = req.url === "/fail" ? 503 : 200;
      res.end();
    });
    await fetch(`${a.url}/fine`).then((r) => r.text());
    await fetch(`${a.url}/fail`).then((r) => r.text());
    await settle(() => server("/fail").length === 1);
    expect(server("/fail")[0]).toMatchObject({ status: "error", attrs: { status: 503 } });
    expect(server("/fine")).toHaveLength(0);
  });

  it("with sample rate 0, a trace with a captured error or a server span of 1 s or more is still sent", async () => {
    const clock = testClock();
    start({ tracesSampleRate: 0 }, { now: clock.now });
    const a = await app(async (req, res) => {
      if (req.url === "/slow") clock.advance(1500);
      if (req.url === "/err") captureException(new Error("handled"));
      if (req.url === "/fast") clock.advance(5);
      res.end();
    });
    for (const p of ["/fast", "/slow", "/err"]) await fetch(`${a.url}${p}`).then((r) => r.text());
    await settle(() => server("/slow").length === 1 && server("/err").length === 1);
    expect(server("/slow")[0]!.ms).toBe(1500);
    expect(server("/fast")).toHaveLength(0);
  });
});

describe("PROTOCOL 5 Server-Timing on the response", () => {
  it("names the server span in Server-Timing, after what the app set", async () => {
    start();
    const a = await app((_req, res) => {
      res.appendHeader("Server-Timing", "db;dur=12");
      res.end();
    });
    const r = await fetch(`${a.url}/x`, { headers: { traceparent: tp(T1, P) } });
    await r.text();
    const st = r.headers.get("server-timing")!;
    expect(st).toMatch(/^db;dur=12, traceparent;desc="00-11111111111111111111111111111111-[0-9a-f]{16}-01"$/);
    await settle(() => server().length === 1);
    expect(st).toContain(server()[0]!.spanId);
  });

  // every way an app can hand its headers over, after none, one, or a removed header was set before
  const SHAPES: Record<string, (r: http.ServerResponse) => void> = {
    "status only": (r) => r.writeHead(200),
    "reason only": (r) => r.writeHead(200, "Fine"),
    "flat list, two cookies": (r) => r.writeHead(200, ["Set-Cookie", "session=1", "Set-Cookie", "csrf=2", "X-A", "1"]),
    "reason and flat list": (r) => r.writeHead(200, "Fine", ["Set-Cookie", "session=1", "Set-Cookie", "csrf=2"]),
    "list of pairs": (r) => r.writeHead(200, [["Set-Cookie", "session=1"], ["Set-Cookie", "csrf=2"], ["X-A", "1"]] as never),
    "a Headers object spread": (r) => r.writeHead(200, [...new Headers([["content-type", "text/html"], ["set-cookie", "a=1"], ["set-cookie", "b=2"]])] as never),
    "empty list": (r) => r.writeHead(200, []),
    "list Node refuses": (r) => r.writeHead(200, ["X-A"]),
    object: (r) => r.writeHead(200, { "Set-Cookie": ["a=1", "b=2"], "X-A": 1 }),
    "object, names that differ in case only": (r) => r.writeHead(200, { "Set-Cookie": "a=1", "set-cookie": "b=2" }),
    "object after an undefined reason": (r) => r.writeHead(200, undefined, { "X-A": "1" }),
    "object Node refuses": (r) => r.writeHead(200, { "X-A": undefined }),
    "a Map (Node reads nothing from it)": (r) => r.writeHead(200, new Map([["x-a", "1"]]) as never),
    "the app's own Server-Timing": (r) => r.writeHead(200, { "Server-Timing": "db;dur=5" }),
    "the app's own Server-Timing in a list": (r) => r.writeHead(200, ["Server-Timing", "db;dur=5", "server-timing", "x;dur=1"]),
    "a status Node refuses": (r) => r.writeHead(9),
    "no writeHead": (r) => void (r.statusCode = 201),
    "what the app reads of its headers": (r) => void r.setHeader("X-Names", JSON.stringify([r.getHeaderNames(), r.hasHeader("server-timing")])),
    "a refused call, then another": (r) => {
      try {
        r.writeHead(9999, {});
      } catch {
        /* the app's own error answer follows */
      }
      r.writeHead(500, ["Set-Cookie", "a=1", "Set-Cookie", "b=2"]);
    },
  };
  const BEFORE: Record<string, (r: http.ServerResponse) => void> = {
    "none set before": () => undefined,
    "set before": (r) => void r.setHeader("X-Pre", "p").appendHeader("Set-Cookie", "pre=1"),
    "Server-Timing set before": (r) => void r.setHeader("Server-Timing", "db;dur=12"),
  };
  it("whatever the app gives writeHead arrives as without the SDK, with only Server-Timing added", async () => {
    const a = await app((req, res) => {
      const [before, shape] = decodeURIComponent(req.url!.slice(1)).split("/") as [string, string];
      try {
        BEFORE[before]!(res);
        SHAPES[shape]!(res);
        res.end("ok");
      } catch (e) {
        for (const h of res.getHeaderNames()) res.removeHeader(h);
        res.statusCode = 599;
        res.setHeader("X-Threw", String((e as { code?: string }).code));
        res.end();
      }
    });
    const get = (path: string) =>
      new Promise<{ status: string; headers: string[]; timing: number }>((resolve, reject) => {
        http
          .get({ port: a.port, path, agent: false }, (res) => {
            const headers: string[] = [];
            let timing = 0;
            for (let i = 0; i < res.rawHeaders.length; i += 2) {
              const name = res.rawHeaders[i]!;
              let value = res.rawHeaders[i + 1]!;
              if (name === "Date") continue;
              if (/^server-timing$/i.test(name)) {
                const left = value.split(", ").filter((m) => !m.startsWith("traceparent;desc="));
                timing += value.split(", ").length - left.length;
                if (!left.length) continue;
                value = left.join(", ");
              }
              headers.push(`${name}: ${value}`);
            }
            res.resume().on("end", () => resolve({ status: `${res.statusCode} ${res.statusMessage}`, headers, timing }));
          })
          .on("error", reject);
      });
    const paths = Object.keys(BEFORE).flatMap((b) => Object.keys(SHAPES).map((s) => [b, s] as const));
    const read = async () => {
      const out: Record<string, Awaited<ReturnType<typeof get>>> = {};
      for (const [b, s] of paths) out[`${b}, ${s}`] = await get(`/${encodeURIComponent(`${b}/${s}`)}`);
      return out;
    };
    const plain = await read();
    start();
    const withSdk = await read();
    for (const k of Object.keys(plain)) {
      expect({ k, status: withSdk[k]!.status, headers: withSdk[k]!.headers }).toEqual({ k, status: plain[k]!.status, headers: plain[k]!.headers });
      expect(withSdk[k]!.timing, k).toBeLessThanOrEqual(1);
    }
    expect(plain["none set before, flat list, two cookies"]!.headers.slice(0, 2)).toEqual(["Set-Cookie: session=1", "Set-Cookie: csrf=2"]);
    for (const s of ["status only", "flat list, two cookies", "list of pairs", "object", "no writeHead"]) expect(withSdk[`none set before, ${s}`]!.timing, s).toBe(1);
    expect(withSdk["set before, object"]!.timing).toBe(1);
  });

  it("a response class with a writeHead of its own gets the app's arguments and nothing else", async () => {
    start();
    const calls: unknown[][] = [];
    class Own extends http.ServerResponse {
      override writeHead(...args: unknown[]): this {
        calls.push(args);
        return Reflect.apply(http.ServerResponse.prototype.writeHead, this, args) as this;
      }
    }
    const s = http.createServer({ ServerResponse: Own as never }, (_req, res) => void res.writeHead(200, { "X-A": "1" }).end());
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    try {
      const r = await fetch(`http://127.0.0.1:${(s.address() as { port: number }).port}/`);
      await r.text();
      expect(r.headers.get("x-a")).toBe("1");
      expect(calls).toEqual([[200, { "X-A": "1" }]]);
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it("serverTiming: false adds nothing", async () => {
    start({ serverTiming: false });
    const a = await app((_req, res) => res.end());
    const r = await fetch(`${a.url}/x`);
    await r.text();
    expect(r.headers.get("server-timing")).toBeNull();
  });

  it("appends to a value already set, string or list", () => {
    const headers: Record<string, unknown> = {};
    const res = { getHeader: (n: string) => headers[n.toLowerCase()], setHeader: (n: string, v: unknown) => (headers[n.toLowerCase()] = v) } as unknown as http.ServerResponse;
    appendServerTiming(res, "a");
    expect(headers["server-timing"]).toBe("a");
    appendServerTiming(res, "b");
    expect(headers["server-timing"]).toBe("a, b");
    headers["server-timing"] = ["x", "y"];
    appendServerTiming(res, "z");
    expect(headers["server-timing"]).toEqual(["x", "y", "z"]);
  });
});

describe("a request's late events and what goes on after it", () => {
  it("a body that arrives after the headers: an error in its end listener, and the response's own events, belong to the request", async () => {
    start();
    const seen: Record<string, string | undefined> = {};
    let closed: () => void;
    const done = new Promise<void>((r) => (closed = r));
    const a = await app((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.end = activeTrace()?.traceId;
        try {
          JSON.parse(body);
        } catch (e) {
          captureException(e);
          res.statusCode = 400;
          res.end();
        }
      });
      res.on("finish", () => (seen.finish = activeTrace()?.traceId));
      res.on("close", () => {
        seen.close = activeTrace()?.traceId;
        closed();
      });
    });
    await new Promise<void>((resolve, reject) => {
      const r = http.request({ port: a.port, path: "/orders", method: "POST", agent: false, headers: { traceparent: tp(T1, P) } }, (res) => res.resume().on("end", resolve));
      r.on("error", reject);
      r.flushHeaders();
      setTimeout(() => r.end("{bad"), 20);
    });
    await done;
    expect(seen).toEqual({ end: T1, finish: T1, close: T1 });
    await settle(() => collector.all("errors").length === 1 && collector.all("sessions").length === 1);
    expect(collector.all<{ route: string; traceId: string }>("errors")[0]).toMatchObject({ type: "SyntaxError", route: "/orders", traceId: T1 });
    expect(collector.all<{ status: string }>("sessions")[0]!.status).toBe("errored");
  });

  it("a loop a slow request started: a minute after the request its spans are no longer that trace's, and follow the sample rate", async () => {
    const clock = testClock();
    start({ tracesSampleRate: 0 }, { now: clock.now });
    let poll!: () => void;
    const a = await app((_req, res) => {
      poll = AsyncResource.bind(() => withSpan("poll-outer", () => withSpan("poll-inner", () => undefined)));
      clock.advance(1500); // a cold start: this trace is always sent
      res.end();
    });
    await fetch(`${a.url}/first`).then((r) => r.text());
    await settle(() => server("/first").length === 1);
    clock.advance(30_000);
    poll();
    await settle(() => spans().filter((s) => s.name.startsWith("poll-")).length === 2);
    clock.advance(31_000);
    for (let i = 0; i < 5; i++) poll();
    await client!.flush();
    expect(spans().filter((s) => s.name.startsWith("poll-"))).toHaveLength(2);
    expect(new Set(spans().map((s) => s.traceId)).size).toBe(1);
  });

  it("the same loop with every trace sampled: one trace per turn, its inner spans under it", async () => {
    const clock = testClock();
    start({}, { now: clock.now });
    let poll!: () => void;
    const a = await app((_req, res) => {
      poll = AsyncResource.bind(() => withSpan("poll", () => withSpan("inner", () => undefined)));
      res.end();
    });
    await fetch(`${a.url}/first`).then((r) => r.text());
    await settle(() => server("/first").length === 1);
    clock.advance(61_000);
    poll();
    poll();
    await settle(() => spans().filter((s) => s.name === "inner").length === 2);
    const polls = spans().filter((s) => s.name === "poll");
    expect(new Set([server("/first")[0]!.traceId, ...polls.map((s) => s.traceId)]).size).toBe(3);
    for (const p of polls) {
      expect(p.parentId).toBeUndefined();
      expect(spans().filter((s) => s.name === "inner" && s.traceId === p.traceId && s.parentId === p.spanId)).toHaveLength(1);
    }
  });

  it("spans held for undecided traces have one limit over all of them; a sampled trace's spans are never held", () => {
    const sent: SpanRecord[] = [];
    const tracer = new Tracer(0, randomIds, (s) => sent.push(s));
    const span = (traceId: string, i: number, kind: "server" | "client" = "client", ms = 1): SpanRecord => ({ traceId, spanId: String(i), name: "q", kind, start: 0, ms, status: "ok" });
    const open = Array.from({ length: 100 }, () => tracer.begin(null));
    for (const t of open) for (let i = 0; i < 320; i++) tracer.end(t, span(t.traceId, i), false);
    const held = () => open.reduce((n, t) => n + t.held.length, 0);
    expect(HELD_MAX).toBe(300);
    expect(held()).toBeLessThanOrEqual(HELD_ALL);
    expect(open[0]!.held).toHaveLength(0); // the one that held longest let go
    // the newest still has its own: slow, it is sent with them
    const last = open[99]!;
    tracer.end(last, span(last.traceId, 999, "server", 1500), true);
    expect(sent.length).toBeGreaterThan(200);
    expect(sent.filter((s) => s.kind === "server")).toHaveLength(1); // its root too, though it held all it may
    expect(sent.every((s) => s.traceId === last.traceId)).toBe(true);
    for (const t of open) tracer.end(t, span(t.traceId, 1000, "server", 5), true);
    expect(held()).toBe(0);
    sent.length = 0;
    const sampled = tracer.begin({ traceId: T1, parentId: P, sampled: true });
    for (let i = 0; i < 400; i++) tracer.end(sampled, span(T1, i), false);
    expect(sent).toHaveLength(400);
    expect(sampled.held).toHaveLength(0);
  });
});

describe("PROTOCOL 2.2 client spans and traceparent out", () => {
  it("fetch from a handler: a client span under the server span, and a traceparent to a private host", async () => {
    start();
    let got: string | undefined;
    const b = await app((req, res) => {
      got = req.headers.traceparent as string | undefined;
      res.end("b");
    });
    const a = await app(async (_req, res) => {
      const r = await fetch(`${b.url}/inventory/77?sku=x`);
      res.end(await r.text());
    });
    await fetch(`${a.url}/checkout`, { headers: { traceparent: tp(T1, P) } }).then((r) => r.text());
    await settle(() => spans().some((s) => s.kind === "client" && s.attrs?.route === "/inventory/:id") && server("/inventory/:id").length === 1);
    const parent = server("/checkout")[0]!;
    const call = spans().find((s) => s.kind === "client" && s.attrs?.route === "/inventory/:id")!;
    expect(call).toMatchObject({ traceId: T1, parentId: parent.spanId, op: "http", status: "ok", attrs: { method: "GET", host: "127.0.0.1", status: 200 } });
    expect(got).toBe(tp(T1, call.spanId));
    expect(server("/inventory/:id")[0]).toMatchObject({ traceId: T1, parentId: call.spanId });
  });

  it("propagateTo limits the header to the hosts listed; the span is still made", async () => {
    start({ propagateTo: ["api.example.com"] });
    let got: string | undefined = "unset";
    const b = await app((req, res) => {
      got = req.headers.traceparent as string | undefined;
      res.end();
    });
    await fetch(`${b.url}/p`).then((r) => r.text());
    expect(got).toBeUndefined();
    await settle(() => spans().some((s) => s.kind === "client"));
  });

  it("a traceparent the app set itself is left as it is", async () => {
    start();
    let got: string | undefined;
    const b = await app((req, res) => {
      got = req.headers.traceparent as string | undefined;
      res.end();
    });
    await fetch(`${b.url}/p`, { headers: { traceparent: tp(T2, P) } }).then((r) => r.text());
    expect(got).toBe(tp(T2, P));
  });

  it("http.request: a client span and a traceparent", async () => {
    start();
    let got: string | undefined;
    const b = await app((req, res) => {
      got = req.headers.traceparent as string | undefined;
      res.statusCode = 404;
      res.end();
    });
    await withSpan("job", () => new Promise<void>((resolve) => http.get(`${b.url}/missing`, (res) => res.resume().on("end", resolve))));
    await settle(() => spans().some((s) => s.kind === "client" && s.attrs?.route === "/missing"));
    const job = spans().find((s) => s.name === "job")!;
    const call = spans().find((s) => s.kind === "client" && s.attrs?.route === "/missing")!;
    expect(call).toMatchObject({ traceId: job.traceId, parentId: job.spanId, status: "ok", attrs: { method: "GET", host: "127.0.0.1", status: 404 } });
    // Node before 22.12 has no http.client.request.created channel: the span, but no header (README "Tracing")
    const [major, minor] = process.versions.node.split(".").map(Number);
    const created = major > 22 || (major === 22 && minor >= 12);
    expect(got).toBe(created ? tp(job.traceId, call.spanId) : undefined);
  });

  it("a failed fetch and a failed http.request end their spans as errors with the error's code", async () => {
    start();
    const port = await closedPort();
    await fetch(`http://127.0.0.1:${port}/f`).catch(() => undefined);
    await new Promise<void>((resolve) => http.get(`http://127.0.0.1:${port}/h`).on("error", () => resolve()));
    await settle(() => spans().filter((s) => s.kind === "client").length === 2);
    for (const s of spans().filter((x) => x.kind === "client")) expect(s).toMatchObject({ status: "error", attrs: { error: "ECONNREFUSED" } });
  });
});

describe("the app's own spans", () => {
  it("withSpan nests, ends when its promise settles, and rethrows what fn threw", async () => {
    start();
    let inner = "";
    const out = await withSpan("load-cart", async (outer) => {
      inner = activeTrace()!.spanId!;
      expect(inner).toBe(outer.spanId);
      return withSpan("price", () => 42, { op: "function", attrs: { fn: "price" } });
    });
    expect(out).toBe(42);
    const boom = new Error("nope");
    await expect(withSpan("fails", async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(() => withSpan("throws", () => { throw boom; })).toThrow(boom);
    const s = startSpan("manual", { op: "queue" });
    s.setAttrs({ "msg.system": "sqs", nope: 1 } as never);
    s.end();
    s.end();
    await settle(() => spans().length >= 5);
    const by = (n: string) => spans().find((x) => x.name === n)!;
    expect(by("price")).toMatchObject({ parentId: by("load-cart").spanId, traceId: by("load-cart").traceId, op: "function", attrs: { fn: "price" } });
    expect(by("fails").status).toBe("error");
    expect(by("throws").status).toBe("error");
    expect(by("manual")).toMatchObject({ op: "queue", attrs: { "msg.system": "sqs" } });
    expect(spans().filter((x) => x.name === "manual")).toHaveLength(1);
  });

  /** A query that runs when it is awaited (Drizzle, Prisma, postgres.js are of this kind). */
  class Lazy {
    runs = 0;
    constructor(readonly fail = false) {}
    where(): this {
      return this;
    }
    then(ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown): Promise<unknown> {
      this.runs++;
      return (this.fail ? Promise.reject(new Error("no table")) : Promise.resolve("rows")).then(ok, bad);
    }
  }
  /** A promise with methods of its own, as HTTP clients return: `get(url).json()`. */
  const request = () => Object.assign(new Promise((r) => setTimeout(() => r("body"), 5)), { json: () => Promise.resolve({ ok: 1 }) });

  it("a lazy query comes back as it is and is not started; awaited, it runs once and its span ends with its outcome", async () => {
    start();
    const q = new Lazy();
    const out = withSpan("lazy", () => q);
    expect(out).toBe(q);
    expect(out.where().runs).toBe(0);
    expect(await out).toBe("rows");
    expect(q.runs).toBe(1);
    expect(Object.hasOwn(q, "then")).toBe(false);
    const never = withSpan("never awaited", () => new Lazy());
    await expect(withSpan("lazy fails", () => new Lazy(true)) as unknown as Promise<unknown>).rejects.toThrow("no table");
    expect(await Promise.all([withSpan("a", () => new Lazy()), withSpan("b", () => new Lazy())])).toEqual(["rows", "rows"]);
    await settle(() => spans().length === 4);
    expect(never.runs).toBe(0);
    expect(spans().map((s) => [s.name, s.status])).toEqual([["lazy", "ok"], ["lazy fails", "error"], ["a", "ok"], ["b", "ok"]]);
  });

  it("a promise with methods of its own, or of a subclass, keeps them; a frozen thenable is left alone", async () => {
    start();
    expect(await withSpan("get", request).json()).toEqual({ ok: 1 });
    expect(await withSpan("get", request)).toBe("body");
    class Cancelable<T> extends Promise<T> {
      cancel(): string {
        return "cancelled";
      }
    }
    const p = new Cancelable<number>((r) => r(7));
    const back = withSpan("sub", () => p);
    expect(back).toBe(p);
    expect(back.cancel()).toBe("cancelled");
    expect(await back).toBe(7);
    expect(await withSpan("frozen", () => Object.freeze({ then: (ok: (v: number) => void) => ok(3) }))).toBe(3);
  });
});
