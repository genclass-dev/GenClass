// State whose objects point at each other, a tree whose nodes know their parent for one (CONTRACT §4, src/state/fields.ts):
// each of them stands for all the others, so hashing every one in full costs the square of their number.
import { describe, expect, it } from "vitest";
import { diffLeaves, flatten } from "../src/state/fields.js";

interface Folder {
  id: number;
  name: string;
  open: boolean;
  parent: Folder | null;
  children: Folder[];
}

let reads = 0;
/** `n` folders, four in each, in the order they were made. */
const tree = (n: number): Folder[] => {
  const all = Array.from({ length: n }, (_, id): Folder => ({ id, open: false, parent: null, children: [], get name() { return reads++, `folder ${id}`; } }));
  all.forEach((f, i) => {
    if (!i) return;
    f.parent = all[(i - 1) >> 2];
    f.parent.children.push(f);
  });
  return all;
};
const seen = (before: unknown, after: unknown) => diffLeaves(flatten("t", before), flatten("t", after)).map((c) => c.delta);

describe("state whose objects point at each other (CONTRACT §4)", () => {
  it.each(["a list", "a collection by id"])("costs the number of them, not its square: %s", (how) => {
    const cost = (n: number) => {
      const t = tree(n);
      reads = 0;
      flatten("t", how === "a list" ? t : Object.fromEntries(t.map((f) => [`f${f.id}`, f])));
      return reads / n;
    };
    const [few, many] = [cost(500), cost(4000)];
    expect(many).toBeLessThan(60);
    expect(many).toBeLessThan(few * 1.2);
  });

  it("the same tree made anew is no change", () => {
    expect(seen(tree(300), tree(300))).toEqual([]);
  });

  it("one of 200 changed in place, in a new list, is a change", () => {
    const t = tree(200);
    let before = flatten("t", t);
    for (const f of t) {
      f.open = true;
      const after = flatten("t", [...t], before);
      expect([f.id, diffLeaves(before, after).length]).toEqual([f.id, 1]);
      before = after;
    }
  });

  it("a longer or shorter list of the same objects differs by the one that came or went", () => {
    const t = tree(300);
    const before = flatten("t", t);
    const added = (delta: string) => /^a:\+(.*)\|-(.*)$/.exec(delta)!.slice(1).map((x) => (x ? x.split(",").length : 0));
    const shorter = flatten("t", t.slice(1), before);
    expect(added(diffLeaves(before, shorter)[0].delta)).toEqual([0, 1]);
    expect(added(diffLeaves(shorter, flatten("t", t, shorter))[0].delta)).toEqual([1, 0]);
  });

  it("one of 100 orders whose lines know their order is compared to its end", () => {
    const orders = (last: number) =>
      Array.from({ length: 100 }, (_, id) => {
        const o = { id, lines: [] as object[] };
        for (let i = 0; i < 60; i++) o.lines.push({ order: o, product: `product ${i}`, quantity: id === 20 && i === 59 ? last : 1 });
        return o;
      });
    expect(seen(orders(1), orders(1))).toEqual([]);
    expect(seen(orders(1), orders(2))).toHaveLength(1);
  });

  it.each(["a list", "a collection by id"])("a folder's own fields count however much is in it: %s of 600", (how) => {
    const t = tree(600);
    const root = t[0];
    for (let i = 0; i < 200; i++) root.children.push({ id: 1000 + i, name: `file ${i} of the first folder`, open: false, parent: root, children: [] });
    // the first folder in the middle of the list: not one of the few that are looked at again
    t.splice(0, 1);
    t.splice(301, 0, root);
    const as = (list: Folder[]) => (how === "a list" ? list : Object.fromEntries(list.map((f) => [`f${f.id}`, f])));
    const before = flatten("t", as(t));
    const with_ = (own: Partial<Folder>) => diffLeaves(before, flatten("t", as(t.map((f) => (f === root ? { ...f, ...own } : f))), before)).length;
    expect(with_({})).toBe(0);
    expect(with_({ open: true })).toBe(1);
    expect(with_({ name: "renamed" })).toBe(1);
    expect(with_({ onOpen: () => 1 } as object)).toBe(1);
  });

  it("a long row that points at nothing is compared to its end", () => {
    const rows = (last: string) => Array.from({ length: 50 }, (_, id) => ({ id, notes: Array.from({ length: 400 }, (_, i) => `note ${i} of ${id}`), z: id === 20 ? last : "" }));
    expect(seen(rows("a"), rows("a"))).toEqual([]);
    expect(seen(rows("a"), rows("b"))).toHaveLength(1);
  });
});
