// What the runtime can see of an app. In production many apps show it no state at all (their data layer has no store
// it knows), some only let it watch (React state, stores behind devtools), few give it atoms it can write. Every world
// is one of these, so the model learns to decide from the network and the page when the state is out of sight.
//
// The page is the text a visitor would read: string and number fields of the stores, lists as rows. Some fields are
// not shown, some numbers are formatted, some pages show nothing readable (a canvas, a virtual list).

import type { AppEnv, AtomLike, StoreBackend } from "../app/env.js";
import { PlainBackend } from "../app/env.js";
import { hashAll } from "../rng.js";

export type Sight = "atoms" | "observed" | "mixed" | "none";

export const pct = (...k: unknown[]): number => hashAll("sight", ...(k as string[])) % 1000;

export function sightOf(seed: number): Sight {
  const x = pct(seed);
  return x < 300 ? "atoms" : x < 500 ? "observed" : x < 650 ? "mixed" : "none";
}

interface ObservingRuntime {
  atom<T>(name: string, initial: T, opts?: { resync?: () => Promise<unknown> | unknown }): AtomLike<T>;
  observedStore?(base: string, initial: unknown, source: string): { write(v: unknown, w: unknown): void } | null;
  ctx?: { peek(): unknown; isUserSync(op: unknown): boolean };
}

/** Who writes right now, as src/discover records it. */
function writer(rt: ObservingRuntime): unknown {
  const amb = rt.ctx?.peek() ?? null;
  const lazy = !!amb && typeof (amb as { materialize?: unknown }).materialize === "function";
  return { amb, user: !!amb && !lazy && rt.ctx!.isUserSync(amb) };
}

/** The app's stores in a real run: runtime atoms, stores it only watches, or stores it never hears of. */
export function sightBackend(rt: ObservingRuntime, seed: number, sight: Sight): StoreBackend {
  const plain = new PlainBackend();
  return {
    atom: (name, initial, opts) => {
      const x = pct(seed, name);
      const kind = sight === "mixed" ? (x < 350 ? "atoms" : x < 600 ? "observed" : "none") : sight;
      if (kind === "atoms" || (kind === "observed" && !rt.observedStore)) return rt.atom(name, initial, opts);
      const a = plain.atom(name, initial);
      if (kind === "none") return a;
      const o = rt.observedStore!(name, initial, "react");
      if (!o) return a;
      return {
        ...a,
        set: (next) => {
          const before = a.get();
          a.set(next);
          const now = a.get();
          if (!Object.is(before, now)) o.write(now, writer(rt));
        },
      };
    },
  };
}

export const HIDDEN_FIELD = /^(id|_id|uuid|version|rev|revision|etag|clientId|seq)$/;

function show(v: unknown, path: string, seed: number, out: string[], depth: number): void {
  if (out.length > 1500 || v === null || v === undefined || typeof v === "boolean") return;
  if (typeof v === "number") out.push(pct(seed, path.replace(/\d+/g, "#"), "fmt") < 350 ? v.toLocaleString("en-US") : String(v));
  else if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (let i = 0; i < Math.min(v.length, 25); i++) show(v[i], `${path}.#`, seed, out, depth + 1);
  else if (typeof v === "object" && depth < 4) {
    let n = 0;
    for (const [k, x] of Object.entries(v)) {
      const p = /^\d+$|^[0-9a-f-]{8,}$/.test(k) || depth === 2 ? `${path}.#${k.length < 20 && depth < 2 ? k : ""}` : `${path}.${k}`;
      if (HIDDEN_FIELD.test(k)) continue;
      // the first field of a row (its name) nearly always shows
      if (pct(seed, p, "shown") < (n++ === 0 ? 940 : 700)) show(x, p, seed, out, depth + 1);
    }
  }
}

export function renderPage(env: AppEnv, seed: number): string {
  if (pct(seed, "page") < 80) return "";
  const out: string[] = [];
  for (const s of env.stores) show(s.atom.get(), s.name, seed, out, 0);
  return out.join(" ").replace(/\s+/g, " ");
}
