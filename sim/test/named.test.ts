import { expect, it } from "vitest";
import { named } from "../src/gen/named.js";

it("--triggers names decisions by trigger, by an action on offer and by the numbers of a sense", () => {
  const d = { trigger: "delivery", actions: ["deliver", "again"], features: { "u.copy": 1 } };
  expect(["delivery", "delivery/again", "delivery:u.", "delivery/again:u."].map((n) => named(d, [n]))).toEqual([true, true, true, true]);
  expect(["failure", "delivery/park", "delivery:j.", "failure/again"].map((n) => named(d, [n]))).toEqual([false, false, false, false]);
  expect(named(d, ["failure", "delivery/again"])).toBe(true);
});
