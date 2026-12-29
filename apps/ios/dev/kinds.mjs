#!/usr/bin/env node
// Writes the phone apps' table of problem kinds (apps/ios/GenClass/Resources/kinds.json and
// apps/android/app/src/main/assets/kinds.json) from the genclass command's own table (packages/cli/src/kinds.mjs:
// TYPES, CHECKS, ACTION_NAMES, impactOf, URGENT, RAGE_FEW), which a test there keeps equal to the dashboard. Run it when
// those change, so both phones name, explain, fix and order each kind as the dashboard does.
//
//   node apps/ios/dev/kinds.mjs           rewrites both copies
//   node apps/ios/dev/kinds.mjs --check   says whether both copies are current, exit 1 when one is not
//
// Invariants:
// - It copies; it never edits a word. A kind's entry is { name, what, fix, impact }, an action's is its name; `urgent`
//   and `rage_few` are the rules for what comes first.
// - The output is stable: the source's key order, one space of indent, a newline at the end.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const source = join(root, "packages", "cli", "src", "kinds.mjs");
const targets = [
  join(here, "..", "GenClass", "Resources", "kinds.json"),
  join(root, "apps", "android", "app", "src", "main", "assets", "kinds.json"),
];

const { TYPES, CHECKS, ACTION_NAMES, impactOf, URGENT, RAGE_FEW } = await import(pathToFileURL(source).href);

const entry = (id, k) => ({ name: String(k.name ?? ""), what: String(k.what ?? ""), fix: String(k.fix ?? ""), impact: impactOf(id) });
const table = {
  types: Object.fromEntries(Object.entries(TYPES).map(([id, k]) => [id, entry(id, k)])),
  checks: Object.fromEntries(Object.entries(CHECKS).map(([id, k]) => [id, entry(id, k)])),
  actions: Object.fromEntries(Object.entries(ACTION_NAMES).map(([id, name]) => [id, String(name)])),
  urgent: { page: URGENT.page.source, kinds: URGENT.kinds, checks: URGENT.checks, few: URGENT.few },
  rage_few: RAGE_FEW,
};
const text = JSON.stringify(table, null, 1) + "\n";

const shown = (t) => relative(root, t);
if (process.argv.includes("--check")) {
  let stale = 0;
  for (const t of targets) {
    let now = "";
    try {
      now = readFileSync(t, "utf8");
    } catch {}
    if (now === text) {
      console.log(`kinds: ${shown(t)} is current`);
    } else {
      console.error(`kinds: ${shown(t)} differs from packages/cli/src/kinds.mjs; run node apps/ios/dev/kinds.mjs`);
      stale++;
    }
  }
  if (stale) process.exit(1);
} else {
  for (const t of targets) {
    writeFileSync(t, text);
    console.log(`kinds: wrote ${Object.keys(table.types).length} kinds, ${Object.keys(table.checks).length} checks and ${Object.keys(table.actions).length} actions to ${shown(t)}`);
  }
}
