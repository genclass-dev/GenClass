import type { AppManifest } from "../../src/shared/manifest.js";

const streets = ["Acacia Road", "Albert Street", "Alder Mews", "Bakers Row", "Barn Hill", "Beech Avenue", "Canal Walk", "Castle Street", "Chapel Lane", "Church Street", "Corn Exchange", "Mill Lane", "Mill Street", "Milton Crescent"].map((name, i) => ({ id: 60 + i, name, ward: ["North", "Quayside", "Old Town"][i % 3], trees: 4 + ((i * 5) % 9) }));
const species = ["London plane", "Silver birch", "Field maple", "Small-leaved lime", "Rowan"];
const spots = ["opposite the bakery", "at the bus stop", "by the pump", "school gate", "north corner", "outside the chemist", "taxi rank", "library steps", "beside the postbox", "car park exit", "under the viaduct", "at the crossing", "dentist", "churchyard wall", "playground", "allotment gate", "fire station"];
const trees = Array.from({ length: 230 }, (_, i) => ({
  id: 17000 + i,
  tag: `T${17000 + i}`,
  street: streets[(i * 3) % streets.length]!.name,
  spot: spots[i % spots.length],
  species: species[(i * 7) % 5],
  planted: 1931 + ((i * 29) % 92),
  health: ["good", "good", "fair", "poor"][(i * 3) % 4],
  girth: 24 + ((i * 19) % 210),
}));

const manifest: AppManifest = {
  name: "a-streettrees",
  title: "Street tree register",
  framework: "jquery",
  libs: ["jquery", "$.ajax", "jqXHR.abort", "ajaxStart/ajaxStop"],
  domain: "municipal-tree-register",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "streets", seed: streets, search: ["name"], pageSize: 6, envelope: "bare" },
      { name: "trees", seed: trees, filters: ["street", "species", "health"], pageSize: 12, envelope: "items" },
      { name: "reports", seed: [], required: ["tree", "kind"], envelope: "items" },
    ],
  },
  variants: {
    suggest: ["abortPrevious", "compareText", "whenever", "whenever"],
    register: ["stamp", "abortPrevious", "whenever"],
    veil: ["counter", "global", "firstDone"],
  },
  affordances: [
    { id: "street", kind: "type", sel: "input[name=street]", values: ["mil", "chu", "al", "ca", "beech", "corn", "ch"], weight: 4, mode: "replace", clear: true, then: ["choose"] },
    { id: "choose", kind: "click", sel: "ul.suggestions li button", nth: 3, weight: 0, mode: "replace", intent: "aff", followOnly: true },
    { id: "species", kind: "select", sel: "select[name=species]", values: ["", "London plane", "Silver birch", "Field maple", "Rowan"], weight: 3, mode: "replace" },
    { id: "health", kind: "click", sel: "fieldset.health button", text: ["good", "fair", "poor", "any"], weight: 4, mode: "replace", key: "health", then: ["species"] },
    { id: "page", kind: "click", sel: ".pager button", text: ["Next", "Back"], weight: 2.5, mode: "accumulate", burst: [1, 3] },
    { id: "report", kind: "click", sel: "table.trees button.report", nth: 6, weight: 1.5, mode: "accumulate", dblclickP: 0.1, impatientP: 0.1 },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [22000, 55000],
};
export default manifest;
