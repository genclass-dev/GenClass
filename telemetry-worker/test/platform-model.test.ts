// The platform's record model (src/platform/model.ts): what is kept of a record, whatever dialect sent it.
import { describe, expect, it } from "vitest";
import { addRecords, batchSize, cleanAttrs, cleanCheckIn, cleanError, cleanFrames, cleanLog, cleanMetric, cleanRoute, cleanSession, cleanSpan, cleanTarget, cleanTime, cleanVital, emptyBatch, hexId, INGEST_SCHEMA, LIMITS, PAST_MS, PRIVATE_KEY, privateName, readIngest, sidDigest, sqlShape } from "../src/platform/model.js";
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

describe("platform model: what never stays in a kept text, and how long the cleaners take", () => {
  const span = (o: Record<string, unknown>) => cleanSpan({ traceId: TRACE, spanId: SPAN, start: NOW, ms: 1, ...o }, NOW)!;

  it("reads a job's name to a limit: a million dashes cost nothing", () => {
    const slug = `a${"-".repeat(1_000_000)}a`;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) expect(cleanCheckIn({ slug, status: "ok" }, NOW)!.slug).toBe("a");
    expect(performance.now() - t0).toBeLessThan(500);
    expect(cleanCheckIn({ slug: "  --Nightly Export--  ", status: "ok" }, NOW)!.slug).toBe("nightly-export");
  });

  it("a backtick and a # are read as the statement's own database reads them", () => {
    expect(sqlShape("UPDATE \"posts\" SET \"body\" = 'run `npm i`' WHERE \"id\" = 5", "postgresql")).toBe('UPDATE "posts" SET "body" = ? WHERE "id" = ?');
    expect(sqlShape("SELECT a # b FROM t WHERE x = 5", "postgresql")).toBe("SELECT a # b FROM t WHERE x = ?");
    expect(sqlShape("SELECT serial# FROM v WHERE sid = 5", "oracle")).toBe("SELECT serial# FROM v WHERE sid = ?");
    expect(sqlShape("SELECT * FROM users #secret comment", "mysql")).toBe("SELECT * FROM users");
    expect(sqlShape("SELECT * FROM users # secret comment")).toBe("SELECT * FROM users");
    expect(sqlShape("SELECT q'[it's secret]', nq'{more's here}' FROM dual", "oracle")).toBe("SELECT q?");
    // a quote behind a backslash: whether it ends the text depends on the database's settings, so what follows goes
    expect(sqlShape("SELECT * FROM t WHERE p = 'C:\\' AND r = 'SECRET' AND h = '/*'", "postgresql")).toBe("SELECT * FROM t WHERE p = ?");
    expect(sqlShape("#'SECRET' x SELECT 'a", "mysql")).toBe("?");
    // SQLite takes text in double quotes, so there a backtick still means that they may hold some
    expect(sqlShape('INSERT INTO `t` (`a`) VALUES ("Alice")', "sqlite")).toBe("INSERT INTO `t` (`a`) VALUES (?)");
  });

  it("a statement's values go when it is cut short, in double quotes, in dollar quotes, and behind a quote in a comment", () => {
    // cut before the value ends, by the SDK or by the collector's own limit
    expect(sqlShape("INSERT INTO notes (author, body) VALUES (7, 'My name is Alice Smith and")).toBe("INSERT INTO notes (author, body) VALUES (?, ?");
    expect(sqlShape(`INSERT INTO notes (body) VALUES ('${"Alice Smith ".repeat(400)}')`)).toBe("INSERT INTO notes (body) VALUES (?");
    // a word in double quotes: a value behind a comparison, and everywhere in a database that writes text that way
    expect(sqlShape('SELECT * FROM users WHERE last_name = "Smith"')).toBe("SELECT * FROM users WHERE last_name = ?");
    expect(sqlShape('INSERT INTO users (last_name, city) VALUES ("Smith", "Oslo")', "mysql")).toBe("INSERT INTO users (last_name, city) VALUES (?)");
    expect(sqlShape('INSERT INTO `users` (`last_name`) VALUES ("Smith")')).toBe("INSERT INTO `users` (`last_name`) VALUES (?)");
    expect(sqlShape('{"find":"users","filter":{"name":"Alice","tags":["Bob","Carol"]}}', "mongodb")).toBe('{"find":?,"filter":{"name":?,"tags":[?,?]}}');
    // a quote inside a comment or inside the other kind of quote opens nothing
    expect(sqlShape("/* it's */ SELECT * FROM users WHERE name = 'Alice Smith'")).toBe("SELECT * FROM users WHERE name = ?");
    expect(sqlShape("SELECT * -- it's the owner\nFROM users WHERE name = 'Alice Smith'")).toBe("SELECT * FROM users WHERE name = ?");
    expect(sqlShape(`SELECT "it's", name FROM users WHERE name = 'Alice Smith'`)).toBe("SELECT ?, name FROM users WHERE name = ?");
    expect(sqlShape("SELECT $$Alice Smith$$, $tag$it's Bob$tag$ FROM t WHERE a = $1")).toBe("SELECT ?, ? FROM t WHERE a = ?");
    // a value with an escaped quote; when the quotes do not come out even, nothing behind the first such value is trusted
    expect(sqlShape("INSERT INTO t (a, b) VALUES ('it\\'s Alice', 'x')")).toBe("INSERT INTO t (a, b) VALUES (?)");
    expect(sqlShape("SELECT * FROM files WHERE dir = 'C:\\' AND owner = 'Alice Smith'")).toBe("SELECT * FROM files WHERE dir = ?");
    // a key-value store's statement is a command, and the kind of key
    expect(sqlShape("AUTH hunter2")).toBe("AUTH ?");
    expect(sqlShape("AUTH alice:hunter2", "redis")).toBe("AUTH ?");
    expect(sqlShape("SET cart:48213 opaquevalue EX 60", "redis")).toBe("SET cart:?");
    expect(sqlShape("GET opaquekey", "redis")).toBe("GET ?");
    // each through a span, whatever order the attributes come in
    expect(span({ name: "q", op: "db", attrs: { "db.statement": 'SELECT * FROM u WHERE n IN ("Smith", "Jones")', "db.system": "mysql" } }).attrs).toEqual({ db: "mysql", "db.query": "SELECT * FROM u WHERE n IN (?)" });
  });

  it("a statement keeps its shape: names, placeholders, operators and casts", () => {
    for (const q of [
      'SELECT "a"."id", "b"."name" AS "n" FROM "a" JOIN "b" ON "a"."id" = "b"."a_id" WHERE "b"."x" = ?',
      'INSERT INTO "User" ("id", "email") VALUES (?) RETURNING "id"',
      'UPDATE "t" SET "status" = ?::"OrderStatus" WHERE "id" = ?',
      "SELECT data->>? FROM events WHERE tags @> ? AND data #>> ? IS NOT NULL",
      "SELECT `id` FROM `shop`.`orders` WHERE `ref` = ?",
      "SELECT a - b, c / d FROM t WHERE e = ANY(?)",
    ]) {
      expect(sqlShape(q)).toBe(q);
      // the shape of a shape is itself: an SDK sends one, and the collector reads it again
      expect(sqlShape(sqlShape(q))).toBe(q);
    }
    // sqlc puts the query's name in front; on one line where the comment ends is not known, and the statement stays
    expect(sqlShape("-- name: GetUser :one\nSELECT * FROM users WHERE id = $1")).toBe("SELECT * FROM users WHERE id = ?");
    expect(sqlShape("-- name: GetUser :one SELECT * FROM users WHERE name = 'Alice Smith'")).toBe("-- name: GetUser :one SELECT * FROM users WHERE name = ?");
    expect(sqlShape("-- it's one SELECT * FROM users WHERE name = 'Alice Smith'")).toBe("?");
    expect(sqlShape("-- only a comment\n")).toBeUndefined();
  });

  it("a database span with no statement and one as its name loses its values too", () => {
    expect(span({ name: "SELECT * FROM users WHERE name = 'Alice Smith' AND id = 42", op: "db.sql.active_record" }).name).toBe("SELECT * FROM users WHERE name = ? AND id = ?");
    expect(span({ name: "INSERT INTO u VALUES ('Alice", attrs: { "db.system": "postgresql" } }).name).toBe("INSERT INTO u VALUES (?");
    for (const name of ["pg.query", "redis-GET", "SELECT shop.orders", "prisma:engine:query", "Order.findMany"]) expect(span({ name, op: "db" }).name).toBe(name);
    // a name that is all comment still leaves a span
    expect(span({ name: "/* Alice */", op: "db" }).name).toBe("db");
    expect(cleanSpan({ traceId: TRACE, spanId: SPAN, op: "db", attrs: { db: "mysql" } }, NOW)).toBeNull();
  });

  it("a statement is read once, however its quotes stand", () => {
    const worst = ["'\\", "'", "\\'", "$$", "$a$", "$a", "--", "-- \n", "/*", "/* */", "# ", "`", '"a" ', "(?,", "a'\"`", "1.", " "];
    const t0 = performance.now();
    for (const w of worst) for (let i = 0; i < 100; i++) sqlShape(w.repeat(Math.ceil(4000 / w.length)));
    // 1,700 statements of the longest text read
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it("IP addresses go from log lines, messages and attributes; times, versions and code names stay", () => {
    const body = (s: string) => cleanLog({ body: s }, NOW)!.body;
    expect(body('::ffff:203.0.113.7 - - [29/Dec/2026:10:00:00 +0000] "POST /login HTTP/1.1" 200 12')).toBe('<ip> - - [29/Dec/2026:10:00:00 +0000] "POST /login HTTP/1.1" 200 12');
    expect(body('INFO: 203.0.113.7:52344 - "GET /users HTTP/1.1" 200 OK')).toBe('INFO: <ip>:52344 - "GET /users HTTP/1.1" 200 OK');
    expect(body('Started POST "/login" for 203.0.113.7 at 10:00')).toBe('Started POST "/login" for <ip> at 10:00');
    for (const ip of ["2001:db8:85a3::8a2e:370:7334", "2001:0db8:85a3:0000:0000:8a2e:0370:7334", "fe80::1", "::1", "2001:db8::1:52344"]) expect(body(`from ${ip}, ok`), ip).toBe("from <ip>, ok");
    expect(body("[2001:db8::1]:443 and /198.51.100.4:80.")).toBe("[<ip>]:443 and /<ip>:80.");
    for (const s of ["at 12:30:45 took 00:01:02", "2026-12-29 10:00:00.123", "app v1.2.3.4", "Chrome/131.0.6778.86", "oid 1.3.6.1.4.1", "Foo::Bar and std::dec and add::bee", "a:b:c 1:2", "id::int, 5::text", "sha ab:cd:ef:01:23:45"]) expect(body(s), s).toBe(s);
    expect(cleanError({ message: "connect ETIMEDOUT 203.0.113.7:5432" }, NOW)!.message).toBe("connect ETIMEDOUT <ip>:5432");
    expect(cleanLog({ body: "x", attrs: { peer: "203.0.113.7" } }, NOW)!.attrs).toEqual({ peer: "<ip>" });
    expect(cleanMetric({ name: "x", value: 1, tags: { peer: "2001:db8::1" } }, NOW)!.tags).toEqual({ peer: "<ip>" });
    const t0 = performance.now();
    for (const w of ["1.", "1:", "::", "a:", "255.255.255.", "f", "1:1.1", ":1.1.1"]) for (let i = 0; i < 200; i++) body(w.repeat(2000));
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it("a span's host is a name: no IP address, and never the client's name on a server's span", () => {
    expect(cleanAttrs({ "server.address": "203.0.113.7", method: "GET" })).toEqual({ method: "GET" });
    expect(cleanAttrs({ "url.full": "http://203.0.113.7:8080/orders" })).toEqual({ route: "/orders" });
    expect(span({ name: "GET /", kind: "server", attrs: { "net.peer.name": "cpe-203-0-113-7.isp.example" } }).attrs).toBeUndefined();
    expect(span({ name: "GET /", kind: "client", attrs: { "net.peer.name": "api.example.com" } }).attrs).toEqual({ host: "api.example.com" });
    expect(span({ name: "GET /", kind: "server", attrs: { "net.peer.name": "cpe-203-0-113-7.isp.example", "http.host": "shop.example.com" } }).attrs).toEqual({ host: "shop.example.com" });
  });

  it("a private attribute is private however its name is written", () => {
    const gone = ["accessToken", "access_token", "refreshToken", "idToken", "csrfToken", "userPassword", "newPassword", "clientSecret", "apiSecret", "stripeApiKey", "APIKey", "phoneNumber", "customerPhone", "remoteIp", "sourceIp", "requestIP", "clientIPAddress", "userAgent", "firstName", "last_name", "user", "req.user", "session", "sid", "jwt", "bearer", "otp", "passcode", "cardNumber", "card_number"];
    for (const k of gone) expect(privateName(k), k).toBe(true);
    for (const k of ["orderId", "retryCount", "durationMs", "userCount", "users", "sessions", "tokens", "promptTokens", "tokenizer", "shipping", "zipCode", "tip", "hostGroup", "phoneme", "cardType", "side", "inside", "statusCode", "authorName", "footprint"]) expect(privateName(k), k).toBe(false);
    expect(cleanLog({ body: "signed in", attrs: Object.fromEntries([...gone.slice(0, 20).map((k) => [k, "opaque99"]), ["orderId", "A7"]]) }, NOW)!.attrs).toEqual({ orderId: "A7" });
  });

  it("a route loses tokens, phone numbers, addresses and ids of any spelling, and keeps the names of things", () => {
    expect(cleanRoute("/reset/ImpvIg.Z3Fw1A.3kF0sig9QwE7rTy2UiOp5LkJ8hGf/done")).toBe("/reset/:id/done");
    for (const p of ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc", "+14165550123", "%2B14165550123", "cus_NffrFeUfNV2Hib", "V1StGXR8_Z5jdHi6B-myT", "Jx3Kq9TbW2mZp7RfLd4S", "203.0.113.7", "2001:db8::1", "token=abc"]) expect(cleanRoute(`/a/${p}/b`), p).toBe("/a/:id/b");
    expect(cleanRoute("/cart;jsessionid=ABC123DEF456/items")).toBe("/cart/items");
    for (const r of ["/shop.v1.OrderService/GetOrder", "/google.pubsub.v1beta1.Publisher/Publish", "/api/trpc/orders.getUserProfileById", "/rpc/getUserProfileV2ById", "/api/v2/order-items", "/admin/api/2024-10/orders", "/blog/2026-12-05-hello", "/assets/index-4f3a2b1c.js", "/%E3%81%8A%E7%9F%A5%E3%82%89%E3%81%9B/list", "/oauth2/callback", "/.well-known/security.txt", "/odata/Products(Id=5)"]) expect(cleanRoute(r), r).toBe(r);
    const t0 = performance.now();
    for (const w of ["aA1", "eyJ", "=", ";", "%", "@", ":", "1."]) for (let i = 0; i < 200; i++) cleanRoute(`/${w.repeat(1000)}`);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it("a selector never holds an attribute's text or the page's", () => {
    expect(cleanTarget(`button[title="Send 40 dollars to Alice Smith ${"x".repeat(300)}"].pay`)).toBe("button.pay");
    expect(cleanTarget('a[aria-label="Hi ] Alice Smith"][data-testid="go"]')).toBe('a[data-testid="go"]');
    expect(cleanTarget('a[title="Alice Smith')).toBe("a");
    expect(cleanTarget("button Alice Smith")).toBe("button");
    expect(cleanTarget('p"Alice Smith"')).toBe("p");
    for (const s of ["body > main > img.hero", 'li:nth-child(3) > a#buy.primary[data-testid="pay"]', "nav .menu", "my-element#x"]) expect(cleanTarget(s)).toBe(s);
  });

  it("a Python traceback in a log line keeps its places and its error, not its source lines", () => {
    const trace = 'failed\nTraceback (most recent call last):\n  File "/app/pay.py", line 3, in charge\n    charge(card=SOURCELINE)\n    ~~~~~~^^^^^^^^\n  File "/app/bank.py", line 9, in send\n    raise ValueError(SOURCELINE)\nValueError: no funds';
    const kept = cleanLog({ body: trace }, NOW)!.body;
    expect(kept).toBe('failed Traceback (most recent call last): File "/app/pay.py", line 3, in charge File "/app/bank.py", line 9, in send ValueError: no funds');
    // the same inside a log line that is JSON
    expect(cleanLog({ body: JSON.stringify({ event: "failed", exception: trace }) }, NOW)!.body).not.toContain("SOURCELINE");
    expect(cleanError({ message: trace }, NOW)!.message).not.toContain("SOURCELINE");
    const t0 = performance.now();
    for (const w of ['File "a", line 1\n    ', 'File "', '", line 1\n     ', "\\n    "]) for (let i = 0; i < 100; i++) cleanLog({ body: `File "a", line 1${w.repeat(3000)}` }, NOW);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});
