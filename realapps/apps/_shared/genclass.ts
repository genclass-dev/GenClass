// The app's GenClass integration: one line in production (`GenClass.init()`). The harness passes its options
// (recording decider, policy, hooks, situation budget) through `window.__GENCLASS_INIT__`, the way a test setup
// configures an SDK; feature flags come from `window.__RW_VARIANT` (the app's own flag service in production).
// Where the page runs without handing over its stores (way.ts), `rt.atom` and `rt.guard` are plain ones.
import "./first";
import type { Runtime } from "@genclass/runtime";
import { atom, guard } from "./plain";
import { init, wired } from "./way";

export { devtools } from "./way";

export const rt: Pick<Runtime, "atom" | "guard"> = wired ? init() : { atom, guard };

const g = globalThis as unknown as { __RW_VARIANT?: Record<string, unknown> };

/** A feature flag (latent bug or guard variant of this app). */
export function flag<T>(name: string, dflt: T): T {
  const v = g.__RW_VARIANT?.[name];
  return v === undefined ? dflt : (v as T);
}
