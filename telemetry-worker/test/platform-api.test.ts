// The platform's read API and settings end to end through the worker's own handler (src/platform/api.ts,
// src/platform/upstream.ts, migration 0059; collector.ts routes them and tees Sentry envelopes; cli.ts the terminal's
// routes): the four ways in and who each lets read or change what, every resource on data an SDK sent, the overview,
// the plan rules, the one-time copy of `errors` into issues, the app's own Sentry DSN (sealed, masked, the copy of
// each envelope), and the round trips the overview waits for.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import { INGEST_SCHEMA } from "../src/platform/model.js";
import { clearSourceMapCache } from "../src/platform/sourcemaps.js";
import { TEE_HEADER } from "../src/platform/sentry-tee.js";
import { clearUpstreamCache, forgetPlatformSettings } from "../src/platform/upstream.js";
import { advance, call, CLI_PLATFORM_FROM, cliToken, createApp, now, ORIGIN, resetClock, sendBatch, setNow, setup, signedIn, type Fetch } from "./account-helpers.js";

const NOW = new Date("2026-12-06T12:00:00Z");
const T = NOW.getTime();
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const ROOT = "00f067aa0ba902b7";
const CHILD = "00f067aa0ba902b8";
const KEY = Buffer.alloc(32, 7).toString("base64");
const DSN_KEY = "abcdef0123456789abcdef0123456789";
const DSN = `https://${DSN_KEY}@o1.ingest.sentry.io/42`;

const body = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

/** What @genclass/node sends after one failed request: an error in a trace, its spans, a log line, a metric, a job's check-in, a session. */
function nodeBody() {
  return {
    schema: INGEST_SCHEMA,
    source: "node",
    sdk: "genclass.node/0.1.0",
    service: "api",
    release: "api@1.4.2",
    environment: "production",
    errors: [
      {
        type: "TypeError",
        message: "Cannot read properties of undefined (reading 'total')",
        level: "error",
        handled: false,
        ts: T - 1000,
        route: "/api/orders/48213",
        traceId: TRACE,
        spanId: ROOT,
        frames: [{ fn: "totalOf", file: "/srv/app/src/orders.ts", line: 42, col: 7, app: true }],
      },
    ],
    spans: [
      { traceId: TRACE, spanId: ROOT, name: "GET /api/orders/:id", kind: "server", start: T - 1200, ms: 900, status: "error", attrs: { method: "GET", route: "/api/orders/:id", status: 500 } },
      { traceId: TRACE, spanId: CHILD, parentId: ROOT, name: "SELECT", kind: "client", op: "db", start: T - 1150, ms: 800, status: "ok", attrs: { db: "postgresql", "db.query": "SELECT * FROM orders WHERE id = 48213" } },
    ],
    logs: [{ ts: T - 900, level: "error", body: "order 48213 failed", traceId: TRACE, spanId: ROOT }],
    metrics: [{ name: "orders.failed", type: "counter", value: 1, ts: T - 900, tags: { region: "ca" } }],
    checkins: [{ slug: "nightly-export", status: "ok", ms: 3200, ts: T - 800, config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5 } }],
    sessions: [{ status: "errored", count: 1, ts: T - 700 }],
  };
}

/** POST /v1/ingest with the app's public key, as the SDKs do. */
async function ingest(env: Env, token: string, b: unknown, fetch?: Fetch) {
  const r = await handle(new Request(`${ORIGIN}/v1/ingest`, { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } }), env, { now, ...(fetch ? { fetch } : {}) });
  expect(r.status).toBe(202);
}

/** A Sentry SDK's envelope (one error) to /api/1/envelope/, with the app's key in X-Sentry-Auth. */
function envelope(env: Env, token: string, o: { fetch?: Fetch; headers?: Record<string, string> } = {}) {
  const text = [
    JSON.stringify({ event_id: "9ec79c33ec9942ab8353589fcb2e04dc", sent_at: NOW.toISOString() }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({ event_id: "9ec79c33ec9942ab8353589fcb2e04dc", timestamp: T / 1000, platform: "node", exception: { values: [{ type: "RangeError", value: "bad total" }] } }),
  ].join("\n");
  const headers = { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${token}, sentry_client=sentry.javascript.node/11.23.0`, ...(o.headers ?? {}) };
  return { text, res: handle(new Request(`${ORIGIN}/api/1/envelope/`, { method: "POST", body: text, headers }), env, { now, ...(o.fetch ? { fetch: o.fetch } : {}) }) };
}

/** A fetch that records what it is asked and answers `status`. */
function upstreamFetch(status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f: Fetch = async (url, init) => {
    calls.push({ url, init: init ?? {} });
    return new Response(null, { status });
  };
  return { calls, f };
}

/** A signed-in owner with an app that has the node SDK's records. */
async function world(over: Partial<Env> = {}) {
  const t = setup(over);
  const s = await signedIn(t.env);
  const app = await createApp(t.env, s.cookie);
  await ingest(t.env, app.token, nodeBody());
  const base = `/api/account/projects/${app.id}/platform`;
  const get = (sub: string, cookie = s.cookie) => call(t.env, "GET", `${base}/${sub}`, { cookie });
  return { ...t, s, app, base, get };
}

beforeEach(() => {
  setNow(NOW);
  resetTokenCache();
  clearUpstreamCache();
  clearSourceMapCache();
});
afterEach(() => {
  resetClock();
  vi.restoreAllMocks();
});

describe("platform API: reads through the account (src/platform/api.ts)", () => {
  it("answers every resource from what the SDK sent, without caching", async () => {
    const w = await world();
    const issues = await w.get("issues");
    expect(issues.status).toBe(200);
    expect(issues.headers.get("cache-control")).toBe("no-store");
    const list = await body(issues);
    expect(list).toMatchObject({ status: "open", sort: "impact", counts: { open: 1, new24h: 1, unhandledOpen: 1 } });
    expect(list.issues).toHaveLength(1);
    const id = list.issues[0].id as string;
    expect(list.issues[0]).toMatchObject({ title: "TypeError", handled: false, events: 1, isNew: true });

    const one = await body(w.get(`issues/${id}`));
    expect(one.issue).toMatchObject({ id, release: "api@1.4.2", samples: [{ traceId: TRACE }] });
    expect(one).toMatchObject({ traceId: TRACE, trace: `${w.base}/traces/${TRACE}`, recording: null, mapped: 0 });
    expect(one.frames[0]).toMatchObject({ fn: "totalOf", line: 42 });

    const traces = await body(w.get("traces"));
    expect(traces.traces.map((x: any) => x.traceId)).toEqual([TRACE]);
    expect(traces.usage).toMatchObject({ kept: 1 });
    const trace = await body(w.get(`traces/${TRACE}`));
    expect(trace.trace.spans).toHaveLength(2);
    for (const f of trace.trace.findings) expect(f.type).toBe("check");

    const logs = await body(w.get("logs"));
    expect(logs.lines.map((l: any) => l.body)).toEqual(["order 48213 failed"]);
    expect(logs.next).toBeNull();
    const hours = await body(w.get("logs/counts"));
    expect(hours.hours.reduce((n: number, h: any) => n + h.error, 0)).toBe(1);
    const filtered = await body(w.get(`logs?traceId=${"0".repeat(32)}`));
    expect(filtered.lines).toEqual([]);

    const metrics = await body(w.get("metrics"));
    expect(metrics.metrics.map((m: any) => m.name)).toEqual(["orders.failed"]);
    const metric = await body(w.get("metrics/orders.failed?tag.region=ca"));
    expect(metric).toMatchObject({ name: "orders.failed", step: "hour" });
    expect(metric.periods.reduce((n: number, p: any) => n + p.sum, 0)).toBe(1);
    expect((await body(w.get("metrics/orders.failed?tag.region=us"))).periods).toEqual([]);

    const monitors = await body(w.get("monitors"));
    expect(monitors.monitors.map((m: any) => [m.slug, m.kind])).toEqual([["nightly-export", "cron"]]);
    expect((await body(w.get("monitors/nightly-export"))).monitor).toMatchObject({ slug: "nightly-export", state: "ok" });
    expect((await w.get("monitors/nope")).status).toBe(404);

    const releases = await body(w.get("releases"));
    expect(releases.releases.map((r: any) => r.release)).toContain("api@1.4.2");
    expect((await w.get("speed")).status).toBe(200);
    expect((await body(w.get("slow?scope=server"))).slow).toBeTruthy();
    expect(await body(w.get("regressions"))).toEqual({ regressions: [] });
    expect(await body(w.get("sourcemaps"))).toEqual({ maps: [], count: 0, bytes: 0 });
  });

  it("page speed without ?device (or with an empty one) is every device together, a measurement the browser tagged included", async () => {
    const w = await world();
    // 24 LCPs of /checkout on phones (perf.ts lists a route with at least MIN_SAMPLES, 20)
    const vitals = Array.from({ length: 24 }, (_, i) => ({ name: "LCP", value: 3000 + i * 10, route: "/checkout", ts: T - 5000 + i, device: "mobile" }));
    await ingest(w.env, w.app.token, { schema: INGEST_SCHEMA, source: "browser", sdk: "genclass-browser/0.3.0", release: "web@1.0.0", vitals });
    const speedOf = async (q: string) => (await body(w.get(`speed${q}`))).speed;
    for (const q of ["", "?device=", "?days=7"]) {
      const speed = await speedOf(q);
      expect(speed.device, q).toBeNull();
      expect(speed.routes.map((r: any) => r.route), q).toEqual(["/checkout"]);
    }
    expect((await speedOf("?device=mobile")).routes.map((r: any) => r.route)).toEqual(["/checkout"]);
    expect((await speedOf("?device=desktop")).routes).toEqual([]);
  });

  it("refuses what is not one of its values, and answers 404 for what the app does not have", async () => {
    const w = await world();
    expect((await w.get("issues?status=maybe")).status).toBe(400);
    expect((await w.get("issues?sort=loud")).status).toBe(400);
    expect((await w.get("slow?scope=edge")).status).toBe(400);
    expect((await w.get("speed?device=watch")).status).toBe(400);
    expect((await w.get("metrics/x?step=week")).status).toBe(400);
    expect((await w.get("issues/0000000000000000")).status).toBe(404);
    expect((await w.get("issues/not-an-id")).status).toBe(404);
    expect((await w.get(`traces/${"0".repeat(32)}`)).status).toBe(404);
    expect((await w.get("nothing")).status).toBe(404);
    expect((await w.get("overview/more")).status).toBe(404);
    expect((await call(w.env, "PATCH", `${w.base}/issues`, { cookie: w.s.cookie })).status).toBe(405);
  });

  it("needs the account's session, and its own app or its team's; never the public key or a terminal's session here", async () => {
    const w = await world();
    expect((await call(w.env, "GET", `${w.base}/issues`)).status).toBe(401);
    // the public project key reads nothing
    expect((await call(w.env, "GET", `${w.base}/issues`, { bearer: w.app.token })).status).toBe(401);
    const other = await signedIn(w.env, "bob@example.com");
    expect((await w.get("issues", other.cookie)).status).toBe(404);
    // a terminal has its own routes, with its own approval date
    const cli = await cliToken(w.env, w.s.cookie);
    const r = await call(w.env, "GET", `${w.base}/issues`, { bearer: cli });
    expect(r.status).toBe(403);
    expect((await body(r)).error).toContain("/api/cli/platform/");
  });

  it("copies the app's old `errors` rows into issues on its first read, once", async () => {
    const t = setup();
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    const ins = t.sql.db.prepare("INSERT INTO errors (token, type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const stack = JSON.stringify([{ fn: "sum", file: "/srv/app/src/cart.js", line: 9, app: true }]);
    ins.run(app.token, "RangeError", "sum (src/cart.js)", "bad total", "error", 0, stack, "node", "sentry.python", "api@1.0.0", "production", "2026-12-01T10:00:00.000Z", "2026-12-05T10:00:00.000Z");
    const first = await body(call(t.env, "GET", `/api/account/projects/${app.id}/platform/issues`, { cookie: s.cookie }));
    expect(first.carried).toBe(1);
    expect(first.issues.map((i: any) => i.title)).toEqual(["RangeError"]);
    expect(t.sql.rows("SELECT backfilled FROM platform_settings WHERE token = ?", app.token)[0]!.backfilled).toBe(NOW.toISOString());
    const again = await body(call(t.env, "GET", `/api/account/projects/${app.id}/platform/issues`, { cookie: s.cookie }));
    expect(again.carried).toBeUndefined();
    expect(again.issues).toHaveLength(1);
    // the old rows are left as they were
    expect(t.sql.rows("SELECT COUNT(*) AS n FROM errors WHERE token = ?", app.token)[0]!.n).toBe(1);
  });
});

describe("platform API: the overview", () => {
  it("says what is happening, what is breaking and why, what was fixed and what needs a person", async () => {
    const w = await world();
    // a job that failed twice in a row
    await ingest(w.env, w.app.token, { schema: INGEST_SCHEMA, checkins: [{ slug: "billing-sync", status: "error", ts: T - 600 }, { slug: "billing-sync", status: "error", ts: T - 500 }] });
    const o = await body(w.get("overview"));
    expect(o.app).toEqual({ id: w.app.id, name: "Shop" });
    expect(o.happening).toMatchObject({ errors24h: 1, issuesOpen: 1, newIssues24h: 1, regressed7d: 0, tracesKept1h: 1, sessions24h: 1 });
    expect(o.breaking.map((b: any) => b.kind)).toEqual(["job", "issue"]);
    const [job, issue] = o.breaking;
    expect(job).toMatchObject({ kind: "job", id: "billing-sync", slug: "billing-sync", link: `${w.base}/monitors/billing-sync` });
    expect(job.title).toContain("billing-sync");
    expect(issue).toMatchObject({ kind: "issue", why: ["new", "unhandled"], link: `${w.base}/issues/${issue.id}` });
    expect(issue.detail).toContain("New in the last 24 hours, not caught by the app.");
    expect(o.cause).toEqual([{ issue: issue.id, culprit: issue.culprit, traceId: TRACE, finding: expect.anything() }]);
    if (o.cause[0].finding) expect(o.cause[0].finding.type).toBe("check");
    expect(o.attention.map((b: any) => b.id)).toEqual(["billing-sync", issue.id]);
    expect(o.fixed).toEqual({ resolved7d: 0, resolvedByPerson7d: 0, closedQuiet7d: 0, resolved: [], corrections7d: 0 });
    expect(o.unavailable).toBeUndefined();
    expect(o.locked).toBeUndefined();

    // resolving it moves it to `fixed`
    const r = await call(w.env, "POST", `${w.base}/issues/${issue.id}`, { cookie: w.s.cookie, body: { status: "resolved", release: "api@1.4.3" } });
    expect(await body(r)).toEqual({ ok: true, id: issue.id, status: "resolved" });
    const after = await body(w.get("overview"));
    expect(after.happening.issuesOpen).toBe(0);
    expect(after.breaking.map((b: any) => b.kind)).toEqual(["job"]);
    expect(after.fixed).toMatchObject({ resolved7d: 1, resolvedByPerson7d: 1, closedQuiet7d: 0, resolved: [{ id: issue.id, resolvedBy: "user", release: "api@1.4.3" }] });
  });

  it("an app with nothing yet: empty lists and zeros, no invented items", async () => {
    const t = setup();
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    const o = await body(call(t.env, "GET", `/api/account/projects/${app.id}/platform/overview`, { cookie: s.cookie }));
    expect(o).toMatchObject({ breaking: [], cause: [], attention: [], fixed: { resolved7d: 0, resolvedByPerson7d: 0, closedQuiet7d: 0, resolved: [], corrections7d: 0 } });
    expect(o.happening).toEqual({ errors24h: 0, issuesOpen: 0, newIssues24h: 0, regressed7d: 0, tracesKept1h: 0 });
    // what the runtime corrected live: today and the 6 days before, as the plan's live fixes count them
    const ins = t.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, ?, ?, ?)");
    ins.run(app.token, "2026-12-06", "intervention", "", 2);
    ins.run(app.token, "2026-11-30", "check_fix", "applied", 1);
    ins.run(app.token, "2026-11-29", "intervention", "", 5);
    ins.run(app.token, "2026-12-06", "check_fix", "offered", 9);
    expect((await body(call(t.env, "GET", `/api/account/projects/${app.id}/platform/overview`, { cookie: s.cookie }))).fixed.corrections7d).toBe(3);
  });

  it("counts every issue resolved in 7 days by a person and by the 14-day sweep, past the 10 it lists", async () => {
    const t = setup();
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    const ins = t.sql.db.prepare(
      "INSERT INTO issues (token, id, title, culprit, level, status, source, first_seen, last_seen, resolved_at, resolved_by) VALUES (?, ?, ?, 'f (src/f.ts)', 'error', ?, 'node', ?, ?, ?, ?)",
    );
    const at = (hoursAgo: number) => new Date(T - hoursAgo * 3_600_000).toISOString();
    let k = 0;
    const put = (status: string, by: string | null, hoursAgo: number) => {
      k++;
      ins.run(app.token, k.toString(16).padStart(16, "0"), `E${k}`, status, at(400), at(hoursAgo + 1), status === "resolved" ? at(hoursAgo) : null, by);
    };
    for (let i = 0; i < 9; i++) put("resolved", "user", i + 1);
    for (let i = 0; i < 5; i++) put("resolved", "auto", i + 20);
    // not in the 7 days, or not resolved
    put("resolved", "user", 8 * 24);
    put("resolved", "auto", 9 * 24);
    put("open", null, 2);
    put("ignored", null, 3);
    const o = await body(call(t.env, "GET", `/api/account/projects/${app.id}/platform/overview`, { cookie: s.cookie }));
    expect(o.fixed.resolved7d).toBe(14);
    expect(o.fixed.resolved).toHaveLength(10);
    expect(o.fixed).toMatchObject({ resolvedByPerson7d: 9, closedQuiet7d: 5 });
  });

  it("the counts that could not be read are null, the split's too", async () => {
    const t = setup();
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    // the hourly counts' table missing makes the batch of counts fail (sums() in api.ts overview)
    t.sql.db.exec("DROP TABLE release_hours");
    const o = await body(call(t.env, "GET", `/api/account/projects/${app.id}/platform/overview`, { cookie: s.cookie }));
    expect(o.unavailable).toContain("counts");
    expect(o.fixed).toMatchObject({ resolved7d: null, resolvedByPerson7d: null, closedQuiet7d: null, corrections7d: null });
  });
});

describe("platform API: changes through the account", () => {
  it("sets an issue's status for the owner, from GenClass's own pages only", async () => {
    const w = await world();
    const id = (await body(w.get("issues"))).issues[0].id;
    const url = `${w.base}/issues/${id}`;
    expect((await call(w.env, "POST", url, { cookie: w.s.cookie, body: { status: "resolved" }, origin: null })).status).toBe(403);
    expect((await call(w.env, "POST", url, { cookie: w.s.cookie, body: { status: "fixed" } })).status).toBe(400);
    expect((await call(w.env, "POST", url, { cookie: w.s.cookie, body: { status: "ignored", release: 7 } })).status).toBe(400);
    expect((await call(w.env, "POST", url, { cookie: w.s.cookie, body: "status=ignored", headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await call(w.env, "POST", `${w.base}/issues/0000000000000000`, { cookie: w.s.cookie, body: { status: "ignored" } })).status).toBe(404);
    expect((await call(w.env, "POST", url, { cookie: w.s.cookie, body: { status: "ignored" } })).status).toBe(200);
    expect((await body(w.get("issues?status=ignored"))).issues.map((i: any) => i.id)).toEqual([id]);
    expect((await body(w.get("issues"))).issues).toEqual([]);
  });

  it("adds an uptime check only on a host the app itself reported from, and removes it", async () => {
    const w = await world();
    const add = (url: string) => call(w.env, "POST", `${w.base}/monitors`, { cookie: w.s.cookie, body: { url, intervalMin: 5 } });
    const none = await add("https://shop.example.com/health");
    expect(none.status).toBe(400);
    expect((await body(none)).error).toContain("has not seen this app report from a site");
    // the runtime on the app's pages reports its host
    await sendBatch(w.env, w.app.token, [{ t: "session", host: "shop.example.com", route: "/" }]);
    const elsewhere = await add("https://evil.example.net/");
    expect(elsewhere.status).toBe(400);
    expect((await body(elsewhere)).error).toContain("shop.example.com");
    const made = await add("https://shop.example.com/health");
    expect(made.status).toBe(201);
    const { slug } = await body(made);
    // the same address again (a minute on) changes the check it has
    advance(60_000);
    expect(await body(add("https://shop.example.com/health"))).toMatchObject({ slug, created: false });
    expect((await body(w.get("monitors"))).monitors.map((m: any) => m.slug)).toContain(slug);
    expect((await call(w.env, "DELETE", `${w.base}/monitors/${slug}`, { cookie: w.s.cookie })).status).toBe(200);
    expect((await call(w.env, "DELETE", `${w.base}/monitors/${slug}`, { cookie: w.s.cookie })).status).toBe(404);
  });

  it("removing a monitor removes its alert rows (platform_alerts), and only its; without that table it still removes the monitor", async () => {
    const w = await world();
    const other = await createProject(w.sql.api, "Other", NOW);
    // only the rows below (the node SDK's error was told as issue.new)
    w.sql.db.exec("DELETE FROM platform_alerts");
    const put = (token: string, rule: string, subject: string, state: string) =>
      w.sql.db.prepare("INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?, ?, ?, ?, ?, 1)").run(token, rule, subject, state, NOW.toISOString());
    // the job the node SDK's check-in made was failing and told; another job, an issue named like it, another app's
    put(w.app.token, "job", "nightly-export", "failing");
    put(w.app.token, "job", "billing-sync", "missed");
    put(w.app.token, "issue.new", "nightly-export", "sent");
    put(other.token, "job", "nightly-export", "failing");
    const left = () => w.sql.rows("SELECT token, rule, subject FROM platform_alerts").map((r) => `${r.token === w.app.token ? "app" : "other"} ${r.rule} ${r.subject}`).sort();
    expect((await call(w.env, "DELETE", `${w.base}/monitors/nightly-export`, { cookie: w.s.cookie })).status).toBe(200);
    expect(left()).toEqual(["app issue.new nightly-export", "app job billing-sync", "other job nightly-export"]);
    // a database without migration 0060: the monitor goes all the same
    await ingest(w.env, w.app.token, nodeBody());
    w.sql.db.exec("DROP TABLE platform_alerts");
    expect((await call(w.env, "DELETE", `${w.base}/monitors/nightly-export`, { cookie: w.s.cookie })).status).toBe(200);
    expect((await body(w.get("monitors"))).monitors).toEqual([]);
  });

  it("marks a deploy", async () => {
    const w = await world();
    const r = await call(w.env, "POST", `${w.base}/releases/deploy`, { cookie: w.s.cookie, body: { release: "api@1.5.0", environment: "production" } });
    expect(await body(r)).toEqual({ ok: true, release: "api@1.5.0" });
    const rel = (await body(w.get("releases"))).releases.find((x: any) => x.release === "api@1.5.0");
    expect(rel).toMatchObject({ deployedAt: NOW.toISOString(), environment: "production" });
    expect((await call(w.env, "POST", `${w.base}/releases/deploy`, { cookie: w.s.cookie, body: { release: "" } })).status).toBe(400);
  });
});

describe("platform API: a team member reads, and a change is owner_only (api.ts writerDeny)", () => {
  const OWNER_ONLY = { status: 403, body: { ok: false, code: "owner_only", error: "Only the app's owner can change this." } };
  /** The owner's app with the node SDK's records, a member of the owner's team, a stranger, and the issue's id. */
  async function team() {
    const w = await world({ INTEGRATIONS_KEY: KEY });
    const m = await signedIn(w.env, "max@example.com");
    // a plan with seats (GenClass's grant of Solo Dev until after the clock), and max on the owner's team
    w.sql.db.prepare("UPDATE accounts SET comp_plan = 'team', comp_until = '2027-06-01T00:00:00.000Z' WHERE id = ?").run(w.s.account.id);
    w.sql.db.prepare("INSERT INTO team_members (account_id, member_id, created) VALUES (?, ?, ?)").run(w.s.account.id, m.account.id, NOW.toISOString());
    const stranger = await signedIn(w.env, "zed@example.com");
    const id = (await body(w.get("issues"))).issues[0].id as string;
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(200);
    return { ...w, m, stranger, id };
  }
  const answer = async (r: Promise<Response>) => {
    const x = await r;
    return { status: x.status, body: await body(x) };
  };

  it("in the browser: the member reads the app, and every change is 403 owner_only; an app the session cannot read stays not_found", async () => {
    const w = await team();
    expect((await w.get("issues", w.m.cookie)).status).toBe(200);
    expect((await w.get("monitors/nightly-export", w.m.cookie)).status).toBe(200);
    const writes: [string, string, unknown?][] = [
      ["POST", `issues/${w.id}`, { status: "resolved" }],
      ["DELETE", "monitors/nightly-export"],
      ["POST", "monitors", { url: "https://shop.example.com/", intervalMin: 5 }],
      ["POST", "releases/deploy", { release: "api@2.0.0" }],
      ["DELETE", `sourcemaps/${"0".repeat(32)}`],
      ["PUT", "upstream", { dsn: DSN }],
      ["DELETE", "upstream"],
    ];
    for (const [m, sub, b] of writes) {
      expect(await answer(call(w.env, m, `${w.base}/${sub}`, { cookie: w.m.cookie, ...(b ? { body: b } : {}) })), `${m} ${sub}`).toEqual(OWNER_ONLY);
      // someone who cannot read the app is told nothing more than before
      expect(await answer(call(w.env, m, `${w.base}/${sub}`, { cookie: w.stranger.cookie, ...(b ? { body: b } : {}) })), `${m} ${sub}`).toEqual({ status: 404, body: { ok: false, code: "not_found", error: "not found" } });
    }
    // nothing changed: the issue is open, the monitor and the DSN are there
    expect((await body(w.get(`issues/${w.id}`))).issue.status).toBe("open");
    expect((await w.get("monitors/nightly-export")).status).toBe(200);
    expect((await body(w.get("upstream"))).upstream).toMatchObject({ set: true });
  });

  it("with the genclass command: the member's change is 403 owner_only, not 'no such monitor'; an app the session cannot read stays app_not_found", async () => {
    const w = await team();
    const cli = await cliToken(w.env, w.m.cookie);
    const at = (sub: string) => `/api/cli/platform/${sub}?app=${w.app.id}`;
    expect((await call(w.env, "GET", at("monitors/nightly-export"), { bearer: cli, origin: null })).status).toBe(200);
    expect(await answer(call(w.env, "DELETE", at("monitors/nightly-export"), { bearer: cli, origin: null }))).toEqual(OWNER_ONLY);
    expect(await answer(call(w.env, "POST", at(`issues/${w.id}`), { bearer: cli, origin: null, body: { status: "ignored" } }))).toEqual(OWNER_ONLY);
    expect(await answer(call(w.env, "POST", at("monitors"), { bearer: cli, origin: null, body: { url: "https://shop.example.com/", intervalMin: 5 } }))).toEqual(OWNER_ONLY);
    // the stranger's terminal
    const theirs = await cliToken(w.env, w.stranger.cookie);
    expect(await answer(call(w.env, "DELETE", at("monitors/nightly-export"), { bearer: theirs, origin: null }))).toEqual({
      status: 404,
      body: { ok: false, code: "app_not_found", error: "This account and its teams have no app with that id." },
    });
    expect((await w.get("monitors/nightly-export")).status).toBe(200);
    // the owner's own terminal still changes it
    const own = await cliToken(w.env, w.s.cookie);
    expect((await call(w.env, "DELETE", at("monitors/nightly-export"), { bearer: own, origin: null })).status).toBe(200);
  });
});

describe("platform API: a private link reads, CI writes with the secret key", () => {
  async function linked() {
    const t = setup();
    const p = await createProject(t.sql.api, "Shop", NOW);
    await ingest(t.env, p.token, nodeBody());
    return { ...t, p, base: `/api/projects/${p.secret}/platform` };
  }

  it("reads with the link, never changes, and a locked link needs its unlock", async () => {
    const w = await linked();
    const list = await body(call(w.env, "GET", `${w.base}/issues`));
    expect(list.issues).toHaveLength(1);
    const o = await body(call(w.env, "GET", `${w.base}/overview`));
    expect(o.breaking[0].link).toBe(`${w.base}/issues/${list.issues[0].id}`);
    expect((await call(w.env, "POST", `${w.base}/issues/${list.issues[0].id}`, { body: { status: "resolved" } })).status).toBe(403);
    expect((await call(w.env, "GET", `${w.base}/upstream`)).status).toBe(404);
    expect((await call(w.env, "GET", `/api/projects/${"x".repeat(32)}/platform/issues`)).status).toBe(404);
    expect(await body(call(w.env, "GET", `/api/projects/sample/platform/issues`))).toEqual({ sample: true });
    w.sql.db.prepare("UPDATE projects SET lock_kind = 'password' WHERE token = ?").run(w.p.token);
    expect((await call(w.env, "GET", `${w.base}/issues`)).status).toBe(401);
  });

  it("CI marks a deploy and uploads a source map with the secret key; the public key is refused", async () => {
    const w = await linked();
    const deploy = (bearer?: string, method = "POST") =>
      call(w.env, method, "/api/platform/releases/deploy", { origin: null, ...(method === "POST" ? { body: { release: "web@2.0.0" } } : {}), ...(bearer ? { bearer } : {}) });
    expect((await deploy()).status).toBe(401);
    const pub = await deploy(w.p.token);
    expect(pub.status).toBe(401);
    expect((await body(pub)).error).toContain("never its public project key");
    expect((await deploy("A".repeat(32))).status).toBe(401);
    expect((await deploy(w.p.secret, "GET")).status).toBe(405);
    expect(await body(deploy(w.p.secret))).toEqual({ ok: true, release: "web@2.0.0" });

    // a map for the minified file a browser error names
    const map = JSON.stringify({ version: 3, file: "app.js", sources: ["src/orders.ts"], sourcesContent: ["export function total(o) {\n  return o.total;\n}\n"], names: [], mappings: "AAAA" });
    const up = await call(w.env, "POST", "/api/platform/sourcemaps?file=https://shop.example.com/assets/app.js&release=web@2.0.0", { origin: null, bearer: w.p.secret, body: map, headers: { "content-type": "application/json" } });
    expect(up.status).toBe(201);
    const { id } = await body(up);
    const maps = await body(call(w.env, "GET", `${w.base}/sourcemaps`));
    expect(maps).toMatchObject({ count: 1, maps: [{ id, release: "web@2.0.0" }] });
    expect(w.r2.objects.size).toBeGreaterThan(0);
    // the issue's stack is mapped to the original source, with the lines around it
    await ingest(w.env, w.p.token, { schema: INGEST_SCHEMA, source: "browser", release: "web@2.0.0", errors: [{ type: "ReferenceError", message: "o is not defined", level: "error", handled: false, ts: T, frames: [{ fn: "t", file: "https://shop.example.com/assets/app.js", line: 1, col: 1 }] }] });
    const list = await body(call(w.env, "GET", `${w.base}/issues`));
    const ref = list.issues.find((i: any) => i.title === "ReferenceError");
    const one = await body(call(w.env, "GET", `${w.base}/issues/${ref.id}`));
    expect(one.mapped).toBe(1);
    expect(one.frames[0].orig).toMatchObject({ file: "src/orders.ts", line: 1, col: 1, context: { line: "export function total(o) {" } });
    // a link does not delete; nor does CI anything but its two routes
    expect((await call(w.env, "DELETE", `${w.base}/sourcemaps/${id}`)).status).toBe(403);
    expect((await call(w.env, "POST", "/api/platform/monitors", { origin: null, bearer: w.p.secret, body: {} })).status).toBe(404);
  });
});

describe("platform API: a plan without the problem lists (plans.json version 8's Free, test/fixtures/plans-v8-free-totals.json)", () => {
  it("lists no issues, keeps their counts and names the plan that lists them, as the errors list does", async () => {
    // the plan file is read when the modules load: a fresh set of them, on version 8's plans
    vi.resetModules();
    vi.doMock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v8-free-totals.json")).default }));
    try {
      const { handle: h } = await import("../src/collector.js");
      const t = setup();
      const ask = async (method: string, path: string, o: { cookie?: string; body?: unknown; bearer?: string } = {}) =>
        h(
          new Request(`${ORIGIN}${path}`, {
            method,
            headers: { origin: ORIGIN, ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.bearer ? { authorization: `Bearer ${o.bearer}` } : {}) },
            ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
          }),
          t.env,
          { now },
        );
      const up = await ask("POST", "/api/auth/password/signup", { body: { email: "ada@example.com", password: "correct horse battery staple" } });
      const cookie = up.headers.getSetCookie().find((c) => c.startsWith("__Host-gc_session="))!.split(";")[0]!;
      const app = ((await body(ask("POST", "/api/account/projects", { cookie, body: { name: "Shop" } }))) as any).project;
      const sent = await h(new Request(`${ORIGIN}/v1/ingest`, { method: "POST", body: JSON.stringify(nodeBody()), headers: { "content-type": "application/json", authorization: `Bearer ${app.token}` } }), t.env, { now });
      expect(sent.status).toBe(202);
      const base = `/api/account/projects/${app.id}/platform`;
      const list = await body(ask("GET", `${base}/issues`, { cookie }));
      expect(list.issues).toEqual([]);
      expect(list.counts).toMatchObject({ open: 1 });
      expect(list.locked.problems).toMatchObject({ plan: "Solo Dev", upgrade_url: `${ORIGIN}/account/billing?project=${app.id}` });
      const one = await ask("GET", `${base}/issues/${"0".repeat(16)}`, { cookie });
      expect(one.status).toBe(403);
      expect((await body(one)).locked.problems.plan).toBe("Solo Dev");
      const o = await body(ask("GET", `${base}/overview`, { cookie }));
      expect(o.breaking.filter((b: any) => b.kind === "issue")).toEqual([]);
      expect(o.cause).toEqual([]);
      expect(o.happening).toMatchObject({ errors24h: 1, issuesOpen: 1 });
      expect(o.locked.problems.plan).toBe("Solo Dev");
      // the rest of the platform is the dashboard's, which this plan has
      expect((await ask("GET", `${base}/traces`, { cookie })).status).toBe(200);
    } finally {
      vi.doUnmock("../../billing/plans.json");
      vi.resetModules();
    }
  });
});

describe("platform API: the genclass command (/api/cli/platform, CLI_PLATFORM_FROM)", () => {
  it("reads and changes for a terminal approved on the page that lists it; never the Sentry DSN, which that page does not list", async () => {
    const w = await world({ INTEGRATIONS_KEY: KEY });
    const cli = await cliToken(w.env, w.s.cookie);
    const r = await call(w.env, "GET", `/api/cli/platform/issues?app=${w.app.id}`, { bearer: cli, origin: null });
    expect(r.status).toBe(200);
    const id = (await body(r)).issues[0].id;
    const o = await body(call(w.env, "GET", `/api/cli/platform/overview?app=${w.app.id}`, { bearer: cli, origin: null }));
    expect(o.breaking[0].link).toBe(`/api/cli/platform/issues/${id}?app=${w.app.id}`);
    expect((await call(w.env, "POST", `/api/cli/platform/issues/${id}?app=${w.app.id}`, { bearer: cli, origin: null, body: { status: "resolved" } })).status).toBe(200);
    // the DSN setting (even masked) is the browser's: rule 12, the approval page lists no such line
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(200);
    const read = await call(w.env, "GET", `/api/cli/platform/upstream?app=${w.app.id}`, { bearer: cli, origin: null });
    expect(read.status).toBe(403);
    expect(await read.text()).not.toContain("o1.ingest.sentry.io");
    expect((await call(w.env, "PUT", `/api/cli/platform/upstream?app=${w.app.id}`, { bearer: cli, origin: null, body: { dsn: DSN } })).status).toBe(403);
    expect((await call(w.env, "DELETE", `/api/cli/platform/upstream?app=${w.app.id}`, { bearer: cli, origin: null })).status).toBe(403);
    expect((await call(w.env, "GET", `/api/cli/platform/issues?app=0000000000000000`, { bearer: cli, origin: null })).status).toBe(404);
    // the browser's session has the account's routes
    expect((await call(w.env, "GET", `/api/cli/platform/issues?app=${w.app.id}`, { cookie: w.s.cookie })).status).toBe(403);
  });

  it("an app id the terminal cannot read is app_not_found, alike whether missing, deleted or another account's; a resource that does not exist is not_found", async () => {
    const w = await world();
    const cli = await cliToken(w.env, w.s.cookie);
    const get = async (sub: string, app: string) => {
      const r = await call(w.env, "GET", `/api/cli/platform/${sub}?app=${app}`, { bearer: cli, origin: null });
      return { status: r.status, body: await body(r) };
    };
    const bob = await signedIn(w.env, "bob@example.com");
    const theirs = await createApp(w.env, bob.cookie, "Theirs");
    const gone = await createApp(w.env, w.s.cookie, "Gone");
    expect((await call(w.env, "DELETE", `/api/account/projects/${gone.id}`, { body: { confirm: "delete" }, cookie: w.s.cookie })).status).toBe(204);
    const unknown = { status: 404, body: { ok: false, code: "app_not_found", error: "This account and its teams have no app with that id." } };
    for (const app of ["0000000000000000", theirs.id, gone.id, "", "not an id"]) {
      for (const sub of ["issues", "overview", "monitors/nightly-export", "nothing"]) expect(await get(sub, encodeURIComponent(app)), `${sub} ${app}`).toEqual(unknown);
    }
    // the account's own app: a resource, or a thing of the app's, that does not exist
    for (const sub of ["nothing", "issues/0000000000000000", "monitors/nope", "overview/more"]) expect(await get(sub, w.app.id), sub).toEqual({ status: 404, body: { ok: false, code: "not_found", error: "not found" } });
    expect((await get("issues", w.app.id)).status).toBe(200);
  });

  it("a terminal approved before the page listed these reads is asked to sign in again", async () => {
    const t = setup();
    setNow(new Date(Date.parse(CLI_PLATFORM_FROM) - 60_000));
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    const cli = await cliToken(t.env, s.cookie);
    setNow(NOW);
    const r = await call(t.env, "GET", `/api/cli/platform/issues?app=${app.id}`, { bearer: cli, origin: null });
    expect(r.status).toBe(403);
    expect(await body(r)).toMatchObject({ reauth: true });
  });

  it("no terminal gets in until the setting holds the time the approval page went live", async () => {
    for (const from of [undefined, "", " ", "soon", "1", "TODO 5", "2020-01-01", "2020-01-01T10:00", "2020-13-01T10:00Z"]) {
      const t = setup({ CLI_PLATFORM_FROM: from });
      const s = await signedIn(t.env);
      const app = await createApp(t.env, s.cookie);
      const r = await call(t.env, "GET", `/api/cli/platform/issues?app=${app.id}`, { bearer: await cliToken(t.env, s.cookie), origin: null });
      expect(r.status, String(from)).toBe(403);
      // signing in again would not help, so it does not say so
      expect(await body(r)).toEqual({ ok: false, error: "errors, traces and monitors are not open to the genclass command yet; the app's dashboard shows them" });
    }
  });

  it("the approval page lists what a terminal can do here", async () => {
    const t = setup();
    const s = await signedIn(t.env);
    const code = await body(call(t.env, "POST", "/api/device/code", { origin: null }));
    const page = await (await call(t.env, "GET", `/login/device?code=${code.user_code}`, { cookie: s.cookie })).text();
    expect(page).toContain(
      "show your apps' errors, traces, page speed, logs, metrics, monitors and releases; resolve, ignore or reopen an error, add an uptime check, remove a monitor, mark a deploy, and upload or delete source maps",
    );
  });

  it("does what that line says, and no more: it reopens an error and removes a job's monitor, never the Sentry DSN", async () => {
    const w = await world();
    const cli = await cliToken(w.env, w.s.cookie);
    const at = (sub: string) => `/api/cli/platform/${sub}${sub.includes("?") ? "&" : "?"}app=${w.app.id}`;
    const id = (await body(call(w.env, "GET", at("issues"), { bearer: cli, origin: null }))).issues[0].id;
    expect((await call(w.env, "POST", at(`issues/${id}`), { bearer: cli, origin: null, body: { status: "ignored" } })).status).toBe(200);
    expect(await body(call(w.env, "POST", at(`issues/${id}`), { bearer: cli, origin: null, body: { status: "open" } }))).toEqual({ ok: true, id, status: "open" });
    // the job's monitor the node SDK's check-in made
    expect((await call(w.env, "DELETE", at("monitors/nightly-export"), { bearer: cli, origin: null })).status).toBe(200);
    expect((await body(call(w.env, "GET", at("monitors"), { bearer: cli, origin: null }))).monitors).toEqual([]);
    for (const m of ["GET", "PUT", "DELETE"]) expect((await call(w.env, m, at("upstream"), { bearer: cli, origin: null, ...(m === "PUT" ? { body: { dsn: DSN } } : {}) })).status).toBe(403);
  });
});

describe("platform API: the app's own Sentry DSN (upstream.ts, migration 0059)", () => {
  it("is saved sealed and shown masked, in the browser, only with INTEGRATIONS_KEY", async () => {
    const plain = await world();
    const url = `${plain.base}/upstream`;
    expect((await body(plain.get("upstream"))).upstream).toEqual({ set: false, host: null, project: null, savedAt: null, lastSent: null, lastError: null, lastErrorAt: null, available: false });
    const noKey = await call(plain.env, "PUT", url, { cookie: plain.s.cookie, body: { dsn: DSN } });
    expect(noKey.status).toBe(503);
    expect((await body(noKey)).error).toContain("not set up");

    const w = await world({ INTEGRATIONS_KEY: KEY });
    const put = (dsn: unknown, o: { origin?: string | null } = {}) => call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn }, ...o });
    expect((await put(DSN, { origin: null })).status).toBe(403);
    expect((await put("https://abcdef0123456789@genclass.dev/1")).status).toBe(400);
    expect((await put("https://abcdef0123456789@127.0.0.1/1")).status).toBe(400);
    expect((await put("not a dsn")).status).toBe(400);
    const saved = await put(DSN);
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(text).not.toContain(DSN_KEY);
    expect(JSON.parse(text).upstream).toEqual({ set: true, host: "o1.ingest.sentry.io", project: "42", savedAt: NOW.toISOString(), lastSent: null, lastError: null, lastErrorAt: null, available: true });
    const row = w.sql.rows("SELECT * FROM platform_settings WHERE token = ?", w.app.token)[0]!;
    expect(String(row.upstream)).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(DSN_KEY);
    expect(await (await w.get("upstream")).text()).not.toContain(DSN_KEY);
    // another account's owner cannot change it
    const other = await signedIn(w.env, "bob@example.com");
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: other.cookie, body: { dsn: DSN } })).status).toBe(404);
    // removed
    const del = await call(w.env, "DELETE", `${w.base}/upstream`, { cookie: w.s.cookie });
    expect((await body(del)).upstream).toMatchObject({ set: false, available: true });
    await forgetPlatformSettings(w.sql.api, w.app.token);
    expect(w.sql.rows("SELECT * FROM platform_settings WHERE token = ?", w.app.token)).toEqual([]);
  });

  it("passes each Sentry envelope on unchanged, records how it went, and never passes on a copy", async () => {
    const w = await world({ INTEGRATIONS_KEY: KEY });
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(200);
    const ok = upstreamFetch(200);
    const e = envelope(w.env, w.app.token, { fetch: ok.f });
    expect((await e.res).status).toBe(200);
    const copies = ok.calls.filter((c) => c.url.includes("sentry.io"));
    expect(copies).toHaveLength(1);
    expect(copies[0]!.url).toBe("https://o1.ingest.sentry.io/api/42/envelope/");
    const h = copies[0]!.init.headers as Record<string, string>;
    expect(h["x-sentry-auth"]).toContain(`sentry_key=${DSN_KEY}`);
    expect(h["x-sentry-auth"]).toContain("sentry_client=sentry.javascript.node/11.23.0");
    expect(h[TEE_HEADER]).toBe("1");
    expect(new TextDecoder().decode(copies[0]!.init.body as Uint8Array)).toBe(e.text);
    expect((await body(w.get("upstream"))).upstream).toMatchObject({ lastSent: NOW.toISOString(), lastError: null });

    // Sentry refuses: the reason is kept, GenClass's own answer is the same
    const down = upstreamFetch(500);
    expect((await envelope(w.env, w.app.token, { fetch: down.f }).res).status).toBe(200);
    expect((await body(w.get("upstream"))).upstream).toMatchObject({ lastError: "Sentry answered HTTP 500", lastErrorAt: NOW.toISOString() });

    // a copy (another collector's) is not passed on again
    const loop = upstreamFetch(200);
    expect((await envelope(w.env, w.app.token, { fetch: loop.f, headers: { [TEE_HEADER]: "1" } }).res).status).toBe(200);
    expect(loop.calls.filter((c) => c.url.includes("sentry.io"))).toEqual([]);

    // removed: no more copies
    await call(w.env, "DELETE", `${w.base}/upstream`, { cookie: w.s.cookie });
    const after = upstreamFetch(200);
    await envelope(w.env, w.app.token, { fetch: after.f }).res;
    expect(after.calls.filter((c) => c.url.includes("sentry.io"))).toEqual([]);
  });

  it("can always be removed by its owner, also when the app's plan has no dashboard (the copies go whatever the plan)", async () => {
    const w = await world({ INTEGRATIONS_KEY: KEY });
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(200);
    // three apps older than this one: Free covers the three oldest, so this one is locked (src/plans.ts)
    setNow(new Date(T - 86_400_000));
    for (const name of ["A", "B", "C"]) await createApp(w.env, w.s.cookie, name);
    setNow(NOW);
    expect((await w.get("issues")).status).toBe(402);
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(402);
    // only from GenClass's own pages, only the owner
    expect((await call(w.env, "DELETE", `${w.base}/upstream`, { cookie: w.s.cookie, origin: null })).status).toBe(403);
    const del = await call(w.env, "DELETE", `${w.base}/upstream`, { cookie: w.s.cookie });
    expect(del.status).toBe(200);
    expect((await body(del)).upstream).toMatchObject({ set: false });
    const after = upstreamFetch(200);
    await envelope(w.env, w.app.token, { fetch: after.f }).res;
    expect(after.calls.filter((c) => c.url.includes("sentry.io"))).toEqual([]);
  });

  it("so can an uptime check and a source map: what GenClass goes on doing or keeping for a locked app, its owner can stop", async () => {
    const w = await world();
    w.sql.db.prepare("INSERT INTO monitors (token, slug, kind, created, updated, url, interval_min, state, was, since) VALUES (?1, 'home', 'uptime', ?2, ?2, 'https://shop.test/', 1, 'ok', 'ok', ?2)").run(w.app.token, "2026-12-01T00:00:00Z");
    setNow(new Date(T - 86_400_000));
    for (const name of ["A", "B", "C"]) await createApp(w.env, w.s.cookie, name);
    setNow(NOW);
    const del = (sub: string, over: Record<string, unknown> = {}) => call(w.env, "DELETE", `${w.base}/${sub}`, { cookie: w.s.cookie, ...over });
    expect((await w.get("monitors")).status).toBe(402);
    expect((await call(w.env, "POST", `${w.base}/monitors`, { cookie: w.s.cookie, body: { url: "https://shop.test/", intervalMin: 5 } })).status).toBe(402);
    // still only from GenClass's own pages and only the owner
    expect((await del("monitors/home", { origin: null })).status).toBe(403);
    const eve = await signedIn(w.env, "eve@example.com");
    expect((await call(w.env, "DELETE", `${w.base}/monitors/home`, { cookie: eve.cookie })).status).toBe(404);
    expect(w.sql.rows("SELECT slug FROM monitors WHERE kind = 'uptime'")).toHaveLength(1);
    expect((await del("monitors/home")).status).toBe(200);
    expect(w.sql.rows("SELECT slug FROM monitors WHERE kind = 'uptime'")).toEqual([]);
    // a map that is not there is "not found", no longer "your plan has no dashboard"
    expect((await del(`sourcemaps/${"0".repeat(32)}`)).status).toBe(404);
  });

  it("goes with the app: deleting the app deletes its settings row (the sealed DSN) and its alert rows", async () => {
    const w = await world({ INTEGRATIONS_KEY: KEY });
    const other = await createApp(w.env, w.s.cookie, "Other");
    for (const app of [w.app, other]) {
      expect((await call(w.env, "PUT", `/api/account/projects/${app.id}/platform/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(200);
      w.sql.db.prepare("INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?, 'job', 'nightly-export', 'failing', ?, 1)").run(app.token, NOW.toISOString());
    }
    const count = (table: string, token: string) => Number(w.sql.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE token = ?`, token)[0]!.n);
    expect(count("platform_settings", w.app.token)).toBe(1);
    expect((await call(w.env, "DELETE", `/api/account/projects/${w.app.id}`, { body: { confirm: "delete" }, cookie: w.s.cookie })).status).toBe(204);
    expect(count("platform_settings", w.app.token)).toBe(0);
    expect(count("platform_alerts", w.app.token)).toBe(0);
    // another app's stay
    expect(count("platform_settings", other.token)).toBe(1);
    expect(count("platform_alerts", other.token)).toBe(1);
  });

  it("belongs to the account that saved it: an app moved to another account stops passing envelopes on to the old owner's Sentry", async () => {
    const w = await world({ INTEGRATIONS_KEY: KEY });
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: w.s.cookie, body: { dsn: DSN } })).status).toBe(200);
    const before = upstreamFetch(200);
    await envelope(w.env, w.app.token, { fetch: before.f }).res;
    expect(before.calls.filter((c) => c.url.includes("sentry.io"))).toHaveLength(1);
    expect(w.sql.rows("SELECT upstream_account FROM platform_settings WHERE token = ?", w.app.token)[0]!.upstream_account).toBe(w.s.account.id);

    // the move, as src/move.ts makes it: the project row's account changes, the app's key and data stay
    const bob = await signedIn(w.env, "bob@example.com");
    w.sql.db.prepare("UPDATE projects SET account_id = ? WHERE id = ?").run(bob.account.id, w.app.id);
    // past this isolate's cache of the DSN (another isolate's is as old at most)
    advance(60_001);
    const moved = upstreamFetch(200);
    expect((await envelope(w.env, w.app.token, { fetch: moved.f }).res).status).toBe(200);
    expect(moved.calls.filter((c) => c.url.includes("sentry.io"))).toEqual([]);
    // the new owner sees no DSN (not the old owner's Sentry host or project), the old owner no longer reads the app
    const seen = await call(w.env, "GET", `${w.base}/upstream`, { cookie: bob.cookie });
    expect((await body(seen)).upstream).toMatchObject({ set: false, host: null, project: null });
    expect((await w.get("upstream")).status).toBe(404);

    // the new owner's own DSN: copies go there
    const theirs = "https://0123456789abcdef0123456789abcdef@o2.ingest.sentry.io/7";
    expect((await call(w.env, "PUT", `${w.base}/upstream`, { cookie: bob.cookie, body: { dsn: theirs } })).status).toBe(200);
    const now2 = upstreamFetch(200);
    await envelope(w.env, w.app.token, { fetch: now2.f }).res;
    expect(now2.calls.filter((c) => c.url.includes("sentry.io")).map((c) => c.url)).toEqual(["https://o2.ingest.sentry.io/api/7/envelope/"]);

    // that account deleted: an app that keeps a private link stays without an account (src/auth.ts) and its copies stop
    w.sql.db.prepare("UPDATE projects SET account_id = NULL WHERE id = ?").run(w.app.id);
    advance(60_001);
    const orphan = upstreamFetch(200);
    await envelope(w.env, w.app.token, { fetch: orphan.f }).res;
    expect(orphan.calls.filter((c) => c.url.includes("sentry.io"))).toEqual([]);
  });
});

describe("platform API: the one-time copy of `errors` and what is breaking", () => {
  type Stmt = { bind: (...v: unknown[]) => Stmt; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<unknown> };
  type Db = { prepare: (sql: string) => Stmt; batch: (s: Stmt[]) => Promise<unknown[]> };
  /** The same database, where a batch with a statement matching `bad` fails (a storage error). */
  function failing(inner: Db, bad: RegExp): Db {
    const sqlOf = new WeakMap<object, string>();
    const inner$ = new WeakMap<object, Stmt>();
    const wrap = (s: Stmt, sql: string): Stmt => {
      const w: Stmt = { bind: (...v) => wrap(s.bind(...v), sql), first: () => s.first(), all: () => s.all(), run: () => (bad.test(sql) ? Promise.reject(new Error("D1_ERROR")) : s.run()) };
      sqlOf.set(w, sql);
      inner$.set(w, s);
      return w;
    };
    return {
      prepare: (sql) => wrap(inner.prepare(sql), sql),
      batch: (stmts) => (stmts.some((s) => bad.test(sqlOf.get(s) ?? "")) ? Promise.reject(new Error("D1_ERROR")) : inner.batch(stmts.map((s) => inner$.get(s) ?? s))),
    };
  }

  it("a copy that fails never keeps the issues list from answering, is not noted as done, and runs on the next read", async () => {
    const w = await world();
    const ins = w.sql.db.prepare("INSERT INTO errors (token, type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    ins.run(w.app.token, "RangeError", "sum (src/cart.js)", "bad total", "error", 0, JSON.stringify([{ fn: "sum", file: "/srv/app/src/cart.js", line: 9, app: true }]), "node", "sentry.python", "api@1.0.0", "production", "2026-12-01T10:00:00.000Z", "2026-12-05T10:00:00.000Z");
    const broken = { ...w.env, DB: failing(w.env.DB as unknown as Db, /INSERT OR IGNORE INTO issues \(/) as unknown as Env["DB"] };
    const r = await call(broken, "GET", `${w.base}/issues`, { cookie: w.s.cookie });
    expect(r.status).toBe(200);
    const first = await body(r);
    expect(first.issues.map((i: any) => i.title)).toEqual(["TypeError"]);
    expect(first.carried).toBeUndefined();
    expect(w.sql.rows("SELECT backfilled FROM platform_settings WHERE token = ?", w.app.token)).toEqual([]);
    // the storage is back: the copy runs then
    const again = await body(w.get("issues"));
    expect(again.carried).toBe(1);
    expect(again.issues.map((i: any) => i.title).sort()).toEqual(["RangeError", "TypeError"]);
  });

  it("lists an error the app did not catch as breaking only while it still happens", async () => {
    const t = setup();
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    const base = `/api/account/projects/${app.id}/platform`;
    const unhandled = (ts: number) => ({ schema: INGEST_SCHEMA, source: "node", errors: [{ type: "TypeError", message: "x is undefined", level: "error", handled: false, ts, frames: [{ fn: "load", file: "/srv/app/src/load.ts", line: 3, app: true }] }] });
    // its one event, 10 days ago; the issue stays open until the daily sweep's 14 quiet days
    setNow(new Date(T - 10 * 86_400_000));
    await ingest(t.env, app.token, unhandled(T - 10 * 86_400_000));
    setNow(NOW);
    const quiet = await body(call(t.env, "GET", `${base}/overview`, { cookie: s.cookie }));
    expect(quiet.happening).toMatchObject({ issuesOpen: 1 });
    expect(quiet.breaking).toEqual([]);
    expect(quiet.attention).toEqual([]);
    // it happens again: breaking, and a person is needed
    await ingest(t.env, app.token, unhandled(T - 1000));
    const loud = await body(call(t.env, "GET", `${base}/overview`, { cookie: s.cookie }));
    expect(loud.breaking.map((b: any) => [b.kind, b.why])).toEqual([["issue", ["unhandled"]]]);
    expect(loud.attention).toHaveLength(1);
  });
});

describe("platform API: database round trips in a row (the overview)", () => {
  type Stmt = { bind: (...v: unknown[]) => Stmt; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<unknown> };
  type Db = { prepare: (sql: string) => Stmt; batch: (s: Stmt[]) => Promise<unknown[]> };
  const TRIP_MS = 25;
  /** The same database, each round trip TRIP_MS long (test/round-trips.test.ts). */
  function counted(inner: Db) {
    const trip = async <T>(go: () => Promise<T>): Promise<T> => {
      await new Promise((r) => setTimeout(r, TRIP_MS));
      return go();
    };
    const inner$ = new WeakMap<object, Stmt>();
    const wrap = (s: Stmt): Stmt => {
      const w: Stmt = { bind: (...v) => wrap(s.bind(...v)), first: () => trip(() => s.first()), all: () => trip(() => s.all()), run: () => trip(() => s.run()) };
      inner$.set(w, s);
      return w;
    };
    return { prepare: (sql: string) => wrap(inner.prepare(sql)), batch: (stmts: Stmt[]) => trip(() => inner.batch(stmts.map((s) => inner$.get(s) ?? s))) };
  }

  it("the overview of an app with an issue in a trace waits for at most 7 round trips one after another, its session and app included", async () => {
    const w = await world();
    await w.get("issues");
    const env = { ...w.env, DB: counted(w.env.DB as unknown as Db) as unknown as Env["DB"] };
    const t0 = performance.now();
    const r = await call(env, "GET", `${w.base}/overview`, { cookie: w.s.cookie });
    expect(r.status).toBe(200);
    expect((await r.json() as any).cause[0].traceId).toBe(TRACE);
    // the session (1) and the app (1), then the plan (2) alongside the issues, their newest traces and those traces
    // (1 + 1 + 1): 5 or 6 here, one more allowed for a slow machine
    expect(Math.floor((performance.now() - t0) / TRIP_MS)).toBeLessThanOrEqual(7);
  });
});
