import type { AppManifest } from "../../src/shared/manifest.js";

const towns = ["Lund", "Malmo", "Ystad", "Kalmar", "Vaxjo", "Halmstad", "Boras", "Falun"];
const parcels = towns.map((to, i) => ({ id: 710 + i, to, state: "sorting", stops: i % 3 }));

const manifest: AppManifest = {
  name: "h-parcels",
  title: "Parcel board",
  framework: "vanilla",
  libs: ["websocket", "fetch"],
  domain: "logistics",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "parcels", seed: parcels, live: true, envelope: "bare", pageSize: 50, actions: { scan: { inc: "stops", by: 1 } } }],
    streams: { parcels: { seq: "n", mid: "msgId", rev: "ver", at: "sentAt", atUnit: "iso", wrap: "body", onConnect: "since", ready: true, ack: true } },
  },
  variants: {
    order: ["newest-wins", "as-it-comes"],
    totals: ["count-again", "add-up"],
    resume: ["cursor", "reload", "nothing"],
  },
  affordances: [
    { id: "scan", kind: "click", sel: "button.scan", nth: 8, weight: 3, mode: "accumulate", intent: "nth", dblclickP: 0.1 },
    { id: "filter", kind: "select", sel: "select", values: ["all", "sorting", "on its way", "delivered"], weight: 1, mode: "replace" },
  ],
  external: [{ kind: "update", target: "parcels", perMin: 40, data: [{ state: "on its way" }, { state: "delivered" }, { state: "sorting" }, { state: "at the door" }] }],
  errorSelector: "[role=alert]",
  sessionMs: [15000, 40000],
};
export default manifest;
