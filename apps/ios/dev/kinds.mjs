#!/usr/bin/env node
// Writes the phone apps' table of problem kinds (apps/ios/GenClass/Resources/kinds.json and
// apps/android/app/src/main/assets/kinds.json) from the genclass command's own table (packages/cli/src/kinds.mjs:
// TYPES, CHECKS, ACTION_NAMES), which a test there keeps word for word equal to the dashboard. Run it when those
// change, so both phones name, explain and fix each kind in the dashboard's words.
//
//   node apps/ios/dev/kinds.mjs           rewrites both copies
//   node apps/ios/dev/kinds.mjs --check   says whether both copies are current, exit 1 when one is not
//
// Invariants:
// - It copies; it never edits a word. A kind's entry is { name, what, fix }, an action's is its name.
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

const { TYPES, CHECKS, ACTION_NAMES } = await import(pathToFileURL(source).href);

const entry = (k) => ({ name: String(k.name ?? ""), what: String(k.what ?? ""), fix: String(k.fix ?? "") });
const table = {
  types: Object.fromEntries(Object.entries(TYPES).map(([id, k]) => [id, entry(k)])),
  checks: Object.fromEntries(Object.entries(CHECKS).map(([id, k]) => [id, entry(k)])),
  actions: Object.fromEntries(Object.entries(ACTION_NAMES).map(([id, name]) => [id, String(name)])),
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
