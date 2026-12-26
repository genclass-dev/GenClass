import type { AppManifest } from "../../src/shared/manifest.js";

const morning: [string, string, number][] = [
  ["Nurse Adeline", "Good morning! Rosa slept until eight and had porridge.", 2],
  ["Bram", "Lovely. Did she wear the blue cardigan?", 0],
  ["Nurse Adeline", "She did, and she won two rounds of rummy.", 3],
  ["Aunt Celia", "I will bring the photo book on Sunday.", 1],
];
const updates = morning.map(([from, text, thanks], i) => ({ id: `u${i + 1}`, from, text, thanks, createdAt: new Date(Date.UTC(2026, 2, 31, 8, 10 + i * 7)).toISOString() }));

const manifest: AppManifest = {
  name: "b-carenotes",
  title: "Updates about Rosa",
  framework: "vanilla",
  libs: ["rxjs", "rxjs/ajax", "EventSource", "dom"],
  domain: "care-home-family-updates",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "updates", seed: updates, idStyle: "prefixed", envelope: "items", pageSize: 80, live: true, actions: { thank: { inc: "thanks", by: 1 } }, required: ["text"] },
      { name: "visits", seed: [{ id: 1, who: "Aunt Celia", day: "Sunday" }], envelope: "bare" },
    ],
    streams: { updates: { mid: "ref", wrap: "update", onConnect: "since", sseEvent: true } },
  },
  variants: {
    outgoing: ["one-at-a-time", "all-at-once"],
    repeats: ["by-hand", "by-itself"],
    stamp: ["key", "none"],
    mine: ["client_id", "text", "id"],
    box: ["empty-on-send", "empty-on-answer"],
    thanks: ["ignore-while-busy", "each"],
    visit: ["put", "post"],
  },
  affordances: [
    { id: "write", kind: "type", sel: "form.say input", values: ["Is she eating well?", "Tell her we love her", "Can we call at six?", "The dog says hello", "What about her glasses?"], clear: true, weight: 3, mode: "accumulate", then: ["send"] },
    { id: "send", kind: "click", sel: "form.say button", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.25, impatientP: 0.3 },
    { id: "thank", kind: "click", sel: "li.update button.thank", nth: 6, intent: "nth", weight: 1.8, mode: "accumulate", dblclickP: 0.2, impatientP: 0.15 },
    { id: "resend", kind: "click", sel: "li.update button.resend", nth: 3, weight: 1.6, mode: "accumulate", requires: "li.update button.resend", impatientP: 0.2 },
    { id: "visit", kind: "click", sel: ".days button", nth: 4, intent: "nth", weight: 1.1, mode: "replace", dblclickP: 0.15 },
  ],
  external: [
    { kind: "create", target: "updates", perMin: 2.5, data: [{ from: "Nurse Adeline", text: "Rosa is in the garden now.", thanks: 0 }, { from: "Aunt Celia", text: "Send me a picture please!", thanks: 0 }, { from: "Nurse Adeline", text: "The doctor was here, all is well.", thanks: 1 }, { from: "Uncle Teun", text: "I can drive on Saturday.", thanks: 0 }] },
    { kind: "action", target: "updates", verb: "thank", perMin: 1.5 },
  ],
  errorSelector: ".undelivered, [role=alert]",
  sessionMs: [22000, 60000],
};
export default manifest;
