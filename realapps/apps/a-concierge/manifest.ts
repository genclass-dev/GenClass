import type { AppManifest } from "../../src/shared/manifest.js";

const what: [string, string][] = [
  ["Parcel", "Two boxes, one marked fragile"],
  ["Visitor", "Ms. Halloran, expected at noon"],
  ["Delivery", "Groceries, needs the fridge"],
  ["Repair", "Lift engineer in the lobby"],
  ["Parcel", "Envelope to sign for"],
  ["Visitor", "Piano tuner"],
  ["Delivery", "Flowers in a tall vase"],
  ["Repair", "Plumber about the radiator"],
  ["Parcel", "Skis, standing behind the door"],
  ["Visitor", "Grandson with a rucksack"],
];
const flats = ["2A Halloran", "3C Okafor", "4B Lindgren", "7D Moreau", "9A Castellanos", "PH1 Whitcombe"];
const notices = Array.from({ length: 6 }, (_, i) => ({ id: 1200 + i, kind: what[(i * 5) % 6]![0], detail: what[(i * 5) % 6]![1], flat: flats[(i * 2) % 6], state: i % 3 === 2 ? "done" : "waiting", pings: 0 }));

const manifest: AppManifest = {
  name: "a-concierge",
  title: "Front desk",
  framework: "jquery",
  libs: ["jquery", "EventSource named events", "$.ajax"],
  domain: "apartment-concierge",
  entry: "main.ts",
  integration: "observe",
  server: {
    base: "/api",
    collections: [{ name: "notices", seed: notices, live: true, envelope: "items", pageSize: 40, actions: { done: { set: { state: "done" } }, ping: { inc: "pings", by: 1 } } }],
    streams: { notices: { mid: "uid", at: "raised", atUnit: "iso", onConnect: "since", sseEvent: true } },
  },
  variants: {
    copies: ["oneRowEach", "lastUid", "seenUids", "alwaysAdd"],
    badge: ["count", "step"],
    outOfOrder: ["compareTime", "write"],
    first: ["listenThenList", "listThenListen"],
  },
  affordances: [
    { id: "done", kind: "click", sel: "li.notice button.done", nth: 5, weight: 4, mode: "accumulate", dblclickP: 0.1, impatientP: 0.1 },
    { id: "ping", kind: "click", sel: "li.notice button.ping", nth: 5, weight: 2, mode: "accumulate", intent: "nth" },
    { id: "bell", kind: "click", sel: "button.bell", weight: 1.8, mode: "replace" },
    { id: "kind", kind: "select", sel: "select[name=kind]", values: ["", "", "Parcel", "Visitor", "Repair"], weight: 1.2, mode: "replace" },
  ],
  external: [
    { kind: "create", target: "notices", perMin: 15, data: Array.from({ length: 30 }, (_, i) => ({ kind: what[i % 10]![0], detail: what[i % 10]![1], flat: flats[(i + Math.floor(i / 10) * 2 + 1) % 6], state: "waiting", pings: 0 })) },
    { kind: "update", target: "notices", perMin: 14, data: [{ detail: "Asked to wait ten minutes" }, { detail: "Left a phone number" }, { detail: "Moved to the back office" }, { detail: "Came down, not in yet" }] },
  ],
  errorSelector: "[role=alert]",
  sessionMs: [25000, 60000],
};
export default manifest;
