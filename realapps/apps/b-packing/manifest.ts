import type { AppManifest } from "../../src/shared/manifest.js";

const gear: [string, string, string, boolean][] = [
  ["Four season tent", "Trailer", "Ruben", true],
  ["Sleeping mats", "Trailer", "Ruben", false],
  ["Gas burner", "Kitchen crate", "Lotte", false],
  ["Coffee grinder", "Kitchen crate", "Lotte", false],
  ["Cast iron pan", "Kitchen crate", "Imke", true],
  ["Rain jackets", "Duffel", "Imke", false],
  ["Head torches", "Duffel", "Ruben", false],
  ["First aid pouch", "Duffel", "Lotte", true],
  ["Folding chairs", "Trailer", "Imke", false],
];
const things = gear.map(([label, bag, carrier, packed], i) => ({ id: 5100 + i, label, bag, carrier, packed }));

const manifest: AppManifest = {
  name: "b-packing",
  title: "Camping trip: packing list",
  framework: "react",
  libs: ["react", "useOptimistic", "useFormStatus", "fetch"],
  domain: "camping-packing-list",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "things", seed: things, envelope: "bare", pageSize: 80, required: ["label"], echo: "sent" }],
  },
  variants: {
    keep: ["merge", "read-again"],
    order: ["line", "together"],
    addButton: ["form-status", "open"],
    wholeBag: ["per-thing", "assume-all"],
    onRefused: ["tell", "pretend", "silent"],
  },
  truth: ["onRefused", "wholeBag"],
  affordances: [
    { id: "pack", kind: "click", sel: "tr.thing button.pack", nth: 9, intent: "nth", weight: 4, mode: "accumulate", dblclickP: 0.12, impatientP: 0.12 },
    { id: "bag", kind: "click", sel: "section.bag button.whole", nth: 3, intent: "nth", weight: 1, mode: "accumulate", impatientP: 0.15 },
    { id: "label", kind: "type", sel: "input[name=label]", values: ["Marshmallow sticks", "Spare tent pegs", "Water canister", "Bug spray", "Playing cards"], weight: 1.8, clear: true, mode: "replace", then: ["add"] },
    { id: "add", kind: "click", sel: "form button[type=submit]", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.25, impatientP: 0.2 },
    { id: "leave", kind: "click", sel: "tr.thing button.leave", nth: 9, intent: "nth", weight: 0.9, mode: "accumulate", dblclickP: 0.1 },
  ],
  external: [{ kind: "update", target: "things", perMin: 1.5, data: [{ packed: true }, { carrier: "Lotte" }, { packed: false }] }],
  errorSelector: "[role=status].bad",
  sessionMs: [20000, 50000],
};
export default manifest;
