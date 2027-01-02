// What a busy app keeps of its failures (src/platform/traces.ts): a long job keeps the span that says what it was and
// where it broke, a failed request keeps its trace late in a busy hour, and a check does not call a healthy request
// slow or an unrelated call the cause of an error. Each case next to the one it must not change.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { emptyBatch, INGEST_SCHEMA } from "../src/platform/model.js";
import type { PBatch, PSpan } from "../src/platform/model.js";
import { analyse, CHECKS, getTrace, listTraces, PARTS_MAX, recordSpans, SPANS_MAX, traceHash, TRACE_BUDGET } from "../src/platform/traces.js";
import { call, createApp, now, resetClock, setNow, setup, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

const TOK = "gc_tracetracetracetrace01";
const NOW = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
const T0 = NOW.getTime() - 60_000;
const hex = (n: number, len: number): string => n.toString(16).padStart(len, "0");
/** A trace id from a number, its characters mixed so that ids are spread as an SDK's random ones are. */
const tid = (n: number): string => `${hex(Math.imul(n + 1, 2_654_435_761) >>> 0, 8)}${hex(n + 1, 24)}`;
let seq = 1;
const S = (traceId: string, o: Partial<PSpan> = {}): PSpan => ({ traceId, spanId: `b${hex(seq++, 15)}`, name: "work", kind: "internal", start: T0, ms: 10, status: "ok", ...o });
const batch = (spans: PSpan[]): PBatch => ({ ...emptyBatch("node", { service: "api" }), spans });

describe("traces: a trace past its limits keeps its root and its failure", () => {
  /** A job whose steps arrive in parts and whose failure and root come in the last one, as they end last. */
  async function job(steps: number, perPart: number, last: (root: PSpan) => PSpan[]) {
    const sql = d1();
    const id = tid(1);
    const root = S(id, { name: "nightly export", kind: "server", start: T0 - 1, ms: 50_000, status: "error" });
    for (let i = 0; i < steps; i += perPart) await recordSpans(sql.api, TOK, batch(Array.from({ length: Math.min(perPart, steps - i) }, (_, k) => S(id, { parentId: root.spanId, name: `step ${i + k}`, start: T0 + i + k }))), NOW);
    const out = await recordSpans(sql.api, TOK, batch(last(root)), NOW);
    const row = (await listTraces(sql.api, TOK))[0]!;
    return { sql, id, root, out, row };
  }

  it("a job of more steps than a trace holds is named by its root, counts its failure and shows both", async () => {
    const { sql, id, root, row } = await job(1200, 300, (r) => [S(r.traceId, { parentId: r.spanId, name: "upload", status: "error", start: T0 + 1200 }), r]);
    expect(row).toMatchObject({ name: "nightly export", rootMs: 50_000, errors: 2, cut: true });
    expect(row.spans).toBeLessThanOrEqual(SPANS_MAX);
    expect(row.spans + row.dropped).toBe(1202);
    expect(await listTraces(sql.api, TOK, { errorsOnly: true })).toHaveLength(1);
    const v = (await getTrace(sql.api, TOK, id))!;
    expect(v.spans[0]!.spanId).toBe(root.spanId);
    expect(v.findings.some((f) => f.kind === "failed-span" && f.title === "upload failed")).toBe(true);
  });

  it("so does one sent in more parts than a trace holds, whatever failed before its end", async () => {
    const { row } = await job(PARTS_MAX + 10, 1, (r) => [r]);
    expect(row).toMatchObject({ name: "nightly export", errors: 1 });
    expect(row.parts).toBeLessThanOrEqual(PARTS_MAX);
    // every step fails: the failures use up their own room, never the root's
    const sql = d1();
    const id = tid(2);
    const root = S(id, { name: "import", ms: 9000 });
    for (let i = 0; i < 6; i++) await recordSpans(sql.api, TOK, batch(Array.from({ length: 300 }, () => S(id, { parentId: root.spanId, status: "error" }))), NOW);
    await recordSpans(sql.api, TOK, batch([...Array.from({ length: 100 }, () => S(id, { parentId: root.spanId, status: "error" })), root]), NOW);
    const all = (await listTraces(sql.api, TOK))[0]!;
    expect(all).toMatchObject({ name: "import", rootMs: 9000 });
    expect(all.spans).toBe(SPANS_MAX);
    expect((await getTrace(sql.api, TOK, id))!.spans.some((s) => s.spanId === root.spanId)).toBe(true);
  });
});

describe("traces: a busy hour keeps its failures to the end", () => {
  it("20,000 traces an hour, 4% slow and 1% failed: 9 in 10 failed ones are kept in every ten minutes", async () => {
    const sql = d1();
    const PER_MINUTE = 333;
    const failed = Array.from({ length: 6 }, () => 0);
    const keptFailed = Array.from({ length: 6 }, () => 0);
    let slowKept = 0;
    let n = 100;
    for (let minute = 0; minute < 60; minute++) {
      const at = new Date(NOW.getTime() + minute * 60_000 + 30_000);
      const spans: PSpan[] = [];
      for (let i = 0; i < PER_MINUTE; i++) {
        const id = tid(n++);
        const u = traceHash(`${id}x`) / 1_000_000;
        spans.push(S(id, { name: u < 0.01 ? "failed" : u < 0.05 ? "slow" : "ok", start: at.getTime() - 5000, kind: "server", ms: u >= 0.01 && u < 0.05 ? 1500 : 50, status: u < 0.01 ? "error" : "ok" }));
      }
      const tens = Math.floor(minute / 10);
      failed[tens]! += spans.filter((s) => s.status === "error").length;
      for (let i = 0; i < spans.length; i += 50) await recordSpans(sql.api, TOK, batch(spans.slice(i, i + 50)), at);
      if (minute % 10 === 9) keptFailed[tens] = Number(sql.rows("SELECT COUNT(*) AS n FROM traces WHERE errors > 0")[0]!.n) - keptFailed.slice(0, tens).reduce((a, b) => a + b, 0);
    }
    slowKept = Number(sql.rows("SELECT COUNT(*) AS n FROM traces WHERE root_ms >= 1000")[0]!.n);
    failed.forEach((f, i) => {
      expect(f).toBeGreaterThan(15);
      expect(keptFailed[i]! / f, `minutes ${i * 10} to ${i * 10 + 9}: ${keptFailed[i]} of ${f}`).toBeGreaterThan(0.9);
    });
    expect(slowKept).toBeGreaterThan(300);
    expect(Number(sql.rows("SELECT COUNT(*) AS n FROM traces")[0]!.n)).toBeLessThanOrEqual(TRACE_BUDGET);
  }, 30_000);

  it("a flood of failures leaves room for those of the last minutes, and never passes the budget", async () => {
    const sql = d1();
    let n = 100_000;
    const flood = async (minute: number, count: number): Promise<number> => {
      const at = new Date(NOW.getTime() + minute * 60_000);
      let kept = 0;
      for (let i = 0; i < count; i += 50) kept += (await recordSpans(sql.api, TOK, batch(Array.from({ length: 50 }, () => S(tid(n++), { status: "error", start: at.getTime() - 100 }))), at)).traces;
      return kept;
    };
    expect(await flood(0, 4000)).toBeGreaterThan(TRACE_BUDGET * 0.75);
    for (let m = 1; m < 60; m++) expect(await flood(m, 100), `minute ${m}`).toBeGreaterThan(0);
    expect(sql.rows("SELECT kept FROM trace_hours")).toEqual([{ kept: TRACE_BUDGET }]);
  }, 30_000);
});

describe("traces: checks that point at the wrong thing", () => {
  const DB = (q: string): Partial<PSpan> => ({ name: q, op: "db", kind: "client", attrs: { db: "postgresql", "db.query": q } });

  it("six fast reads of a healthy request are not an N+1; the same six that take 50 ms in all are", () => {
    const request = (ms: number): PSpan[] => {
      const root = S(tid(9), { name: "GET /cart", kind: "server", ms: 400 });
      return [root, ...Array.from({ length: 6 }, (_, i) => S(tid(9), { parentId: root.spanId, start: T0 + i * 20, ms, ...DB("SELECT * FROM items WHERE id = ?") }))];
    };
    expect(analyse(request(0.4)).filter((f) => f.kind === "repeated-query")).toEqual([]);
    expect(analyse(request(8.2)).filter((f) => f.kind === "repeated-query")).toEqual([]);
    expect(analyse(request(CHECKS.repeatedQueryMs / 6 + 0.1)).filter((f) => f.kind === "repeated-query")).toHaveLength(1);
  });

  it("a failure is never cut from the list by larger timings, however fast it failed", () => {
    const id = tid(10);
    const root = S(id, { name: "POST /pay", kind: "server", ms: 60_000 });
    const spans = [root];
    // five of every timing check: slow queries, repeated ones, calls one after another, slow servers
    for (let g = 0; g < 5; g++) {
      const group = S(id, { parentId: root.spanId, name: `group ${g}`, start: T0 + g * 10_000, ms: 9000 });
      spans.push(group);
      for (let i = 0; i < 6; i++) spans.push(S(id, { parentId: group.spanId, start: T0 + g * 10_000 + i * 600, ms: 590, ...DB(`SELECT * FROM t${g} WHERE id = ?`) }));
      const calls = S(id, { parentId: root.spanId, name: `calls ${g}`, start: T0 + g * 10_000, ms: 9000 });
      spans.push(calls);
      for (let i = 0; i < 3; i++) {
        const c = S(id, { parentId: calls.spanId, name: `GET /c${g}`, kind: "client", op: "http", start: T0 + g * 10_000 + i * 900, ms: 850, attrs: { method: "GET" } });
        spans.push(c, S(id, { parentId: c.spanId, name: `GET /c${g}`, kind: "server", start: c.start + 1, ms: 800 }));
      }
    }
    spans.push(S(id, { parentId: root.spanId, start: T0 + 55_000, ms: 6, status: "error", ...DB("INSERT INTO payments VALUES (?)") }));
    const f = analyse(spans);
    expect(f.length).toBe(CHECKS.max);
    expect(f.some((x) => x.kind === "failed-span" && x.title.startsWith("INSERT INTO payments"))).toBe(true);
    expect(f.map((x) => x.ms)).toEqual([...f.map((x) => x.ms)].sort((a, b) => b - a));
  });
});

describe("platform overview: what is given as the cause of an error", () => {
  beforeEach(() => {
    setNow(NOW);
    resetTokenCache();
  });
  afterEach(() => resetClock());

  /** The overview's causes for a request that raised an error, with these spans under its server span. */
  async function causes(under: { name: string; op: string; ms: number; status: "ok" | "error" }[]) {
    const t = setup();
    const s = await signedIn(t.env);
    const app = await createApp(t.env, s.cookie);
    const trace = tid(77);
    const root = `c${hex(1, 15)}`;
    const head = { traceId: trace, start: T0 };
    const body = {
      schema: INGEST_SCHEMA,
      source: "node",
      service: "api",
      errors: [{ type: "PaymentError", message: "not saved", level: "error", ts: T0, route: "/api/pay", handled: false, frames: [{ fn: "pay", file: "/srv/pay.js", line: 3, app: true }], traceId: trace, spanId: root }],
      spans: [{ ...head, spanId: root, name: "POST /api/pay", kind: "server", ms: 420, status: "ok" }, ...under.map((u, i) => ({ ...head, spanId: `d${hex(i + 1, 15)}`, parentId: root, kind: "client", ...u }))],
    };
    const r = await handle(new Request("https://genclass.dev/v1/ingest", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${app.token}` } }), t.env, { now });
    expect(r.status).toBe(202);
    const o = (await (await call(t.env, "GET", `/api/account/projects/${app.id}/platform/overview`, { cookie: s.cookie })).json()) as { cause: { traceId: string; finding: { kind: string; title: string } | null }[] };
    expect(o.cause).toHaveLength(1);
    expect(o.cause[0]!.traceId).toBe(trace);
    return o.cause[0]!.finding;
  }

  it("names the call that failed, not a slower one that did not, and nothing when no call failed", async () => {
    const rates = { name: "GET /v1/rates", op: "http", ms: 380, status: "ok" as const };
    expect(await causes([rates, { name: "INSERT INTO payments", op: "db", ms: 6, status: "error" }])).toMatchObject({ kind: "failed-span", title: "INSERT INTO payments failed" });
    expect(await causes([rates])).toBeNull();
  });
});
