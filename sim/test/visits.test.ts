import { describe, expect, it } from "vitest";
import { familyRows, visitTable, type Visit } from "../src/visit-table.js";

const v = (seed: number, kinds: string[], finalClient: number, finalServer: number, shownErrors = 0, ran = {}): Visit => ({ seed, family: kinds.join("+"), kinds, ran, cost: { total: finalClient + finalServer, finalClient, finalServer, shownErrors, uncaught: 0 } });

describe("whole visits, per kind of app", () => {
  const none = [v(1, ["cart"], 1, 0), v(2, ["cart", "form"], 0, 25, 1), v(3, ["form"], 0, 0, 1), v(4, ["form"], 0, 0), { seed: 5, family: "form", error: "x" }];
  const withIt = [v(1, ["cart"], 0, 0, 0, { "delivery/discard": 1 }), v(2, ["cart", "form"], 0, 25, 1), v(3, ["form"], 0, 25, 0, { "failure/retry": 1 }), v(4, ["form"], 0, 0)];

  it("counts trouble, wrong ends, and what a second batch repaired or made wrong", () => {
    const rows = Object.fromEntries(familyRows(none, withIt).map((r) => [r.kind, [r.visits, r.trouble, r.wrong, r.touched, r.repaired, r.broken, r.better, r.worse]]));
    expect(rows).toEqual({ all: [4, 3, 2, 2, 1, 1, 1, 1], cart: [2, 2, 2, 1, 1, 0, 1, 0], form: [3, 2, 1, 1, 0, 1, 0, 1] });
  });

  it("without a second batch: the trouble alone, and only visits that both have are compared", () => {
    expect(familyRows(none).map((r) => [r.kind, r.visits, r.repaired, r.broken])).toEqual([["all", 4, 0, 0], ["form", 3, 0, 0], ["cart", 2, 0, 0]]);
    expect(familyRows(none, withIt.slice(0, 1)).map((r) => r.visits)).toEqual([1, 1]);
    expect(visitTable(none, withIt).split("\n")).toHaveLength(4);
  });
});
