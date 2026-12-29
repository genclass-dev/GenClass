import type { AppManifest } from "../../src/shared/manifest.js";

const heats = [
  { id: 1, heat: "5 km juniors", state: "timing", finishers: 0 },
  { id: 2, heat: "10 km women", state: "timing", finishers: 0 },
  { id: 3, heat: "10 km men", state: "timing", finishers: 0 },
];

const manifest: AppManifest = {
  name: "b-racetimes",
  title: "Finish line upload",
  framework: "mithril",
  libs: ["mithril", "m.request", "rt.atom"],
  domain: "running-club-results",
  entry: "main.ts",
  integration: "stores",
  server: {
    base: "/api",
    collections: [
      { name: "heats", seed: heats, envelope: "bare" },
      { name: "parts", seed: [], envelope: "data", pageSize: 200, filters: ["heat"], required: ["heat", "rows"], createEcho: "id" },
    ],
  },
  variants: {
    lanes: [1, 3],
    repeats: ["go-on", "each-part", "from-start"],
    key: ["per-part", "per-part", "none"],
    press: ["disable", "none"],
    publish: ["when-complete", "always"],
  },
  truth: ["publish"],
  affordances: [
    { id: "sheet", kind: "select", sel: "select[name=sheet]", values: ["5 km juniors", "10 km women", "10 km men"], weight: 1.4, mode: "replace" },
    { id: "upload", kind: "click", sel: "button.upload", weight: 3, mode: "accumulate", dblclickP: 0.25, impatientP: 0.35 },
    { id: "late", kind: "type", sel: "input[name=late]", values: ["88 58:40 Runa Eide", "91 61:02 Piet Smit", "97 49:55 Ana Reis"], clear: true, enter: true, weight: 1.4, mode: "accumulate" },
    { id: "strike", kind: "click", sel: "tr.finisher button.strike", nth: 8, intent: "nth", weight: 1, mode: "accumulate" },
    { id: "check", kind: "click", sel: "button.check", weight: 0.9, mode: "replace", impatientP: 0.1 },
  ],
  weights: { "desk.alert": 0, "desk.progress": 0.2, "desk.sending": 0.1, "desk.late": 0.2 },
  errorSelector: ".alert",
  sessionMs: [22000, 55000],
};
export default manifest;
