// Live Watch and recordings: the first-load stub (docs/runtime/LIVE-WATCH.md section 2). It answers runtime.watch and,
// once the app turned it on (InitOptions.watch or runtime.watch.start()) while telemetry runs with the app's token or
// a custom endpoint (and, under InitOptions.consent, the visitor granted analytics, as for interaction analytics),
// imports the chunk (src/watch/index.ts) that records the screen. Off means nothing: no listener, no import, no
// request. Everything else lives in the chunk (and a consent withdrawal in src/consent.ts), so this file stays small
// (test/bundle.test.ts).

import type { RuntimeImpl } from "../runtime.js";
import type { WatchStatus } from "../types.js";
import type { WatchChunk, WatchController } from "./index.js";
import { isSensitiveField } from "../observe/dom-user.js";
import type { TelemetryClient } from "../telemetry/client.js";
import { DEFAULT_TELEMETRY_ENDPOINT } from "../telemetry/config.js";
import { nativeSenders } from "../telemetry/transport.js";

/**
 * Where the chunk comes from (the ESM build imports ./index.js; the script tag sets `loader` to fetch
 * dist/watch/index.js from its base URL, src/cdn/global.ts). `senders` replaces the page's fetch in tests.
 */
export const watchRegistry: { loader?: () => Promise<WatchChunk>; senders?: ReturnType<typeof nativeSenders> } = {};

/** Called by createRuntime (src/index.ts) after telemetry started. `on`: InitOptions.watch. */
export function startWatch(rt: RuntimeImpl, on: unknown): WatchStatus {
  let c: WatchController | null = null;
  let gen = 0;
  const s = {
    enabled: false,
    reason: "option" as string | undefined,
    get recording(): string | null {
      return c?.id ?? null;
    },
    start(): boolean {
      const t = rt.telemetry as TelemetryClient | undefined;
      if (!s.enabled) {
        // consent (InitOptions.consent): the visitor's `analytics` choice (diagnostics waiting: "telemetry-off")
        s.reason = !rt.cs.analytics ? "consent" : !t?.enabled ? "telemetry-off" : t.token || t.endpoint != DEFAULT_TELEMETRY_ENDPOINT ? undefined : "no-token";
        if (!s.reason) {
          s.enabled = true;
          const n = ++gen;
          (watchRegistry.loader ?? (() => import("./index.js") as Promise<WatchChunk>))().then(
            (m) =>
              void (n == gen &&
                (c = m.startWatch(rt, t!, on, isSensitiveField, watchRegistry.senders ?? nativeSenders(), (why) => {
                  if (n == gen && s.enabled) (s.enabled = false), (s.reason = why);
                }))),
            () => ((s.enabled = false), (s.reason = "error")),
          );
        }
      }
      return s.enabled;
    },
    stop(): void {
      gen++;
      c?.stop(true);
      c = null;
      if (s.enabled) (s.enabled = false), (s.reason = "stopped");
    },
  };
  rt.addTeardown(() => (gen++, c?.stop(false)));
  if (on && !s.start() && s.reason == "no-token") (rt.global.console as Console | undefined)?.warn?.("[GenClass] watch: true needs the app's token; nothing is recorded.");
  return s;
}
