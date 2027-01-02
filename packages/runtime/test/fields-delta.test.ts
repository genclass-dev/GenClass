// The change signature of an array write (state/fields.ts deltaOf, "identical change" facts): the rows both lists start
// and end with are skipped, and what is left must be what comparing every row gives, or a signature would change.
import { describe, expect, it } from "vitest";
import { deltaOf, leafOf, multisetDiff } from "../src/state/fields.js";

/** The comparison of every row, written the plain way. */
function everyRow(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const removed = [...before];
  const added = after.filter((h) => {
    const i = removed.indexOf(h);
    if (i >= 0) removed.splice(i, 1);
    return i < 0;
  });
  return { added, removed };
}

const sorted = (d: { added: string[]; removed: string[] }) => ({ added: [...d.added].sort(), removed: [...d.removed].sort() });

/** Repeatable numbers (LCG). */
function rng(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) % n;
}

/** One to three edits: replace, insert, remove, swap, repeat, cut or turn around. */
function edited(a: string[], r: (n: number) => number): string[] {
  const b = a.slice();
  for (let k = 1 + r(3); k > 0; k--) {
    const i = r(b.length || 1);
    const j = r(b.length || 1);
    const what = r(7);
    if (what === 1) b.splice(i, 0, `h${r(12)}`);
    else if (what === 2) b.splice(i, 1);
    else if (what === 5) b.length = r(b.length + 1);
    else if (what === 6) b.reverse();
    else if (b.length) {
      if (what === 0) b[i] = `h${r(12)}`;
      else if (what === 3) [b[i], b[j]] = [b[j], b[i]];
      else b.push(b[i]);
    }
  }
  return b;
}

describe("state/fields: the change signature of an array (CONTRACT §4)", () => {
  it("skipping the rows both lists start and end with gives what comparing every row gives (3,000 random edits, many equal rows)", () => {
    const r = rng(7);
    for (let c = 0; c < 3000; c++) {
      const a = Array.from({ length: r(40) }, () => `h${r(12)}`);
      const b = edited(a, r);
      expect(sorted(multisetDiff(a, b)), JSON.stringify([a, b])).toEqual(sorted(everyRow(a, b)));
    }
  });

  it("one row replaced in 5,000 names only that row; a copy and a new order are no added rows", () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ id: i, price: i % 97 }));
    const before = leafOf(items);
    const next = items.slice();
    next[1234] = { id: 1234, price: 1 };
    const after = leafOf(next, before);
    expect(deltaOf(before, after)).toBe(`a:+${after.elems![1234]}|-${before.elems![1234]}`);
    expect(deltaOf(after, leafOf(next.slice(), after))).toBe(`o:${after.hash}`);
    const turned = leafOf([...next].reverse(), after);
    expect(deltaOf(after, turned)).toBe(`o:${turned.hash}`);
  });
});
