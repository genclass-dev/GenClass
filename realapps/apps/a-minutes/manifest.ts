import type { AppManifest } from "../../src/shared/manifest.js";

const manifest: AppManifest = {
  name: "a-minutes",
  title: "Council minutes",
  framework: "solid",
  libs: ["solid-js", "solid-js/html", "rt.atom", "WebSocket", "fetch"],
  domain: "council-meeting-minutes",
  entry: "main.ts",
  integration: "stores",
  build: { jsx: "solid-html" },
  server: {
    base: "/api",
    collections: [],
    docs: [
      {
        name: "minutes",
        live: true,
        versioned: true,
        init: {
          present: "Aldred, Boateng, Cuthbert, Dhillon",
          item1: "Footbridge at Weir Lane: surveyor to report in May.",
          item2: "Market licence: two objections noted.",
          item3: "Allotment water: meter to be fitted.",
          motion: "To adopt the revised opening hours",
          ayes: 0,
          noes: 0,
        },
      },
    ],
    streams: { "docs/minutes": { rev: "revision", onConnect: "snapshot" } },
  },
  variants: {
    accept: ["laterRevision", "any"],
    typing: ["keepMine", "noteOnly", "replace"],
    conflict: ["mergeAndRetry", "showTheirs"],
    saved: ["fromAnswer", "fromSocket"],
  },
  affordances: [
    { id: "edit", kind: "click", sel: "section.item button.edit", nth: 3, weight: 4, mode: "replace", intent: "nth", then: ["write", "save"] },
    { id: "write", kind: "type", sel: "section.item textarea", values: ["Deferred to the June meeting.", "Agreed, clerk to write to the owner.", "Withdrawn by the applicant.", "Cllr Dhillon to follow up."], weight: 0, mode: "replace", clear: true, followOnly: true },
    { id: "save", kind: "click", sel: "section.item button.save", weight: 0, mode: "accumulate", followOnly: true, dblclickP: 0.1 },
    { id: "vote", kind: "click", sel: ".motion button", text: ["Aye", "No"], weight: 2, mode: "accumulate" },
  ],
  external: [
    {
      kind: "doc",
      target: "minutes",
      perMin: 14,
      data: [
        { item1: "Footbridge at Weir Lane: closed until the survey is in." },
        { item2: "Market licence: granted for one season." },
        { item2: "Market licence: three objections noted." },
        { item3: "Allotment water: meter fitted on Tuesday." },
        { present: "Aldred, Boateng, Cuthbert, Dhillon, Ekström" },
        { ayes: 4, noes: 1 },
        { ayes: 5 },
        { motion: "To adopt the revised opening hours from July" },
      ],
    },
  ],
  weights: { "minutes.link": 0.1, "minutes.problem": 0, "minutes.saving": 0.1, "minutes.draft": 0.3, "minutes.doc": 1 },
  errorSelector: "[role=alert]",
  sessionMs: [25000, 60000],
};
export default manifest;
