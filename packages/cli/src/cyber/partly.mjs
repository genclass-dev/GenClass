// What the rules read only in part, or not at all, in sentences for "Not checked" (check.mjs). A project whose code no
// rule can read must never be told that no hole was found.
//
// Invariants:
// - Only names of files and languages come out, never a line of a file.
// - The limits here are the lowest any set of rules has (flow, whose, page, money, lang, doors): a file past one of them
//   is named even when another set did read it.

import { extname } from "node:path";

/** Languages people write servers in that no set of rules reads. Only keys are looked for in them. */
const UNKNOWN = {
  ".rs": "Rust", ".ex": "Elixir", ".exs": "Elixir", ".heex": "Elixir", ".erl": "Erlang", ".pl": "Perl", ".pm": "Perl", ".cgi": "CGI scripts", ".swift": "Swift", ".scala": "Scala", ".clj": "Clojure", ".cljs": "Clojure",
  ".c": "C", ".cc": "C++", ".cpp": "C++", ".cxx": "C++", ".mm": "Objective-C", ".dart": "Dart", ".lua": "Lua", ".hs": "Haskell", ".fs": "F#", ".vb": "Visual Basic", ".groovy": "Groovy", ".zig": "Zig", ".nim": "Nim",
  ".cr": "Crystal", ".jl": "Julia", ".cfm": "ColdFusion", ".cfc": "ColdFusion", ".coffee": "CoffeeScript",
};
/** Folders with code that is not the project's own, or is not what runs. */
const NOT_OURS = /(?:^|\/)(?:node_modules|bower_components|vendor|third_party|Pods|dist|build|out|target|coverage|tests?|__tests__|specs?|e2e|fixtures?|testdata|examples?|\.git)\//i;
/** The longest text and the longest line every set of rules reads, in characters. */
export const LONGEST = 400_000;
export const LONGEST_LINE = 20_000;

/** A text some rules pass over: very long, with a line nobody typed, or generated. */
export function tooLong(text) {
  if (text.length > LONGEST) return true;
  if (text.length <= LONGEST_LINE) return false;
  let lines = 0;
  for (let a = 0, b; a <= text.length; a = b + 1) {
    b = text.indexOf("\n", a);
    if (b < 0) b = text.length;
    if (b - a > LONGEST_LINE) return true;
    lines++;
  }
  return text.length / lines > 2000;
}

const named = (list, max = 3) => `${list.slice(0, max).join(", ")}${list.length > max ? ` and ${(list.length - max).toLocaleString("en-US")} more` : ""}`;
const files = (n) => `${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;

/** Sentences for what the rules did not read in full. `repo`: repo.mjs readRepo. */
export function partly(repo) {
  const out = [];
  const foreign = new Map();
  for (const p of repo.paths) {
    const lang = UNKNOWN[extname(p).toLowerCase()];
    if (lang && !NOT_OURS.test(p)) foreign.set(lang, (foreign.get(lang) ?? 0) + 1);
  }
  if (foreign.size) out.push(`No rule reads ${named([...foreign].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([lang, n]) => `${lang} (${files(n)})`), 5)}. Only keys were looked for there.`);
  const sharp = [...repo.files.keys()].filter((p) => /\.(?:cs|cshtml|razor)$/i.test(p)).length;
  if (sharp) out.push(`C# (${files(sharp)}) was read one function at a time: its ways in, and who may use them, were not checked.`);
  const long = [...repo.files].filter(([, t]) => tooLong(t)).map(([p]) => p);
  if (long.length) out.push(`${files(long.length)} ${long.length === 1 ? "is" : "are"} very long or generated, and ${long.length === 1 ? "was" : "were"} read only in part: ${named(long)}.`);
  const left = repo.code.left ?? 0;
  if (left) out.push(`${files(left)} of JavaScript and TypeScript ${left === 1 ? "was" : "were"} left out by most rules: there are more than this check reads.`);
  return out;
}
