// State whose objects point at each other, a tree whose nodes know their parent for one (CONTRACT §4, src/state/fields.ts):
// each of them stands for all the others, so hashing every one in full costs the square of their number. What is done
// about that must not be felt by rows that point at nothing, however long they are.
import { describe, expect, it } from "vitest";
import { changeText, diffLeaves, flatten } from "../src/state/fields.js";
import { setup } from "./helpers.js";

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

  it.each(["a list", "a collection by id"])("the same objects sent again after one was removed by hand are no change: %s", (how) => {
    const as = (list: Folder[]) => (how === "a list" ? list : Object.fromEntries(list.map((f) => [`f${f.id}`, f])));
    const t = tree(300);
    for (const i of [299, 150, 37, 1]) {
      const all = flatten("t", as(t));
      t.splice(i, 1);
      const less = flatten("t", as(t), all);
      expect([i, diffLeaves(all, less).length, diffLeaves(less, flatten("t", structuredClone(as(t)), less)).length]).toEqual([i, 1, 0]);
    }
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

describe("long rows that point at nothing (CONTRACT §4)", () => {
  // about 1,400 characters each, as an API sends articles, products or messages
  const row = (id: number) => ({ id, title: `Article ${id}`, body: `${id} ${"lorem ipsum dolor sit amet ".repeat(50)}` });
  const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i + 1));
  const byId = (list: { id: number }[]) => Object.fromEntries(list.map((r) => [`a${r.id}`, r]));
  const text = (before: ReturnType<typeof flatten>, after: unknown) => diffLeaves(before, flatten("t", after, before)).map((c) => changeText(c, (_p, v) => v));

  it.each([99, 100, 101, 150, 400])("%s of them: one more is one more, and another order is another order", (n) => {
    const before = flatten("t", rows(n));
    expect(text(before, rows(n + 1))).toEqual([expect.stringMatching(new RegExp(`^${n} → ${n + 1} items: added \\{id: ${n + 1}, [^}]*\\}$`))]);
    expect(text(before, rows(n).reverse())).toEqual([`${n} items, reordered`]);
    expect(text(before, rows(n).map((r) => (r.id === 60 ? { ...r, title: "New" } : r)))).toEqual([expect.stringMatching(new RegExp(`^${n} items, 1 changed: \\{id: 60[^}]*\\}$`))]);
    expect(text(flatten("t", byId(rows(n))), byId(rows(n + 1)))).toEqual([expect.stringMatching(new RegExp(`^${n} → ${n + 1} entries: added a${n + 1}: `))]);
  });

  it.each(["a list", "a collection by id"])("an answer with what the page shows already is no change: %s", (how) => {
    const as = (list: { id: number }[]) => (how === "a list" ? list : byId(list));
    const all = rows(150);
    const before = flatten("t", as(all));
    for (const now of [all.filter((r) => r.id !== 5), all.slice(1), [row(999), ...all], [...all].reverse(), all.slice(0, 100)]) {
      const mine = flatten("t", as(now), before);
      expect(diffLeaves(mine, flatten("t", JSON.parse(JSON.stringify(as(now))), mine))).toEqual([]);
    }
  });
});

describe("a chain of steps, each holding the one before (CONTRACT §4)", () => {
  interface Step {
    text: string;
    before: Step | null;
  }
  const chain = (n: number, last = "") => {
    let s: Step | null = null;
    for (let i = 0; i < n; i++) s = { text: `step ${i}${i === n - 1 ? last : ""}`, before: s };
    return s;
  };

  it("of any length is written as the app asked, and the newest step counts", () => {
    const { rt } = setup({ mode: "observe" });
    const undo = rt.atom<Step | null>("undo", null);
    for (const n of [10, 900, 3000, 50_000]) {
      const s = chain(n);
      undo.set(s);
      expect(undo.get()).toBe(s);
      expect(seen({ undo: chain(n) }, { undo: s })).toEqual([]);
      expect(seen({ undo: chain(n, "!") }, { undo: s })).toHaveLength(1);
    }
  });
});

describe("a value that cannot be read (CONTRACT §4)", () => {
  const revoked = () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };
  const failing = { get name(): string { throw new Error("not signed in"); } };
  it.each<[string, () => unknown]>([
    ["a revoked proxy", revoked],
    ["a getter that throws", () => failing],
    ["one in a list", () => [1, failing]],
    ["one far down", () => ({ a: { b: { c: { d: { e: failing } } } } })],
    ["one among many", () => Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i === 40 ? failing : i]))],
  ])("is written as the app asked, counts as undefined, and all beside it is seen: %s", (_, make) => {
    const s = setup();
    const st = s.rt.atom<{ odd: unknown; n: number }>("player", { odd: null, n: 0 });
    const odd = make();
    st.set({ odd, n: 1 });
    expect(st.get().odd).toBe(odd);
    st.set({ odd, n: 2 });
    st.set({ odd: null, n: 3 });
    const f = s.rt.internals.hub.field("player.n")!;
    expect(f.hist.map((h) => h.after)).toEqual([1, 2, 3]);
    expect(() => JSON.stringify([s.rt.history(), s.rt.stores()])).not.toThrow();
  });
});
