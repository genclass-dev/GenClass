import type { AppManifest } from "../../src/shared/manifest.js";

const spoken = ["so", "the", "river", "carries", "about", "forty", "tonnes", "of", "silt", "every", "year,", "and", "most", "settles", "behind", "the weir.", "Next slide.", "Here", "you see", "a core", "from 1911.", "Notice", "this", "darker", "band."];

const manifest: AppManifest = {
  name: "a-captions",
  title: "Live captions",
  framework: "vanilla",
  libs: ["WebSocket", "DOM", "fetch"],
  domain: "lecture-captions",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "tokens", seed: [], live: true, envelope: "items" },
      { name: "marks", seed: [{ id: 1, at: "00:00", label: "Welcome" }], envelope: "items", required: ["label"] },
    ],
    streams: { tokens: { seq: "s", at: "t", encode: "array", onConnect: "since", log: true } },
  },
  variants: {
    onOpen: ["resume", "fromTheStart", "liveOnly", "allAgain"],
    order: ["waitForNext", "slots", "asHeard", "asHeard"],
    hole: ["askAgain", "skip"],
    cursor: ["inAddress", "firstMessage"],
    pause: ["keepReading", "skip"],
  },
  affordances: [
    { id: "pause", kind: "click", sel: "button.pause", weight: 2, mode: "accumulate" },
    { id: "size", kind: "click", sel: ".size button", text: ["A+", "A−"], weight: 1.5, mode: "accumulate" },
    { id: "label", kind: "type", sel: "form.mark input[name=label]", values: ["silt numbers", "1911 core", "ask about the weir", "exam question"], weight: 1.8, mode: "replace", clear: true, then: ["mark"] },
    { id: "mark", kind: "click", sel: "form.mark button", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.12 },
    { id: "find", kind: "type", sel: "input[name=find]", values: ["silt", "core", "weir", "the"], weight: 1.2, mode: "replace", clear: true },
  ],
  external: [{ kind: "create", target: "tokens", perMin: 95, data: spoken.map((text) => ({ text })) }],
  errorSelector: "[role=alert]",
  sessionMs: [22000, 50000],
};
export default manifest;
