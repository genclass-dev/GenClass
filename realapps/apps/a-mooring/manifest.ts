import type { AppManifest } from "../../src/shared/manifest.js";

const piers = ["East pier", "West pier", "Inner basin"];
const berths = Array.from({ length: 27 }, (_, i) => ({ id: 500 + i, code: `${"EWB"[i % 3]}${1 + Math.floor(i / 3)}`, pier: piers[i % 3], maxLength: 8 + ((i * 5) % 11), power: i % 4 !== 0, night: 22 + ((i * 7) % 5) * 6 }));
const tides = Array.from({ length: 10 }, (_, d) => ({ id: `08-${String(10 + d).padStart(2, "0")}`, high: `${String((5 + d) % 24).padStart(2, "0")}:${String((d * 17) % 60).padStart(2, "0")}`, metres: 3.1 + ((d * 7) % 14) / 10, wind: ["SW 3", "W 4", "NW 5", "S 2"][d % 4] }));

const manifest: AppManifest = {
  name: "a-mooring",
  title: "Visitor berths",
  framework: "vanilla",
  libs: ["fetch", "template strings", "Promise.all", "AbortController"],
  domain: "marina-berths",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "berths", seed: berths, filters: ["pier"], pageSize: 40, envelope: "items" },
      { name: "tides", seed: tides, idStyle: "slug", envelope: "bare" },
      { name: "bookings", seed: [], required: ["berth", "nights"], envelope: "items" },
    ],
  },
  variants: {
    latest: ["selection", "abort", "queue", "overwrite", "overwrite"],
    pair: ["together", "separate"],
    settle: [0, 200, 0],
    book: ["key", "disable", "bare"],
  },
  affordances: [
    { id: "arrival", kind: "click", sel: ".days button", nth: 10, weight: 5, mode: "replace", intent: "aff" },
    { id: "length", kind: "click", sel: ".length button", text: ["+", "−"], weight: 5, mode: "accumulate", burst: [1, 4] },
    { id: "pier", kind: "select", sel: "select[name=pier]", values: ["", "East pier", "West pier", "Inner basin"], weight: 2, mode: "replace" },
    { id: "nights", kind: "select", sel: "select[name=nights]", values: ["1", "2", "3", "7"], weight: 1.5, mode: "replace" },
    { id: "book", kind: "click", sel: "table.berths button.book", nth: 5, weight: 1.8, mode: "accumulate", dblclickP: 0.2, impatientP: 0.2 },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [18000, 50000],
};
export default manifest;
