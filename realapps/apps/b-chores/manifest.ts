import type { AppManifest } from "../../src/shared/manifest.js";

const week: [string, string, string, number, boolean][] = [
  ["Empty the dishwasher", "Kitchen", "Noa", 2, true],
  ["Water the balcony", "Outside", "Finn", 1, false],
  ["Take out the glass", "Outside", "Noa", 2, false],
  ["Vacuum the stairs", "Hallway", "Papa", 4, false],
  ["Feed the rabbits", "Outside", "Finn", 1, true],
  ["Fold the towels", "Bathroom", "Mira", 3, false],
  ["Descale the kettle", "Kitchen", "Papa", 3, false],
  ["Match the socks", "Bedroom", "Mira", 2, false],
];
const chores = week.map(([title, room, who, points, done], i) => ({ id: 70 + i, title, room, who, points, done }));

const manifest: AppManifest = {
  name: "b-chores",
  title: "Family chore board",
  framework: "svelte",
  libs: ["svelte", "svelte/store", "fetch", "rt.guard"],
  domain: "household-chores",
  entry: "main.ts",
  integration: "stores",
  build: { svelte: true },
  server: {
    base: "/api",
    collections: [{ name: "chores", seed: chores, envelope: "items", pageSize: 60, required: ["title"], createEcho: "id", normal: { title: "trim" } }],
  },
  variants: {
    newRow: ["take-id", "read-again", "add-answer"],
    earlyTick: ["hold", "locked", "send"],
    reads: ["not-while-saving", "newest-read", "any"],
    onRefused: ["take-back", "stay", "stay-quiet"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "tick", kind: "check", sel: "li.chore input[type=checkbox]", nth: 9, intent: "nth", weight: 4, mode: "accumulate", dblclickP: 0.12 },
    { id: "title", kind: "type", sel: "input[name=chore]", values: ["Clean the fish tank", "Sort the recycling", "Wipe the fridge shelves", "Sweep the porch", "Air the duvets"], clear: true, weight: 1.6, mode: "replace", then: ["who", "add"] },
    { id: "did", kind: "type", sel: "input[name=chore]", values: ["Took out the glass", "Fed the neighbour's cat", "Fixed the garden gate"], clear: true, weight: 1.1, mode: "replace", then: ["who", "add", "doneAlready"] },
    { id: "who", kind: "select", sel: "select[name=who]", values: ["Noa", "Finn", "Mira", "Papa"], weight: 0, mode: "replace", followOnly: true },
    { id: "add", kind: "click", sel: "button.add", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.2, impatientP: 0.15 },
    { id: "doneAlready", kind: "check", sel: "li.chore:last-child input[type=checkbox]", weight: 0, mode: "accumulate", followOnly: true },
    { id: "remove", kind: "click", sel: "li.chore button.remove", nth: 9, intent: "nth", weight: 1, mode: "accumulate", dblclickP: 0.08 },
    { id: "person", kind: "click", sel: ".points button", nth: 4, intent: "nth", weight: 0.6, mode: "accumulate" },
  ],
  external: [
    { kind: "update", target: "chores", perMin: 1.2, data: [{ done: true }, { done: false }, { who: "Mira" }] },
    { kind: "create", target: "chores", perMin: 0.4, data: [{ title: "Buy lamp oil", room: "Anywhere", who: "Papa", points: 1, done: false }] },
  ],
  weights: { "chores.busy": 0.1, "chores.message": 0, "form.title": 0.3, "form.who": 0.3, "form.only": 0.3 },
  errorSelector: ".banner",
  sessionMs: [20000, 55000],
};
export default manifest;
