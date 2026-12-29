import type { AppManifest } from "../../src/shared/manifest.js";

const lines = ["Kick-off under the lights", "A corner for the home side", "Good save"].map((text, i) => ({ id: `c${i}`, minute: i * 3 + 1, text }));

const manifest: AppManifest = {
  name: "h-commentary",
  title: "Match commentary",
  framework: "react",
  libs: ["react", "EventSource"],
  domain: "sports",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "commentary", seed: lines, live: true, idStyle: "prefixed", envelope: "items" }],
    counters: [{ name: "goals", init: 0, live: true }],
    streams: {
      commentary: { seq: "seq", at: "ts", log: true, onConnect: "all", sseEvent: true },
      "counters/goals": { mid: "eid", encode: "string", wrap: "data", onConnect: "snapshot" },
    },
  },
  variants: { append: ["by-seq", "blind"], goals: ["value", "plus-one"] },
  affordances: [{ id: "speed", kind: "click", sel: "nav button", text: ["All", "Short"], weight: 1, mode: "replace" }],
  external: [
    { kind: "create", target: "commentary", perMin: 40, data: [{ minute: 12, text: "Free kick, wide" }, { minute: 15, text: "Substitution" }, { minute: 21, text: "What a pass" }, { minute: 30, text: "Offside" }] },
    { kind: "counter", target: "goals", perMin: 4, by: 1 },
  ],
  sessionMs: [12000, 30000],
};
export default manifest;
