import type { AppManifest } from "../../src/shared/manifest.js";

const library: [string, string, string, number, number, boolean, boolean][] = [
  ["Fernwood cardigan", "Isla Moss", "DK", 1150, 48, true, true],
  ["Saltmarsh mittens", "Oona Lahti", "worsted", 210, 31, false, false],
  ["Lighthouse cowl", "Petra Vidal", "bulky", 180, 12, false, false],
  ["Heather lace shawl", "Isla Moss", "lace", 820, 77, true, false],
  ["Brambleberry socks", "Junko Arai", "DK", 380, 54, false, true],
  ["Kestrel yoke pullover", "Oona Lahti", "worsted", 1320, 96, false, false],
  ["Moonrise beret", "Celeste Roy", "DK", 160, 9, false, false],
  ["Driftline scarf", "Petra Vidal", "worsted", 540, 22, true, false],
  ["Quarry slippers", "Junko Arai", "bulky", 240, 17, false, false],
  ["Dewdrop christening blanket", "Celeste Roy", "lace", 1400, 63, false, true],
];
const patterns = library.map(([title, designer, weight, meters, hearts, hearted, queued], i) => ({ id: 810 + i, title, designer, weight, meters, hearts, hearted, queued }));

const manifest: AppManifest = {
  name: "b-knitting",
  title: "Stitch & Co pattern library",
  framework: "react",
  libs: ["react", "@tanstack/react-query", "useMutation(onMutate)", "fetch"],
  domain: "knitting-patterns",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      {
        name: "patterns",
        seed: patterns,
        envelope: "results",
        pageSize: 40,
        filters: ["weight", "queued"],
        actions: { love: { inc: "hearts", by: 1, set: { hearted: true } }, unlove: { inc: "hearts", by: -1, set: { hearted: false } } },
      },
    ],
  },
  variants: {
    refetches: ["cancel", "cancel", "leave"],
    undo: ["fields", "snapshot"],
    after: ["last-one-refetches", "use-answer", "refetch"],
    presses: ["in-order", "lock", "free"],
    retry: [0, 0, 2],
    onRefused: ["undo", "keep", "quiet"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "heart", kind: "click", sel: ".card button.heart", nth: 8, intent: "nth", weight: 4, mode: "accumulate", dblclickP: 0.15, impatientP: 0.15 },
    { id: "queue", kind: "click", sel: ".card button.queue", nth: 8, intent: "nth", weight: 2, mode: "accumulate", dblclickP: 0.1 },
    { id: "weight", kind: "select", sel: "select[name=weight]", values: ["any", "lace", "DK", "worsted", "bulky", "any"], weight: 1, mode: "replace" },
    { id: "unqueue", kind: "click", sel: ".my-queue button.unqueue", nth: 3, intent: "nth", weight: 0.7, mode: "accumulate", requires: ".my-queue button.unqueue" },
  ],
  external: [
    { kind: "action", target: "patterns", verb: "love", perMin: 2, where: { hearted: true } },
    { kind: "create", target: "patterns", perMin: 0.4, data: [{ title: "Harbour fog hat", designer: "Oona Lahti", weight: "worsted", meters: 190, hearts: 1, hearted: false, queued: false }] },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [22000, 60000],
};
export default manifest;
