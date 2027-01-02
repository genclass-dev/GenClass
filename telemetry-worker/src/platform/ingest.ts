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
// - The limiter is asked before a body is read (reading, inflating and parsing are what a flood costs), then the app's
//   budget of the day before the stores (usage.ts). Records over the budget are answered as dropped, not refused: an SDK
//   that is told 429 drops everything it holds, its errors and check-ins too.
// - A store that fails does not fail the others. The answer is 503 only when every store that had records failed, so
//   an SDK backs off; otherwise 202 with what was accepted.
// - Same input and the same `now`: the same batches reach the stores.

import type { BucketLike, Env, RateLimiterLike } from "../collector.js";
import { cachedToken, canonicalToken, sha256Hex, type D1Like } from "../dashboard.js";
import { readCapped, tooManyValues } from "../http.js";
import { inflate } from "../sentry.js";
import { batchSize, LIMITS, readIngest, type PBatch } from "./model.js";
import { NODES_MAX } from "./protobuf.js";
import { resolveNative } from "./sourcemaps.js";
import { decodeOtlp, otlpEncoding, otlpRejected, otlpResponse, otlpStatus, otlpToBatches } from "./otlp.js";
import type { PlatformChange, StoreResult } from "./stores.js";
import { takeRoom } from "./usage.js";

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
  /** The records it keeps: when it fails, those of its batch are answered as dropped. */
  kind?: keyof typeof LIMITS;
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

const TOO_MANY = "too many requests; slow down";

/** The limiter's key for an app (or for none) and an address: neither is kept. */
const askKey = async (prefix: string, key: string, request: Request): Promise<string> =>
  `${prefix}:${(await sha256Hex(`${key}:${request.headers.get("cf-connecting-ip") ?? "unknown"}`)).slice(0, 32)}`;

/** Values a JSON body may hold (http.ts tooManyValues): a full batch of every kind has under 60,000. */
export const MAX_VALUES = 200_000;

/** Addresses whose keys were no app's too often: a key this isolate does not know waits a minute, without a lookup. */
const strangers = new Map<string, number>();
const STRANGERS_MAX = 5_000;
const STRANGER_MS = 60_000;

/** For the tests: forget the addresses. */
export function clearStrangers(): void {
  strangers.clear();
}

/**
 * Before a body is read: may this address send for the key it names, and is the key an app's? A key in the header or
 * the query is counted with the address; no key (the browser's is in the body), or one that is no app's, by the
 * address alone. "slow" past the limit, "down" when the lookup failed, null for a key that is no app's or none named.
 */
async function admit(request: Request, db: D1Like, named: string | null, opts: IngestOptions): Promise<{ token: string | null; stop: "slow" | "down" | null }> {
  const nowMs = opts.now.getTime();
  const stranger = await askKey("ingip", "", request);
  if (named) {
    // an app's own key goes on being taken from an address that also makes keys up (an office, a host's shared address)
    if ((strangers.get(stranger) ?? 0) > nowMs && !cachedToken(named, nowMs)) return { token: null, stop: "slow" };
    if (await limited(opts.limiter, await askKey("ing", named, request))) return { token: null, stop: "slow" };
    const token = await appOf(db, named, nowMs);
    if (token) return token === "down" ? { token: null, stop: "down" } : { token, stop: null };
  }
  if (!(await limited(opts.limiter, stranger))) return { token: null, stop: null };
  if (named) {
    if (strangers.size >= STRANGERS_MAX) strangers.clear();
    strangers.set(stranger, nowMs + STRANGER_MS);
  }
  return { token: null, stop: "slow" };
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
  const of: { s: Store; b: PBatch }[] = [];
  for (const b of batches)
    for (const s of stores)
      if (s.wants(b)) {
        jobs.push(s.write(ctx, b));
        of.push({ s, b });
      }
  const done = await Promise.allSettled(jobs);
  const out: Stored = { ran: done.length, failed: 0, dropped: {}, changes: [] };
  for (const [i, d] of done.entries()) {
    if (d.status === "rejected") {
      out.failed++;
      // what a store that failed was given was not kept: the answer says so
      const { s, b } = of[i]!;
      if (s.kind && b[s.kind].length) out.dropped[s.kind] = (out.dropped[s.kind] ?? 0) + b[s.kind].length;
      continue;
    }
    for (const [k, n] of Object.entries(d.value?.dropped ?? {})) if (n > 0) out.dropped[k] = (out.dropped[k] ?? 0) + n;
    if (d.value?.changes?.length) out.changes.push(...d.value.changes);
  }
  return out;
}

/**
 * Past the ceiling of requests with errors a minute for this app and address, the errors of a request are dropped and
 * counted as dropped; the rest of it is kept. An error is the dearest record there is (its issue, count and sample),
 * and without this one address could use up an app's day of them (usage.ts) in minutes. A Sentry SDK's envelopes have
 * the same check where they arrive (collector.ts).
 */
async function holdErrors(request: Request, env: Env, token: string, batches: PBatch[]): Promise<void> {
  const some = batches.filter((b) => b.errors.length > 0);
  if (!some.length || !(await limited(env.ERROR_LIMIT, await askKey("perr", token, request)))) return;
  for (const b of some) {
    b.dropped.errors = (b.dropped.errors ?? 0) + b.errors.length;
    b.errors = [];
  }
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
  const door = await admit(request, db, named, opts);
  if (door.stop === "slow") return answer(429, { ok: false, error: TOO_MANY }, { "retry-after": "60" });
  if (door.stop === "down") return answer(503, { ok: false, error: "storage unavailable" }, { "retry-after": "60" });
  let token: string | null | "down" = door.token;
  if (named && !token) return answer(403, { ok: false, error: "not a GenClass project key (gc_...)" });

  const raw = await readCapped(request, MAX_BODY);
  if (raw === null) return answer(413, { ok: false, error: `body over ${MAX_BODY} bytes` });
  const body = await inflate(raw, request.headers.get("content-encoding"), MAX_DECODED);
  if (body === "too large") return answer(413, { ok: false, error: `body over ${MAX_DECODED} bytes once decoded` });
  if (body === "unsupported") return answer(415, { ok: false, error: "content-encoding must be gzip, deflate or br" });
  if (body === "invalid") return answer(400, { ok: false, error: "the body is not what its content-encoding says" });
  if (tooManyValues(body, MAX_VALUES)) return answer(413, { ok: false, error: `body over ${MAX_VALUES} values` });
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
  await holdErrors(request, env, token, [batch]);
  return finish(request, env, token, [batch], opts, (status, t) => {
    if (status === 202) return answer(202, { ok: true, ...t });
    if (status === 429) return answer(429, { ok: false, error: TOO_MANY }, { "retry-after": "60" });
    return answer(503, { ok: false, error: "storage unavailable" }, { "retry-after": "30" });
  }, named !== null);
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
  const { token, stop } = await admit(request, db, requestKey(request, url), opts);
  if (stop === "slow") return plain(429, TOO_MANY, { "retry-after": "60" });
  if (stop === "down") return plain(503, "storage unavailable", { "retry-after": "60" });
  if (!token) return plain(403, "send the app's GenClass project key as authorization: Bearer gc_...");
  const raw = await readCapped(request, MAX_BODY);
  if (raw === null) return plain(413, `body over ${MAX_BODY} bytes`);
  const body = await inflate(raw, request.headers.get("content-encoding"), MAX_DECODED);
  if (body === "too large") return plain(413, `body over ${MAX_DECODED} bytes once decoded`);
  if (body === "unsupported") return plain(415, "content-encoding must be gzip, deflate or br");
  if (body === "invalid") return plain(400, "the body is not what its content-encoding says");
  if (otlpEncoding(ct) === "json" && tooManyValues(body, NODES_MAX)) return plain(413, `body over ${NODES_MAX} values`);
  const payload = decodeOtlp(kind, body, ct);
  if (payload === null) return plain(400, `not an OTLP ${kind} export`);
  const batches = otlpToBatches(kind, payload, opts.now.getTime());
  await holdErrors(request, env, token, batches);
  return finish(request, env, token, batches, opts, (status, _t, stored) => {
    if (status === 429) return plain(429, TOO_MANY, { "retry-after": "60" });
    if (status === 503) return plain(503, "storage unavailable", { "retry-after": "30" });
    // partial success counts this signal's own records only (spans, log records or data points), as the spec defines it
    const own = kind === "traces" ? "spans" : kind;
    const rejected = otlpRejected(kind, batches) + (stored?.dropped[own] ?? 0);
    const r = otlpResponse(kind, ct, rejected);
    return new Response(r.body as BodyInit, { status: 200, headers: { ...INGEST_CORS, "content-type": r.contentType } });
  }, true);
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

/** Limit, store, answer: the part every ingest route shares. `asked`: the limiter was, for this app and address (admit). */
export async function finish(
  request: Request,
  env: Env,
  token: string,
  batches: PBatch[],
  opts: IngestOptions,
  respond: (status: 202 | 429 | 503, t: { accepted: Record<string, number>; dropped: Record<string, number> }, stored: Stored | null) => Response,
  asked = false,
): Promise<Response> {
  if (!asked && (await limited(opts.limiter, await askKey("ing", token, request)))) return respond(429, tally(batches), null);
  if (!batches.some((b) => batchSize(b) > 0)) return respond(202, tally(batches), null);
  const ctx: StoreContext = { db: env.DB!, bucket: env.BUCKET, token, now: opts.now, env };
  const room = await takeRoom(ctx.db, token, batches, opts.now);
  // a program's stack gets its names and lines first: every store groups by them. Only what there is room for is read
  const named = await Promise.all(room.batches.map((b) => resolveNative(ctx.db, ctx.bucket, ctx.token, b, ctx.now)));
  const r = named.length ? await store(ctx, named, opts.stores) : { ran: 0, failed: 0, dropped: {}, changes: [] };
  if (r.ran > r.failed) await heard(ctx);
  const back = room.giveBack(r.dropped);
  if (opts.waitUntil) opts.waitUntil(back);
  else await back;
  for (const [k, n] of Object.entries(room.dropped)) r.dropped[k] = (r.dropped[k] ?? 0) + n;
  if (r.changes.length && opts.onChanges) {
    const task = opts.onChanges(ctx, r.changes).catch(() => undefined);
    if (opts.waitUntil) opts.waitUntil(task);
    else await task;
  }
  return respond(r.ran > 0 && r.failed === r.ran ? 503 : 202, tally(batches, r.dropped), r);
}
