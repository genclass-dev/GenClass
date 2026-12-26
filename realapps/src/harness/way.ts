// Which way a visit runs GenClass (apps/_shared/way.ts), drawn by its seed.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hashAll, Rng } from "../../../sim/src/rng.js";
import type { AppManifest } from "../shared/manifest.js";
import type { Way } from "../shared/types.js";

/** wired | installed: every visit; mixed: as its seed says, INSTALLED of them as installed. */
export type Sight = "wired" | "installed" | "mixed";
export const INSTALLED = 0.6;
export function wayOf(seed: number, sight: Sight = "mixed"): "wired" | "installed" {
  if (sight !== "mixed") return sight;
  return new Rng(hashAll("way", seed)).next() < INSTALLED ? "installed" : "wired";
}
export function sightArg(x: string | undefined, dflt: Sight): Sight {
  if (!x) return dflt;
  if (x !== "wired" && x !== "installed" && x !== "mixed") throw new Error(`--sight wired|installed|mixed, not ${x}`);
  return x;
}

/** What keeps the app's state, as automatic discovery meets it: a Redux store (however the page is rendered), React's own
 * state or a store that React reads, anything else. */
export function stateOf(app: Pick<AppManifest, "framework" | "libs">): "redux" | "react" | "other" {
  if (app.libs.some((l) => /^(redux|react-redux|@reduxjs\/)/.test(l))) return "redux";
  return app.framework === "react" ? "react" : "other";
}

/** Whether the app was built with devtools that work in production, where it could be: a Redux app mostly was (Redux
 * Toolkit has them on unless told not to, in production builds too), a Zustand one only when it asked for them. An
 * open-source app has them as its own source says (undefined here: what GenClass found tells). */
export function devtoolsOf(seed: number, app: Pick<AppManifest, "framework" | "libs" | "source">): boolean | undefined {
  if (app.source) return undefined;
  const p = stateOf(app) === "redux" ? 0.7 : app.libs.includes("zustand") ? 0.3 : 0;
  return p ? new Rng(hashAll("devtools", seed)).next() < p : undefined;
}

/** The ways that the apps of a build can run. One from before there were any only runs wired, whatever it is told. */
export function waysIn(dist: string): Way[] {
  const f = join(dist, "ways.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Way[]) : ["wired"];
}
