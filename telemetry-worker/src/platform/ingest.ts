// The platform's ingest routes (owner request, 2026-12-05; docs/platform/PROTOCOL.md): what GenClass's own SDKs post
// (`genclass-ingest/1` to /v1/ingest) and what an OpenTelemetry exporter posts (OTLP/HTTP to /v1/traces, /v1/logs and
// /v1/metrics, also under /api/otlp/ so that genclass.dev's routed /api/* prefix reaches them). collector.ts routes
// these paths here; a Sentry SDK's envelopes keep their own route there and reach the same stores.
//
// Invariants:
// - The app's project key (gc_...) is the only credential, from `authorization: Bearer`, `x-genclass-key`, `?key=` or
//   the body's `token`. It is checked (canonicalToken) before any record is read; a key that is no app's keeps
//   nothing (403). A lookup that fails is "come back later" (503), never "wrong key".
// - Bodies are capped before and after decoding (MAX_BODY, MAX_DECODED). Every record goes through model.ts's cleaners
//   before a store sees it: this file never hands a store anything else.
// - Nothing about the request is kept: no address, no user agent, no header. The client address is only a limiter's
//   key, hashed with the app's key.
// - A store that fails does not fail the others. The answer is 503 only when every store that had records failed, so
//   an SDK backs off; otherwise 202 with what was accepted.
// - Same input and the same `now`: the same batches reach the stores.

import type { BucketLike, Env, RateLimiterLike } from "../collector.js";
import { canonicalToken, sha256Hex, type D1Like } from "../dashboard.js";
import { readCapped } from "../http.js";
import { inflate } from "../sentry.js";
import { batchSize, LIMITS, readIngest, type PBatch } from "./model.js";
import { resolveNative } from "./sourcemaps.js";
import { decodeOtlp, otlpEncoding, otlpRejected, otlpResponse, otlpStatus, otlpToBatches } from "./otlp.js";
import type { PlatformChange, StoreResult } from "./stores.js";

/** /v1/ingest and /api/v1/ingest. */
export const INGEST_PATH = /^(?:\/api)?\/v1\/ingest$/;
/**
 * /v1/traces, /v1/logs, /v1/metrics, also under /api/v1/otlp (the endpoint PROTOCOL.md gives, inside genclass.dev's
 * routed /api/* prefix), /api, /otlp and /api/otlp: an exporter appends /v1/<kind> to the endpoint it is given.
 */
export const OTLP_PATH = /^(?:\/api\/v1\/otlp|\/api\/otlp|\/api|\/otlp)?\/v1\/(traces|logs|metrics)$/;

export const MAX_BODY = 1024 * 1024;
export const MAX_DECODED = 4 * 1024 * 1024;

export const INGEST_CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, content-encoding, authorization, x-genclass-key",
  "access-control-max-age": "86400",
  "access-control-expose-headers": "retry-after",
};

/** What a store is given: the app (its canonical key), where to write, and the time. */
export interface StoreContext {
  db: D1Like;
  bucket: BucketLike;
  token: string;
  now: Date;
  env: Env;
}

/** One store: writes what it keeps of a batch. Throwing counts as that store failing; the others still run. */
export interface Store {
  name: string;
  /** Whether the batch holds anything for this store (a store with nothing to do is not called). */
  wants(batch: PBatch): boolean;
  write(ctx: StoreContext, batch: PBatch): Promise<StoreResult>;
}

export interface IngestOptions {
  now: Date;
  stores: Store[];
  limiter?: RateLimiterLike;
  /** What the stores saw that may be worth an alert (alerts.ts). Called after the answer is decided; never throws into it. */
  onChanges?: (ctx: StoreContext, changes: PlatformChange[]) => Promise<void>;
  /** ctx.waitUntil in production, so onChanges outlives the answer; awaited inline without it (tests). */
  waitUntil?: (p: Promise<unknown>) => void;
}

const answer = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { ...INGEST_CORS, "content-type": "application/json", "cache-control": "no-store", ...extra } });

/** The key a request names in its headers or query (the body's `token` is read later, for genclass-ingest/1 only). */
export function requestKey(request: Request, url: URL): string | null {
  const auth = /^\s*Bearer\s+(\S{1,100})\s*$/i.exec(request.headers.get("authorization") ?? "");
  if (auth) return auth[1]!;
  const header = request.headers.get("x-genclass-key");
  if (header) return header.trim().slice(0, 100);
  const q = url.searchParams.get("key");
  return q ? q.slice(0, 100) : null;
}

async function limited(limiter: RateLimiterLike | undefined, key: string): Promise<boolean> {
  if (!limiter) return false;
  try {
    return !(await limiter.limit({ key })).success;
  } catch {
    return false;
  }
}

/** What the stores did with a request's batches. */
export interface Stored {
  /** Stores that had something to do, and how many of those failed. */
  ran: number;
  failed: number;
  /** Records the stores' own limits left out, by kind. */
  dropped: Record<string, number>;
  changes: PlatformChange[];
}

/** Every store that wants a batch, together (allSettled: one that fails does not stop the others). */
export async function store(ctx: StoreContext, batches: PBatch[], stores: Store[]): Promise<Stored> {
  const jobs: Promise<StoreResult>[] = [];
  for (const b of batches) for (const s of stores) if (s.wants(b)) jobs.push(s.write(ctx, b));
  const done = await Promise.allSettled(jobs);
  const out: Stored = { ran: done.length, failed: 0, dropped: {}, changes: [] };
  for (const d of done) {
    if (d.status === "rejected") {
      out.failed++;
      continue;
    }
    for (const [k, n] of Object.entries(d.value?.dropped ?? {})) if (n > 0) out.dropped[k] = (out.dropped[k] ?? 0) + n;
    if (d.value?.changes?.length) out.changes.push(...d.value.changes);
  }
  return out;
}

/** Records accepted by kind (what the cleaners kept, less what the stores' limits left out) and every record dropped. */
export function tally(batches: PBatch[], storeDropped: Record<string, number> = {}): { accepted: Record<string, number>; dropped: Record<string, number> } {
  const accepted: Record<string, number> = {};
  const dropped: Record<string, number> = {};
  for (const b of batches) {
    for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) if (b[k].length) accepted[k] = (accepted[k] ?? 0) + b[k].length;
    for (const [k, n] of Object.entries(b.dropped)) dropped[k] = (dropped[k] ?? 0) + n;
  }
  for (const [k, n] of Object.entries(storeDropped)) {
    const took = Math.min(n, accepted[k] ?? 0);
    if (took > 0) {
      accepted[k] = (accepted[k] ?? 0) - took;
      if (!accepted[k]) delete accepted[k];
    }
    dropped[k] = (dropped[k] ?? 0) + n;
  }
  return { accepted, dropped };
}

/** The app a key belongs to, null for none, "down" when the lookup failed. */
async function appOf(db: D1Like, key: string | null, nowMs: number): Promise<string | null | "down"> {
  if (!key) return null;
  try {
    return await canonicalToken(db, key, nowMs);
  } catch {
    return "down";
  }
}

/** POST /v1/ingest: a genclass-ingest/1 body. */
export async function ingestRoute(request: Request, url: URL, env: Env, opts: IngestOptions): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: INGEST_CORS });
  if (request.method !== "POST") return answer(405, { ok: false, error: "method not allowed" });
  const db = env.DB;
  if (!db) return answer(503, { ok: false, error: "storage unavailable" }, { "retry-after": "60" });
  const nowMs = opts.now.getTime();
  const named = requestKey(request, url);
  let token = await appOf(db, named, nowMs);
  if (token === "down") return answer(503, { ok: false, error: "storage unavailable" }, { "retry-after": "60" });
  if (named && !token) return answer(403, { ok: false, error: "not a GenClass project key (gc_...)" });

  const raw = await readCapped(request, MAX_BODY);
  if (raw === null) return answer(413, { ok: false, error: `body over ${MAX_BODY} bytes` });
  const body = await inflate(raw, request.headers.get("content-encoding"), MAX_DECODED);
  if (body === "too large") return answer(413, { ok: false, error: `body over ${MAX_DECODED} bytes once decoded` });
  if (body === "unsupported") return answer(415, { ok: false, error: "content-encoding must be gzip, deflate or br" });
  if (body === "invalid") return answer(400, { ok: false, error: "the body is not what its content-encoding says" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return answer(400, { ok: false, error: "invalid JSON" });
  }
  if (!token) {
    const t = (parsed as { token?: unknown } | null)?.token;
    token = await appOf(db, typeof t === "string" ? t.slice(0, 100) : null, nowMs);
    if (token === "down") return answer(503, { ok: false, error: "storage unavailable" }, { "retry-after": "60" });
    if (!token) return answer(403, { ok: false, error: "not a GenClass project key (gc_...)" });
  }
  const batch = readIngest(parsed, nowMs);
  if (!batch) return answer(400, { ok: false, error: "not a genclass-ingest/1 body" });
  return finish(request, env, token, [batch], opts, (status, t) => {
    if (status === 202) return answer(202, { ok: true, ...t });
    if (status === 429) return answer(429, { ok: false, error: "too many requests; slow down" }, { "retry-after": "60" });
    return answer(503, { ok: false, error: "storage unavailable" }, { "retry-after": "30" });
  });
}

/** POST /v1/traces, /v1/logs, /v1/metrics: OTLP/HTTP, protobuf or JSON. */
export async function otlpRoute(request: Request, url: URL, kind: "traces" | "logs" | "metrics", env: Env, opts: IngestOptions): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: INGEST_CORS });
  if (request.method !== "POST") return answer(405, { ok: false, error: "method not allowed" });
  const ct = request.headers.get("content-type");
  const plain = (status: number, message: string, extra: Record<string, string> = {}): Response => {
    // an OTLP error answer is a google.rpc.Status in the request's own encoding; exporters read the HTTP status
    const r = otlpStatus(ct, message, status === 403 ? 7 : status === 400 || status === 415 ? 3 : status === 429 ? 8 : 14);
    return new Response(r.body as BodyInit, { status, headers: { ...INGEST_CORS, "content-type": r.contentType, ...extra } });
  };
  if (!otlpEncoding(ct)) return plain(415, "content-type must be application/x-protobuf or application/json");
  const db = env.DB;
  if (!db) return plain(503, "storage unavailable", { "retry-after": "60" });
  const token = await appOf(db, requestKey(request, url), opts.now.getTime());
  if (token === "down") return plain(503, "storage unavailable", { "retry-after": "60" });
  if (!token) return plain(403, "send the app's GenClass project key as authorization: Bearer gc_...");
  const raw = await readCapped(request, MAX_BODY);
  if (raw === null) return plain(413, `body over ${MAX_BODY} bytes`);
  const body = await inflate(raw, request.headers.get("content-encoding"), MAX_DECODED);
  if (body === "too large") return plain(413, `body over ${MAX_DECODED} bytes once decoded`);
  if (body === "unsupported") return plain(415, "content-encoding must be gzip, deflate or br");
  if (body === "invalid") return plain(400, "the body is not what its content-encoding says");
  const payload = decodeOtlp(kind, body, ct);
  if (payload === null) return plain(400, `not an OTLP ${kind} export`);
  const batches = otlpToBatches(kind, payload, opts.now.getTime());
  return finish(request, env, token, batches, opts, (status, _t, stored) => {
    if (status === 429) return plain(429, "too many requests; slow down", { "retry-after": "60" });
    if (status === 503) return plain(503, "storage unavailable", { "retry-after": "30" });
    // partial success counts this signal's own records only (spans, log records or data points), as the spec defines it
    const own = kind === "traces" ? "spans" : kind;
    const rejected = otlpRejected(kind, batches) + (stored?.dropped[own] ?? 0);
    const r = otlpResponse(kind, ct, rejected);
    return new Response(r.body as BodyInit, { status: 200, headers: { ...INGEST_CORS, "content-type": r.contentType } });
  });
}

/** How old an app's last event may be before a new one moves it, so that a busy server does not write a row per request. */
const HEARD_EVERY_MS = 60_000;

/**
 * The app has reported: its setup is done and its dashboard shows its own data, whether it is a page, a phone app or a
 * server (dashboard.ts sets the same two for a page's events). Failing costs nothing but the time shown.
 */
async function heard(ctx: StoreContext): Promise<void> {
  const at = ctx.now.toISOString();
  try {
    await ctx.db
      .prepare("UPDATE projects SET last_event = ?1, first_event = COALESCE(first_event, ?1) WHERE token = ?2 AND (last_event IS NULL OR last_event < ?3)")
      .bind(at, ctx.token, new Date(ctx.now.getTime() - HEARD_EVERY_MS).toISOString())
      .run();
  } catch {
    // the next request moves it
  }
}

/** Limit, store, answer: the part every ingest route shares. */
export async function finish(
  request: Request,
  env: Env,
  token: string,
  batches: PBatch[],
  opts: IngestOptions,
  respond: (status: 202 | 429 | 503, t: { accepted: Record<string, number>; dropped: Record<string, number> }, stored: Stored | null) => Response,
): Promise<Response> {
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (await limited(opts.limiter, `ing:${(await sha256Hex(`${token}:${ip}`)).slice(0, 32)}`)) return respond(429, tally(batches), null);
  if (!batches.some((b) => batchSize(b) > 0)) return respond(202, tally(batches), null);
  const ctx: StoreContext = { db: env.DB!, bucket: env.BUCKET, token, now: opts.now, env };
  // a program's stack gets its names and lines first: every store groups by them
  const named = await Promise.all(batches.map((b) => resolveNative(ctx.db, ctx.bucket, ctx.token, b, ctx.now)));
  const r = await store(ctx, named, opts.stores);
  if (r.ran > r.failed) await heard(ctx);
  if (r.changes.length && opts.onChanges) {
    const task = opts.onChanges(ctx, r.changes).catch(() => undefined);
    if (opts.waitUntil) opts.waitUntil(task);
    else await task;
  }
  return respond(r.ran > 0 && r.failed === r.ran ? 503 : 202, tally(batches, r.dropped), r);
}
