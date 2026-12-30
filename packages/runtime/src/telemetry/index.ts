// Anonymous diagnostics (InitOptions.telemetry; packages/runtime/TELEMETRY.md). startTelemetry is called by
// createRuntime (src/index.ts) after the runtime is built.

import { late } from "../late.js";
import type { RuntimeImpl } from "../runtime.js";
import type { TelemetryOptions, TelemetryStatus } from "../types.js";
import { TelemetryClient, telemetryOff, type TelemetrySessionInfo } from "./client.js";
import { SIGNATURE, TELEMETRY_NOTICE, TELEMETRY_TOKEN_NOTICE, resolveTelemetry } from "./config.js";

export { DEFAULT_TELEMETRY_ENDPOINT, TELEMETRY_NOTICE, TELEMETRY_SCHEMA, resolveTelemetry } from "./config.js";
export { TelemetryClient, MAX_QUEUE, MAX_REQUEST_BYTES } from "./client.js";
export type { TelemetrySessionInfo } from "./client.js";

let noticeShown = false;

/** Tests only: show the console notice again. */
export function resetTelemetryNotice(): void {
  noticeShown = false;
}

export function startTelemetry(
  rt: RuntimeImpl,
  opt: boolean | TelemetryOptions | undefined,
  defaultOn: boolean,
  info: TelemetrySessionInfo,
  token?: string,
): TelemetryStatus {
  try {
    const res = resolveTelemetry(opt, rt.global, defaultOn);
    if (!res.on) return telemetryOff(res.reason);
    if (token) res.config.token = token;
    const client = new TelemetryClient(rt, res.config, rt.global, info);
    const say = () => {
      if (noticeShown || client.stopped) return;
      noticeShown = true;
      try {
        const con = (rt.global.console as Console | undefined) ?? (globalThis as { console?: Console }).console;
        con?.info?.(token ? `${TELEMETRY_NOTICE} ${TELEMETRY_TOKEN_NOTICE}` : TELEMETRY_NOTICE);
        // under the notice, once per page like it: what GenClass is, for whoever opens the console of a public site.
        // Only where the app left the console reports as they are
        if (rt.reportMode === "console") con?.info?.(SIGNATURE);
      } catch {
        /* ignore */
      }
    };
    // an opt-out in the page's settings may still come (late.ts): nothing is said before that, and nothing is sent
    if (late.said) late.said.push(say);
    else say();
    return client;
  } catch {
    return telemetryOff("error");
  }
}
