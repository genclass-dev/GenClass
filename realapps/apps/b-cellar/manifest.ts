import type { AppManifest } from "../../src/shared/manifest.js";

const rack: [string, string, string, number, number][] = [
  ["Harvest bitter", "keg", "Bay A", 6, 4],
  ["Old Tollgate stout", "keg", "Bay A", 3, 3],
  ["Dry cider", "keg", "Bay A", 2, 3],
  ["Elderflower tonic", "crate", "Bay B", 14, 8],
  ["Ginger beer", "crate", "Bay B", 9, 6],
  ["House red", "case", "Bay C", 7, 5],
  ["Pale sherry", "case", "Bay C", 1, 2],
];
const stock = rack.map(([drink, unit, bay, onHand, low], i) => ({ id: 1200 + i, drink, unit, bay, onHand, low }));

const manifest: AppManifest = {
  name: "b-cellar",
  title: "Cellar stocktake",
  framework: "svelte",
  libs: ["svelte(runes)", "fetch", "localStorage", "navigator.onLine"],
  domain: "pub-cellar-stocktake",
  entry: "main.ts",
  integration: "observe",
  build: { svelte: true },
  server: {
    base: "/api",
    collections: [{ name: "stock", seed: stock, envelope: "items", pageSize: 50, adds: { delta: "onHand" } }],
  },
  variants: {
    entry: ["add-with-key", "set", "add"],
    leaves: ["after-answer", "before-send"],
    runners: ["one", "any"],
    bundle: ["same-drink", "none"],
    pause: ["grows", "steady"],
    onRefused: ["take-back", "count-anyway"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "plus", kind: "click", sel: ".drink button.plus", nth: 7, intent: "nth", weight: 4, mode: "accumulate", burst: [0, 3] },
    { id: "minus", kind: "click", sel: ".drink button.minus", nth: 7, intent: "nth", weight: 3, mode: "accumulate", burst: [0, 2] },
    { id: "delivery", kind: "click", sel: "button.delivery", nth: 3, intent: "nth", weight: 1, mode: "accumulate", dblclickP: 0.15 },
    { id: "sync", kind: "click", sel: "button.sync", weight: 0.8, mode: "replace", requires: "button.sync", impatientP: 0.2, dblclickP: 0.1 },
    { id: "bay", kind: "select", sel: "select[name=bay]", values: ["All bays", "Bay A", "Bay B", "Bay C", "All bays"], weight: 0.7, mode: "replace" },
  ],
  external: [{ kind: "update", target: "stock", perMin: 0.8, data: [{ low: 5 }, { low: 3 }] }],
  errorSelector: ".said",
  sessionMs: [22000, 60000],
};
export default manifest;
