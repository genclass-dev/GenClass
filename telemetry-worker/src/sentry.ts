// Errors from apps with no web page, through the Sentry SDK they already have (owner request, 2026-11-29).
//
// @genclass/runtime runs inside a web page. A desktop app, a server, a script or a mobile app has none, so there is
// nothing for it to attach to. Such an app uses a Sentry SDK (there is one for nearly every language and framework)
// and names this collector in the SDK's DSN:
//
//   https://<project key>@genclass.dev/1
//
// The project key (the app's own `gc_` key) stands where Sentry's public key does; the number is not read (an SDK
// refuses a DSN without one). The SDK then posts to POST /api/<number>/envelope/ (an older one to
// /api/<number>/store/), which collector.ts routes here.
//
// Invariants:
// - Only an event that carries an exception or a message is read. Every other item of an envelope (transactions,
//   sessions, replays, profiles, attachments, logs, check-ins, client reports) is skipped: never parsed, never stored.
// - Of such an event only errorRow's fields are kept: the exception's type, its message (200 characters, with URLs,
//   e-mail addresses and the name in a home directory's path taken out), where it was raised, at most 30 stack frames
//   (function, file, line), the level, whether it was handled, and the names of the platform, SDK, release and
//   environment. Never the frames' local variables or source lines, absolute paths, breadcrumbs, the user, the
//   request, tags, extra data, contexts, the server's name or the installed modules, whatever the SDK sent.
// - Nothing is stored for a key that is no app's (collector.ts answers 403), and nothing reaches R2: an error is
//   counted for its app's dashboard only (dashboard.ts aggregate: the error_* counters and the `errors` table,
//   migration 0026).
// - A fact the app reported, never a model finding: errors have their own metrics and list, never `detections`.

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
/** A string as one line (line breaks and tabs, which separate counter keys, become a space); undefined when empty. */
const line = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return s || undefined;
};
const cut = (s: string, n: number): string => [...s].slice(0, n).join("").trim();

/** `/api/<number>/envelope` or `/api/<number>/store`, as an SDK builds it from the DSN (the trailing slash cut). */
export const SENTRY_PATH = /^\/api\/\d{1,20}\/(envelope|store)$/;
/** A request's body as sent (compressed or not), and decoded. An SDK's error with a deep stack is far under both. */
export const SENTRY_MAX_BODY = 1024 * 1024;
export const SENTRY_MAX_DECODED = 4 * 1024 * 1024;
/** Events read from one envelope (an SDK sends one). */
export const SENTRY_MAX_EVENTS = 10;
/** A type and a place together are one counter key (dashboard.ts error_issue: type TAB place, at most 120). */
export const ERROR_TYPE_MAX = 50;
export const ERROR_PLACE_MAX = 68;
export const ERROR_MESSAGE_MAX = 200;
export const ERROR_FRAMES = 30;
export const ERROR_LEVELS = ["fatal", "error", "warning", "info", "debug"];

// --------------------------------------------------------------------------------------------- the request

/** The key a Sentry client names: X-Sentry-Auth's `sentry_key`, else `?sentry_key=`, else the envelope's own DSN. */
export function sentryKey(request: Request, url: URL, header: Obj): string | null {
  const auth = /(?:^|[\s,])sentry_key=([^,\s]+)/.exec(request.headers.get("x-sentry-auth") ?? "");
  if (auth) return auth[1]!;
  const q = url.searchParams.get("sentry_key");
  if (q) return q;
  if (typeof header.dsn !== "string") return null;
  try {
    return decodeURIComponent(new URL(header.dsn).username) || null;
  } catch {
    return null;
  }
}

/** Content-Encoding names and the DecompressionStream format that reads them (zstd has none). */
const FORMATS: Record<string, string> = { gzip: "gzip", "x-gzip": "gzip", deflate: "deflate", br: "brotli" };

/**
 * The body as the client meant it: decoded when the request names a Content-Encoding (sentry-python compresses every
 * envelope: gzip, or Brotli when that package is installed). "unsupported" for an encoding this runtime cannot read,
 * "too large" past `max` decoded bytes (checked while decoding, so a small body cannot unpack into a huge one),
 * "invalid" when the bytes are not what the encoding says.
 */
export async function inflate(raw: Uint8Array, encoding: string | null, max: number): Promise<Uint8Array | "unsupported" | "too large" | "invalid"> {
  const enc = (encoding ?? "").trim().toLowerCase();
  if (!enc || enc === "identity") return raw.byteLength > max ? "too large" : raw;
  let stream: DecompressionStream;
  try {
    if (!FORMATS[enc]) return "unsupported";
    stream = new DecompressionStream(FORMATS[enc] as "gzip");
  } catch {
    return "unsupported";
  }
  const source = new ReadableStream<BufferSource>({
    start(c) {
      c.enqueue(raw as Uint8Array<ArrayBuffer>);
      c.close();
    },
  });
  const reader = source.pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return "too large";
      }
      chunks.push(value);
    }
  } catch {
    return "invalid";
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

export interface Envelope {
  /** The envelope's own header (`event_id`, `dsn`, `sdk`, `sent_at`); {} for the store endpoint. */
  header: Obj;
  /** The parsed payloads of its `event` items, at most SENTRY_MAX_EVENTS; no other item is parsed. */
  events: unknown[];
}

/**
 * Read an envelope: a header line, then per item a header line and a payload (`length` bytes when the item says so,
 * else up to the next line break). null when the first line is not a JSON object. An item that is malformed ends the
 * reading; what was read before it stands.
 */
export function parseEnvelope(bytes: Uint8Array): Envelope | null {
  const dec = new TextDecoder();
  const eol = (from: number): number => {
    const i = bytes.indexOf(10, from);
    return i < 0 ? bytes.length : i;
  };
  const json = (a: number, b: number): unknown => {
    try {
      return JSON.parse(dec.decode(bytes.subarray(a, b)));
    } catch {
      return undefined;
    }
  };
  const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
  let end = eol(0);
  const header = json(0, end);
  if (!isObj(header)) return null;
  const events: unknown[] = [];
  let pos = end + 1;
  while (pos < bytes.length) {
    end = eol(pos);
    if (end === pos) {
      pos++; // an empty line (the optional one at the end)
      continue;
    }
    const item = json(pos, end);
    if (!isObj(item)) break;
    const start = end + 1;
    const len = item.length;
    if (typeof len === "number" && Number.isInteger(len) && len >= 0) {
      end = start + len;
      if (end > bytes.length) break;
    } else {
      end = eol(start);
    }
    if (item.type === "event" && events.length < SENTRY_MAX_EVENTS) {
      const payload = json(start, end);
      if (payload !== undefined) events.push(payload);
    }
    pos = end + 1;
  }
  return { header, events };
}

/** The store endpoint's body, one event as JSON, as an envelope of that event. null when it is not a JSON object. */
export function storeEnvelope(bytes: Uint8Array): Envelope | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return v !== null && typeof v === "object" && !Array.isArray(v) ? { header: {}, events: [v] } : null;
  } catch {
    return null;
  }
}

/** The id the SDK gave its event (32 hex, also written as a UUID), lower case; null when the envelope names none. */
export function eventId(e: Envelope): string | null {
  for (const v of [...e.events.map((p) => obj(p).event_id), e.header.event_id]) {
    const s = typeof v === "string" ? v.replace(/-/g, "").toLowerCase() : "";
    if (/^[0-9a-f]{32}$/.test(s)) return s;
  }
  return null;
}

// --------------------------------------------------------------------------------------------- what is kept

/**
 * A message or a place as it is kept: URLs, e-mail addresses and the name in a home directory's path are taken out
 * (an exception's text often quotes the file or the address it failed on).
 */
export function scrub(s: string): string {
  return s
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|(?:blob|data):[a-z])[^\s'"`<>]*/gi, "<url>")
    .replace(/[^\s'"`<>()@,;:]+@[^\s'"`<>()@,;:]+\.[a-z]{2,}/gi, "<email>")
    .replace(/(^|[^A-Za-z0-9_~])(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/\s'"`<>:]+/g, "$1~");
}

/** One stack frame as it is kept. */
export interface Frame {
  fn?: string;
  file?: string;
  line?: number;
  /** The SDK marked the frame as the app's own code (not a library's). */
  app?: true;
}

/**
 * A frame's file as it is kept: of a URL its path; of a path under a home directory, `~` for that directory; of an
 * absolute path (one under `~` too) its last four parts, which leaves out the names of volumes and folders above the
 * app; of a relative one its last six. At most 120 characters.
 */
function filePath(v: unknown): string | undefined {
  let s = line(v);
  if (!s) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      s = decodeURI(new URL(s).pathname) || s;
    } catch {
      /* keep it as it is */
    }
  }
  s = s.replace(/\\/g, "/").replace(/^(?:[A-Za-z]:)?\/(?:Users|home)\/[^/]+/, "~");
  const parts = s.split("/").filter(Boolean);
  return cut((/^(?:~|(?:[A-Za-z]:)?)\//.test(s) ? parts.slice(-4) : parts.slice(-6)).join("/"), 120) || undefined;
}

/** Frames as they are kept, the caller first and the one that raised last (Sentry's order): the last ERROR_FRAMES. */
function frames(v: unknown): Frame[] {
  const out: Frame[] = [];
  for (const f0 of (Array.isArray(v) ? v : []).slice(-ERROR_FRAMES)) {
    const f = obj(f0);
    const fn = line(f.fn);
    const file = filePath(f.file);
    if (!fn && !file) continue;
    const n = f.line;
    out.push({
      ...(fn ? { fn: cut(fn, 100) } : {}),
      ...(file ? { file } : {}),
      ...(typeof n === "number" && Number.isInteger(n) && n > 0 && n < 10_000_000 ? { line: n } : {}),
      ...(f.app === true ? { app: true as const } : {}),
    });
  }
  return out;
}

/** Where an error was raised, as one line: "function (file)". */
const placeOf = (f: Frame): string => (f.fn && f.file ? `${f.fn} (${f.file})` : (f.fn ?? `(${f.file})`));

/** One kind of error as an app's dashboard keeps it (the `errors` table, migration 0026). */
export interface ErrorRow {
  /** The exception's type ("ValueError"), or "Message" for a message with no exception. */
  type: string;
  /** Where it was raised, "function (file)"; for a message, its text before values were filled in; "(unknown)". */
  place: string;
  message: string | null;
  level: string;
  /** false: the app did not catch it (a crash); null when the SDK did not say. */
  handled: boolean | null;
  stack: Frame[];
  platform: string | null;
  sdk: string | null;
  release: string | null;
  environment: string | null;
}

const name = (v: unknown, n: number): string | null => {
  const s = line(v);
  return s ? cut(s, n) : null;
};

/**
 * One `error` event as the dashboard keeps it, whatever sent it (errorEvent below, or a batch posted to /v1/events by
 * hand: a project key is public): every field is checked and cut here, so applying it twice changes nothing. null
 * without a type.
 */
export function errorRow(e: Obj): ErrorRow | null {
  const type = line(e.type);
  if (!type) return null;
  const message = line(e.message);
  return {
    type: cut(type, ERROR_TYPE_MAX),
    place: cut(scrub(line(e.place) ?? "(unknown)"), ERROR_PLACE_MAX),
    message: message ? cut(scrub(message), ERROR_MESSAGE_MAX) : null,
    level: typeof e.level === "string" && ERROR_LEVELS.includes(e.level) ? e.level : "error",
    handled: typeof e.handled === "boolean" ? e.handled : null,
    stack: frames(e.stack),
    platform: name(e.platform, 24),
    sdk: name(e.sdk, 48),
    release: name(e.release, 64),
    environment: name(e.environment, 40),
  };
}

/**
 * A Sentry event as one `error` event of a batch (`t`, `seq` and errorRow's fields), or null when it is neither an
 * error nor a message (a transaction or another kind posted as an event, or an event that carries neither).
 */
export function errorEvent(payload: unknown, seq: number): Obj | null {
  const e = obj(payload);
  if (typeof e.type === "string" && e.type !== "error" && e.type !== "default") return null;
  const list = Array.isArray(e.exception) ? e.exception : obj(e.exception).values;
  const chain = (Array.isArray(list) ? list : []).map(obj).filter((x) => line(x.type) || line(x.value));
  // a chain of causes is sent oldest first: the last one is the error the app ended with
  const ex = chain[chain.length - 1];
  const entry = obj(e.logentry);
  const msg = obj(e.message);
  const template = line(entry.message) ?? line(msg.message) ?? line(e.message);
  const formatted = line(entry.formatted) ?? line(msg.formatted) ?? template;
  if (!ex && !formatted) return null;
  const sent = ex ? obj(ex.stacktrace).frames : [];
  const stack = frames(
    (Array.isArray(sent) ? sent : []).map((f0) => {
      const f = obj(f0);
      // never abs_path (it names the machine's directories), vars or the source lines around the frame
      return { fn: f.function, file: f.filename ?? f.module, line: f.lineno, app: f.in_app };
    }),
  );
  // the place is the app's own innermost frame; a library's when the SDK marked none as the app's
  const at = [...stack].reverse().find((f) => f.app) ?? stack[stack.length - 1];
  const sdk = obj(e.sdk);
  const row = errorRow({
    type: ex ? (line(ex.type) ?? "Error") : "Message",
    // a message has no place: its text before values were filled in, digits evened out, tells messages apart
    place: ex ? (at ? placeOf(at) : undefined) : (template ?? formatted)!.replace(/\d+/g, "0"),
    message: ex ? (line(ex.value) ?? formatted) : formatted,
    level: typeof e.level === "string" ? e.level : ex ? "error" : "info",
    handled: obj(ex?.mechanism).handled,
    stack,
    platform: e.platform,
    sdk: [line(sdk.name), line(sdk.version)].filter(Boolean).join("/"),
    release: e.release,
    environment: e.environment,
  });
  return row && { t: "error", seq, ...row };
}
