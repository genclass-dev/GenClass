import type { AppManifest } from "../../src/shared/manifest.js";

const taxa: [string, string][] = [
  ["Quercus robur", "Fagaceae"],
  ["Quercus petraea", "Fagaceae"],
  ["Fagus sylvatica", "Fagaceae"],
  ["Rosa canina", "Rosaceae"],
  ["Rosa rugosa", "Rosaceae"],
  ["Rubus idaeus", "Rosaceae"],
  ["Prunus avium", "Rosaceae"],
  ["Salvia pratensis", "Lamiaceae"],
  ["Salvia glutinosa", "Lamiaceae"],
  ["Mentha aquatica", "Lamiaceae"],
  ["Thymus serpyllum", "Lamiaceae"],
  ["Carex nigra", "Cyperaceae"],
  ["Carex flava", "Cyperaceae"],
  ["Eriophorum vaginatum", "Cyperaceae"],
];
const collectors = ["E. Lindqvist", "P. Oduya", "M. Castellanos", "H. Brandt", "R. Sato"];
const places = ["Gotland", "Black Forest", "Tatra foothills", "Lake Mjøsa", "Karst plateau", "Vosges"];
const specimens = Array.from({ length: 56 }, (_, i) => {
  const [taxon, family] = taxa[(i * 5) % taxa.length]!;
  return { id: 40210 + i, barcode: `HB-${String(40210 + i)}`, taxon, family, collector: collectors[(i * 3) % 5], locality: places[(i * 7) % 6], year: 1884 + ((i * 17) % 130), sheets: 1 + (i % 3), remark: i % 4 ? "" : "fruiting, label handwritten" };
});

const manifest: AppManifest = {
  name: "a-herbarium",
  title: "Herbarium specimens",
  framework: "react",
  libs: ["react", "useState", "useEffect", "fetch"],
  domain: "herbarium-catalogue",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "specimens", seed: specimens, search: ["taxon", "collector", "locality"], filters: ["family"], pageSize: 10, envelope: "results" }],
  },
  variants: {
    lookup: ["cleanup", "abort", "answerFor", "plain", "plain"],
    pauseMs: [250, 0, 0, 120],
    sheet: ["cleanup", "plain"],
    whileLoading: ["keep", "blank"],
  },
  affordances: [
    { id: "term", kind: "type", sel: "input[name=term]", values: ["quercus", "rosa", "salvia", "carex", "lindqvist", "gotland", "sato", "mentha", "vosges", "ru"], weight: 6, mode: "replace", clear: true },
    { id: "family", kind: "select", sel: "select[name=family]", values: ["", "", "Fagaceae", "Rosaceae", "Lamiaceae"], weight: 2, mode: "replace" },
    { id: "open", kind: "click", sel: "table.hits button.sheet", nth: 6, weight: 2.5, mode: "replace", intent: "aff" },
    { id: "leaf", kind: "click", sel: "table.hits button.sheet", nth: 6, weight: 2, mode: "replace", key: "open", then: ["open", "open"] },
    { id: "close", kind: "click", sel: "aside.sheet button.close", weight: 0.7, mode: "replace", after: ["open"], requires: "aside.sheet" },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [20000, 55000],
};
export default manifest;
