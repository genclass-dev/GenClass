// The copies a rollback restores (CONTRACT §6): what they cost and what they leave alone. State may hold plain objects
// that point at each other, with functions in them (structuredClone refuses those): TanStack Table 9 and Ant Design's
// Tree keep such state in React, and copying it once per way to each object never ended.
import { describe, expect, it } from "vitest";
import { cloneValue } from "../src/state/fields.js";
import { setup } from "./helpers.js";

/** A table, its columns and its rows, each pointing at the others. */
function grid() {
  let reads = 0;
  const table: Record<string, unknown> = { getRows: () => rows };
  const columns = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, table, sort() {} }));
  const rows = Array.from({ length: 6 }, (_, i) => ({ id: i, table, columns }));
  Object.defineProperty(table, "all", { enumerable: true, get: () => (reads++, { columns, rows, table }) });
  return Object.assign(table, { columns, rows, first: rows[0], reads: () => reads });
}

describe("copies of state (CONTRACT §6)", () => {
  it("nothing in the copy is shared with the state it was made from", () => {
    const g = { f() {}, at: { x: 1 }, list: [{ n: 1 }], map: new Map([["a", { n: 1 }]]), set: new Set([{ n: 1 }]), day: new Date(7) };
    const c = cloneValue(g);
    expect(c.f).toBe(g.f); // structuredClone refuses it: this is the copy made by hand
    g.at.x = g.list[0].n = g.map.get("a")!.n = [...g.set][0].n = 2;
    g.list.push({ n: 3 });
    g.map.set("b", { n: 3 });
    g.set.add({ n: 3 });
    g.day.setTime(8);
    expect([c.at.x, c.list, [...c.map], [...c.set], c.day.getTime()]).toEqual([1, [{ n: 1 }], [["a", { n: 1 }]], [{ n: 1 }], 7]);
  });

  it("a class instance keeps its reference; a chain is copied to its end", () => {
    class Money { constructor(public amount: number) {} }
    const price = new Money(3);
    const chain = (n: number): { n: number; next?: unknown; f(): void } => ({ n, f() {}, ...(n ? { next: chain(n - 1) } : {}) });
    const g = { price, chain: chain(2000) };
    const c = cloneValue(g);
    expect(c.price).toBe(price);
    let [a, b, n] = [g.chain, c.chain, 0] as [ReturnType<typeof chain> | undefined, ReturnType<typeof chain> | undefined, number];
    for (; a && b; a = a.next as typeof a, b = b.next as typeof b) {
      if (a === b || a.n !== b.n) break;
      n++;
    }
    expect([n, a, b]).toEqual([2001, undefined, undefined]);
  });

  it("objects that point at each other are copied once, and point at each other in the copy", () => {
    const g = grid();
    const c = cloneValue({ grid: g, map: new Map([["g", g]]), set: new Set([g]), day: new Date(7), gaps: [1, , 3] }) as unknown as { grid: typeof g; map: Map<string, unknown>; set: Set<unknown>; day: Date; gaps: unknown[] };
    expect(g.reads()).toBe(1);
    expect(c.grid === g || c.grid.rows[5] === g.rows[5]).toBe(false);
    expect([c.grid.rows[5].table, c.grid.columns[3].table, c.map.get("g"), [...c.set][0]]).toEqual([c.grid, c.grid, c.grid, c.grid]);
    expect(c.grid.rows[0]).toBe(c.grid.first);
    expect(c.grid.getRows).toBe(g.getRows);
    expect([c.day.getTime(), c.gaps.length, 1 in c.gaps, c.gaps[2]]).toEqual([7, 3, false, 3]);
  });

  /** Every read hands out new objects. */
  let made = 0;
  const endless = (): Record<string, unknown> => (made++, { about: "x".repeat(900), get left() { return endless(); }, get right() { return endless(); }, f() {} });

  it("ends when every read hands out new objects: no copy, not half of one", () => {
    made = 0;
    expect(() => cloneValue(endless())).toThrow(/too large/);
    expect(made).toBeLessThan(2_500_000);
  });

  it("a store that cannot be copied is in no snapshot, is not tried again, and is not offered a rollback; the others are", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    const odd = rt.atom<Record<string, unknown>>("odd", { n: 0 });
    const own = rt.atom("own", { n: 0 });
    const { hub } = rt.internals;
    await clock.advance(1000);
    expect([...hub.snapshot().keys()]).toEqual(["odd", "own"]);
    odd.set(endless());
    own.set({ n: 1 });
    await clock.advance(5000);
    made = 0;
    expect([...hub.snapshot()]).toEqual([["own", { n: 1 }]]);
    expect(made).toBe(0);
  });

  it("an update in place of a value that cannot be copied is not held", () => {
    const { rt } = setup({ mode: "guard", triage: "always", policy: { holdWrites: true } });
    const add = (s: Record<string, unknown>) => ((s.count = (s.count as number) + 1), s);
    const small = rt.atom<Record<string, unknown>>("small", { count: 1 });
    const odd = rt.atom<Record<string, unknown>>("odd", { count: 1, tree: endless() });
    small.set(add);
    odd.set(add);
    expect([small.get().count, odd.get().count]).toEqual([1, 2]);
  });

  it("state GenClass never writes back is not read for a copy", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    let reads = 0;
    const value = (n: number) => ({ n, get list() { return reads++, [n]; }, f() {} });
    const { hub } = rt.internals;
    const seen = hub.register("Seen", "observed", { state0: 0 }, {});
    const own = rt.atom("own", { n: 0 });
    hub.observe(seen, { state0: value(1) }, null, false);
    own.set({ n: 1 });
    const before = reads;
    await clock.advance(5000);
    expect([...hub.snapshot().keys()]).toEqual(["own"]);
    expect(reads).toBe(before);
  });
});
