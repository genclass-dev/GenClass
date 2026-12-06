// Error monitoring, page speed and traces: the first-load stub (TELEMETRY.md "Monitor", docs/platform/PROTOCOL.md).
// It answers runtime.monitor and, when the app set `monitor: true` (opt-in) and telemetry runs with the app's token (or
// a custom endpoint), catches errors from the first moment and imports the chunk (src/monitor/index.ts) that turns
// them, page speed and requests into genclass-ingest/1 records.
//
// Invariants:
// - Read-only (AGENTS.md rules 1 and 3): passive capture listeners that never call preventDefault; runtime.reportError
//   is wrapped to see the raw error and then runs unchanged with the same arguments. Nothing here writes to the event
//   log or calls rt.user, rt.emit or rt.op.
// - Errors that happen before the chunk has loaded are kept, at most EARLY_MAX, and handed to it.
// - Never throws into the app: every listener runs in try/catch.
// - Off means nothing: no listener, no import, no request. Everything else (the console notice too) lives in the
//   chunk, so this stays small (test/bundle.test.ts, test/first-load-size.mjs).

import type { RuntimeImpl } from "../runtime.js";
import type { MonitorStatus } from "../types.js";
import type { EarlyError, MonitorChunk, MonitorController } from "./index.js";
import type { TelemetryClient } from "../telemetry/client.js";
import { DEFAULT_TELEMETRY_ENDPOINT } from "../telemetry/config.js";
import { nativeTransport } from "../telemetry/transport.js";
import { watchRegistry } from "../watch/start.js";

/**
 * Where the chunk comes from: the ESM build imports ./index.js (an app's bundler splits it into its own chunk); the
 * script tag sets `loader` to fetch dist/monitor/index.js from its base URL (src/cdn/global.ts).
 */
export const monitorRegistry: { loader?: () => Promise<MonitorChunk> } = {};

/** Raw errors kept until the chunk has loaded. */
export const EARLY_MAX = 5;

/**
 * Called by createRuntime (src/index.ts) after telemetry started. `opt`: InitOptions.monitor; `release`:
 * InitOptions.release; `tel`: InitOptions.telemetry (its own `transport` takes the monitor's batches too).
 */
export function startMonitor(rt: RuntimeImpl, opt: unknown, release: unknown, tel: unknown): MonitorStatus {
  const t = rt.telemetry as TelemetryClient;
  // both are checked below ("unsupported" without them)
  const g = rt.global as { addEventListener: (t: string, f: never, o: unknown) => void; removeEventListener: (t: string, f: never, o: unknown) => void };
  const own = (tel as { transport?: { send?: unknown } } | null)?.transport;
  const custom = typeof own?.send == "function";
  const s: { enabled: boolean; reason?: string } = {
    enabled: false,
    // opt-in: only `monitor: true` (or an object) turns it on; existing apps send nothing new until they ask
    reason: !opt
      ? "option"
      : !t.enabled
        ? "telemetry-off"
        : !t.token && t.endpoint == DEFAULT_TELEMETRY_ENDPOINT
          ? "no-token"
          : typeof g.addEventListener != "function" || typeof g.removeEventListener != "function"
            ? "unsupported"
            : undefined,
  };
  if (s.reason) return s;
  s.enabled = true;
  const early: EarlyError[] = [];
  let c: MonitorController | undefined;
  let dead = false;
  /** The raw value the window listeners saw last: the runtime's own error observer reports it again. */
  let last: unknown;
  const feed = (handled: boolean, raw: unknown, ev?: unknown): void => {
    try {
      const at = rt.clock.now();
      if (c) c.error(handled, raw, at, ev);
      else if (early.length < EARLY_MAX) early.push([handled, raw, at, ev]);
    } catch {
      /* never into the app */
    }
  };
  // a failed image or script fires a plain "error" Event with no message: not an error here
  const onError = (e: ErrorEvent) => (typeof e.message == "string" || e.error) && feed(false, (last = e.error ?? e.message), e);
  const onRejection = (e: PromiseRejectionEvent) => feed(false, (last = e.reason));
  const lo = { capture: true, passive: true };
  const report = rt.reportError;
  const off = (): void => {
    dead = true;
    g.removeEventListener("error", onError as never, lo);
    g.removeEventListener("unhandledrejection", onRejection as never, lo);
    if (rt.reportError == wrapped) rt.reportError = report;
  };
  const wrapped = (e: unknown, i?: { source?: string }): void => {
    if (e !== last) feed(true, e);
    last = undefined;
    report.call(rt, e, i);
  };
  // capture phase: at the window these run before the runtime's own error observer (src/observe/errors.ts), which
  // reports the same value again through reportError; `last` keeps that from counting as a second, handled error
  g.addEventListener("error", onError as never, lo);
  g.addEventListener("unhandledrejection", onRejection as never, lo);
  rt.reportError = wrapped;
  (monitorRegistry.loader ?? (() => import("./index.js") as Promise<MonitorChunk>))().then(
    (m) => {
      if (!dead)
        c = m.startMonitor(rt, { t, opt, release, transport: custom ? (own as typeof nativeTransport) : nativeTransport, early, watch: watchRegistry, done: (why) => (off(), (s.enabled = false), (s.reason = why)) });
    },
    () => {
      off();
      s.enabled = false;
      s.reason = "error";
    },
  );
  rt.addTeardown(() => {
    off();
    c?.stop();
  });
  return s;
}
