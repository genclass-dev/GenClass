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

  it("ends when every read hands out new objects", () => {
    let made = 0;
    const node = (): object => (made++, { get left() { return node(); }, get right() { return node(); }, f() {} });
    cloneValue(node());
    expect(made).toBeLessThan(250_000);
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
