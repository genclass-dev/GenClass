import type { AppManifest } from "../../src/shared/manifest.js";

const manifest: AppManifest = {
  name: "b-hivelog",
  title: "Hive notebook",
  framework: "alpine",
  libs: ["alpinejs", "XMLHttpRequest", "rt.atom"],
  domain: "beekeeping",
  entry: "main.ts",
  integration: "stores",
  server: {
    base: "/api",
    collections: [{ name: "visits", seed: [{ id: 1, hive: "amber", by: "Jorun", about: "Added a second box" }], envelope: "bare" }],
    docs: [
      { name: "hive-amber", versioned: true, init: { note: "Calm at the entrance.", brood: 6, queenSeen: true, temper: "calm", version: 4 } },
      { name: "hive-birch", versioned: true, init: { note: "Mites counted: 3.", brood: 4, queenSeen: false, temper: "nervous", version: 2 } },
      { name: "hive-clover", versioned: true, init: { note: "", brood: 5, queenSeen: false, temper: "calm", version: 1 } },
    ],
  },
  variants: {
    overlap: ["newest-after", "stop-older", "free"],
    clash: ["merge", "theirs", "overwrite"],
    leaving: ["flush", "keep-timer"],
    wait: [900, 300],
    trouble: ["again-later", "tell"],
    status: ["honest", "saved-anyway"],
  },
  truth: ["status"],
  affordances: [
    { id: "note", kind: "type", sel: "textarea[name=note]", values: [" Two queen cells.", " Fed them syrup.", " Smells of clover.", " Moth in the corner.", " Propolis everywhere."], weight: 3, mode: "accumulate" },
    { id: "rewrite", kind: "type", sel: "textarea[name=note]", values: ["New frames given.", "Quiet, heavy boxes."], clear: true, weight: 0.8, mode: "replace" },
    { id: "brood", kind: "click", sel: "button.frame", nth: 2, intent: "nth", weight: 2, mode: "accumulate", burst: [0, 3] },
    { id: "queen", kind: "check", sel: "input[name=queen]", weight: 1.2, mode: "accumulate", dblclickP: 0.1 },
    { id: "temper", kind: "select", sel: "select[name=temper]", values: ["calm", "nervous", "angry"], weight: 0.9, mode: "replace" },
    { id: "hive", kind: "click", sel: "nav button", text: ["Amber", "Birch", "Clover"], intent: "text", weight: 1.6, mode: "replace" },
    { id: "now", kind: "click", sel: "button.now", weight: 0.6, mode: "accumulate", requires: "button.now", impatientP: 0.2 },
  ],
  external: [
    { kind: "doc", target: "hive-amber", perMin: 0.9, data: [{ temper: "nervous" }, { brood: 8 }] },
    { kind: "doc", target: "hive-birch", perMin: 0.6, data: [{ queenSeen: true }, { brood: 3 }] },
  ],
  weights: { "book.status": 0.3, "book.warning": 0, "book.loading": 0.1 },
  errorSelector: "[role=alert]",
  sessionMs: [24000, 60000],
};
export default manifest;
