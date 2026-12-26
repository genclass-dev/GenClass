import type { AppManifest } from "../../src/shared/manifest.js";

const roasts: [string, string, number, string][] = [
  ["Guji natural", "Ethiopia", 21.5, "blueberry, cocoa nib"],
  ["Finca El Mirador", "Guatemala", 18.25, "toffee, red apple"],
  ["Night shift blend", "Brazil / Rwanda", 15, "hazelnut, molasses"],
  ["Sumatra Lintong", "Indonesia", 17.75, "cedar, dark plum"],
  ["Decaf Sugarcane", "Colombia", 19, "orange, caramel"],
];
const beans = roasts.map(([roast, origin, perKilo, notes], i) => ({ id: 41 + i, roast, origin, perKilo, notes }));
const orders = [
  { id: 7001, client_id: "seed-1", cafe: "Canal Street", roast: "Night shift blend", kilos: 10, grind: "whole", total: 150, stage: "roasting", createdAt: "2026-03-30T08:10:00.000Z" },
  { id: 7002, client_id: "seed-2", cafe: "Tram Depot", roast: "Guji natural", kilos: 4, grind: "filter", total: 86, stage: "received", createdAt: "2026-03-30T09:40:00.000Z" },
];

const manifest: AppManifest = {
  name: "b-roastery",
  title: "Roastery counter",
  framework: "vue",
  libs: ["vue(composition)", "axios(interceptors)", "rt.atom"],
  domain: "coffee-wholesale",
  entry: "main.ts",
  integration: "stores",
  build: { vueCompiler: true },
  server: {
    base: "/api",
    collections: [
      { name: "beans", seed: beans, envelope: "bare" },
      { name: "orders", seed: orders, envelope: "items", pageSize: 12, unique: ["client_id"], required: ["cafe", "roast"], normal: { total: "round2" } },
    ],
  },
  variants: {
    resend: ["reads", "reads", "all"],
    sameOrder: ["client-id", "header", "none"],
    list: ["read-after", "put-on-top"],
    press: ["disable", "none"],
    timeout: [15000, 2500],
    keepForm: [true, false],
  },
  affordances: [
    { id: "cafe", kind: "select", sel: "select[name=cafe]", values: ["Canal Street", "Tram Depot", "Library Yard"], weight: 1, mode: "replace" },
    { id: "roast", kind: "click", sel: ".roast button", nth: 5, intent: "nth", weight: 1.6, mode: "replace", key: "roast" },
    { id: "kilos", kind: "type", sel: "input[name=kilos]", values: ["3", "6", "12", "25"], clear: true, weight: 1.2, mode: "replace" },
    { id: "grind", kind: "select", sel: "select[name=grind]", values: ["whole", "filter", "espresso"], weight: 0.6, mode: "replace" },
    { id: "order", kind: "click", sel: "button.order", weight: 2.8, mode: "accumulate", dblclickP: 0.25, impatientP: 0.35 },
    { id: "again", kind: "click", sel: "tr.sent button.again", nth: 4, intent: "nth", weight: 0.8, mode: "accumulate", dblclickP: 0.15 },
    { id: "withdraw", kind: "click", sel: "tr.sent button.withdraw", nth: 3, intent: "nth", weight: 0.6, mode: "accumulate", requires: "tr.sent button.withdraw" },
  ],
  external: [
    { kind: "update", target: "orders", perMin: 3, data: [{ stage: "roasting" }, { stage: "packed" }, { stage: "on the bike" }] },
    { kind: "create", target: "orders", perMin: 0.8, data: [{ cafe: "Library Yard", roast: "Sumatra Lintong", kilos: 5, grind: "whole", total: 88.75, stage: "received" }] },
  ],
  weights: { "counter.form": 0.3, "counter.sending": 0.1, "counter.error": 0, "counter.message": 0.4, "counter.retrying": 0 },
  errorSelector: ".notice.error",
  sessionMs: [22000, 60000],
};
export default manifest;
