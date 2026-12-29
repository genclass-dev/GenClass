import type { AppManifest } from "../../src/shared/manifest.js";

const harvest: [string, string, number, number, number][] = [
  ["Rainbow chard", "bunch", 2, 1, 14],
  ["New potatoes", "kg", 3, 2, 40],
  ["Sugar snap peas", "punnet", 3, 0, 9],
  ["Hispi cabbage", "head", 2, 1, 18],
  ["Strawberries", "punnet", 4, 1, 6],
  ["Spring onions", "bunch", 1, 0, 25],
  ["Broad beans", "bag", 2, 0, 11],
  ["Duck eggs", "half dozen", 5, 1, 7],
];
const crops = harvest.map(([crop, unit, credits, boxed, left], i) => ({ id: 301 + i, crop, unit, credits, boxed, left }));

const manifest: AppManifest = {
  name: "b-farmbox",
  title: "Your veg box",
  framework: "solid",
  libs: ["solid-js", "solid-js/store", "solid-js/html", "fetch", "rt.guard"],
  domain: "csa-farm-box",
  entry: "main.ts",
  integration: "stores",
  build: { jsx: "solid-html" },
  server: {
    base: "/api",
    collections: [{ name: "crops", seed: crops, envelope: "data", pageSize: 40, adds: { more: "boxed" } }],
    docs: [{ name: "delivery", init: { day: "Thursday", swap: true, note: "Leave it with the neighbour" } }],
  },
  variants: {
    amount: ["set", "set", "add"],
    tries: [1, 3],
    answer: ["when-quiet", "take", "skip"],
    limit: ["credits", "after"],
    onRefused: ["give-back", "keep", "quiet"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "more", kind: "click", sel: "li.crop button.more", nth: 8, intent: "nth", weight: 4.5, mode: "accumulate", burst: [0, 2], dblclickP: 0.06 },
    { id: "less", kind: "click", sel: "li.crop button.less", nth: 8, intent: "nth", weight: 2.5, mode: "accumulate", burst: [0, 1] },
    { id: "none", kind: "click", sel: "li.crop button.none", nth: 4, intent: "nth", weight: 0.7, mode: "accumulate", requires: "li.crop button.none" },
    { id: "swap", kind: "check", sel: "input[name=swap]", weight: 0.7, mode: "accumulate", dblclickP: 0.1 },
    { id: "day", kind: "select", sel: "select[name=day]", values: ["Wednesday", "Thursday", "Friday"], weight: 0.8, mode: "replace" },
  ],
  external: [{ kind: "update", target: "crops", perMin: 2, data: [{ left: 5 }, { left: 3 }, { left: 12 }, { left: 8 }] }],
  weights: { "box.said": 0, "box.hint": 0.1, "box.sending": 0.1 },
  relations: [
    {
      name: "credits used match the box",
      fields: ["box.used", "box.crops"],
      check: (s) => !s.box || s.box.used === s.box.crops.reduce((n: number, c: { boxed: number; credits: number }) => n + c.boxed * c.credits, 0),
    },
  ],
  errorSelector: "output.said:not(:empty)",
  sessionMs: [20000, 50000],
};
export default manifest;
