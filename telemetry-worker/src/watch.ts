// Live Watch and recordings: the collector side (docs/runtime/LIVE-WATCH.md sections 4 to 6).
//
// Routes:
//   GET  /v1/watch/ok?t=<token>          may this app's plan record a new visit now (cached a minute per isolate)
//   POST /v1/watch?t=&r=&s=&z=&...       one chunk of a recording (the runtime's src/watch/index.ts), text/plain body:
//                                        gzip (z=1) or plain JSON (z=0, the pagehide beacon) of an array of events
//   (also under /api/v1/watch, as /api/v1/events is)
//   The dashboard's reads (src/collector.ts for a private link, src/auth.ts for an account's app): the recordings
//   list and who is on the site now (watchList), one recording's chunks (watchChunks), the live socket (watchLive),
//   and from src/watch-heat.ts the heatmap (/heat) and one recording as a story (/<rec>?story=1).
//   Whose visit (genclass.dev's own dashboard only, src/self.ts): pairRecording, behind POST /api/account/self-watch
//   in src/auth.ts, keeps which account a recording under GenClass's own app belongs to (migration 0030).
//
// Invariants:
// - Scale: a chunk goes straight to R2 (watch/<token>/<rec>/<seq>.json.gz); D1 is written once when a recording
//   starts (only while the app's plan has recordings left this UTC month, checked in the same statement) and then at
//   most every SUMMARY_EVERY chunks, from the cumulative summary the runtime sends in the query (so a retried chunk
//   never counts twice). Live streaming costs nothing while nobody watches: ingest asks the app's WatchRoom (a Durable
//   Object) whether anyone is connected at most every WATCHED_MS per isolate, forwards chunks only while someone is,
//   and its reply's `live: true` makes the runtime send every second instead of every ten.
// - Privacy (TELEMETRY.md "Live Watch"): the runtime masks what it records; the collector stores the chunk as it came
//   with the country (Cloudflare's two letters) and the city Cloudflare names for the request on the recording's row
//   (owner's OK, 2026-11-29), never the IP, user agent or another header.
//   Recordings and their rows are kept RECORDING_DAYS (the daily sweep; the bucket's lifecycle rule on watch/ too).
// - Abuse: the app's token is public, so a chunk is capped (MAX_BODY compressed, MAX_JSON plain, MAX_EVENTS events),
//   checked to be a JSON array of arrays, rate-limited per IP with ingest's limiter; the dashboard plays chunks in a
//   sandboxed frame without scripts (src/watch-ui.ts, /dashboard-frame).

import type { BucketLike, Env, RateLimiterLike } from "./collector.js";
import { canonicalToken, TOKEN_RE, type D1Like } from "./dashboard.js";
import { readCapped } from "./http.js";
import { ownerOf } from "./paid.js";
import { FREE, firstPlanWith, GRANT_PLAN, hasLiveWatch, planGatesOpen, recordingsLimit, stripeMode, type Plan } from "./plans.js";
import { monthOf } from "./usage.js";
import { forgetHeat, heatAnswer, heatRetention, problemsAnswer, problemsOf, readAnswer, recProblems, saveVitals, storyAnswer } from "./watch-heat.js";

export const WATCH_SCHEMA = "genclass-watch/1";
/** The runtime that records (InitOptions.watch). */
export const WATCH_RUNTIME = "0.3.0";
export const MAX_BODY = 1024 * 1024;
export const MAX_JSON = 8 * 1024 * 1024;
export const MAX_EVENTS = 5000;
export const MAX_SEQ = 100_000;
export const RECORDING_DAYS = 30;
/** A recording with a chunk this recent counts as someone on the site now. */
export const ACTIVE_MS = 90_000;
/** The recording's row is updated every this many chunks (and on its last). */
export const SUMMARY_EVERY = 6;
/** How long an isolate trusts the room's answer to "is anyone watching". */
export const WATCHED_MS = 10_000;
export const OK_CACHE_MS = 60_000;
/** Chunks one read returns (the player asks again with `from`), and their total plain size. */
export const READ_CHUNKS = 40;
export const READ_BYTES = 6 * 1024 * 1024;
/**
 * Chunks read from the bucket at once, and the stored (gzip) bytes such a batch may hold. R2 answers a get in 50 to
 * 200 ms: one after another, 40 chunks took 3 s and the player and Live Watch waited for them (2026-11-30). A batch
 * stops early at READ_BATCH_BYTES so a few page copies of several MB each are not all unpacked at once.
 */
export const READ_PARALLEL = 12;
/**
 * A Worker keeps at most six storage connections open at once (R2 gets count), so a read of 40 chunks still takes
 * about seven rounds. The dashboard asks for smaller reads (`n`, its PAGE) several at a time instead: each request
 * has its own six.
 */
export const READ_MIN = 1;
export const READ_BATCH_BYTES = 2 * 1024 * 1024;
export const REC_RE = /^[0-9a-f]{16}$/;
const DEVICES = new Set(["desktop", "mobile", "tablet"]);

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};
const reply = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store", ...extra } });

// ------------------------------------------------------------------------------------------ bindings (no workers-types)

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
export interface RoomStub {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}
/** The Durable Object namespace binding (wrangler.toml `WATCH`, class WatchRoom). */
export interface RoomNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): RoomStub;
}
export interface RoomState {
  acceptWebSocket(ws: WebSocketLike): void;
  getWebSockets(): WebSocketLike[];
}
declare const WebSocketPair: (new () => { 0: WebSocketLike; 1: WebSocketLike }) | undefined;

export const roomOf = (env: { WATCH?: RoomNamespace }, token: string): RoomStub | null => {
  try {
    return env.WATCH ? env.WATCH.get(env.WATCH.idFromName(token)) : null;
  } catch {
    return null;
  }
};

/**
 * One app's live room: the dashboard's sockets (hibernating while idle) and the chunks ingest forwards while any is
 * open. It keeps nothing: a viewer that connects reads the recent chunks from R2 and then follows the room.
 */
export class WatchRoom {
  constructor(
    private readonly state: RoomState,
    _env?: unknown,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/watched") return Response.json({ n: this.state.getWebSockets().length });
    if (path === "/push" && request.method === "POST") {
      const text = await request.text();
      let n = 0;
      for (const ws of this.state.getWebSockets()) {
        try {
          ws.send(text);
          n++;
        } catch {
          /* a socket going away */
        }
      }
      return Response.json({ n });
    }
    if (path === "/connect") {
      if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket" || typeof WebSocketPair !== "function") return new Response("expected a websocket", { status: 426 });
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      pair[1].send(JSON.stringify({ t: "hello", n: this.state.getWebSockets().length }));
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }
    return new Response("not found", { status: 404 });
  }

  webSocketMessage(ws: WebSocketLike, message: string | ArrayBuffer): void {
    if (message === "ping") ws.send("pong");
  }

  webSocketClose(ws: WebSocketLike, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      /* closed already */
    }
  }

  webSocketError(): void {
    /* the runtime closes it */
  }
}

const watchedCache = new Map<string, { n: number; exp: number }>();
const okCache = new Map<string, { ok: { rec: boolean; live: boolean }; exp: number }>();
/** For the tests: forget what isolates remember. */
export const resetWatchCaches = (): void => {
  watchedCache.clear();
  okCache.clear();
};

/** Whether anyone watches this app now (the room's sockets), cached WATCHED_MS; false on any error. */
export async function watched(env: { WATCH?: RoomNamespace }, token: string, nowMs: number): Promise<boolean> {
  const c = watchedCache.get(token);
  if (c && c.exp > nowMs) return c.n > 0;
  let n = 0;
  const room = roomOf(env, token);
  if (room) {
    try {
      const r = await room.fetch("https://watch.room/watched");
      n = Number(((await r.json()) as { n?: unknown }).n) || 0;
    } catch {
      n = 0;
    }
  }
  if (watchedCache.size > 5000) watchedCache.clear();
  watchedCache.set(token, { n, exp: nowMs + WATCHED_MS });
  return n > 0;
}
/** A viewer connected: the next chunk asks the room again. */
export const forgetWatched = (token: string): void => void watchedCache.delete(token);

// ------------------------------------------------------------------------------------------ storage

export const chunkKey = (token: string, rec: string, seq: number): string => `watch/${token}/${rec}/${String(seq).padStart(6, "0")}.json.gz`;
export const recPrefix = (token: string, rec: string): string => `watch/${token}/${rec}/`;

const changesOf = (r: unknown): number => {
  const x = r as { meta?: { changes?: unknown }; changes?: unknown } | null;
  return Number(x?.meta?.changes ?? x?.changes ?? 0) || 0;
};

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** gunzip at most `max` bytes, or null (not gzip, or larger). */
export async function gunzip(bytes: Uint8Array, max: number): Promise<string | null> {
  try {
    const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      parts.push(value);
    }
    const all = new Uint8Array(size);
    let o = 0;
    for (const p of parts) {
      all.set(p, o);
      o += p.byteLength;
    }
    return new TextDecoder().decode(all);
  } catch {
    return null;
  }
}

/** A chunk's events: a JSON array of arrays whose first item is a short string; null otherwise. */
export function parseEvents(text: string): unknown[][] | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(v) || v.length > MAX_EVENTS) return null;
  for (const e of v) if (!Array.isArray(e) || typeof e[0] !== "string" || e[0].length > 4 || typeof e[1] !== "number") return null;
  return v as unknown[][];
}

const int = (v: string | null, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), max) : 0;
};
/** A route as the runtime normalised it: a path, printable, at most 200 characters. */
export const cleanRoute = (v: string | null): string => {
  const s = (v ?? "").slice(0, 200);
  return /^\/[\x21-\x7e]*$/.test(s) ? s : "/";
};
/** The city Cloudflare names for the request (from its own lookup, never the IP itself): letters, digits, spaces and
 * `.,'()-`, at most 64 characters; anything else is null. */
export const cityOf = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 && s.length <= 64 && /^[\p{L}\p{M}\p{N} .,'’()-]+$/u.test(s) ? s : null;
};

// ------------------------------------------------------------------------------------------ the plan's answer

export interface PlanWatch {
  plan: Plan;
  /** Recordings a month (null: no limit). */
  limit: number | null;
  live: boolean;
}
async function planOf(db: D1Like, env: Env, token: string, now: Date): Promise<PlanWatch> {
  // a collector you host yourself locks nothing, an app without an account included (as its dashboard: projectAccess)
  const open = planGatesOpen(env);
  const owner = open ? null : await ownerOf(db, token, now.getTime(), stripeMode(env), false).catch(() => null);
  const plan = open ? GRANT_PLAN : (owner?.plan ?? FREE);
  return { plan, limit: recordingsLimit(plan), live: hasLiveWatch({ plan }) };
}
export async function usedThisMonth(db: D1Like, token: string, now: Date): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM watch_recordings WHERE token = ? AND month = ?").bind(token, monthOf(now).from.slice(0, 7)).first<{ n: number }>();
  return Number(r?.n ?? 0) || 0;
}

// ------------------------------------------------------------------------------------------ ingest

export interface WatchOptions {
  now?: () => Date;
  waitUntil?: (p: Promise<unknown>) => void;
}

/**
 * Places where recording a visit needs the visitor's consent first: the EU and the EEA (with France's overseas regions
 * and Åland, which Cloudflare names on their own), the UK and its Crown dependencies, Switzerland. With Quebec (CA,
 * region QC) and a request whose place Cloudflare cannot tell (XX, T1 for Tor), nothing of such a visit is recorded or
 * stored, for every app (the owner, 2026-11-30: "Skip Quebec"). The runtime cannot tell a visitor's province; the
 * collector sees it on each request.
 */
export const CONSENT_COUNTRIES: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GF", "GP", "MQ", "RE", "YT", "MF", "AX", "GB", "GG", "JE",
  "IM", "GI", "CH", "XX", "T1",
]);
/** Whether the request comes from a place where GenClass records no visit (CONSENT_COUNTRIES, or Quebec). */
export function consentRegion(request: Request): boolean {
  const cf = (request as unknown as { cf?: { country?: unknown; regionCode?: unknown } }).cf;
  if (!cf) return false; // no Cloudflare data: a test or `wrangler dev` without it
  const country = typeof cf.country === "string" ? cf.country.toUpperCase() : "XX";
  if (CONSENT_COUNTRIES.has(country)) return true;
  return country === "CA" && typeof cf.regionCode === "string" && cf.regionCode.toUpperCase() === "QC";
}

/** /v1/watch and /v1/watch/ok (and under /api); null for any other path. */
export async function routeWatch(request: Request, url: URL, path: string, env: Env, opts: WatchOptions = {}): Promise<Response | null> {
  const p = path.replace(/^\/api/, "");
  if (p !== "/v1/watch" && p !== "/v1/watch/ok") return null;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const now = (opts.now ?? (() => new Date()))();
  const db = env.DB;
  if (!db) return reply(503, { ok: false, rec: false, error: "recordings unavailable" });
  if (p === "/v1/watch/ok") {
    if (request.method !== "GET" && request.method !== "HEAD") return reply(405, { ok: false, error: "method not allowed" });
    const t = url.searchParams.get("t") ?? "";
    const token = TOKEN_RE.test(t) ? await canonicalToken(db, t, now.getTime()).catch(() => null) : null;
    if (!token) return reply(404, { ok: false, rec: false, error: "unknown app" });
    // a visitor where recording needs consent: never (before the cache, which is per app, not per place)
    if (consentRegion(request)) return reply(200, { rec: false, live: false, reason: "region" });
    const c = okCache.get(token);
    if (c && c.exp > now.getTime()) return reply(200, c.ok);
    const pw = await planOf(db, env, token, now);
    const rec = pw.limit === null || (pw.limit > 0 && (await usedThisMonth(db, token, now)) < pw.limit);
    const ok = { rec, live: pw.live && rec && (await watched(env, token, now.getTime())) };
    if (okCache.size > 5000) okCache.clear();
    // a quota with room left is answered from the cache only briefly, so the 5th recording does not admit a 6th for long
    okCache.set(token, { ok, exp: now.getTime() + (rec && pw.limit !== null ? 5_000 : OK_CACHE_MS) });
    return reply(200, ok);
  }
  if (request.method !== "POST") return reply(405, { ok: false, error: "method not allowed" });
  return ingestChunk(request, url, env, db, now, opts);
}

async function allowed(limiter: RateLimiterLike | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    return true;
  }
}

async function ingestChunk(request: Request, url: URL, env: Env, db: D1Like, now: Date, opts: WatchOptions): Promise<Response> {
  const ct = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct !== "text/plain" && ct !== "application/octet-stream" && ct !== "application/json") return reply(415, { ok: false, error: "content-type must be text/plain" });
  if (!(await allowed(env.LIMIT, request.headers.get("cf-connecting-ip") ?? "unknown"))) return reply(429, { ok: false, error: "too many chunks; slow down" });
  const q = url.searchParams;
  const t = q.get("t") ?? "";
  const rec = q.get("r") ?? "";
  const seq = Number(q.get("s"));
  if (!TOKEN_RE.test(t) || !REC_RE.test(rec) || !Number.isInteger(seq) || seq < 0 || seq > MAX_SEQ) return reply(400, { ok: false, error: "t, r and s are required" });
  const token = await canonicalToken(db, t, now.getTime()).catch(() => null);
  if (!token) return reply(404, { ok: false, rec: false, error: "unknown app" });
  // a visitor where recording needs consent: nothing is read, stored or forwarded, and the runtime stops
  if (consentRegion(request)) return reply(200, { ok: true, rec: false, reason: "region" });
  const raw = await readCapped(request, MAX_BODY);
  if (raw === null) return reply(413, { ok: false, error: `body over ${MAX_BODY} bytes` });
  const bytes = new Uint8Array(raw);
  const gz = q.get("z") === "1";
  const text = gz ? await gunzip(bytes, MAX_JSON) : bytes.byteLength <= MAX_JSON ? new TextDecoder().decode(bytes) : null;
  if (text === null) return reply(400, { ok: false, error: "body is not a gzip of at most 8 MB" });
  const events = parseEvents(text);
  if (!events) return reply(400, { ok: false, error: "body must be a JSON array of events" });

  const pw = await planOf(db, env, token, now);
  const cf = (request as unknown as { cf?: { country?: unknown; city?: unknown } }).cf;
  const country = typeof cf?.country === "string" && /^[A-Z0-9]{2}$/.test(cf.country) ? cf.country : null;
  const city = cityOf(cf?.city);
  const dev = DEVICES.has(q.get("dev") ?? "") ? q.get("dev")! : "desktop";
  const sum = {
    dur: int(q.get("d"), 24 * 3_600_000),
    pages: Math.max(1, int(q.get("n"), 10_000)),
    clicks: int(q.get("c"), 1_000_000),
    flags: int(q.get("g"), 1_000_000),
    w: int(q.get("w"), 20_000),
    h: int(q.get("h"), 20_000),
    ended: q.get("e") === "1" ? 1 : 0,
  };
  const at = now.toISOString();

  // the recording's row: made with its first chunk while the plan has recordings left this month, then kept current
  if (seq === 0) {
    const limit = pw.limit === null ? Number.MAX_SAFE_INTEGER : pw.limit;
    const month = at.slice(0, 7);
    const r = await db
      .prepare(
        "INSERT INTO watch_recordings (token, rec, month, started, last_at, device, w, h, country, city, entry, dur_ms, pages, clicks, flags, chunks, ended) " +
          "SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ? WHERE (SELECT COUNT(*) FROM watch_recordings WHERE token = ? AND month = ?) < ? " +
          "ON CONFLICT (token, rec) DO NOTHING",
      )
      .bind(token, rec, month, at, at, dev, sum.w, sum.h, country, city, cleanRoute(q.get("u")), sum.dur, sum.pages, sum.clicks, sum.flags, sum.ended, token, month, limit)
      .run();
    if (!changesOf(r)) {
      const has = await db.prepare("SELECT 1 AS x FROM watch_recordings WHERE token = ? AND rec = ?").bind(token, rec).first();
      if (!has) return reply(200, { ok: true, rec: false, reason: "limit" });
    }
    okCache.delete(token);
  } else if (seq % SUMMARY_EVERY === 0 || sum.ended || events.some((e) => e[0] === "S")) {
    // a chunk with a new copy of the page is the visit's next page: the recording runs again, though the last page's
    // leaving said it ended (pagehide cannot tell the next page from closing the tab; Live Watch dropped every visitor
    // who changed pages, 2026-11-30)
    const page = events.some((e) => e[0] === "S") && !sum.ended;
    const r = await db
      .prepare(
        `UPDATE watch_recordings SET last_at = ?, dur_ms = MAX(dur_ms, ?), pages = MAX(pages, ?), clicks = MAX(clicks, ?), flags = MAX(flags, ?), chunks = MAX(chunks, ?), ended = ${page ? "0" : "MAX(ended, ?)"}, w = ?, h = ? WHERE token = ? AND rec = ?`,
      )
      .bind(...[at, sum.dur, sum.pages, sum.clicks, sum.flags, seq + 1, ...(page ? [] : [sum.ended]), sum.w, sum.h, token, rec])
      .run();
    if (!changesOf(r)) return reply(200, { ok: true, rec: false, reason: "unknown recording" });
  }

  try {
    await env.BUCKET.put(chunkKey(token, rec, seq), gz ? bytes : await gzip(text), { httpMetadata: { contentType: "application/gzip" } });
  } catch {
    return reply(503, { ok: false, error: "storage unavailable" });
  }

  // the page views' paint timings, for the heatmap (src/watch-heat.ts): a row per page view, never a reason to refuse
  if (events.some((e) => e[0] === "T")) {
    const kept = saveVitals(db, token, rec, at, dev, events).then(() => undefined, () => undefined);
    if (opts.waitUntil) opts.waitUntil(kept);
    else await kept;
  }

  // while someone watches this app, the chunk goes on to them (a paid plan's Live Watch)
  let live = false;
  if (pw.live && (await watched(env, token, now.getTime()))) {
    live = true;
    const room = roomOf(env, token);
    const push = room
      ?.fetch("https://watch.room/push", {
        method: "POST",
        body: JSON.stringify({ t: "chunk", r: rec, s: seq, at, dev, country, city, u: cleanRoute(q.get("u")), sum, ev: events }),
      })
      .then(() => undefined, () => undefined);
    if (push) {
      if (opts.waitUntil) opts.waitUntil(push);
      else await push;
    }
  }
  return reply(202, { ok: true, rec: true, live });
}

// ------------------------------------------------------------------------------------------ the dashboard's reads

export interface RecordingRow {
  rec: string;
  started: string;
  last_at: string;
  device: string | null;
  w: number | null;
  h: number | null;
  country: string | null;
  city: string | null;
  entry: string | null;
  dur_ms: number;
  pages: number;
  clicks: number;
  flags: number;
  chunks: number;
  ended: number;
}
const COLS = "rec, started, last_at, device, w, h, country, city, entry, dur_ms, pages, clicks, flags, chunks, ended";

/** What the Recordings and Live Watch tabs read first: the plan's answer, this month's count, the list, who is on now. */
export async function watchList(db: D1Like, token: string, plan: Plan, now: Date, o: { upgradeUrl: string; bucket?: BucketLike; rec?: string | null }): Promise<Record<string, unknown>> {
  const limit = recordingsLimit(plan);
  const since = new Date(now.getTime() - RECORDING_DAYS * 86_400_000).toISOString();
  const [used, rows] = await Promise.all([
    usedThisMonth(db, token, now),
    db.prepare(`SELECT ${COLS} FROM watch_recordings WHERE token = ? AND last_at >= ? ORDER BY last_at DESC LIMIT 200`).bind(token, since).all<RecordingRow>(),
  ]);
  // a link to one recording (?rec=) that is older than the list goes: its row comes last, so the player can open it
  if (o.rec && REC_RE.test(o.rec) && !rows.results.some((r) => r.rec === o.rec)) {
    const one = await db.prepare(`SELECT ${COLS} FROM watch_recordings WHERE token = ? AND rec = ? AND last_at >= ?`).bind(token, o.rec, since).first<RecordingRow>();
    if (one) rows.results.push(one);
  }
  const live = hasLiveWatch({ plan });
  const active = new Date(now.getTime() - ACTIVE_MS).toISOString();
  const upsell = firstPlanWith("live_watch");
  // what each recording's problems were (which error, which finding, which element was rage-clicked), from its story;
  // `problems_pending`: recordings whose story the next read makes. Never a reason for the list to fail.
  const told = o.bucket ? await problemsOf(db, o.bucket, token, rows.results, since, now).catch(() => null) : null;
  const recordings = told ? rows.results.map((r) => (told.by.has(r.rec) ? { ...r, problems: recProblems(told.by.get(r.rec)!) } : r)) : rows.results;
  return {
    schema: WATCH_SCHEMA,
    runtime: WATCH_RUNTIME,
    now: now.toISOString(),
    plan: { id: plan.id, name: plan.name, live_watch: live, limit, used, resets: monthOf(now).resets },
    upgrade: live ? null : { plan: upsell?.name ?? null, trial_days: upsell?.trial_days ?? null, limit: upsell ? recordingsLimit(upsell) : null, url: o.upgradeUrl },
    recordings,
    ...(told ? { problems_pending: told.pending } : {}),
    // who is on the site now, for Live Watch (only on a plan with it)
    live: live ? rows.results.filter((r) => r.last_at >= active && !r.ended).map((r) => r.rec) : null,
  };
}

/**
 * Chunks of one recording from `from`, in order: `{ chunks: [{ s, ev }], next }` (next: the chunk to ask for, or null).
 * At most `limit` chunks (READ_CHUNKS, or fewer when the dashboard asks for small reads to run several at once).
 */
export async function watchChunks(bucket: BucketLike, db: D1Like, token: string, rec: string, from: number, limit = READ_CHUNKS): Promise<Record<string, unknown> | null> {
  const most = Math.max(READ_MIN, Math.min(READ_CHUNKS, Math.floor(limit) || READ_CHUNKS));
  if (!REC_RE.test(rec)) return null;
  const row = await db.prepare("SELECT chunks FROM watch_recordings WHERE token = ? AND rec = ?").bind(token, rec).first<{ chunks: number }>();
  if (!row) return null;
  if (!bucket.list || !bucket.get) return { chunks: [], next: null };
  const listed = await bucket.list({ prefix: recPrefix(token, rec), startAfter: from > 0 ? chunkKey(token, rec, from - 1) : undefined, limit: most + 1 });
  const objects = listed.objects.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const seqOf = (key: string): number => Number(key.slice(key.lastIndexOf("/") + 1, key.indexOf(".json.gz")));
  const get = bucket.get.bind(bucket);
  const read = async (key: string): Promise<{ s: number; ev: unknown[][]; n: number } | null> => {
    const obj = await get(key).catch(() => null);
    if (!obj) return null;
    const text = await gunzip(new Uint8Array(await obj.arrayBuffer()), MAX_JSON);
    const ev = text === null ? null : parseEvents(text);
    return ev ? { s: seqOf(key), ev, n: text!.length } : null;
  };
  const out: { s: number; ev: unknown[][] }[] = [];
  let size = 0;
  let next: number | null = null;
  // in order, a batch at a time (read at once); the limits are checked between chunks as before
  let i = 0;
  while (i < objects.length && next === null) {
    if (out.length >= most || size > READ_BYTES) {
      next = seqOf(objects[i]!.key);
      break;
    }
    const batch: string[] = [];
    let stored = 0;
    while (i < objects.length && batch.length < Math.min(READ_PARALLEL, most - out.length) && (batch.length === 0 || stored + (objects[i]!.size ?? 0) <= READ_BATCH_BYTES)) {
      stored += objects[i]!.size ?? 0;
      batch.push(objects[i++]!.key);
    }
    const got = await Promise.all(batch.map(read));
    for (let j = 0; j < batch.length; j++) {
      if (size > READ_BYTES) {
        next = seqOf(batch[j]!);
        break;
      }
      const c = got[j];
      if (!c) continue;
      size += c.n;
      out.push({ s: c.s, ev: c.ev });
    }
  }
  const keys = objects.map((o) => o.key);
  if (next === null && listed.truncated && keys.length) next = seqOf(keys[keys.length - 1]!) + 1;
  return { chunks: out, next };
}

/** The live socket: the app's room, after the caller checked the viewer may watch. */
export async function watchLive(request: Request, env: { WATCH?: RoomNamespace }, token: string): Promise<Response> {
  if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") return reply(426, { ok: false, error: "expected a websocket" });
  const room = roomOf(env, token);
  if (!room) return reply(503, { ok: false, error: "Live Watch is not set up on this collector" });
  forgetWatched(token);
  return room.fetch(new Request("https://watch.room/connect", request));
}

/** One recording's routes under a dashboard API prefix: "", "/<rec>", "/live". */
export async function watchApi(
  request: Request,
  url: URL,
  sub: string,
  env: Env,
  db: D1Like,
  token: string,
  plan: Plan,
  now: Date,
  upgradeUrl: string,
  /** The caller checked this viewer may delete (the app's owner, or its private link, with our Origin). */
  canDelete = false,
): Promise<Response> {
  const get = request.method === "GET" || request.method === "HEAD";
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (sub === "/live") {
    if (!hasLiveWatch({ plan })) {
      const up = firstPlanWith("live_watch");
      return json(402, { ok: false, error: `Live Watch comes with the ${up?.name ?? "paid"} plan`, upgrade_url: upgradeUrl, trial_days: up?.trial_days ?? null });
    }
    return watchLive(request, env as { WATCH?: RoomNamespace }, token);
  }
  const m = /^\/([0-9a-f]{16})$/.exec(sub);
  // one recording deleted, at once: its chunks, then its row (a tab still on the site is told "unknown recording" at
  // its next summary and stops; anything it sent before that goes with the bucket's 30-day rule)
  if (request.method === "DELETE" && m) {
    if (!canDelete) return json(403, { ok: false, error: "only the app's owner can delete a recording" });
    const row = await db.prepare("SELECT rec FROM watch_recordings WHERE token = ? AND rec = ?").bind(token, m[1]!).first();
    if (!row) return json(404, { ok: false, error: "not found" });
    await deleteChunks(env.BUCKET, recPrefix(token, m[1]!));
    await db.prepare("DELETE FROM watch_recordings WHERE token = ? AND rec = ?").bind(token, m[1]!).run();
    await forgetHeat(db, token, m[1]!);
    await forgetPairs(db, token, m[1]!);
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }
  if (!get) return json(405, { ok: false, error: "method not allowed" });
  if (sub === "") return json(200, await watchList(db, token, plan, now, { upgradeUrl, bucket: env.BUCKET, rec: url.searchParams.get("rec") }));
  if (sub === "/heat" && url.searchParams.get("part") === "problems") return json(200, await problemsAnswer(db, env.BUCKET, token, plan, now, url.searchParams));
  if (sub === "/heat" && url.searchParams.get("part") === "read") return json(200, await readAnswer(db, env.BUCKET, token, now, url.searchParams));
  if (sub === "/heat") return json(200, await heatAnswer(db, env.BUCKET, token, plan, now, url.searchParams, { upgradeUrl }));
  if (!m) return json(404, { ok: false, error: "not found" });
  if (url.searchParams.has("story")) {
    const s = await storyAnswer(db, env.BUCKET, token, m[1]!, now);
    return s ? json(200, s) : json(404, { ok: false, error: "not found" });
  }
  const r = await watchChunks(env.BUCKET, db, token, m[1]!, int(url.searchParams.get("from"), MAX_SEQ), url.searchParams.has("n") ? int(url.searchParams.get("n"), READ_CHUNKS) : READ_CHUNKS);
  return r ? json(200, r) : json(404, { ok: false, error: "not found" });
}

// ------------------------------------------------------------------------------------------ retention

/** Every object under `prefix` (at most 50,000 a call; the bucket's lifecycle rule takes anything left). */
async function deleteChunks(bucket: BucketLike, prefix: string): Promise<void> {
  if (!bucket.list || !bucket.delete) return;
  for (let i = 0; i < 50; i++) {
    const l = await bucket.list({ prefix, limit: 1000 });
    if (!l.objects.length) break;
    await bucket.delete(l.objects.map((o) => o.key));
    if (!l.truncated) break;
  }
}

/** An app's recordings, when the app or its account is deleted: the rows, then the chunks under watch/<token>/. */
export async function forgetRecordings(db: D1Like, bucket: BucketLike, tokens: string[]): Promise<void> {
  for (const t of tokens) {
    await db.prepare("DELETE FROM watch_recordings WHERE token = ?").bind(t).run().catch(() => undefined);
    await forgetHeat(db, t);
    await forgetPairs(db, t);
    await deleteChunks(bucket, `watch/${t}/`).catch(() => undefined);
  }
}

/** Recordings past RECORDING_DAYS: their chunks and rows (at most `max` recordings a run). */
export async function watchRetention(db: D1Like, bucket: BucketLike, now: Date, max = 200): Promise<number> {
  const before = new Date(now.getTime() - RECORDING_DAYS * 86_400_000).toISOString();
  const old = await db.prepare("SELECT token, rec FROM watch_recordings WHERE last_at < ? LIMIT ?").bind(before, max).all<{ token: string; rec: string }>();
  for (const r of old.results) {
    try {
      await deleteChunks(bucket, recPrefix(r.token, r.rec));
      await db.prepare("DELETE FROM watch_recordings WHERE token = ? AND rec = ?").bind(r.token, r.rec).run();
      await forgetHeat(db, r.token, r.rec);
      await forgetPairs(db, r.token, r.rec);
    } catch {
      /* the next run tries again */
    }
  }
  await heatRetention(db, now);
  // pairings whose recording never arrived, or went another way (on its own: the table comes with migration 0030)
  const stale = new Date(now.getTime() - (RECORDING_DAYS + 2) * 86_400_000).toISOString();
  await db.prepare("DELETE FROM watch_accounts WHERE at < ?").bind(stale).run().catch(() => undefined);
  return old.results.length;
}

// ------------------------------------------------------------------------------------------ whose visit

/** Pairings one account may make in a day: a tab makes one per recording, so anything near this is not a person. */
export const PAIRS_A_DAY = 200;

/**
 * The signed-in account's own visit to genclass.dev's dashboard: `rec`, a recording under GenClass's own app (`token`,
 * SELF_TOKEN), is theirs (migration 0030; POST /api/account/self-watch in src/auth.ts, sent by the page, src/self.ts).
 * The first account to say so keeps it. Nothing is checked against the recording, whose row may not exist yet (its
 * first chunk can still be on its way), so a row here proves nothing by itself: a reader joins it to watch_recordings.
 */
export async function pairRecording(db: D1Like, token: string, rec: string, accountId: string, now: Date): Promise<void> {
  const day = new Date(now.getTime() - 86_400_000).toISOString();
  await db
    .prepare("INSERT OR IGNORE INTO watch_accounts (token, rec, account_id, at) SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM watch_accounts WHERE account_id = ? AND at >= ?) < ?")
    .bind(token, rec, accountId, now.toISOString(), accountId, day, PAIRS_A_DAY)
    .run();
}

/** The pairings of an app's recordings, or of one of them, when the recordings go. */
async function forgetPairs(db: D1Like, token: string, rec?: string): Promise<void> {
  await (rec ? db.prepare("DELETE FROM watch_accounts WHERE token = ? AND rec = ?").bind(token, rec) : db.prepare("DELETE FROM watch_accounts WHERE token = ?").bind(token)).run().catch(() => undefined);
}

/**
 * A deleted account takes its own visits to the dashboard with it: the recordings paired with it (chunks, rows,
 * heatmap rows), then the pairings. At most `max` recordings; any left are tied to no account from then on and go
 * with the sweep.
 */
export async function forgetAccountVisits(db: D1Like, bucket: BucketLike, accountId: string, max = 500): Promise<void> {
  const mine = await db.prepare("SELECT token, rec FROM watch_accounts WHERE account_id = ? LIMIT ?").bind(accountId, max).all<{ token: string; rec: string }>();
  for (const r of mine.results) {
    await deleteChunks(bucket, recPrefix(r.token, r.rec)).catch(() => undefined);
    await db.prepare("DELETE FROM watch_recordings WHERE token = ? AND rec = ?").bind(r.token, r.rec).run().catch(() => undefined);
    await forgetHeat(db, r.token, r.rec);
  }
  await db.prepare("DELETE FROM watch_accounts WHERE account_id = ?").bind(accountId).run();
}

// ------------------------------------------------------------------------------------------ the player's frame

/**
 * GET /dashboard-frame: the empty document the dashboard rebuilds a recorded page in (src/watch-ui.ts). Its own policy:
 * the recorded page's styles, images and fonts load, nothing runs (no script source at all, and the frame is
 * sandboxed without allow-scripts), nothing is sent (no connect, form or frame source), no referrer.
 */
export function framePage(): Response {
  return new Response('<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"></head><body></body></html>', {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' https: http:; img-src https: http: data: blob:; font-src https: http: data:; media-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'self'",
    },
  });
}
