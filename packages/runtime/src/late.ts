// The page's settings that come after the zero-code entry ran, but before anything else of the app did: a build that
// puts node_modules in a chunk of its own evaluates `@genclass/runtime/auto` first (cdn/auto-start.ts). Owner: INSTALL.
//
// Invariant: only while the page's modules are still being evaluated in one go. Settings that come later are not read.

import type { InitOptions, Runtime } from "./types.js";

export const late: {
  /** Set by index.ts: the running runtime takes these options. */
  apply?: (rt: Runtime, o: InitOptions) => void;
  /** While the settings may still come: what is said once they are known (the notice about diagnostics). */
  said: (() => void)[] | null;
} = { said: null };
