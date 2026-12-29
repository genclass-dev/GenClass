import type { AppManifest } from "../../src/shared/manifest.js";

const systems = ["ADCS", "EPS", "COMMS", "OBC", "THERMAL"];
const entries: [string, string, string][] = [
  ["info", "ADCS", "Wheel 2 desaturated"],
  ["info", "EPS", "Battery 87 percent"],
  ["warn", "COMMS", "Doppler lock lost for 2 s"],
  ["info", "OBC", "Command queue empty"],
  ["error", "EPS", "String 3 under voltage"],
  ["info", "THERMAL", "Heater A off"],
  ["warn", "ADCS", "Star tracker blinded"],
  ["info", "COMMS", "Beacon heard at 437 MHz"],
  ["info", "OBC", "Image 12 stored"],
  ["warn", "THERMAL", "Panel Y at 71 °C"],
];
const log = Array.from({ length: 14 }, (_, i) => {
  const [level, system, text] = entries[(i * 3) % 10]!;
  return { id: 7000 + i, level, system, text, orbit: 4410 };
});

const manifest: AppManifest = {
  name: "a-groundstation",
  title: "Ground station log",
  framework: "mobx-react",
  libs: ["mobx", "mobx-react-lite", "react", "WebSocket"],
  domain: "satellite-telemetry-log",
  entry: "main.tsx",
  integration: "observe",
  server: {
    base: "/api",
    collections: [
      { name: "log", seed: log, live: true, envelope: "items" },
      { name: "commands", seed: systems.map((s, i) => ({ id: 20 + i, system: s, name: `Safe mode ${s}`, runs: 0 })), envelope: "items", actions: { run: { inc: "runs", by: 1 } } },
    ],
    streams: { log: { mid: "eid", at: "at", atUnit: "iso", wrap: "entry", encode: "string", onConnect: { last: 20 }, ready: true, ack: true, log: true } },
  },
  variants: {
    replay: ["swapWhenReady", "knownIds", "clearAtFirst", "append", "append"],
    acknowledge: ["eachOne", "together"],
    sorting: ["byTime", "asReceived"],
  },
  affordances: [
    { id: "level", kind: "click", sel: ".levels button", text: ["info", "warn", "error"], weight: 1.5, mode: "accumulate", then: ["levelBack"] },
    { id: "levelBack", kind: "click", sel: ".levels button[aria-pressed=false]", weight: 0, mode: "accumulate", followOnly: true },
    { id: "system", kind: "select", sel: "select[name=system]", values: ["", "", "", ...systems], weight: 1.5, mode: "replace" },
    { id: "hold", kind: "click", sel: "button.hold", weight: 0.8, mode: "accumulate", then: ["release"] },
    { id: "release", kind: "click", sel: "button.hold", weight: 0, mode: "accumulate", key: "hold", followOnly: true },
    { id: "run", kind: "click", sel: "ul.commands button", nth: 5, weight: 2, mode: "accumulate", dblclickP: 0.15, impatientP: 0.15 },
  ],
  external: [{ kind: "create", target: "log", perMin: 32, data: entries.map(([level, system, text]) => ({ level, system, text, orbit: 4411 })) }],
  errorSelector: "[role=alert]",
  sessionMs: [22000, 55000],
};
export default manifest;
