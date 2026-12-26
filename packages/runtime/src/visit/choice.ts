// The visitor picks one thing of several that stand together (rows, tabs, days, cards): what was asked for the one and for
// the other, and which of them a part of the page is about (for src/visit/ignored.ts and src/visit/stale.ts).

import { parts } from "../reflex/asked.js";
import { low, saysLow } from "./names.js";
import type { Notes, Write } from "./notes.js";

/** What a good answer said, in small letters. */
export const said = (a: Write): string => low(a.answer?.());
/**
 * The longer texts and numbers of an answer (the first 200), but for what `not` says as well. (What stands between two
 * texts begins with one of `:,}]`.)
 */
export const words = (a: string, not: string): string[] => [...new Set(a.match(/"[^"\\:,}\]][^"\\]{3,}"(?!:)|\d{3,}/g))].slice(0, 200).map((x) => x.replace(/"/g, "")).filter((x) => !not.includes(x));
export const has = (text: string, l: string[]): boolean => l.some((x) => text.includes(x));

/** The last read before this one that asked the same of another thing, and the one value in which they differ, then and now. */
export function switched(n: Notes, a: Write): [Write, string, string] | undefined {
  const b = parts(a.op);
  for (const before of n.asks.filter((x) => x.t < a.t).reverse()) {
    const old = parts(before.op);
    const [d, more] = [...old].filter(([k, v]) => b.get(k) !== v);
    const now = d && b.get(d[0]);
    if (now && !more && old.size === b.size) return [before, d[1], now];
  }
  return undefined;
}

/** The nearest part of the page around `el` that names one of two things, if it names only the second. */
export function about(el: Element | null | undefined, a: string[], b: string[]): Element | undefined {
  for (let x = el; x; x = x.parentElement) {
    const t = saysLow(x);
    if (has(t, a)) return undefined;
    if (has(t, b)) return x;
  }
  return undefined;
}
