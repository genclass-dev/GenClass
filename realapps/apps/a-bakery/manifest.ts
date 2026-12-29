import type { AppManifest } from "../../src/shared/manifest.js";

const goods = ["2 sourdough, 1 rye", "12 croissants", "Birthday cake, blue", "4 baguettes", "6 cinnamon knots", "1 focaccia", "Seeded loaf, sliced", "24 rolls"];
const people = ["Marta", "Ismail", "Ruth", "Tomasz", "Ana", "Bilal", "Greta", "Owen"];
const callers = ["Lena", "Yusuf", "Clara", "Dmitri", "Ngozi", "Pascal", "Wilma", "Henrik"];
const extras = ["3 rye", "8 pretzels", "Lemon tart", "10 bagels", "Olive ciabatta", "Apple strudel", "5 poppy plaits", "Cheese straws"];
const orders = people.map((name, i) => ({ id: 610 + i, name, goods: goods[(i * 3) % 8], due: `${8 + Math.floor(i / 2)}:${i % 2 ? "30" : "00"}`, stage: ["new", "oven", "new", "packed"][i % 4], paid: i % 3 === 0 }));

const manifest: AppManifest = {
  name: "a-bakery",
  title: "Pickup orders",
  framework: "vue",
  libs: ["vue", "reactive Map", "WebSocket", "fetch"],
  domain: "bakery-pickup-orders",
  entry: "main.ts",
  integration: "observe",
  build: { vueCompiler: true },
  server: {
    base: "/api",
    collections: [{ name: "orders", path: "pickups", seed: orders, live: true, envelope: "bare", pageSize: 60 }],
    streams: { orders: { seq: "seq", wrap: "payload", patch: true, onConnect: "nothing" } },
  },
  variants: {
    gap: ["refetch", "ignore"],
    rejoin: ["refetch", "carryOn"],
    whileFetching: ["replay", "drop"],
    repeated: ["keepOurs", "overwrite"],
    arrivals: ["distinct", "perMessage"],
    refused: ["putBack", "putBack", "leave"],
  },
  truth: ["refused"],
  affordances: [
    { id: "advance", kind: "click", sel: "li.order button.advance", nth: 8, weight: 5, mode: "accumulate", dblclickP: 0.12, impatientP: 0.12 },
    { id: "paid", kind: "click", sel: "li.order button.paid", nth: 5, weight: 2, mode: "accumulate" },
    { id: "stage", kind: "click", sel: "nav.stages button", text: ["All", "All", "new", "oven"], weight: 2, mode: "replace" },
  ],
  external: [
    { kind: "create", target: "pickups", perMin: 7, data: callers.flatMap((name, i) => [0, 1, 2].map((k) => ({ name, goods: extras[(i * 3 + k * 5) % 8], due: `${11 + ((i + k) % 3)}:${k ? "15" : "45"}`, stage: "new", paid: (i + k) % 3 === 0 }))) },
    { kind: "update", target: "pickups", perMin: 10, data: [{ stage: "oven" }, { stage: "packed" }, { paid: true }, { goods: "2 sourdough" }, { due: "10:15" }] },
    { kind: "delete", target: "pickups", perMin: 3, where: { stage: "packed" } },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [25000, 60000],
};
export default manifest;
