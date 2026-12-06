// Tracing through Node's diagnostics channels (PROTOCOL.md 2.2 and 5): server spans, client spans for fetch and
// http.request, the request's context through the app's async work, traceparent in and out, Server-Timing.

import http from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activeTrace, captureException, init, logger, setRoute, startSpan, withSpan, type GenClassClient } from "../src/index.js";
import { appendServerTiming } from "../src/http.js";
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
  it("names the server span in Server-Timing, after what the app adds", async () => {
    start();
    const a = await app((_req, res) => {
      res.appendHeader("Server-Timing", "db;dur=12");
      res.end();
    });
    const r = await fetch(`${a.url}/x`, { headers: { traceparent: tp(T1, P) } });
    await r.text();
    const st = r.headers.get("server-timing")!;
    expect(st).toMatch(/^traceparent;desc="00-11111111111111111111111111111111-[0-9a-f]{16}-01", db;dur=12$/);
    await settle(() => server().length === 1);
    expect(st).toContain(server()[0]!.spanId);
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
});
