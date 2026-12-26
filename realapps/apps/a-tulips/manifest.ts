import type { AppManifest } from "../../src/shared/manifest.js";

const names = ["Queen of Night", "Semper Augustus", "Apricot Parrot", "Ballerina", "Black Hero", "Spring Green", "La Belle Époque", "Rococo"];
const growers = ["Van Rijn", "Hoekstra", "De Wit"];
const lots = names.map((name, i) => ({ id: 41 + i, name, grower: growers[i % 3], stems: 400 + i * 150, price: 60 + ((i * 35) % 120), leader: i % 3 ? "Floor" : "Phone 2", status: "open" }));

const manifest: AppManifest = {
  name: "a-tulips",
  title: "Tulip auction",
  framework: "svelte",
  libs: ["svelte 5", "svelte-store(rt.atom)", "WebSocket", "fetch"],
  domain: "flower-auction",
  entry: "main.ts",
  integration: "stores",
  build: { svelte: true },
  server: {
    base: "/api",
    collections: [
      {
        name: "lots",
        seed: lots,
        live: true,
        versioned: true,
        envelope: "items",
        actions: { bid: { inc: "price", by: 5, set: { leader: "You" } }, floor: { inc: "price", by: 5, set: { leader: "Floor" } }, phone: { inc: "price", by: 10, set: { leader: "Phone 2" } } },
      },
    ],
    streams: { lots: { rev: "ver", onConnect: "snapshot" } },
  },
  variants: {
    accept: ["newerOnly", "everything"],
    snapshot: ["replace", "newerPerLot", "firstOnly"],
    answer: ["compare", "leaveToSocket", "write"],
    bidding: ["free", "oneAtATime"],
  },
  affordances: [
    { id: "bid", kind: "click", sel: "li.lot button.bid", nth: 8, weight: 6, mode: "accumulate", intent: "nth", burst: [0, 2], impatientP: 0.1 },
    { id: "watch", kind: "click", sel: "li.lot button.watch", nth: 8, weight: 1.5, mode: "accumulate", intent: "nth" },
    { id: "only", kind: "check", sel: "input[name=only]", weight: 0.8, mode: "accumulate", then: ["everything"] },
    { id: "everything", kind: "check", sel: "input[name=only]", weight: 0, mode: "accumulate", key: "only", followOnly: true },
  ],
  external: [
    { kind: "action", target: "lots", perMin: 26, verb: "floor", where: { status: "open" } },
    { kind: "action", target: "lots", perMin: 12, verb: "phone", where: { status: "open" } },
    { kind: "update", target: "lots", perMin: 2, where: { status: "open", price: { $gt: 130 } }, data: [{ status: "sold" }] },
  ],
  weights: { "auction.lots": 1, "auction.line": 0.1, "auction.problem": 0, "auction.asking": 0.1, "auction.watched": 0.5 },
  errorSelector: "[role=alert]",
  sessionMs: [22000, 55000],
};
export default manifest;
