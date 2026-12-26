// How this page runs GenClass. An app is written once, in the wired form (rt.atom, rt.guard, useGenClassState, the Redux
// and Zustand adapters); the harness says at load time which of these it is:
//   wired      GenClass.init(), and the app hands it its stores;
//   installed  the one line a customer adds, `import "@genclass/runtime/auto"` before everything else. No store reaches
//              GenClass by hand: the same names are plain stores (plain.ts, react.ts, redux.ts, zustand.ts), and GenClass
//              has what automatic state discovery finds;
//   bare       the plain stores and no GenClass at all.
// The harness reads the state of an app with plain stores itself (`own` below), so what a visit cost is measured the same
// way whatever GenClass can see.
import { GenClass } from "@genclass/runtime";
import { startAuto } from "@genclass/runtime/auto-start";

/** What the harness wants to hear of the app's own stores. It changes nothing in the page. */
export interface Own {
  add(name: string, get: () => unknown): void;
  /** The app writes: the value before, and the one it puts there. */
  write(name: string, before: unknown, after: unknown): void;
  /** The store changed by itself (a library's own mutation). */
  changed(name: string): void;
}
interface Told {
  sight: "wired" | "installed" | "bare";
  /** The app was built with its Redux or Zustand devtools on. */
  devtools: boolean;
  own: Own;
  /** Answered here: the way that this bundle really ran (one from before there were ways says nothing). */
  ran?: string;
}
type Options = Parameters<typeof GenClass.init>[0];
const g = globalThis as unknown as { __RW_WAY__?: Told; __GENCLASS_INIT__?: Options; GENCLASS_CONFIG?: Options };
const told = g.__RW_WAY__;

export const sight = told?.sight ?? "wired";
export const wired = sight === "wired";
/** Redux Toolkit's `devTools` (on by default, in production builds too), Zustand's `devtools(..., { enabled })`. */
export const devtools = told?.devtools ?? true;
export const own: Own = told?.own ?? { add() {}, write() {}, changed() {} };
if (told) told.ran = sight;

/** The one line, with the harness's options where a customer's own would be: window.GENCLASS_CONFIG. */
export function install(): void {
  g.GENCLASS_CONFIG = g.__GENCLASS_INIT__;
  startAuto();
}
/** The line of an app that hands over its stores. */
export const init = () => GenClass.init(g.__GENCLASS_INIT__ ?? {});
