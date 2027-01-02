// Console sentences about an app's own set-up that few pages ever print, so they are a lazy chunk of their own, loaded
// when there is one to say. Text only: nothing waits for it, and no decision depends on it. Owner: INSTALL.

import type { InitOptions } from "./types.js";

export const LABELS = "requests.labels: labels are names only ([A-Za-z0-9 _-], ≤ 5 words, ≤ 40 chars); other characters were stripped.";
export const LIMITS = "policy.maxActionsPerMinute is deprecated and ignored when actionLimits.perMinute is set.";
export const DISCOVERY = 'autoState needs the discovery code: use @genclass/runtime/auto or the script tag, or import "@genclass/runtime/discover" before GenClass.init().';

/** A token is set, but telemetry is off for this reason. */
export function unfed(reason: string | undefined): string {
  return reason === "local"
    ? "A token is set, but telemetry is off on local hosts (localhost, *.local, *.test, private networks), so this page does not feed your dashboard; your deployed site does."
    : `A token is set, but telemetry is off (${reason ?? "off"}), so nothing reaches your dashboard from this page.`;
}

/**
 * GenClass.init() was called on a running runtime with another mode, token or scope: where each one is set instead.
 * The rest of the line that starts with "[GenClass] Already running in <mode> mode".
 */
export function ignored(o: InitOptions, mode: boolean, token: boolean, scope: boolean): string {
  const parts = [` (started by @genclass/runtime/auto, the script tag or an earlier GenClass.init()), so this call's ${o.telemetry === false ? "other " : ""}options are ignored.`];
  if (mode) parts.push(`To change the mode: GenClass.runtime.setMode("${o.mode}"), or re-run \`npx @genclass/runtime init --mode ${o.mode}\`.`);
  if (token || scope) {
    const what = [token ? "token" : null, scope ? `scope "${o.scope}"` : null].filter(Boolean).join(" and ");
    parts.push(
      `The ${what} must be set where GenClass starts: GENCLASS_CONFIG = { ${token ? 'token: "gc_..."' : ""}${token && scope ? ", " : ""}${scope ? `scope: "${o.scope}"` : ""} } on window before the auto import (\`npx @genclass/runtime init\` writes it to genclass.config.ts/js), <meta name="genclass" content="${[token ? "token=gc_..." : null, scope ? `scope=${o.scope}` : null].filter(Boolean).join(", ")}"> in <head>, or ${[token ? "data-token" : null, scope ? "data-scope" : null].filter(Boolean).join(" / ")} on the script tag.`,
    );
  }
  return parts.join(" ");
}
