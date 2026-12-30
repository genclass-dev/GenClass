// GenClass's docs as Cluks reads them (src/cluks.ts): the files below cut into sections by their headings, long ones
// into parts of about PART characters, with a word index, written to generated/cluks-docs.ts. Wrangler runs this before
// it bundles (wrangler.toml [build]: deploy, deploy --dry-run and dev), and the tests run it first (vitest globalSetup),
// so the docs Cluks answers from are the ones in this checkout. The output is not committed (.gitignore).
//
// Invariants:
// - Deterministic: the same files give the same output, byte for byte. The file is written only when it changes, so
//   `wrangler dev`, which runs this again when src/ changes, does not loop.
// - Only text from the files listed. A file that is missing is left out with a line on stderr, never an error: a
//   checkout without docs gives a Cluks without docs.
//
// node scripts/cluks-docs.mjs            writes ../generated/cluks-docs.ts (from telemetry-worker/)

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, "..");
const ROOT = join(WORKER, "..");
export const OUT = join(WORKER, "generated", "cluks-docs.ts");

/** The longest part of a section, in characters. */
const PART = 1800;
/** The most lines of one code block kept. */
const CODE_LINES = 16;

/** The files, in the order their sections are numbered. */
export function sources() {
  const runtimeDocs = join(ROOT, "docs", "runtime");
  const docs = existsSync(runtimeDocs)
    ? readdirSync(runtimeDocs)
        // OVERVIEW.md is the long front page: it says again what the other files say, so it would only crowd them out
        .filter((f) => f.endsWith(".md") && f !== "OVERVIEW.md")
        .sort()
        .map((f) => join(runtimeDocs, f))
    : [];
  return [...docs, join(ROOT, "packages", "runtime", "README.md"), join(ROOT, "packages", "runtime", "TELEMETRY.md"), join(ROOT, "PRIVACY.md"), join(ROOT, "FAQ.md")];
}

const STOP = new Set(
  "a an and are as at be been but by can do does for from has have how i if in into is it its may me my no not of on or our so than that the their them then there these they this to up us was we what when where which who why will with you your yours".split(" "),
);

/** The words of a text as the index keeps them: lower case, plural s off, no stop words. */
export function terms(text) {
  const out = [];
  for (const m of text.toLowerCase().matchAll(/[a-z0-9][a-z0-9_-]*/g)) {
    let w = m[0].replace(/[-_]+$/, "");
    if (w.length < 2 || STOP.has(w)) continue;
    if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    out.push(w);
  }
  return out;
}

/** A markdown file's text, readable: no HTML comments, code blocks cut to CODE_LINES, runs of blank lines as one. */
function clean(md) {
  const lines = md.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const out = [];
  let code = -1;
  for (const l of lines) {
    if (/^\s*```/.test(l)) {
      if (code >= 0 && code > CODE_LINES) out.push("...");
      code = code < 0 ? 0 : -1;
      out.push(l.trim());
      continue;
    }
    if (code >= 0 && ++code > CODE_LINES) continue;
    out.push(l.replace(/\s+$/, ""));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** One file as sections: [heading path, text], cut at headings (outside code), long ones into parts. */
export function sections(md, name) {
  const out = [];
  const path = [];
  let body = [];
  let code = false;
  const flush = () => {
    const text = body.join("\n").trim();
    body = [];
    if (!text) return;
    const head = path.filter(Boolean).join(" > ") || name;
    if (text.length <= PART) {
      out.push([head, text]);
      return;
    }
    // long: parts at paragraph breaks, each at most PART (a single longer paragraph is cut)
    let part = "";
    for (const para of text.split(/\n\n/)) {
      if (part && part.length + para.length + 2 > PART) {
        out.push([head, part]);
        part = "";
      }
      part = part ? `${part}\n\n${para}` : para;
      while (part.length > PART) {
        out.push([head, part.slice(0, PART)]);
        part = part.slice(PART);
      }
    }
    if (part) out.push([head, part]);
  };
  for (const line of clean(md).split("\n")) {
    if (/^```/.test(line)) code = !code;
    const h = !code && /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = h[1].length;
      path.length = level - 1;
      path[level - 1] = h[2].replace(/[`*_]/g, "");
      continue;
    }
    body.push(line);
  }
  flush();
  return out;
}

/** Every section of every file, and the index: term -> [section, count, section, count, ...]. */
export function build(files = sources()) {
  const list = [];
  for (const file of files) {
    if (!existsSync(file)) {
      process.stderr.write(`cluks-docs: ${relative(ROOT, file)} is missing; left out\n`);
      continue;
    }
    const name = relative(ROOT, file).split("\\").join("/");
    for (const [h, t] of sections(readFileSync(file, "utf8"), name)) list.push([name, h, t]);
  }
  const index = new Map();
  const lengths = [];
  list.forEach(([, h, t], i) => {
    // the heading's words count three times: a section is about what it is called
    const words = [...terms(h), ...terms(h), ...terms(h), ...terms(t)];
    lengths.push(words.length);
    const tf = new Map();
    for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
    for (const [w, n] of tf) {
      let row = index.get(w);
      if (!row) index.set(w, (row = []));
      row.push(i, n);
    }
  });
  // words in more than a third of the sections tell them apart from nothing
  const cut = Math.max(20, Math.floor(list.length / 3));
  const kept = {};
  for (const w of [...index.keys()].sort()) if (index.get(w).length / 2 <= cut) kept[w] = index.get(w);
  return { sections: list, lengths, index: kept };
}

/**
 * The module's text. The docs are one JSON string; a code sample's `require(` or `import(` in it is written with the
 * bracket as a JSON escape (it parses back the same), so the bundle holds no text a check for Node modules trips on.
 */
export function moduleText(data) {
  const text = JSON.stringify(data).replace(/\b(require|import)\(/g, "$1\\u0028");
  return [
    "// Generated by scripts/cluks-docs.mjs from GenClass's docs (docs/runtime/*.md, packages/runtime/README.md and",
    "// TELEMETRY.md, PRIVACY.md, FAQ.md) for Cluks (src/cluks.ts). Do not edit: run the script again.",
    "/** [file, heading path, text] per section; LENGTHS: each section's indexed words; INDEX: word -> [section, count, ...]. */",
    `export const DOCS: { sections: [string, string, string][]; lengths: number[]; index: Record<string, number[]> } = JSON.parse(${JSON.stringify(text)});`,
    "",
  ].join("\n");
}

/** Writes the module when its text changed; returns whether it wrote. */
export function generate(out = OUT) {
  const text = moduleText(build());
  if (existsSync(out) && readFileSync(out, "utf8") === text) return false;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const wrote = generate();
  const d = build();
  process.stdout.write(`cluks-docs: ${d.sections.length} sections, ${Object.keys(d.index).length} words${wrote ? "" : " (unchanged)"}\n`);
}
