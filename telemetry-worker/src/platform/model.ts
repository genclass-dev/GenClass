// The platform's record model (owner request, 2026-12-05; AGENTS.md rule 15): what an app reports beyond the browser
// runtime's own batches. Errors with their stack, spans of a trace, log lines, metrics, check-ins of scheduled jobs,
// sessions of a release and page-speed measurements, from any SDK: GenClass's own (`genclass-ingest/1`, POST
// /v1/ingest: the browser runtime's monitor chunk, @genclass/node, the Python package), a Sentry SDK (its envelope,
// src/platform/sentry-items.ts) or an OpenTelemetry exporter (OTLP, src/platform/otlp.ts).
//
// Invariants:
// - Every dialect is first mapped to the raw shape below and then goes through the cleaners here. Nothing reaches a
//   store that a cleaner did not make: this file is the one place that decides what is kept of a record.
// - What is kept is cut down. Text the app wrote (an error's message, a log line, a span's name, a database
//   statement) is scrubbed on a best effort with src/sentry.ts scrub (addresses, query strings, what a secret-named
//   setting is set to, signed tokens, e-mail addresses, the name in a home directory's path); a frame's file goes
//   through src/sentry.ts filePath; a route's parts that name one thing become `:id`; a database statement loses its
//   literals. Never kept, whatever an SDK sent: local variables, source lines, request and response bodies, headers,
//   cookies, IP addresses, a user's identity, any span attribute that is not in SPAN_ATTRS, and any log attribute or
//   metric tag whose name says it is private (privateName, in cleanPairs, for every dialect).
// - The work per record is bounded: every string is read through `line` (TEXT_MAX characters), every list has a
//   limit, and every pattern here has bounded repeats.
// - Pure and synchronous: no clock but the `now` passed in, no storage, no network. Same input, same output.

import { cut, filePath, line, scrub, scrubName, TEXT_MAX } from "../sentry.js";

export const INGEST_SCHEMA = "genclass-ingest/1";

// --------------------------------------------------------------------------------------------- limits

/** Records of each kind one request may carry; what is past a limit is dropped and counted in `dropped`. */
export const LIMITS = { errors: 20, spans: 500, logs: 500, metrics: 500, checkins: 20, sessions: 50, vitals: 60 } as const;
export const FRAMES_MAX = 50;
export const CRUMBS_MAX = 30;
export const MESSAGE_MAX = 300;
export const LOG_BODY_MAX = 1000;
export const NAME_MAX = 120;
export const ATTRS_MAX = 16;
/** A record's time may lie this far behind or ahead of the collector's clock; else the collector's time is used. */
export const PAST_MS = 7 * 86_400_000;
export const AHEAD_MS = 5 * 60_000;

// --------------------------------------------------------------------------------------------- types

export const SOURCES = ["browser", "node", "python", "sentry", "otlp", "other"] as const;
export type Source = (typeof SOURCES)[number];
export const LEVELS = ["fatal", "error", "warning", "info", "debug", "trace"] as const;
export type Level = (typeof LEVELS)[number];

/** One stack frame as it is kept: the caller first in a list, the frame that raised last (Sentry's order). */
export interface PFrame {
  fn?: string;
  file?: string;
  line?: number;
  col?: number;
  /** The frame is the app's own code (not a library's). */
  app?: true;
}

export const CRUMB_KINDS = ["nav", "click", "input", "request", "log", "error", "other"] as const;
/** What happened shortly before an error: a kind and a short label, never page text or a typed value. */
export interface PCrumb {
  /** Milliseconds before the error. */
  ago: number;
  kind: (typeof CRUMB_KINDS)[number];
  /** A route for a navigation, an element's tag or test id for a click, "GET /api/:id" for a request, a level for a log. */
  label: string;
  /** A request's HTTP status (0: no response). */
  status?: number;
  /** A request's duration. */
  ms?: number;
}

export interface PError {
  type: string;
  message: string | null;
  level: Level;
  /** false: the app did not catch it; null when the SDK did not say. */
  handled: boolean | null;
  frames: PFrame[];
  /** Epoch milliseconds. */
  ts: number;
  /** The page route or the server route it happened on. */
  route?: string;
  traceId?: string;
  spanId?: string;
  /** The Live Watch recording it happened in, and the milliseconds into it. */
  rec?: string;
  recAt?: number;
  /** The first of its kind in this page load or request: counts one affected session. */
  first?: true;
  crumbs?: PCrumb[];
  /** Source-map debug ids by a frame's file. */
  debugIds?: Record<string, string>;
  /** Grouping set by the app, in place of the default (type and place). */
  fingerprint?: string[];
  /** A log message before its values were filled in: groups its events (issues.ts fingerprintOf), never stored with one. */
  template?: string;
}

export const SPAN_KINDS = ["server", "client", "internal", "producer", "consumer", "browser"] as const;
/**
 * The attributes of a span that are kept, by their short name. An adapter maps its dialect's names to these
 * (OTEL_ATTRS); any other attribute is dropped.
 */
export const SPAN_ATTRS = [
  "method", // HTTP method
  "route", // route template or id-normalised path
  "status", // HTTP status code
  "host", // the server's host name, no port
  "db", // database system: postgresql, mysql, redis...
  "db.op", // SELECT, INSERT, GET...
  "db.query", // the statement without its literals
  "db.name",
  "rows", // rows returned or affected
  "msg.system",
  "msg.dest",
  "rpc.system",
  "rpc.method",
  "error", // error type
  "bytes", // response size
  "cache", // hit | miss
  "fn", // function or handler name
  "retry", // attempt number
  "cold", // serverless cold start
] as const;
export type SpanAttr = (typeof SPAN_ATTRS)[number];

/**
 * OpenTelemetry attributes that hold a request's address or its template. They give a span its route (the path
 * only, ids as :id: cleanRoute) and its host when it has no route or host attribute of its own; the address itself is
 * never kept.
 */
export const ADDRESS_ATTRS: Record<string, true> = { "url.template": true, "url.full": true, "http.url": true };

/** OpenTelemetry attribute names (current and older) to SPAN_ATTRS names. */
export const OTEL_ATTRS: Record<string, SpanAttr> = {
  "http.request.method": "method",
  "http.method": "method",
  "http.route": "route",
  "url.path": "route",
  "http.target": "route",
  "http.response.status_code": "status",
  "http.status_code": "status",
  "server.address": "host",
  "net.peer.name": "host",
  "http.host": "host",
  "db.system.name": "db",
  "db.system": "db",
  "db.operation.name": "db.op",
  "db.operation": "db.op",
  "db.query.text": "db.query",
  "db.statement": "db.query",
  "db.namespace": "db.name",
  "db.name": "db.name",
  "db.response.returned_rows": "rows",
  "messaging.system": "msg.system",
  "messaging.destination.name": "msg.dest",
  "messaging.destination": "msg.dest",
  "rpc.system": "rpc.system",
  "rpc.method": "rpc.method",
  "error.type": "error",
  "http.response.body.size": "bytes",
  "http.response_content_length": "bytes",
  "code.function.name": "fn",
  "code.function": "fn",
  "http.request.resend_count": "retry",
  "faas.coldstart": "cold",
};

/** Words that make an attribute's name private wherever they stand in it (PRIVATE_KEY, privateName). */
const PRIVATE_WORD =
  "ip|ip_?addr(?:ess)?|remote_?addr(?:ess)?|client_?ip|(?:x_?)?forwarded(?:_?for)?|user_?(?:id|name|e_?mail|agent)|(?:first|last|full)_?name|email|e_?mail|phone|cookies?|password|passwd|pwd|passcode|passphrase|otp|secret|token|jwt|bearer|api_?key|access_?key|private_?key|authorization|auth|credentials?|signature|session_?id|sid|card_?(?:number|no)|cvv|cvc|iban|ssn";
/**
 * Names of a log line's attributes and a metric's tags that are never kept, from any SDK (cleanPairs): Sentry's own,
 * a user's identity, the client, headers, cookies and bodies, an address (a peer's or a socket's too, as OpenTelemetry
 * names them, and as Node apps and proxies name them: remoteAddress, clientIp, x-forwarded-for), the machine, and
 * settings whose name says they are secret. A best effort: a name that does not say what it holds is kept (its value
 * is scrubbed as text). Anchored alternatives and fixed words with no nested repeat, tried on a name of at most 100
 * characters (cleanPairs' are at most 40): bounded work. Ask privateName, which reads accessToken as access_token.
 */
export const PRIVATE_KEY = new RegExp(
  "^(?:sentry|user|user_agent|enduser|client|session|host|os|browser|device|process|thread|cookie)[._]|" +
    "^(?:server\\.address|url\\.full|url\\.query|network\\.(?:peer|local)\\.|net\\.(?:peer|host|sock)\\.|http\\.(?:request|response)\\.(?:header|cookies?|body))|" +
    `(?:^|[._-])(?:user|session)$|(?:^|[._-])(?:${PRIVATE_WORD})(?:$|[._-])`,
  "i",
);
const PRIVATE_PART = new RegExp(`(?:^|[._-])(?:${PRIVATE_WORD})(?:$|[._-])`, "i");
/**
 * Whether an attribute with this name is never kept: PRIVATE_KEY on the name as it is, and its words on the name taken
 * apart at its capitals, so accessToken, clientIPAddress and userPassword count as access_token does. userCount stays.
 */
export const privateName = (name: string): boolean =>
  PRIVATE_KEY.test(name) || (/[a-z0-9][A-Z]/.test(name) && PRIVATE_PART.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")));

export interface PSpan {
  /** 32 hex characters. */
  traceId: string;
  /** 16 hex characters. */
  spanId: string;
  parentId?: string;
  /** A span of another trace this one continues: a browser request's span links the server's span that answered it. */
  link?: { traceId: string; spanId: string };
  name: string;
  kind: (typeof SPAN_KINDS)[number];
  /** A short operation class: http, db, pageload, navigation, render, queue, function... */
  op?: string;
  /** Epoch milliseconds (may hold fractions) and the duration in milliseconds. */
  start: number;
  ms: number;
  status: "ok" | "error";
  service?: string;
  attrs?: Partial<Record<SpanAttr, string | number | boolean>>;
}

export interface PLog {
  ts: number;
  level: Level;
  body: string;
  attrs?: Record<string, string | number | boolean>;
  traceId?: string;
  spanId?: string;
}

export const METRIC_TYPES = ["counter", "gauge", "distribution"] as const;
export interface PMetric {
  name: string;
  type: (typeof METRIC_TYPES)[number];
  value: number;
  unit?: string;
  tags?: Record<string, string>;
  ts: number;
}

export const CHECKIN_STATUSES = ["in_progress", "ok", "error"] as const;
/** One report of a scheduled job: it started, it finished, or it failed. */
export interface PCheckIn {
  /** The job's name as the app gave it: lowercase letters, digits, `-` and `_`. */
  slug: string;
  status: (typeof CHECKIN_STATUSES)[number];
  /** Ties a job's start to its end. */
  id?: string;
  /** How long the job ran. */
  ms?: number;
  ts: number;
  /** When the job is expected: sets the monitor up, or changes it. */
  config?: {
    schedule?: { type: "crontab"; value: string } | { type: "interval"; value: number; unit: "minute" | "hour" | "day" | "week" | "month" };
    /** Minutes a start may be late before the job counts as missed. */
    marginMin?: number;
    /** Minutes a run may take before it counts as failed. */
    maxRuntimeMin?: number;
    timezone?: string;
  };
}

export const SESSION_STATUSES = ["ok", "errored", "crashed", "abnormal"] as const;
/** Sessions of a release that ended one way: release health. */
export interface PSession {
  status: (typeof SESSION_STATUSES)[number];
  count: number;
  ts: number;
  /**
   * A later update of sessions already counted as ok when they started (a Sentry SDK sends one when a session's first
   * error or its crash happens): they move from ok to `status`, they are not new sessions. Never set for ok without
   * `sid`; with `sid`, set on every record after the session's first (used only where session ids cannot be kept).
   */
  update?: true;
  /**
   * A one-way digest (32 hex characters) of one Sentry session's id, the SDK's random session id (never a user's; the
   * id itself is not kept): its records are counted once, and a later record moves it to a worse outcome (releases.ts
   * "Sessions with an id"). `count` is then 1.
   */
  sid?: string;
}

export const VITALS = ["LCP", "INP", "CLS", "FCP", "TTFB", "FREEZE", "MEM", "RENDERS"] as const;
/**
 * One page-speed measurement with what caused it. LCP, INP, FCP, TTFB and FREEZE (the page did not respond) are
 * milliseconds, CLS is its score, MEM is megabytes of script memory, RENDERS is the most renders a framework made in
 * one second.
 */
export interface PVital {
  name: (typeof VITALS)[number];
  value: number;
  /**
   * The page's route. Empty only with `traceId`: the SDK sent the measurement without its page (a Sentry SDK's LCP, CLS
   * and INP spans, sent after the page load's own span), and the vitals store takes the route of that trace's root
   * (perf.ts routeVitals) or drops it.
   */
  route: string;
  /** The trace it was measured in, only when `route` is empty: used to find the route, never stored. */
  traceId?: string;
  ts: number;
  device?: "mobile" | "tablet" | "desktop";
  /** The element behind it as a short selector (tag, id, test id, classes), never its text. */
  target?: string;
  /** The file behind it (an image for LCP), as a frame's file is kept. */
  file?: string;
  /** Its parts in milliseconds: LCP {ttfb, loadDelay, loadTime, renderDelay}, INP {inputDelay, processing, presentation}. */
  parts?: Record<string, number>;
  /** The scripts that held the page up, longest first. */
  scripts?: { file?: string; fn?: string; ms: number }[];
}

/** One request's records, cleaned. */
export interface PBatch {
  source: Source;
  sdk: string | null;
  service: string | null;
  release: string | null;
  environment: string | null;
  platform: string | null;
  errors: PError[];
  spans: PSpan[];
  logs: PLog[];
  metrics: PMetric[];
  checkins: PCheckIn[];
  sessions: PSession[];
  vitals: PVital[];
  /** Records left out because a limit was reached or a record was not valid, by kind. */
  dropped: Record<string, number>;
}

/** Its errors are also kept where the app's owner looks first (stores.ts problemsStore). */
export const alsoProblems = (b: PBatch): boolean => b.errors.length > 0 && b.source !== "browser" && b.source !== "sentry";

// --------------------------------------------------------------------------------------------- small helpers

type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined);
const num = (v: unknown, min: number, max: number): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
const int = (v: unknown, min: number, max: number): number | undefined => {
  const n = num(v, min, max);
  return n === undefined ? undefined : Math.round(n);
};

/**
 * How much of a string is read for a field kept at `max` characters: four times as much and a little more, so what
 * scrubbing takes out (an address becomes `<url>`) still leaves `max` to keep, and no more than TEXT_MAX. The scrub's
 * time follows what is read, so a batch of short fields costs little however long the strings sent were.
 */
const windowFor = (max: number): number => Math.min(TEXT_MAX, max * 4 + 256);

/** A name as it is kept (a type, a service, a release, a metric): one line, addresses out, cut. */
export const cleanName = (v: unknown, max = NAME_MAX): string | undefined => {
  const s = line(v, windowFor(max));
  return (s && cut(scrubName(s), max)) || undefined;
};

/** An IPv4 address, not a part of a longer dotted number or of a name (v1.2.3.4). */
const IPV4 = /(?<![0-9A-Za-z_.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![0-9A-Za-z_]|\.\d)/g;
/** What may be an IPv6 address (hex digits and colons, an IPv4 address at the end): one try per run of them. */
const IPV6_LIKE = /(?<![0-9A-Za-z_:.])(?=[0-9A-Fa-f]{0,4}:)[0-9A-Fa-f:]{2,45}(?:\.\d{1,3}){0,3}(?![0-9A-Za-z_:])/g;
/** An IPv6 address written in full or with `::`, also with a port behind it (uvicorn writes no brackets). */
const IPV6 = /^(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?::\d{1,5})?|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?(?::\d{5})?)$/i;
/** `<ip>` for each IP address in a text. A time (12:30:45) or a name with `::` and no digit in it (add::bee) is none. */
const noIps = (s: string): string => {
  const t = s.includes(":") ? s.replace(IPV6_LIKE, (m) => (/\d/.test(m) && IPV6.test(m.replace(/:\d{1,3}(?:\.\d{1,3}){3}$/, ":0")) ? "<ip>" : m)) : s;
  return t.includes(".") ? t.replace(IPV4, "<ip>") : t;
};

/** How much of a text is looked at for a traceback. */
const TRACE_READ = 8000;
/**
 * A Python traceback's `File "...", line 3, in charge` with the lines under it that are the app's source (indented
 * further, up to the next File line), also with its line breaks written as `\n` (a log line that is JSON).
 */
const PY_SOURCE =
  /(File \\{0,3}"[^"\n]{1,500}", line \d{1,9}(?:(?!\\n)[^\n]){0,300})(?:(?:\n|\\n)(?![ \t]{0,200}File \\{0,3}")[ \t]{4,200}(?:(?!\\n)[^\n]){0,2000}){1,40}/g;
/** A text without the source lines of a Python traceback in it; anything else as it is. */
const noSource = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  const at = v.indexOf('", line ');
  if (at < 0 || at > TRACE_READ) return v;
  // a longer text ends at a line break, so no half of a word is left at its end
  const head = v.length > TRACE_READ ? v.slice(0, v.lastIndexOf("\n", TRACE_READ) + 1 || TRACE_READ) : v;
  return head.replace(PY_SOURCE, "$1");
};

/** Text the app wrote as it is kept: one line, scrubbed on a best effort, IP addresses and source lines out, cut. */
export const cleanText = (v: unknown, max: number): string | undefined => {
  const s = line(noSource(v), windowFor(max));
  return (s && cut(noIps(scrub(s)), max)) || undefined;
};

/** A trace id (32 hex) or a span id (16 hex) in lower case; undefined for anything else, all zeros included. */
export const hexId = (v: unknown, len: 16 | 32): string | undefined => {
  if (typeof v !== "string" || v.length !== len) return undefined;
  const s = v.toLowerCase();
  return /^[0-9a-f]+$/.test(s) && !/^0+$/.test(s) ? s : undefined;
};

const FNV_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;
/** FNV-1a, 64 bits, from `offset`, as 16 hex characters. */
const fnv64 = (s: string, offset: bigint): string => {
  let h = offset;
  for (let i = 0; i < s.length; i++) h = ((h ^ BigInt(s.charCodeAt(i))) * FNV_PRIME) & MASK64;
  return h.toString(16).padStart(16, "0");
};
/**
 * What is kept of a session id: two FNV-1a passes (different offsets) over it, 128 bits as 32 hex characters. One way
 * (the stores never see the id); not a secret, only a counting key, so a non-cryptographic hash is enough.
 */
export const sidDigest = (id: string): string => fnv64(`a:${id}`, 0xcbf29ce484222325n) + fnv64(`b:${id}`, 0x84222325cbf29ce4n);

/** A record's time in epoch milliseconds: the SDK's when it lies near the collector's clock, else the collector's. */
export const cleanTime = (v: unknown, now: number): number => {
  const t = num(v, 0, Number.MAX_SAFE_INTEGER);
  return t !== undefined && t >= now - PAST_MS && t <= now + AHEAD_MS ? t : now;
};

/** A part of a path that names one thing, not a kind of thing (a number, an id, an address, a phone number). */
const ID_PART = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f-]{32,}|[a-z0-9_-]{24,}|.*(?:@|%40).*|(?:\+|%2B)\d{5,}|\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7})$/i;
/** `v1` and the V2 of getOrdersV2: a version, not a part of an id. */
const VERSION_PART = /(?<![A-Za-z0-9])v\d{1,3}(?![A-Za-z0-9])|(?<=[a-z])V\d{1,2}(?![a-z0-9])/g;
/** A file that a page loads by name: its build's hash is a part of the name, not an id. */
const ASSET_PART = /\.(?:m?js|cjs|css|map|json|html?|wasm|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf)$/i;
/**
 * A part of 16 characters or more that mixes its characters as a random one does: small letters, capitals and digits
 * change at least once in four (cus_NffrFeUfNV2Hib, a nanoid, a token with dots). The words of a method's or a file's
 * name are longer than that (shop.v1.OrderService, getUserProfile).
 */
const looksRandom = (p: string): boolean => {
  const s = p.slice(0, 200).replace(/%[0-9a-f]{2}/gi, "");
  if (s.length < 16 || ASSET_PART.test(s)) return false;
  const t = s.replace(/^[a-z]{2,8}_/, "").replace(VERSION_PART, "");
  return (t.match(/[a-z](?=[A-Z0-9])|[0-9](?=[A-Za-z])|[A-Z](?=[0-9])/g)?.length ?? 0) * 4 >= t.length;
};
/** A part as it is kept: `:id` for one that names one thing, a signed token (eyJ...) and a setting (`token=...`) included. */
const routePart = (p: string): string =>
  !/^[:{[*<]/.test(p) && (ID_PART.test(p) || (p.length >= 16 && p.startsWith("eyJ")) || (p.includes("=") && !p.includes("(")) || looksRandom(p)) ? ":id" : cut(p, 60);

/**
 * A route as it is kept: the path only (no host, query, fragment or `;` parameters), at most 12 parts of at most 60
 * characters, a part that names one thing as `:id`. A route template (`/users/:id`, `/users/{id}`, `/users/[id]`)
 * stays as it is.
 */
export const cleanRoute = (v: unknown): string | undefined => {
  let s = line(v);
  if (!s) return undefined;
  s = s.replace(/^[a-z][a-z0-9+.-]{0,30}:\/\/[^/?#]{0,300}/i, "");
  const end = s.search(/[?#]/);
  if (end >= 0) s = s.slice(0, end);
  const parts = s
    .split("/")
    .map((p) => p.split(";", 1)[0]!)
    .filter(Boolean)
    .slice(0, 12)
    .map(routePart);
  return `/${parts.join("/")}`;
};

/** A word between double quotes that can be a table's or a column's name ("orders"). */
const QUOTED_NAME = /^"[A-Za-z_][A-Za-z0-9_.]{0,62}"$/;
/** Databases whose statements write text between double quotes (MySQL's default, BigQuery, MongoDB's JSON). */
const QUOTES_TEXT = /mysql|mariadb|tidb|mongo|couch|elastic|opensearch|neo4j|bigquery|hive|spark/i;
/** Databases in which a `#` starts a comment whatever follows it. */
const HASH_COMMENTS = /mysql|mariadb|tidb|bigquery/i;
/** Databases in which double quotes only ever hold a name, and `#` is an operator or part of a name (Oracle's `serial#`). SQLite takes text in double quotes too. */
const STANDARD_SQL = /postgres|pgsql|cockroach|redshift|timescale|yugabyte|oracle|mssql|sqlserver|sql_server/i;
/** Stores whose statement is a command and its arguments: what follows the command is a key or a value. */
const COMMANDS = /redis|valkey|keydb|dragonfly|memcache/i;
/** What stands before a value and not before a name: a comparison, a JSON key's colon (not a `::` cast), a bracket. */
const BEFORE_VALUE = /(?:[=<>[]|(?<!:):|\b(?:like|ilike|regexp|rlike))$/i;
/** How a PostgreSQL dollar quote opens and closes: `$$` or `$tag$`. */
const DOLLAR_QUOTE = /\$(?:[A-Za-z_][A-Za-z0-9_]{0,62})?\$/y;

/** Whether the quoted word `q` names something: `before` is the statement up to it, `after` what follows it. */
const namesColumn = (q: string, before: string, after: string, quotesText: boolean): boolean => {
  if (!QUOTED_NAME.test(q)) return false;
  const next = after.trimStart();
  if (next[0] === ":" && next[1] !== ":") return true; // a JSON key
  return !quotesText && (next[0] === "." || !BEFORE_VALUE.test(before.trimEnd()));
};

/**
 * A statement without its comments and with `?` for each quoted value. It is read once from the start, so a quote
 * inside a comment or inside the other kind of quote opens nothing, and a value with no end (a statement cut short)
 * goes up to the end. Databases differ on whether `\'` ends a value: it is read as MySQL reads it, and when the quotes
 * then do not come out even, everything from the first such value on is one `?`. Quoted names stay (namesColumn).
 */
function withoutValues(s: string, db: string): string {
  const n = s.length;
  // a backtick says MySQL, unless the database is one in which it can only be part of a text
  const standard = STANDARD_SQL.test(db);
  const quotesText = QUOTES_TEXT.test(db) || (!standard && s.includes("`")) || /^\s{0,200}[[{]/.test(s);
  const hash = HASH_COMMENTS.test(db) ? /[^]/ : standard ? null : /[ \t]/;
  let out = "";
  let from = 0;
  /** Where `out` stood at the first thing that may have been read wrongly; -1 for none. */
  let doubt = -1;
  for (let i = 0; i < n; ) {
    const c = s[i]!;
    const next = s[i + 1];
    let end: number;
    let put = "?";
    if (c === "'" && /(?:^|[^A-Za-z0-9_$])n?q$/i.test(s.slice(Math.max(0, i - 3), i))) {
      // Oracle's q'[it's]': what ends it is the bracket's other half, so nothing after it is read
      return `${doubt < 0 ? out + s.slice(from, i) : out.slice(0, doubt)}?`;
    }
    if (c === "'" || c === '"' || c === "`") {
      let sure = true;
      let j = i + 1;
      while (j < n && (s[j] !== c || s[j + 1] === c)) {
        const escape = s[j] === "\\" && c !== "`";
        if (escape && s[j + 1] === c) sure = false;
        j += escape || s[j] === c ? 2 : 1;
      }
      out += s.slice(from, i);
      if (!sure && doubt < 0) doubt = out.length;
      if (j >= n && doubt >= 0) return `${out.slice(0, doubt)}?`;
      end = Math.min(j + 1, n);
      const q = s.slice(i, end);
      if (j < n && (c === "`" ? q.length <= 130 && !/['"?]/.test(q) : c === '"' && namesColumn(q, out.slice(-40), s.slice(end, end + 40), quotesText))) put = q;
    } else if ((c === "-" && next === "-") || (c === "#" && hash?.test(next ?? " "))) {
      const eol = s.slice(i).search(/[\r\n]/);
      if (eol < 0 && doubt < 0 && !out.trim() && !s.slice(from, i).trim()) {
        // a comment in front and no line break: the statement was put on one line, so where the comment ends is not known
        doubt = 0;
        i += c === "#" ? 1 : 2;
        continue;
      }
      // after a quote that may have been read wrongly, this may stand inside a text
      if (doubt >= 0) return `${out.slice(0, doubt)}?`;
      out += s.slice(from, i);
      end = eol < 0 ? n : i + eol;
      put = " ";
    } else if (c === "/" && next === "*") {
      if (doubt >= 0) return `${out.slice(0, doubt)}?`;
      out += s.slice(from, i);
      const close = s.indexOf("*/", i + 2);
      end = close < 0 ? n : close + 2;
      put = " ";
    } else {
      DOLLAR_QUOTE.lastIndex = i;
      const tag = c === "$" && !(i > 0 && /[A-Za-z0-9_$]/.test(s[i - 1]!)) ? DOLLAR_QUOTE.exec(s)?.[0] : undefined;
      if (!tag) {
        i++;
        continue;
      }
      out += s.slice(from, i);
      const close = s.indexOf(tag, i + tag.length);
      end = close < 0 ? n : close + tag.length;
    }
    out += put;
    i = from = end;
  }
  return out + s.slice(from);
}

/**
 * A command of a key-value store: its name, and of its first argument the word before a colon (`GET cart:?`), which
 * says what kind of key it is. No argument of a command that signs in or sets the server up is read.
 */
function commandShape(s: string): string {
  const m = /^\s{0,200}([A-Za-z][A-Za-z0-9._-]{0,40})(?:$|\s{1,200}(\S{0,200}))/.exec(s);
  if (!m) return "";
  if (!m[2]) return m[1]!;
  const kind = /^(?:auth|hello|acl|config|migrate|echo)$/i.test(m[1]!) ? undefined : /^[A-Za-z][A-Za-z_-]{0,30}:/.exec(m[2])?.[0];
  return `${m[1]} ${kind ?? ""}?`;
}

/**
 * A database statement without its values: comments go, quoted text and numbers become `?`, a list of them one `?`,
 * cut to 300 characters. What is left names tables and columns, never a row's values. `db`: the database's name when
 * it is known, for what double quotes mean there. packages/node/src/db.ts has the same rules: change both.
 */
export const sqlShape = (v: unknown, db = ""): string | undefined => {
  if (typeof v !== "string") return undefined;
  const raw = v.slice(0, TEXT_MAX);
  const s = line(COMMANDS.test(db) || /^\s{0,200}(?:auth|hello)\s/i.test(raw) ? commandShape(raw) : withoutValues(raw, db));
  if (!s) return undefined;
  const shaped = s
    .replace(/\b0x[0-9a-f]{1,64}\b/gi, "?")
    // a placeholder ($1) before the numbers, so "$12" is one "?", not "$?" or "??"
    .replace(/\$\d{1,4}\b/g, "?")
    .replace(/(?<![A-Za-z0-9_$.])-?\d{1,40}(?:\.\d{1,40})?(?:e[+-]?\d{1,4})?\b/gi, "?")
    .replace(/\(\s?\?(?:\s?,\s?\?){1,2000}\s?\)/g, "(?)");
  return cut(scrub(shaped), 300) || undefined;
};

/** One piece of a selector: ` > `, a tag, `#id`, `.class`, a test id, or a child's number. */
const TARGET_PIECE = / ?> ?| ?[#.][A-Za-z0-9_-]{1,100}|[A-Za-z][A-Za-z0-9_-]{0,99}|\[data-testid=(["']?)[A-Za-z0-9_ .:/#-]{1,100}\1\]|:nth-(?:child|of-type)\(\d{1,4}\)/y;

/**
 * A short selector for an element (tags, #id, [data-testid], .classes, `>`): no text, no attribute values but a test
 * id. An attribute is passed over up to the bracket that closes it, not one inside its quotes; words behind a space
 * are text, not a selector, so reading stops there.
 */
export const cleanTarget = (v: unknown): string | undefined => {
  const s = line(v);
  if (!s) return undefined;
  let out = "";
  for (let i = 0; i < s.length && out.length <= 100; ) {
    TARGET_PIECE.lastIndex = i;
    const piece = TARGET_PIECE.exec(s)?.[0];
    if (piece) {
      // a tag stands first or behind a `>`; a word anywhere else is not one
      if (!/^[A-Za-z]/.test(piece) || !out || /> ?$/.test(out)) out += piece;
      i += piece.length;
    } else if (s[i] === "[") {
      let quote = "";
      for (i++; i < s.length && (quote || s[i] !== "]"); i++) {
        if (quote ? s[i] === quote : s[i] === '"' || s[i] === "'") quote = quote ? "" : s[i]!;
      }
      i++;
    } else if (s[i] === " ") break;
    else i++;
  }
  return cut(out, 100) || undefined;
};

const LEVEL_ALIASES: Record<string, Level> = { warn: "warning", critical: "fatal", err: "error", log: "info", notice: "info" };
export const cleanLevel = (v: unknown, fallback: Level): Level => {
  if (typeof v !== "string") return fallback;
  const s = v.toLowerCase();
  return oneOf(s, LEVELS) ?? LEVEL_ALIASES[s] ?? fallback;
};

// --------------------------------------------------------------------------------------------- cleaners

/** Frames as they are kept: the last FRAMES_MAX, each with a function or a file. */
export function cleanFrames(v: unknown, fnMax = 100): PFrame[] {
  const out: PFrame[] = [];
  for (const f0 of arr(v).slice(-FRAMES_MAX)) {
    const f = obj(f0);
    const fn = cleanName(f.fn, fnMax);
    const file = filePath(f.file);
    if (!fn && !file) continue;
    const ln = int(f.line, 1, 9_999_999);
    const col = int(f.col, 1, 9_999_999);
    out.push({ ...(fn ? { fn } : {}), ...(file ? { file } : {}), ...(ln ? { line: ln } : {}), ...(ln && col ? { col } : {}), ...(f.app === true ? { app: true as const } : {}) });
  }
  return out;
}

function cleanCrumbs(v: unknown, screens = false): PCrumb[] {
  const out: PCrumb[] = [];
  for (const c0 of arr(v).slice(-CRUMBS_MAX)) {
    const c = obj(c0);
    const kind = oneOf(c.kind, CRUMB_KINDS) ?? "other";
    const raw = kind === "nav" && !screens ? cleanRoute(c.label) : kind === "request" ? requestLabel(c.label) : kind === "click" || kind === "input" ? cleanTarget(c.label) : cleanName(c.label, 60);
    if (!raw) continue;
    const status = int(c.status, 0, 999);
    const ms = int(c.ms, 0, 3_600_000);
    out.push({ ago: int(c.ago, 0, 3_600_000) ?? 0, kind, label: raw, ...(status !== undefined ? { status } : {}), ...(ms !== undefined ? { ms } : {}) });
  }
  return out;
}

/** "GET /api/orders/123?x=1" as "GET /api/orders/:id". */
function requestLabel(v: unknown): string | undefined {
  const s = line(v);
  if (!s) return undefined;
  const m = /^([A-Za-z]{1,10})\s+(\S{1,2000})/.exec(s);
  const route = cleanRoute(m ? m[2] : s);
  return route ? cut(`${m ? m[1]!.toUpperCase() : "GET"} ${route}`, NAME_MAX) : undefined;
}

/**
 * GenClass's own kits for apps with no web page (sdks/). Their places are screens with a name, and their stacks are
 * places in a program, whose functions and lines are in the build's uploaded map (sourcemaps.ts resolveNative).
 */
export const isAppSdk = (sdk: string | null | undefined): boolean => /^genclass-(?:apple|android)\//.test(sdk ?? "");
/** The one of them whose names are Java's, with the whole package in front until resolveNative has shortened them. */
export const isAndroidSdk = (sdk: string | null | undefined): boolean => (sdk ?? "").startsWith("genclass-android/");
const JAVA_NAME_MAX = 240;

/**
 * One error as it is kept; null without a type and a message. `screens`: its places are an app's screens, not paths.
 * `java`: its names may be long, because they are looked up and shortened before they are stored.
 */
export function cleanError(raw: unknown, now: number, screens = false, java = false): PError | null {
  const e = obj(raw);
  const message = cleanText(e.message, MESSAGE_MAX) ?? null;
  const type = cleanName(e.type, java ? JAVA_NAME_MAX : 60) ?? (message ? "Error" : undefined);
  if (!type) return null;
  const frames = cleanFrames(e.frames, java ? JAVA_NAME_MAX : undefined);
  const route = screens ? cleanName(e.route, 60) : cleanRoute(e.route);
  const traceId = hexId(e.traceId, 32);
  const spanId = hexId(e.spanId, 16);
  const rec = typeof e.rec === "string" && /^[0-9a-f]{16}$/.test(e.rec) ? e.rec : undefined;
  const recAt = rec ? int(e.recAt, 0, 4 * 3_600_000) : undefined;
  const crumbs = cleanCrumbs(e.crumbs, screens);
  const ids: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(obj(e.debugIds))) {
    if (n++ >= FRAMES_MAX) break;
    const file = filePath(k);
    if (file && typeof v === "string" && /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(v)) ids[file] = v.toLowerCase();
  }
  const template = cleanText(e.template, MESSAGE_MAX);
  const fingerprint = arr(e.fingerprint)
    .slice(0, 4)
    .map((p) => cleanName(p, 80))
    .filter((p): p is string => !!p);
  return {
    type,
    message,
    level: cleanLevel(e.level, "error"),
    handled: typeof e.handled === "boolean" ? e.handled : null,
    frames,
    ts: cleanTime(e.ts, now),
    ...(route ? { route } : {}),
    ...(traceId ? { traceId } : {}),
    ...(traceId && spanId ? { spanId } : {}),
    ...(rec ? { rec } : {}),
    ...(rec && recAt !== undefined ? { recAt } : {}),
    ...(e.first === true ? { first: true as const } : {}),
    ...(crumbs.length ? { crumbs } : {}),
    ...(Object.keys(ids).length ? { debugIds: ids } : {}),
    ...(fingerprint.length ? { fingerprint } : {}),
    ...(template ? { template } : {}),
  };
}

/** A span attribute's value as it is kept, by its short name. */
function attrValue(key: SpanAttr, v: unknown, db = ""): string | number | boolean | undefined {
  switch (key) {
    case "route":
      return cleanRoute(v);
    case "db.query":
      return sqlShape(v, db);
    case "status":
      return int(typeof v === "string" ? Number(v) : v, 0, 999);
    case "rows":
    case "bytes":
    case "retry":
      return int(typeof v === "string" ? Number(v) : v, 0, Number.MAX_SAFE_INTEGER);
    case "cold":
      return typeof v === "boolean" ? v : undefined;
    case "host": {
      const s = line(v);
      const host = s && /^[A-Za-z0-9.-]{1,253}/.exec(s.replace(/^[a-z][a-z0-9+.-]{0,30}:\/\//i, "").replace(/^[^@/]{0,200}@/, ""));
      // a host's name only: an IP address is never kept
      return host && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host[0]) ? host[0].toLowerCase() : undefined;
    }
    case "method": {
      const s = line(v);
      return s && /^[A-Za-z]{1,10}$/.test(s) ? s.toUpperCase() : undefined;
    }
    default:
      return cleanName(v, 80);
  }
}

/** The database an attribute list names, for its statement's rules; "" when it names none. */
const dbOf = (o: Obj): string => {
  for (const x of [o.db, o["db.system.name"], o["db.system"]]) if (typeof x === "string" && x) return x.slice(0, 40);
  return "";
};

/**
 * The attributes of a span that are kept: SPAN_ATTRS names (or the OpenTelemetry names in OTEL_ATTRS), cleaned. For a
 * server's or a consumer's span (`kind`) net.peer.name is the client, not the server's host: it is dropped.
 */
export function cleanAttrs(v: unknown, kind?: unknown): PSpan["attrs"] {
  const out: Partial<Record<SpanAttr, string | number | boolean>> = {};
  let seen = 0;
  let address: unknown;
  for (const [k, val] of Object.entries(obj(v))) {
    if (seen++ >= 200) break;
    // own names only: "__proto__" or "constructor" is no attribute of ours
    const key = (SPAN_ATTRS as readonly string[]).includes(k) ? (k as SpanAttr) : Object.hasOwn(OTEL_ATTRS, k) ? OTEL_ATTRS[k] : undefined;
    if (Object.hasOwn(ADDRESS_ATTRS, k) && (address === undefined || k === "url.template")) address = val;
    if (!key || out[key] !== undefined || (k === "net.peer.name" && (kind === "server" || kind === "consumer"))) continue;
    const kept = attrValue(key, val, key === "db.query" ? dbOf(obj(v)) : "");
    if (kept !== undefined && kept !== "") out[key] = kept;
  }
  // a client span that names only its address (an OpenTelemetry fetch span: url.full): its route and host from it
  if (address !== undefined) {
    if (out.route === undefined) {
      const route = attrValue("route", address);
      if (route !== undefined && route !== "") out.route = route;
    }
    if (out.host === undefined && typeof address === "string" && /^[a-z][a-z0-9+.-]{0,30}:\/\//i.test(address)) {
      const host = attrValue("host", address);
      if (host !== undefined && host !== "") out.host = host;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** One span as it is kept; null without valid ids or a name. */
export function cleanSpan(raw: unknown, now: number): PSpan | null {
  const s = obj(raw);
  const traceId = hexId(s.traceId, 32);
  const spanId = hexId(s.spanId, 16);
  const attrs = cleanAttrs(s.attrs, s.kind);
  // a short operation class, as the Sentry and OTLP adapters keep it: the first part of a dotted op ("http.server" is "http")
  const op = cleanName(typeof s.op === "string" ? s.op.split(".", 1)[0].toLowerCase() : s.op, 24);
  // an HTTP span's name is its method and route when it has them: a name an SDK built from a raw address is not kept
  const http = attrs?.method && attrs.route ? `${attrs.method} ${attrs.route}` : undefined;
  // a database span's is its statement's shape; without a statement its name may be one, so it is read as one
  const db = op === "db" || attrs?.db !== undefined;
  const dbName = (): string | undefined => (typeof s.name === "string" && s.name.trim() ? (sqlShape(s.name, dbOf(obj(s.attrs))) ?? String(attrs?.db ?? "db")) : undefined);
  const name = http ?? (db ? ((attrs?.["db.query"] as string | undefined) ?? dbName()) : cleanText(s.name, NAME_MAX));
  if (!traceId || !spanId || !name) return null;
  const parentId = hexId(s.parentId, 16);
  const l = obj(s.link);
  const linkTrace = hexId(l.traceId, 32);
  const linkSpan = hexId(l.spanId, 16);
  const start = num(s.start, 0, Number.MAX_SAFE_INTEGER);
  const service = cleanName(s.service, 60);
  return {
    traceId,
    spanId,
    ...(parentId && parentId !== spanId ? { parentId } : {}),
    ...(linkTrace && linkSpan ? { link: { traceId: linkTrace, spanId: linkSpan } } : {}),
    name: cut(name, NAME_MAX),
    kind: oneOf(s.kind, SPAN_KINDS) ?? "internal",
    ...(op ? { op } : {}),
    start: start !== undefined && start >= now - PAST_MS && start <= now + AHEAD_MS ? start : now,
    ms: num(s.ms, 0, 86_400_000) ?? 0,
    status: s.status === "error" ? "error" : "ok",
    ...(service ? { service } : {}),
    ...(attrs ? { attrs } : {}),
  };
}

/**
 * A small set of named values (a log's attributes, a metric's tags): short keys, scrubbed or numeric values. One
 * that says it holds something private (privateName) is dropped, whichever SDK sent it.
 */
function cleanPairs(v: unknown, max: number, textOnly: boolean): Record<string, string | number | boolean> | undefined {
  const out: Record<string, string | number | boolean> = {};
  let kept = 0;
  let seen = 0;
  for (const [k, val] of Object.entries(obj(v))) {
    if (seen++ >= 200 || kept >= max) break;
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/.test(k) || privateName(k)) continue;
    let x: string | number | boolean | undefined;
    if (typeof val === "string") x = cleanText(val, textOnly ? 60 : 200);
    else if (!textOnly && typeof val === "number" && Number.isFinite(val)) x = val;
    else if (!textOnly && typeof val === "boolean") x = val;
    else if (textOnly && (typeof val === "number" || typeof val === "boolean")) x = String(val);
    if (x === undefined) continue;
    out[k] = x;
    kept++;
  }
  return kept ? out : undefined;
}

/** One log line as it is kept; null without a body. */
export function cleanLog(raw: unknown, now: number): PLog | null {
  const l = obj(raw);
  const body = cleanText(l.body, LOG_BODY_MAX);
  if (!body) return null;
  const attrs = cleanPairs(l.attrs, ATTRS_MAX, false);
  const traceId = hexId(l.traceId, 32);
  const spanId = hexId(l.spanId, 16);
  return { ts: cleanTime(l.ts, now), level: cleanLevel(l.level, "info"), body, ...(attrs ? { attrs } : {}), ...(traceId ? { traceId } : {}), ...(traceId && spanId ? { spanId } : {}) };
}

/** One metric point as it is kept; null without a name or a finite value. */
export function cleanMetric(raw: unknown, now: number): PMetric | null {
  const m = obj(raw);
  const name = typeof m.name === "string" && /^[A-Za-z_][A-Za-z0-9_.:/-]{0,99}$/.test(m.name) ? m.name : undefined;
  const value = num(m.value, -Number.MAX_VALUE, Number.MAX_VALUE);
  if (!name || value === undefined) return null;
  const unit = typeof m.unit === "string" && /^[A-Za-z%/_.{}0-9-]{1,24}$/.test(m.unit) ? m.unit : undefined;
  const tags = cleanPairs(m.tags, 8, true) as Record<string, string> | undefined;
  return { name, type: oneOf(m.type, METRIC_TYPES) ?? "counter", value, ...(unit ? { unit } : {}), ...(tags ? { tags } : {}), ts: cleanTime(m.ts, now) };
}

/** Characters of a job's name that are read, of which 50 are kept: the patterns that shape it never see a longer text. */
const SLUG_READ = 200;

/** One check-in as it is kept; null without a valid slug or status. */
export function cleanCheckIn(raw: unknown, now: number): PCheckIn | null {
  const c = obj(raw);
  const slug = typeof c.slug === "string" ? c.slug.slice(0, SLUG_READ).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) : "";
  const status = oneOf(c.status, CHECKIN_STATUSES);
  if (!slug || !status) return null;
  const id = typeof c.id === "string" && /^[0-9a-f-]{8,36}$/i.test(c.id) ? c.id.toLowerCase().replace(/-/g, "") : undefined;
  const ms = int(c.ms, 0, 30 * 86_400_000);
  const cfg = obj(c.config);
  const sch = obj(cfg.schedule);
  let schedule: NonNullable<PCheckIn["config"]>["schedule"];
  if (sch.type === "crontab" && typeof sch.value === "string" && /^[0-9A-Za-z*/,\-? #LW]{1,100}(?: [0-9A-Za-z*/,\-?#LW]{1,40}){4,5}$|^@(?:yearly|annually|monthly|weekly|daily|midnight|hourly)$/.test(sch.value.trim())) {
    schedule = { type: "crontab", value: sch.value.trim() };
  } else if (sch.type === "interval") {
    const value = int(sch.value, 1, 100_000);
    const unit = oneOf(sch.unit, ["minute", "hour", "day", "week", "month"] as const);
    if (value && unit) schedule = { type: "interval", value, unit };
  }
  const marginMin = int(cfg.marginMin, 1, 40_320);
  const maxRuntimeMin = int(cfg.maxRuntimeMin, 1, 40_320);
  const timezone = typeof cfg.timezone === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(cfg.timezone) ? cfg.timezone : undefined;
  const config = schedule || marginMin || maxRuntimeMin || timezone ? { ...(schedule ? { schedule } : {}), ...(marginMin ? { marginMin } : {}), ...(maxRuntimeMin ? { maxRuntimeMin } : {}), ...(timezone ? { timezone } : {}) } : undefined;
  return { slug, status, ...(id ? { id } : {}), ...(ms !== undefined ? { ms } : {}), ts: cleanTime(c.ts, now), ...(config ? { config } : {}) };
}

/** Sessions of one outcome as they are kept; null without a valid status. */
export function cleanSession(raw: unknown, now: number): PSession | null {
  const s = obj(raw);
  const status = oneOf(s.status, SESSION_STATUSES);
  if (!status) return null;
  const id = hexId(typeof s.sid === "string" ? s.sid.replace(/-/g, "") : undefined, 32);
  const sid = id ? sidDigest(id) : undefined;
  if (sid) return { status, count: 1, ts: cleanTime(s.ts, now), sid, ...(s.update === true ? { update: true as const } : {}) };
  return { status, count: int(s.count, 1, 1_000_000) ?? 1, ts: cleanTime(s.ts, now), ...(s.update === true && status !== "ok" ? { update: true as const } : {}) };
}

/** One page-speed measurement as it is kept; null without a known name, a value or a route. */
export function cleanVital(raw: unknown, now: number): PVital | null {
  const v = obj(raw);
  const name = oneOf(v.name, VITALS);
  const value = num(v.value, 0, name === "CLS" ? 100 : 3_600_000);
  const route = cleanRoute(v.route);
  const traceId = route ? undefined : hexId(v.traceId, 32);
  if (!name || value === undefined || (!route && !traceId)) return null;
  const target = cleanTarget(v.target);
  const file = filePath(v.file);
  const parts: Record<string, number> = {};
  let n = 0;
  for (const [k, x] of Object.entries(obj(v.parts))) {
    if (n >= 6) break;
    const ms = num(x, 0, 3_600_000);
    if (/^[A-Za-z]{1,20}$/.test(k) && ms !== undefined) {
      parts[k] = Math.round(ms * 100) / 100;
      n++;
    }
  }
  const scripts: NonNullable<PVital["scripts"]> = [];
  for (const s0 of arr(v.scripts).slice(0, 3)) {
    const s = obj(s0);
    const ms = num(s.ms, 0, 3_600_000);
    const f = filePath(s.file);
    const fn = cleanName(s.fn, 100);
    if (ms !== undefined && (f || fn)) scripts.push({ ...(f ? { file: f } : {}), ...(fn ? { fn } : {}), ms: Math.round(ms) });
  }
  const device = oneOf(v.device, ["mobile", "tablet", "desktop"] as const);
  return {
    name,
    value: name === "CLS" ? Math.round(value * 10_000) / 10_000 : Math.round(value * 10) / 10,
    route: route ?? "",
    ...(traceId ? { traceId } : {}),
    ts: cleanTime(v.ts, now),
    ...(device ? { device } : {}),
    ...(target ? { target } : {}),
    ...(file ? { file } : {}),
    ...(n ? { parts } : {}),
    ...(scripts.length ? { scripts } : {}),
  };
}

/**
 * Environments nobody visits, by the names hosts and SDKs give them (Vercel's Sentry integration says "vercel-preview").
 * An environment of any other name, or none, is taken for the live one.
 */
export const NOT_LIVE = /^(?:[a-z]{1,20}-)?(?:dev|development|local|localhost|test|testing|ci|preview|staging|stage|qa)$/i;

/** A batch with its header fields cleaned and no records yet. */
export function emptyBatch(source: Source, head: { sdk?: unknown; service?: unknown; release?: unknown; environment?: unknown; platform?: unknown } = {}): PBatch {
  return {
    source,
    sdk: cleanName(head.sdk, 48) ?? null,
    service: cleanName(head.service, 60) ?? null,
    release: cleanName(head.release, 64) ?? null,
    environment: cleanName(head.environment, 40) ?? null,
    platform: cleanName(head.platform, 24) ?? null,
    errors: [],
    spans: [],
    logs: [],
    metrics: [],
    checkins: [],
    sessions: [],
    vitals: [],
    dropped: {},
  };
}

const KINDS = [
  ["errors", cleanError],
  ["spans", cleanSpan],
  ["logs", cleanLog],
  ["metrics", cleanMetric],
  ["checkins", cleanCheckIn],
  ["sessions", cleanSession],
  ["vitals", cleanVital],
] as const;

/**
 * Raw records of each kind added to a batch through their cleaner, up to LIMITS; what is not valid or is past a
 * limit is counted in `dropped`. An adapter calls this with what it mapped from its dialect.
 */
export function addRecords(batch: PBatch, raw: { [K in keyof typeof LIMITS]?: unknown }, now: number): PBatch {
  const screens = isAppSdk(batch.sdk);
  const java = isAndroidSdk(batch.sdk);
  for (const [kind, clean] of KINDS) {
    const list = batch[kind] as unknown[];
    for (const r of arr(raw[kind])) {
      if (list.length >= LIMITS[kind]) {
        batch.dropped[kind] = (batch.dropped[kind] ?? 0) + 1;
        continue;
      }
      let kept: unknown = null;
      try {
        kept = kind === "errors" ? cleanError(r, now, screens, java) : clean(r, now, screens);
      } catch {
        kept = null;
      }
      if (kept) list.push(kept);
      else batch.dropped[kind] = (batch.dropped[kind] ?? 0) + 1;
    }
  }
  return batch;
}

/**
 * A `genclass-ingest/1` body as a batch: what GenClass's own SDKs post (docs/platform/PROTOCOL.md). null when it is
 * not an object of that schema. `source` is the SDK's own word for where it runs, "other" when it is not a known one.
 */
export function readIngest(body: unknown, now: number): PBatch | null {
  const b = obj(body);
  if (b.schema !== INGEST_SCHEMA) return null;
  const batch = emptyBatch(oneOf(b.source, SOURCES) ?? "other", { sdk: b.sdk, service: b.service, release: b.release, environment: b.environment, platform: b.platform });
  return addRecords(batch, b, now);
}

/** How many records a batch holds. */
export const batchSize = (b: PBatch): number => b.errors.length + b.spans.length + b.logs.length + b.metrics.length + b.checkins.length + b.sessions.length + b.vitals.length;
