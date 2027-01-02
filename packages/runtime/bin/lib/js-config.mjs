// Finding things in a JavaScript config file without running it: the object a vite.config, astro.config or nuxt.config
// exports, its keys, and where a value starts and ends. Pure text in, offsets out.
//
// Invariants:
// - Strings, template literals, comments and regular expressions are blanked first (same length), so a brace or a
//   word inside one is never taken for code.
// - Anything that is not plainly one object literal (a merged config, an array of configs, a function with more than
//   one return, a name it cannot follow in the same file) is null: the caller then leaves the file alone.

/** The text with the insides of strings, templates, comments and regular expressions as spaces: same length, same line breaks. */
export function blank(text) {
  const out = text.split("");
  const wipe = (a, b) => {
    for (let k = a; k < b && k < out.length; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  // the last character of code before `i`: a slash after one of these starts a regular expression, not a division
  let last = "";
  let word = "";
  const nested = [];
  const template = (from) => {
    // from just after the ` (or after the } that closes an expression): to the closing ` or the next ${
    let k = from;
    while (k < text.length && text[k] !== "`" && !(text[k] === "$" && text[k + 1] === "{")) k += text[k] === "\\" ? 2 : 1;
    wipe(from, k);
    if (text[k] === "$") {
      nested.push(0);
      wipe(k, k + 2);
      return k + 2;
    }
    return k + 1;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      const to = end < 0 ? text.length : end;
      wipe(i, to);
      i = to;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const to = end < 0 ? text.length : end + 2;
      wipe(i, to);
      i = to;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== ch && text[k] !== "\n") k += text[k] === "\\" ? 2 : 1;
      wipe(i + 1, k);
      i = k + 1;
      last = ch;
      continue;
    }
    if (ch === "`") {
      i = template(i + 1);
      last = "`";
      continue;
    }
    // a slash that closes a JSX element (</body>, <a b={x} />) starts no regular expression
    if (ch === "/" && !(last === "<" && text[i - 1] === "<") && !(last === "}" && text[i + 1] === ">") && (last === "" || "(,=:[!&|?{};+-*%<>~^".includes(last) || /^(?:return|typeof|case|in|of)$/.test(word))) {
      let k = i + 1;
      let set = false;
      while (k < text.length && text[k] !== "\n" && (set || text[k] !== "/")) {
        if (text[k] === "[") set = true;
        else if (text[k] === "]") set = false;
        k += text[k] === "\\" ? 2 : 1;
      }
      wipe(i + 1, k);
      i = k + 1;
      last = "/";
      continue;
    }
    if (nested.length) {
      if (ch === "{") nested[nested.length - 1]++;
      else if (ch === "}" && nested[nested.length - 1]-- === 0) {
        nested.pop();
        wipe(i, i + 1);
        i = template(i + 1);
        continue;
      }
    }
    if (/[\w$]/.test(ch)) word = /[\w$]/.test(text[i - 1] ?? "") ? word + ch : ch;
    else if (!/\s/.test(ch)) word = "";
    if (!/\s/.test(ch)) last = ch;
    i++;
  }
  return out.join("");
}

/** The offset just after the bracket that closes the one at `at` (in blanked text), or -1. */
export function closing(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if ("([{".includes(code[i])) depth++;
    else if (")]}".includes(code[i]) && --depth === 0) return i + 1;
  }
  return -1;
}

const skipSpace = (code, i) => i + /^\s*/.exec(code.slice(i))[0].length;

/** The offset of the `{` of the object literal the expression at `i` is, following a wrapper call, an arrow, one return, or a name of this file. */
function objectAt(code, i, seen = new Set()) {
  i = skipSpace(code, i);
  if (code[i] === "{") return i;
  const rest = code.slice(i);
  // (args) => ({ ... })  |  (args) => { ... return { ... } }  |  function (args) { ... }
  const fn = /^(?:async\s+)?(?:(\()|[A-Za-z_$][\w$]*\s*=>|function\b[^(]*(\())/.exec(rest);
  if (fn) {
    let at = i + fn[0].length;
    if (fn[1] || fn[2]) {
      const open = at - 1;
      const end = closing(code, open);
      if (end < 0) return null;
      at = end;
      if (fn[1]) {
        // a return type may stand between ) and =>
        const arrow = /^\s*(?::\s*[\w$.<>[\]\s|]+?)?\s*=>/.exec(code.slice(at));
        // no arrow: the parentheses were only around the object, ({ ... })
        if (!arrow) return objectAt(code, open + 1, seen);
        at += arrow[0].length;
      } else {
        const type = /^\s*(?::\s*[\w$.<>[\]\s|]+?)?\s*(?=\{)/.exec(code.slice(at));
        if (!type) return null;
        at += type[0].length;
      }
    }
    at = skipSpace(code, at);
    if (code[at] === "(") return objectAt(code, at + 1, seen);
    if (code[at] !== "{") return objectAt(code, at, seen);
    // a body: exactly one return, and it gives the object
    const body = code.slice(at, closing(code, at));
    const returns = [...body.matchAll(/\breturn\b/g)];
    return returns.length === 1 ? objectAt(code, at + returns[0].index + "return".length, seen) : null;
  }
  // defineConfig(...), defineNuxtConfig(...), defineViteConfig(...): its first argument
  const call = /^(define\w*Config)\s*(?:<[^>()]*>)?\s*\(/.exec(rest);
  if (call) return objectAt(code, i + call[0].length, seen);
  const name = /^([A-Za-z_$][\w$]*)\s*(?:satisfies\s+[\w$.]+|as\s+[\w$.]+)?\s*(?:[;,)]|$|\n)/.exec(rest)?.[1];
  if (name && !seen.has(name)) {
    seen.add(name);
    const decl = [...code.matchAll(new RegExp(`(?:^|[;\\n}])[ \\t]*(?:export\\s+)?(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}\\s*(?::\\s*[\\w$.<>\\[\\] ]+?)?\\s*=(?![=>])`, "g"))];
    return decl.length === 1 ? objectAt(code, decl[0].index + decl[0][0].length, seen) : null;
  }
  return null;
}

/** The exported config object of a config file's blanked text: the offsets of its `{` and just after its `}`, or null. */
export function exportedObject(code) {
  const at = [...code.matchAll(/\bexport\s+default\b|\bmodule\.exports\s*=(?!=)/g)];
  if (at.length !== 1) return null;
  const open = objectAt(code, at[0].index + at[0][0].length);
  if (open === null) return null;
  const end = closing(code, open);
  return end < 0 ? null : { open, end };
}

/**
 * The keys of the object literal at `obj` ({ open, end }) in blanked text: Map name -> { at (its value's start), end }.
 * `text` is the original (a quoted key's name is in it). Spreads and computed keys are under "..." (the last one), and
 * all of them, in order, in the map's `spreads`.
 */
export function keysOf(text, code, obj) {
  const keys = Object.assign(new Map(), { spreads: [] });
  let i = obj.open + 1;
  const stop = obj.end - 1;
  while (i < stop) {
    i = skipSpace(code, i);
    if (i >= stop) break;
    if (code[i] === ",") {
      i++;
      continue;
    }
    const from = i;
    // to the comma that ends this entry
    let k = i;
    while (k < stop && code[k] !== ",") k = "([{".includes(code[k]) ? closing(code, k) : k + 1;
    if (k <= from) return keys;
    const m = /^(?:([A-Za-z_$][\w$]*)|(["'])\s*\2)\s*(:|\(|$|(?=[,}\s]))/.exec(code.slice(from, k));
    if (!m) {
      keys.set("...", { at: from, end: k });
      keys.spreads.push({ at: from, end: k });
    }
    else {
      const name = m[1] ?? text.slice(from + 1, code.indexOf(m[2], from + 1));
      const at = m[3] === ":" ? skipSpace(code, from + m[0].length) : from;
      keys.set(name, { at, end: k });
    }
    i = k + 1;
  }
  return keys;
}
