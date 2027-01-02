// Reading the objects the HTTP diagnostics channels hand out, without changing them except where the SDK's options
// say so (a `traceparent` request header for an allowed host, a `Server-Timing` response header).
//
// Invariants:
// - Every read goes through `prop`, so a getter that throws is a missing value.
// - The response's own headers are not touched before the app has written them: `Server-Timing` is added inside
//   `writeHead`, to what the app gave it, in the app's own form (serverTimingOn).
// - Nothing here keeps a header's value but `traceparent`, `content-length`, `x-forwarded-for` and
//   `idempotency-key`, which the client compares in memory and never sends.

import type { ServerResponse } from "node:http";
import { hostName } from "./hosts.js";
import { cut, prop, str } from "./util.js";

/** A request header's value (several values joined with ", "); undefined when it is not there. */
export function headerOf(req: unknown, name: string): string | undefined {
  const v = prop(prop(req, "headers"), name);
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => str(x)).join(", ");
  return undefined;
}

/** Adds one Server-Timing metric, once, keeping any value the response already has. */
export function appendServerTiming(res: ServerResponse, value: string): void {
  const had = res.getHeader("server-timing");
  if (had !== undefined && String(had).includes(value)) return;
  if (had === undefined) res.setHeader("Server-Timing", value);
  else if (Array.isArray(had)) res.setHeader("Server-Timing", [...had.map((x) => String(x)), value]);
  else res.setHeader("Server-Timing", `${String(had)}, ${value}`);
}

const TIMING = "Server-Timing";
const isTiming = (name: unknown): boolean => typeof name === "string" && name.toLowerCase() === "server-timing";

/**
 * What the app gave `writeHead` as headers, with the metric added in the same form, as a copy: a flat list, a list of
 * pairs, a plain object, or nothing (an object then, which is what code around Node's `writeHead` expects). null for any other value, a list Node will refuse, and headers that hold a
 * Server-Timing of the app's own: nothing is added then.
 */
function withTiming(given: unknown, value: string): unknown {
  if (given === undefined || given === null) return { [TIMING]: value };
  if (Array.isArray(given)) {
    if (Array.isArray(given[0])) return given.every((e) => Array.isArray(e) && !isTiming(e[0])) ? [...given, [TIMING, value]] : null;
    return given.length % 2 === 0 && !given.some((e, i) => Array.isArray(e) || (i % 2 === 0 && isTiming(e))) ? [...given, TIMING, value] : null;
  }
  if (typeof given !== "object") return null;
  // an object of this realm or another (a test runner's), or one without a prototype; a class's object is not copied
  const proto = Object.getPrototypeOf(given) as object | null;
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return null;
  return Object.keys(given).some(isTiming) ? null : { ...given, [TIMING]: value };
}

/**
 * Node's own `writeHead`, as it is now on ServerResponse.prototype. That object is found from the response, as the one
 * with `assignSocket` and `_implicitHeader` of its own: importing node:http for it would load the module in processes
 * that never use it (transport.ts).
 */
function nodesWriteHead(res: ServerResponse): unknown {
  for (let p = Object.getPrototypeOf(res) as object | null; p; p = Object.getPrototypeOf(p) as object | null) {
    if (Object.hasOwn(p, "assignSocket") && Object.hasOwn(p, "_implicitHeader")) return (p as ServerResponse).writeHead;
  }
  return undefined;
}

/** The arguments for `writeHead` so that the response carries the metric; `args` itself when there is nothing to change. */
function timedArgs(res: ServerResponse, args: unknown[], value: string, native: boolean): unknown[] {
  if (res.headersSent) return args;
  if (res.getHeaderNames().length) {
    // headers were set before: Node puts all of them through the response's store, and one more there changes nothing
    appendServerTiming(res, value);
    return args;
  }
  // None were set: Node writes the ones given here as they are (a repeated Set-Cookie, a list of pairs). A header put in
  // the store now would send them through it, which keeps the last cookie only (Node 20) or throws (pairs).
  if (!native) return args;
  // writeHead(status, headers) or writeHead(status, reason, headers)
  const at = typeof args[1] === "string" || (args[2] !== undefined && args[2] !== null) ? 2 : 1;
  const headers = withTiming(args[at], value);
  if (headers === null) return args;
  const out = args.slice();
  out[at] = headers;
  return out;
}

/**
 * Adds a Server-Timing metric to this one response at the moment its headers are written: every way Node writes them
 * (`writeHead`, `write`, `end`, `flushHeaders`) goes through the response's `writeHead`. Whatever the app passes it
 * arrives as it would without the SDK. A `writeHead` that is not Node's own (a server's own response class) is only
 * ever given the app's arguments.
 */
export function serverTimingOn(res: ServerResponse, value: string): void {
  const theirs = Object.hasOwn(res, "writeHead") ? (res.writeHead as unknown) : null;
  const writeHead = function (this: ServerResponse, ...args: unknown[]): unknown {
    // read now: Express changes the response's prototype after this runs
    const fn = (theirs ?? (Object.getPrototypeOf(res) as ServerResponse).writeHead) as (...a: unknown[]) => unknown;
    let a = args;
    try {
      a = timedArgs(res, args, value, fn === nodesWriteHead(res));
    } catch {
      a = args; // the app's call goes on without the header
    }
    return Reflect.apply(fn, this, a);
  };
  Object.defineProperty(res, "writeHead", { value: writeHead, writable: true, configurable: true, enumerable: false });
}

/** Express's route template (`req.baseUrl` + `req.route.path`) when a route matched; undefined otherwise. */
export function expressRoute(req: unknown): string | undefined {
  const p = prop(prop(req, "route"), "path");
  if (typeof p !== "string") return undefined;
  const base = prop(req, "baseUrl");
  let r = cut((typeof base === "string" ? base : "") + p, 500);
  if (r.length > 1 && r.endsWith("/")) r = r.slice(0, -1);
  return r || "/";
}

/** Whether undici's request headers (a flat [name, value, ...] list, or "name: value\r\n" text) hold `name`. */
export function hasHeader(headers: unknown, name: string): boolean {
  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length && i < 400; i += 2) if (str(headers[i]).toLowerCase() === name) return true;
    return false;
  }
  if (typeof headers === "string") {
    const lower = cut(headers, 32_768).toLowerCase();
    return lower.startsWith(`${name}:`) || lower.includes(`\n${name}:`);
  }
  return false;
}

/** The host of an origin such as "https://api.example.com:8443"; "" when there is none. */
export function originHost(origin: unknown): string {
  const m = /^[a-z][a-z0-9+.-]{0,30}:\/\/(\[[^\]]{1,100}\]|[^/:?#@]{1,253})(?::\d{1,5})?(?:[/?#]|$)/i.exec(cut(str(origin), 400));
  return m ? hostName(m[1]!) : "";
}

/** An error's code (ECONNREFUSED, UND_ERR_SOCKET...) or its type, for a span's `error` attribute. */
export function errorCode(err: unknown): string {
  const code = prop(err, "code") ?? prop(prop(err, "cause"), "code");
  if (typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code)) return code;
  const name = prop(err, "name");
  return typeof name === "string" && name ? cut(name, 60) : "Error";
}
