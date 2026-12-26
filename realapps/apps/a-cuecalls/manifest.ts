import type { AppManifest } from "../../src/shared/manifest.js";

const crew = ["Stage left", "Flies", "Sound", "Follow spot", "Props"];
const lines = ["Standing by", "House is at half", "Door cue is live", "Spot two is warm", "Reset the lantern", "Quick change in 40", "Clear on deck", "Fly rail unlocked", "Check mic 7", "Trap is closed"];
const calls = Array.from({ length: 9 }, (_, i) => ({ id: 8800 + i, from: crew[(i * 2) % 5], text: lines[(i * 3) % 10], channel: "A" }));

const manifest: AppManifest = {
  name: "a-cuecalls",
  title: "Cue calls",
  framework: "react",
  libs: ["react", "useReducer", "WebSocket", "fetch"],
  domain: "theatre-crew-chat",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "calls", seed: calls, live: true, required: ["text"], envelope: "items", pageSize: 40 }],
    streams: { calls: { seq: "no", at: "sent", onConnect: { last: 15 }, log: true } },
  },
  variants: {
    replay: ["knownIds", "fresh", "highest", "append", "append"],
    order: ["bySent", "arrival"],
    mine: ["whenHeard", "atOnce"],
    retry: ["backoff", "steady"],
  },
  affordances: [
    { id: "line", kind: "type", sel: "form.say input[name=line]", values: ["LX 41 go", "Standby fly 3", "Hold please", "Sound 12 go", "Thank you", "Interval in five", "Copy", "Spot off"], weight: 5, mode: "replace", clear: true, then: ["say"] },
    { id: "say", kind: "click", sel: "form.say button", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.12, impatientP: 0.15 },
    { id: "quick", kind: "click", sel: ".quick button", text: ["Copy", "Standing by", "Go"], weight: 2, mode: "accumulate" },
    { id: "who", kind: "select", sel: "select[name=who]", values: ["", "Flies", "Sound", "Props"], weight: 1.2, mode: "replace" },
  ],
  external: [{ kind: "create", target: "calls", perMin: 22, data: lines.map((text, i) => ({ from: crew[(i * 3 + 1) % 5], text, channel: "A" })) }],
  errorSelector: "[role=alert]",
  sessionMs: [25000, 60000],
};
export default manifest;
