import type { AppManifest } from "../../src/shared/manifest.js";

const trails = [
  ["larch-ridge", "Larch Ridge", 11.4, 640, "Moderate", "Follow the old forestry road to the saddle, then the ridge in either direction. Exposed for the last kilometre."],
  ["heron-loop", "Heron Loop", 4.2, 60, "Easy", "Boardwalk around the marsh. The hide at the north end is open all year."],
  ["quarry-steps", "Quarry Steps", 6.8, 410, "Hard", "Six hundred stone steps, then a scramble. Take the east path down."],
  ["miller-gorge", "Miller Gorge", 8.9, 320, "Moderate", "Two fords and a rope bridge. Turn back when the lower ford is above the knee."],
  ["summit-direct", "Summit Direct", 13.6, 1180, "Hard", "The shortest way up and the steepest. No water after the hut."],
].map(([slug, name, km, climb, grade, about]) => ({ id: slug as string, name, km, climb, grade, about }));
const states = ["Dry", "Muddy", "Snow patches", "Icy in the shade", "Fallen tree at km 3"];
const conditions = trails.flatMap((t, i) => [0, 1, 2].map((k) => ({ id: 700 + i * 10 + k, trail: t.id, section: ["Lower", "Middle", "Upper"][k], state: states[(i * 2 + k) % 5], water: (i + k) % 2 ? "yes" : "no" })));
const words = ["Quiet morning, saw two deer.", "Parking full by nine.", "Bridge is fine again.", "Bring gaiters.", "Lovely light on the way down.", "Hut was closed."];
const hikers = ["Noor", "Jules", "Petra", "Olu", "Kim"];
const trips = Array.from({ length: 18 }, (_, i) => ({ id: 9100 + i, trail: trails[(i * 3) % 5]!.id, hiker: hikers[(i * 2) % 5], note: words[(i * 5) % 6] }));

const manifest: AppManifest = {
  name: "a-trailhead",
  title: "Trailhead",
  framework: "vue",
  libs: ["vue", "axios", "axios CancelToken/AbortController"],
  domain: "hiking-trails",
  entry: "main.ts",
  integration: "stores",
  build: { vueCompiler: true },
  server: {
    base: "/api",
    envelope: "data",
    collections: [
      { name: "trails", seed: trails, idStyle: "slug", envelope: "data" },
      { name: "conditions", seed: conditions, filters: ["trail"], envelope: "data" },
      { name: "trips", seed: trips, filters: ["trail"], envelope: "data", pageSize: 30, required: ["note"] },
    ],
  },
  variants: {
    panel: ["ticket", "cancel", "keyed", "assign", "assign"],
    reuse: ["session", "never", "never"],
    busy: ["count", "flag"],
    afterPost: ["reload", "append"],
  },
  affordances: [
    { id: "trail", kind: "click", sel: "nav.trails button", nth: 5, weight: 4, mode: "replace", intent: "aff" },
    { id: "hop", kind: "click", sel: "nav.trails button", nth: 5, weight: 3, mode: "replace", key: "trail", then: ["trail", "tab"] },
    { id: "tab", kind: "click", sel: "[role=tablist] button", text: ["About", "Conditions", "Trips"], weight: 5, mode: "replace", intent: "aff" },
    { id: "note", kind: "type", sel: "form.trip input[name=note]", values: ["Clear skies all day", "Ford was knee deep", "Lots of midges", "Great with kids", "Lost a glove near the hut"], weight: 1.6, mode: "replace", clear: true, requires: "form.trip", then: ["post"] },
    { id: "post", kind: "click", sel: "form.trip button.post", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.12, impatientP: 0.15 },
  ],
  external: [{ kind: "create", target: "trips", perMin: 3, data: [{ trail: "heron-loop", hiker: "Sam", note: "Kingfisher by the hide." }, { trail: "larch-ridge", hiker: "Iris", note: "Windy at the saddle." }] }],
  weights: { "panel.busy": 0.1, "panel.problem": 0, "panel.note": 0.3 },
  errorSelector: "[role=alert]",
  sessionMs: [20000, 55000],
};
export default manifest;
