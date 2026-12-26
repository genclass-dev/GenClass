import type { AppManifest } from "../../src/shared/manifest.js";

const slips: [string, string, string, boolean, string][] = [
  ["Mila", "Class photos on the school website", "Media", true, "Office"],
  ["Mila", "Walk to the public library", "Outings", false, "Ms Okafor"],
  ["Mila", "Sunscreen applied by staff", "Health", true, "Nurse Bell"],
  ["Mila", "Swimming lessons, spring term", "Outings", false, "Mr Lund"],
  ["Theo", "Class photos on the school website", "Media", false, "Office"],
  ["Theo", "Overnight science camp", "Outings", false, "Dr Prasad"],
  ["Theo", "Plaster and antiseptic for small cuts", "Health", true, "Nurse Bell"],
  ["Theo", "Leaving alone after chess club", "Pickup", false, "Mr Lund"],
];
const consents = slips.map(([child, title, topic, granted, askedBy], i) => ({ id: 460 + i, child, title, topic, granted, askedBy }));

const manifest: AppManifest = {
  name: "b-consents",
  title: "Parent portal: permissions",
  framework: "react",
  libs: ["react", "@reduxjs/toolkit/query", "onQueryStarted", "react-redux", "fetchBaseQuery"],
  domain: "school-parent-portal",
  entry: "main.tsx",
  integration: "stores",
  server: {
    base: "/api",
    collections: [{ name: "consents", seed: consents, envelope: "data", pageSize: 50 }],
    docs: [{ name: "contact", init: { email: true, sms: false, letters: false, quietAfter: "20:00" } }],
  },
  variants: {
    reread: ["after-error", "always", "on-focus"],
    switches: ["busy", "last-wins", "free"],
    retries: [0, 2],
    contact: ["patch", "put"],
    onRefused: ["undo", "leave", "ignore"],
  },
  truth: ["onRefused"],
  affordances: [
    { id: "grant", kind: "check", sel: "li.slip input[type=checkbox]", nth: 8, intent: "nth", weight: 4, mode: "accumulate", dblclickP: 0.12, impatientP: 0.1 },
    { id: "email", kind: "check", sel: "input[name=email]", weight: 0.8, mode: "accumulate" },
    { id: "sms", kind: "check", sel: "input[name=sms]", weight: 1, mode: "accumulate", dblclickP: 0.1 },
    { id: "letters", kind: "check", sel: "input[name=letters]", weight: 0.8, mode: "accumulate" },
    { id: "quiet", kind: "select", sel: "select[name=quietAfter]", values: ["18:00", "19:00", "20:00", "21:00"], weight: 0.9, mode: "replace" },
    { id: "child", kind: "click", sel: "nav button.child", text: ["Mila", "Theo", "Both"], intent: "text", weight: 0.9, mode: "replace" },
  ],
  external: [
    { kind: "create", target: "consents", perMin: 0.6, data: [{ child: "Mila", title: "Face paint at the summer fair", topic: "Outings", granted: false, askedBy: "Ms Okafor" }, { child: "Theo", title: "Borrow a school tablet", topic: "Media", granted: false, askedBy: "Office" }] },
  ],
  weights: { "portal.note": 0, "portal.view": 0.3, "portal.portalApi": 1 },
  errorSelector: ".toast--bad, [role=alert]",
  sessionMs: [20000, 55000],
};
export default manifest;
