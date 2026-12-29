import type { AppManifest } from "../../src/shared/manifest.js";

const makers = ["J. Blaeu", "A. Ortelius", "H. Moll", "Ordnance Office", "C. Colton", "G. De L'Isle"];
const subjects: Record<string, string[]> = {
  coast: ["Harbour of Marrow Bay", "Sands and soundings off Penhale", "The Ness and its lights", "Approaches to Oban", "Chart of the Skagerrak", "Tides at the river mouth"],
  town: ["Plan of the walled town", "Market quarter by parish", "Tramways and depots", "Fire insurance plan, sheet 4", "The new docks", "Streets renamed since 1840"],
  county: ["Hundreds of the shire", "Turnpikes and tolls", "Parks and seats", "Coalfields, east", "Drainage of the levels", "Canals proposed"],
};
const places = ["Aldmere", "Brackwater", "Corvane", "Dunholt", "Eskdale", "Farnley", "Gannet Point", "Hexby", "Inverloch", "Jarrow", "Kelsea", "Lydd", "Morven", "Netherby", "Orford", "Pellworm", "Quarley", "Rothsay", "Selkirk", "Thirsk", "Ulverton"];
const maps = Array.from({ length: 63 }, (_, i) => {
  const kind = ["coast", "town", "county"][i % 3]!;
  return { id: 2000 + i, title: `${places[i % 21]}: ${subjects[kind]![(i * 5) % 6]!.toLowerCase()}${i >= 42 ? " (second state)" : ""}`, kind, maker: makers[(i * 7) % 6], year: 1590 + ((i * 41) % 310), width: 30 + ((i * 13) % 60), height: 22 + ((i * 17) % 50) };
});

const manifest: AppManifest = {
  name: "a-oldmaps",
  title: "Map room",
  framework: "solid",
  libs: ["solid-js", "solid-js/html", "fetch", "cursor pagination"],
  domain: "historic-map-collection",
  entry: "main.ts",
  integration: "observe",
  build: { jsx: "solid-html" },
  server: {
    base: "/api",
    collections: [
      { name: "maps", seed: maps, filters: ["kind"], search: ["title", "maker"], pageSize: 7, envelope: "items" },
      { name: "requests", seed: [], required: ["mapId"], envelope: "items" },
    ],
  },
  variants: {
    page: ["generation", "abort", "sameKind", "append", "append"],
    more: ["busy", "byId", "eager"],
    order: ["refetch", "local"],
  },
  affordances: [
    { id: "kind", kind: "click", sel: "nav.kinds button", nth: 4, weight: 2.5, mode: "replace", intent: "aff" },
    { id: "leaf", kind: "click", sel: "button.more", weight: 2.5, mode: "accumulate", then: ["kind"] },
    { id: "more", kind: "click", sel: "button.more", weight: 4, mode: "accumulate", dblclickP: 0.15, impatientP: 0.25 },
    { id: "order", kind: "select", sel: "select[name=order]", values: ["year", "-year", "title"], weight: 2, mode: "replace" },
    { id: "ask", kind: "click", sel: "li.map button.ask", nth: 8, weight: 1.5, mode: "accumulate", dblclickP: 0.1 },
  ],
  external: [{ kind: "create", target: "maps", perMin: 2, data: [{ title: "Survey of the reservoir", kind: "county", maker: "Ordnance Office", year: 1891, width: 44, height: 40 }, { title: "Lighthouse approaches", kind: "coast", maker: "H. Moll", year: 1702, width: 38, height: 30 }] }],
  errorSelector: "[role=alert]",
  sessionMs: [20000, 55000],
};
export default manifest;
