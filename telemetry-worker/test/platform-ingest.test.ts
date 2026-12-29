// The platform's routes end to end through the worker's own handler (src/collector.ts handle; src/platform/ingest.ts,
// stores.ts, lifecycle.ts; docs/platform/PROTOCOL.md): what GenClass's SDKs post to /v1/ingest, what an OpenTelemetry
// exporter posts, and what a Sentry SDK posts all reach the same stores through model.ts's cleaners; the answers are
// what each SDK expects; an app's rows go with the app; the crons sweep and check.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import worker from "../src/index.js";
import { forgetPlatform, KEEP_DAYS, MONITOR_CRON } from "../src/platform/lifecycle.js";
import { INGEST_SCHEMA } from "../src/platform/model.js";
import { d1 } from "./d1.js";

const NOW = new Date("2026-12-05T12:00:00Z");
const T = NOW.getTime();
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const ROOT = "00f067aa0ba902b7";
const CHILD = "00f067aa0ba902b8";
const enc = new TextEncoder();

async function world(over: Partial<Env> = {}) {
  const sql = d1();
  const env: Env = { BUCKET: { async put() {} }, DB: sql.api, ...over };
  const p = await createProject(sql.api, "Shop", new Date("2026-11-20T00:00:00Z"));
  const post = (path: string, body: BodyInit, headers: Record<string, string>, now: Date = NOW) =>
    handle(new Request(`https://genclass.dev${path}`, { method: "POST", body, headers }), env, { now: () => now, uuid: () => "00000000-0000-4000-8000-000000000001" });
  const count = (table: string) => Number(sql.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE token = ?`, p.token)[0]!.n);
  return { sql, env, p, post, count };
}

/** What @genclass/node sends after one failed request: an error in a trace, its spans, a log line, a metric, a job's check-in, a session. */
function nodeBody(token?: string) {
  return {
    schema: INGEST_SCHEMA,
    ...(token ? { token } : {}),
    source: "node",
    sdk: "genclass.node/0.1.0",
    service: "api",
    release: "api@1.4.2",
    environment: "production",
    errors: [
      {
        type: "TypeError",
        message: "Cannot read properties of undefined (reading 'total') for jo@example.com",
        level: "error",
        handled: false,
        ts: T - 1000,
        route: "/api/orders/48213",
        traceId: TRACE,
        spanId: ROOT,
        frames: [
          { fn: "handler", file: "/srv/app/node_modules/express/lib/router.js", line: 10 },
          { fn: "totalOf", file: "/srv/app/src/orders.ts", line: 42, col: 7, app: true },
        ],
      },
    ],
    spans: [
      { traceId: TRACE, spanId: ROOT, name: "GET /api/orders/:id", kind: "server", start: T - 1200, ms: 180, status: "error", attrs: { method: "GET", route: "/api/orders/:id", status: 500 } },
      { traceId: TRACE, spanId: CHILD, parentId: ROOT, name: "SELECT", kind: "client", op: "db", start: T - 1150, ms: 120, status: "ok", attrs: { db: "postgresql", "db.query": "SELECT * FROM orders WHERE id = 48213 AND email = 'jo@example.com'" } },
    ],
    logs: [{ ts: T - 900, level: "error", body: "order 48213 failed for jo@example.com", traceId: TRACE, spanId: ROOT, attrs: { orderId: 48213 } }],
    metrics: [{ name: "orders.failed", type: "counter", value: 1, ts: T - 900, tags: { region: "ca" } }],
    checkins: [{ slug: "nightly-export", status: "ok", ms: 3200, ts: T - 800, config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5 } }],
    sessions: [{ status: "errored", count: 1, ts: T - 700 }],
  };
}

const bearer = (token: string, more: Record<string, string> = {}) => ({ "content-type": "application/json", authorization: `Bearer ${token}`, ...more });

beforeEach(() => resetTokenCache());
afterEach(() => vi.useRealTimers());

describe("POST /v1/ingest: genclass-ingest/1 (PROTOCOL.md 2)", () => {
  it("stores every kind of record for the app whose key it names, and answers what was accepted", async () => {
    const w = await world();
    const res = await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(w.p.token));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, accepted: { errors: 1, spans: 2, logs: 1, metrics: 1, checkins: 1, sessions: 1 }, dropped: {} });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(w.count("issues")).toBe(1);
    expect(w.count("traces")).toBe(1);
    expect(w.count("logs")).toBe(1);
    expect(w.count("monitors")).toBe(1);
    expect(w.count("release_sessions")).toBe(1);
    expect(w.count("perf_hist")).toBeGreaterThan(0);
    // what was kept is what model.ts keeps: no e-mail anywhere; no id in a route or a value in a statement (a log
    // line is the app's own text: its numbers stay, its addresses, secrets and e-mails are taken out)
    const tables = w.sql.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => String(t.name));
    const dump = (list: string[]) => list.map((t) => JSON.stringify(w.sql.rows(`SELECT * FROM "${t}"`))).join("\n");
    expect(dump(tables)).not.toContain("jo@example.com");
    expect(dump(tables.filter((t) => t !== "logs"))).not.toContain("48213");
    const issue = w.sql.rows("SELECT title, culprit FROM issues WHERE token = ?", w.p.token)[0]!;
    expect(issue).toEqual({ title: "TypeError", culprit: "totalOf (srv/app/src/orders.ts)" });
  });

  it("takes the key from x-genclass-key, ?key= or the body's token, gzip too; /api/v1/ingest is the same route", async () => {
    const w = await world();
    const ok = [
      await w.post("/v1/ingest", JSON.stringify(nodeBody()), { "content-type": "application/json", "x-genclass-key": w.p.token }),
      await w.post(`/api/v1/ingest?key=${w.p.token}`, JSON.stringify(nodeBody()), { "content-type": "text/plain" }),
      await w.post("/v1/ingest", JSON.stringify(nodeBody(w.p.token)), { "content-type": "text/plain" }),
      await w.post("/v1/ingest", gzipSync(enc.encode(JSON.stringify(nodeBody()))), bearer(w.p.token, { "content-encoding": "gzip" })),
    ];
    expect(ok.map((r) => r.status)).toEqual([202, 202, 202, 202]);
    expect(Number(w.sql.rows("SELECT events FROM issues WHERE token = ?", w.p.token)[0]!.events)).toBe(4);
  });

  it("keeps nothing for a key that is no app's, and says why for a body it cannot read", async () => {
    const w = await world();
    const stranger = "gc_0123456789abcdefghijkl";
    expect((await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(stranger))).status).toBe(403);
    expect((await w.post("/v1/ingest", JSON.stringify(nodeBody()), { "content-type": "application/json" })).status).toBe(403);
    expect((await w.post("/v1/ingest", "{nope", bearer(w.p.token))).status).toBe(400);
    expect((await w.post("/v1/ingest", JSON.stringify({ schema: "other/1" }), bearer(w.p.token))).status).toBe(400);
    expect((await w.post("/v1/ingest", "x".repeat(1024 * 1024 + 1), bearer(w.p.token))).status).toBe(413);
    expect(w.count("issues") + w.count("traces") + w.count("logs")).toBe(0);
    const pre = await handle(new Request("https://genclass.dev/v1/ingest", { method: "OPTIONS" }), w.env, { now: () => NOW });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toContain("authorization");
  });

  it("an app with no web page is connected by its first request, and its errors reach the overview and Problems", async () => {
    const w = await world();
    const project = () => w.sql.rows("SELECT first_event, last_event FROM projects WHERE token = ?", w.p.token)[0]!;
    expect(project().first_event).toBeNull();
    const hello = { schema: INGEST_SCHEMA, source: "other", sdk: "genclass-apple/0.1.0", platform: "ios", release: "Harbor@2.4.0+118", sessions: [{ sid: "a".repeat(32), status: "ok", ts: T }] };
    expect((await w.post("/v1/ingest", JSON.stringify(hello), bearer(w.p.token))).status).toBe(202);
    expect(project()).toEqual({ first_event: NOW.toISOString(), last_event: NOW.toISOString() });
    expect(w.sql.rows("SELECT * FROM errors WHERE token = ?", w.p.token)).toEqual([]);
    const crash = JSON.stringify({ ...hello, sessions: [], errors: [{ type: "Fatal error", message: "Index out of range", level: "fatal", handled: false, ts: T, frames: [{ fn: "Clinic.save(_:)", file: "Sources/Clinic.swift", line: 21, app: true }] }] });
    // sent twice, as a phone does when the answer is lost: one error
    for (let i = 0; i < 2; i++) expect((await w.post("/v1/ingest", crash, bearer(w.p.token))).status).toBe(202);
    expect(w.sql.rows("SELECT type, place, message, handled, platform FROM errors WHERE token = ?", w.p.token)).toEqual([{ type: "Fatal error", place: "Clinic.save(_:) (Sources/Clinic.swift)", message: "Index out of range", handled: 0, platform: "ios" }]);
    expect(Number(w.sql.rows("SELECT SUM(count) AS n FROM daily WHERE token = ? AND metric = 'errors'", w.p.token)[0]!.n)).toBe(1);
  });

  it("a page's own errors are not counted a second time there", async () => {
    const w = await world();
    const page = { schema: INGEST_SCHEMA, source: "browser", errors: [{ type: "TypeError", message: "x is undefined", ts: T }] };
    expect((await w.post("/v1/ingest", JSON.stringify(page), bearer(w.p.token))).status).toBe(202);
    expect(w.sql.rows("SELECT * FROM errors WHERE token = ?", w.p.token)).toEqual([]);
  });

  it("answers 429 with Retry-After past the per app and address limit, and stores nothing then", async () => {
    let calls = 0;
    const w = await world({ LIMIT: { limit: async () => ({ success: ++calls > 1 ? false : true }) } });
    expect((await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(w.p.token))).status).toBe(202);
    const res = await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(w.p.token));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(Number(w.sql.rows("SELECT events FROM issues WHERE token = ?", w.p.token)[0]!.events)).toBe(1);
  });
});

describe("OTLP/HTTP: /v1/traces, /v1/logs, /v1/metrics (PROTOCOL.md 6)", () => {
  const otlpTraces = {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout" } }] },
        scopeSpans: [
          {
            spans: [
              {
                traceId: TRACE,
                spanId: ROOT,
                name: "HTTP GET",
                kind: 3,
                startTimeUnixNano: String(BigInt(T - 500) * 1_000_000n),
                endTimeUnixNano: String(BigInt(T - 200) * 1_000_000n),
                attributes: [
                  { key: "http.request.method", value: { stringValue: "GET" } },
                  { key: "url.full", value: { stringValue: "https://api.example.com/orders/48213?token=abc" } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  it("stores an exporter's spans under the endpoint PROTOCOL.md gives, named by method and route, never the address", async () => {
    const w = await world();
    for (const path of ["/api/v1/otlp/v1/traces", "/v1/traces"]) {
      const res = await w.post(path, JSON.stringify(otlpTraces), bearer(w.p.token));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(await res.json()).toEqual({});
    }
    const rows = JSON.stringify(w.sql.rows("SELECT * FROM trace_parts"));
    expect(rows).toContain("GET /orders/:id");
    expect(rows).not.toMatch(/48213|token=abc/);
  });

  it("answers errors as google.rpc.Status in the request's own encoding", async () => {
    const w = await world();
    const bad = await w.post("/v1/traces", "{}", { "content-type": "text/plain", authorization: `Bearer ${w.p.token}` });
    expect(bad.status).toBe(415);
    const pb = await w.post("/v1/traces", new Uint8Array([0xff]), { "content-type": "application/x-protobuf", authorization: "Bearer gc_0123456789abcdefghijkl" });
    expect(pb.status).toBe(403);
    expect(pb.headers.get("content-type")).toBe("application/x-protobuf");
  });
});

describe("a Sentry SDK's envelope reaches the platform's stores too (collector.ts sentryIngest)", () => {
  /** An envelope as sentry-javascript writes it: no lengths, no final line break. */
  const jsEnvelope = (items: [Record<string, unknown>, Record<string, unknown>][]) =>
    [JSON.stringify({ event_id: "9ec79c33ec9942ab8353589fcb2e04dc", sent_at: NOW.toISOString(), sdk: { name: "sentry.javascript.node", version: "11.23.0" } }), ...items.flatMap(([h, p]) => [JSON.stringify(h), JSON.stringify(p)])].join("\n");

  it("an error keeps its old row (rule 14) and becomes an issue; a transaction becomes a trace; a check-in a job", async () => {
    const w = await world();
    const body = jsEnvelope([
      [{ type: "event" }, { event_id: "9ec79c33ec9942ab8353589fcb2e04dc", timestamp: T / 1000, platform: "node", release: "api@2.0.0", exception: { values: [{ type: "RangeError", value: "bad total", stacktrace: { frames: [{ function: "sum", filename: "/srv/app/src/cart.js", lineno: 9, in_app: true }] } }] } }],
      [
        { type: "transaction" },
        { type: "transaction", transaction: "GET /api/cart/:id", start_timestamp: (T - 400) / 1000, timestamp: (T - 100) / 1000, contexts: { trace: { trace_id: TRACE, span_id: ROOT, op: "http.server", status: "ok" } }, spans: [{ trace_id: TRACE, span_id: CHILD, parent_span_id: ROOT, op: "db.query", description: "SELECT * FROM carts WHERE id = 7", start_timestamp: (T - 350) / 1000, timestamp: (T - 150) / 1000 }] },
      ],
      [{ type: "check_in" }, { check_in_id: "83a7c03ed0a04e1b97e2e3b18d38f244", monitor_slug: "cleanup", status: "error", duration: 2.5 }],
    ]);
    const res = await w.post("/api/1/envelope/", body, { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${w.p.token}, sentry_client=sentry.javascript.node/11.23.0` });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "9ec79c33ec9942ab8353589fcb2e04dc" });
    expect(res.headers.get("access-control-expose-headers")).toContain("x-sentry-rate-limits");
    expect(w.count("errors")).toBe(1);
    expect(w.count("issues")).toBe(1);
    expect(w.count("traces")).toBe(1);
    expect(w.count("monitors")).toBe(1);
    expect(JSON.stringify(w.sql.rows("SELECT * FROM trace_parts"))).not.toContain("= 7");
  });
});

describe("an app's platform rows go with the app; the crons sweep and check (lifecycle.ts)", () => {
  it("forgetPlatform deletes every store's rows of that app and no other's", async () => {
    const w = await world();
    const other = await createProject(w.sql.api, "Other", NOW);
    await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(w.p.token));
    await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(other.token));
    // the app's settings row (a sealed Sentry DSN, migration 0058) and its alert rows (migration 0059)
    for (const token of [w.p.token, other.token]) {
      w.sql.db.prepare("INSERT INTO platform_settings (token, upstream, upstream_account, upstream_host, upstream_project, upstream_set) VALUES (?, 'v1.sealed', 'acct', 'o1.ingest.sentry.io', '42', ?)").run(token, NOW.toISOString());
      w.sql.db.prepare("INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?, 'job', 'nightly-export', 'failing', ?, 1)").run(token, NOW.toISOString());
    }
    await forgetPlatform(w.sql.api, w.env.BUCKET, [w.p.token]);
    for (const t of ["issues", "issue_events", "traces", "trace_parts", "logs", "monitors", "release_sessions", "perf_hist", "platform_settings", "platform_alerts"]) {
      expect(Number(w.sql.rows(`SELECT COUNT(*) AS n FROM ${t} WHERE token = ?`, w.p.token)[0]!.n), t).toBe(0);
    }
    expect(Number(w.sql.rows("SELECT COUNT(*) AS n FROM issues WHERE token = ?", other.token)[0]!.n)).toBe(1);
    for (const t of ["platform_settings", "platform_alerts"]) expect(Number(w.sql.rows(`SELECT COUNT(*) AS n FROM ${t} WHERE token = ?`, other.token)[0]!.n), t).toBe(1);
  });

  it("the daily cron deletes what is past PRIVACY.md's retention; the minute cron finds a job that missed its run", async () => {
    const w = await world();
    await w.post("/v1/ingest", JSON.stringify(nodeBody()), bearer(w.p.token));
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
    // the nightly job ran on 5 December; its next run was due at 03:00 on the 6th, with 5 minutes' margin
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 6, 3, 30) });
    await worker.scheduled({ cron: MONITOR_CRON }, w.env, ctx);
    await Promise.all(waits.splice(0));
    expect(w.sql.rows("SELECT status FROM monitor_runs WHERE token = ?", w.p.token).map((r) => r.status)).toContain("missed");
    // past the logs' 7 days and the traces' 14, before the issues' 90
    vi.setSystemTime(T + (KEEP_DAYS.traces + 1) * 86_400_000);
    await worker.scheduled({ cron: "17 3 * * *" }, w.env, ctx);
    await Promise.all(waits.splice(0));
    expect(w.count("logs")).toBe(0);
    expect(w.count("traces")).toBe(0);
    expect(w.count("issues")).toBe(1);
  });
});
