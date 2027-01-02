// How `genclass cyber` reads a source file: its text without comments, where strings are, how far an expression goes,
// and which names hold something a visitor sent. Used by the sets of rules in this folder (packs.mjs joins them).
//
// Invariants:
// - Pure, and no parser is loaded: one pass over the characters, every result as long as the text it came from, so a
//   position in one is the same position in the others.
// - It leans to saying nothing. A name counts as a visitor's only when it is set from the request in the same file,
//   or from a name that is; what a call looks up ("await getProduct(slug)") is the app's own stored data, a kind of
//   its own; a value turned into a number or escaped is neither.

const MAX_LOST = 3_000_000;

/** { code: comments blanked, bare: comments and the insides of strings blanked (a template's `${...}` stays) }. */
export function mask(text) {
  const code = text.split("");
  const bare = text.split("");
  const blank = (arr, i) => {
    if (arr[i] !== "\n") arr[i] = " ";
  };
  // what is open: "" is code; "`" a template, whose ${ } goes back to code until its brace closes
  const stack = [];
  let depth = 0;
  // what was read to find no end of a string or a pattern: a file of nothing but openings is not read over and over
  let lost = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const two = text.slice(i, i + 2);
    const inTemplate = stack.at(-1)?.t === "`";
    if (inTemplate) {
      if (ch === "\\") {
        blank(bare, i);
        if (i + 1 < text.length) blank(bare, i + 1);
        i++;
      } else if (ch === "`") stack.pop();
      else if (two === "${") {
        stack.push({ t: "$", depth });
        depth++;
        i++;
      } else blank(bare, i);
      continue;
    }
    if (two === "//" && text[i - 1] !== ":" && text[i - 1] !== "\\") {
      for (; i < text.length && text[i] !== "\n"; i++) blank(code, i), blank(bare, i);
      continue;
    }
    if (two === "/*") {
      const end = text.indexOf("*/", i + 2);
      const to = end < 0 ? text.length : end + 2;
      for (; i < to; i++) blank(code, i), blank(bare, i);
      i--;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // a string ends on its own line; an apostrophe in a page's words does not open one
      let j = i + 1;
      if (lost > MAX_LOST) continue;
      while (j < text.length && text[j] !== ch && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      if (text[j] !== ch) lost += j - i;
      if (text[j] !== ch || (ch === "'" && /[A-Za-z]/.test(text[i - 1] ?? ""))) continue;
      for (let k = i + 1; k < j; k++) blank(bare, k);
      i = j;
      continue;
    }
    if (ch === "`") {
      stack.push({ t: "`" });
      continue;
    }
    if (ch === "/" && /(?:^|[(,=:[!&|?{};\n]|\breturn)\s*$/.test(text.slice(Math.max(0, i - 12), i))) {
      // a regular expression
      let j = i + 1;
      let cls = false;
      if (lost > MAX_LOST) continue;
      while (j < text.length && text[j] !== "\n" && (cls || text[j] !== "/")) {
        if (text[j] === "\\") j++;
        else if (text[j] === "[") cls = true;
        else if (text[j] === "]") cls = false;
        j++;
      }
      if (text[j] === "/") {
        for (let k = i + 1; k < j; k++) blank(bare, k);
        i = j;
      } else lost += j - i;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (stack.at(-1)?.t === "$" && stack.at(-1).depth === depth) stack.pop();
    }
  }
  return { code: code.join(""), bare: bare.join("") };
}

const opens = (ch) => ch === 40 || ch === 91 || ch === 123; // ( [ {
const closes = (ch) => ch === 41 || ch === 93 || ch === 125; // ) ] }

/** Where the template that opens at `i` closes (or `to`): its `${...}` are stepped over, templates inside them too. */
function templateEnd(bare, i, to) {
  let depth = 0;
  for (let k = i + 1; k < to; k++) {
    const ch = bare.charCodeAt(k);
    if (ch === 96) {
      if (depth === 0) return k;
      k = templateEnd(bare, k, to);
    } else if (opens(ch)) depth++;
    else if (closes(ch) && depth) depth--;
  }
  return to;
}

/** Where the expression that starts at `i` ends: before the comma, semicolon, closing bracket or line that ends it. */
export function exprEnd(bare, i, max = 6000) {
  let depth = 0;
  const to = Math.min(bare.length, i + max);
  // (character codes: a file with thousands of opened brackets on one line is walked thousands of times)
  for (let k = i; k < to; k++) {
    const ch = bare.charCodeAt(k);
    if (opens(ch)) depth++;
    else if (closes(ch)) {
      if (depth === 0) return k;
      depth--;
    } else if (depth) continue;
    else if (ch === 96) k = templateEnd(bare, k, to); // `
    else if (ch === 59 || ch === 44) return k; // ; ,
    else if (ch === 10) {
      const before = bare.slice(i, k).trimEnd();
      const after = bare.slice(k, k + 200).trimStart();
      if (before && !/[=+\-*/&|?:<>,.(]$|\b(?:await|new|return|typeof)$/.test(before) && !/^(?:[.?:+*/&|<>=]|-[^-]|instanceof\b|as\b|satisfies\b)/.test(after)) return k;
    }
  }
  return to;
}

/** The two values of `a ? b : c` at the top of an expression, or null. */
function choice(bare) {
  if (!bare.includes("?")) return null;
  let depth = 0;
  let q = -1;
  let open = 0;
  for (let i = 0; i < bare.length; i++) {
    const code = bare.charCodeAt(i);
    if (opens(code)) depth++;
    else if (closes(code)) depth--;
    if (depth || (code !== 63 && code !== 58)) continue; // ? :
    const ch = bare[i];
    if (ch === "?" && bare[i + 1] !== "." && bare[i + 1] !== "?" && bare[i - 1] !== "?") {
      if (q < 0) q = i;
      else open++;
    } else if (ch === ":" && q >= 0 && open-- === 0) return [bare.slice(q + 1, i), bare.slice(i + 1)];
  }
  return null;
}

/** What a visitor decides: the address, the body, the headers, the cookies, a form. */
export const VISITOR = /(?<![\w$.])(?:(?:await\s+)?(?:props\.)?searchParams\b|useSearchParams\s*\(|useParams\s*\(|(?:req|request)\.(?:query|body|params|url|nextUrl|headers|cookies|rawBody)\b|(?:req|request)\.(?:json|formData|text)\s*\(|c\.req\.(?:query|param|json|parseBody|header|text)\s*\(|(?:event|ctx|context)\.(?:url|params|request|query|req)\b|(?:window\.|document\.)?location\.(?:search|hash)\b|\$?route\.(?:query|params)\b|(?:useRoute|useRouter)\(\)\.query\b|router\.query\b|Astro\.(?:url|params|request)\b|getQuery\s*\(|readBody\s*\(|getRouterParams?\s*\(|formData\.get(?:All)?\s*\(|url\.searchParams\b|request\.(?:args|form|values|get_json)\b)|\.searchParams\.get(?:All)?\s*\(/;

/** A value that can no longer carry an attack: a number, a length, an escaped or hashed text, or one picked from a fixed
 * table by what was sent (`KINDS.get(type)`, `SORTS[key]`). */
const CLEAN = /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)*(?:\.get\s*\(|\s*\[)|^(?:await\s+)?(?:Number(?:\.\w+)?|parseInt|parseFloat|Boolean|BigInt|Math\.\w+|encodeURI(?:Component)?|(?:\w+\.)?(?:escape|sanitize|purify|slugify|hash|sign|encode|strip|clean)\w*|DOMPurify\.\w+|new Date|randomUUID|crypto\.\w+|\w*(?:Escaped|Sanitized))\s*\(/i;

/** A name used by itself: not a property (`.name`), not a key (`name:`). */
const NAME = /(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$])(?!\s*:(?!:))/g;
/** Whether an expression uses a name of the set. */
const uses = (set, expr) => {
  if (set.size) for (const m of expr.matchAll(NAME)) if (set.has(m[1])) return true;
  return false;
};
const startsWithOne = (set, expr) => {
  const m = /^([A-Za-z_$][\w$]*)(?![\w$])(?!\s*:(?!:))/.exec(expr);
  return !!m && set.has(m[1]);
};
const READS = new RegExp(String.raw`^(?:${VISITOR.source}|[\w$.]*(?:parse|safeParse|parseAsync|validate)\s*\()`);
/** The most names of one file that are followed: no file written by hand has more. */
const MAX_NAMES = 5000;

/**
 * What each name of a file holds: { kind(expr) -> "visitor" | "stored" | "constant" | "unknown", valueOf(name) }.
 * "visitor": what somebody typed or put in the address; "stored": what the app looked up; "unknown": a prop, an import.
 */
export function namesOf(code, bare) {
  const visitor = new Set();
  const stored = new Set();
  const sets = [];
  const defs = new Map();
  for (const m of bare.matchAll(/\b(?:const|let|var)\s+(\{[^=]*?\}|\[[^=]*?\]|[A-Za-z_$][\w$]*)\s*(?::[^=;\n]{1,200})?=(?![=>])\s*/g)) {
    if (sets.length >= MAX_NAMES) break;
    const from = m.index + m[0].length;
    const end = exprEnd(bare, from);
    const expr = code.slice(from, end);
    const list = /^[{[]/.test(m[1]) ? [...m[1].matchAll(/(?:^|[{[,\s])(?:\.\.\.)?(?:[\w$]+\s*:\s*)?([A-Za-z_$][\w$]*)\s*(?=[,}\]=])/g)].map((x) => x[1]) : [m[1]];
    sets.push({ list, expr: bare.slice(from, end), at: from });
    for (const x of list) if (!defs.has(x)) defs.set(x, { expr, at: from, whole: list.length === 1 && !/^[{[]/.test(m[1]) });
  }
  // `expr` without the insides of its strings: a word in a text is not a name
  const kindOf = (expr) => {
    if (CLEAN.test(expr.trim())) return "constant";
    // a choice between two values is one of the two: what it was chosen by goes nowhere
    const two = choice(expr);
    if (two) {
      const both = two.map(kindOf);
      return ["visitor", "stored"].find((k) => both.includes(k)) ?? "constant";
    }
    const e = expr.replace(/^\s*await\s+/, "");
    const said = VISITOR.test(expr) || uses(visitor, expr);
    if (said) {
      // what a function looked up with the visitor's words is the app's own data, unless it only reads the request
      const lookup = /^\s*await\s+/.test(expr) && !READS.test(e) && !startsWithOne(visitor, e);
      return lookup ? "stored" : "visitor";
    }
    if (/^\s*await\s+/.test(expr) || uses(stored, expr)) return "stored";
    return "constant";
  };
  // names set from names that are set later in the file: until nothing changes
  for (let go = 0; go < 6; go++) {
    let changed = false;
    for (const { list, expr } of sets) {
      const k = kindOf(expr);
      const to = k === "visitor" ? visitor : k === "stored" ? stored : null;
      if (to) for (const x of list) if (!to.has(x) && !(to === stored && visitor.has(x))) to.add(x), (changed = true);
    }
    if (!changed) break;
  }
  // a function of this file that is given nothing makes the same thing each time, as far as a visitor can tell
  const plain = [...bare.matchAll(/(?<!async\s+)\bfunction\s+([A-Za-z_$][\w$]*)\s*\(\s*\)/g)].map((m) => m[1]);
  const known = new Set([...defs.keys(), ...plain, "JSON", "Object", "Array", "String", "undefined", "null", "true", "false", "Math", "process"]);
  return {
    visitor,
    stored,
    valueOf: (x) => defs.get(x) ?? null,
    kind(expr) {
      const m = mask(expr).bare;
      const k = kindOf(m);
      if (k !== "constant" || CLEAN.test(expr.trim())) return k;
      // every name in it is a constant of this file: nothing from outside can reach it
      const used = [...m.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?!\s*:(?!:))/g)].map((x) => x[1]).filter((x) => !/^(?:as|const|typeof|new|in|of|instanceof|return|if|else|function|async|await|this|void|string|number|unknown|any)$/.test(x));
      return used.every((x) => known.has(x) || /^[A-Z][A-Z0-9_]*$/.test(x)) ? "constant" : "unknown";
    },
  };
}

export const lineOf = (text, i) => {
  let n = 1;
  for (let k = text.indexOf("\n"); k >= 0 && k < i; k = text.indexOf("\n", k + 1)) n++;
  return n;
};
export const lineTextOf = (text, i) => {
  const a = text.lastIndexOf("\n", i - 1) + 1;
  const b = text.indexOf("\n", i);
  return text.slice(a, b < 0 ? undefined : b).trim();
};
