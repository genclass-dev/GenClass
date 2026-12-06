// A Sentry SDK's envelope, every item of it, as the platform's records (owner request, 2026-12-05;
// docs/platform/PROTOCOL.md section 6; docs/platform/STATUS.md records the rules this widens).
//
// The collector's Sentry route is to read an envelope's bytes with readItems, map them with sentryToBatch and hand the
// batch to the platform's stores (not wired yet: collector.ts still calls src/sentry.ts only); sentry-tee.ts may pass
// the same bytes on to the app's own Sentry project. src/sentry.ts keeps its own reader (parseEnvelope: errors only,
// for the dashboard's Errors) and is not changed; its limits are reused here.
//
// Framing (develop.sentry.dev/sdk/foundations/envelopes/, and Relay's envelope parser):
// - A header line that is a JSON object (`{}` too), then items: a header line that is a JSON object with a string
//   `type`, then a payload of exactly `length` bytes when the item header gives a length (the next byte must be a
//   line break or the end), else up to the next line break or the end. The line break after the last item is
//   optional, and an envelope with no items is valid. sentry-javascript writes JSON payloads with no `length` and no
//   final line break; sentry-python writes `length` for every item and a line break after every payload. Both read
//   the same.
// - An envelope that breaks these rules is not read at all (null), as Relay rejects it: a first line that is not a
//   JSON object, an item header that is not one or has no string `type`, a `length` that is not a whole number of
//   bytes or runs past the end, a byte other than a line break after a payload of that length. Empty lines before an
//   item header are passed over (Relay's JSON reader skips them too).
// - At most SENTRY_MAX_ITEMS items are read (`truncated` says that more followed); a header line is at most
//   SENTRY_MAX_HEADER bytes; a payload is parsed only when it is at most SENTRY_MAX_EVENT bytes. Payloads are views of
//   the body, never copies. Item types this file does not read are kept as raw bytes for the caller to pass over.
//
// Mapping (sentryToBatch). Every item an SDK sends for errors, traces, logs, metrics, check-ins and sessions becomes
// raw records that go through model.ts addRecords, which alone decides what is kept of them and counts what it drops.
// - event: one error. The last exception of the chain (the one the app ended with) gives the type, the message,
//   whether it was handled and its frames (function, filename or else module, lineno, colno, in_app). A message event
//   is type "Message". An event that names no level is "error", as Relay sets it. The route is the event's transaction
//   when that is a path (a method in front is left out), else its request's address (model.ts keeps the path only).
//   Trace and span ids from contexts.trace; the fingerprint unless it is only "{{ default }}" (or "{{default}}");
//   debug ids from debug_meta's "sourcemap" images, those of the error's frames first; breadcrumbs as the model's
//   kinds (below), each with how long before the event it happened. Breadcrumbs more than an hour before the event
//   are left out. Every event counts as the first of its kind (`first`), so one event is one affected session.
// - transaction: a root span from contexts.trace and the transaction's name, and one span per child; page-speed
//   measurements (lcp, fcp, cls, ttfb, inp) become vitals on the transaction's route. A span's kind: `<x>.server`
//   server, `<x>.client` client, pageload and navigation browser, queue.publish/submit producer, queue.process/task
//   consumer, else internal. Its op is the op's first part (http, db, pageload, resource...). Its status is "error"
//   for every Sentry status but ok, cancelled, unknown and unset. Attributes are the OpenTelemetry names Sentry uses in
//   a span's data (model.ts OTEL_ATTRS, nothing else is looked up), and for an HTTP span its method and address from
//   the description when the data has none; a database span's statement is its description when the data has none.
//   A name that is an address or a path is kept as a route (model.ts cleanRoute), so an id in it is not kept; a cache
//   span is named by its op, never by its keys.
// - span: the span v2 container ({ items: [...] }, typed attributes) and the older single span, mapped the same way;
//   web-vital attributes (`browser.web_vital.<name>.value`) become vitals. Sentry 11 sends LCP, CLS and INP as spans
//   of their own, in envelopes after the page load's, that name no page: such a vital carries its trace id and the
//   vitals store gives it the route of that trace (perf.ts routeVitals). A page load or navigation segment whose name
//   is a word ("Pageload") is named by its page.
// - session: its outcome (crashed and abnormal as they are; unhandled and errored as errored; ok and exited as ok, or
//   errored when it had errors) with its id (`sid`): the collector keeps a digest of the id and counts the session
//   once, on its first record's release and day, then moves it only to a worse outcome (releases.ts "Sessions with an
//   id"). Without an id: counted once at its start (`init`), and an update after that counts only an outcome that is
//   not ok, as a move from ok (model.ts PSession.update).
// - sessions (aggregates): their counts as they are, exited as ok and unhandled as errored, added up per outcome and
//   UTC day of the item.
// - check_in: slug, status, id, duration (seconds to milliseconds) and monitor_config (schedule as crontab or interval,
//   a year as 12 months; checkin_margin, max_runtime, timezone).
// - log and trace_metric containers, and the older statsd text: log lines and metric points; typed attributes are
//   unwrapped. Sets (statsd `s`) have no record kind and are dropped.
// - Never read: client reports, replays, profiles, attachments, feedback, user reports and types this file does not
//   know. They are counted in `skipped` by type (unknown types as "unknown") and their payloads are not parsed.
//
// Never handed to the cleaners, whatever the SDK sent: a frame's abs_path, vars and source lines; the user; the
// request's headers, cookies, query_string and body (an address is handed on whole, query included, and model.ts
// keeps its path only); tags (but the few page-speed ones named in vitalsOf and `http.status_code`) and extra data;
// the server's name; the installed modules; a breadcrumb's message and data (but a click's or an input's selector, a
// request's method, address and status, a navigation's target and a console line's level); and of log and metric
// attributes Sentry's own (`sentry.*`) and those that name the user, the client, a header, a cookie, an address, the
// machine or a secret (PRIVATE_KEY).
//
// Bounded work, whatever the envelope holds: one pass over the body to frame it; each payload parsed at most once and
// only up to SENTRY_MAX_EVENT bytes (the body itself is at most SENTRY_MAX_DECODED); of each record kind at most twice
// its LIMITS are mapped per envelope, and none once the batch has its LIMITS (the rest is only counted); every list
// read is cut first (frames FRAMES_MAX, breadcrumbs CRUMBS_MAX, exceptions 20, debug images 500, aggregates 100,
// attributes 200 per record, a statsd line 4,096 characters and 32 values); every pattern here is anchored with
// bounded repeats, on text cut to 2,000 characters.
//
// Pure: no clock but `now`, no storage (so no retention sweep: nothing is kept here), no network. It never throws.

import { SENTRY_MAX_EVENT, SENTRY_MAX_HEADER, SENTRY_MAX_ITEMS } from "../sentry.js";
import { ADDRESS_ATTRS, addRecords, cleanLevel, cleanRoute, CRUMBS_MAX, emptyBatch, FRAMES_MAX, LIMITS, obj, OTEL_ATTRS, type PBatch } from "./model.js";

type Obj = Record<string, unknown>;
type Kind = keyof typeof LIMITS;

/** One item of an envelope: its type, its whole header, and its payload's bytes (a view of the body). */
export interface SentryItem {
  type: string;
  headers: Obj;
  payload: Uint8Array;
}

/** An envelope as readItems frames it. `truncated`: items followed past SENTRY_MAX_ITEMS and were not read. */
export interface SentryEnvelope {
  header: Obj;
  items: SentryItem[];
  truncated: boolean;
}

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A non-empty string cut to `max` characters before any pattern reads it. */
const str = (v: unknown, max = 2000): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);
const decoder = new TextDecoder();

// --------------------------------------------------------------------------------------------- framing

/**
 * The items of an envelope's bytes (decoded already: see src/sentry.ts inflate), framed as the file header says.
 * null when the bytes are not an envelope (an empty body included).
 */
export function readItems(bytes: Uint8Array): SentryEnvelope | null {
  // the end of the line that starts at `from`: the next line break, or the end; -1 when it is longer than a header may be
  const lineEnd = (from: number): number => {
    const window = bytes.subarray(from, Math.min(bytes.length, from + SENTRY_MAX_HEADER + 1));
    const i = window.indexOf(10);
    if (i >= 0) return from + i;
    return window.length <= SENTRY_MAX_HEADER ? bytes.length : -1;
  };
  const json = (a: number, b: number): Obj | null => {
    try {
      const v: unknown = JSON.parse(decoder.decode(bytes.subarray(a, b)));
      return isObj(v) ? v : null;
    } catch {
      return null;
    }
  };
  const end = lineEnd(0);
  if (end < 0) return null;
  const header = json(0, end);
  if (!header) return null;
  const items: SentryItem[] = [];
  let pos = end + 1;
  while (pos < bytes.length) {
    if (bytes[pos] === 10) {
      pos++;
      continue;
    }
    if (items.length >= SENTRY_MAX_ITEMS) return { header, items, truncated: true };
    const headEnd = lineEnd(pos);
    if (headEnd < 0) return null;
    const headers = json(pos, headEnd);
    if (!headers || typeof headers.type !== "string") return null;
    const start = Math.min(headEnd + 1, bytes.length);
    let stop: number;
    const len = headers.length;
    if (len === undefined || len === null) {
      const i = bytes.indexOf(10, start);
      stop = i < 0 ? bytes.length : i;
    } else {
      if (typeof len !== "number" || !Number.isInteger(len) || len < 0) return null;
      stop = start + len;
      if (stop > bytes.length || (stop < bytes.length && bytes[stop] !== 10)) return null;
    }
    items.push({ type: headers.type, headers, payload: bytes.subarray(start, stop) });
    pos = stop + 1;
  }
  return { header, items, truncated: false };
}

/** A payload as a JSON object, or null (too large to parse, not JSON, not an object). */
function parse(bytes: Uint8Array): Obj | null {
  if (bytes.byteLength > SENTRY_MAX_EVENT) return null;
  try {
    const v: unknown = JSON.parse(decoder.decode(bytes));
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------------------------- small readers

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?$/;

/** A Sentry time (Unix seconds as a number, or RFC 3339 text; text with no zone is UTC) as epoch milliseconds. */
function msOf(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 && v < 1e11 ? v * 1000 : undefined;
  if (typeof v !== "string" || v.length > 40) return undefined;
  const m = RFC3339.exec(v.trim());
  if (!m) return undefined;
  const n = (i: number): number => Number(m[i] ?? 0);
  let t = Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6)) + (m[7] ? Math.round(Number(`0.${m[7]}`) * 1000) : 0);
  if (m[8]) t -= (m[8] === "-" ? -1 : 1) * (n(9) * 60 + n(10)) * 60_000;
  return Number.isFinite(t) ? t : undefined;
}

/** An id as SDKs write it (32 hex, also with dashes), lower case without dashes; null for anything else. */
const idOf = (v: unknown): string | null => {
  const s = typeof v === "string" && v.length <= 40 ? v.replace(/-/g, "").toLowerCase() : "";
  return /^[0-9a-f]{32}$/.test(s) ? s : null;
};

/** An SDK's name and version as one word: "sentry.python/2.19.0". */
const sdkOf = (v: unknown): string | undefined => {
  const s = obj(v);
  const name = str(s.name, 100);
  const version = str(s.version, 40);
  return name ? (version ? `${name}/${version}` : name) : undefined;
};

/** An event's tags, which SDKs send as an object or as a list of pairs; only the first 100 are looked at. */
function tagsOf(v: unknown): Obj {
  if (!Array.isArray(v)) return obj(v);
  const out: Obj = {};
  for (const p of v.slice(0, 100)) if (Array.isArray(p) && typeof p[0] === "string" && p[0] !== "__proto__") out[p[0]] = p[1];
  return out;
}

/** Typed attributes ({ key: { type, value } }) as plain values; a plain value is taken as it is. The first 200. */
function attrsOf(v: unknown): Obj {
  const src = obj(v);
  const out: Obj = {};
  let n = 0;
  for (const k in src) {
    if (n++ >= 200) break;
    if (k === "__proto__") continue;
    const a = src[k];
    out[k] = isObj(a) && "value" in a ? a.value : a;
  }
  return out;
}

/**
 * Attribute names of a log line or a metric that are never kept: Sentry's own, a user's identity, the client, headers,
 * cookies and bodies, an address (a peer's or a socket's too, as OpenTelemetry names them), the machine, and settings
 * whose name says they are secret.
 */
const PRIVATE_KEY =
  /^(?:sentry|user|user_agent|enduser|client|session|host|os|browser|device|process|thread|cookie)[._]|^(?:server\.address|url\.full|url\.query|network\.(?:peer|local)\.|net\.(?:peer|host|sock)\.|http\.(?:request|response)\.(?:header|cookies?|body))|(?:^|[._-])(?:ip|ip_?addr(?:ess)?|remote_?addr|email|e_?mail|phone|cookies?|password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|authorization|auth|credentials?|signature|session_?id)(?:$|[._-])/i;

/** The attributes of a log line or a metric that an app set, without the PRIVATE_KEY ones. */
function appAttrs(a: Obj): Obj {
  const out: Obj = {};
  for (const k in a) if (k.length <= 100 && !PRIVATE_KEY.test(k)) out[k] = a[k];
  return out;
}

/** A log level from OpenTelemetry's severity number when a line names no level. */
const severityLevel = (n: unknown): string | undefined =>
  typeof n === "number" && n >= 1 && n <= 24 ? (["trace", "debug", "info", "warn", "error", "fatal"] as const)[Math.floor((n - 1) / 4)] : undefined;

/** A name that is an address or a path, without a method in front of it; undefined for any other name. */
function pathPart(v: unknown): string | undefined {
  const s = str(v)?.trim();
  if (!s) return undefined;
  const m = /^[A-Za-z]{1,10} {1,4}(?=\/|[a-z][a-z0-9+.-]{0,30}:\/\/)/i.exec(s);
  const rest = m ? s.slice(m[0].length) : s;
  return /^(?:\/|[a-z][a-z0-9+.-]{0,30}:\/\/)/i.test(rest) ? rest : undefined;
}

/** A span's name: one that is an address or a path as a route (with its method), any other as it is. */
function nameOf(v: unknown): string | undefined {
  const s = str(v)?.trim();
  if (!s) return undefined;
  const path = pathPart(s);
  if (!path) return s;
  const m = /^([A-Za-z]{1,10}) /.exec(s);
  const route = cleanRoute(path);
  return route && m && path !== s ? `${m[1]!.toUpperCase()} ${route}` : route;
}

// --------------------------------------------------------------------------------------------- the batch being built

interface Head {
  sdk?: string;
  release?: string;
  environment?: string;
  platform?: string;
}

interface Ctx {
  batch: PBatch;
  now: number;
  /** Raw records of each kind handed to the cleaners so far. */
  seen: Partial<Record<Kind, number>>;
  /** Where the batch's names come from, first found wins: 0 an event or transaction, 1 the envelope's header, 2 any other item. */
  heads: [Head, Head, Head];
  skipped: Record<string, number>;
}

/** No more records of a kind are mapped: the batch has its limit, or twice the limit were looked at already. */
const full = (c: Ctx, kind: Kind): boolean => (c.seen[kind] ?? 0) >= 2 * LIMITS[kind] || c.batch[kind].length >= LIMITS[kind];

const drop = (c: Ctx, kind: Kind, n: number): void => {
  if (n > 0) c.batch.dropped[kind] = (c.batch.dropped[kind] ?? 0) + n;
};

/** One raw record through the model's cleaner (which keeps it or counts it as dropped), or counted when the kind is full. */
function add(c: Ctx, kind: Kind, raw: unknown): void {
  if (full(c, kind)) return drop(c, kind, 1);
  c.seen[kind] = (c.seen[kind] ?? 0) + 1;
  addRecords(c.batch, { [kind]: [raw] }, c.now);
}

/** A list's records, each mapped by `map` and added; once the kind is full the rest are only counted. */
function each(c: Ctx, kind: Kind, list: unknown[], map: (x: unknown) => unknown): void {
  for (let i = 0; i < list.length; i++) {
    if (full(c, kind)) return drop(c, kind, list.length - i);
    let raw: unknown = null;
    try {
      raw = map(list[i]);
    } catch {
      raw = null;
    }
    add(c, kind, raw);
  }
}

function offer(c: Ctx, level: 0 | 1 | 2, field: keyof Head, v: unknown): void {
  const h = c.heads[level];
  if (h[field] === undefined && typeof v === "string" && v.trim()) h[field] = v.slice(0, 2000);
}

/** The records a container item holds by its header (`item_count`), for counting one that could not be read. */
const countOf = (item: SentryItem): number => {
  const n = item.headers.item_count;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
};

// --------------------------------------------------------------------------------------------- errors

const HOUR_MS = 3_600_000;
/** Sentry's default grouping as a fingerprint part, written `{{ default }}` or `{{default}}` (as issues.ts reads it). */
const DEFAULT_PRINT = /^\{\{\s{0,8}default\s{0,8}\}\}$/;

/** One breadcrumb as the model's crumb, or null when it has nothing the model keeps. `at`: the event's time. */
function crumbOf(c0: unknown, at: number): Obj | null {
  const c = obj(c0);
  const category = str(c.category, 100) ?? "";
  const type = str(c.type, 40) ?? "";
  const data = obj(c.data);
  const t = msOf(c.timestamp);
  let ago: number | undefined;
  if (t !== undefined) {
    ago = Math.max(0, Math.round(at - t));
    if (ago > HOUR_MS) return null;
  }
  const base = ago === undefined ? {} : { ago };
  if (category === "navigation" || type === "navigation") return typeof data.to === "string" ? { ...base, kind: "nav", label: str(data.to) } : null;
  if (category === "ui.click" || category === "ui.input") return { ...base, kind: category === "ui.click" ? "click" : "input", label: str(c.message) };
  if (category === "fetch" || category === "xhr" || category === "http" || type === "http") {
    const url = str(data.url);
    if (!url) return null;
    const method = typeof data.method === "string" && /^[A-Za-z]{1,10}$/.test(data.method) ? data.method : "GET";
    return { ...base, kind: "request", label: `${method} ${url}`, status: data.status_code };
  }
  if (category === "console" || type === "log") return { ...base, kind: "log", label: cleanLevel(c.level, "info") };
  const label = category || (type !== "default" ? type : "");
  return label ? { ...base, kind: "other", label } : null;
}

/** Frames of a message event that has no exception: its own stacktrace, or the crashed (else current, else first) thread's. */
function threadFrames(e: Obj): unknown[] {
  const own = arr(obj(e.stacktrace).frames);
  if (own.length) return own;
  const threads = (Array.isArray(e.threads) ? e.threads : arr(obj(e.threads).values)).slice(0, 50).map(obj);
  const t = threads.find((x) => x.crashed === true) ?? threads.find((x) => x.current === true) ?? threads[0];
  return t ? arr(obj(t.stacktrace).frames) : [];
}

/** An `event` payload (an error or a message) as the model's raw error, or null when it carries neither. */
function errorOf(e: Obj, now: number): Obj | null {
  const chain = Array.isArray(e.exception) ? e.exception : arr(obj(e.exception).values);
  let ex: Obj | undefined;
  for (let i = chain.length - 1; i >= 0 && i >= chain.length - 20 && !ex; i--) {
    const x = obj(chain[i]);
    if (str(x.type) || str(x.value)) ex = x;
  }
  const entry = obj(e.logentry);
  const msg = obj(e.message);
  const formatted = str(entry.formatted) ?? str(msg.formatted) ?? str(entry.message) ?? str(msg.message) ?? str(e.message);
  if (!ex && !formatted) return null;
  let sent = ex ? arr(obj(ex.stacktrace).frames) : [];
  if (!sent.length) sent = threadFrames(e);
  const kept = sent.slice(-FRAMES_MAX).map(obj);
  // never abs_path (it names the machine's directories), vars, or the source lines around a frame; a frame with no
  // filename (null, empty or not text) is placed by its module
  const frames = kept.map((f) => ({ fn: f.function, file: typeof f.filename === "string" && f.filename.trim() ? f.filename : f.module, line: f.lineno, col: f.colno, app: f.in_app }));
  // debug ids of the bundles the frames ran in first (an image's code_file is a frame's abs_path), then any other
  const files = new Set<unknown>(kept.flatMap((f) => [f.filename, f.abs_path]));
  const images = arr(obj(e.debug_meta).images)
    .slice(0, 500)
    .map(obj)
    .filter((im) => im.type === "sourcemap" && typeof im.code_file === "string" && typeof im.debug_id === "string");
  const ids = new Map<string, unknown>();
  for (const im of [...images.filter((im) => files.has(im.code_file)), ...images.filter((im) => !files.has(im.code_file))]) {
    if (ids.size >= FRAMES_MAX) break;
    if (!ids.has(im.code_file as string)) ids.set(im.code_file as string, im.debug_id);
  }
  const debugIds = Object.fromEntries(ids);
  const at = msOf(e.timestamp) ?? now;
  const list = Array.isArray(e.breadcrumbs) ? e.breadcrumbs : arr(obj(e.breadcrumbs).values);
  const crumbs = list
    .slice(-CRUMBS_MAX)
    .map((c) => crumbOf(c, at))
    .filter((c): c is Obj => c !== null);
  const trace = obj(obj(e.contexts).trace);
  const fingerprint = arr(e.fingerprint).slice(0, 4);
  const ownPrint = fingerprint.some((p) => typeof p !== "string" || !DEFAULT_PRINT.test(p));
  return {
    type: ex ? (str(ex.type) ?? "Error") : "Message",
    message: ex ? (str(ex.value) ?? formatted) : formatted,
    // an event that names no level is an error, a message event too: Relay sets "error" on every event but a transaction
    level: typeof e.level === "string" ? e.level : "error",
    handled: obj(ex?.mechanism).handled,
    frames,
    ts: msOf(e.timestamp),
    route: pathPart(e.transaction) ?? str(obj(e.request).url),
    traceId: trace.trace_id,
    spanId: trace.span_id,
    first: true,
    crumbs,
    debugIds,
    ...(ownPrint ? { fingerprint } : {}),
  };
}

// --------------------------------------------------------------------------------------------- spans and vitals

/** What spanOf reads: a transaction's root or child span, or a span item's span, already taken out of its dialect. */
interface SpanIn {
  traceId: unknown;
  spanId: unknown;
  parentId: unknown;
  /** The description (a transaction's name, a v2 span's name). */
  name: unknown;
  op: unknown;
  start?: number;
  end?: number;
  status: unknown;
  /** The span's data or attributes (plain values). */
  data: Obj;
  links?: unknown;
  /** A root's route (the transaction's name when it is a path), its request's method and address, its answer's status. */
  route?: string;
  method?: unknown;
  url?: unknown;
  code?: unknown;
}

const ATTR_KEYS = [...Object.keys(OTEL_ATTRS), ...Object.keys(ADDRESS_ATTRS)];
const OK_STATUSES: ReadonlySet<string> = new Set(["ok", "cancelled", "unknown", "unknown_error", "unset"]);

/** A span's kind by its op (Sentry's dotted name). */
function kindOf(op: string): string {
  if (/^[a-z_]{1,30}\.server(?:\.|$)/.test(op)) return "server";
  if (/^[a-z_]{1,30}\.client(?:\.|$)/.test(op)) return "client";
  if (op === "pageload" || op === "navigation") return "browser";
  if (/^queue\.(?:publish|submit|send)(?:\.|$)/.test(op)) return "producer";
  if (/^queue\.(?:process|task|receive)(?:\.|$)/.test(op)) return "consumer";
  return "internal";
}

/** One span as the model's raw span. */
function spanOf(s: SpanIn): Obj {
  const op = (str(s.op, 100) ?? "").toLowerCase();
  const cls = op.split(".")[0] ?? "";
  const kind = kindOf(op);
  const desc = str(s.name);
  const attrs: Obj = {};
  // a root's route first: the transaction's name is the route's template when the SDK knows it
  if (s.route && (cls === "http" || kind === "browser" || kind === "server")) attrs.route = s.route;
  for (const k of ATTR_KEYS) {
    const v = s.data[k];
    if (v !== undefined && v !== null) attrs[k] = v;
  }
  const http = cls === "http" || attrs["http.request.method"] !== undefined || attrs["http.method"] !== undefined;
  if (http) {
    // "GET https://api.example.com/users/1": the method and the address, when the data has neither (model.ts keeps the path)
    const m = desc ? /^([A-Za-z]{1,10}) {1,4}(\S{1,2000})/.exec(desc) : null;
    const method = s.method ?? m?.[1];
    const url = str(s.data.url) ?? str(s.data["http.url"]) ?? str(s.data["url.full"]) ?? str(s.url) ?? m?.[2];
    const code = s.code ?? s.data.status_code;
    if (method !== undefined) attrs.method = method;
    if (url !== undefined) attrs.route = attrs.route ?? url;
    if (code !== undefined) attrs.status = code;
  }
  if (cls === "db" && desc && attrs["db.query.text"] === undefined && attrs["db.statement"] === undefined) attrs["db.query"] = desc;
  if (typeof s.data["cache.hit"] === "boolean") attrs.cache = s.data["cache.hit"] ? "hit" : "miss";
  const link = obj(arr(s.links)[0]);
  const ms = s.start !== undefined && s.end !== undefined && s.end >= s.start ? s.end - s.start : undefined;
  return {
    traceId: s.traceId,
    spanId: s.spanId,
    parentId: s.parentId,
    ...(link.trace_id !== undefined ? { link: { traceId: link.trace_id, spanId: link.span_id } } : {}),
    // a cache span's description is its keys, which often name a user or a session: it is named by its op
    name: cls === "cache" ? op : nameOf(desc ?? op),
    kind,
    ...(cls ? { op: cls } : {}),
    start: s.start,
    ms,
    status: typeof s.status === "string" && !OK_STATUSES.has(s.status.toLowerCase()) ? "error" : "ok",
    attrs,
  };
}

const VITAL_KEYS = [
  ["lcp", "LCP"],
  ["fcp", "FCP"],
  ["cls", "CLS"],
  ["ttfb", "TTFB"],
  ["inp", "INP"],
] as const;

/** A measurement in the model's unit: milliseconds by its unit (milliseconds when it names none), CLS as it is. */
function vitalValue(v: unknown, unit: unknown, score: boolean): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  if (score) return v;
  const u = typeof unit === "string" && unit ? unit : "millisecond";
  const f = u === "millisecond" ? 1 : u === "second" ? 1000 : u === "microsecond" ? 0.001 : u === "nanosecond" ? 1e-6 : undefined;
  return f === undefined ? undefined : v * f;
}

/**
 * The page-speed measurements of a transaction or a span, on its route: from `measurements` (lcp, fcp, cls, ttfb, inp)
 * or the span-streaming attributes `browser.web_vital.<name>.value`. The element behind LCP, CLS and INP and the
 * file behind LCP come from the attributes or tags Sentry's browser SDK sets for them.
 */
function vitalsOf(c: Ctx, measurements: Obj, attrs: Obj, tags: Obj, route: string | undefined, ts: number | undefined, traceId?: unknown): void {
  for (const [key, name] of VITAL_KEYS) {
    const m = measurements[key];
    const value = (isObj(m) ? vitalValue(m.value, m.unit, name === "CLS") : undefined) ?? vitalValue(attrs[`browser.web_vital.${key}.value`], undefined, name === "CLS");
    if (value === undefined) continue;
    const target =
      name === "LCP"
        ? (attrs["lcp.element"] ?? attrs["browser.web_vital.lcp.element"] ?? tags["lcp.element"])
        : name === "CLS"
          ? (attrs["cls.source.1"] ?? attrs["browser.web_vital.cls.source.1"] ?? tags["cls.source.1"])
          : name === "INP"
            ? attrs["browser.web_vital.inp.target"]
            : undefined;
    const file = name === "LCP" ? (attrs["lcp.url"] ?? tags["lcp.url"]) : undefined;
    // without its page (Sentry's LCP, CLS and INP spans name only the page load's span): its trace finds the route
    add(c, "vitals", { name, value, route, ...(route === undefined ? { traceId } : {}), ts, target, file });
  }
}

/** A transaction: its root span, its child spans and its page-speed measurements. */
function readTransaction(c: Ctx, t: Obj): void {
  const contexts = obj(t.contexts);
  const tc = obj(contexts.trace);
  const data = obj(tc.data);
  const req = obj(t.request);
  const tags = tagsOf(t.tags);
  const start = msOf(t.start_timestamp);
  const end = msOf(t.timestamp);
  const route = pathPart(t.transaction) ?? str(req.url);
  add(c, "spans", spanOf({ traceId: tc.trace_id, spanId: tc.span_id, parentId: tc.parent_span_id, name: t.transaction, op: tc.op, start, end, status: tc.status, data, route, method: req.method, url: req.url, code: obj(contexts.response).status_code ?? tags["http.status_code"] }));
  each(c, "spans", arr(t.spans), (x) => {
    const sp = obj(x);
    return spanOf({ traceId: sp.trace_id ?? tc.trace_id, spanId: sp.span_id, parentId: sp.parent_span_id, name: sp.description, op: sp.op, start: msOf(sp.start_timestamp), end: msOf(sp.timestamp), status: sp.status, data: obj(sp.data), links: sp.links, code: obj(sp.tags)["http.status_code"] });
  });
  vitalsOf(c, obj(t.measurements), data, tags, route, end ?? start, tc.trace_id);
}

/** A `span` item: the v2 container (typed attributes) or the older single span (a transaction's child span's shape). */
function readSpans(c: Ctx, item: SentryItem, p: Obj | null): void {
  if (!p) return drop(c, "spans", countOf(item));
  if (!Array.isArray(p.items)) {
    const data = obj(p.data);
    offer(c, 2, "release", data["sentry.release"]);
    offer(c, 2, "environment", data["sentry.environment"]);
    const start = msOf(p.start_timestamp);
    const end = msOf(p.timestamp);
    add(c, "spans", spanOf({ traceId: p.trace_id, spanId: p.span_id, parentId: p.parent_span_id, name: p.description, op: p.op, start, end, status: p.status, data, links: p.links }));
    const route = pathPart(data.transaction) ?? pathPart(data["sentry.segment.name"]) ?? str(data["url.path"]);
    vitalsOf(c, obj(p.measurements), data, {}, route, end ?? start, p.trace_id);
    return;
  }
  each(c, "spans", p.items, (x) => {
    const sp = obj(x);
    const a = attrsOf(sp.attributes);
    offer(c, 2, "release", a["sentry.release"]);
    offer(c, 2, "environment", a["sentry.environment"]);
    offer(c, 2, "platform", a["sentry.platform"]);
    offer(c, 2, "sdk", a["sentry.sdk.name"] !== undefined ? sdkOf({ name: a["sentry.sdk.name"], version: a["sentry.sdk.version"] }) : undefined);
    const start = msOf(sp.start_timestamp);
    const end = msOf(sp.end_timestamp);
    const route = str(a["http.route"]) ?? str(a["url.template"]) ?? str(a["url.path"]) ?? pathPart(a["sentry.segment.name"]) ?? pathPart(a.transaction);
    // a segment (the root of a service's part of a trace) is named by its route
    const own = sp.is_segment === true ? (pathPart(sp.name) ?? route) : undefined;
    // a page load or navigation whose name is a word (Sentry 11 names every one "Pageload" or "Navigation") is named
    // by its page, as GenClass's own page loads are
    const page = own && kindOf((str(a["sentry.op"], 100) ?? "").toLowerCase()) === "browser" && !pathPart(sp.name) ? own : undefined;
    const raw = spanOf({ traceId: sp.trace_id, spanId: sp.span_id, parentId: sp.parent_span_id, name: page ?? sp.name, op: a["sentry.op"], start, end, status: sp.status, data: a, links: sp.links, route: own });
    vitalsOf(c, {}, a, {}, route, end ?? start, sp.trace_id);
    return raw;
  });
}

// --------------------------------------------------------------------------------------------- the other kinds

/** The largest count the model keeps for one session record (model.ts cleanSession); a larger sum is held to it. */
const SESSION_COUNT_MAX = 1_000_000;

function readSession(c: Ctx, p: Obj): void {
  const attrs = obj(p.attrs);
  offer(c, 2, "release", attrs.release);
  offer(c, 2, "environment", attrs.environment);
  const errors = typeof p.errors === "number" && p.errors > 0;
  const status = typeof p.status === "string" ? p.status : "ok";
  const out =
    status === "crashed" || status === "abnormal"
      ? status
      : status === "unhandled" || status === "errored"
        ? "errored"
        : status === "ok" || status === "exited"
          ? errors
            ? "errored"
            : "ok"
          : null;
  const ts = msOf(p.timestamp) ?? msOf(p.started);
  // with the session's id the collector counts it once and moves it when it gets worse (releases.ts "Sessions with an id")
  if (typeof p.sid === "string" && p.sid) {
    add(c, "sessions", out ? { status: out, count: 1, ts, sid: p.sid, ...(p.init !== true ? { update: true } : {}) } : null);
    return;
  }
  // a healthy update of a session that was counted when it started
  if (p.init !== true && out === "ok") return;
  // an unhealthy update moves a session counted at its start from ok to its new outcome (model.ts PSession.update)
  add(c, "sessions", out ? { status: out, count: 1, ts, ...(p.init !== true ? { update: true } : {}) } : null);
}

const AGGREGATE_FIELDS = [
  ["exited", "ok"],
  ["errored", "errored"],
  ["unhandled", "errored"],
  ["crashed", "crashed"],
  ["abnormal", "abnormal"],
] as const;

function readAggregates(c: Ctx, p: Obj): void {
  const attrs = obj(p.attrs);
  offer(c, 2, "release", attrs.release);
  offer(c, 2, "environment", attrs.environment);
  const groups = new Map<string, { status: string; count: number; ts: number | undefined }>();
  for (const b0 of arr(p.aggregates).slice(0, 100)) {
    const b = obj(b0);
    const ts = msOf(b.started);
    const day = ts === undefined ? "" : String(Math.floor(ts / 86_400_000));
    for (const [field, status] of AGGREGATE_FIELDS) {
      const n = b[field];
      if (typeof n !== "number" || !Number.isFinite(n) || n < 1) continue;
      const key = `${status} ${day}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { status, count: 0, ts }));
      g.count = Math.min(SESSION_COUNT_MAX, g.count + Math.floor(n));
    }
  }
  for (const g of groups.values()) add(c, "sessions", g);
}

function readCheckIn(c: Ctx, p: Obj): void {
  offer(c, 2, "release", p.release);
  offer(c, 2, "environment", p.environment);
  const cfg = obj(p.monitor_config);
  const sch = obj(cfg.schedule);
  let schedule: Obj | undefined;
  if (sch.type === "crontab") schedule = { type: "crontab", value: sch.value };
  else if (sch.type === "interval") schedule = sch.unit === "year" && typeof sch.value === "number" ? { type: "interval", value: sch.value * 12, unit: "month" } : { type: "interval", value: sch.value, unit: sch.unit };
  add(c, "checkins", {
    slug: p.monitor_slug,
    status: p.status,
    id: p.check_in_id,
    ms: typeof p.duration === "number" ? p.duration * 1000 : undefined,
    config: { schedule, marginMin: cfg.checkin_margin, maxRuntimeMin: cfg.max_runtime, timezone: cfg.timezone },
  });
}

function readLogs(c: Ctx, item: SentryItem, p: Obj | null): void {
  if (!p) return drop(c, "logs", countOf(item));
  each(c, "logs", arr(p.items), (x) => {
    const l = obj(x);
    const a = attrsOf(l.attributes);
    offer(c, 2, "release", a["sentry.release"]);
    offer(c, 2, "environment", a["sentry.environment"]);
    offer(c, 2, "sdk", a["sentry.sdk.name"] !== undefined ? sdkOf({ name: a["sentry.sdk.name"], version: a["sentry.sdk.version"] }) : undefined);
    return { ts: msOf(l.timestamp), level: typeof l.level === "string" ? l.level : severityLevel(l.severity_number), body: l.body, attrs: appAttrs(a), traceId: l.trace_id, spanId: l.span_id };
  });
}

const METRIC_TYPES: ReadonlySet<unknown> = new Set(["counter", "gauge", "distribution"]);

function readMetrics(c: Ctx, item: SentryItem, p: Obj | null): void {
  if (!p) return drop(c, "metrics", countOf(item));
  each(c, "metrics", arr(p.items), (x) => {
    const m = obj(x);
    const a = attrsOf(m.attributes);
    offer(c, 2, "release", a["sentry.release"]);
    offer(c, 2, "environment", a["sentry.environment"]);
    // a type the model has no kind for is not read (the model would count it as a counter)
    if (!METRIC_TYPES.has(m.type)) return null;
    return { name: m.name, type: m.type, value: m.value, unit: m.unit === "none" ? undefined : m.unit, tags: appAttrs(a), ts: msOf(m.timestamp) };
  });
}

/** `#k:v,k2:v2` of a statsd line as tags, without the PRIVATE_KEY names; the first 50. */
function statsdTags(s: string): Obj {
  const out: Obj = {};
  for (const pair of s.split(",", 50)) {
    const i = pair.indexOf(":");
    const k = i < 0 ? pair : pair.slice(0, i);
    if (k && k !== "__proto__" && k.length <= 100 && !PRIVATE_KEY.test(k)) out[k] = i < 0 ? "" : pair.slice(i + 1);
  }
  return out;
}

/**
 * One line of Sentry's retired statsd format (`name@unit:value[:value...]|type|#tags|T<seconds>`) as raw metrics: a
 * counter's values added up, a gauge's first (its last value), a distribution's each; [null] for a set or a line
 * that is not one.
 */
function statsdLine(s: string): unknown[] {
  const parts = s.split("|", 8);
  const head = parts[0] ?? "";
  const colon = head.indexOf(":");
  if (colon < 1) return [null];
  const nameUnit = head.slice(0, colon);
  const at = nameUnit.indexOf("@");
  const unit = at >= 0 ? nameUnit.slice(at + 1) : "";
  // an empty value is no value (Number("") would read it as 0)
  const values = head
    .slice(colon + 1)
    .split(":", 32)
    .filter((v) => v.trim() !== "")
    .map(Number)
    .filter((v) => Number.isFinite(v));
  if (!values.length) return [null];
  let tags: Obj | undefined;
  let ts: number | undefined;
  for (const p of parts.slice(2)) {
    if (p.startsWith("#")) tags = statsdTags(p.slice(1));
    else if (p.startsWith("T")) ts = msOf(Number(p.slice(1)));
  }
  const base = { name: at >= 0 ? nameUnit.slice(0, at) : nameUnit, ...(unit && unit !== "none" ? { unit } : {}), ...(tags ? { tags } : {}), ts };
  switch (parts[1]) {
    case "c":
      return [{ ...base, type: "counter", value: values.reduce((x, y) => x + y, 0) }];
    case "g":
      return [{ ...base, type: "gauge", value: values[0] }];
    case "d":
      return values.map((value) => ({ ...base, type: "distribution", value }));
    default:
      return [null];
  }
}

function readStatsd(c: Ctx, payload: Uint8Array): void {
  if (payload.byteLength > SENTRY_MAX_EVENT) return drop(c, "metrics", 1);
  const lines = decoder.decode(payload).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.slice(0, 4096).trim();
    if (!line) continue;
    // the lines left, blank ones not counted
    if (full(c, "metrics")) return drop(c, "metrics", lines.slice(i).filter((l) => l.trim()).length);
    for (const raw of statsdLine(line)) add(c, "metrics", raw);
  }
}

// --------------------------------------------------------------------------------------------- the envelope

/** Item types that are never parsed (counted in `skipped` by name); any other unread type is counted as "unknown". */
const NOT_READ: ReadonlySet<string> = new Set([
  "client_report",
  "replay_event",
  "replay_recording",
  "replay_video",
  "profile",
  "profile_chunk",
  "profile_chunk_ui",
  "attachment",
  "feedback",
  "user_report",
  "raw_security",
  "security",
  "metric_buckets",
  "metric_meta",
  "otel_span",
  "otel_log",
  "unreal_report",
  "form_data",
  "integration",
]);

/** The record kind an item of a readable type yields, for counting one that could not be read (a Map: a type is the SDK's text). */
const KIND_OF: ReadonlyMap<string, Kind> = new Map([
  ["event", "errors"],
  ["transaction", "spans"],
  ["span", "spans"],
  ["session", "sessions"],
  ["sessions", "sessions"],
  ["check_in", "checkins"],
  ["log", "logs"],
  ["trace_metric", "metrics"],
  ["metric", "metrics"],
  ["statsd", "metrics"],
]);

function readItem(c: Ctx, item: SentryItem, firstId: { id: string | null }): void {
  const kind = KIND_OF.get(item.type);
  if (!kind) {
    const name = NOT_READ.has(item.type) ? item.type : "unknown";
    c.skipped[name] = (c.skipped[name] ?? 0) + 1;
    return;
  }
  if (item.type === "statsd") return readStatsd(c, item.payload);
  const p = parse(item.payload);
  switch (item.type) {
    case "span":
      return readSpans(c, item, p);
    case "log":
      return readLogs(c, item, p);
    case "trace_metric":
    case "metric":
      return readMetrics(c, item, p);
  }
  if (!p) return drop(c, kind, 1);
  switch (item.type) {
    case "event":
    case "transaction": {
      firstId.id ??= idOf(p.event_id);
      offer(c, 0, "release", p.release);
      offer(c, 0, "environment", p.environment);
      offer(c, 0, "platform", p.platform);
      offer(c, 0, "sdk", sdkOf(p.sdk));
      if (item.type === "transaction" || p.type === "transaction") return readTransaction(c, p);
      if (typeof p.type === "string" && p.type !== "error" && p.type !== "default") {
        c.skipped.event = (c.skipped.event ?? 0) + 1;
        return;
      }
      if (full(c, "errors")) return drop(c, "errors", 1);
      return add(c, "errors", errorOf(p, c.now));
    }
    case "session":
      return readSession(c, p);
    case "sessions":
      return readAggregates(c, p);
    case "check_in":
      return readCheckIn(c, p);
  }
}

/** Sentry's SDKs that run only in a browser, by their name. */
const BROWSER_SDK = /^sentry\.javascript\.(?:browser|react|vue|angular|svelte|ember|solid|gatsby)$/;

/**
 * An envelope's items as one batch of the platform's records (source "sentry"), the event id to answer with (the
 * envelope header's, else the first event's or transaction's; null when none names one), and the items that were not
 * read, by type (`truncated` envelopes add `truncated: 1`). Records that were not valid or were past a limit are in
 * `batch.dropped`, by record kind. The batch's sdk, release, environment and platform come from the event or
 * transaction first, then the envelope header (`sdk`, and `trace.release` and `trace.environment`), then any other
 * item (a session's attrs, a check-in, `sentry.*` attributes). Never throws.
 */
export function sentryToBatch(envelope: { header: Obj; items: SentryItem[]; truncated?: boolean }, now: number): { batch: PBatch; eventId: string | null; skipped: Record<string, number> } {
  const c: Ctx = { batch: emptyBatch("sentry"), now, seen: {}, heads: [{}, {}, {}], skipped: {} };
  const header = obj(envelope?.header);
  const first = { id: null as string | null };
  offer(c, 1, "sdk", sdkOf(header.sdk));
  offer(c, 1, "release", obj(header.trace).release);
  offer(c, 1, "environment", obj(header.trace).environment);
  const items = Array.isArray(envelope?.items) ? envelope.items.slice(0, SENTRY_MAX_ITEMS) : [];
  for (const item of items) {
    try {
      readItem(c, item, first);
    } catch {
      const kind = KIND_OF.get(String(item?.type));
      if (kind) drop(c, kind, 1);
    }
  }
  if (envelope?.truncated) c.skipped.truncated = 1;
  // span and session envelopes name no platform; a browser-only SDK's name says it ("javascript", as its events do),
  // so its requests count as a browser's (perf.ts recordTimings). Meta-frameworks (nextjs, nuxt...) run on both sides.
  offer(c, 2, "platform", BROWSER_SDK.test(str(obj(header.sdk).name, 100) ?? "") ? "javascript" : undefined);
  const pick = (f: keyof Head): string | undefined => c.heads[0][f] ?? c.heads[1][f] ?? c.heads[2][f];
  const head = emptyBatch("sentry", { sdk: pick("sdk"), release: pick("release"), environment: pick("environment"), platform: pick("platform") });
  c.batch.sdk = head.sdk;
  c.batch.release = head.release;
  c.batch.environment = head.environment;
  c.batch.platform = head.platform;
  return { batch: c.batch, eventId: idOf(header.event_id) ?? first.id, skipped: c.skipped };
}

// --------------------------------------------------------------------------------------------- rate limits

/**
 * Sentry's data categories for each record kind (the reference's item-to-category table): an error event is
 * `error`, a message event `default`; spans come in transactions and span items. Vitals have none: they ride on
 * transactions and spans, and a limit on them must not stop those.
 */
const CATEGORIES: readonly (readonly [Kind, string])[] = [
  ["errors", "default;error"],
  ["spans", "transaction;span"],
  ["logs", "log_item"],
  ["metrics", "trace_metric"],
  ["checkins", "monitor"],
  ["sessions", "session"],
];

/**
 * The X-Sentry-Rate-Limits value that tells an SDK to stop sending the categories of the record kinds over their
 * quota for `retryAfterSec` seconds (whole seconds, 1 to 86,400), scoped to the project: `60:default;error:project`.
 * `dropped` names the kinds the collector refused for a quota, by count (a kind with a count above 0 is over); not
 * batch.dropped as it is, which also counts records that were not valid. null when no kind is over.
 */
export function sentryRateLimitHeader(dropped: Partial<Record<string, number>>, retryAfterSec = 60): string | null {
  const cats: string[] = [];
  for (const [kind, cat] of CATEGORIES) {
    const n = dropped?.[kind];
    if (typeof n === "number" && n > 0) cats.push(cat);
  }
  if (!cats.length) return null;
  const sec = Number.isFinite(retryAfterSec) ? Math.min(86_400, Math.max(1, Math.ceil(retryAfterSec))) : 60;
  return `${sec}:${cats.join(";")}:project`;
}
