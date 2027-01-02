#!/usr/bin/env node
// The numbers in src/cyber-exploits.mjs: how many published flaws NVD files under each kind of weakness (CWE). Asks NVD
// for one count at a time and writes them between the module's two `counts` marker lines, with the day's date.
//
//   node telemetry-worker/scripts/cyber-kinds.mjs          (about 20 minutes: without a key NVD takes 5 requests in 30 s)
//   node telemetry-worker/scripts/cyber-kinds.mjs --dry    (prints the block, changes nothing)
//
// Invariants:
// - All or nothing: when one count cannot be read after several tries, nothing is written, so the date is true of
//   every number. A number is what NVD answered (totalResults), never worked out here.
// - Rejected ids are left out (noRejected). NVD's cweId filter matches a flaw's primary weakness only, so a count is
//   the least there are, never the most: what shows one says "at least".
// - Sends NVD the weakness's id and nothing else.
//
// NVD's terms of use (nvd.nist.gov/developers/terms-of-use) ask for this notice wherever the numbers are shown:
//   This product uses the NVD API but is not endorsed or certified by the NVD.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NVD = "https://services.nvd.nist.gov/rest/json/cves/2.0?resultsPerPage=1&noRejected";
export const START = "// counts:start (scripts/cyber-kinds.mjs writes these lines)";
export const END = "// counts:end";
const WAIT_MS = 7000;
const TRIES = 6;

/** What NVD answers for one weakness (or, without an id, for every flaw it has), or null when it did not. */
export async function countOf(f, id) {
  try {
    const r = await f(id ? `${NVD}&cweId=${id}` : NVD, { signal: AbortSignal.timeout(60_000) });
    const n = r.ok ? (await r.json()).totalResults : null;
    return Number.isInteger(n) ? n : null;
  } catch {
    return null;
  }
}

/** The lines between the markers. */
export function block(at, total, counts) {
  const rows = [];
  let line = " ";
  for (const [id, n] of Object.entries(counts)) {
    const one = ` "${id}": ${n},`;
    if (line.length + one.length > 118) {
      rows.push(line);
      line = " ";
    }
    line += one;
  }
  return [START, `export const KINDS_AT = "${at}";`, `export const PUBLISHED = ${total};`, "const COUNTS = {", ...rows, line, "};", END].join("\n");
}

/** The module's text with its block replaced; throws when the markers are not there. */
export function withBlock(source, lines) {
  const a = source.indexOf(START);
  const b = source.indexOf(END);
  if (a < 0 || b < a) throw new Error("the counts markers are missing");
  return source.slice(0, a) + lines + source.slice(b + END.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = fileURLToPath(new URL("../src/cyber-exploits.mjs", import.meta.url));
  const { KINDS } = await import(new URL("../src/cyber-exploits.mjs", import.meta.url).href);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const ask = async (id) => {
    for (let go = 1; go <= TRIES; go++) {
      const n = await countOf(fetch, id);
      // each request waits, so a slow answer never puts two in the same few seconds
      await wait(n === null ? WAIT_MS * 3 * go : WAIT_MS);
      if (n !== null) return n;
      console.error(`${id ?? "all"}: no answer (${go} of ${TRIES})`);
    }
    console.error(`NVD did not answer for ${id ?? "all flaws"}. Nothing was written.`);
    process.exit(1);
  };
  const total = await ask(null);
  const counts = {};
  for (const id of Object.keys(KINDS)) {
    counts[id] = await ask(id);
    console.error(`${id}: ${counts[id]}`);
  }
  const lines = block(new Date().toISOString().slice(0, 10), total, counts);
  if (process.argv.includes("--dry")) console.log(lines);
  // read again: the module can have been edited while NVD was being asked
  else writeFileSync(file, withBlock(readFileSync(file, "utf8"), lines));
}
