import type { AppManifest } from "../../src/shared/manifest.js";

const wishes = ["Tea kettle", "Wool socks", "Bike lamp", "Desk plant", "Field guide", "Chess clock"].map((name, i) => ({ id: 40 + i, name, qty: 1 + (i % 2), liked: i === 2, note: "" }));

const manifest: AppManifest = {
  name: "h-wishlist",
  title: "Wish list",
  framework: "react",
  libs: ["react", "@tanstack/react-query", "fetch"],
  domain: "shopping",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "wishes", seed: wishes, envelope: "items", echo: "none", createEcho: "id", adds: { delta: "qty" }, normal: { name: "trim", note: "trim" }, required: ["name"] }],
  },
  variants: {
    onRefused: ["roll-back", "keep"],
    onError: ["roll-back", "say-saved", "keep"],
    stale: [0, 60000],
  },
  truth: ["onRefused", "onError"],
  affordances: [
    { id: "like", kind: "click", sel: "button.like", nth: 6, weight: 3, mode: "accumulate", intent: "nth", dblclickP: 0.05 },
    { id: "more", kind: "click", sel: "button.more", nth: 6, weight: 3, mode: "accumulate", intent: "nth", burst: [0, 2] },
    { id: "name", kind: "type", sel: "input[name=wish]", values: ["Rain coat ", "Tin of paint", "Puzzle"], weight: 1.5, mode: "replace", clear: true, then: ["add"] },
    { id: "add", kind: "click", sel: "button.add", weight: 0, mode: "accumulate", followOnly: true },
    { id: "remove", kind: "click", sel: "button.remove", nth: 6, weight: 0.5, mode: "accumulate" },
  ],
  sessionMs: [15000, 35000],
};
export default manifest;
