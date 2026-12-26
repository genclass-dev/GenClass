import type { AppManifest } from "../../src/shared/manifest.js";

const crops: [string, string, string][] = [
  ["Emmer wheat", "Triticum dicoccum", "Ethiopia"],
  ["Black oats", "Avena strigosa", "Wales"],
  ["Fava bean", "Vicia faba", "Morocco"],
  ["Tepary bean", "Phaseolus acutifolius", "Mexico"],
  ["Pearl millet", "Pennisetum glaucum", "Niger"],
  ["Grass pea", "Lathyrus sativus", "Bangladesh"],
  ["Quinoa", "Chenopodium quinoa", "Bolivia"],
  ["Naked barley", "Hordeum vulgare", "Nepal"],
  ["Cowpea", "Vigna unguiculata", "Nigeria"],
];
const accessions = crops.map(([crop, species, origin], i) => ({ id: `AC-${310 + i * 7}`, crop, species, origin, shelf: `${"ABC"[i % 3]}${2 + i}`, grams: 40 + ((i * 53) % 160) }));
const viability = accessions.map((a, i) => ({ id: a.id, percent: 61 + ((i * 17) % 37), sown: 50, tested: `20${17 + (i % 8)}-0${1 + (i % 9)}-14`, by: ["Moss", "Adeyemi", "Kaur"][i % 3] }));

const manifest: AppManifest = {
  name: "a-seedvault",
  title: "Seed vault",
  framework: "react",
  libs: ["react", "useReducer", "XMLHttpRequest"],
  domain: "seed-bank",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "accessions", seed: accessions, idStyle: "slug", filters: ["origin"], envelope: "bare" },
      { name: "viability", seed: viability, idStyle: "slug", envelope: "bare" },
    ],
  },
  variants: {
    details: ["perRow", "onePane", "onePaneUnchecked"],
    again: ["newest", "abort", "arrival"],
    reopen: ["remembered", "revalidate"],
    record: ["fromAnswer", "assumed"],
  },
  affordances: [
    { id: "toggle", kind: "click", sel: "li.accession button.toggle", nth: 9, weight: 7, mode: "replace", intent: "nth" },
    { id: "compare", kind: "click", sel: "li.accession button.toggle", nth: 9, weight: 3, mode: "replace", key: "toggle", then: ["toggle", "toggle"] },
    { id: "recheck", kind: "click", sel: "li.accession button.recheck", nth: 3, weight: 4, mode: "replace", intent: "nth", burst: [0, 2], impatientP: 0.2, requires: "li.accession button.recheck" },
    { id: "all", kind: "click", sel: "button.recheck-all", weight: 1, mode: "replace" },
    { id: "sprouted", kind: "type", sel: "li.accession input[name=sprouted]", values: ["47", "38", "41", "29", "50"], weight: 1.8, mode: "replace", clear: true, requires: "li.accession input[name=sprouted]", then: ["save"] },
    { id: "save", kind: "click", sel: "li.accession button.save", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.1 },
  ],
  external: [{ kind: "update", target: "viability", perMin: 9, data: [{ percent: 88, by: "Moss" }, { percent: 73, by: "Kaur" }, { percent: 59, by: "Adeyemi" }, { percent: 94, by: "Kaur" }] }],
  errorSelector: "[role=alert]",
  sessionMs: [20000, 55000],
};
export default manifest;
