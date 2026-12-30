// fetch observer (CONTRACT §3, §6, §7). Wraps global.fetch:
//   - creates the request op synchronously inside the call (cause = ambient op);
//   - request identity = method + URL + semantic headers + body content (bodies that cannot be read cheaply get a
//     unique identity: they are never "identical" to anything); a Request object's body is cloned once and read up
//     to IDENTITY_BODY_MAX, and those bytes are what a retry or hedge re-sends (larger bodies: no clone, not
//     replayable), so an upload is never buffered twice;
//   - request gate: triage, and when salient the request waits for the model (send/coalesce/delay/block/
//     serve_cached), fail-open after the hold budget; keepalive requests are never held. What is sent after the app's
//     call returned (held, retried, hedged, asked again) is a copy of what it passed, made during the call: the app may
//     fill the same URLSearchParams again at once. What cannot be copied cheaply is not held;
//   - failure gate: network errors, timeouts, 5xx/429/408 wait for the model before the app sees them
//     (deliver/retry/serve_cached);
//   - stall watch: far past the learned latency, the model may hedge or serve a cached response;
//   - the app always gets its own Response; GenClass buffers a clone for coalescing and the GET cache;
//   - context: the op is ambient when the fetch promise and the Response body methods settle.
// Whatever an action does, the app's promise always settles: a failed action falls back to sending.

import type { LateHandle } from "../reflex/late.js";
import type { Outcome } from "../reflex/writes.js";
import type { NetHost, Controller, ActionEffect } from "../decide/exec.js";
import type { OpScope } from "../types.js";
import type { ReqMeta, FailureInfo } from "../situation/env.js";
import { isRead, type OpRec } from "../trace/ops.js";
import { opLabel } from "../situation/describe.js";
import { parseJsonBody } from "../situation/content.js";
import { discoveryRegistry } from "../discover/registry.js";
import { REDACTED, describe, fnv1a, IDEMPOTENT_METHODS, parseUrl, redactSearch, requestSignature, secs, stableStringify, truncate } from "../util.js";
import { blockedResponse, bufferResponse, makeResponse, type Buffered, BUFFER_WAIT_MS } from "./cache.js";

type FetchFn = (input: unknown, init?: Record<string, unknown>) => Promise<Response>;

/** Bodies up to this size are read to compute the request identity. */
export const IDENTITY_BODY_MAX = 64 * 1024;
export const STRING_BODY_MAX = 1024 * 1024;
const IDENTITY_READ_MS = 100;
/** A coalesced request waits at most this long for the identical one's response, then sends itself (less: `host.patience`). */
export const COALESCE_MAX_WAIT_MS = 8000;
const SUMMARY_PARSE_MAX = 16 * 1024;
/** Time the app gets to handle an answer that was held, before something newer reaches it. */
const HANDLE_MS = 10;

/** Per-request tracing headers that do not change what a request means (`semantic`). */
const VOLATILE_HEADERS = new Set([
  "traceparent",
  "tracestate",
  "baggage",
  "sentry-trace",
  "x-request-id",
  "x-correlation-id",
  "request-id",
  "x-amzn-trace-id",
  "x-cloud-trace-context",
  "b3",
  "x-b3-traceid",
  "x-b3-spanid",
  "x-b3-parentspanid",
  "x-b3-sampled",
  "x-b3-flags",
  "x-datadog-trace-id",
  "x-datadog-parent-id",
  "x-datadog-sampling-priority",
  "x-datadog-origin",
  "newrelic",
  "date",
  "x-request-start",
  "x-genclass",
]);

interface BodyInfo {
  /** Identity key of the body ("" = no body). Undefined while `pending`. */
  key?: string;
  pending?: Promise<string>;
  bytes: number;
  /** GraphQL: the size of the variables, without the query's own text, and the operation's name. */
  gql?: { said: number; name: string; asks: boolean };
  replayable: boolean;
  summary: string;
  /** Top-level keys of a JSON object body, lower-cased (idempotency key fields for `retry`). */
  jsonKeys?: string[];
}

function isRequestLike(x: unknown): x is Request {
  return typeof x === "object" && x !== null && typeof (x as Request).url === "string" && typeof (x as Request).method === "string" && typeof (x as Request).clone === "function";
}

function bytesKey(u8: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < u8.length; i++) {
    h ^= u8[i];
    h = Math.imul(h, 0x01000193);
  }
  return "b:" + (h >>> 0).toString(16).padStart(8, "0") + ":" + u8.length;
}

/** Read up to IDENTITY_BODY_MAX bytes of a stream: the bytes, or null when larger (cancelled, nothing kept). */
async function readSmall(stream: ReadableStream<Uint8Array>): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > IDENTITY_BODY_MAX) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * How a `Request` object's body is replayed (retry, hedge): the bytes read for its identity (≤ IDENTITY_BODY_MAX),
 * once they are in hand. The native fetch consumes the app's own Request; GenClass keeps no second clone of it, so
 * a large upload is never buffered twice (bodies over the limit are simply not replayable).
 */
interface ReplaySource {
  bytes: Uint8Array | null;
  meta: ReqMeta | null;
}

/** The Request fields a replay copies (the body comes from the identity bytes; `mode: "navigate"` cannot be set). */
const REPLAY_FIELDS = ["method", "headers", "mode", "credentials", "cache", "redirect", "referrer", "referrerPolicy", "integrity", "keepalive", "signal"] as const;

/**
 * A new Request with the original's URL and fields and `bytes` as its body. Built from the fields, never from the
 * app's Request itself: that one has been consumed by the first send (a used Request cannot seed another in some
 * engines), and constructing from it could disturb it if this ran first. Null when the engine refuses.
 */
export function rebuildRequest(Req: typeof Request, input: Request, bytes: Uint8Array, headers?: Headers): Request | null {
  try {
    const init: Record<string, unknown> = { body: bytes };
    for (const k of REPLAY_FIELDS) {
      const v = k === "headers" && headers ? headers : (input as unknown as Record<string, unknown>)[k];
      if (v === undefined || v === null || (k === "mode" && v === "navigate")) continue;
      init[k] = v;
    }
    return new Req(input.url, init as RequestInit);
  } catch {
    return null;
  }
}

/** What the app passed to fetch(), as it was during the call. */
interface Call {
  input: unknown;
  init?: Record<string, unknown>;
  /** The headers of a Request (its body and the rest of it cannot change). */
  headers?: Map<string, string>;
}

/** The bytes of a buffer or of a view of one (not a copy); null for anything else. */
const bytesOf = (b: unknown): Uint8Array | null =>
  b instanceof ArrayBuffer ? new Uint8Array(b) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null;

/** A copy of a request body the app could change after its call; throws when there is none, or it is not cheap. */
export function copyBody(b: unknown, max: number): unknown {
  if (b === undefined || b === null || typeof b === "string" || (typeof Blob !== "undefined" && b instanceof Blob)) return b;
  if (typeof URLSearchParams !== "undefined" && b instanceof URLSearchParams) return new URLSearchParams(b);
  if (typeof FormData !== "undefined" && b instanceof FormData) {
    const f = new FormData();
    b.forEach((v, k) => f.append(k, v as string)); // files cannot change
    return f;
  }
  const view = bytesOf(b);
  if (!view || view.byteLength > max) throw new Error("not copied");
  return view.slice();
}

/** A copy of the call for a send that comes later, or null: buffers over `max` bytes, streams and unknown bodies. */
function copyCall(input: unknown, init: Record<string, unknown> | undefined, max: number): Call | null {
  try {
    const out: Call = { input };
    if (isRequestLike(input)) headerPairs(input.headers, (out.headers = new Map()));
    else if (typeof input !== "string") out.input = String(input); // a URL object
    if (!init) return out;
    const to: Record<string, unknown> = { ...init };
    for (const k of [...REPLAY_FIELDS, "body", "duplex", "priority"]) if (!(k in to) && init[k] !== undefined) to[k] = init[k]; // inherited
    const h = to.headers as Headers | [string, string][] | Record<string, string> | null | undefined;
    if (Array.isArray(h)) to.headers = h.map((p) => [...p]);
    else if (h) to.headers = typeof (h as Headers).forEach === "function" ? new Headers(h as Headers) : { ...h };
    if ("body" in to) to.body = copyBody(to.body, max);
    out.init = to;
    return out;
  } catch {
    return null;
  }
}

/** The object or list a text holds as JSON; undefined for anything else, or over `max` characters. */
function json(s: string, max = SUMMARY_PARSE_MAX): unknown {
  try {
    return s.length <= max && /^[[{]/.test(s) ? JSON.parse(s) : undefined;
  } catch {
    return undefined;
  }
}

function summarizeText(s: string, redact: NetHost["redact"]): string {
  const v = json(s.trim());
  try {
    // by name, and by value: what a password, card or one-time-code input held is redacted under any key
    if (v) return describe(v, "body", (p, x) => (discoveryRegistry.held?.(x) ? REDACTED : redact()(p, x)), 60);
  } catch {
    /* the app's own redact() */
  }
  return `${s.length} bytes`;
}

/** Top-level keys of a small JSON object text, lower-cased (at most 64), else undefined. Never throws. */
export function jsonObjectKeys(s: string): string[] | undefined {
  const v = json(s.trim());
  if (!v || Array.isArray(v)) return undefined;
  return Object.keys(v)
    .slice(0, 64)
    .map((k) => k.toLowerCase());
}

/**
 * A GraphQL body (undefined for any other): the name of its operation, which does the work of a path, and what it says
 * beyond the query's own text, the size of its variables. All operations of a batch together.
 */
export function graphql(s: string): { said: number; name: string; asks: boolean } | undefined {
  if (!/"(query|persistedQuery)"\s*:/.test(s)) return undefined;
  let said = 0;
  let name = "";
  let asks = true;
  for (const o of [json(s.trim(), 4 * SUMMARY_PARSE_MAX)].flat() as ({ operationName?: unknown; query?: unknown; variables?: unknown; extensions?: { persistedQuery?: unknown } } | undefined)[]) {
    const stored = o?.extensions?.persistedQuery;
    if (!stored && !/^([\s,]|#.*\n)*(query|mutation|subscription|fragment|{)/.test(o?.query as string)) return undefined;
    asks &&= typeof o!.query === "string" && !/(^|[\s,}])mutation\b/.test(o!.query);
    const text = JSON.stringify(o!.variables ?? {});
    if (text.length > 2) said += text.length;
    name += JSON.stringify(o!.operationName || o!.query || stored);
  }
  return name ? { said, name, asks } : undefined;
}

/** `readBlob` false: a Blob is not read, for a caller that would not use the identity its bytes give. */
export function bodyInfo(body: unknown, host: Pick<NetHost, "redact" | "uniqueId">, readBlob = true): BodyInfo {
  if (body === undefined || body === null) return { key: "", bytes: 0, replayable: true, summary: "" };
  if (typeof body === "string") {
    const key = body.length <= 256 ? "s:" + body : body.length <= STRING_BODY_MAX ? `S:${fnv1a(body)}:${body.length}` : host.uniqueId();
    return { key, bytes: body.length, replayable: true, summary: summarizeText(body, host.redact), jsonKeys: jsonObjectKeys(body), gql: graphql(body) };
  }
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    const s = body.toString();
    return { key: "q:" + s, bytes: s.length, replayable: true, summary: redactSearch("?" + s, host.redact(), 60) };
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const parts: string[] = [];
    let bytes = 0;
    let files = false;
    body.forEach((v, k) => {
      if (typeof v === "string") {
        parts.push(JSON.stringify([k, v])); // "a" = "1&b=2" is not a = 1, b = 2
        bytes += v.length;
      } else {
        files = true;
        bytes += (v as Blob).size;
      }
    });
    return { key: files ? host.uniqueId() : "f:" + fnv1a(parts.join()), bytes, replayable: true, summary: `form ${parts.length + (files ? 1 : 0)} fields` };
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    const info: BodyInfo = { bytes: body.size, replayable: true, summary: `${body.size} bytes` };
    if (!readBlob || body.size > IDENTITY_BODY_MAX) info.key = host.uniqueId();
    else info.pending = body.arrayBuffer().then((b) => bytesKey(new Uint8Array(b)));
    return info;
  }
  const u8 = bytesOf(body);
  if (u8) return { key: u8.length <= IDENTITY_BODY_MAX ? bytesKey(u8) : host.uniqueId(), bytes: u8.length, replayable: true, summary: `${u8.length} bytes` };
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) return { key: host.uniqueId(), bytes: 0, replayable: false, summary: "stream" };
  const s = stableStringify(body, 4096);
  return { key: "j:" + fnv1a(s), bytes: s.length, replayable: true, summary: truncate(s, 40) };
}

function headerPairs(h: unknown, out: Map<string, string>): void {
  if (!h) return;
  try {
    if (typeof (h as Headers).forEach === "function" && !Array.isArray(h)) {
      (h as Headers).forEach((v, k) => out.set(k.toLowerCase(), String(v)));
    } else if (Array.isArray(h)) {
      for (const pair of h) if (Array.isArray(pair) && pair.length >= 2) out.set(String(pair[0]).toLowerCase(), String(pair[1]));
    } else if (typeof h === "object") {
      for (const [k, v] of Object.entries(h as Record<string, unknown>)) if (v !== undefined) out.set(k.toLowerCase(), String(v));
    }
  } catch {
    /* exotic headers object */
  }
}

/** The headers of a call, read into `m`: a Request's, then its options'. */
function headersOf(input: unknown, init: Record<string, unknown> | undefined, m = new Map<string, string>()): Map<string, string> {
  if (isRequestLike(input)) headerPairs(input.headers, m);
  if (init && "headers" in init) headerPairs(init.headers, m);
  return m;
}

/** Headers that say something about the request, sorted: not the tracing ids, nor (XHR) names that match `also`. */
export const semantic = (h: Map<string, string>, also?: RegExp): [string, string][] =>
  [...h].filter(([k]) => !VOLATILE_HEADERS.has(k) && !also?.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** Whether a header shows a login (Authorization, x-access-token), by its name. */
const isPass = (k: string): boolean => /auth|jwt|session|token/i.test(k) && !/[cx]srf/i.test(k);
/** One key for all of them; it ends in "!" where one shows a login. */
export const pairsKey = (p: [string, string][]): string => (p.length ? fnv1a(p.map(([k, v]) => `${k}:${v}`).join("\n")) + (p.some(([k]) => isPass(k)) ? "!" : "") : "");

/** Identity part for headers and options: every header except per-request tracing ids, sorted, then the options that are not the default. */
export function headersKey(input: unknown, init: Record<string, unknown> | undefined): string {
  const parts = semantic(headersOf(input, init));
  // the options that change what is asked or what may be read: an anonymous request is not the signed-in one
  for (const [k, dflt] of [["credentials", "same-origin"], ["cache", "default"], ["mode", "cors"], ["redirect", "follow"]] as const) {
    const v = init?.[k] ?? (isRequestLike(input) ? (input as unknown as Record<string, unknown>)[k] : undefined);
    if (v !== undefined && v !== dflt) parts.push([k, String(v)]);
  }
  return pairsKey(parts);
}

/** Lower-cased names of the request's headers (Request object and init.headers). */
export function headerNames(input: unknown, init: Record<string, unknown> | undefined): string[] {
  return [...headersOf(input, init).keys()];
}

export interface ParsedRequest {
  meta: ReqMeta;
  detail: string;
  /** Resolves with the final identity when the body must be read first. */
  pendingIdentity?: Promise<string>;
}

export function parseRequest(
  host: Pick<NetHost, "redact" | "uniqueId" | "baseHref">,
  method: string,
  rawUrl: string,
  b: BodyInfo,
  hdrKey: string,
): ParsedRequest {
  const m = method.toUpperCase();
  const u = parseUrl(rawUrl, host.baseHref());
  const signature = requestSignature(m, u.where);
  const search = redactSearch(u.search, host.redact());
  const detail = search + (b.summary && m !== "GET" && m !== "HEAD" ? ` ${b.summary}` : "");
  const prefix = `${m} ${u.href} ${hdrKey} `;
  const meta: ReqMeta = {
    method: m,
    url: u.href,
    signature,
    identity: b.key !== undefined ? fnv1a(prefix + b.key) : "",
    idempotent: IDEMPOTENT_METHODS.has(m),
    replayable: b.replayable,
    bodyBytes: b.bytes,
    transport: "fetch",
  };
  if (hdrKey.endsWith("!")) meta.pass = hdrKey;
  if (b.jsonKeys?.length) meta.bodyKeys = b.jsonKeys;
  if (b.gql) {
    meta.said = b.gql.said;
    meta.part = fnv1a(signature + b.gql.name);
    meta.asks = b.gql.asks;
  }
  const out: ParsedRequest = { meta, detail };
  if (b.key === undefined && b.pending) out.pendingIdentity = b.pending.then((k) => fnv1a(prefix + k));
  return out;
}

const FAILURE_STATUS = (s: number) => s >= 500 || s === 429 || s === 408;

/** JSON of a buffered response (JSON content type, or a text body that parses as JSON). */
function jsonOfBuffered(b: Buffered | null): unknown {
  if (!b || b.kind !== "body" || !b.body.byteLength) return undefined;
  const ct = b.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
  if (ct && !/json|text\/plain/i.test(ct)) return undefined;
  try {
    return parseJsonBody(new TextDecoder().decode(b.body));
  } catch {
    return undefined;
  }
}
const BODY_METHODS = ["json", "text", "arrayBuffer", "blob", "formData", "bytes"] as const;

/** Make the op ambient when the app's body reads settle. */
export function instrumentResponse(host: NetHost, res: Response, op: OpRec): Response {
  for (const m of BODY_METHODS) {
    const orig = (res as unknown as Record<string, unknown>)[m];
    if (typeof orig !== "function") continue;
    try {
      Object.defineProperty(res, m, {
        configurable: true,
        writable: true,
        // rt.summary().requests: the app reads this answer as JSON; its Content-Type says whether it is (no parsing)
        value: (...args: unknown[]) => (
          m == "json" && !/json/i.test(res.headers?.get?.("content-type") ?? "") && (op.nj = 1),
          (orig as (...a: unknown[]) => Promise<unknown>).apply(res, args).then(
            (v) => {
              host.ctx.stick(op);
              return v;
            },
            (e) => {
              host.ctx.stick(op);
              throw e;
            },
          )
        ),
      });
    } catch {
      /* frozen or exotic response: no propagation */
    }
  }
  const clone = (res as unknown as { clone?: () => Response }).clone;
  if (typeof clone === "function") {
    try {
      Object.defineProperty(res, "clone", { configurable: true, writable: true, value: () => instrumentResponse(host, clone.call(res), op) });
    } catch {
      /* ignore */
    }
  }
  return res;
}

/**
 * An answer that two callers get reaches the second one in a task of its own: what each of them does with it is then
 * told apart by what ran before it (src/trace/context.ts).
 */
export const apart = <T>(host: NetHost, p: Promise<T>): Promise<T> => p.then((v) => new Promise((r) => host.clock.afterTask(() => r(v))));

/** Resolve with `p`, or with `fallback` after `ms` of the host clock (at once when GenClass is turned off). */
export function within<T>(host: NetHost, p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    const cancel = host.later(ms, () => {
      if (!done) {
        done = true;
        resolve(fallback);
      }
    });
    p.then(
      (v) => {
        if (done) return;
        done = true;
        cancel();
        resolve(v);
      },
      () => {
        if (done) return;
        done = true;
        cancel();
        resolve(fallback);
      },
    );
  });
}

export function installFetch(host: NetHost): (() => void) | null {
  const g = host.global;
  const native = g.fetch as FetchFn | undefined;
  if (typeof native !== "function") return null;
  const R = (g.Response ?? (globalThis as Record<string, unknown>).Response) as typeof Response | undefined;
  const nativeFetch: FetchFn = (input, init) => native.call(g, input, init);
  let disabled = false;
  /** Answers the app got so far. */
  let given = 0;

  function wrapped(this: unknown, input: unknown, init?: Record<string, unknown>): Promise<Response> {
    if (disabled) return nativeFetch(input, init);
    let method = "GET";
    let rawUrl = "";
    let body: unknown;
    let bodyKnown = true;
    let keepalive = false;
    try {
      if (isRequestLike(input)) {
        method = input.method;
        rawUrl = input.url;
        keepalive = !!(input as { keepalive?: boolean }).keepalive;
        if (!(init && "body" in init) && method !== "GET" && method !== "HEAD" && input.body !== null) bodyKnown = false; // (undefined: Firefox, which has no Request.body)
      } else rawUrl = typeof input === "string" ? input : String(input);
      if (init?.method) method = String(init.method);
      if (init && "body" in init) {
        body = init.body;
        bodyKnown = true;
      }
      if (init && "keepalive" in init) keepalive = !!init.keepalive;
    } catch {
      return nativeFetch(input, init);
    }
    // headers given as an iterator (map.entries(), a generator) can be read once: read here, and passed on as a list
    const once = init?.headers as Iterable<[string, string]> | undefined;
    if (typeof (once as { next?: unknown } | undefined)?.next === "function") {
      try {
        init = Object.create(init!, { headers: { value: [...once!], enumerable: true } }) as Record<string, unknown>;
      } catch (e) {
        return Promise.reject(e);
      }
    }
    // requests.ignore / crossOrigin "ignore": pass-through before anything else (no op, no added microtask)
    let scope: OpScope | undefined;
    if (host.scopeOf) {
      let abs = rawUrl;
      try {
        abs = new URL(rawUrl, host.baseHref() ?? "http://localhost/").href;
      } catch {
        /* keep raw */
      }
      const hm = new Map<string, string>();
      try {
        headersOf(input, init, hm);
      } catch {
        /* ignore */
      }
      const sc = host.scopeOf({ url: abs, method: method.toUpperCase(), channel: "fetch", headers: Object.fromEntries(hm) });
      if (sc === "ignore") return nativeFetch(input, init);
      scope = sc;
    }
    let parsed: ParsedRequest;
    let fresh = false;
    const replay: ReplaySource = { bytes: null, meta: null };
    try {
      let b: BodyInfo;
      if (bodyKnown) b = bodyInfo(body, host);
      else {
        // A Request with a body: one clone, read for the identity (≤ IDENTITY_BODY_MAX); those bytes also serve
        // replays. No clone at all when the body is known to be larger: the native fetch then streams the app's
        // Request alone, and the request is not replayable.
        const req = input as Request;
        const len = Number(req.headers.get("content-length") ?? "NaN");
        b = { bytes: Number.isFinite(len) ? len : 0, replayable: false, summary: Number.isFinite(len) ? `${len} bytes` : "body" };
        let stream: ReadableStream<Uint8Array> | null | undefined = null;
        if (!(Number.isFinite(len) && len > IDENTITY_BODY_MAX)) {
          try {
            stream = req.clone().body as ReadableStream<Uint8Array> | null | undefined;
          } catch {
            stream = null;
          }
        }
        if (stream && typeof stream.getReader === "function") {
          const uid = host.uniqueId();
          b.pending = readSmall(stream).then(
            (bytes) => {
              if (!bytes) return uid;
              replay.bytes = bytes;
              if (replay.meta) replay.meta.replayable = true; // retry / hedge become possible from here on
              return bytesKey(bytes);
            },
            () => uid,
          );
        } else b.key = host.uniqueId();
      }
      parsed = parseRequest(host, method, rawUrl, b, headersKey(input, init));
      replay.meta = parsed.meta;
      if (replay.bytes) parsed.meta.replayable = true;
      const names = headerNames(input, init);
      if (names.length) parsed.meta.headers = names;
      if (init?.signal) parsed.meta.signal = true;
      fresh = /^(no-|reload)/.test(String(init?.cache ?? (input as Request).cache));
    } catch {
      return nativeFetch(input, init);
    }
    const req = parsed.meta;
    const op = host.startOp("fetch", req.signature, { detail: parsed.detail, method: req.method, url: req.url, part: req.part, pass: req.pass, asks: req.asks, ...(req.identity ? { identity: req.identity } : {}), ...(scope ? { scope } : {}) });
    op.fresh = fresh;
    return runRequest(op, parsed, input, init, replay, !keepalive);
  }

  /**
   * What a send after the app's call passes to the native fetch as its input, built only when that send happens: the
   * app's own Request with the headers it had then, or for a second send (retry, hedge) of one with a body, a Request
   * rebuilt with the bytes read for its identity.
   */
  function laterInput(call: Call, replay: ReplaySource, second: boolean): unknown {
    const { input, headers } = call;
    if (!headers || !isRequestLike(input)) return input;
    const Req = (g.Request ?? (globalThis as Record<string, unknown>).Request) as typeof Request | undefined;
    if (second && replay.bytes) return (Req && rebuildRequest(Req, input, replay.bytes, new Headers([...headers]))) || input;
    const now = new Map<string, string>();
    headerPairs(input.headers, now);
    return Req && JSON.stringify([...now]) !== JSON.stringify([...headers]) ? new Req(input, { headers: [...headers] }) : input;
  }

  function runRequest(op: OpRec, parsed: ParsedRequest, input: unknown, init: Record<string, unknown> | undefined, replay: ReplaySource, gateRequest: boolean): Promise<Response> {
    const req = parsed.meta;
    return new Promise<Response>((resolve, reject) => {
      // (`signal: null` takes the Request's own signal off the call)
      const signal = (init?.signal !== undefined ? init.signal : isRequestLike(input) ? input.signal : undefined) as AbortSignal | null | undefined;
      let answered = false;
      let sent = false;
      let cancelStall: () => void = () => undefined;
      // Whatever is sent once this call returned is what the app passed to it. Without a copy the request is neither held
      // nor sent again (in observe nothing is: a buffer is not copied for that).
      const may = host.mayHold?.(op) !== false;
      const own = host.gated(op) ? copyCall(input, init, may ? STRING_BODY_MAX : 0) : null;
      if (may && !own) req.replayable = false;
      const headers = () => (own ? headersOf(null, own.init, new Map(own.headers)) : headersOf(input, init));
      /** Who hears that a repeat did not end well (src/reflex/writes.ts). */
      let tell: ((o: Outcome) => void) | undefined;
      let inCall = true;
      const onAbort = () => {
        if (answered) return;
        if (!sent) host.endOp(op, "aborted", { code: "aborted" });
        answer(null, signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
      };
      let heard = onAbort; // what listens to the app's signal now: never left on it once the app has its answer
      const listen = () => signal?.addEventListener?.("abort", (heard = onAbort), { once: true } as AddEventListenerOptions);
      const unlisten = () => signal?.removeEventListener?.("abort", heard);
      const answer = (res: Response | null, err?: unknown) => {
        if (answered) return;
        answered = true;
        given++;
        unlisten();
        cancelStall();
        host.heard?.(op, res ? res.status : op.code);
        host.ctx.stick(op);
        if (res) resolve(instrumentResponse(host, res, op));
        else reject(err);
      };
      if (signal?.aborted) {
        host.endOp(op, "aborted", { code: "aborted" });
        answer(null, signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
        return;
      }
      listen();

      /**
       * `end` tells the runtime that something is about to reach the app: older answers it still holds go first then
       * (src/reflex/late.ts), and the app gets a moment to handle them before `next`.
       */
      const inOrder = (end: () => void, next: () => void): void => {
        const n = given;
        end();
        if (given === n) next();
        else host.clock.setTimeout(next, HANDLE_MS);
      };

      let sentOnce = false; // a second send (retry) of a Request with a body needs its bytes
      const sentOps = new WeakSet<OpRec>();
      let before: { res: Response | null; err: unknown } | undefined; // the failure a write was sent again for
      let repeat: AbortController | undefined; // breaks off a repeat that takes too long (src/reflex/writes.ts)
      const send = (sendOp: OpRec, primary: boolean): void => {
        if (sentOps.has(sendOp)) return; // never send the same attempt twice
        sentOps.add(sendOp);
        if (primary) {
          sent = true;
          unlisten(); // from here on the native fetch handles the app's signal
        }
        let p: Promise<Response>;
        try {
          const second = sentOnce;
          sentOnce = true;
          p = inCall || !own ? nativeFetch(input, init) : nativeFetch(laterInput(own, replay, second), repeat ? { ...own.init, signal: repeat.signal } : own.init);
        } catch (e) {
          p = Promise.reject(e);
        }
        let settleBody: (b: Buffered | null) => void = () => undefined;
        const bodyP = new Promise<Buffered | null>((r) => (settleBody = r));
        let buf: Buffered | null | undefined;
        const resolveBody = (b: Buffered | null) => settleBody((buf = b));
        const tracked = R && req.identity ? host.cache.track(req.identity, sendOp, bodyP, undefined, () => replay.bytes ?? (own?.init ?? init)?.body, !!signal) : null;
        // the parsed JSON body, from the buffered clone (the app's own body is never read)
        const json = tracked ? () => bodyP.then((b) => jsonOfBuffered(b)) : undefined;
        if (primary && host.gated(op)) cancelStall = host.watchStall(op, req, () => stallController());
        p.then(
          (res) => {
            const failed = FAILURE_STATUS(res.status);
            // buffer a clone for coalescing / the GET cache before anyone reads the body
            if (tracked) {
              tracked.settledAt = host.clock.now();
              bufferResponse(res, host.clock, tracked.renews ? 3 * BUFFER_WAIT_MS : undefined).then((b) => {
                if (b && b.kind === "body" && !failed && res.ok && req.method === "GET") host.cache.put(req.identity, b);
                resolveBody(failed ? null : b);
              });
            }
            const ended = () => {
              if (!primary) return; // hedges answer through their own path
              tell?.({ status: res.status, after: res.headers.get("retry-after") });
              if (tell && res.status >= 400) return;
              // "changed meanwhile" or "gone already" can be the work of the first copy: the app hears what became of that
              if (before && !answered && (res.status === 412 || (req.method === "DELETE" && (res.status === 404 || res.status === 410)))) {
                host.emit("retry.first", { status: res.status }, sendOp);
                return answer(before.res, before.err);
              }
              if (failed && host.gated(op) && !answered) {
                host.writes?.()?.failed(sendOp, res);
                failureGate(sendOp, res, null, { kind: "http", status: res.status, statusText: res.statusText, after: res.headers.get("retry-after"), durMs: (sendOp.end ?? host.clock.now()) - sendOp.start });
              } else if (!failed && host.gated(sendOp) && !answered) {
                if (json && req.method !== "GET" && req.method !== "HEAD" && res.ok) host.noteResponse?.({ op: sendOp, req, status: res.status, body: json });
                // the delivery gate: delaying a response is only extra latency (any correct app tolerates it)
                host.deliver({ op: sendOp, req, status: res.status, ...(json ? { body: json } : {}), ...(signal ? { abortable: true } : {}), ...lateHandle(sendOp, res, () => buf) }, () => answer(res));
                // held: an app that gives the request up meanwhile hears it at once, as from the native fetch
                // (a timeout that only the hold let run out does not turn an answer that was there in time into an error)
                if (!answered) {
                  heard = () => {
                    if (R && buf?.kind === "body" && (signal!.reason as { name?: string } | undefined)?.name === "TimeoutError") return answer(makeResponse(R, buf, "held"));
                    onAbort();
                    sendOp.onAbandon?.();
                  };
                  signal?.addEventListener?.("abort", heard, { once: true } as AddEventListenerOptions);
                }
              } else answer(res);
            };
            inOrder(() => host.endOp(sendOp, failed ? "error" : "ok", { code: res.status, ...(failed ? { errorText: `HTTP ${res.status}`, failure: true } : {}) }), ended);
          },
          (err: unknown) => {
            resolveBody(null);
            if (tracked) tracked.settledAt = host.clock.now();
            const name = (err as { name?: string })?.name;
            const reason = signal?.reason as { name?: string } | undefined;
            const timeout = name === "TimeoutError" || (signal?.aborted && reason?.name === "TimeoutError");
            if (!timeout && (name === "AbortError" || signal?.aborted)) {
              host.endOp(sendOp, "aborted", { code: "aborted" });
              if (primary) answer(null, err);
              tell?.({ status: 0 });
              return;
            }
            const msg = (err as { message?: string })?.message ?? String(err);
            inOrder(
              () => host.endOp(sendOp, "error", { code: timeout ? "timeout" : "network", errorText: msg, failure: true }),
              () => {
                if (!primary) return;
                if (tell) tell({ status: 0 });
                else if (host.gated(op) && !answered) failureGate(sendOp, null, err, { kind: timeout ? "timeout" : "network", message: msg, durMs: (sendOp.end ?? host.clock.now()) - sendOp.start });
                else answer(null, err);
              },
            );
          },
        );
      };

      // ------------------------------------------------------------------ overlapped answers (src/reflex/late.ts)
      const lateHandle = (o: OpRec, res: Response, buf: () => Buffered | null | undefined): Partial<LateHandle> => {
        if (!R || req.method !== "GET") return {};
        const type = (res.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
        // binary bodies, parts of a file, event streams and empty answers say nothing about the page and never stand in
        // for another
        const whole = res.status !== 206 && /^$|^text\/(?!event-stream)|json|xml/.test(type);
        const usable = (b: Buffered | null | undefined) => (!b || (whole && b.kind === "body" && b.body.byteLength) ? b : null);
        const h: LateHandle = {
          op: o,
          req,
          status: res.status,
          type,
          text: () => {
            const v = usable(buf());
            return v?.kind === "body" ? new TextDecoder().decode(v.body) : undefined;
          },
          buffered: () => usable(buf()),
          gone: () => answered,
        };
        if (whole && type)
          h.swap = (b) => {
            if (answered || b.kind !== "body") return false;
            answer(makeResponse(R, b, "newer"));
            res.body?.cancel().catch(() => undefined); // nobody reads it: do not keep its connection
            return true;
          };
        return h;
      };

      // ------------------------------------------------------------------ failure gate (deliver/retry/serve_cached)
      const failureGate = (failedOp: OpRec, res: Response | null, err: unknown, failure: FailureInfo) => {
        let handled = false;
        const first = () => (res ? answer(res) : answer(null, err));
        const deliver = () => {
          if (handled || answered) return;
          handled = true;
          first();
        };
        const again = (): OpRec => {
          op = host.startOp("fetch", req.signature, {
            detail: failedOp.detail ?? "",
            ...(req.identity ? { identity: req.identity } : {}),
            method: req.method,
            url: req.url,
            part: req.part,
            pass: req.pass,
            attempt: op.attempt + 1,
            cause: failedOp,
          });
          if (!isRead(req.method)) before ??= { res, err };
          send(op, true);
          return op;
        };
        // sent while nothing could be held, and so not copied: the app may have filled its buffer anew by now
        if (!own && host.mayHold?.(failedOp) !== false) req.replayable = false;
        const write = isRead(req.method) ? undefined : host.writes?.()?.look(failedOp, req, failure);
        const ctl: Controller = {
          passive: deliver,
          proceeded: () => handled || answered,
          run: (action): ActionEffect | Promise<ActionEffect> => {
            if (handled || answered) throw new Error("already delivered");
            if (write && action !== "serve_cached") {
              repeat = new AbortController();
              const stop = () => repeat!.abort(signal?.reason);
              // (the app gives up, or its time limit runs out: it hears so at once, also while a repeat is on its way)
              const gaveUp = () => (onAbort(), stop());
              signal?.addEventListener?.("abort", gaveUp);
              const over = () => signal?.removeEventListener?.("abort", gaveUp);
              return write.run(action, {
                gone: () => answered,
                send: () =>
                  new Promise((r) => {
                    tell = r;
                    again();
                  }),
                stop,
                give: first,
              }).finally(over);
            }
            if (action === "retry") {
              if (!req.replayable || !own) throw new Error("the request body cannot be replayed");
              handled = true;
              const backoff = host.writes?.()?.pause(failure, failedOp.attempt) ?? Math.min(200 * 2 ** (failedOp.attempt - 1), 5000);
              // an app that gives the request up during the pause hears it at once, as from the native fetch
              listen();
              return new Promise<ActionEffect>((resolveEff) => {
                host.later(backoff, (off) => {
                  if (answered) return resolveEff({ changed: `Did not retry ${opLabel(failedOp)}: too late.` });
                  if (off) {
                    first();
                    return resolveEff({ changed: `Did not retry ${opLabel(failedOp)}: GenClass was turned off.` });
                  }
                  // the app wrote there again meanwhile: the old body would undo that
                  if (!isRead(req.method) && host.overwritten?.(failedOp)) {
                    first();
                    return resolveEff({ changed: `Did not retry ${opLabel(failedOp)}: the app sent a newer write.` });
                  }
                  // the retry goes through the failure gate again (the model may retry once more or deliver)
                  const retryOp = again();
                  resolveEff({ changed: `Retried ${opLabel(failedOp)} after ${secs(backoff)} as attempt ${retryOp.attempt} (#${retryOp.id}); the app will receive that attempt's result.` });
                });
              });
            }
            if (action === "serve_cached") {
              const b = host.cache.get(req.identity, op);
              if (!b || !R) throw new Error("no cached response");
              const out = makeResponse(R, b, "cached");
              handled = true;
              answer(out);
              return { changed: `Replaced the failed response of ${opLabel(failedOp)} with the cached ${b.status} response from ${secs(host.clock.now() - b.t)} ago (x-genclass: cached).` };
            }
            throw new Error(`unsupported action ${action}`);
          },
        };
        host.trigger({ trigger: "failure", op: failedOp, req, failure, ...write?.spec }, ctl, { hold: true, priority: 2 });
      };

      // ------------------------------------------------------------------ stall (wait/hedge/serve_cached)
      const stallController = (): Controller => ({
        passive: () => undefined,
        run: (action): ActionEffect | Promise<ActionEffect> => {
          if (answered) throw new Error("already delivered");
          if (action === "serve_cached") {
            const b = host.cache.get(req.identity, op);
            if (!b || !R) throw new Error("no cached response");
            const out = makeResponse(R, b, "cached");
            inOrder(() => host.emit("stall.answered", {}, op), () => answer(out));
            return { changed: `Answered ${opLabel(op)} with the cached ${b.status} response from ${secs(host.clock.now() - b.t)} ago instead of waiting (x-genclass: cached); the original request continues in the background.` };
          }
          if (action === "hedge") {
            if (!req.replayable || !req.idempotent || !own) throw new Error("not hedgeable");
            const hedgeOp = host.startOp("fetch", req.signature, { detail: `${op.detail ?? ""} (hedge)`.trim(), ...(req.identity ? { identity: req.identity } : {}), method: req.method, url: req.url, part: req.part, pass: req.pass, attempt: op.attempt, cause: op });
            let hp: Promise<Response>;
            try {
              // with "default" the browser keeps it waiting for the first one, the only request that may write its cache
              hp = nativeFetch(laterInput(own, replay, true), { ...own.init, cache: own.init?.cache ?? "reload" });
            } catch (e) {
              hp = Promise.reject(e);
            }
            return hp.then(
              (res) => {
                const failed = FAILURE_STATUS(res.status);
                host.endOp(hedgeOp, failed ? "error" : "ok", { code: res.status, ...(failed ? { errorText: `HTTP ${res.status}`, failure: true } : {}) });
                if (res.status < 400 && !answered) {
                  inOrder(() => host.emit("stall.answered", {}, op), () => answer(res));
                  return { changed: `Sent a second identical request #${hedgeOp.id} for ${opLabel(op)}; it answered first (${res.status}) and the app received it.` };
                }
                return { changed: `Sent a second identical request #${hedgeOp.id} for ${opLabel(op)}; the original answered first.` };
              },
              (e: unknown) => {
                host.endOp(hedgeOp, "error", { code: "network", errorText: String((e as Error)?.message ?? e), failure: true });
                return { changed: `Sent a second identical request #${hedgeOp.id} for ${opLabel(op)}; it failed, so the app keeps waiting for the original.` };
              },
            );
          }
          throw new Error(`unsupported action ${action}`);
        },
      });

      // ------------------------------------------------------------------ request gate
      const sendNow = () => {
        if (!answered && !sent && !signal?.aborted) send(op, true);
      };
      const reqCtl: Controller = {
        // the request goes out unless it already went out or was answered (also after a failed action)
        passive: sendNow,
        proceeded: () => sent || answered,
        // superseded: the app aborted it before it was sent
        stale: () => !sent && !!signal?.aborted,
        run: (action): ActionEffect | Promise<ActionEffect> => {
          if (answered || sent) throw new Error("the request was already sent");
          if (action === "block") {
            if (!R) throw new Error("no Response constructor");
            const out = blockedResponse(R);
            inOrder(() => host.endOp(op, "blocked", { code: 503, synthetic: true }), () => answer(out));
            return { changed: `Did not send ${opLabel(op)}; answered 503 (x-genclass: blocked).` };
          }
          if (action === "serve_cached") {
            const b = host.cache.get(req.identity, op);
            if (!b || !R) throw new Error("no cached response");
            const out = makeResponse(R, b, "cached");
            inOrder(() => host.endOp(op, "ok", { code: b.status, synthetic: true }), () => answer(out));
            return { changed: `Did not send ${opLabel(op)}; answered with the cached ${b.status} response from ${secs(host.clock.now() - b.t)} ago (x-genclass: cached).` };
          }
          if (action === "delay") {
            const streak = host.failureStreak(req.signature);
            const ms = Math.min(250 * 2 ** streak, 8000);
            return new Promise<ActionEffect>((resolveEff) => {
              host.later(ms, () => {
                sendNow();
                resolveEff({ changed: `Delayed ${opLabel(op)} by ${secs(ms)} before sending it.` });
              });
            });
          }
          if (action === "coalesce") {
            const shared = req.identity ? host.cache.shareable(req.identity, op.id, host.clock.now()) : undefined;
            if (!shared || !R) throw new Error("no identical request to share");
            const other = shared.op;
            return apart(host, within(host, shared.body, host.patience(req, other), null)).then((b) => {
              if (answered) throw new Error(`the app gave up ${opLabel(op)}`); // (no repair)
              let out: Response | null = null;
              if (b && host.cache.does(shared, b)) {
                try {
                  out = makeResponse(R, b, "coalesced");
                } catch {
                  out = null;
                }
              }
              if (!out || !b) {
                sendNow();
                throw new Error(`could not share the response of #${other.id}`);
              }
              const shown = out;
              host.cache.join(op, shared);
              inOrder(() => host.endOp(op, "ok", { code: b.status, synthetic: true }), () => answer(shown));
              return { changed: `Did not send ${opLabel(op)}; reused the ${b.status} response of the identical request #${other.id}${b.kind === "body" ? " (x-genclass: coalesced)" : ""}.` };
            });
          }
          throw new Error(`unsupported action ${action}`);
        },
      };
      /** `waited`: the request already waited for its body to be read; that time counts against the hold budget. */
      const gate = (waited = false) => {
        if (answered) return;
        // a failed write that is just being sent again goes first (src/reflex/writes.ts)
        const turn = host.gated(op) ? host.writes?.()?.start({ op, req, headers, body: () => replay.bytes ?? (own?.init ?? init)?.body, now: !gateRequest || !may || !own || sent }) : undefined;
        if (!gateRequest || !host.gated(op)) {
          sendNow();
          return;
        }
        const ask = () => host.trigger({ trigger: "request", op, req }, reqCtl, { hold: !!own, priority: 2, ...(waited ? { heldSince: op.start } : {}) });
        if (turn) void turn.then(() => answered || ask()).catch(sendNow); // (given up meanwhile, there is nothing to ask about)
        else ask();
      };
      if (parsed.pendingIdentity && gateRequest && may && own) {
        // the identity needs the body: read it first (bounded, also by the hold budget), then decide
        within(host, parsed.pendingIdentity, Math.min(IDENTITY_READ_MS, host.holdBudgetMs?.() ?? IDENTITY_READ_MS), "").then((id) => {
          host.setIdentity(op, req, id || host.uniqueId());
          gate(true);
        });
      } else if (parsed.pendingIdentity && gateRequest) {
        // it can never be held (observe mode, a protected or cross-origin request, no ready model): it goes out now,
        // exactly as without GenClass; the decision (detection only) follows once the identity is known
        sendNow();
        within(host, parsed.pendingIdentity, IDENTITY_READ_MS, "").then((id) => {
          host.setIdentity(op, req, id || host.uniqueId());
          gate();
        });
      } else {
        if (parsed.pendingIdentity) {
          host.setIdentity(op, req, host.uniqueId());
          parsed.pendingIdentity.then((id) => host.setIdentity(op, req, id), () => undefined);
        }
        gate();
      }
      inCall = false;
    });
  }

  const wrappedFetch = wrapped as unknown as FetchFn & { __genclass?: boolean };
  wrappedFetch.__genclass = true;
  g.fetch = wrappedFetch;
  return () => {
    disabled = true; // pass-through if another library wrapped fetch after us
    if (g.fetch === wrappedFetch) g.fetch = native;
  };
}
