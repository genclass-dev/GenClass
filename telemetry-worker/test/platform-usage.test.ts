// The day's budget of one app, the database's size, and the limiter asked before a body is read (src/platform/usage.ts,
// ingest.ts admit; migration 0062): what a flood with a public key can make the shared database hold, write or parse.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache, type D1Like } from "../src/dashboard.js";
import { emptyBatch, INGEST_SCHEMA, readIngest, type PBatch } from "../src/platform/model.js";
import { clearStrangers, MAX_VALUES } from "../src/platform/ingest.js";
import { platformRetention } from "../src/platform/lifecycle.js";
import { recordMetrics } from "../src/platform/metrics.js";
import { addUsage, AGAIN_MS, CHECKINS_UNTIL, clearUsageCache, DAY_BYTES, DAY_WRITES, ERRORS_UNTIL, forgetUsage, NO_ACCOUNT, SIZE_STOP, SIZE_WARN, sizeNotice, sweepUsage, takeRoom, usedToday } from "../src/platform/usage.js";
import { d1 as empty } from "./d1.js";

const NOW = new Date("2026-12-05T12:00:00Z");
const T = NOW.getTime();
const TOK = "gc_usageusageusageusage01";
const OTHER = "gc_usageusageusageusage02";
const FREE = ["gc_usageusageusageusage03", "gc_usageusageusageusage04"] as const;
const DAY = 86_400_000;

/** The database with two apps of an account and two that nobody signed up for. */
function d1() {
  const sql = empty();
  const add = (token: string, account: string | null) =>
    sql.db.prepare("INSERT INTO projects (id, token, secret_hash, name, created, account_id) VALUES (?, ?, ?, 'Shop', '2026-11-20T00:00:00Z', ?)").run(`p_${token.slice(-2)}`, token, `x${token}`, account);
  add(TOK, "a_1");
  add(OTHER, "a_1");
  for (const t of FREE) add(t, null);
  return sql;
}

beforeEach(() => {
  clearUsageCache();
  clearStrangers();
  resetTokenCache();
});

const all = (): PBatch =>
  readIngest(
    {
      schema: INGEST_SCHEMA,
      source: "node",
      errors: [{ type: "TypeError", message: "x", level: "error", ts: T }],
      spans: [{ traceId: "4bf92f3577b34da6a3ce929d0e0e4736", spanId: "00f067aa0ba902b7", name: "GET /", kind: "server", start: T - 10, ms: 5, status: "ok" }],
      logs: [{ ts: T, level: "info", body: "a line" }],
      metrics: [{ name: "orders", type: "counter", value: 1, ts: T }],
      checkins: [{ slug: "nightly", status: "ok", ts: T }],
      sessions: [{ status: "ok", count: 1, ts: T }],
    },
    T,
  )!;

/** The database, with the size D1 says it has after a statement, and every statement run counted. */
function sized(size: () => number | undefined) {
  const sql = d1();
  let ran = 0;
  const wrap = (s: ReturnType<D1Like["prepare"]>): ReturnType<D1Like["prepare"]> => ({
    ...s,
    bind: (...v: unknown[]) => wrap(s.bind(...v)),
    all: async <X>() => (ran++, { ...(await s.all<X>()), meta: { size_after: size() } }),
  });
  return { sql, db: { prepare: (q: string) => wrap(sql.api.prepare(q)), batch: (s) => sql.api.batch(s) } as D1Like, ran: () => ran };
}

type Sql = ReturnType<typeof d1>;
const row = (sql: Sql, token = TOK) => sql.rows("SELECT writes, bytes FROM platform_usage WHERE token = ?", token)[0] as { writes: number; bytes: number } | undefined;
/** Say that an app (or the apps with no account) used this much of its bytes today. */
const used = (sql: Sql, times: number, token = TOK) =>
  sql.db.prepare("INSERT INTO platform_usage (token, day, bytes) VALUES (?, '2026-12-05', ?) ON CONFLICT (token, day) DO UPDATE SET bytes = excluded.bytes").run(token, Math.ceil(DAY_BYTES * times));
const LATER = new Date(T + AGAIN_MS);

describe("takeRoom: one app's budget of the day", () => {
  it("counts a request once, in one row, and keeps everything under the budget", async () => {
    const sql = d1();
    for (let i = 1; i <= 3; i++) {
      const r = await takeRoom(sql.api, TOK, [all()], NOW);
      expect(r).toMatchObject({ room: "all", dropped: {} });
      expect(r.batches[0]!.spans).toHaveLength(1);
    }
    expect(sql.rows("SELECT COUNT(*) AS n FROM platform_usage")).toEqual([{ n: 1 }]);
    // errors 7 and 14 in Problems, spans 3, logs 2, metrics 4, check-ins 4, sessions 3
    expect(row(sql)!.writes).toBe(3 * 37);
    // a page's error is not written to Problems from here
    await takeRoom(sql.api, TOK, [{ ...all(), source: "browser" }], NOW);
    expect(row(sql)!.writes).toBe(3 * 37 + 23);
  });

  it("past the budget keeps errors and check-ins, then check-ins alone, then nothing, and says what it left out", async () => {
    const sql = d1();
    const want = [
      [1, "errors", ["errors", "checkins"]],
      [ERRORS_UNTIL, "checkins", ["checkins"]],
      [CHECKINS_UNTIL, "none", []],
    ] as const;
    for (const [times, room, kept] of want) {
      used(sql, times);
      clearUsageCache();
      const r = await takeRoom(sql.api, TOK, [all()], NOW);
      expect(r.room).toBe(room);
      const kinds = ["errors", "spans", "logs", "metrics", "checkins", "sessions"] as const;
      expect(r.dropped).toEqual(Object.fromEntries(kinds.filter((k) => !(kept as readonly string[]).includes(k)).map((k) => [k, 1])));
      for (const k of kinds) expect(r.batches[0]?.[k].length ?? 0, `${room} ${k}`).toBe((kept as readonly string[]).includes(k) ? 1 : 0);
    }
  });

  it("what is dropped does not use up the room kept for errors and check-ins: only what is kept is counted", async () => {
    const sql = d1();
    used(sql, 1);
    const flood = emptyBatch("node", {});
    flood.logs = Array.from({ length: 500 }, () => ({ ...all().logs[0]!, body: "x".repeat(1_000) }));
    const before = row(sql)!.bytes;
    for (let i = 0; i < 100; i++) {
      clearUsageCache(); // each from an isolate that does not know this app yet
      expect((await takeRoom(sql.api, TOK, [flood], NOW)).room).toBe("errors");
    }
    expect(row(sql)!.bytes).toBe(before);
    clearUsageCache();
    expect((await takeRoom(sql.api, TOK, [all()], NOW)).batches[0]!.checkins).toHaveLength(1);
  });

  it("past the last limit writes nothing, and asks the database once a minute at most", async () => {
    const { sql, db, ran } = sized(() => undefined);
    used(sql, CHECKINS_UNTIL);
    const before = row(sql);
    for (let i = 0; i < 50; i++) expect(await takeRoom(db, TOK, [all()], NOW)).toMatchObject({ room: "none", batches: [] });
    expect(ran()).toBe(1);
    expect(row(sql)).toEqual(before);
    // the next UTC day starts again
    expect((await takeRoom(db, TOK, [all()], new Date(T + DAY))).room).toBe("all");
  });

  it("gives back the spans and log lines the stores refused: an app is charged for what is kept", async () => {
    const sql = d1();
    const b = all();
    b.spans = Array.from({ length: 10 }, () => b.spans[0]!);
    const r = await takeRoom(sql.api, TOK, [b], NOW);
    const before = row(sql)!;
    await r.giveBack({ spans: 5, errors: 1 });
    // a refused span still counted in the request timings: half a row of its three stays charged
    expect(row(sql)!.writes).toBe(before.writes - 12);
    expect(row(sql)!.bytes).toBeLessThan(before.bytes);
    await r.giveBack({});
    expect(row(sql)!.writes).toBe(before.writes - 12);
    // so a flood of spans that are all refused reaches the budget too
    clearUsageCache();
    const all500 = { ...emptyBatch("node", {}), spans: Array.from({ length: 500 }, () => b.spans[0]!) };
    sql.db.exec("DELETE FROM platform_usage");
    await (await takeRoom(sql.api, TOK, [all500], NOW)).giveBack({ spans: 500 });
    expect(row(sql)!.writes).toBe(250);
    expect(row(sql)!.bytes).toBe(0);
  });

  it("small records count by the rows they write, whatever their bytes; another app has its own budget", async () => {
    const sql = d1();
    const b = emptyBatch("node", {});
    b.sessions = Array.from({ length: 500 }, () => all().sessions[0]!);
    await takeRoom(sql.api, TOK, [b], NOW);
    expect(row(sql)!.writes).toBe(1_500);
    sql.db.prepare("UPDATE platform_usage SET writes = ?").run(DAY_WRITES);
    expect((await takeRoom(sql.api, TOK, [b], NOW)).room).toBe("errors");
    expect((await takeRoom(sql.api, OTHER, [b], NOW)).room).toBe("all");
  });

  it("metric points count by the rows they are added up into, not one by one", async () => {
    const points = (make: (i: number) => object): PBatch => readIngest({ schema: INGEST_SCHEMA, source: "node", metrics: Array.from({ length: 500 }, (_, i) => make(i)) }, T)!;
    const rows = (sql: Sql) => ["metric_series", "metric_points", "metric_buckets"].map((t) => (sql.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0] as { n: number }).n).reduce((a, b) => a + b);
    const charge = async (b: PBatch, sql = d1()) => {
      const had = rows(sql);
      sql.db.exec("DELETE FROM platform_usage");
      const taken = await takeRoom(sql.api, TOK, [b], NOW);
      const before = row(sql)!;
      const r = await recordMetrics(sql.api, TOK, b, NOW);
      await taken.giveBack({ metrics: r.dropped });
      return { before, after: row(sql)!, rows: rows(sql) - had, dropped: r.dropped };
    };
    // a server that times every request sends many points of one series: some 30 rows, not 500 of them
    const timings = await charge(points((i) => ({ name: "http.ms", type: "distribution", value: 1 + (i % 40), ts: T })));
    expect(timings.rows).toBeGreaterThan(20);
    expect(timings.before.writes).toBeGreaterThanOrEqual(timings.rows);
    expect(timings.before.writes).toBeLessThan(2 * timings.rows);
    expect(timings.before.bytes).toBeLessThan(10_000);
    expect(timings.after).toEqual(timings.before);
    // a series each: every point is rows of its own
    const sql = d1();
    const queue = (from: number) => points((i) => ({ name: "queue", type: "gauge", value: i, tags: { q: `q${from + i}` }, ts: T }));
    const many = await charge(queue(0), sql);
    expect(many.before.writes).toBeGreaterThanOrEqual(many.rows);
    expect(many.before.writes).toBeLessThan(2 * many.rows);
    // what the list of series has no place for is given back, but for the little that refusing it costs
    const over = await charge(queue(500), sql);
    expect(over).toMatchObject({ dropped: 500, rows: 0, before: { writes: many.before.writes } });
    expect(over.after).toEqual({ writes: 51, bytes: 0 });
  });

  it("apps with no account share one budget, anyone can make those; an app with a plan of its own has its own", async () => {
    const sql = d1();
    used(sql, CHECKINS_UNTIL, NO_ACCOUNT);
    for (const t of FREE) expect((await takeRoom(sql.api, t, [all()], NOW)).room, t).toBe("none");
    expect((await takeRoom(sql.api, TOK, [all()], NOW)).room).toBe("all");
    // claimed by an account, or paid for as a Shopify store is (projects.plan): within a minute it has its own
    sql.db.exec(`UPDATE projects SET account_id = 'a_1' WHERE token = '${FREE[0]}'; UPDATE projects SET plan = 'team' WHERE token = '${FREE[1]}'`);
    for (const t of FREE) expect((await takeRoom(sql.api, t, [all()], LATER)).room, t).toBe("all");
  });

  it("lets everything through when the counter cannot be used (before migration 0062)", async () => {
    const sql = d1();
    sql.db.exec("DROP TABLE platform_usage");
    expect(await takeRoom(sql.api, TOK, [all()], NOW)).toMatchObject({ room: "all", dropped: {} });
    expect(await usedToday(sql.api, TOK, NOW, "session_ids")).toBe(0);
  });

  it("over SIZE_STOP keeps check-ins only, for any app (a dropped one would be told as a missed job), and starts again when there is room", async () => {
    let size = SIZE_STOP - 1;
    const { db } = sized(() => size);
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await takeRoom(db, TOK, [all()], NOW)).room).toBe("all");
    size = SIZE_STOP;
    for (const t of [TOK, OTHER, FREE[0]]) {
      const r = await takeRoom(db, t, [all()], new Date(T + 1_000));
      expect(r.room, t).toBe("checkins");
      expect(r.batches[0]!.checkins, t).toHaveLength(1);
      expect(r.batches[0]!.errors, t).toEqual([]);
    }
    expect(said).toHaveBeenCalledTimes(1);
    expect(String(said.mock.calls[0]![0])).not.toContain("gc_");
    said.mockRestore();
    size = SIZE_STOP - 1;
    expect((await takeRoom(db, TOK, [all()], new Date(T + 2_000 + AGAIN_MS))).room).toBe("all");
  });

  it("the other counters are apart from the budget; the sweep keeps three days; an app's row goes with it", async () => {
    const sql = d1();
    await sql.api.batch([addUsage(sql.api, TOK, NOW, { session_ids: 5 }), addUsage(sql.api, TOK, NOW, { session_ids: 2, releases: 1 })]);
    expect(await usedToday(sql.api, TOK, NOW, "session_ids")).toBe(7);
    expect(await usedToday(sql.api, TOK, NOW, "releases")).toBe(1);
    expect((await takeRoom(sql.api, TOK, [all()], NOW)).room).toBe("all");
    for (const d of [1, 2, 3, 4]) await sql.api.batch([addUsage(sql.api, TOK, new Date(T - d * DAY), { releases: 1 })]);
    await sweepUsage(sql.api, NOW);
    expect(sql.rows("SELECT day FROM platform_usage ORDER BY day").map((r) => r.day)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05"]);
    await forgetUsage(sql.api, TOK);
    expect(sql.rows("SELECT * FROM platform_usage")).toEqual([]);
  });
});

describe("sizeNotice: a word to us before the database is full", () => {
  it("writes once a day from SIZE_WARN on, names no app, and says when the platform has stopped", async () => {
    let size = SIZE_WARN - 1;
    const { db } = sized(() => size);
    const sent: { to: unknown; subject: string; text: string }[] = [];
    const env = { DB: db, EMAIL: { send: async (m: { to: unknown; subject: string; text: string }) => void sent.push(m) } } as unknown as Env;
    expect(await sizeNotice(env, NOW)).toBe(false);
    size = SIZE_WARN;
    expect(await sizeNotice(env, NOW)).toBe(true);
    expect(await sizeNotice(env, NOW)).toBe(false);
    size = SIZE_STOP;
    expect(await sizeNotice(env, new Date(T + DAY))).toBe(true);
    expect(sent.map((m) => m.to)).toEqual(["support@genclass.dev", "support@genclass.dev"]);
    expect(sent[0]!.subject).toContain("filling up");
    expect(sent[1]!.subject).toContain("not being stored");
    expect(sent.map((m) => m.text).join()).not.toContain("gc_");
    // no mail binding, or a database that does not say its size: nothing, and nothing thrown
    expect(await sizeNotice({ DB: db } as unknown as Env, NOW)).toBe(false);
    expect(await sizeNotice({ DB: d1().api, EMAIL: env.EMAIL } as unknown as Env, new Date(T + 2 * DAY))).toBe(false);
  });
});

describe("the daily run deletes what is left of an app that no longer exists (lifecycle.ts forgetOrphans)", () => {
  it("its checks, its saved Sentry address and its records go; every app that exists keeps its own", async () => {
    const sql = d1();
    const GONE = "gc_usageusageusageusage09";
    for (const t of [TOK, FREE[0], GONE]) {
      sql.db.prepare("INSERT INTO monitors (token, slug, kind, created, updated, url, interval_min, state, was, since) VALUES (?, 'home', 'uptime', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'https://example.com/', 5, 'ok', 'ok', '2026-12-01T00:00:00Z')").run(t);
      sql.db.prepare("INSERT INTO platform_settings (token) VALUES (?)").run(t);
      sql.db.prepare("INSERT INTO platform_usage (token, day) VALUES (?, '2026-12-05')").run(t);
    }
    sql.db.exec(`INSERT INTO platform_usage (token, day) VALUES ('${NO_ACCOUNT}', '2026-12-05')`);
    await platformRetention(sql.api, undefined, NOW);
    for (const table of ["monitors", "platform_settings"]) expect(sql.rows(`SELECT token FROM ${table} ORDER BY token`).map((r) => r.token), table).toEqual([TOK, FREE[0]]);
    expect(sql.rows("SELECT token FROM platform_usage ORDER BY token").map((r) => r.token)).toEqual([NO_ACCOUNT, TOK, FREE[0]]);
  });
});

describe("the intake (ingest.ts): the limiter before the body, dropped records in the answer", () => {
  async function world(over: Partial<Env> = {}) {
    const sql = d1();
    const env: Env = { BUCKET: { async put() {} }, DB: sql.api, ...over };
    const p = await createProject(sql.api, "Shop", new Date("2026-11-20T00:00:00Z"));
    sql.db.exec(`UPDATE projects SET account_id = 'a_1' WHERE token = '${p.token}'`);
    /** A request whose body says whether anyone read it. */
    const post = (path: string, body: string, headers: Record<string, string>) => {
      const read = { body: false };
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          read.body = true;
          c.enqueue(new TextEncoder().encode(body));
          c.close();
        },
      }, { highWaterMark: 0 });
      const req = new Request(`https://genclass.dev${path}`, { method: "POST", body: stream, headers: { "cf-connecting-ip": "203.0.113.9", ...headers }, duplex: "half" } as RequestInit);
      return handle(req, env, { now: () => NOW }).then((res) => ({ res, read }));
    };
    return { sql, env, p, post };
  }
  const body = () => JSON.stringify({ schema: INGEST_SCHEMA, source: "node", errors: [{ type: "TypeError", message: "x", level: "error", ts: T }], logs: [{ ts: T, level: "info", body: "a line" }] });
  const refusing = (from: number) => {
    const keys: string[] = [];
    return { keys, limiter: { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length < from }) } };
  };

  it("answers 429 without reading the body, on every route", async () => {
    for (const [path, type] of [["/v1/ingest", "application/json"], ["/v1/logs", "application/json"], ["/v1/traces", "application/x-protobuf"]] as const) {
      const w = await world({ LIMIT: refusing(1).limiter });
      const { res, read } = await w.post(path, body(), { "content-type": type, authorization: `Bearer ${w.p.token}` });
      expect(res.status, path).toBe(429);
      expect(res.headers.get("retry-after"), path).toBe("60");
      expect(read.body, path).toBe(false);
    }
  });

  it("counts a request once, by its key and address, and by the address alone when the key is only in the body; keeps neither", async () => {
    const l = refusing(99);
    const w = await world({ LIMIT: l.limiter });
    expect((await w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` })).res.status).toBe(202);
    expect(l.keys).toHaveLength(1);
    expect(l.keys[0]).toMatch(/^ing:[0-9a-f]{32}$/);
    l.keys.length = 0;
    expect((await w.post("/v1/ingest", JSON.stringify({ ...JSON.parse(body()), token: w.p.token }), { "content-type": "text/plain" })).res.status).toBe(202);
    expect(l.keys.map((k) => k.split(":")[0])).toEqual(["ingip", "ing"]);
    expect(l.keys.join()).not.toContain("203.0.113.9");
  });

  it("an address that makes up keys is refused without a lookup or a read of its body", async () => {
    let asked = 0;
    const w = await world({ LIMIT: { limit: async ({ key }: { key: string }) => ({ success: !key.startsWith("ingip:") || ++asked <= 2 }) } });
    const stranger = (i: number) => w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer gc_${String(i).padStart(22, "x")}` });
    expect((await w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` })).res.status).toBe(202);
    expect((await stranger(1)).res.status).toBe(403);
    expect((await stranger(2)).res.status).toBe(403);
    expect((await stranger(3)).res.status).toBe(429);
    const lookups: string[] = [];
    const prepare = w.env.DB!.prepare.bind(w.env.DB);
    w.env.DB!.prepare = (q) => (lookups.push(q), prepare(q));
    const { res, read } = await stranger(4);
    expect(res.status).toBe(429);
    expect(read.body).toBe(false);
    expect(lookups).toEqual([]);
    // an app's own key, which this isolate knows, still gets in from that address
    expect((await w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` })).res.status).toBe(202);
  });

  it("a small body that holds a great many values is refused before it is parsed", async () => {
    const w = await world();
    const many = `{"schema":"${INGEST_SCHEMA}","errors":[${"{},".repeat(MAX_VALUES)}{}]}`;
    const parse = vi.spyOn(JSON, "parse");
    const { res } = await w.post("/v1/ingest", many, { "content-type": "application/json", authorization: `Bearer ${w.p.token}` });
    expect(parse.mock.calls.filter(([t]) => typeof t === "string" && t.length > 10_000)).toEqual([]);
    parse.mockRestore();
    expect(res.status).toBe(413);
    expect((await w.post("/v1/logs", `{"resourceLogs":[${"{},".repeat(500_000)}{}]}`, { "content-type": "application/json", authorization: `Bearer ${w.p.token}` })).res.status).toBe(413);
  });

  it("past the ceiling of requests with errors, the errors are dropped and the rest of the request is kept", async () => {
    const keys: string[] = [];
    const w = await world({ ERROR_LIMIT: { limit: async ({ key }) => (keys.push(key), { success: false }) } });
    const { res } = await w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, accepted: { logs: 1 }, dropped: { errors: 1 } });
    expect(keys.join()).toMatch(/^perr:[0-9a-f]{32}$/);
    await w.post("/v1/ingest", JSON.stringify({ schema: INGEST_SCHEMA, logs: [{ ts: T, level: "info", body: "no error" }] }), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` });
    expect(keys).toHaveLength(1);
  });

  it("an error is tried once more when the database refuses it, and is dropped, never accepted, when it does so again", async () => {
    for (const refusals of [1, 2]) {
      const w = await world();
      const batch = w.env.DB!.batch.bind(w.env.DB);
      const prepare = w.env.DB!.prepare.bind(w.env.DB);
      const issues = new WeakSet<object>();
      let left = refusals;
      w.env.DB!.prepare = (q) => {
        const s = prepare(q);
        if (/INSERT INTO issues\b/.test(q)) {
          const bind = s.bind.bind(s);
          s.bind = (...v: unknown[]) => {
            const b = bind(...v);
            issues.add(b);
            return b;
          };
        }
        return s;
      };
      w.env.DB!.batch = async (list) => {
        if (left > 0 && list.some((s) => issues.has(s))) {
          left--;
          throw new Error("D1_ERROR: overloaded");
        }
        return batch(list);
      };
      const { res } = await w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` });
      expect(res.status).toBe(202);
      expect(left).toBe(0);
      expect(await res.json()).toEqual(refusals === 1 ? { ok: true, accepted: { errors: 1, logs: 1 }, dropped: {} } : { ok: true, accepted: { logs: 1 }, dropped: { errors: 1 } });
    }
  });

  it("past the budget the answer is still 202, with what was left out under dropped and never under accepted", async () => {
    const w = await world();
    used(w.sql, 1, w.p.token);
    const { res } = await w.post("/v1/ingest", body(), { "content-type": "application/json", authorization: `Bearer ${w.p.token}` });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, accepted: { errors: 1 }, dropped: { logs: 1 } });
    expect(w.sql.rows("SELECT COUNT(*) AS n FROM logs")[0]!.n).toBe(0);
    expect(w.sql.rows("SELECT COUNT(*) AS n FROM issues")[0]!.n).toBe(1);
  });
});
