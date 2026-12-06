// Reading the objects the HTTP diagnostics channels hand out, without changing them except where the SDK's options
// say so (a `traceparent` request header for an allowed host, a `Server-Timing` response header).
//
// Invariants:
// - Every read goes through `prop`, so a getter that throws is a missing value.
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

/** Adds one Server-Timing metric, keeping any value the response already has. */
export function appendServerTiming(res: ServerResponse, value: string): void {
  const had = res.getHeader("server-timing");
  if (had === undefined) res.setHeader("Server-Timing", value);
  else if (Array.isArray(had)) res.setHeader("Server-Timing", [...had.map((x) => String(x)), value]);
  else res.setHeader("Server-Timing", `${String(had)}, ${value}`);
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
