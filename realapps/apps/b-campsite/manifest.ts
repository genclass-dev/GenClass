import type { AppManifest } from "../../src/shared/manifest.js";

const ground: [string, string, number, string][] = [
  ["Heron", "tent", 19, "by the stream"],
  ["Badger", "tent", 17, "under the oaks"],
  ["Kingfisher", "camper", 28, "hardstanding"],
  ["Otter", "camper", 31, "next to the jetty"],
  ["Barn owl", "cabin", 54, "wood stove"],
  ["Dormouse", "cabin", 49, "two bunks"],
];
const pitches = ground.map(([name, kind, price, place], i) => ({ id: `p${i + 1}`, name, kind, price, place }));
const bookings = [
  { id: 9001, slot: "Heron/Fri 5 June", pitch: "Heron", arrival: "Fri 5 June", nights: 2, guest: "Maud Vries", total: 38 },
  { id: 9002, slot: "Otter/Sat 6 June", pitch: "Otter", arrival: "Sat 6 June", nights: 3, guest: "Maud Vries", total: 93 },
];

const manifest: AppManifest = {
  name: "b-campsite",
  title: "Riverbend campsite: book a pitch",
  framework: "preact",
  libs: ["preact", "@preact/signals", "fetch", "rt.atom"],
  domain: "campsite-bookings",
  entry: "main.tsx",
  integration: "stores",
  server: {
    base: "/api",
    collections: [
      { name: "pitches", seed: pitches, idStyle: "slug", envelope: "bare", pageSize: 30 },
      { name: "bookings", seed: bookings, envelope: "items", pageSize: 60, required: ["guest", "slot"], normal: { guest: "trim" } },
    ],
  },
  variants: {
    key: ["per-form", "per-form", "per-send", "none"],
    repeats: ["by-hand", "twice", "twice"],
    button: ["disabled", "one-at-a-time", "open"],
    afterwards: ["read-again", "add-answer"],
    gone: ["is-fine", "is-trouble"],
  },
  affordances: [
    { id: "pick", kind: "click", sel: ".pitch button.pick", nth: 6, intent: "nth", weight: 1.6, mode: "replace", key: "pitch" },
    { id: "arrival", kind: "select", sel: "select[name=arrival]", values: ["Fri 5 June", "Sat 6 June", "Mon 8 June", "Wed 10 June"], weight: 1.2, mode: "replace" },
    { id: "nights", kind: "click", sel: "button.night", nth: 2, intent: "nth", weight: 1, mode: "accumulate", burst: [0, 2] },
    { id: "guest", kind: "type", sel: "input[name=guest]", values: ["Maud Vries", "Iker Sola", "Greta Lind"], clear: true, weight: 0.8, mode: "replace" },
    { id: "book", kind: "click", sel: "button.book", weight: 2.6, mode: "accumulate", dblclickP: 0.25, impatientP: 0.35 },
    { id: "cancel", kind: "click", sel: ".booking button.cancel", nth: 4, intent: "nth", weight: 1, mode: "accumulate", dblclickP: 0.15, impatientP: 0.15 },
  ],
  external: [{ kind: "delete", target: "bookings", perMin: 0.4 }],
  weights: { "form.guest": 0.3, "desk.trouble": 0, "desk.sending": 0.1, "desk.leaving": 0.1, "desk.thanks": 0.5 },
  errorSelector: "[role=alert]",
  sessionMs: [22000, 55000],
};
export default manifest;
