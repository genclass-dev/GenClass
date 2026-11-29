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
// - Of such an event only errorRow's fields are kept: the exception's type, its message (200 characters), where it
//   was raised, at most 30 stack frames (function, file, line), the level, whether it was handled, and the names of
//   the platform, SDK, release and environment. Never these fields of an event, whatever the SDK sent: the frames'
//   local variables (`vars`), source lines and `abs_path`, breadcrumbs, the user, the request, tags, extra data,
//   contexts, the server's name, the installed modules.
// - What is kept is text the app wrote, so the forms that most often hold something private are taken out of it on a
//   best effort (scrub, scrubName, filePath): addresses, query strings, what a secret-named setting is set to, e-mail
//   addresses, and the name in a home directory's path; a frame's file loses its host, its volume and the folders
//   above the app. No pattern finds everything: a message can still hold a name or a value the app put into it.
// - The work per event is bounded whatever the SDK sent: TEXT_MAX characters of a string are looked at, and every
//   pattern's repeats have a limit, so no input makes a pattern slow (an SDK does not cut an exception's text).
// - Nothing is stored for a key that is no app's (collector.ts answers 403), and nothing reaches R2: an error is
//   counted for its app's dashboard only (dashboard.ts aggregate: the error_* counters and the `errors` table,
//   migration 0026). Only this route's batches are read for errors: an `error` event in a batch posted to /v1/events
//   is not (dashboard.ts summarize, `AggBatch.errors`).
// - A fact the app reported, never a model finding: errors have their own metrics and list, never `detections`.

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** Characters of any one string that are looked at: no field kept is longer than a tenth of this. */
export const TEXT_MAX = 2000;

/**
 * A string as one line (line breaks and tabs, which separate counter keys, become a space), from its first TEXT_MAX
 * characters; a word that cut ran through is left out, so half an address never ends the text. undefined when empty.
 */
const line = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const long = v.length > TEXT_MAX;
  // eslint-disable-next-line no-control-regex
  let s = (long ? v.slice(0, TEXT_MAX) : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (long) {
    const i = s.lastIndexOf(" ");
    if (i > 0) s = s.slice(0, i);
  }
  return s || undefined;
};
const cut = (s: string, n: number): string => [...s].slice(0, n).join("").trim();

/** `/api/<number>/envelope` or `/api/<number>/store`, as an SDK builds it from the DSN (the trailing slash cut). */
export const SENTRY_PATH = /^\/api\/\d{1,20}\/(envelope|store)$/;
/** A request's body as sent (compressed or not), and decoded. An SDK's error with a deep stack is far under both. */
export const SENTRY_MAX_BODY = 1024 * 1024;
export const SENTRY_MAX_DECODED = 4 * 1024 * 1024;
/** One event's JSON (Sentry's own limit for an event item); a larger one is skipped, not parsed. */
export const SENTRY_MAX_EVENT = 1024 * 1024;
/** Events read from one envelope (an SDK sends one), items looked at, and the length of a header line. */
export const SENTRY_MAX_EVENTS = 10;
export const SENTRY_MAX_ITEMS = 100;
export const SENTRY_MAX_HEADER = 64 * 1024;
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
  if (typeof header.dsn !== "string" || header.dsn.length > 500) return null;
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
  /** The bytes of its `event` items' payloads, not parsed yet: at most SENTRY_MAX_EVENTS, each at most SENTRY_MAX_EVENT. */
  payloads: Uint8Array[];
}

/**
 * Read an envelope: a header line, then per item a header line and a payload (`length` bytes when the item says so,
 * else up to the next line break). null when the first line is not a JSON object. Only header lines are parsed here
 * (each at most SENTRY_MAX_HEADER, at most SENTRY_MAX_ITEMS items); a payload is handed on as bytes when its item is
 * an `event`, and passed over otherwise. An item that is malformed ends the reading; what was read before it stands.
 */
export function parseEnvelope(bytes: Uint8Array): Envelope | null {
  const dec = new TextDecoder();
  const eol = (from: number): number => {
    const i = bytes.indexOf(10, from);
    return i < 0 ? bytes.length : i;
  };
  const head = (a: number, b: number): Obj | null => {
    if (b - a > SENTRY_MAX_HEADER) return null;
    try {
      const v: unknown = JSON.parse(dec.decode(bytes.subarray(a, b)));
      return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
    } catch {
      return null;
    }
  };
  let end = eol(0);
  const header = head(0, end);
  if (!header) return null;
  const payloads: Uint8Array[] = [];
  let pos = end + 1;
  for (let items = 0; pos < bytes.length && items < SENTRY_MAX_ITEMS; ) {
    end = eol(pos);
    if (end === pos) {
      pos++; // an empty line (the optional one at the end)
      continue;
    }
    const item = head(pos, end);
    if (!item) break;
    items++;
    const start = end + 1;
    const len = item.length;
    if (typeof len === "number" && Number.isInteger(len) && len >= 0) {
      end = start + len;
      if (end > bytes.length) break;
    } else {
      end = eol(start);
    }
    if (item.type === "event" && payloads.length < SENTRY_MAX_EVENTS && end - start <= SENTRY_MAX_EVENT) payloads.push(bytes.subarray(start, end));
    pos = end + 1;
  }
  return { header, payloads };
}

/** The store endpoint's body, one event as JSON, as an envelope of that event. null when it is too large to be one. */
export function storeEnvelope(bytes: Uint8Array): Envelope | null {
  return bytes.byteLength <= SENTRY_MAX_EVENT ? { header: {}, payloads: [bytes] } : null;
}

/** An event id as SDKs write it (32 hex, also as a UUID), lower case; null for anything else. */
const idOf = (v: unknown): string | null => {
  const s = typeof v === "string" && v.length <= 40 ? v.replace(/-/g, "").toLowerCase() : "";
  return /^[0-9a-f]{32}$/.test(s) ? s : null;
};

/**
 * An envelope's errors as `error` events, and the id the SDK gave its event (null when it names none). One payload
 * is parsed, cut down and let go before the next, so what is in memory at once is one event, never the envelope's
 * worth. `bad` counts payloads that were not JSON objects.
 */
export function readEvents(e: Envelope): { events: Obj[]; id: string | null; bad: number } {
  const dec = new TextDecoder();
  const events: Obj[] = [];
  let id: string | null = null;
  let bad = 0;
  for (const bytes of e.payloads) {
    let payload: unknown;
    try {
      payload = JSON.parse(dec.decode(bytes));
    } catch {
      payload = undefined;
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      bad++;
      continue;
    }
    id ??= idOf((payload as Obj).event_id);
    const event = errorEvent(payload, events.length);
    if (event) events.push(event);
  }
  return { events, id: id ?? idOf(e.header.event_id), bad };
}

// --------------------------------------------------------------------------------------------- what is kept

/** A setting whose value is a secret, by its name (`token=`, `api_key:`, `Authorization: Bearer`), and its value. */
const SECRET = /\b((?:[a-z0-9]{1,20}[_-]){0,3}(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|signature|credentials?))(\s{0,3}[=:]\s{0,3}["'`]?)(?:(?:bearer|basic)\s{1,3})?[^\s'"`<>&,;]{1,200}/gi;
/** `C:\Users\<name>\` and its older form, with the backslashes single or doubled (a quoted string); a name may hold spaces. */
const HOME_WINDOWS = /(?<![a-z0-9._~-])(?:[a-z]:)?\\+(?:users|documents and settings)\\+[^\\/'"`<>:|*?]{1,64}(?=\\)/gi;
/** `/Users/<name>` and `/home/<name>` with what stands in front of them (a drive, /mnt/c, /var, /export). */
const HOME = /(?<![a-z0-9._~-])(?:[a-z]:)?(?:[\\/]+[^\\/\s'"`<>:]{1,64}){0,6}?[\\/]+(?:users|home)[\\/]+[^\\/\s'"`<>:]{1,64}/gi;
/** An address with a scheme, wherever it starts (also after a word, as in callback_https://…), and blob: and data: URLs. */
const URL_SCHEME = /(?:[a-z][a-z0-9+.-]{0,30}:\/\/|(?:blob|data):[a-z])[^\s'"`<>]*/gi;

/**
 * A name as it is kept (an exception's type, a function, a release, an environment): addresses and the name in a home
 * directory's path are taken out, nothing else, so a version such as app@2.1.0.dev stays what it is.
 */
export function scrubName(s: string): string {
  return s.replace(URL_SCHEME, "<url>").replace(HOME_WINDOWS, "~").replace(HOME, "~");
}

/**
 * A message as it is kept, on a best effort: an exception's text often quotes the address, the file or the setting
 * it failed on. Taken out: addresses (with a scheme, or a host with a path), query strings, what a secret-named
 * setting is set to, e-mail addresses, and the name in a home directory's path. Every repeat in these patterns has a
 * limit and the text is at most TEXT_MAX long (line), so the time is bounded. Applying it twice changes nothing.
 */
export function scrub(s: string): string {
  return (
    s
      .replace(URL_SCHEME, "<url>")
      // a host with a path and no scheme (api.example.com/v1/users), unless it is a part of a file's path
      .replace(/(?<![a-z0-9@._/\\-])(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}\/[^\s'"`<>]*/gi, "<url>")
      // a query string wherever it stands (requests: "... with url: /v1/chat?key=...&user=...")
      .replace(/\?[^\s'"`<>?=]{1,100}=[^\s'"`<>]*/g, "?<query>")
      .replace(SECRET, "$1$2[redacted]")
      // e-mail addresses, also with the @ written as %40
      .replace(/[^\s'"`<>()@,;:=&?/\\%]{1,64}(?:@|%40)[^\s'"`<>()@,;:=&?/\\%]{1,255}\.[a-z]{2,24}/gi, "<email>")
      .replace(HOME_WINDOWS, "~")
      .replace(HOME, "~")
  );
}

/** One stack frame as it is kept. */
export interface Frame {
  fn?: string;
  file?: string;
  line?: number;
  /** The SDK marked the frame as the app's own code (not a library's). */
  app?: true;
}

/** A part of a page's path that names one thing, not a kind of thing (a number, an id, a token, an address). */
const ID_PART = /^(?:\d+|[0-9a-f]{8,}|[0-9a-f-]{32,}|[a-z0-9_-]{20,}|.*(?:@|%40).*)$/i;

/**
 * A frame's file as it is kept, at most 120 characters.
 * - A script's URL (a JavaScript frame): its path only, never the host, the query or the fragment, with the folders
 *   that name one thing as `:id`; the last four parts. An inline script's "file" is the page's own address, which can
 *   hold anything (a reset link's token): of an address that does not end in a file's name, only "(page)" is kept.
 * - An absolute path (a file: URL too): `~` for the home directory it is under, else without its first two parts (the
 *   volume or drive and the folder under it); the last four parts of the rest.
 * - A relative path, which is what an SDK normally sends (diario/ui/bubble.py): its last six parts, as they are.
 * Applying it twice changes nothing.
 */
function filePath(v: unknown): string | undefined {
  let s = line(v);
  if (!s) return undefined;
  let web = false;
  let absolute = false;
  const scheme = /^([a-z][a-z0-9+.-]{0,30}):\/\//i.exec(s);
  if (scheme) {
    try {
      const p = new URL(s).pathname;
      try {
        s = decodeURI(p);
      } catch {
        s = p; // not valid percent-encoding: the path as it is, still without host and query
      }
    } catch {
      s = s.slice(scheme[0].length).replace(/^[^/\\?#]*/, ""); // not a URL the parser takes: drop the scheme and host by hand
    }
    if (scheme[1]!.toLowerCase() === "file") absolute = true;
    else web = true;
  }
  s = s.replace(/[\\/]+/g, "/").replace(/[?#].*$/, "");
  if (!web && /^(?:[a-z]:)?\//i.test(s)) absolute = true;
  let parts = s.split("/").filter(Boolean);
  if (web) {
    const last = parts.length - 1;
    if (last < 0 || !/\.[a-z0-9]{1,8}$/i.test(parts[last]!)) return "(page)";
    parts = parts.map((p, i) => (ID_PART.test(p) || (i < last && p.length >= 8 && /\d/.test(p)) ? ":id" : p));
  } else if (absolute) {
    // a home directory near the root, with a file under it: /Users/<name>/..., /mnt/c/Users/<name>/..., C:/Users/<name>/...
    let home = -1;
    for (let i = Math.min(3, parts.length - 3); i >= 0; i--) {
      if (/^(?:users|home|documents and settings)$/i.test(parts[i]!)) {
        home = i;
        break;
      }
    }
    parts = home >= 0 ? ["~", ...parts.slice(home + 2)] : parts.slice(Math.min(2, parts.length - 1));
  }
  return cut(parts.slice(web || absolute ? -4 : -6).join("/"), 120) || undefined;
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
    const name = fn ? cut(scrubName(fn), 100) : "";
    out.push({
      ...(name ? { fn: name } : {}),
      ...(file ? { file } : {}),
      ...(typeof n === "number" && Number.isInteger(n) && n > 0 && n < 10_000_000 ? { line: n } : {}),
      ...(f.app === true ? { app: true as const } : {}),
    });
  }
  return out.filter((f) => f.fn || f.file);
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
  return (s && cut(scrubName(s), n)) || null;
};

/**
 * One `error` event as the dashboard keeps it: every field checked, scrubbed and cut, so applying it twice changes
 * nothing (dashboard.ts applies it again to what errorEvent made). The place is only cut here: errorEvent builds it
 * from a frame's function and file, which are scrubbed as a name and as a path, or from a message's scrubbed text.
 * null without a type.
 */
export function errorRow(e: Obj): ErrorRow | null {
  const type = name(e.type, ERROR_TYPE_MAX);
  if (!type) return null;
  const message = line(e.message);
  return {
    type,
    place: cut(line(e.place) ?? "(unknown)", ERROR_PLACE_MAX) || "(unknown)",
    message: (message && cut(scrub(message), ERROR_MESSAGE_MAX)) || null,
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
  // a chain of causes is sent oldest first: the last one is the error the app ended with
  const chain = Array.isArray(list) ? list : [];
  let ex: Obj | undefined;
  for (let i = chain.length - 1; i >= 0 && i >= chain.length - 20 && !ex; i--) {
    const x = obj(chain[i]);
    if (line(x.type) || line(x.value)) ex = x;
  }
  const entry = obj(e.logentry);
  const msg = obj(e.message);
  const template = line(entry.message) ?? line(msg.message) ?? line(e.message);
  const formatted = line(entry.formatted) ?? line(msg.formatted) ?? template;
  if (!ex && !formatted) return null;
  const sent = ex ? obj(ex.stacktrace).frames : [];
  const stack = frames(
    (Array.isArray(sent) ? sent.slice(-ERROR_FRAMES) : []).map((f0) => {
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
    place: ex ? (at ? placeOf(at) : undefined) : scrub((template ?? formatted)!).replace(/\d+/g, "0"),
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
