// Keeps genclass.config.(ts|js) in the app's production build.
//
// The file is imported only for its effect (it sets window.GENCLASS_CONFIG, with the app's key). `"sideEffects": false`
// in the app's package.json tells every bundler that such a file does nothing, so a production build leaves it out:
// GenClass then runs without its key and the dashboard waits for ever, with no error anywhere (Lovable's TanStack Start
// template ships that line). `init` lists this one file in "sideEffects", which means the same for every other file,
// and `remove` puts the field back.
//
// Invariants: only the top-level "sideEffects" of the package.json nearest to the file is ever edited, as text (the
// rest of the file stays byte for byte), and only when the result parses to exactly the change meant; anything else
// is left alone (null).

import { dirname, join, relative, resolve, sep } from "node:path";
import { isFile, readText } from "./detect.mjs";

/** The options file init writes (plan.mjs configFileFor). */
export const CONFIG_FILE_RE = /(?:^|[\\/])genclass\.config\.[cm]?[jt]s$/;

const FIELD = /("sideEffects"\s*:\s*)(false|\[\s*(?:"(?:[^"\\]|\\.)*"\s*(?:,\s*)?)*\])/g;
const bare = (p) => p.replace(/^\.\//, "");
const entryOf = (path) => `./${bare(path)}`;

/** A bundler's glob as a RegExp: `*`, `**`, `?`, `{a,b}`; a pattern without a slash matches in any folder. */
function globRe(pattern) {
  const p = pattern.includes("/") ? bare(pattern) : `**/${pattern}`;
  let re = "";
  let braces = 0;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*" && p[i + 1] === "*") {
      const slash = p[i + 2] === "/";
      re += slash ? "(?:[^/]+/)*" : ".*";
      i += slash ? 2 : 1;
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      braces++;
      re += "(?:";
    } else if (ch === "}" && braces) {
      braces--;
      re += ")";
    } else if (ch === "," && braces) re += "|";
    else re += ch.replace(/[\\^$.|+()[\]{}]/, "\\$&");
  }
  return new RegExp(`^${re}${")".repeat(braces)}$`);
}

/** Whether a "sideEffects" array already names `path` (relative to its package.json). */
export const keptFor = (patterns, path) => patterns.some((p) => typeof p === "string" && globRe(p).test(bare(path)));

/** The text with its top-level "sideEffects" value rewritten by `change(value text)` to mean `want`, or null. */
function rewrite(text, want, change) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return null;
  }
  const meant = JSON.stringify({ ...pkg, sideEffects: want });
  for (const m of text.matchAll(FIELD)) {
    const at = m.index + m[1].length;
    const next = text.slice(0, at) + change(m[2]) + text.slice(at + m[2].length);
    try {
      if (JSON.stringify(JSON.parse(next)) === meant) return next;
    } catch {
      /* not this one */
    }
  }
  return null;
}

/** package.json's text with `path` listed in "sideEffects", or null when a build keeps it anyway (or it cannot be edited). */
export function keepInBuild(text, path) {
  let field;
  try {
    field = JSON.parse(text)?.sideEffects;
  } catch {
    return null;
  }
  const entry = entryOf(path);
  if (field === false) return rewrite(text, [entry], () => `[${JSON.stringify(entry)}]`);
  if (!Array.isArray(field) || keptFor(field, path)) return null;
  if (!field.length) return rewrite(text, [entry], () => `[${JSON.stringify(entry)}]`);
  return rewrite(text, [...field, entry], (value) => {
    // after the last entry, spaced the way that one is
    const m = /([,[]\s*)("(?:[^"\\]|\\.)*")(\s*,?\s*\])$/.exec(value);
    if (!m) return value;
    const gap = /^[,[](\s*)$/.exec(m[1])[1];
    const at = m.index + m[1].length + m[2].length;
    return `${value.slice(0, at)},${gap.includes("\n") ? gap : " "}${JSON.stringify(entry)}${value.slice(at)}`;
  });
}

/** package.json's text without the entry keepInBuild added (`false` again when it was the only one), or null. */
export function unkeep(text, path) {
  let field;
  try {
    field = JSON.parse(text)?.sideEffects;
  } catch {
    return null;
  }
  const entry = entryOf(path);
  if (!Array.isArray(field) || !field.includes(entry)) return null;
  if (field.length === 1) return rewrite(text, false, () => "false");
  const quoted = JSON.stringify(entry).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return rewrite(text, field.filter((x) => x !== entry), (value) => value.replace(new RegExp(`\\s*,\\s*${quoted}`), "").replace(new RegExp(`${quoted}\\s*,\\s*`), ""));
}

/** The package.json a bundler reads for `file`: the nearest one above it, not above `root`. */
function packageOf(file, root) {
  const top = resolve(root);
  for (let d = dirname(resolve(file)); d === top || d.startsWith(top + sep); d = dirname(d)) {
    const p = join(d, "package.json");
    if (isFile(p)) return p;
    if (d === top) break;
  }
  return null;
}

/** A planned change of package.json. `edit` runs again on the file as it is when written: an install may have changed it. */
function change(file, root, edit) {
  const pkg = packageOf(file, root);
  const before = pkg && readText(pkg);
  if (!before) return null;
  const path = relative(dirname(pkg), resolve(file)).split(sep).join("/");
  const after = edit(before, path);
  if (after === null || after === before) return null;
  return { file: pkg, rel: relative(resolve(root), pkg).split(sep).join("/"), kind: "modify", before, after, edit: (text) => edit(text, path) };
}

/** The change that keeps the options file in production builds, or null when nothing would drop it. */
export const keepChange = (file, root) => change(file, root, keepInBuild);
/** The change that takes keepChange's entry out again, or null. */
export const unkeepChange = (file, root) => change(file, root, unkeep);

/** Why init edits package.json, in a sentence. */
export const keepNote = (ch, file) =>
  `${ch.rel}: "sideEffects" there makes a production build drop files that are only imported for their effect. init lists ${file} in it, or your live site would run without this app's key and options.`;
