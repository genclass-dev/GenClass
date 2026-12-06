// The platform's record model (src/platform/model.ts): what is kept of a record, whatever dialect sent it.
import { describe, expect, it } from "vitest";
import { addRecords, batchSize, cleanAttrs, cleanCheckIn, cleanError, cleanFrames, cleanLog, cleanMetric, cleanRoute, cleanSession, cleanSpan, cleanTarget, cleanTime, cleanVital, emptyBatch, hexId, INGEST_SCHEMA, LIMITS, PAST_MS, PRIVATE_KEY, readIngest, sidDigest, sqlShape } from "../src/platform/model.js";
import { otlpToBatches } from "../src/platform/otlp.js";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const TRACE = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";

describe("platform model: ids, times, routes", () => {
  it("keeps only well-formed trace and span ids", () => {
    expect(hexId(TRACE.toUpperCase(), 32)).toBe(TRACE);
    expect(hexId(SPAN, 16)).toBe(SPAN);
    expect(hexId("0".repeat(32), 32)).toBeUndefined();
    expect(hexId(`${TRACE}0`, 32)).toBeUndefined();
    expect(hexId("zz".repeat(8), 16)).toBeUndefined();
    expect(hexId(5, 16)).toBeUndefined();
  });

  it("uses the collector's time for a record far from its clock", () => {
    expect(cleanTime(NOW - 1000, NOW)).toBe(NOW - 1000);
    expect(cleanTime(NOW - PAST_MS - 1, NOW)).toBe(NOW);
    expect(cleanTime(NOW + 3_600_000, NOW)).toBe(NOW);
    expect(cleanTime("yesterday", NOW)).toBe(NOW);
  });

  it("keeps a route's shape and never its ids, host or query", () => {
    expect(cleanRoute("https://shop.example.com/orders/48213/items?token=abc#top")).toBe("/orders/:id/items");
    expect(cleanRoute("/users/9f8e7d6c5b4a/profile")).toBe("/users/:id/profile");
    expect(cleanRoute("/users/:id")).toBe("/users/:id");
    expect(cleanRoute("/users/{userId}/posts/[slug]")).toBe("/users/{userId}/posts/[slug]");
    expect(cleanRoute("/invite/jo@example.com")).toBe("/invite/:id");
    expect(cleanRoute("checkout")).toBe("/checkout");
    expect(cleanRoute("")).toBeUndefined();
  });

  it("takes the literals out of a database statement", () => {
    expect(sqlShape("SELECT * FROM users WHERE email = 'jo@example.com' AND age > 30")).toBe("SELECT * FROM users WHERE email = ? AND age > ?");
    expect(sqlShape("INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')")).toBe("INSERT INTO t (a, b) VALUES (?), (?)");
    expect(sqlShape('SELECT "id" FROM "orders" WHERE id IN (1, 2, 3) AND ref = $1')).toBe('SELECT "id" FROM "orders" WHERE id IN (?) AND ref = ?');
    expect(sqlShape("x".repeat(5000))!.length).toBeLessThanOrEqual(300);
  });

  it("keeps a selector's shape and no attribute values but a test id", () => {
    expect(cleanTarget('button#buy.primary[data-testid="pay"][title="Pay 40 dollars"]')).toBe('button#buy.primary[data-testid="pay"]');
    expect(cleanTarget("div > p")).toBe("div > p");
  });
});

describe("platform model: errors", () => {
  it("keeps the type, a scrubbed message, frames with columns and the links", () => {
    const e = cleanError(
      {
        type: "TypeError",
        message: "Cannot read properties of undefined (reading 'id') at https://shop.example.com/cart?session=abc for jo@example.com",
        level: "error",
        handled: false,
        frames: [
          { fn: "render", file: "https://shop.example.com/assets/index-4f3a2b1c.js?v=2", line: 10, col: 2000, app: true, vars: { password: "x" } },
          { fn: "loadCart", file: "/Users/mehar/app/src/cart.ts", line: 44, col: 7 },
        ],
        ts: NOW - 5,
        route: "/cart/8812",
        traceId: TRACE,
        spanId: SPAN,
        rec: "0123456789abcdef",
        recAt: 4200,
        first: true,
        crumbs: [
          { ago: 900, kind: "nav", label: "/cart/8812?x=1" },
          { ago: 400, kind: "click", label: 'button[data-testid="pay"][aria-label="Pay Jo"]' },
          { ago: 300, kind: "request", label: "post /api/orders/771?key=1", status: 500, ms: 120 },
          { ago: 1, kind: "log", label: "error" },
        ],
        debugIds: { "https://shop.example.com/assets/index-4f3a2b1c.js": "A1B2C3D4-0000-4000-8000-123456789abc", "x.js": "nope" },
        fingerprint: ["checkout", "cart-null"],
        user: { email: "jo@example.com" },
        request: { cookies: "sid=1" },
      },
      NOW,
    )!;
    expect(e.type).toBe("TypeError");
    expect(e.message).not.toContain("jo@example.com");
    expect(e.message).not.toContain("session=abc");
    expect(e.handled).toBe(false);
    expect(e.frames).toEqual([
      { fn: "render", file: "assets/index-4f3a2b1c.js", line: 10, col: 2000, app: true },
      { fn: "loadCart", file: "~/app/src/cart.ts", line: 44, col: 7 },
    ]);
    expect(e.route).toBe("/cart/:id");
    expect(e.traceId).toBe(TRACE);
    expect(e.spanId).toBe(SPAN);
    expect(e.rec).toBe("0123456789abcdef");
    expect(e.recAt).toBe(4200);
    expect(e.first).toBe(true);
    expect(e.crumbs).toEqual([
      { ago: 900, kind: "nav", label: "/cart/:id" },
      { ago: 400, kind: "click", label: 'button[data-testid="pay"]' },
      { ago: 300, kind: "request", label: "POST /api/orders/:id", status: 500, ms: 120 },
      { ago: 1, kind: "log", label: "error" },
    ]);
    expect(e.debugIds).toEqual({ "assets/index-4f3a2b1c.js": "a1b2c3d4-0000-4000-8000-123456789abc" });
    expect(e.fingerprint).toEqual(["checkout", "cart-null"]);
    expect(JSON.stringify(e)).not.toMatch(/password|cookies|jo@example/);
  });

  it("needs a type or a message, and bounds the frames", () => {
    expect(cleanError({}, NOW)).toBeNull();
    expect(cleanError({ message: "boom" }, NOW)!.type).toBe("Error");
    const many = Array.from({ length: 200 }, (_, i) => ({ fn: `f${i}`, file: "a.js", line: i + 1 }));
    const kept = cleanFrames(many);
    expect(kept).toHaveLength(50);
    expect(kept[49]!.fn).toBe("f199");
  });
});

describe("platform model: spans, logs, metrics", () => {
  it("names an HTTP span by method and route and keeps only known attributes", () => {
    const s = cleanSpan(
      {
        traceId: TRACE,
        spanId: SPAN,
        parentId: "00f067aa0ba902b7",
        name: "GET https://api.example.com/users/42?token=abc",
        kind: "client",
        op: "http",
        start: NOW - 250,
        ms: 240.5,
        status: "error",
        service: "web",
        attrs: { "http.request.method": "get", "url.path": "/users/42?token=abc", "http.response.status_code": "503", "server.address": "api.example.com:443", "user.email": "jo@example.com", authorization: "Bearer x" },
        link: { traceId: "1".repeat(32), spanId: "2".repeat(16) },
      },
      NOW,
    )!;
    expect(s.name).toBe("GET /users/:id");
    expect(s.attrs).toEqual({ method: "GET", route: "/users/:id", status: 503, host: "api.example.com" });
    expect(s.link).toEqual({ traceId: "1".repeat(32), spanId: "2".repeat(16) });
    expect(s.status).toBe("error");
    expect(s.ms).toBe(240.5);
    expect(JSON.stringify(s)).not.toMatch(/jo@|Bearer|token=/);
  });

  it("names a database span by its statement's shape", () => {
    const s = cleanSpan({ traceId: TRACE, spanId: SPAN, name: "pg.query", op: "db", start: NOW, ms: 3, attrs: { "db.system": "postgresql", "db.statement": "SELECT * FROM orders WHERE user_id = 77" } }, NOW)!;
    expect(s.name).toBe("SELECT * FROM orders WHERE user_id = ?");
    expect(s.attrs).toEqual({ db: "postgresql", "db.query": "SELECT * FROM orders WHERE user_id = ?" });
  });

  it("drops a span without valid ids and a parent that is the span itself", () => {
    // the op is a short class, as the Sentry and OTLP adapters keep it: a native SDK's dotted op becomes its first part
    expect(cleanSpan({ traceId: TRACE, spanId: SPAN, name: "GET /api/orders/:id", op: "http.server", start: NOW, ms: 2 }, NOW)!.op).toBe("http");
    expect(cleanSpan({ traceId: TRACE, spanId: SPAN, name: "q", op: "DB.Query", start: NOW, ms: 2 }, NOW)!.op).toBe("db");
    expect(cleanSpan({ traceId: TRACE, spanId: SPAN, name: "load", op: "pageload", start: NOW, ms: 2 }, NOW)!.op).toBe("pageload");
    expect(cleanSpan({ traceId: "x", spanId: SPAN, name: "a" }, NOW)).toBeNull();
    expect(cleanSpan({ traceId: TRACE, spanId: SPAN, parentId: SPAN, name: "a" }, NOW)!.parentId).toBeUndefined();
    expect(cleanAttrs({ nothing: 1 })).toBeUndefined();
  });

  it("scrubs a log line and keeps short attributes", () => {
    const l = cleanLog({ ts: NOW, level: "warn", body: "retrying https://pay.example.com/v1/charge?key=sk_live_1 for jo@example.com", attrs: { attempt: 2, ok: false, "bad key": "x", url: "https://a.example.com/x?y=1" }, traceId: TRACE }, NOW)!;
    expect(l.level).toBe("warning");
    expect(l.body).not.toMatch(/sk_live|jo@example/);
    expect(l.attrs).toEqual({ attempt: 2, ok: false, url: "<url>" });
    expect(l.traceId).toBe(TRACE);
    expect(cleanLog({ body: "" }, NOW)).toBeNull();
  });

  it("keeps a metric's name, value and short tags", () => {
    expect(cleanMetric({ name: "checkout.duration", type: "distribution", value: 12.5, unit: "millisecond", tags: { region: "eu", n: 3 }, ts: NOW }, NOW)).toEqual({
      name: "checkout.duration",
      type: "distribution",
      value: 12.5,
      unit: "millisecond",
      tags: { region: "eu", n: "3" },
      ts: NOW,
    });
    expect(cleanMetric({ name: "bad name", value: 1 }, NOW)).toBeNull();
    expect(cleanMetric({ name: "x", value: Number.NaN }, NOW)).toBeNull();
  });
});

describe("platform model: check-ins, sessions, vitals", () => {
  it("reads a check-in with its schedule", () => {
    expect(cleanCheckIn({ slug: "Nightly Export!", status: "ok", id: "A1B2C3D4-0000-4000-8000-123456789abc", ms: 5300, ts: NOW, config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5, maxRuntimeMin: 30, timezone: "America/Toronto" } }, NOW)).toEqual({
      slug: "nightly-export",
      status: "ok",
      id: "a1b2c3d4000040008000123456789abc",
      ms: 5300,
      ts: NOW,
      config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5, maxRuntimeMin: 30, timezone: "America/Toronto" },
    });
    expect(cleanCheckIn({ slug: "job", status: "in_progress", config: { schedule: { type: "interval", value: 15, unit: "minute" } } }, NOW)!.config).toEqual({ schedule: { type: "interval", value: 15, unit: "minute" } });
    expect(cleanCheckIn({ slug: "job", status: "done" }, NOW)).toBeNull();
    expect(cleanCheckIn({ slug: "!!!", status: "ok" }, NOW)).toBeNull();
    expect(cleanCheckIn({ slug: "job", status: "ok", config: { schedule: { type: "crontab", value: "rm -rf /; echo" } } }, NOW)!.config).toBeUndefined();
  });

  it("reads sessions and vitals", () => {
    expect(cleanSession({ status: "crashed", count: 3, ts: NOW }, NOW)).toEqual({ status: "crashed", count: 3, ts: NOW });
    expect(cleanSession({ status: "fine" }, NOW)).toBeNull();
    // a session id is kept only as a one-way digest; one that is not 32 hex characters (dashes aside) is dropped
    const id = "fda00e93-3162-466c-8499-62eaa4d04e2a";
    const s = cleanSession({ status: "errored", count: 9, ts: NOW, sid: id, update: true }, NOW)!;
    expect(s).toEqual({ status: "errored", count: 1, ts: NOW, sid: sidDigest(id.replace(/-/g, "")), update: true });
    expect(JSON.stringify(s)).not.toContain("fda00e93");
    expect(sidDigest("a".repeat(32))).not.toBe(sidDigest("b".repeat(32)));
    expect(cleanSession({ status: "ok", ts: NOW, sid: "not-an-id" }, NOW)).toEqual({ status: "ok", count: 1, ts: NOW });
    const v = cleanVital(
      {
        name: "INP",
        value: 412.345,
        route: "/cart/991",
        ts: NOW,
        device: "mobile",
        target: 'button.pay[aria-label="Pay Jo"]',
        parts: { inputDelay: 300.123, processing: 80, presentation: 32, "bad key": 1 },
        scripts: [{ file: "https://cdn.example.com/vendor/analytics.min.js?id=1", fn: "track", ms: 290.4 }, { ms: 5 }],
      },
      NOW,
    )!;
    expect(v).toEqual({
      name: "INP",
      value: 412.3,
      route: "/cart/:id",
      ts: NOW,
      device: "mobile",
      target: "button.pay",
      parts: { inputDelay: 300.12, processing: 80, presentation: 32 },
      scripts: [{ file: "vendor/analytics.min.js", fn: "track", ms: 290 }],
    });
    expect(cleanVital({ name: "CLS", value: 0.12345678, route: "/" }, NOW)!.value).toBe(0.1235);
    expect(cleanVital({ name: "XYZ", value: 1, route: "/" }, NOW)).toBeNull();
  });
});

describe("platform model: batches", () => {
  it("reads a genclass-ingest/1 body, cleans its header and counts what it drops", () => {
    const b = readIngest(
      {
        schema: INGEST_SCHEMA,
        source: "node",
        sdk: "genclass-node/0.1.0",
        service: "api",
        release: "api@1.4.2",
        environment: "production",
        platform: "node",
        errors: [{ type: "RangeError", message: "out of range", frames: [] }, {}],
        spans: [{ traceId: TRACE, spanId: SPAN, name: "work", start: NOW, ms: 1 }],
        logs: [{ body: "hello" }],
        metrics: [{ name: "jobs", value: 1 }],
        checkins: [{ slug: "job", status: "ok" }],
        sessions: [{ status: "ok", count: 10 }],
        vitals: [],
      },
      NOW,
    )!;
    expect(b.source).toBe("node");
    expect(b.release).toBe("api@1.4.2");
    expect(b.errors).toHaveLength(1);
    expect(b.dropped).toEqual({ errors: 1 });
    expect(batchSize(b)).toBe(6);
    expect(readIngest({ schema: "other" }, NOW)).toBeNull();
    expect(readIngest("x", NOW)).toBeNull();
    expect(readIngest({ schema: INGEST_SCHEMA, source: "martian" }, NOW)!.source).toBe("other");
  });

  it("stops at each kind's limit", () => {
    const b = addRecords(emptyBatch("otlp"), { logs: Array.from({ length: LIMITS.logs + 7 }, (_, i) => ({ body: `line ${i}` })) }, NOW);
    expect(b.logs).toHaveLength(LIMITS.logs);
    expect(b.dropped.logs).toBe(7);
  });

  it("is bounded on hostile input", () => {
    const big = "a".repeat(200_000);
    const t0 = performance.now();
    const b = readIngest(
      {
        schema: INGEST_SCHEMA,
        errors: Array.from({ length: 20 }, () => ({ type: big, message: `${"'".repeat(50_000)}${big}`, frames: Array.from({ length: 500 }, () => ({ fn: big, file: `https://${big}/${big}.js` })) })),
        spans: Array.from({ length: 500 }, () => ({ traceId: TRACE, spanId: SPAN, name: big, attrs: { "db.statement": `SELECT '${"\\'".repeat(20_000)}` } })),
        logs: Array.from({ length: 500 }, () => ({ body: `${"?a=".repeat(30_000)}`, attrs: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, big])) })),
      },
      NOW,
    )!;
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(b.errors[0]!.type.length).toBeLessThanOrEqual(60);
    expect(b.spans).toHaveLength(500);
  });
});

describe("platform model: what the reviews found", () => {
  it("never takes an inherited name for an attribute", () => {
    expect(cleanAttrs(JSON.parse('{"__proto__":"x","constructor":"y","toString":"z","method":"get"}'))).toEqual({ method: "GET" });
  });

  it("reads a numbered placeholder as one value", () => {
    expect(sqlShape("SELECT * FROM t WHERE a = $12 AND b = 7 AND c3 = $1")).toBe("SELECT * FROM t WHERE a = ? AND b = ? AND c3 = ?");
  });

  it("gives an OpenTelemetry fetch span its route and host from its address, never the address", () => {
    const s = cleanSpan({ traceId: TRACE, spanId: SPAN, name: "HTTP GET", kind: "client", attrs: { "http.method": "GET", "url.full": "https://api.example.com/orders/48213?token=abc" } }, NOW)!;
    expect(s.name).toBe("GET /orders/:id");
    expect(s.attrs).toEqual({ method: "GET", route: "/orders/:id", host: "api.example.com" });
    expect(JSON.stringify(s)).not.toMatch(/48213|token/);
    // a template wins over the address, and an explicit route over both
    expect(cleanAttrs({ "url.full": "https://x.example/orders/1", "url.template": "/orders/{id}" })!.route).toBe("/orders/{id}");
    expect(cleanAttrs({ "url.full": "https://x.example/orders/1", "http.route": "/orders/:orderId" })!.route).toBe("/orders/:orderId");
  });

  it("reads no more of a long field than it can keep", () => {
    // a real body is at most 4 MiB once decoded: the most text the cleaners can be given at once
    const big = "a b ".repeat(50_000);
    const body = JSON.stringify({
      schema: INGEST_SCHEMA,
      logs: Array.from({ length: 500 }, () => ({ body: big.slice(0, 2000), attrs: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, big.slice(0, 380)])) })),
    });
    expect(body.length).toBeLessThan(4 * 1024 * 1024);
    const t0 = performance.now();
    const b = readIngest(JSON.parse(body), NOW)!;
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(b.logs).toHaveLength(500);
    expect(String(b.logs[0]!.attrs!.k0).length).toBeGreaterThan(190);
  });
});

describe("platform model: log attributes and metric tags that name a person, a client or a secret (PRIVACY.md; rule 15)", () => {
  /** Who is using the app, and what their browser sent: none of it is ever kept, from any SDK. */
  const PRIVATE: Record<string, string> = {
    "client.address": "203.0.113.7",
    "enduser.id": "alice-1234",
    "user.name": "Alice Smith",
    "http.request.header.cookie": "sid=abcdef123456",
    "http.request.header.authorization": "Basic YWxpY2U6aHVudGVyMg==",
    "user_agent.original": "Mozilla/5.0 (Macintosh)",
    // the one-word forms a Node app logs (pino-http's req.remoteAddress): a bare IP address in a value is not scrubbed
    "req.remoteAddress": "198.51.100.4",
    userId: "bob-5678",
  };
  const ORDINARY = { region: "eu", "payment.provider": "stripe" };
  const SECRETS = /203\.0\.113\.7|198\.51\.100\.4|alice|Alice|bob-|sid=|Basic|Mozilla/;
  const otlpAttrs = (o: Record<string, string>) => Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: v } }));
  const nanos = String(BigInt(NOW) * 1_000_000n);

  it("PRIVATE_KEY matches each of them, and not the names apps use for what they measure", () => {
    for (const k of Object.keys(PRIVATE)) expect(PRIVATE_KEY.test(k), k).toBe(true);
    // the other examples docs/platform/PROTOCOL.md section 4 gives
    for (const k of ["session.id", "host.name", "client_ip", "user_email", "auth.token", "db.password", "stripe.api_key"]) expect(PRIVATE_KEY.test(k), k).toBe(true);
    // an address or a person in one word, as Node apps and proxies name them
    for (const k of ["remoteAddress", "remote_address", "clientIp", "req.clientIp", "x-forwarded-for", "xForwardedFor", "userId", "req.userId", "userName", "username", "userEmail"]) expect(PRIVATE_KEY.test(k), k).toBe(true);
    for (const k of ["region", "payment.provider", "order.id", "attempt", "retry", "duration.ms", "env", "button", "code", "db", "job", "route", "method", "status", "host", "url", "zip", "shipping", "forwarding", "userCount", "remote", "address.country"]) expect(PRIVATE_KEY.test(k), k).toBe(false);
    // bounded: the longest name it is tried on (100 characters), made of the separators every alternative reads
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) PRIVATE_KEY.test("._-i".repeat(25));
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it("from genclass-ingest/1 (the runtime, @genclass/node, the Python package): dropped from log attributes and metric tags", () => {
    const b = readIngest(
      {
        schema: INGEST_SCHEMA,
        source: "node",
        logs: [{ body: "login", attrs: { ...PRIVATE, ...ORDINARY } }],
        metrics: [{ name: "logins", value: 1, tags: { ...PRIVATE, ...ORDINARY } }],
      },
      NOW,
    )!;
    expect(b.logs[0]!.attrs).toEqual(ORDINARY);
    expect(b.metrics[0]!.tags).toEqual(ORDINARY);
    expect(JSON.stringify(b)).not.toMatch(SECRETS);
    // the cleaners themselves, whatever the dialect handed them
    expect(cleanLog({ body: "x", attrs: PRIVATE }, NOW)!.attrs).toBeUndefined();
    expect(cleanMetric({ name: "x", value: 1, tags: PRIVATE }, NOW)!.tags).toBeUndefined();
  });

  it("from an OpenTelemetry exporter (otlp.ts): dropped from log attributes and metric data points' attributes", () => {
    const logs = otlpToBatches(
      "logs",
      { resourceLogs: [{ resource: { attributes: otlpAttrs({ "service.name": "api" }) }, scopeLogs: [{ logRecords: [{ timeUnixNano: nanos, severityNumber: 9, body: { stringValue: "request handled" }, attributes: otlpAttrs({ ...PRIVATE, ...ORDINARY }) }] }] }] },
      NOW,
    );
    expect(logs[0]!.logs).toHaveLength(1);
    expect(logs[0]!.logs[0]!.attrs).toEqual(ORDINARY);
    expect(JSON.stringify(logs)).not.toMatch(SECRETS);
    const metrics = otlpToBatches(
      "metrics",
      { resourceMetrics: [{ resource: { attributes: [] }, scopeMetrics: [{ metrics: [{ name: "logins", sum: { aggregationTemporality: 1, dataPoints: [{ asInt: "1", timeUnixNano: nanos, attributes: otlpAttrs({ ...PRIVATE, ...ORDINARY }) }] } }] }] }] },
      NOW,
    );
    expect(metrics[0]!.metrics).toHaveLength(1);
    expect(metrics[0]!.metrics[0]!.tags).toEqual(ORDINARY);
    expect(JSON.stringify(metrics)).not.toMatch(SECRETS);
  });
});

