import type { AppManifest } from "../../src/shared/manifest.js";

const routes = [
  { id: "sound", name: "Kestrel Sound", minutes: 35 },
  { id: "outer", name: "Outer Skerries", minutes: 95 },
  { id: "bay", name: "Bay crossing", minutes: 20 },
];
const boats = ["MV Tern", "MV Guillemot", "MV Fulmar"];
const sailings: Record<string, unknown>[] = [];
let id = 3100;
for (const [r, route] of routes.entries()) {
  for (let d = 0; d < 14; d++) {
    const n = 2 + ((r * 3 + d * 2) % 3);
    for (let k = 0; k < n; k++) {
      const mins = 390 + ((r * 47 + d * 25 + k * 175) % 800);
      sailings.push({
        id: id++,
        route: route.id,
        date: `2026-07-${String(6 + d).padStart(2, "0")}`,
        departs: `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`,
        boat: boats[(r + d + k) % 3],
        cars: (d * 7 + k * 11 + r) % 26,
      });
    }
  }
}

const manifest: AppManifest = {
  name: "a-ferrytimes",
  title: "Ferry timetable",
  framework: "svelte",
  libs: ["svelte 5 runes", "fetch"],
  domain: "ferry-timetable",
  entry: "main.ts",
  integration: "observe",
  build: { svelte: true },
  server: {
    base: "/api",
    collections: [
      { name: "routes", seed: routes, idStyle: "slug", envelope: "bare" },
      { name: "sailings", seed: sailings, filters: ["route", "date"], envelope: "bare" },
      { name: "holds", seed: [], required: ["sailing"], envelope: "bare" },
    ],
  },
  variants: {
    answers: ["compare", "abort", "prefetch", "take", "take"],
    spinner: ["pending", "switch"],
    hold: ["locked", "open"],
  },
  affordances: [
    { id: "day", kind: "click", sel: "ol.week button", nth: 7, weight: 6, mode: "replace", intent: "aff" },
    { id: "next", kind: "click", sel: "button.later", weight: 4, mode: "accumulate", burst: [1, 4] },
    { id: "previous", kind: "click", sel: "button.earlier", weight: 1.5, mode: "accumulate", burst: [0, 2] },
    { id: "route", kind: "select", sel: "select[name=route]", values: ["sound", "outer", "bay"], weight: 3, mode: "replace" },
    { id: "hold", kind: "click", sel: "li.sailing button.hold", nth: 4, weight: 2.5, mode: "accumulate", dblclickP: 0.2, impatientP: 0.25 },
  ],
  external: [{ kind: "update", target: "sailings", perMin: 4, data: [{ cars: 2 }, { cars: 0 }, { cars: 9 }] }],
  errorSelector: "[role=alert]",
  sessionMs: [18000, 50000],
};
export default manifest;
