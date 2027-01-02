// What the monitor chunk writes about the page (part of src/monitor/index.ts): error messages, element selectors,
// request routes, trace ids and the request body it sends.
//
// Invariants:
// - Never page text or input values: a selector is the tag, an #id, a [data-testid] and at most two classes, and every
//   one of those parts that looks like data (DATA_LIKE: digits, an address, a long hex run) is left out.
// - A message loses e-mail addresses and query strings and is cut to MESSAGE_MAX characters; the collector scrubs it
//   again (telemetry-worker/src/platform/model.ts cleanText).
// - Ids come from crypto.getRandomValues (AGENTS.md rule 5: never Math.random); with no crypto there are no ids and
//   no spans.
// - Bounded: every pattern has bounded repeats and runs on text cut to INPUT_MAX first.

export const MESSAGE_MAX = 300;
const INPUT_MAX = 2_000;

const EMAIL = /[^\s@<>"'(),;:]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g;
/** A run of the characters an address can hold: each is read once, so the work is linear in the message. */
const TOKEN = /[^\s"'<>]{1,2000}/g;

/**
 * A word without its query: from the first `?` or `#` after a `/` (an address's query and fragment), then from a `?`
 * that a `=` follows before the next `?` (a bare "?key=value"), to the word's end. One pass each.
 */
function cutQuery(word: string): string {
  let w = word;
  const slash = w.indexOf("/");
  if (slash >= 0) {
    const q = w.slice(slash).search(/[?#]/);
    if (q >= 0) w = w.slice(0, slash + q);
  }
  let mark = -1;
  for (let i = 0; i < w.length; i++) {
    const c = w.charCodeAt(i);
    if (c === 63) mark = i;
    else if (c === 61 && mark >= 0) return w.slice(0, mark);
  }
  return w;
}

/** An error message as sent: e-mail addresses and query strings out, white space folded, at most MESSAGE_MAX. */
export function scrubMessage(v: unknown): string {
  if (typeof v !== "string") return "";
  return v
    .slice(0, INPUT_MAX)
    .replace(EMAIL, "[email]")
    .replace(TOKEN, cutQuery)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MESSAGE_MAX);
}

/** A part of a selector that looks like data rather than a name (as telemetry's DATA_LIKE, plus white space). */
const DATA_LIKE = /\d{4,}|[0-9a-f]{12,}|@|:\/\//i;
const NAME = /^[A-Za-z_][\w-]{0,39}$/;
const TEST_ID = /^[\w.:-]{1,60}$/;

interface El {
  nodeType?: number;
  tagName?: unknown;
  parentElement?: El | null;
  getAttribute?(n: string): string | null;
  closest?(s: string): El | null;
}

const INTERACTIVE = "a,button,input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox]";

/**
 * A short selector for an element: tag, #id, [data-testid="..."], up to two classes. `interactive`: a click on an icon
 * inside a button names the button. Undefined for anything that is not an element.
 */
export function selectorOf(node: unknown, interactive = false): string | undefined {
  try {
    let el = node as El | null | undefined;
    if (el && el.nodeType !== 1) el = el.parentElement;
    if (!el || typeof el.tagName !== "string" || typeof el.getAttribute !== "function") return undefined;
    if (interactive) el = el.closest?.(INTERACTIVE) ?? el;
    let s = String(el.tagName).toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 30);
    if (!s) return undefined;
    const id = el.getAttribute!("id");
    if (id && NAME.test(id) && !DATA_LIKE.test(id)) s += `#${id}`;
    const tid = el.getAttribute!("data-testid");
    if (tid && TEST_ID.test(tid) && !DATA_LIKE.test(tid)) s += `[data-testid="${tid}"]`;
    let n = 0;
    for (const c of (el.getAttribute!("class") ?? "").split(/\s+/)) {
      if (n >= 2) break;
      if (c && NAME.test(c) && !DATA_LIKE.test(c)) {
        s += `.${c}`;
        n++;
      }
    }
    return s.slice(0, 100);
  } catch {
    return undefined;
  }
}

/** A W3C trace context or Sentry trace header value, read: the trace, the parent span and whether it was sampled. */
export interface TraceRef {
  traceId: string;
  spanId: string;
  sampled: boolean;
}

const ZERO = /^0+$/;

/** `00-<32 hex>-<16 hex>-<2 hex>` (W3C Trace Context); undefined for anything else or all-zero ids. */
export function parseTraceparent(v: unknown): TraceRef | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^\s*([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(?:-.{0,200})?\s*$/.exec(v.toLowerCase());
  if (!m || m[1] === "ff" || ZERO.test(m[2]) || ZERO.test(m[3])) return undefined;
  return { traceId: m[2], spanId: m[3], sampled: (parseInt(m[4], 16) & 1) === 1 };
}

/** `<32 hex>-<16 hex>[-0|1]` (Sentry's sentry-trace header). */
export function parseSentryTrace(v: unknown): TraceRef | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^\s*([0-9a-f]{32})-([0-9a-f]{16})(?:-([01]))?\s*$/.exec(v.toLowerCase());
  if (!m || ZERO.test(m[1]) || ZERO.test(m[2])) return undefined;
  return { traceId: m[1], spanId: m[2], sampled: m[3] !== "0" };
}

/** The trace an app's own tracer put on a request (a `traceparent`, else a `sentry-trace` header). */
export function headerTrace(headers: Record<string, string> | undefined): TraceRef | undefined {
  if (!headers) return undefined;
  let tp: string | undefined;
  let st: string | undefined;
  for (const k in headers) {
    const l = k.toLowerCase();
    if (l === "traceparent") tp = headers[k];
    else if (l === "sentry-trace") st = headers[k];
  }
  return parseTraceparent(tp) ?? parseSentryTrace(st);
}

/** The server's span from a resource timing entry's Server-Timing `traceparent;desc="00-..."` (PROTOCOL.md section 5). */
export function serverLink(entry: { serverTiming?: readonly { name?: string; description?: string }[] } | undefined): { traceId: string; spanId: string } | undefined {
  const list = entry?.serverTiming;
  if (!list || typeof list.length !== "number") return undefined;
  for (let i = 0; i < list.length && i < 20; i++) {
    if (list[i]?.name !== "traceparent") continue;
    const r = parseTraceparent(list[i].description);
    if (r) return { traceId: r.traceId, spanId: r.spanId };
  }
  return undefined;
}

/** Random lowercase hex of `bytes` bytes from crypto.getRandomValues; undefined without crypto. */
export function randomHex(crypto: { getRandomValues?: (a: Uint8Array) => Uint8Array } | undefined, bytes: 8 | 16): string | undefined {
  try {
    if (typeof crypto?.getRandomValues !== "function") return undefined;
    const a = crypto.getRandomValues(new Uint8Array(bytes));
    let s = "";
    for (let i = 0; i < a.length; i++) s += (a[i] < 16 ? "0" : "") + a[i].toString(16);
    return ZERO.test(s) ? undefined : s;
  } catch {
    return undefined;
  }
}

/** A draw in [0, 1) from crypto.getRandomValues; 1 (never sampled) without crypto. */
export function randomUnit(crypto: { getRandomValues?: (a: Uint32Array) => Uint32Array } | undefined): number {
  try {
    if (typeof crypto?.getRandomValues !== "function") return 1;
    return crypto.getRandomValues(new Uint32Array(1))[0] / 4_294_967_296;
  } catch {
    return 1;
  }
}

/** The collector's ingest endpoint next to the telemetry endpoint: `.../v1/events` becomes `.../v1/ingest`. */
export const ingestEndpoint = (events: string): string => (/\/v1\/events\/?$/.test(events) ? events.replace(/\/v1\/events\/?$/, "/v1/ingest") : `${events.replace(/\/+$/, "")}/ingest`);

/** The batch as sent (docs/platform/PROTOCOL.md section 2). */
export interface IngestBody {
  schema: "genclass-ingest/1";
  token?: string;
  source: "browser";
  sdk: string;
  release?: string;
  platform: "browser";
  errors?: Record<string, unknown>[];
  spans?: Record<string, unknown>[];
  vitals?: Record<string, unknown>[];
  sessions?: Record<string, unknown>[];
}

/** UTF-8 length of a string (no TextEncoder needed). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

const LISTS = ["errors", "spans", "vitals", "sessions"] as const;
type ListKey = (typeof LISTS)[number];

/**
 * The body as JSON, at most `max` bytes: the oldest spans go first, then the oldest page-speed records, then the
 * crumbs of errors, then the oldest errors. `dropped` counts the records left out. Null when nothing is left.
 * Each record is measured once (and each error again without its crumbs): the work is linear in the body, however
 * many records have to go.
 */
export function fitBatch(body: IngestBody, max: number): { json: string; dropped: number } | null {
  const size = (x: unknown): number => utf8Length(JSON.stringify(x));
  const lists = {} as Record<ListKey, Record<string, unknown>[]>;
  const sizes = {} as Record<ListKey, number[]>;
  const head: Record<string, unknown> = { ...body };
  for (const k of LISTS) {
    lists[k] = body[k]?.slice() ?? [];
    sizes[k] = lists[k].map(size);
    delete head[k];
  }
  const headSize = size(head);
  // `,"key":[a,b]` after the head's fields
  const total = (): number => {
    let n = headSize;
    for (const k of LISTS) if (sizes[k].length) n += k.length + 5 + sizes[k].length - 1 + sizes[k].reduce((a, b) => a + b, 0);
    return n;
  };
  const out = (): string => {
    const b: Record<string, unknown> = { ...head };
    for (const k of LISTS) if (lists[k].length) b[k] = lists[k];
    return JSON.stringify(b);
  };
  let dropped = 0;
  let crumbs = true;
  const drop = (k: ListKey): void => {
    lists[k].shift();
    sizes[k].shift();
    dropped++;
  };
  for (let guard = 0; guard < 2_000; guard++) {
    if (!lists.errors.length && !lists.spans.length && !lists.vitals.length && !lists.sessions.length) return null;
    if (total() <= max) {
      const json = out();
      // the sum of the parts is the whole; measured again only to be sure nothing over the limit is ever sent
      if (utf8Length(json) <= max) return { json, dropped };
    }
    if (lists.spans.length) drop("spans");
    else if (lists.vitals.length) drop("vitals");
    else if (crumbs && lists.errors.some((e) => e.crumbs)) {
      crumbs = false;
      lists.errors = lists.errors.map((e) => {
        if (!e.crumbs) return e;
        const rest = { ...e };
        delete rest.crumbs;
        return rest;
      });
      sizes.errors = lists.errors.map(size);
    } else if (lists.errors.length) drop("errors");
    else drop("sessions");
  }
  return null;
}
