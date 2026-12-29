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
//   best effort (scrub, scrubName, filePath): addresses, query strings, what a secret-named setting is set to, signed
//   tokens, e-mail addresses, and the name in a home directory's path; a frame's file loses its host, its home
//   directory, and its drive, volume or mount with the folder under it. No pattern finds everything: a message can
//   still hold a name or a value the app put into it, and a pattern can take out more than it should (a word after
//   "token:"), which costs that message a word and nothing else.
// - The work per event is bounded whatever the SDK sent: TEXT_MAX characters of a string are looked at, every
//   pattern's repeats have a limit (a run of slashes too), and a pattern starts once in a run of the characters it
//   reads, so no input makes a pattern slow (an SDK does not cut an exception's text). A frame's address is taken
//   apart by hand, never by the URL parser (its time grows with the square of a long host's length).
//   test/sentry.test.ts times whole envelopes of the worst strings found; a new pattern goes through that test.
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
 * A string as one line (line breaks and tabs, which separate counter keys, become a space), from its first `window`
 * characters (TEXT_MAX unless a caller keeps less); a word that cut ran through is left out, so half an address never
 * ends the text. undefined when empty.
 */
export const line = (v: unknown, window = TEXT_MAX): string | undefined => {
  if (typeof v !== "string") return undefined;
  const long = v.length > window;
  // eslint-disable-next-line no-control-regex
  let s = (long ? v.slice(0, window) : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (long) {
    const i = s.lastIndexOf(" ");
    if (i > 0) s = s.slice(0, i);
  }
  return s || undefined;
};
/** The first n characters of a text (whole code points), trimmed. */
export const cut = (s: string, n: number): string => [...s].slice(0, n).join("").trim();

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

/** What a secret-named setting is called: the word that makes it one. */
const SECRET_WORD = "(?:password|passwd|pwd|secret|token|apikey|(?:api|private|access|signing|encryption|master|license)[_-]?key|authorization|signature|credentials?|cookie|session[_-]?id)";
/**
 * A setting whose value is a secret, by its name, and its value: `token=`, `api_key:`, `Authorization: Bearer`, a name
 * written together or with parts around the word (`accessToken=`, `AWS_SECRET_ACCESS_KEY=`, `request-id-…-token=`),
 * and a quoted name (`"password": "..."`). The name starts where a run of its characters starts, or at the word
 * itself after a `-` or `_`. The value is taken whole, whatever its length (the text is at most TEXT_MAX long).
 */
const SECRET = new RegExp(
  `((?:(?<![a-z0-9_-])[a-z0-9_-]{0,40}|(?<=[_-]))${SECRET_WORD}(?:[_-]?[a-z0-9]{1,12}){0,2})(["'\`]?\\s{0,3}[=:]\\s{0,3}["'\`]?)(?:(?:bearer|basic)\\s{1,3})?[^\\s'"\`<>&,;]{1,${TEXT_MAX}}`,
  "gi",
);
/** A signed token (a JWT) wherever it stands, with no name in front of it: three parts, the first two always `eyJ…`; whole, whatever its length. */
const JWT = new RegExp(`(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,${TEXT_MAX}}\\.eyJ[A-Za-z0-9_-]{8,${TEXT_MAX}}(?:\\.[A-Za-z0-9_-]{0,${TEXT_MAX}})?`, "g");
/**
 * A Windows home directory up to the user's name: `C:\Users\<name>`, its older form and `D:\home\<name>`, with the
 * backslashes single or doubled (a quoted string), with forward or mixed slashes after the drive (Qt, CMake), or on
 * a network share (`\\server\Users\<name>`). A name may hold spaces when a folder or the closing quote follows it.
 * Any case, as Windows reads it.
 */
const HOME_WINDOWS =
  /(?<![a-z0-9._~\\/-])(?:[a-z]:[\\/]{1,4}|(?:\\{2,4}[^\\/\s'"`<>:|*?]{1,64})?\\{1,4})(?:users|home|documents and settings)[\\/]{1,4}(?:[^\\/'"`<>:|*?]{1,64}(?=[\\/'"`])|[^\\/\s'"`<>:|*?]{1,64})/gi;
/** A slash as a path is written, also escaped as JSON may write it (PHP: `\/home\/<name>`), one to four of them. */
const SEP = "(?:\\\\?\\/){1,4}";
/**
 * A home directory elsewhere up to the user's name: `/Users/<name>` and `/home/<name>` at the root, or under what a
 * home is mounted under (/mnt/c, /Volumes/<name>, /var, /usr, /export, /data, /System/Volumes/Data). As these are
 * written, capitals included, and only from a path's root: a route such as /users/123 or a folder such as
 * /app/users/views.py is not one.
 */
const HOME = new RegExp(
  `(?<![A-Za-z0-9._~\\\\/-])${SEP}(?:(?:mnt${SEP}[a-z]|Volumes${SEP}[^\\\\/\\s'"\`<>:]{1,64}|var|usr|export|data|System${SEP}Volumes${SEP}Data)${SEP})?(?:Users|home)${SEP}[^\\\\/\\s'"\`<>:]{1,64}`,
  "g",
);
/** An address with a scheme, wherever it starts (also after a word, as in callback_https://…), and blob: and data: URLs. */
const URL_SCHEME = /(?:[a-z][a-z0-9+.-]{0,30}:\/\/|(?:blob|data):[a-z])[^\s'"`<>]*/gi;
/**
 * A host with a path and no scheme (api.example.com/v1/users), unless it is a part of a file's path or what looks
 * like its last label is a file's ending (chart.js/auto, utils.py/…).
 */
const HOST_PATH =
  /(?<![a-z0-9@._/\\-])(?:[a-z0-9-]{1,63}\.){1,8}(?!(?:js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|php|java|kt|cs|cpp|hpp|swift|vue|svelte|json|html?|css|md|txt|log|ya?ml|xml|sh|db|sql|so|dll|exe|map|lock)\/)[a-z]{2,24}\/[^\s'"`<>]*/gi;
/** An e-mail address, also with the @ written as %40; not a package with its version (react@18.2.0). */
const EMAIL = /[^\s'"`<>()@,;:=&?/\\%]{1,64}(?:@|%40)(?!\d{1,6}\.\d{1,6}\.\d)[^\s'"`<>()@,;:=&?/\\%]{1,255}\.[a-z]{2,24}/gi;

/** Passes a text is given at most before it is kept (settle). */
const PASSES = 6;
/**
 * `once` applied until a pass changes nothing: what one replacement leaves can complete another pattern (a home
 * directory's `~` in front of a folder), and a text that has settled is the same when it is scrubbed again, which
 * dashboard.ts does to what errorEvent made. At most PASSES passes; ordinary text settles in one.
 */
const settle = (once: (s: string) => string, s: string): string => {
  for (let i = 0; i < PASSES; i++) {
    const next = once(s);
    if (next === s) break;
    s = next;
  }
  return s;
};

/**
 * The two patterns that try up to 31 or 64 characters from every place in a text, skipped where they cannot match: an
 * address with a scheme has a colon, an e-mail address an @ or %40. Most of a long text's time was theirs.
 */
const noUrls = (s: string): string => (s.includes(":") ? s.replace(URL_SCHEME, "<url>") : s);
const noEmails = (s: string): string => (s.includes("@") || s.includes("%40") ? s.replace(EMAIL, "<email>") : s);

const nameOnce = (s: string): string => noUrls(s).replace(HOME_WINDOWS, "~").replace(HOME, "~");
const textOnce = (s: string): string =>
  noEmails(
    noUrls(s)
      .replace(HOST_PATH, "<url>")
      // a query string wherever it stands (requests: "... with url: /v1/chat?key=...&user=...")
      .replace(/\?[^\s'"`<>?=]{1,100}=[^\s'"`<>]*/g, "?<query>")
      .replace(SECRET, "$1$2[redacted]")
      .replace(JWT, "[redacted]"),
  )
    .replace(HOME_WINDOWS, "~")
    .replace(HOME, "~");

/**
 * A name as it is kept (an exception's type, a function, a release, an environment): addresses and the name in a home
 * directory's path are taken out, nothing else, so a version such as app@2.1.0.dev stays what it is.
 */
export function scrubName(s: string): string {
  return settle(nameOnce, s);
}

/**
 * A message as it is kept, on a best effort: an exception's text often quotes the address, the file or the setting
 * it failed on. Taken out: addresses (with a scheme, or a host with a path), query strings, what a secret-named
 * setting is set to, signed tokens, e-mail addresses, and the name in a home directory's path. Every repeat in these
 * patterns has a limit, a pattern starts once in a run of the characters it reads, and the text is at most TEXT_MAX
 * long (line), so the time is bounded. A text that settled within PASSES passes is the same when scrubbed again.
 */
export function scrub(s: string): string {
  return settle(textOnce, s);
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

/** Folders at a path's root that hold a volume or a mount, and how many parts name it (the folder and what is under it). */
const MOUNTS: Record<string, number> = { volumes: 2, mnt: 2, media: 3 };

/** A path as its parts: slashes of either kind, each part trimmed, empty ones and `.` left out. */
const partsOf = (s: string): string[] =>
  s
    .split(/[\\/]+/)
    .map((p) => p.trim())
    .filter((p) => p && p !== ".");

/** The schemes a bundler gives a module's path in a source map: the project's own paths, with no host. */
const BUNDLER = /^(?:webpack(?:-internal)?|turbopack|rollup|ng)$/;

/** One pass of filePath's rules over a path with no scheme: what is kept of it, as parts. */
function pathParts(s: string): string[] {
  // a network share (\\server\share\...) is read as a drive is
  const share = /^\\\\[^\\/]/.test(s);
  // a query is cut, and a fragment after a file's ending (a folder may be called C#)
  s = s.replace(/\?.*$/, "").replace(/(\.[a-z0-9]{1,8})#.*$/i, "$1");
  const parts = partsOf(s);
  const drive = /^[a-z]:$/i.test(parts[0] ?? "");
  const windows = drive || share;
  if (!windows && !/^[\\/]/.test(s)) return parts.slice(-6);
  // what stands in front of the folders: a drive or a share, a volume or a mount (and, under /var, /usr, /export and /data, a home)
  const first = (parts[0] ?? "").toLowerCase();
  let skip = windows ? 1 : (MOUNTS[first] ?? 0);
  if (!skip && first === "system" && /^volumes$/i.test(parts[1] ?? "") && /^data$/i.test(parts[2] ?? "")) skip = 3;
  const under = !skip && /^(?:var|usr|export|data)$/.test(first) ? 1 : skip;
  // a home directory at the root or under one of those, with a file under it: ~ for it and the user's name
  const home = windows ? /^(?:users|home|documents and settings)$/i : /^(?:Users|home)$/;
  for (const at of share ? [1, 2] : [under]) {
    if (parts.length - at >= 3 && home.test(parts[at]!)) return ["~", ...parts.slice(at + 2)].slice(-4);
  }
  // else without the drive or share and the folder under it, or without the volume's or mount's name; a path on the
  // system's own disk is kept as it is
  const cutAt = windows ? 2 : skip ? Math.max(skip, 2) : 0;
  return parts.slice(Math.min(cutAt, parts.length - 1)).slice(-4);
}

/**
 * A frame's file as it is kept, at most 120 characters.
 * - An address (any scheme but file: and a bundler's; a blob: of one and a //host/ one too): its path only, never the
 *   host, the query or the fragment, with the folders that name one thing as `:id`; the last four parts. An inline
 *   script's "file" is the page's own address, which can hold anything (a reset link's token): of an address that
 *   does not end in a file's name, only "(page)" is kept. A path that names a drive, a bundler's path
 *   (webpack:///./src/store/index) and a dev server's path to a file outside the project (Vite's /@fs/...) are
 *   read as the paths below.
 * - An absolute path (a file: URL too): `~` for the home directory it is under (/Users/<name>, /home/<name>,
 *   C:\Users\<name>, also under a mount or on a network share); else without its drive or share and the folder
 *   under it (D:\Marco\app → app), or without its volume's or mount's name (/Volumes/<name>/app → app); a path on the
 *   system's own disk (/app/routes/index.js) is kept as it is. The last four parts.
 * - A relative path, which is what an SDK normally sends (diario/ui/bubble.py): its last six parts, as they are.
 * The path's rules are applied until they change nothing, so a file that was kept is the same when it is read again.
 * An address is taken apart by hand: the URL parser's time grows with the square of a long host's length.
 */
export function filePath(v: unknown): string | undefined {
  let s = line(v);
  if (!s) return undefined;
  s = s.replace(/^(?:blob:){1,8}(?=[a-z][a-z0-9+.-]{0,30}:\/\/)/i, "");
  // an address with no scheme (//cdn.example.com/app.js); a path that merely starts with two slashes is a path
  if (/^\/\/(?:localhost|[^\\/\s]{1,253}\.[^\\/\s.]{1,63})(?::\d{1,5})?\//i.test(s)) s = `https:${s}`;
  const scheme = /^([a-z][a-z0-9+.-]{0,30}):\/\//i.exec(s);
  if (scheme) {
    const name = scheme[1]!.toLowerCase();
    s = s.slice(scheme[0].length);
    if (name === "file") {
      // file://D:/x and file:///C|/x name a drive where a host would stand: that drive's path; else without the host
      s = /^\/{0,2}[a-z][:|][\\/]/i.test(s) ? s.replace(/^\/{0,2}([a-z])[:|]/i, "/$1:") : s.replace(/^[^\\/?#]*/, "");
    } else {
      // without the host (with a port or a user in it); the schemes a browser reads take any slashes before it
      if (/^(?:https?|wss?|ftp)$/.test(name)) s = s.replace(/^[\\/]+/, "");
      s = s.replace(/^[^\\/?#]*/, "");
    }
    s = s.replace(/[?#].*$/, "");
    try {
      // percent-encoding read as text; what that brings in (a line break, a tab) is made a space again
      s = line(decodeURI(s)) ?? "";
    } catch {
      // not valid percent-encoding: the path as it is
    }
    if ((name === "http" || name === "https") && s.startsWith("/@fs/")) s = s.slice(4);
    else if (BUNDLER.test(name)) {
      // a bundler's path is the project's own (webpack:///./src/store/index), unless it is a file's whole path
      if (pathParts(s)[0] !== "~" && !/^\/[a-z]:[\\/]/i.test(s)) s = s.replace(/^[\\/]+/, "");
    } else if (name !== "file") {
      const parts = partsOf(s);
      const last = parts.length - 1;
      if (last < 0 || !/\.[a-z0-9]{1,8}$/i.test(parts[last]!)) return "(page)";
      const kept = parts.map((p, i) => (ID_PART.test(p) || (i < last && p.length >= 8 && /\d/.test(p)) ? ":id" : p));
      // a path that names a drive is that file's own path; any other is the site's
      s = /^[a-z]:$/i.test(kept[0]!) ? `/${kept.join("/")}` : kept.slice(-4).join("/");
    }
  }
  // the path's rules until they change nothing: what is left of a path can itself start like a drive or a home
  for (let i = 0; i < PASSES; i++) {
    const next = pathParts(s).join("/");
    if (next === s) break;
    s = next;
  }
  return cut(s, 120).replace(/(?:\/\.?)+$/, "") || undefined;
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
 * One `error` event as the dashboard keeps it: every field checked, scrubbed until it settles (settle) and cut.
 * dashboard.ts applies it again to what errorEvent made, and both the counters and the row come from that second
 * application, so they always agree; for text that settled it changes nothing. The place is only cut here:
 * errorEvent builds it from a frame's function and file, which are scrubbed as a name and as a path, or from a
 * message's scrubbed text. null without a type.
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
