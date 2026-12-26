import type { AppManifest } from "../../src/shared/manifest.js";

const manifest: AppManifest = {
  name: "b-gatecount",
  title: "Gate clicker",
  framework: "vanilla",
  libs: ["dom", "fetch"],
  domain: "festival-crowd-count",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "remarks", seed: [{ id: 1, gate: "river", text: "Ticket scanner two is slow" }], envelope: "bare", pageSize: 30, required: ["text"] }],
    counters: [
      { name: "river", init: 412 },
      { name: "orchard", init: 268 },
      { name: "camping", init: 731 },
      { name: "crew", init: 54 },
    ],
  },
  variants: {
    clicks: ["bundle", "queue", "each"],
    shown: ["server-plus-mine", "mine", "server"],
    unsent: ["ask", "by-itself"],
    onRefused: ["take-off", "keep", "keep-quiet"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "in", kind: "click", sel: ".gate button.in", nth: 4, intent: "nth", weight: 5, mode: "accumulate", burst: [0, 4] },
    { id: "out", kind: "click", sel: ".gate button.out", nth: 4, intent: "nth", weight: 2, mode: "accumulate", burst: [0, 2] },
    { id: "coach", kind: "click", sel: ".gate button.coach", nth: 4, intent: "nth", weight: 0.7, mode: "accumulate", dblclickP: 0.15 },
    { id: "resend", kind: "click", sel: ".gate button.resend", nth: 2, weight: 1.5, mode: "accumulate", requires: ".gate button.resend", impatientP: 0.2 },
    { id: "remark", kind: "type", sel: "input[name=remark]", values: ["Queue reaches the bridge", "Need more wristbands", "Pram lane is closed"], clear: true, enter: true, weight: 0.5, mode: "accumulate" },
  ],
  external: [
    { kind: "counter", target: "river", perMin: 6, by: 1 },
    { kind: "counter", target: "orchard", perMin: 4, by: 2 },
    { kind: "counter", target: "camping", perMin: 2, by: -1 },
  ],
  errorSelector: ".gate .warn",
  sessionMs: [18000, 45000],
};
export default manifest;
