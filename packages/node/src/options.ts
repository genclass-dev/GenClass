// The options of `init` and the environment variables that stand in for them.
//
// Invariants:
// - An option given to `init` wins over its environment variable; a value that is not valid falls back to the
//   default (a number is clamped to its range).
// - Without a key, or with `enabled: false`, the result says why the SDK stays off.
// - Reading the app's package.json for the service name is the only I/O, and its failure only leaves the name out.
// - Records go to `<endpoint>/v1/ingest`; an endpoint that already ends in `/v1/ingest` is used as it is, as the
//   Python package's `_ingest_url` does, so the same GENCLASS_ENDPOINT works for both.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHECK_NAMES, DEFAULT_CHECKS, type CheckConfig, type CheckName } from "./checks.js";
import { hostMatcher, type HostRule } from "./hosts.js";

/**
 * The collector when the app sets none. genclass.dev sends only /api/* (and a few page paths) to the collector, so the
 * default carries /api: records go to https://genclass.dev/api/v1/ingest.
 */
export const DEFAULT_ENDPOINT = "https://genclass.dev/api";

/** The ingest route under the endpoint. An endpoint that already ends with it is used as it is. */
const INGEST_PATH = "/v1/ingest";

/** Per-check settings: `false` turns a check off; an object changes its threshold. */
export interface ChecksOption {
  /** Event-loop delay of 200 ms or more. */
  EventLoopBlocked?: boolean | { thresholdMs?: number };
  /** A repeated POST, PUT, PATCH or DELETE within 2 s while the first is in flight. */
  DuplicateRequest?: boolean | { windowMs?: number };
  /** An inbound request with no response after 30 s. */
  RequestStalled?: boolean | { afterMs?: number };
  /** The heap's low point rising 10% or more in each of 6 consecutive 5-minute windows. */
  HeapGrowing?: boolean;
}

/** The options of `init`. Every one is optional; the README lists them with their environment variables. */
export interface Options {
  /** The app's project key (`gc_...`). Env: GENCLASS_KEY. Without one the SDK does nothing. */
  key?: string;
  /**
   * The collector; records go to `<endpoint>/v1/ingest`, or to the endpoint itself when it already ends in
   * `/v1/ingest`. Env: GENCLASS_ENDPOINT. Default https://genclass.dev/api.
   */
  endpoint?: string;
  /** This service's name. Env: GENCLASS_SERVICE. Default: the `name` in ./package.json. */
  service?: string;
  /** The release running, such as "api@1.4.2" or a commit. Env: GENCLASS_RELEASE. */
  release?: string;
  /** Env: GENCLASS_ENVIRONMENT, else NODE_ENV. */
  environment?: string;
  /** false turns the SDK off. Default true. */
  enabled?: boolean;
  /** Prints what the SDK does and drops to stderr, each line starting with "[genclass]". Default false. */
  debug?: boolean;
  /** Milliseconds between sends. Default 5000. */
  flushMs?: number;
  /** Share of traces sent, 0 to 1. Default 0.2. A trace with an error or a server span of 1 s or more is always sent. */
  tracesSampleRate?: number;
  /** Hosts whose requests get a `traceparent` header. Default: private names only (README "Tracing"). */
  propagateTo?: HostRule[];
  /** Adds `Server-Timing: traceparent;desc="..."` to responses, so a browser can link its request. Default true. */
  serverTiming?: boolean;
  /** Also sends console.warn and console.error lines as logs. Default false. */
  captureConsole?: boolean;
  /** The measured checks: false turns all off. Default true. */
  checks?: boolean | ChecksOption;
  /** How long a crash waits for its report to be sent, in milliseconds; 0 writes it to disk at once. Default 1500. */
  crashFlushMs?: number;
}

/** Options with every default applied. */
export interface Resolved {
  key: string;
  endpoint: string;
  /** POST address of the ingest route. */
  url: string;
  service: string | null;
  release: string | null;
  environment: string | null;
  debug: boolean;
  flushMs: number;
  tracesSampleRate: number;
  propagate: (host: string) => boolean;
  serverTiming: boolean;
  captureConsole: boolean;
  checks: CheckConfig;
  crashFlushMs: number;
}

type Env = Record<string, string | undefined>;

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const clamp = (v: unknown, min: number, max: number, dflt: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

/** The `name` field of the package.json in `cwd`; undefined when there is none. */
export function packageName(cwd: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { name?: unknown };
    return text(pkg.name);
  } catch {
    return undefined;
  }
}

function checksOf(v: unknown): CheckConfig {
  const out: CheckConfig = {
    EventLoopBlocked: { ...DEFAULT_CHECKS.EventLoopBlocked },
    DuplicateRequest: { ...DEFAULT_CHECKS.DuplicateRequest },
    RequestStalled: { ...DEFAULT_CHECKS.RequestStalled },
    HeapGrowing: { ...DEFAULT_CHECKS.HeapGrowing },
  };
  if (v === false) {
    for (const n of CHECK_NAMES) out[n].on = false;
    return out;
  }
  if (v === null || typeof v !== "object") return out;
  const o = v as Record<CheckName, unknown>;
  for (const n of CHECK_NAMES) if (o[n] === false) out[n].on = false;
  const loop = o.EventLoopBlocked as { thresholdMs?: unknown } | undefined;
  if (loop && typeof loop === "object") out.EventLoopBlocked.thresholdMs = clamp(loop.thresholdMs, 20, 60_000, 200);
  const dup = o.DuplicateRequest as { windowMs?: unknown } | undefined;
  if (dup && typeof dup === "object") out.DuplicateRequest.windowMs = clamp(dup.windowMs, 1, 60_000, 2000);
  const stall = o.RequestStalled as { afterMs?: unknown } | undefined;
  if (stall && typeof stall === "object") out.RequestStalled.afterMs = clamp(stall.afterMs, 100, 3_600_000, 30_000);
  return out;
}

/** The options as the SDK uses them, or why it stays off. */
export function resolveOptions(o: Options = {}, env: Env = process.env, cwd: string = process.cwd()): { ok: Resolved } | { off: string } {
  const opts = o !== null && typeof o === "object" ? o : {};
  if (opts.enabled === false) return { off: "enabled is false" };
  const key = text(opts.key) ?? text(env.GENCLASS_KEY);
  if (!key) return { off: "no key (set GENCLASS_KEY or pass key to init)" };
  const endpoint = (text(opts.endpoint) ?? text(env.GENCLASS_ENDPOINT) ?? DEFAULT_ENDPOINT).replace(/\/+$/, "");
  let url: string;
  try {
    // an endpoint that already names the ingest route is used as it is, as the Python package does (_ingest_url)
    const u = new URL(endpoint.endsWith(INGEST_PATH) ? endpoint : `${endpoint}${INGEST_PATH}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return { off: `endpoint is not http or https: ${endpoint}` };
    url = u.href;
  } catch {
    return { off: `endpoint is not an address: ${endpoint}` };
  }
  return {
    ok: {
      key,
      endpoint,
      url,
      service: text(opts.service) ?? text(env.GENCLASS_SERVICE) ?? packageName(cwd) ?? null,
      release: text(opts.release) ?? text(env.GENCLASS_RELEASE) ?? null,
      environment: text(opts.environment) ?? text(env.GENCLASS_ENVIRONMENT) ?? text(env.NODE_ENV) ?? null,
      debug: opts.debug === true,
      flushMs: clamp(opts.flushMs, 50, 300_000, 5000),
      tracesSampleRate: clamp(opts.tracesSampleRate, 0, 1, 0.2),
      propagate: hostMatcher(Array.isArray(opts.propagateTo) ? opts.propagateTo : undefined),
      serverTiming: opts.serverTiming !== false,
      captureConsole: opts.captureConsole === true,
      checks: checksOf(opts.checks),
      crashFlushMs: clamp(opts.crashFlushMs, 0, 10_000, 1500),
    },
  };
}
