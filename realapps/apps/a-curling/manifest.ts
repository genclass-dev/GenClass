import type { AppManifest } from "../../src/shared/manifest.js";

const teams = [["Granite", "Loch Ness"], ["Rideau", "Sweep Dreams"], ["Hammer Time", "Bonspiel Bees"], ["Hog Line", "Button Club"]];
const games = teams.map(([red, yellow], i) => ({ id: `sheet-${"ABCD"[i]}`, sheet: "ABCD"[i], red, yellow, redScore: (i * 2) % 5, yellowScore: (i + 1) % 4, end: 3 + (i % 3), hammer: i % 2 ? "red" : "yellow", state: "playing" }));
const remarks = ["Draw to the button.", "Through the house.", "A freeze, that is staying there.", "Measured: one point.", "Hits and rolls out.", "Guard is a touch heavy.", "Double takeout!", "They blank the end.", "Light, needs more sweep."];
const commentary = Array.from({ length: 6 }, (_, i) => ({ id: 300 + i, sheet: "ABCD"[(i * 3) % 4], remark: remarks[(i * 2) % 9] }));

const manifest: AppManifest = {
  name: "a-curling",
  title: "Bonspiel live",
  framework: "preact",
  libs: ["preact", "@preact/signals", "EventSource"],
  domain: "curling-scores",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "games", seed: games, idStyle: "slug", live: true, envelope: "items", actions: { red: { inc: "redScore", by: 1 }, yellow: { inc: "yellowScore", by: 1 }, next: { inc: "end", by: 1 } } },
      { name: "commentary", seed: commentary, live: true, envelope: "items" },
      { name: "cheers", seed: [], required: ["sheet"], envelope: "items" },
    ],
    streams: {
      games: { at: "ts", onConnect: "all", ready: true },
      commentary: { seq: "n", at: "ts", atUnit: "s", onConnect: { last: 10 }, log: true },
    },
  },
  variants: {
    board: ["latestPerSheet", "swapWhenReady", "asItComes"],
    remarks: ["inOrder", "startOver", "add", "add"],
    highlight: ["changed", "off"],
  },
  affordances: [
    { id: "sheet", kind: "click", sel: ".board button.follow", nth: 4, weight: 4, mode: "replace", intent: "nth" },
    { id: "cheer", kind: "click", sel: ".board button.cheer", nth: 4, weight: 3, mode: "accumulate", burst: [0, 2] },
    { id: "all", kind: "click", sel: "button.everything", weight: 1.2, mode: "replace" },
  ],
  external: [
    { kind: "action", target: "games", perMin: 9, verb: "red", where: { state: "playing" } },
    { kind: "action", target: "games", perMin: 9, verb: "yellow", where: { state: "playing" } },
    { kind: "action", target: "games", perMin: 8, verb: "next", where: { state: "playing" } },
    { kind: "update", target: "games", perMin: 5, data: [{ hammer: "red" }, { hammer: "yellow" }] },
    { kind: "update", target: "games", perMin: 0.8, where: { end: { $gte: 7 } }, data: [{ state: "final" }] },
    { kind: "create", target: "commentary", perMin: 24, data: remarks.map((remark, i) => ({ sheet: "ABCD"[(i * 5) % 4], remark })) },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [25000, 60000],
};
export default manifest;
