import type { AppManifest } from "../../src/shared/manifest.js";

const round: [string, string, number, number, string][] = [
  ["Willow Lane 4", "WM-2210", 1482, 1461, "new"],
  ["Harbour Steps 6", "WM-2211", 903, 899, "new"],
  ["Mill Road 12", "WM-2305", 2250, 1190, "new"],
  ["Priory Gardens 14", "WM-2306", 611, 598, "accepted"],
  ["Chapel Hill 1", "WM-2417", 3377, 3301, "new"],
  ["Foundry Row 3", "WM-2418", 87, 912, "query"],
  ["Orchard Close 9", "WM-2502", 1207, 1188, "new"],
  ["Beacon Street 11", "WM-2503", 745, 730, "new"],
  ["Station Yard 2", "WM-2611", 5120, 4990, "new"],
];
const readings = round.map(([address, meter, value, previous, state], i) => ({ id: 3000 + i, address, meter, value, previous, state }));

const manifest: AppManifest = {
  name: "b-meterreads",
  title: "Water meter readings",
  framework: "mobx-react",
  libs: ["react", "mobx", "mobx-react-lite", "ky", "rt.guard"],
  domain: "water-meter-readings",
  entry: "main.tsx",
  integration: "stores",
  server: {
    base: "/api",
    collections: [{ name: "readings", seed: readings, envelope: "data", pageSize: 60 }],
  },
  variants: {
    many: ["bulk", "one-by-one", "side-by-side"],
    partly: ["row-by-row", "all-fine"],
    repeats: ["safe-methods", "patch-too", "never"],
    locked: ["rows", "none"],
    typing: ["on-leave", "every-key"],
  },
  truth: ["partly"],
  affordances: [
    { id: "tickRow", kind: "check", sel: "tr.reading input[type=checkbox]", nth: 9, intent: "nth", weight: 4, mode: "accumulate" },
    { id: "accept", kind: "click", sel: "button.accept", weight: 1.8, mode: "accumulate", after: ["tickRow", "allNew"], dblclickP: 0.2, impatientP: 0.3 },
    { id: "query", kind: "click", sel: "button.query", weight: 0.9, mode: "accumulate", after: ["tickRow", "allNew"], dblclickP: 0.15, impatientP: 0.2 },
    { id: "allNew", kind: "click", sel: "button.all-new", weight: 0.8, mode: "replace" },
    { id: "value", kind: "type", sel: "tr.reading input.value", nth: 9, intent: "nth", values: ["1475", "918", "1250", "3390", "960"], clear: true, enter: true, weight: 1.6, mode: "replace" },
    { id: "failed", kind: "click", sel: "button.failed-only", weight: 1.4, mode: "accumulate", requires: "button.failed-only" },
  ],
  external: [{ kind: "create", target: "readings", perMin: 1.2, data: [{ address: "Ferry Cottage", meter: "WM-2700", value: 412, previous: 390, state: "new" }, { address: "Tollgate House", meter: "WM-2613", value: 77, previous: 61, state: "new" }] }],
  weights: { "round.alarm": 0, "round.summary": 0.3, "round.failed": 0.3, "round.picked": 0.5, "round.busy": 0.1, "round.typed": 0.3 },
  errorSelector: ".alarm",
  sessionMs: [22000, 55000],
};
export default manifest;
