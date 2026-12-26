import type { AppManifest } from "../../src/shared/manifest.js";

const flight: [string, string, string, number, number][] = [
  ["Ashdown blue", "cow", "Sussex", 3.8, 14],
  ["Tomme de Brel", "goat", "Drôme", 4.1, 9],
  ["Kvarn vintage", "cow", "Skåne", 4.4, 21],
  ["Rocca nera", "sheep", "Sardinia", 3.5, 11],
  ["Clover farm brie", "cow", "Vermont", 3.9, 16],
  ["Serra velha", "sheep", "Estrela", 4.6, 8],
  ["Smoked juniper", "goat", "Telemark", 3.2, 12],
];
const cheeses = flight.map(([name, milk, region, average, votes], i) => ({ id: `ch-${i + 1}`, name, milk, region, average, votes }));
const scores = flight.map(([name], i) => ({ id: `ch-${i + 1}`, name, stars: i === 1 ? 4 : i === 4 ? 2 : 0, aromas: i === 1 ? ["nutty"] : [] }));

const manifest: AppManifest = {
  name: "b-cheese",
  title: "Cheese tasting sheet",
  framework: "react",
  libs: ["react", "zustand", "immer", "fetch", "WebSocket"],
  domain: "cheese-tasting",
  entry: "main.tsx",
  integration: "stores",
  server: {
    base: "/api",
    collections: [
      { name: "cheeses", seed: cheeses, idStyle: "slug", envelope: "bare", pageSize: 30, live: true },
      { name: "scores", seed: scores, idStyle: "slug", envelope: "bare", pageSize: 30, echo: "sent" },
    ],
    streams: { cheeses: { wrap: "cheese", rev: "edition", patch: true, onConnect: "nothing" } },
  },
  variants: {
    sending: ["one-by-one", "newest-only", "free"],
    echo: ["ignore", "if-current", "always"],
    myAverage: ["derived", "running"],
    onRefused: ["last-saved", "leave", "leave-and-tick"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "stars", kind: "click", sel: ".cheese button.star", nth: 35, intent: "nth", weight: 5, mode: "accumulate", dblclickP: 0.1, impatientP: 0.1 },
    { id: "aroma", kind: "click", sel: ".cheese button.aroma", nth: 28, intent: "nth", weight: 2.5, mode: "accumulate", dblclickP: 0.08 },
    { id: "clear", kind: "click", sel: ".cheese button.clear", nth: 4, intent: "nth", weight: 0.7, mode: "accumulate", requires: ".cheese button.clear" },
    { id: "sort", kind: "select", sel: "select[name=sort]", values: ["flight", "mine", "group"], weight: 0.6, mode: "replace" },
  ],
  external: [{ kind: "update", target: "cheeses", perMin: 5, data: [{ average: 3.9, votes: 17 }, { average: 4.2, votes: 18 }, { average: 4.0, votes: 19 }, { average: 3.7, votes: 20 }] }],
  weights: { "tasting.trouble": 0, "tasting.saving": 0.1, "tasting.ticked": 0.3, "tasting.sort": 0.3, "tasting.live": 0.1 },
  relations: [
    {
      name: "my average is the mean of my stars",
      fields: ["tasting.mean", "tasting.sheet"],
      check: (s) => {
        const given = Object.values((s.tasting?.sheet ?? {}) as Record<string, { stars: number }>).filter((x) => x.stars > 0);
        return !given.length || Math.abs(s.tasting.mean - given.reduce((n, x) => n + x.stars, 0) / given.length) < 0.01;
      },
    },
  ],
  errorSelector: ".cheese .trouble, [role=alert]",
  sessionMs: [20000, 55000],
};
export default manifest;
