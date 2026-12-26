import type { AppManifest } from "../../src/shared/manifest.js";

const shelf: [string, number, number, boolean][] = [
  ["Grandma turns eighty", 2019, 64, true],
  ["Lisbon in the rain", 2021, 118, false],
  ["First tooth, first bike", 2022, 41, true],
  ["Garden before and after", 2020, 27, false],
  ["Cousins at the lake", 2023, 152, true],
  ["Kitchen renovation", 2024, 33, false],
  ["Snow week", 2024, 88, false],
  ["Untitled album", 2025, 12, false],
];
const albums = shelf.map(([title, year, photos, shared], i) => ({ id: `alb${i + 1}`, title, year, photos, shared }));

const manifest: AppManifest = {
  name: "b-albums",
  title: "Family photo albums",
  framework: "vue",
  libs: ["vue", "@tanstack/vue-query", "ofetch", "rt.guard"],
  domain: "family-photo-albums",
  entry: "main.ts",
  integration: "stores",
  build: { vueCompiler: true },
  server: {
    base: "/api",
    collections: [{ name: "albums", seed: albums, idStyle: "prefixed", envelope: "items", pageSize: 40, unique: ["title"], normal: { title: "trim" }, echo: "item" }],
  },
  variants: {
    showEarly: ["cache", "overlay"],
    commitOn: ["once", "enter-and-blur"],
    refresh: ["when-quiet", "always", "none"],
    discard: ["at-once", "after-answer"],
    onRefused: ["old-name", "leave", "shrug"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "open", kind: "click", sel: ".album button.name", nth: 8, intent: "nth", weight: 3.5, mode: "accumulate", then: ["rename"] },
    { id: "rename", kind: "type", sel: ".album input.rename", values: ["Picnic with the neighbours", "Autumn walks", "Everyone at the harbour", "The old house", "School play", " Birthday table "], clear: true, enter: true, weight: 0, mode: "accumulate", followOnly: true, requires: ".album input.rename" },
    { id: "share", kind: "click", sel: ".album button.share", nth: 8, intent: "nth", weight: 2, mode: "accumulate", dblclickP: 0.15, impatientP: 0.1 },
    { id: "discard", kind: "click", sel: ".album button.discard", nth: 8, intent: "nth", weight: 0.8, mode: "accumulate", dblclickP: 0.15, impatientP: 0.15 },
    { id: "year", kind: "select", sel: "select[name=since]", values: ["2019", "2021", "2023", "2019"], weight: 0.6, mode: "replace" },
  ],
  external: [
    { kind: "update", target: "albums", perMin: 1.2, data: [{ photos: 71 }, { photos: 130 }, { shared: true }] },
    { kind: "create", target: "albums", perMin: 0.4, data: [{ title: "Phone upload, unsorted", year: 2025, photos: 19, shared: false }] },
  ],
  weights: { "desk.note": 0, "desk.editing": 0.2, "desk.typed": 0.2, "albums.page": 0, "desk.since": 0.3 },
  errorSelector: "[role=alert]",
  sessionMs: [22000, 55000],
};
export default manifest;
