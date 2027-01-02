// The trace store and the trace view (owner request, 2026-12-05; migration 0054): the spans an app's SDKs report,
// kept per trace, listed, and shown as one tree with measured checks on it. What arrives is a PBatch that
// src/platform/model.ts already cut down; nothing is stored here that is not in it, and nothing is scrubbed again.
//
// Storage
// - One row per trace (`traces`: what the list shows) and one part per trace and request (`trace_parts`: that
//   request's spans of the trace as JSON). A request costs one write per trace it touches plus one part, never one
//   per span. Parts may arrive in any order and from several services: the trace's row is upserted so that its start
//   is the smallest and its end the largest seen, its counts add up, and its root is the best one seen (a span with
//   no parent, before a span whose parent was not in its own request; of two alike the one that started first).
// - Limits: SPANS_MAX spans and PARTS_MAX parts per trace, PART_BYTES of JSON per part, TRACES_PER_REQUEST traces per
//   request. Spans past a limit are not stored; they are counted in the trace's `dropped` (a trace past
//   TRACES_PER_REQUEST included, when it already has a row; a new one is not created, and counts as a new trace not
//   kept in the hour) and in the answer. When a part must be cut, spans with an error go first (at most ERRORS_FIRST
//   ahead of the root) and the root next, so those are the last to be lost. A part cut at SPANS_MAX still counts whole
//   toward the row's start, end and root: the row describes the trace as it arrived, the parts hold what was kept.
// - A root ends last, so in a trace past its limits it would be the one span left out, with the failure that ended the
//   trace. So the last 2 * RESERVE_SPANS spans and 2 * RESERVE_PARTS parts of a trace are only for a part that holds an
//   error or a root, and the last half of that only for a root (a span with no parent, or a server span whose caller
//   is elsewhere): a trace holds at most 950 ordinary spans in 60 ordinary parts.
// - The limits hold under concurrent requests: they are checked in SQL, in the statement that writes.
//
// What is kept when an app sends a lot (the keep rule)
// - Each app has a budget of new traces per UTC hour of the collector's clock (TRACE_BUDGET; a parameter). `used` is
//   the number kept so far in the hour.
// - A trace that already has a row is always added to: it costs no budget, so a kept trace stays whole.
// - Of the budget, 80% is for every trace. The last 20% is for traces with an error only, and opens a sixtieth of it
//   with every minute of the hour: a flood early in the hour, of failures or of anything else, leaves room for the
//   failures of its last minutes. Past what is open, a new trace is refused, whatever it holds.
// - Within that, a new trace whose part holds an error span, or a root that took SLOW_ROOT_MS or more, is kept.
// - Any other new trace is kept while less than half of the budget is used. From half on, it is kept only when
//   traceHash(trace id) / HASH_SPACE is below a share that shrinks by a fifth with every twentieth of the budget
//   used: 0.8 from 50%, 0.6 from 55%, 0.4 from 60%, 0.2 from 65% and 0 from 70%, so that what is left up to 80% is for
//   slow ones. keepShare gives the share, keepsNew the whole rule; the SQL applies the same one.
// - Within one request, `used` is what was used when the request began, and the new traces that pass the rule are
//   counted against the budget in order (those with an error first, then those with a slow root), so a request takes
//   at most what is left of the budget and refuses no trace that fits in it.
// - The hash depends on the trace id alone, and the share only on how much of the budget is used, so every request
//   and every service decides the same way about one trace while the share stands. The share only shrinks within an
//   hour: a trace refused once stays refused in that hour, one with an error excepted, whose room grows. Two cases keep
//   a trace in part, and both are stated here because no rule without a buffer avoids them: a later part that holds the
//   error after an earlier part was refused, and parts on both sides of the end of an hour.
//
// The view
// - getTrace merges a trace's parts, adds the spans of at most LINKED_TRACES other traces linked to it (a span's
//   `link`, followed both ways), drops repeats of a span id within its trace (the newest part's copy wins; a span id
//   is only unique within a trace, so spans are keyed by trace and id), and orders the spans as a tree: each under its
//   parent in its own trace, a linked server span under the span that links to it, children by start. Each span
//   gets its depth, its own time (its duration less the time its children cover) and its offset from the first span.
// - A server span that answers a client or browser span on another machine can be reported on a clock that
//   disagrees. When such a span does not lie inside its caller, it and what hangs under it are moved to sit inside
//   it (centred, or start to start when it is the longer one). Only `offset` moves; `start` stays as reported.
// - Parent loops and link loops in what was sent are cut, so the result is always a tree and the work stays bounded.
//
// Measured checks (analyse)
// - Every finding is a measurement against a threshold written in CHECKS, `type: "check"`: never a model finding,
//   never a diagnosis. The thresholds, with Sentry's documented ones for comparison:
//     bottleneck           per trace of two spans or more, the span with the most time of its own, when that is at
//                          least 30% of the trace's root span and at least 100 ms
//     repeated-query       5 or more database spans with the same statement shape under one parent (the N+1
//                          pattern) that took 50 ms or more in all; ms is that total (Sentry: more than five spans
//                          and over 50 ms in all)
//     slow-query           a database span of 500 ms or more, grouped by statement shape (Sentry: 1,000 ms for a
//                          SELECT, seen 100 times)
//     sequential-requests  3 or more client HTTP spans under one parent, each 100 ms or more, each starting when
//                          the one before has ended (1 ms of slack); ms is what running them together would save:
//                          their sum less the longest (Sentry: more than 3 spans over 500 ms saving over 2,000 ms)
//     failed-span          a span with status error that has no failed span under it: where the trace broke. Its
//                          spanIds list it first, then the failed spans above it
//     slow-server          a caller span of 300 ms or more whose server span (the one it links, or its server
//                          child) took 80% or more of it; ms is the server's time. The 300 ms floor keeps fast
//                          requests out: a 10 ms request mostly spent on the server is not slow
//     slow-network         such a pair where the server span took less than 30% and the rest is 300 ms or more;
//                          ms is the rest (the network, a queue for a connection, a proxy)
//   A database span has op "db" or "db.*" (Sentry's "db.sql.query"), or a `db` or `db.query` attribute. A client
//   HTTP span is a span of kind "client" or "browser" (the browser's own span of a request) that is not a database
//   span and has op "http" or "http.*" or a `method` attribute. A caller span is any client span but a database's,
//   or a browser span of a request; a page load is not one. At most 5 findings per kind and 20 in all, sorted by ms
//   (time lost or to be saved), largest first; of failed spans the 5 deepest are reported, each with its own ms, and
//   none of them is among those past the 20 (a failure is often fast, and it is what an error is traced to).
//   Equal ms keep this order of kinds: failed-span, bottleneck, repeated-query, slow-query, sequential-requests,
//   slow-server, slow-network.
//
// Bounds
// - recordSpans: one db.batch of at most TRACES_PER_REQUEST + 3 statements (one upsert of every trace's row, one
//   counter, one part per trace, one for links). listTraces: one statement that reads at most LIST_SCAN rows.
//   getTrace: at most 2 round trips and 4 statements, at most 4 * SPANS_MAX spans. sweepTraces: one batch of 5
//   statements that deletes at most `max` traces. forgetTraces: one batch of 4. traceUsage: one statement.
// - Time comes in as `now`; no clock, no random numbers. The same input gives the same rows and the same view.
// - Storage errors are thrown to the caller, which answers its request; nothing here is called from an app.

import type { D1Like, D1Stmt } from "../dashboard.js";
import { AHEAD_MS, cleanRoute, hexId, LIMITS, PAST_MS, SPAN_KINDS, type PBatch, type PSpan } from "./model.js";

// --------------------------------------------------------------------------------------------- limits

/** Spans kept per trace. */
export const SPANS_MAX = 1000;
/** Parts kept per trace: one per request that carried spans of it. */
export const PARTS_MAX = 64;
/** Of those, what is kept for a part with an error or a root, and as much again for one with a root (the header). */
export const RESERVE_SPANS = 25;
export const RESERVE_PARTS = 2;
/** Failed spans a part puts ahead of its root when it must be cut: fewer than the spans kept for the root's part. */
export const ERRORS_FIRST = 20;
/** UTF-8 bytes of JSON one part may hold. */
export const PART_BYTES = 200_000;
/** Traces one request may write to; spans of further traces are dropped. */
export const TRACES_PER_REQUEST = 50;
/** New traces kept per app and hour, unless the caller passes another budget. */
export const TRACE_BUDGET = 3000;
/** A root span this long makes its trace one that is kept before ordinary ones. */
export const SLOW_ROOT_MS = 1000;
/** Service names kept on a trace's row. */
export const SERVICES_MAX = 8;
/** Pairs of linked traces one request may add to trace_links: one per span a batch can hold, so none is lost. */
export const LINKS_PER_REQUEST = LIMITS.spans;
/** Other traces a view adds to the one asked for. */
export const LINKED_TRACES = 3;
/** Traces one list answer holds at most, and by default. */
export const LIST_MAX = 100;
export const LIST_DEFAULT = 50;
/** Rows a filtered list reads at most: the newest of the window. */
export const LIST_SCAN = 20_000;
/** Traces one sweep deletes at most. */
export const SWEEP_MAX = 20_000;
/** traceHash's range: 0 up to, not including, this. */
export const HASH_SPACE = 1_000_000;
/** Bits of a trace's `flags`. */
export const FLAG_SLOW = 1;
export const FLAG_CUT = 2;
export const FLAG_LINKED = 4;

/** The thresholds of the measured checks (the header says what each is for). */
export const CHECKS = {
  bottleneckShare: 0.3,
  bottleneckMs: 100,
  repeatedQueries: 5,
  repeatedQueryMs: 50,
  slowQueryMs: 500,
  sequentialCount: 3,
  sequentialMs: 100,
  sequentialSlackMs: 1,
  slowServerShare: 0.8,
  slowServerMs: 300,
  slowNetworkShare: 0.3,
  slowNetworkMs: 300,
  perKind: 5,
  max: 20,
  spanIds: 20,
} as const;

// --------------------------------------------------------------------------------------------- types

/** One trace as the list shows it. */
export interface TraceSummary {
  traceId: string;
  /** Epoch ms of the earliest stored span's start, and the ms from there to the latest end. */
  started: number;
  ms: number;
  /** The root span's name, kind, operation class and duration; null while no part had a root. */
  name: string | null;
  kind: string | null;
  op: string | null;
  rootMs: number | null;
  route: string | null;
  services: string[];
  /** Spans stored, stored spans with status error, spans not stored because a limit was reached, parts stored. */
  spans: number;
  errors: number;
  dropped: number;
  parts: number;
  /** A root took SLOW_ROOT_MS or more; spans were dropped; a span links to another trace. */
  slow: boolean;
  cut: boolean;
  linked: boolean;
  /** Epoch ms the collector received its first part. */
  received: number;
}

/** What listTraces filters by. */
export interface TraceQuery {
  /** Only traces that started at or after this time, and before `before`: a Date or epoch ms (as the other stores take). */
  since?: Date | number;
  before?: Date | number;
  /** The row's route; a raw path is cut down the way routes are stored. */
  route?: string;
  /** Only traces at least this long. */
  minMs?: number;
  errorsOnly?: boolean;
  service?: string;
  /** 1 to LIST_MAX; LIST_DEFAULT without it. */
  limit?: number;
}

/** A span in a view: the span as stored, with its place in the tree. */
export interface TraceSpan extends PSpan {
  /** 0 for a root. */
  depth: number;
  /** Ms from the view's first span, on the view's clock. */
  offset: number;
  /** Its duration less the time its children cover. */
  self: number;
  /** The span it hangs under in this view: its parent, or the span of another trace that links to it. */
  under?: string;
  /** The trace of `under` when that is another trace (a span id is only unique within its trace). */
  underTrace?: string;
  /** It names a parent that is not among the spans. */
  orphan?: true;
}

/** One service's part in a view. */
export interface TraceService {
  /** "" for spans that named no service. */
  name: string;
  spans: number;
  errors: number;
  /** The sum of its spans' own time. */
  ms: number;
  release?: string;
  environment?: string;
}

export const TRACE_CHECKS = ["bottleneck", "repeated-query", "slow-query", "sequential-requests", "failed-span", "slow-server", "slow-network"] as const;
export type TraceCheckKind = (typeof TRACE_CHECKS)[number];

/** One measured check's result on a trace: a measurement against a fixed threshold, never a model finding. */
export interface TraceFinding {
  type: "check";
  kind: TraceCheckKind;
  title: string;
  detail: string;
  /** The spans it is about, the one to look at first; at most CHECKS.spanIds. */
  spanIds: string[];
  /** The time lost, or the time a change would save. */
  ms: number;
  /** `ms` as a share of the trace's root span, 0 to 1. */
  share: number;
}

/** One trace with the traces linked to it, as a tree in start order. */
export interface TraceView {
  traceId: string;
  /** The row of the trace asked for. */
  summary: TraceSummary;
  /** Epoch ms of the first span shown, and the ms from there to the last end shown. */
  started: number;
  ms: number;
  /** Parents before children, children in start order. */
  spans: TraceSpan[];
  /** The other traces whose spans are in `spans`. */
  linked: string[];
  /** By own time, largest first. */
  services: TraceService[];
  totals: { spans: number; errors: number; traces: number; orphans: number; dropped: number };
  findings: TraceFinding[];
}

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { results?: Row[] } | null | undefined)?.results ?? []) as Row[];
const r1 = (n: number): number => Math.round(n * 10) / 10;
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

// --------------------------------------------------------------------------------------------- the keep rule

/** A trace id's place in 0..HASH_SPACE-1: the same for one id in every request and service, spread evenly over ids. */
export function traceHash(traceId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < traceId.length; i++) {
    h ^= traceId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) % HASH_SPACE;
}

const cleanBudget = (budget: number): number => (Number.isFinite(budget) && budget >= 1 ? Math.min(Math.floor(budget), 1_000_000) : TRACE_BUDGET);

/** What a new trace's part holds that the keep rule looks at: an error span, a root of SLOW_ROOT_MS or more, neither. */
export type Holds = "error" | "slow" | null;
/** Twentieths of the budget that ordinary traces may use, and slow ones too; the rest is for traces with an error. */
const ORDINARY = 14;
const COMMON = 16;

/** Ordinary new traces are kept while their hash is below this (the header's rule, in hash units). */
function keepLimit(used: number, budget: number): number {
  const q = Math.floor((20 * Math.max(0, used)) / budget);
  return q < 10 ? HASH_SPACE : Math.max(0, ORDINARY - q) * (HASH_SPACE / 5);
}

/** The new traces an app may have by `minute` (0 to 59) of the hour: with an error, and of any other kind. */
function roomOf(budget: number, minute: number): { error: number; other: number } {
  const other = Math.floor((budget * COMMON) / 20);
  return { error: other + Math.floor(((budget - other) * (Math.min(59, Math.max(0, minute)) + 1)) / 60), other };
}

/** The share of ordinary new traces kept when `used` of the hour's `budget` is taken: 1, then 0.8 down to 0. */
export function keepShare(used: number, budget: number = TRACE_BUDGET): number {
  return keepLimit(used, cleanBudget(budget)) / HASH_SPACE;
}

/**
 * Whether a trace with no row yet is kept when `used` of the hour's `budget` is taken in that minute (0 to 59) of the
 * hour. recordSpans decides the same way, in SQL.
 */
export function keepsNew(traceId: string, used: number, budget: number, holds: Holds, minute: number): boolean {
  const b = cleanBudget(budget);
  const room = roomOf(b, minute);
  return used < (holds === "error" ? room.error : room.other) && (holds !== null || traceHash(traceId) < keepLimit(used, b));
}

// --------------------------------------------------------------------------------------------- stored spans

/** A span as a part holds it: short keys, no trace id (the row has it), defaults left out. */
interface StoredSpan {
  i: string; // span id
  p?: string; // parent id
  n: string; // name
  k?: string; // kind, when not "internal"
  o?: string; // op
  s: number; // start, epoch ms
  d: number; // duration, ms
  e?: 1; // status error
  v?: string; // service, when not the part's
  a?: PSpan["attrs"];
  l?: [string, string]; // link: trace id, span id
}

function encode(s: PSpan, partService: string | null): StoredSpan {
  return {
    i: s.spanId,
    ...(s.parentId ? { p: s.parentId } : {}),
    n: s.name,
    ...(s.kind !== "internal" ? { k: s.kind } : {}),
    ...(s.op ? { o: s.op } : {}),
    s: s.start,
    d: s.ms,
    ...(s.status === "error" ? { e: 1 as const } : {}),
    ...(s.service && s.service !== partService ? { v: s.service } : {}),
    ...(s.attrs ? { a: s.attrs } : {}),
    ...(s.link ? { l: [s.link.traceId, s.link.spanId] as [string, string] } : {}),
  };
}

function decode(v: unknown, traceId: string, partService: string | null): PSpan | null {
  if (v === null || typeof v !== "object") return null;
  const r = v as Partial<StoredSpan>;
  if (typeof r.i !== "string" || typeof r.n !== "string" || typeof r.s !== "number" || typeof r.d !== "number") return null;
  const kind = (SPAN_KINDS as readonly string[]).includes(r.k ?? "") ? (r.k as PSpan["kind"]) : "internal";
  const service = typeof r.v === "string" ? r.v : (partService ?? undefined);
  const link = Array.isArray(r.l) && typeof r.l[0] === "string" && typeof r.l[1] === "string" ? { traceId: r.l[0], spanId: r.l[1] } : undefined;
  return {
    traceId,
    spanId: r.i,
    ...(typeof r.p === "string" ? { parentId: r.p } : {}),
    ...(link ? { link } : {}),
    name: r.n,
    kind,
    ...(typeof r.o === "string" ? { op: r.o } : {}),
    start: r.s,
    ms: r.d,
    status: r.e === 1 ? "error" : "ok",
    ...(service ? { service } : {}),
    ...(r.a && typeof r.a === "object" ? { attrs: r.a } : {}),
  };
}

const ENCODER = new TextEncoder();

// --------------------------------------------------------------------------------------------- writing

/** One trace's spans of one request, ready to write. */
interface Plan {
  /** What the upsert reads (short keys: see UPSERT). */
  row: Record<string, unknown>;
  /** The part: a JSON array of StoredSpan, and how many it holds. */
  json: string;
  n: number;
  /** Pairs [this trace, the trace a span of it links to]. */
  links: [string, string][];
}

interface Group {
  id: string;
  spans: PSpan[];
  holds: Holds;
  /** The best root, or -1; and whether a root took SLOW_ROOT_MS or more. */
  root: number;
  rank: number;
  slow: boolean;
}

/** A request's spans by trace, in the order the traces first appear, with what the keep rule needs to know. */
function groupSpans(spans: PSpan[]): Group[] {
  const byId = new Map<string, PSpan[]>();
  for (const s of spans) {
    if (s === null || typeof s !== "object" || hexId(s.traceId, 32) !== s.traceId || hexId(s.spanId, 16) !== s.spanId) continue;
    const list = byId.get(s.traceId);
    if (list) list.push(s);
    else byId.set(s.traceId, [s]);
  }
  const out: Group[] = [];
  for (const [id, list] of byId) {
    const ids = new Set<string>();
    for (const s of list) ids.add(s.spanId);
    let root = -1;
    let rank = 0;
    let slow = false;
    let failed = false;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      if (s.status === "error") failed = true;
      // a root of this request's part: no parent (2), or a parent that this request did not carry (1)
      const r = !s.parentId ? 2 : ids.has(s.parentId) ? 0 : 1;
      if (!r) continue;
      if (s.ms >= SLOW_ROOT_MS) slow = true;
      const best = root < 0 ? null : list[root]!;
      if (!best || r > rank || (r === rank && (s.start < best.start || (s.start === best.start && s.spanId < best.spanId)))) {
        root = i;
        rank = r;
      }
    }
    out.push({ id, spans: list, holds: failed ? "error" : slow ? "slow" : null, root, rank, slow });
  }
  return out;
}

/**
 * A group as a row and a part: spans with an error first (ERRORS_FIRST of them ahead of the root), the root next, the
 * rest as sent; cut at the limits.
 */
function planOf(g: Group, batch: PBatch, nowMs: number): Plan | null {
  const rootSpan = g.root >= 0 ? g.spans[g.root]! : null;
  const ordered: PSpan[] = [];
  for (const s of g.spans) if (s.status === "error" && s !== rootSpan) ordered.push(s);
  if (rootSpan) ordered.splice(rootSpan.status === "error" ? 0 : Math.min(ERRORS_FIRST, ordered.length), 0, rootSpan);
  for (const s of g.spans) if (s.status !== "error" && s !== rootSpan) ordered.push(s);

  const pieces: string[] = [];
  let size = 2;
  let started = Infinity;
  let ended = -Infinity;
  let errors = 0;
  let hasRoot = false;
  let route: string | undefined;
  let routeAt = Infinity;
  const services = new Set<string>();
  const targets = new Set<string>();
  for (const s of ordered) {
    if (pieces.length >= SPANS_MAX) break;
    const piece = JSON.stringify(encode(s, batch.service));
    const bytes = ENCODER.encode(piece).length + 1;
    if (size + bytes > PART_BYTES) break;
    size += bytes;
    pieces.push(piece);
    if (s.start < started) started = s.start;
    if (s.start + s.ms > ended) ended = s.start + s.ms;
    if (s.status === "error") errors++;
    if (s === rootSpan) hasRoot = true;
    const service = s.service ?? batch.service;
    if (service) services.add(service);
    if (s.link && s.link.traceId !== g.id) targets.add(s.link.traceId);
    const r = s.attrs?.route;
    if (typeof r === "string" && (s.kind === "server" || s.kind === "browser") && s.start < routeAt) {
      route = r;
      routeAt = s.start;
    }
  }
  const n = pieces.length;
  if (!n) return null;
  const dropped = g.spans.length - n;
  // the row's start stays near the collector's clock whatever a caller passed: sweepTraces relies on it
  const s0 = Math.floor(Math.min(Math.max(started, nowMs - PAST_MS), nowMs + AHEAD_MS));
  const e0 = Math.max(s0, Math.ceil(Math.min(ended, nowMs + AHEAD_MS + 86_400_000)));
  const root = hasRoot ? rootSpan : null;
  const rootRoute = typeof root?.attrs?.route === "string" ? root.attrs.route : undefined;
  return {
    row: {
      id: g.id,
      s: s0,
      e: e0,
      rn: root ? root.name : null,
      rk: root ? root.kind : null,
      ro: root?.op ?? null,
      rm: root ? Math.round(root.ms) : null,
      rr: root ? g.rank : 0,
      ra: root ? Math.floor(root.start) : null,
      rt: rootRoute ?? route ?? null,
      sv: [...services].sort().slice(0, SERVICES_MAX),
      n,
      er: errors,
      d: dropped,
      f: (g.slow ? FLAG_SLOW : 0) | (dropped ? FLAG_CUT : 0) | (targets.size ? FLAG_LINKED : 0),
      k: g.holds === "error" ? 2 : g.holds === "slow" ? 1 : 0,
      h: traceHash(g.id),
    },
    json: `[${pieces.join(",")}]`,
    n,
    links: [...targets].map((to) => [g.id, to] as [string, string]),
  };
}

/** Traces past TRACES_PER_REQUEST whose spans are counted on their row when they have one (a batch holds at most LIMITS.spans). */
const PAST_ROWS = LIMITS.spans;

/**
 * A trace past TRACES_PER_REQUEST as UPSERT reads it: no spans to store (`n` 0), all of them dropped. It is never
 * inserted; a row it already has only adds the dropped spans. The other fields fill the insert's NOT NULL columns.
 */
function pastRow(g: Group, nowMs: number): Plan["row"] {
  return { id: g.id, s: nowMs, e: nowMs, rn: null, rk: null, ro: null, rm: null, rr: 0, ra: null, rt: null, sv: [], n: 0, er: 0, d: g.spans.length, f: FLAG_CUT, k: 0, h: traceHash(g.id) };
}

const J = (key: string): string => `json_extract(j.value, '$.${key}')`;
/** Twentieths of the budget used when the request began. */
const Q = "CAST(20 * u.used / ?4 AS INTEGER)";
/**
 * A new trace passes the keep rule's share: it holds an error or a slow root (k 2 or 1), or less than half is used, or
 * its hash is low enough. An entry with no spans to store (a trace past TRACES_PER_REQUEST) never does: it only counts on a row.
 */
const FITS = `(${J("n")} > 0 AND (${J("k")} > 0 OR ${Q} < 10 OR ${J("h")} < (${ORDINARY} - ${Q}) * ${HASH_SPACE / 5}))`;
/** Shares of the reserve (the header) the incoming part may not use: none for a root, one for an error, else both. */
const KEPT_BACK = "(CASE WHEN excluded.root_rank = 2 OR excluded.kind = 'server' THEN 0 WHEN excluded.errors > 0 THEN 1 ELSE 2 END)";
/** Spans of the incoming part that still fit the trace. */
const TAKE = `(CASE WHEN traces.parts >= ${PARTS_MAX} - ${RESERVE_PARTS} * ${KEPT_BACK} THEN 0 ELSE max(0, min(excluded.spans, ${SPANS_MAX} - ${RESERVE_SPANS} * ${KEPT_BACK} - traces.spans)) END)`;
/** The incoming part's root replaces the row's. */
const ROOT = `(${TAKE} > 0 AND (excluded.root_rank > traces.root_rank OR (excluded.root_rank = traces.root_rank AND excluded.root_rank > 0 AND excluded.root_at < traces.root_at)))`;
const rootCol = (c: string): string => `${c} = CASE WHEN ${ROOT} THEN excluded.${c} ELSE traces.${c} END`;

/**
 * Every trace of a request in one statement. ?1 token, ?2 a JSON array of Plan.row (then the rows of traces past
 * TRACES_PER_REQUEST, which have no spans to store), ?3 the hour, ?4 the budget, ?5 now, ?6 and ?7 the new traces
 * there is room for at this minute of the hour: with an error, and of any other kind (roomOf).
 * A trace with a row (`old`) is always updated; one without is inserted when it passes the keep rule's share (`fits`)
 * and the new traces that pass it ahead of it in the request (`ahead`; those to keep first come first) leave room for
 * it. So one request never takes more than is left of the budget, and never refuses a trace that fits it.
 * A trace past TRACES_PER_REQUEST is never inserted; when it has a row, its spans are added to the row's `dropped`.
 * Every expression in DO UPDATE reads the row as it was before the statement.
 */
const UPSERT = `WITH u (used) AS (SELECT COALESCE((SELECT kept FROM trace_hours WHERE token = ?1 AND hour = ?3), 0)),
c AS (SELECT j.key AS key, j.value AS value, EXISTS (SELECT 1 FROM traces AS x WHERE x.token = ?1 AND x.trace_id = ${J("id")}) AS old, ${FITS} AS fits FROM json_each(?2) AS j, u),
r AS (SELECT key, value, old, fits, COALESCE(SUM(fits AND NOT old) OVER (ORDER BY key ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS ahead FROM c)
INSERT INTO traces (token, trace_id, started, ended, ms, name, kind, op, root_ms, root_rank, root_at, route, services, spans, errors, parts, seen, took, dropped, flags, received)
SELECT ?1, ${J("id")}, ${J("s")}, ${J("e")}, ${J("e")} - ${J("s")}, ${J("rn")}, ${J("rk")}, ${J("ro")}, ${J("rm")}, ${J("rr")}, ${J("ra")}, ${J("rt")}, ${J("sv")}, ${J("n")}, ${J("er")}, 1, 1, ${J("n")}, ${J("d")}, ${J("f")}, ?5
FROM r AS j, u
WHERE j.old OR (j.fits AND u.used + j.ahead < CASE WHEN ${J("k")} = 2 THEN ?6 ELSE ?7 END)
ON CONFLICT (token, trace_id) DO UPDATE SET
  seen = traces.seen + 1,
  took = ${TAKE},
  parts = traces.parts + (${TAKE} > 0),
  spans = traces.spans + ${TAKE},
  errors = traces.errors + min(excluded.errors, ${TAKE}),
  dropped = traces.dropped + excluded.dropped + excluded.spans - ${TAKE},
  flags = traces.flags | (CASE WHEN ${TAKE} > 0 THEN excluded.flags ELSE 0 END) | (CASE WHEN ${TAKE} < excluded.spans OR excluded.dropped > 0 THEN ${FLAG_CUT} ELSE 0 END),
  started = CASE WHEN ${TAKE} > 0 THEN min(traces.started, excluded.started) ELSE traces.started END,
  ended = CASE WHEN ${TAKE} > 0 THEN max(traces.ended, excluded.ended) ELSE traces.ended END,
  ms = CASE WHEN ${TAKE} > 0 THEN max(traces.ended, excluded.ended) - min(traces.started, excluded.started) ELSE traces.ms END,
  ${["name", "kind", "op", "root_ms", "root_rank", "root_at"].map(rootCol).join(",\n  ")},
  route = CASE WHEN ${ROOT} THEN COALESCE(excluded.route, traces.route) WHEN ${TAKE} > 0 THEN COALESCE(traces.route, excluded.route) ELSE traces.route END,
  services = CASE WHEN ${TAKE} > 0 THEN (SELECT json_group_array(value) FROM (SELECT value FROM json_each(traces.services) UNION SELECT value FROM json_each(excluded.services) ORDER BY 1 LIMIT ${SERVICES_MAX})) ELSE traces.services END
RETURNING trace_id, took`;

/**
 * The hour's counter, after UPSERT. ?1 token, ?2 the same JSON, ?3 the hour, ?4 traces past TRACES_PER_REQUEST that
 * the JSON does not hold (none for a batch model.ts made). A row with `seen` 1 was made by this request; a trace with
 * no row was a new trace refused. Writes nothing when both counts are 0. CROSS JOIN, which SQLite never turns round:
 * with a plain JOIN it read every trace the app keeps, once per trace of the request (test/platform-plans.test.ts).
 */
const COUNT = `INSERT INTO trace_hours (token, hour, kept, dropped)
SELECT c.token, c.hour, c.kept, c.dropped FROM (SELECT ?1 AS token, ?3 AS hour,
  (SELECT COUNT(*) FROM json_each(?2) AS j CROSS JOIN traces AS t ON t.token = ?1 AND t.trace_id = ${J("id")} WHERE t.seen = 1) AS kept,
  ?4 + (SELECT COUNT(*) FROM json_each(?2) AS j WHERE NOT EXISTS (SELECT 1 FROM traces AS t WHERE t.token = ?1 AND t.trace_id = ${J("id")})) AS dropped) AS c
WHERE c.kept > 0 OR c.dropped > 0
ON CONFLICT (token, hour) DO UPDATE SET kept = trace_hours.kept + excluded.kept, dropped = trace_hours.dropped + excluded.dropped`;

/**
 * One trace's part, after UPSERT set the row's `took` and `parts`. ?1 token, ?2 trace id, ?3 service, ?4 release,
 * ?5 environment, ?6 now, ?7 spans in the JSON, ?8 the JSON. Nothing is written for a trace without a row or when no
 * span fits; when only some fit, the first `took` of the JSON are stored.
 */
const PART = `INSERT INTO trace_parts (token, trace_id, part, n, service, release, environment, at, spans)
SELECT t.token, t.trace_id, t.parts, t.took, ?3, ?4, ?5, ?6,
  CASE WHEN t.took >= ?7 THEN ?8 ELSE (SELECT json_group_array(json(e.value)) FROM json_each(?8) AS e WHERE e.key < t.took) END
FROM traces AS t WHERE t.token = ?1 AND t.trace_id = ?2 AND t.took > 0`;

/** The request's links, for traces that stored spans of it. ?1 token, ?2 a JSON array of [from, to], ?3 now. */
const LINKS = `INSERT OR IGNORE INTO trace_links (token, from_trace, to_trace, at)
SELECT ?1, json_extract(l.value, '$[0]'), json_extract(l.value, '$[1]'), ?3 FROM json_each(?2) AS l
WHERE EXISTS (SELECT 1 FROM traces AS t WHERE t.token = ?1 AND t.trace_id = json_extract(l.value, '$[0]') AND t.took > 0)`;

const hourOf = (d: Date): string => d.toISOString().slice(0, 13);

/**
 * Stores a batch's spans: one db.batch of at most TRACES_PER_REQUEST + 3 statements. `budget` is the app's new
 * traces per hour. Answers with the traces that stored spans, the spans stored, and the spans not stored (past a
 * limit, in a trace the keep rule refused, or without valid ids).
 */
export async function recordSpans(db: D1Like, token: string, batch: PBatch, now: Date, budget: number = TRACE_BUDGET): Promise<{ traces: number; spans: number; dropped: number }> {
  const total = Array.isArray(batch?.spans) ? batch.spans.length : 0;
  if (!total) return { traces: 0, spans: 0, dropped: 0 };
  const nowMs = now.getTime();
  const groups = groupSpans(batch.spans);
  // traces with an error first, then those with a slow root: they are the last to be turned away by a limit
  const order = (["error", "slow", null] as const).flatMap((h) => groups.filter((g) => g.holds === h));
  const plans: Plan[] = [];
  for (const g of order.slice(0, TRACES_PER_REQUEST)) {
    const p = planOf(g, batch, nowMs);
    if (p) plans.push(p);
  }
  if (!plans.length) return { traces: 0, spans: 0, dropped: total };
  // traces past the request's limit: nothing of them is stored, but a trace that has a row counts them on it
  const past = order.slice(TRACES_PER_REQUEST, TRACES_PER_REQUEST + PAST_ROWS).map((g) => pastRow(g, nowMs));
  const list = JSON.stringify([...plans.map((p) => p.row), ...past]);
  const hour = hourOf(now);
  const b = cleanBudget(budget);
  const room = roomOf(b, now.getUTCMinutes());
  const stmts: D1Stmt[] = [
    db.prepare(UPSERT).bind(token, list, hour, b, nowMs, room.error, room.other),
    db.prepare(COUNT).bind(token, list, hour, Math.max(0, order.length - TRACES_PER_REQUEST - past.length)),
  ];
  for (const p of plans) stmts.push(db.prepare(PART).bind(token, p.row.id, batch.service, batch.release, batch.environment, nowMs, p.n, p.json));
  const links = plans.flatMap((p) => p.links).slice(0, LINKS_PER_REQUEST);
  if (links.length) stmts.push(db.prepare(LINKS).bind(token, JSON.stringify(links), nowMs));
  const out = await db.batch(stmts);
  let traces = 0;
  let spans = 0;
  for (const r of rowsOf(out[0])) {
    const took = Number(r.took) || 0;
    if (took > 0) traces++;
    spans += took;
  }
  return { traces, spans, dropped: Math.max(0, total - spans) };
}

/**
 * How much of the hour's budget an app has used: the new traces kept and not kept in the hour of `now`, and the
 * share of ordinary new traces being kept at this point (1 while less than half is used).
 */
export async function traceUsage(db: D1Like, token: string, now: Date, budget: number = TRACE_BUDGET): Promise<{ hour: string; kept: number; dropped: number; budget: number; share: number }> {
  const hour = hourOf(now);
  const b = cleanBudget(budget);
  const r = await db.prepare("SELECT kept, dropped FROM trace_hours WHERE token = ? AND hour = ?").bind(token, hour).first<{ kept: number; dropped: number }>();
  const kept = Number(r?.kept ?? 0);
  return { hour, kept, dropped: Number(r?.dropped ?? 0), budget: b, share: keepLimit(kept, b) / HASH_SPACE };
}

// --------------------------------------------------------------------------------------------- reading

const COLS = "trace_id, started, ms, name, kind, op, root_ms, route, services, spans, errors, parts, dropped, flags, received";

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function summaryOf(r: Row): TraceSummary {
  let services: string[] = [];
  try {
    const parsed: unknown = JSON.parse(String(r.services ?? "[]"));
    if (Array.isArray(parsed)) services = parsed.filter((s): s is string => typeof s === "string");
  } catch {
    services = [];
  }
  const flags = Number(r.flags) || 0;
  return {
    traceId: String(r.trace_id),
    started: Number(r.started) || 0,
    ms: Number(r.ms) || 0,
    name: text(r.name),
    kind: text(r.kind),
    op: text(r.op),
    rootMs: typeof r.root_ms === "number" ? r.root_ms : null,
    route: text(r.route),
    services,
    spans: Number(r.spans) || 0,
    errors: Number(r.errors) || 0,
    dropped: Number(r.dropped) || 0,
    parts: Number(r.parts) || 0,
    slow: (flags & FLAG_SLOW) !== 0,
    cut: (flags & FLAG_CUT) !== 0,
    linked: (flags & FLAG_LINKED) !== 0,
    received: Number(r.received) || 0,
  };
}

/** A bound of the list's window in epoch ms: a valid Date or a finite number, else the fallback. */
const time = (d: Date | number | undefined, fallback: number): number => {
  const t = d instanceof Date ? d.getTime() : d;
  return typeof t === "number" && Number.isFinite(t) ? t : fallback;
};

/**
 * An app's traces, newest first: one statement. With `errorsOnly` it reads only traces that hold an error. With
 * `route`, `minMs` or `service` it looks at the newest LIST_SCAN traces of the window and answers with those that
 * match, so the work is bounded whatever the app holds.
 */
export async function listTraces(db: D1Like, token: string, q: TraceQuery = {}): Promise<TraceSummary[]> {
  const limit = Number.isFinite(q.limit) ? Math.min(LIST_MAX, Math.max(1, Math.floor(q.limit as number))) : LIST_DEFAULT;
  const where: string[] = [];
  const params: unknown[] = [];
  const route = typeof q.route === "string" ? cleanRoute(q.route) : undefined;
  if (route) {
    where.push("route = ?");
    params.push(route);
  }
  if (typeof q.minMs === "number" && Number.isFinite(q.minMs) && q.minMs > 0) {
    where.push("ms >= ?");
    params.push(q.minMs);
  }
  if (typeof q.service === "string" && q.service) {
    where.push("EXISTS (SELECT 1 FROM json_each(services) WHERE value = ?)");
    params.push(q.service.slice(0, 120));
  }
  const inner = `SELECT ${COLS} FROM traces WHERE token = ? AND started >= ? AND started < ?${q.errorsOnly === true ? " AND errors > 0" : ""} ORDER BY started DESC, trace_id DESC LIMIT ?`;
  const window = [token, time(q.since, 0), time(q.before, Number.MAX_SAFE_INTEGER)];
  const stmt = where.length
    ? db.prepare(`SELECT ${COLS} FROM (${inner}) WHERE ${where.join(" AND ")} ORDER BY started DESC, trace_id DESC LIMIT ?`).bind(...window, LIST_SCAN, ...params, limit)
    : db.prepare(inner).bind(...window, limit);
  const r = await stmt.all<Row>();
  return (r.results ?? []).map(summaryOf);
}

const PARTS = "SELECT trace_id, part, service, release, environment, spans FROM trace_parts";

/** Part rows (the newest part first) as spans, and what each part's service was released as. */
function readParts(rows: Row[], into: PSpan[], about: Map<string, { release?: string; environment?: string }>, max: number): void {
  for (const r of rows) {
    const service = text(r.service);
    if (service && !about.has(service)) {
      const release = text(r.release);
      const environment = text(r.environment);
      about.set(service, { ...(release ? { release } : {}), ...(environment ? { environment } : {}) });
    }
    let list: unknown;
    try {
      list = JSON.parse(String(r.spans));
    } catch {
      continue;
    }
    if (!Array.isArray(list)) continue;
    for (const v of list) {
      if (into.length >= max) return;
      const s = decode(v, String(r.trace_id), service);
      if (s) into.push(s);
    }
  }
}

/**
 * One trace as a view, or null when the app has no such trace: its spans merged from its parts with the spans of at
 * most LINKED_TRACES traces linked to it (first one that links to it, then the traces its slowest linking spans
 * name, then others that link to it), as a tree in start order, with the services, totals and measured checks.
 * At most 2 round trips.
 */
export async function getTrace(db: D1Like, token: string, traceId: string): Promise<TraceView | null> {
  const id = hexId(traceId, 32);
  if (!id) return null;
  const first = await db.batch([
    db.prepare(`SELECT ${COLS} FROM traces WHERE token = ? AND trace_id = ?`).bind(token, id),
    db.prepare(`${PARTS} WHERE token = ? AND trace_id = ? ORDER BY part DESC`).bind(token, id),
    db.prepare("SELECT from_trace FROM trace_links WHERE token = ? AND to_trace = ? ORDER BY from_trace LIMIT ?").bind(token, id, LINKED_TRACES),
  ]);
  const row = rowsOf(first[0])[0];
  if (!row) return null;
  const all: PSpan[] = [];
  const about = new Map<string, { release?: string; environment?: string }>();
  readParts(rowsOf(first[1]), all, about, SPANS_MAX);

  const back = rowsOf(first[2]).map((r) => String(r.from_trace));
  const named = new Map<string, number>();
  for (const s of all) if (s.link && s.link.traceId !== id) named.set(s.link.traceId, Math.max(named.get(s.link.traceId) ?? 0, s.ms));
  const forward = [...named].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0]);
  const others = [...new Set([...back.slice(0, 1), ...forward, ...back.slice(1)])].filter((t) => t !== id && hexId(t, 32) === t).slice(0, LINKED_TRACES);
  const linked: string[] = [];
  if (others.length) {
    const more = await db.prepare(`${PARTS} WHERE token = ? AND trace_id IN (${others.map(() => "?").join(", ")}) ORDER BY trace_id, part DESC`).bind(token, ...others).all<Row>();
    const rows = more.results ?? [];
    for (const t of others) {
      const before = all.length;
      readParts(rows.filter((r) => r.trace_id === t), all, about, before + SPANS_MAX);
      if (all.length > before) linked.push(t);
    }
  }

  const a = arrange(all);
  const summary = summaryOf(row);
  const byService = new Map<string, TraceService>();
  const spans: TraceSpan[] = [];
  let errors = 0;
  let orphans = 0;
  for (const i of a.order) {
    const n = a.nodes[i]!;
    const up = n.parent >= 0 ? a.nodes[n.parent]!.s : undefined;
    spans.push({
      ...n.s,
      depth: n.depth,
      offset: r3(n.at - a.start),
      self: r3(n.self),
      ...(up ? { under: up.spanId } : {}),
      ...(up && up.traceId !== n.s.traceId ? { underTrace: up.traceId } : {}),
      ...(n.orphan ? { orphan: true as const } : {}),
    });
    if (n.s.status === "error") errors++;
    if (n.orphan) orphans++;
    const name = n.s.service ?? "";
    let sv = byService.get(name);
    if (!sv) byService.set(name, (sv = { name, spans: 0, errors: 0, ms: 0, ...about.get(name) }));
    sv.spans++;
    if (n.s.status === "error") sv.errors++;
    sv.ms += n.self;
  }
  const services = [...byService.values()].map((s) => ({ ...s, ms: r3(s.ms) })).sort((x, y) => y.ms - x.ms || (x.name < y.name ? -1 : 1));
  return {
    traceId: id,
    summary,
    started: spans.length ? a.start : summary.started,
    ms: spans.length ? r3(a.end - a.start) : summary.ms,
    spans,
    linked,
    services,
    totals: { spans: spans.length, errors, traces: 1 + linked.length, orphans, dropped: summary.dropped },
    findings: check(a),
  };
}

// --------------------------------------------------------------------------------------------- the tree

interface Node {
  s: PSpan;
  ms: number;
  /** The span it hangs under, or -1; `via`: through a link from another trace, not through its parent id. */
  parent: number;
  via: boolean;
  orphan: boolean;
  kids: number[];
  /** Its start on the view's clock. */
  at: number;
  depth: number;
  self: number;
}

interface Arranged {
  nodes: Node[];
  index: Map<string, number>;
  /** Parents before children, children in start order. */
  order: number[];
  start: number;
  end: number;
}

/** Spans this function looks at; more are left out. */
const ARRANGE_MAX = 4 * SPANS_MAX + 1000;

const earlier = (a: Node, b: Node): number => a.at - b.at || (a.s.spanId < b.s.spanId ? -1 : a.s.spanId > b.s.spanId ? 1 : 0);

/**
 * A span's key in a view: its trace and its id. A span id is only unique within its trace (an SDK that counts its
 * span ids gives two traces the same ones), so a view of linked traces never looks a span up by its id alone.
 */
const keyOf = (traceId: string, spanId: string): string => `${traceId}/${spanId}`;

/**
 * Spans as a tree: repeats of a span (same trace and span id) dropped (the first one given stays), each span under its
 * parent in its own trace or under the span of another trace that links to it, loops cut, server spans that lie
 * outside their caller moved inside it.
 */
function arrange(input: readonly PSpan[]): Arranged {
  const nodes: Node[] = [];
  const index = new Map<string, number>();
  for (const s of Array.isArray(input) ? input : []) {
    if (nodes.length >= ARRANGE_MAX) break;
    if (s === null || typeof s !== "object" || typeof s.spanId !== "string" || !s.spanId || typeof s.traceId !== "string") continue;
    const key = keyOf(s.traceId, s.spanId);
    if (typeof s.start !== "number" || !Number.isFinite(s.start) || index.has(key)) continue;
    index.set(key, nodes.length);
    nodes.push({ s, ms: typeof s.ms === "number" && Number.isFinite(s.ms) && s.ms > 0 ? s.ms : 0, parent: -1, via: false, orphan: false, kids: [], at: s.start, depth: 0, self: 0 });
  }
  const count = nodes.length;

  // parents by id, in the span's own trace
  for (let i = 0; i < count; i++) {
    const p = nodes[i]!.s.parentId;
    if (typeof p !== "string" || !p) continue;
    const j = index.get(keyOf(nodes[i]!.s.traceId, p));
    if (j === undefined || j === i) nodes[i]!.orphan = true;
    else nodes[i]!.parent = j;
  }
  // a loop of parents: the span the walk met twice becomes a root
  const state = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (state[i]) continue;
    const path: number[] = [];
    let j = i;
    while (j !== -1 && state[j] === 0) {
      state[j] = 1;
      path.push(j);
      j = nodes[j]!.parent;
    }
    if (j !== -1 && state[j] === 1) nodes[j]!.parent = -1;
    for (const k of path) state[k] = 2;
  }
  // links: a root that a span of another trace links to hangs under that span (the earliest, when several do)
  const linker = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const l = nodes[i]!.s.link;
    if (l === null || typeof l !== "object" || typeof l.spanId !== "string" || typeof l.traceId !== "string" || l.traceId === nodes[i]!.s.traceId) continue;
    const j = index.get(keyOf(l.traceId, l.spanId));
    if (j === undefined || j === i) continue;
    const cur = linker.get(j);
    if (cur === undefined || earlier(nodes[i]!, nodes[cur]!) < 0) linker.set(j, i);
  }
  for (const [j, i] of linker) {
    if (nodes[j]!.parent !== -1) continue;
    let top = i;
    for (let steps = 0; steps < count && nodes[top]!.parent !== -1; steps++) top = nodes[top]!.parent;
    if (top === j) continue; // the linking span is under its own target
    nodes[j]!.parent = i;
    nodes[j]!.via = true;
    nodes[j]!.orphan = false;
  }

  const roots: number[] = [];
  for (let i = 0; i < count; i++) {
    const p = nodes[i]!.parent;
    if (p === -1) roots.push(i);
    else nodes[p]!.kids.push(i);
  }
  roots.sort((x, y) => earlier(nodes[x]!, nodes[y]!));

  // parents before children; a child's place on the view's clock is set when its parent is reached
  const order: number[] = [];
  const stack: number[] = [];
  for (let r = roots.length - 1; r >= 0; r--) stack.push(roots[r]!);
  let start = Infinity;
  let end = -Infinity;
  while (stack.length) {
    const i = stack.pop()!;
    const n = nodes[i]!;
    order.push(i);
    if (n.at < start) start = n.at;
    if (n.at + n.ms > end) end = n.at + n.ms;
    if (!n.kids.length) {
      n.self = n.ms;
      continue;
    }
    const shift = n.at - n.s.start;
    for (const k of n.kids) {
      const c = nodes[k]!;
      c.depth = n.depth + 1;
      const otherClock = c.via || (c.s.kind === "server" && (n.s.kind === "client" || n.s.kind === "browser"));
      const inside = c.s.start + 1 >= n.s.start && c.s.start + c.ms <= n.s.start + n.ms + 1;
      c.at = otherClock && !inside ? (c.ms >= n.ms ? n.at : n.at + (n.ms - c.ms) / 2) : c.s.start + shift;
    }
    n.kids.sort((x, y) => earlier(nodes[x]!, nodes[y]!));
    // own time: the duration less what the children cover of it
    let covered = 0;
    let reach = n.at;
    const stop = n.at + n.ms;
    for (const k of n.kids) {
      const c = nodes[k]!;
      const from = Math.max(c.at, reach);
      const to = Math.min(c.at + c.ms, stop);
      if (to > from) {
        covered += to - from;
        reach = to;
      }
    }
    n.self = Math.max(0, n.ms - covered);
    for (let k = n.kids.length - 1; k >= 0; k--) stack.push(n.kids[k]!);
  }
  return { nodes, index, order, start: count ? start : 0, end: count ? end : 0 };
}

// --------------------------------------------------------------------------------------------- measured checks

const nameOf = (n: Node): string => (typeof n.s.name === "string" && n.s.name ? n.s.name : "(unnamed)");
const attr = (n: Node, k: "db" | "db.query" | "method" | "error" | "status"): unknown => (n.s.attrs !== null && typeof n.s.attrs === "object" ? n.s.attrs[k] : undefined);
/** op "db", or a Sentry-style "db.sql.query"; or a database attribute. */
const isDb = (n: Node): boolean => (typeof n.s.op === "string" && /^db(?:\.|$)/.test(n.s.op)) || attr(n, "db") !== undefined || attr(n, "db.query") !== undefined;
/** op "http", or a Sentry-style "http.client"; or an HTTP method attribute. */
const isHttp = (n: Node): boolean => !isDb(n) && ((typeof n.s.op === "string" && /^http(?:\.|$)/.test(n.s.op)) || attr(n, "method") !== undefined);
/** A request made from this side: an HTTP client span, or the browser's span of a request (not a page load). */
const isHttpClient = (n: Node): boolean => (n.s.kind === "client" || n.s.kind === "browser") && isHttp(n);
/** A span that a server span can answer: any client span but a database's, or the browser's span of a request. */
const isCaller = (n: Node): boolean => (n.s.kind === "client" && !isDb(n)) || (n.s.kind === "browser" && isHttp(n));
const shapeOf = (n: Node): string => {
  const q = attr(n, "db.query");
  return typeof q === "string" && q ? q : nameOf(n);
};
const failed = (n: Node): boolean => n.s.status === "error";
const fmt = (ms: number): string => (ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
const pct = (share: number): string => `${Math.round(share * 100)}%`;

/** What spans share when they are "under one parent": the span they hang under, or the missing parent they name. */
function parentKey(n: Node): string | null {
  if (n.parent !== -1) return `#${n.parent}`;
  return typeof n.s.parentId === "string" && n.s.parentId ? `?${n.s.traceId}/${n.s.parentId}` : null;
}

function check(a: Arranged): TraceFinding[] {
  const { nodes, order } = a;
  if (!nodes.length) return [];
  const ids = (list: number[]): string[] => list.slice(0, CHECKS.spanIds).map((i) => nodes[i]!.s.spanId);

  // each trace's root span: the longest of its spans that hang under no span of the same trace
  const tops = new Map<string, number>();
  for (const i of order) {
    const n = nodes[i]!;
    if (n.parent !== -1 && nodes[n.parent]!.s.traceId === n.s.traceId) continue;
    const cur = tops.get(n.s.traceId);
    if (cur === undefined || n.ms > nodes[cur]!.ms) tops.set(n.s.traceId, i);
  }
  const topOf = (n: Node): Node | undefined => {
    const t = tops.get(n.s.traceId);
    return t === undefined ? undefined : nodes[t];
  };
  const shareOf = (ms: number, n: Node): number => {
    const total = topOf(n)?.ms ?? 0;
    return total > 0 ? r3(Math.min(1, Math.max(0, ms) / total)) : 0;
  };
  const by: Record<TraceCheckKind, TraceFinding[]> = { "failed-span": [], bottleneck: [], "repeated-query": [], "slow-query": [], "sequential-requests": [], "slow-server": [], "slow-network": [] };
  const add = (kind: TraceCheckKind, title: string, detail: string, spanIds: string[], ms: number, about: Node): void => {
    by[kind].push({ type: "check", kind, title, detail, spanIds, ms: r1(ms), share: shareOf(ms, about) });
  };

  // failed-span: failed spans with no failed span under them, the deepest first; only those shown are walked up
  const below = new Uint8Array(nodes.length);
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k]!;
    const p = nodes[i]!.parent;
    if (p !== -1 && (below[i] || failed(nodes[i]!))) below[p] = 1;
  }
  const broke = order.filter((i) => failed(nodes[i]!) && !below[i]).sort((x, y) => nodes[y]!.depth - nodes[x]!.depth);
  for (const i of broke.slice(0, CHECKS.perKind)) {
    const n = nodes[i]!;
    const chain = [i];
    for (let p = n.parent; p !== -1 && failed(nodes[p]!) && chain.length <= nodes.length; p = nodes[p]!.parent) chain.push(p);
    const err = attr(n, "error");
    const status = attr(n, "status");
    const why = [typeof err === "string" ? err : "", typeof status === "number" ? `status ${status}` : ""].filter(Boolean).join(", ");
    const above = chain.length > 1 ? ` ${chain.length - 1} span${chain.length > 2 ? "s" : ""} above it failed with it, up to ${nameOf(nodes[chain[chain.length - 1]!]!)}.` : "";
    add("failed-span", `${nameOf(n)} failed`, `${nameOf(n)} ended with an error${why ? ` (${why})` : ""} after ${fmt(n.ms)}.${above}`, ids(chain), n.ms, n);
  }

  // bottleneck: per trace of more than one span, the span with the most time of its own
  const most = new Map<string, number>();
  const count = new Map<string, number>();
  for (const i of order) {
    const t = nodes[i]!.s.traceId;
    count.set(t, (count.get(t) ?? 0) + 1);
    const cur = most.get(t);
    if (cur === undefined || nodes[i]!.self > nodes[cur]!.self) most.set(t, i);
  }
  for (const [t, i] of most) {
    const n = nodes[i]!;
    const top = topOf(n);
    if (!top || top.ms <= 0 || (count.get(t) ?? 0) < 2 || n.self < CHECKS.bottleneckMs) continue;
    const share = Math.min(1, n.self / top.ms);
    if (share < CHECKS.bottleneckShare) continue;
    const of = top === n ? `its ${fmt(top.ms)}` : `${nameOf(top)} (${fmt(top.ms)})`;
    add("bottleneck", `${nameOf(n)} takes ${pct(share)} of the time`, `${nameOf(n)} took ${fmt(n.self)} of its own, not counting the spans under it: ${pct(share)} of ${of}.`, [n.s.spanId], n.self, n);
  }

  // repeated-query, slow-query, sequential-requests: one pass, grouped
  const repeats = new Map<string, number[]>();
  const slow = new Map<string, number[]>();
  const calls = new Map<string, number[]>();
  const push = (m: Map<string, number[]>, key: string, i: number): void => {
    const list = m.get(key);
    if (list) list.push(i);
    else m.set(key, [i]);
  };
  for (const i of order) {
    const n = nodes[i]!;
    const key = parentKey(n);
    if (isDb(n)) {
      if (key) push(repeats, `${key}\t${shapeOf(n)}`, i);
      if (n.ms >= CHECKS.slowQueryMs) push(slow, shapeOf(n), i);
    } else if (key && isHttpClient(n) && n.ms >= CHECKS.sequentialMs) push(calls, key, i);
  }
  const sum = (list: number[]): number => list.reduce((t, i) => t + nodes[i]!.ms, 0);
  for (const list of repeats.values()) {
    if (list.length < CHECKS.repeatedQueries) continue;
    const n = nodes[list[0]!]!;
    const total = sum(list);
    if (total < CHECKS.repeatedQueryMs) continue;
    const under = n.parent !== -1 ? ` under ${nameOf(nodes[n.parent]!)}` : " under one parent";
    add("repeated-query", `The same query runs ${list.length} times`, `${shapeOf(n)} ran ${list.length} times${under}, ${fmt(total)} in all. One query for all the rows would replace them.`, ids(list), total, n);
  }
  for (const list of slow.values()) {
    const n = nodes[list[0]!]!;
    const worst = list.reduce((m, i) => Math.max(m, nodes[i]!.ms), 0);
    const runs = list.length > 1 ? `${list.length} runs took ${fmt(CHECKS.slowQueryMs)} or more, the slowest ${fmt(worst)}` : `it took ${fmt(worst)}`;
    add("slow-query", `A query took ${fmt(worst)}`, `${shapeOf(n)}: ${runs}.`, ids([...list].sort((x, y) => nodes[y]!.ms - nodes[x]!.ms)), sum(list), n);
  }
  for (const list of calls.values()) {
    // siblings come in start order; a run ends at the first span that starts before the one before it has ended
    let run: number[] = [];
    let reach = -Infinity;
    const close = (): void => {
      if (run.length < CHECKS.sequentialCount) return;
      const n = nodes[run[0]!]!;
      const total = sum(run);
      const longest = run.reduce((m, i) => Math.max(m, nodes[i]!.ms), 0);
      const names = [...new Set(run.map((i) => nameOf(nodes[i]!)))];
      const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
      const under = n.parent !== -1 ? ` under ${nameOf(nodes[n.parent]!)}` : "";
      add("sequential-requests", `${run.length} requests run one after another`, `${shown}${under}: each starts when the one before has ended, ${fmt(total)} in all. Started together they would take ${fmt(longest)}, ${fmt(total - longest)} less.`, ids(run), total - longest, n);
    };
    for (const i of list) {
      const n = nodes[i]!;
      if (run.length && n.at + CHECKS.sequentialSlackMs < reach) {
        close();
        run = [];
      }
      run.push(i);
      reach = n.at + n.ms;
    }
    close();
  }

  // slow-server, slow-network: a client span and the server span that answered it
  const paired = new Set<string>();
  const pair = (x: number, y: number): void => {
    const key = `${x}:${y}`;
    if (paired.has(key)) return;
    paired.add(key);
    const c = nodes[x]!;
    const s = nodes[y]!;
    if (c.ms <= 0) return;
    const part = s.ms / c.ms;
    if (part >= CHECKS.slowServerShare && c.ms >= CHECKS.slowServerMs) {
      add("slow-server", `The server takes most of ${nameOf(c)}`, `The request took ${fmt(c.ms)}; the server's ${nameOf(s)} took ${fmt(s.ms)} of it (${pct(Math.min(1, part))}).`, [c.s.spanId, s.s.spanId], Math.min(s.ms, c.ms), c);
    } else if (part < CHECKS.slowNetworkShare && c.ms - s.ms >= CHECKS.slowNetworkMs) {
      add("slow-network", `Most of ${nameOf(c)} is spent outside the server`, `The request took ${fmt(c.ms)}; the server's ${nameOf(s)} took ${fmt(s.ms)} of it (${pct(part)}). The other ${fmt(c.ms - s.ms)} went to the network or to waiting for a connection.`, [c.s.spanId, s.s.spanId], c.ms - s.ms, c);
    }
  };
  for (const i of order) {
    const n = nodes[i]!;
    if (n.parent !== -1 && n.s.kind === "server" && isCaller(nodes[n.parent]!)) pair(n.parent, i);
    const l = n.s.link;
    if (!isCaller(n) || l === null || typeof l !== "object" || typeof l.spanId !== "string" || typeof l.traceId !== "string") continue;
    const j = a.index.get(keyOf(l.traceId, l.spanId));
    if (j !== undefined && j !== i && nodes[j]!.s.kind === "server") pair(i, j);
  }

  const timed: TraceFinding[] = [];
  for (const kind of Object.keys(by) as TraceCheckKind[]) if (kind !== "failed-span") timed.push(...by[kind].sort((x, y) => y.ms - x.ms).slice(0, CHECKS.perKind));
  timed.sort((x, y) => y.ms - x.ms);
  // the failures always stay; the order is by ms, a failure before a timing of the same ms
  const broken = by["failed-span"].slice(0, CHECKS.perKind);
  return [...broken, ...timed.slice(0, CHECKS.max - broken.length)].sort((x, y) => y.ms - x.ms);
}

/**
 * The measured checks on a set of spans (one trace, or a trace with the traces linked to it): pure, no storage, no
 * clock. Each finding is a measurement against a threshold in CHECKS, `type: "check"`, sorted by ms, largest first.
 * Never throws: spans it cannot read are left out.
 */
export function analyse(spans: PSpan[]): TraceFinding[] {
  try {
    return check(arrange(spans));
  } catch {
    return [];
  }
}

// --------------------------------------------------------------------------------------------- retention

/** The traces a sweep deletes. ?1 the hour before which an app's hours are old, ?2 the cut-off in epoch ms, ?3 how many. */
const OLD = "SELECT token, trace_id FROM traces WHERE token IN (SELECT token FROM trace_hours WHERE hour < ?1) AND started < ?2 ORDER BY token, started, trace_id LIMIT ?3";

/**
 * The daily sweep: deletes traces that started more than `keepDays` ago, with their parts and links, at most `max`
 * (never more than SWEEP_MAX) per call, in one batch of 5 statements. `more` says that as many as that were found,
 * so the caller may call again. A trace that was received late, about spans already that old, stays until the hour
 * it was received in is that old too (at most 7 days more). An hour's counter goes once its app has no trace that
 * old left.
 */
export async function sweepTraces(db: D1Like, now: Date, keepDays: number, max: number = SWEEP_MAX): Promise<{ traces: number; more: boolean }> {
  if (!Number.isFinite(keepDays) || keepDays <= 0) return { traces: 0, more: false };
  const limit = Number.isFinite(max) && max >= 1 ? Math.min(SWEEP_MAX, Math.floor(max)) : SWEEP_MAX;
  const cut = now.getTime() - keepDays * 86_400_000;
  // every trace received in an hour before this one started before `cut`: a row's start is at most AHEAD_MS after
  // its receipt, and the hour ended at least an hour before `cut`
  const hour = hourOf(new Date(cut - 2 * 3_600_000));
  const out = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n FROM (${OLD})`).bind(hour, cut, limit),
    db.prepare(`DELETE FROM trace_parts WHERE (token, trace_id) IN (${OLD})`).bind(hour, cut, limit),
    db.prepare(`DELETE FROM trace_links WHERE (token, from_trace) IN (${OLD})`).bind(hour, cut, limit),
    db.prepare(`DELETE FROM traces WHERE (token, trace_id) IN (${OLD})`).bind(hour, cut, limit),
    db.prepare("DELETE FROM trace_hours WHERE hour < ?1 AND NOT EXISTS (SELECT 1 FROM traces AS t WHERE t.token = trace_hours.token AND t.started < ?2)").bind(hour, cut),
  ]);
  const traces = Number(rowsOf(out[0])[0]?.n ?? 0);
  return { traces, more: traces >= limit };
}

/** Deletes everything this module holds of one app: one batch of 4 statements. */
export async function forgetTraces(db: D1Like, token: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM trace_parts WHERE token = ?").bind(token),
    db.prepare("DELETE FROM trace_links WHERE token = ?").bind(token),
    db.prepare("DELETE FROM traces WHERE token = ?").bind(token),
    db.prepare("DELETE FROM trace_hours WHERE token = ?").bind(token),
  ]);
}
