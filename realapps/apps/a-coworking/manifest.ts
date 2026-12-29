import type { AppManifest } from "../../src/shared/manifest.js";

const folk = [
  ["Ines", "Window 1", "here", "Grant writing"],
  ["Karl", "Window 2", "away", "Lunch"],
  ["Mbali", "Booth A", "call", "Until eleven"],
  ["Teo", "Long table", "here", ""],
  ["Sunniva", "Long table", "here", "Headphones on"],
  ["Rafi", "Booth B", "away", ""],
].map(([name, seat, state, note], i) => ({ id: `m${i + 1}`, name, seat, state, note }));
const me = { id: "you", name: "You", seat: "Long table", state: "here", note: "" };

const manifest: AppManifest = {
  name: "a-coworking",
  title: "Who is in",
  framework: "react",
  libs: ["react", "zustand", "genclass(zustand)", "WebSocket", "fetch"],
  domain: "coworking-presence",
  entry: "main.tsx",
  integration: "stores",
  server: {
    base: "/api",
    collections: [{ name: "people", seed: [...folk, me], idStyle: "slug", live: true, envelope: "data", pageSize: 50 }],
    streams: { people: {} },
  },
  variants: {
    apply: ["byUpdatedAt", "inOrderOfArrival"],
    refresh: ["onReconnect", "everyTenSeconds", "never"],
    headcount: ["derived", "kept"],
    mine: ["serialized", "eachClick"],
  },
  affordances: [
    { id: "state", kind: "click", sel: ".me button.state", text: ["Here", "On a call", "Away"], weight: 5, mode: "replace", key: "state" },
    { id: "note", kind: "type", sel: ".me input[name=note]", values: ["Back at two", "Come and say hi", "Deadline today", "In the garden"], weight: 2, mode: "replace", clear: true, then: ["setNote"] },
    { id: "setNote", kind: "click", sel: ".me button.set-note", weight: 0, mode: "accumulate", followOnly: true },
    { id: "view", kind: "click", sel: "nav button", text: ["Everybody", "Here now", "By seat"], weight: 2, mode: "replace" },
  ],
  external: [
    { kind: "update", target: "people", perMin: 26, where: { id: { $ne: "you" } }, data: [{ state: "here" }, { state: "away" }, { state: "call" }, { note: "Coffee run" }, { note: "" }, { seat: "Window 1" }, { seat: "Booth A" }] },
    { kind: "create", target: "people", perMin: 4, data: [{ name: "Guest of Ines", seat: "Sofa", state: "here", note: "" }, { name: "Priya", seat: "Window 3", state: "here", note: "Day pass" }, { name: "Joost", seat: "Sofa", state: "call", note: "" }] },
    { kind: "delete", target: "people", perMin: 3, where: { seat: "Sofa" } },
  ],
  weights: { "presence.link": 0.1, "presence.problem": 0, "presence.mine": 0.5, "presence.people": 1 },
  relations: [{ name: "headcount == people here", fields: ["presence.headcount", "presence.people"], check: (s) => !s.presence?.people || s.presence.headcount === Object.values(s.presence.people as Record<string, { state: string }>).filter((p) => p.state !== "away").length }],
  errorSelector: "[role=alert]",
  sessionMs: [25000, 60000],
};
export default manifest;
