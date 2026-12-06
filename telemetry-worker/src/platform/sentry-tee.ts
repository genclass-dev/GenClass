// Run GenClass next to Sentry (owner request, 2026-12-05): an app points its Sentry SDK at GenClass (the DSN names the
// app's project key and GenClass's host, docs/platform/PROTOCOL.md section 6) and GenClass passes each envelope it
// accepts on, unchanged, to the app's own Sentry project. An envelope GenClass refuses before the copy (too large, not
// an envelope, over the limit per address) is not passed on.
//
// Invariants:
// - The body goes on as it came: the same bytes (compressed or not) with the same Content-Encoding. Nothing is added
//   to it or taken out of it, whatever GenClass itself keeps of it (src/platform/sentry-items.ts).
// - The envelope header's own `dsn`, when the SDK wrote one, still names GenClass, and its `trace.public_key` the
//   GenClass key. Sentry's Relay reads the request's auth first (X-Sentry-Auth, then Authorization, then the query
//   string) and reads an envelope's `dsn` only when the request carries none of those
//   (develop.sentry.dev/sdk/foundations/transport/authentication/; Relay's extractors/request_meta.rs and
//   endpoints/envelope.rs), so the project that receives it is the one this X-Sentry-Auth names and the body can stay
//   byte for byte what the SDK sent.
// - Only to https on a public host name on the default port, checked by src/forward.ts publicHttpsUrl on
//   "https://<host>/": never an IP literal, localhost, an internal name, or GenClass itself (genclass.dev,
//   *.workers.dev, and `ownHosts`), so an app cannot make the collector post into a private network or to itself.
//   Redirects are not followed. Every request carries TEE_HEADER, so a collector that receives a copy can tell and
//   not pass it on again (a loop through a relay of the app's own).
// - The DSN's public key goes in X-Sentry-Auth; a secret key in a DSN (deprecated by Sentry) is never sent.
// - One request per call, ended after `timeoutMs` (TEE_TIMEOUT_MS, 8 s) even when the fetch ignores its signal; no
//   retry. It never throws: the answer says what happened. The caller (upstream.ts teeUpstream) hands it to
//   waitUntil, where it runs alongside GenClass's own work on the envelope and never delays or changes GenClass's own
//   answer, however slow or down Sentry is (without waitUntil, as in the tests, the caller waits for it).
// - No storage, no clock but the timer that ends the request.

import { publicHttpsUrl } from "../forward.js";

/** A request header every copy carries: a collector that receives a request with it does not pass it on again. */
export const TEE_HEADER = "x-genclass-tee";
/** How long a copy may take before it is given up. */
export const TEE_TIMEOUT_MS = 8000;
/** The `sentry_client` named in X-Sentry-Auth when the caller gives none. */
export const TEE_CLIENT = "genclass-tee/1";

/** The parts of an upstream DSN that a copy needs. */
export interface UpstreamDsn {
  /** The DSN's public key. */
  key: string;
  /** Its host (a public name, no port). */
  host: string;
  /** Its project id (the DSN's last path part). */
  project: string;
  /** https://<host>[/<path>]/api/<project>/envelope/ */
  envelope: string;
  /** https://<host>[/<path>]/api/<project>/store/ (an older SDK's one-event body) */
  store: string;
}

/**
 * An app's own Sentry DSN, `https://<public key>[:<secret>]@<host>[/<path>]/<project id>`, as the endpoint a copy goes
 * to, or the reason it cannot be one (a sentence for the app's owner). The host must pass publicHttpsUrl (with
 * `ownHosts`: this collector's own names); a path under the host (a self-hosted Sentry under a prefix) is kept.
 */
export function parseUpstreamDsn(v: unknown, ownHosts: string[] = []): UpstreamDsn | { error: string } {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > 500) return { error: "the Sentry DSN is not valid" };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: "the Sentry DSN is not valid" };
  }
  if (u.protocol !== "https:") return { error: "the Sentry DSN must start with https://" };
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(u.username)) return { error: "the Sentry DSN names no public key" };
  // only names are compared (publicHttpsUrl calls toLowerCase on each)
  const own = Array.isArray(ownHosts) ? ownHosts.filter((h): h is string => typeof h === "string") : [];
  if (!publicHttpsUrl(`https://${u.host}/`, own)) return { error: "the Sentry DSN's host is not a public host name on the default port" };
  const parts = u.pathname.split("/").filter(Boolean);
  const project = parts.pop();
  if (!project || !/^[A-Za-z0-9_-]{1,64}$/.test(project)) return { error: "the Sentry DSN names no project" };
  if (parts.length > 4 || parts.some((p) => !/^[A-Za-z0-9._~-]{1,64}$/.test(p) || /^\.{1,2}$/.test(p))) return { error: "the Sentry DSN's path is not valid" };
  const base = `https://${u.host}${parts.length ? `/${parts.join("/")}` : ""}/api/${project}`;
  return { key: u.username, host: u.host, project, envelope: `${base}/envelope/`, store: `${base}/store/` };
}

export interface TeeOptions {
  /** The Content-Encoding the SDK sent the body with (null: none); sent again as it is. */
  contentEncoding: string | null;
  /** The Content-Type the SDK sent; read only for `endpoint: "store"`. */
  contentType: string | null;
  /** The app's own Sentry DSN. */
  upstreamDsn: string;
  /** `sentry_client` in X-Sentry-Auth (the SDK's own, such as sentry.python/2.19.0); TEE_CLIENT when absent or not a name. */
  clientName?: string;
  /** "envelope" (default): the body is an envelope. "store": an older SDK's one event as JSON, posted to /store/. */
  endpoint?: "envelope" | "store";
  /** This collector's own host names, never a destination (genclass.dev and *.workers.dev never are). */
  ownHosts?: string[];
  /** For tests; the runtime's fetch otherwise. */
  fetchFn?: typeof fetch;
  /** Milliseconds before the copy is given up (1 to 30,000; TEE_TIMEOUT_MS by default). */
  timeoutMs?: number;
}

export interface TeeResult {
  /** Sentry answered 2xx. */
  ok: boolean;
  /** Sentry's HTTP status, when it answered. */
  status?: number;
  /** Why it did not work, a sentence for the app's owner. */
  error?: string;
}

/** One to four content codings, as a Content-Encoding header lists them. */
const ENCODING = /^[A-Za-z0-9._-]{1,32}(?: {0,4}, {0,4}[A-Za-z0-9._-]{1,32}){0,3}$/;
/** A media type with at most one parameter. */
const MEDIA_TYPE = /^[A-Za-z0-9!#$&^_.+-]{1,64}\/[A-Za-z0-9!#$&^_.+-]{1,64}(?: {0,4}; {0,4}[A-Za-z0-9_-]{1,32}=[A-Za-z0-9_.-]{1,64})?$/;
const CLIENT = /^[A-Za-z0-9._/-]{1,64}$/;

/**
 * Post an envelope's bytes, unchanged, to the app's own Sentry project (the header says how). Resolves with Sentry's
 * status, or with why it could not be sent; never throws.
 */
export async function teeEnvelope(raw: Uint8Array, opts: TeeOptions): Promise<TeeResult> {
  try {
    const dsn = parseUpstreamDsn(opts.upstreamDsn, Array.isArray(opts.ownHosts) ? opts.ownHosts : []);
    if ("error" in dsn) return { ok: false, error: dsn.error };
    const encoding = (opts.contentEncoding ?? "").trim();
    if (encoding && !ENCODING.test(encoding)) return { ok: false, error: "the request's Content-Encoding is not valid" };
    const store = opts.endpoint === "store";
    const type = (opts.contentType ?? "").trim();
    const client = typeof opts.clientName === "string" && CLIENT.test(opts.clientName) ? opts.clientName : TEE_CLIENT;
    const headers: Record<string, string> = {
      "content-type": store ? (MEDIA_TYPE.test(type) ? type : "application/json") : "application/x-sentry-envelope",
      "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=${client}`,
      "user-agent": `${TEE_CLIENT} (+https://genclass.dev)`,
      [TEE_HEADER]: "1",
    };
    if (encoding) headers["content-encoding"] = encoding;
    const t = opts.timeoutMs;
    const ms = typeof t === "number" && Number.isFinite(t) ? Math.min(30_000, Math.max(1, Math.round(t))) : TEE_TIMEOUT_MS;
    const signal = AbortSignal.timeout(ms);
    // ends the wait even when a fetch does not honour its signal
    const timedOut = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true }));
    const f: typeof fetch = opts.fetchFn ?? ((input, init) => fetch(input, init));
    let res: Response;
    try {
      res = await Promise.race([f(store ? dsn.store : dsn.envelope, { method: "POST", headers, body: raw as unknown as BodyInit, redirect: "manual", signal }), timedOut]);
    } catch {
      return { ok: false, error: signal.aborted ? `Sentry did not answer within ${ms / 1000} s` : "Sentry could not be reached" };
    }
    try {
      await res.body?.cancel();
    } catch {
      /* the answer's body is not needed */
    }
    const status = res.status;
    if (typeof status !== "number" || !Number.isInteger(status)) return { ok: false, error: "Sentry could not be reached" };
    return status >= 200 && status <= 299 ? { ok: true, status } : { ok: false, status, error: `Sentry answered HTTP ${status}` };
  } catch {
    return { ok: false, error: "the copy to Sentry could not be sent" };
  }
}
