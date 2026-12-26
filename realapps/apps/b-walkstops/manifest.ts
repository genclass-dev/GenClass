import type { AppManifest } from "../../src/shared/manifest.js";

const places: [string, number, string][] = [
  ["Customs house steps", 8, "Meet by the anchor"],
  ["Fish market arcade", 12, "Closed on Mondays"],
  ["Rope makers alley", 6, "Mind the cobbles"],
  ["Seamen's chapel", 10, "Quiet voices inside"],
  ["Dry dock viewpoint", 9, "Windy, hats off"],
  ["Lamplighter's cottage", 7, "Private garden, stay on the path"],
  ["Old brewery yard", 15, "Tasting for groups over ten"],
  ["Ferry bell", 5, "Rings at noon"],
];
const stops = places.map(([title, minutes, hint], i) => ({ id: 21 + i, title, minutes, hint }));

const manifest: AppManifest = {
  name: "b-walkstops",
  title: "Harbour walk planner",
  framework: "vue",
  libs: ["vue", "pinia(setup store)", "axios", "rt.guard"],
  domain: "guided-walks",
  entry: "main.ts",
  integration: "stores",
  build: { vueCompiler: true },
  server: {
    base: "/api",
    collections: [{ name: "stops", seed: stops, envelope: "bare", pageSize: 50, echo: "sent" }],
    docs: [{ name: "harbour-walk", init: { order: [21, 22, 23, 24, 25, 26, 27], guide: "Tove" } }],
  },
  variants: {
    send: ["newest", "chain", "each"],
    answer: ["skip-older", "apply"],
    minutes: ["debounce", "each"],
    onRefused: ["reload", "leave", "call-it-saved"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "grab", kind: "click", sel: ".stop button.handle", nth: 7, intent: "nth", weight: 3.5, mode: "accumulate", then: ["place"] },
    { id: "place", kind: "click", sel: "button.place", nth: 7, weight: 0, mode: "accumulate", followOnly: true, requires: "button.place", dblclickP: 0.08 },
    { id: "longer", kind: "click", sel: ".stop button.longer", nth: 7, intent: "nth", weight: 2, mode: "accumulate", burst: [0, 3] },
    { id: "shorter", kind: "click", sel: ".stop button.shorter", nth: 7, intent: "nth", weight: 1, mode: "accumulate", burst: [0, 2] },
    { id: "leaveOut", kind: "click", sel: ".stop button.leave-out", nth: 7, intent: "nth", weight: 0.9, mode: "accumulate" },
    { id: "putBack", kind: "click", sel: ".left-out button.put-back", nth: 2, intent: "nth", weight: 1, mode: "accumulate", requires: ".left-out button.put-back" },
  ],
  external: [
    { kind: "update", target: "stops", perMin: 0.8, data: [{ hint: "Scaffolding until June" }, { hint: "Ask for Bram at the door" }, { minutes: 11 }] },
  ],
  weights: { "itinerary.grabbed": 0.1, "itinerary.saving": 0.1, "itinerary.problem": 0, "itinerary.saved": 0.3 },
  relations: [
    {
      name: "no stop twice in the walk",
      fields: ["itinerary.order"],
      check: (s) => !s.itinerary || new Set(s.itinerary.order).size === s.itinerary.order.length,
    },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [22000, 55000],
};
export default manifest;
