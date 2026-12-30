// A visitor's words that travel through the app's own functions (route -> service -> query, up to a few files) to a
// place they must not reach as they are: SQL text, a shell, an address the server opens, a file's path, HTML, a template
// that is compiled. The other sets read one file at a time; this one follows a value from the dangerous call back
// through names, returns and callers until it finds the request it came from. base.mjs holds the rules for these rules.
//
// Invariants:
// - It goes from the sink back, and names a place only when the whole way to the request was read. A function, a type or
//   a schema it cannot read ends the way, and nothing is said.
// - On every step a check of the value (an allow-list, a lookup table, a number, a schema that picks, an escape, a
//   comparison that turns others away, a signature) ends the way too: `guarded`, `fieldOf`, `typed`, `atTheDoor`.
// - What the visitor's words are pasted into decides: an address only when they choose the host, a path only when no
//   fixed ending follows them, HTML only when there are tags around them.
// - No parser is loaded: bracket pairs, functions and names are found in one pass over read.mjs's masked text, every
//   expression is read on demand, and each search has a budget, so the work grows with the size of the files.

import { posix } from "node:path";
import { importsOf, resolveImport } from "../code.mjs";
import { CLIENT, collector, openFile, place, TOOLING } from "./base.mjs";
import { lineOf } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "sql-passed": {
    title: "A visitor's words reach a database query through your own functions", score: 85, cwe: ["CWE-89"],
    why: "The route hands on what the visitor sent, and this function pastes it into the text of the query. A stranger can add SQL of their own there and read or change any row the app can, other people's included.",
    fix: "Pass values as parameters ($1 or ?). A column name or a direction cannot be a parameter: look it up in a fixed list first, as in const column = { name: \"name\", date: \"created_at\" }[sort] ?? \"created_at\", and write only ASC or DESC.",
  },
  "command-passed": {
    title: "A visitor's words reach a shell command through your own functions", score: 92, cwe: ["CWE-78", "CWE-77"],
    why: "The route hands on what the visitor sent, and this function puts it into a line that a shell runs. With ; or $( ) in it a stranger runs their own commands on your server.",
    fix: "Use execFile or spawn with a list of arguments and no shell: execFile(\"convert\", [\"-density\", String(dpi), file]). Turn numbers into numbers first, and check names against a fixed list.",
  },
  "fetch-passed": {
    title: "A visitor picks the address your server opens", score: 70, cwe: ["CWE-918"],
    why: "The address comes from the request and is opened by your server as it is. A stranger can point it at things only the server can reach: the cloud's metadata with its keys, an internal admin page, a database's own port.",
    fix: "Check new URL(address).hostname against a list of hosts you allow and set redirect: \"error\". If any site must work, refuse private addresses when the connection opens (request-filtering-agent does that).",
  },
  "fetch-saved": {
    title: "Your server opens an address that a visitor saved", score: 60, cwe: ["CWE-918"],
    why: "Somebody can save any address in their settings, and your server opens it later. An internal address saved there makes the server call services only it can reach, and often shows the answer to the person who saved it.",
    fix: "Refuse private and internal addresses when the connection opens (request-filtering-agent does that), do not follow redirects, and allow only https when the address is saved.",
  },
  "file-passed": {
    title: "A visitor picks the file your server opens", score: 75, cwe: ["CWE-22", "CWE-73"],
    why: "The path is built from what the visitor sent. With ../ in it a stranger leaves the folder and reaches other people's files, your settings or your keys.",
    fix: "Keep only the name with path.basename(name), or resolve the path and refuse it unless it starts with the folder: if (!full.startsWith(folder + path.sep)) return 404.",
  },
  "html-passed": {
    title: "A visitor's words are written into a page as HTML", score: 70, cwe: ["CWE-79"],
    why: "The page is built as text, and what the visitor sent goes in as it is, so a script they type becomes a script. A stranger sends somebody a link, and the script then acts as that person on your site.",
    fix: "Escape every value that goes into the text (& < > \" '), with one small escapeHtml function or a template that does it by itself.",
  },
  "html-saved": {
    title: "Text that a visitor saved is written into a page as HTML", score: 65, cwe: ["CWE-79"],
    why: "Somebody can save any text in this field, and the page puts it in as HTML. A stranger saves a script there once, and it runs for everyone who opens the page, your staff included, signed in as them.",
    fix: "Escape the value where it goes into the text (& < > \" '), before you add tags of your own such as <br>. One small escapeHtml function used for every value is enough.",
  },
  "code-passed": {
    title: "A visitor's words are run as code or as a template", score: 90, cwe: ["CWE-94", "CWE-1336"],
    why: "What the visitor sent becomes part of a template or a piece of code that your server runs. A stranger can write code there and read your keys or take over the server.",
    fix: "Keep the template in your own files and pass the visitor's words in as data: render(template, { name }). Never build the template or the code from them.",
  },
};

/** Code for the developer only. (A page of the app under app/docs or a helper in src/tools is not.) */
const tooling = (p) => {
  if (!TOOLING.test(p)) return false;
  const m = /(?:^|\/)(?:src|app|pages|routes|server|api|lib)\//.exec(p);
  return !m || TOOLING.test(p.slice(0, m.index + 1)) || /(?:^|\/)(?:scripts?|bin|bench(?:marks?)?|seeds?)\/|(?:^|\/)(?:migrate|seed|backfill)[\w-]*\.[cm]?[jt]s$/i.test(p);
};
const FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
/** How much is read at most: functions and calls of one file, callers of one function, steps of one search. */
const MAX = { fns: 4000, calls: 400, sites: 40, importers: 300, steps: 2500, all: 250_000, deep: 40, hops: 4 };
const ID = /[\w$]/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (s) => /^[A-Za-z_$][\w$]*$/.test(s ?? "");
const last = (list) => list.filter(plain).at(-1);

// ------------------------------------------------------------------------------------------------ a file, read once

/** A file with its bracket pairs, functions, names and imports: what the search walks on. */
function model(x, file) {
  const had = x.models.get(file);
  if (had !== undefined) return had;
  const f = openFile(x.repo.code, x.repo.cache, file);
  if (f.text.length > 600_000 || f.text.split("\n", 3).some((l) => l.length > 20_000)) return x.models.set(file, null), null;
  const { text, code, bare } = f;
  const close = new Int32Array(bare.length);
  const up = new Int32Array(bare.length).fill(-1);
  const stack = [];
  const arrows = [];
  const parens = [];
  for (let i = 0; i < bare.length; i++) {
    const ch = bare[i];
    const top = stack.length ? stack[stack.length - 1] : -1;
    if (ch === "`") {
      if (top >= 0 && bare[top] === "`") close[top] = i, (close[i] = top), stack.pop();
      else up[i] = top, stack.push(i);
    } else if (ch === "(" || ch === "[" || ch === "{") {
      up[i] = top;
      stack.push(i);
      if (ch === "(") parens.push(i);
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const want = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      for (let k = stack.length - 1, n = 0; k >= 0 && n < 12; k--, n++) {
        if (bare[stack[k]] !== want) continue;
        close[stack[k]] = i;
        close[i] = stack[k];
        stack.length = k;
        break;
      }
    } else if (ch === "=" && bare[i + 1] === ">") up[i] = top, arrows.push(i);
  }
  const M = { file, text, code, bare, close, up, client: CLIENT.test(text), server: /^\s*(?:\/\/[^\n]*\n\s*)*["']use server["']/.test(text.slice(0, 2000)), guards: new Map(), regions: new Map() };
  x.models.set(file, M);
  M.fns = functions(M, parens, arrows);
  M.decls = declared(M);
  return M;
}

const skipBack = (bare, i) => {
  while (i > 0 && /\s/.test(bare[i - 1])) i--;
  return i;
};
const skip = (bare, i, to = bare.length) => {
  while (i < to && /\s/.test(bare[i])) i++;
  return i;
};
/** The word that ends right before `i`: { word, at }. */
const wordBefore = (bare, i) => {
  const end = skipBack(bare, i);
  let a = end;
  while (a > 0 && ID.test(bare[a - 1])) a--;
  return { word: bare.slice(a, end), at: a };
};
/** Past a `<...>` that ends right before `i`, or `i` itself. */
const genericBack = (bare, i) => {
  if (bare[i - 1] !== ">" || bare[i - 2] === "=") return i;
  for (let k = i - 1, d = 0, n = 0; k >= 0 && n < 300; k--, n++) {
    if (bare[k] === ">" && bare[k - 1] !== "=") d++;
    else if (bare[k] === "<" && --d === 0) return k;
    else if (bare[k] === ";") break;
  }
  return i;
};
/** Where the type that starts at `i` ends: at `=>`, at a body's `{`, or -1. */
function typeEnd(M, i) {
  const { bare, close } = M;
  let angle = 0;
  let some = false;
  for (let k = i, n = 0; k < bare.length && n < 400; k++, n++) {
    const ch = bare[k];
    if (ch === "=" && bare[k + 1] === ">") {
      if (!angle) return k;
      k++;
    } else if (ch === "<") angle++;
    else if (ch === ">") angle--;
    else if (ch === "{" && some && !angle) return k;
    else if (ch === "{" || ch === "(" || ch === "[") {
      if (!close[k]) return -1;
      k = close[k];
      some = true;
    } else if (/[;)}\]=]/.test(ch) || (ch === "," && !angle)) return -1;
    else if (/[|&]/.test(ch)) some = false;
    else if (!/\s/.test(ch)) some = true;
  }
  return -1;
}

const CONTROL = /^(?:if|for|while|switch|catch|with|return|await|typeof|in|of|new|else|do|case|throw|void|delete|yield)$/;

/** Every function of a file: where its parameters and its body are, its name, and the call it is given to. */
function functions(M, parens, arrows) {
  const { bare, close, up } = M;
  const fns = [];
  const push = (o) => fns.length < MAX.fns && fns.push({ M, params: null, ...o });
  for (const po of parens) {
    const pc = close[po];
    if (!pc) continue;
    let k = skip(bare, pc + 1, pc + 200);
    if (bare[k] === ":") k = typeEnd(M, k + 1);
    if (k < 0) continue;
    if (bare[k] === "=" && bare[k + 1] === ">") {
      const w = wordBefore(bare, genericBack(bare, po));
      const at = w.word === "async" ? w.at : po;
      push({ at, po, pc, ...body(M, k + 2), ...named(M, at, up[po]) });
    } else if (bare[k] === "{" && close[k]) {
      const g = genericBack(bare, skipBack(bare, po));
      const w = wordBefore(bare, g);
      // (`delete(key) { ... }` is a method: nothing that is deleted has a body)
      if ((CONTROL.test(w.word) && w.word !== "delete") || (!w.word && bare[g - 1] !== "*")) continue;
      const before = wordBefore(bare, bare[skipBack(bare, w.at) - 1] === "*" ? skipBack(bare, w.at) - 1 : w.at);
      if (w.word === "function" || !w.word) {
        const at = before.word === "async" ? before.at : w.at;
        push({ at, po, pc, bs: k, be: close[k], ...named(M, at, up[po]) });
      } else if (before.word === "function") push({ at: before.at, po, pc, bs: k, be: close[k], name: w.word, up: up[po], decl: true });
      else if (bare[w.at - 1] !== "." && before.word !== "new" && up[po] >= 0 && bare[up[po]] === "{") push({ at: w.at, po, pc, bs: k, be: close[k], name: w.word, up: up[po], method: true });
    }
  }
  for (const i of arrows) {
    const w = wordBefore(bare, i);
    if (!w.word || CONTROL.test(w.word) || bare[skipBack(bare, i) - 1] === ")") continue;
    const p = wordBefore(bare, w.at);
    // `(a): Type => ...` was read above
    if (/[:|&<.]$/.test(bare.slice(Math.max(0, w.at - 2), w.at).trimEnd())) continue;
    push({ at: p.word === "async" ? p.at : w.at, po: w.at - 1, pc: w.at + w.word.length, one: w.word, ...body(M, i + 2), ...named(M, p.word === "async" ? p.at : w.at, up[i]) });
  }
  fns.sort((a, b) => a.at - b.at || b.be - a.be);
  const open = [];
  for (const fn of fns) {
    while (open.length && endOf(open.at(-1)) < fn.at) open.pop();
    fn.parent = open.at(-1) ?? null;
    open.push(fn);
  }
  return fns;
}
function body(M, i) {
  const k = skip(M.bare, i, i + 400);
  if (M.bare[k] === "{" && M.close[k]) return { bs: k, be: M.close[k] };
  return { bs: k, be: -1, expr: true };
}
const NOT_WRAPS = /\.(?:map|flatMap|forEach|filter|some|every|find\w*|reduce\w*|then|catch|finally|sort|toSorted|replace\w*|from|all|race|transaction|\$transaction|on|once)$|^Promise$/;
/** What a function without a name of its own is set to, or the call it is an argument of. */
function named(M, at, u) {
  const { bare } = M;
  const before = bare.slice(Math.max(0, at - 260), at);
  const own = nameAt(before);
  if (own) return { ...own, up: u };
  if (u >= 0 && bare[u] === "(") {
    const g = genericBack(bare, skipBack(bare, u));
    let a = g;
    while (a > 0 && /[\w$.?]/.test(bare[a - 1])) a--;
    const callee = bare.slice(a, g);
    if (!callee || CONTROL.test(callee)) return { up: u };
    // `const list = asyncHandler(async (req, res) => ...)`, `export default defineEventHandler(async (event) => ...)`
    // (`const rows = items.map((item) => ...)` is what comes back, not a function of that name)
    const out = NOT_WRAPS.test(callee) ? null : nameAt(bare.slice(Math.max(0, a - 260), a));
    return { up: u, inline: { open: u, callee }, ...(out ? { name: out.name, wrapped: true, type: out.type, isDefault: out.isDefault } : {}) };
  }
  return { up: u };
}
function nameAt(before) {
  const t = before.trimEnd().replace(/\b(?:async|await|new)$/, "").trimEnd();
  if (/\bexport\s+default$/.test(t)) return { name: "default", isDefault: true };
  if (t.endsWith(":")) {
    const w = /([\w$]+)\s?$/.exec(t.slice(0, -1).trimEnd());
    return w ? { name: w[1], key: true } : null;
  }
  if (!t.endsWith("=") || /[=!<>+\-*/%|&?]=$/.test(t)) return null;
  const head = t.slice(0, -1).trimEnd();
  const set = /\b(?:const|let|var)\s+([\w$]+)\s*(:[^\n]{0,160})?$/.exec(head.slice(-240));
  if (set) return { name: set[1], type: set[2], decl: true };
  const w = /([\w$]+)$/.exec(head);
  if (!w) return null;
  if (/\bmodule\.exports$/.test(head)) return { name: "default", isDefault: true };
  return { name: w[1], prop: head[w.index - 1] === "." };
}
/** Where the expression that starts at `i` ends. (Brackets and texts are stepped over: a text may go on for many lines.) */
function exprEnd(M, i, max = 6000) {
  const { bare, close } = M;
  const to = Math.min(bare.length, i + max);
  for (let k = i; k < to; k++) {
    const ch = bare[k];
    if (ch === "(" || ch === "[" || ch === "{" || ch === "`") {
      if (!(close[k] > k)) return to;
      k = close[k];
    } else if (ch === ")" || ch === "]" || ch === "}" || ch === ";" || ch === ",") return k;
    else if (ch === "\n") {
      const before = bare.slice(Math.max(i, k - 200), k).trimEnd().slice(-12);
      if (before && !/[=+\-*/&|?:<>,.(]$|\b(?:await|new|return|typeof)$/.test(before) && !/^(?:[.?:+*/&|<>=]|-[^-]|instanceof\b|as\b|satisfies\b)/.test(bare.slice(k, k + 200).trimStart())) return k;
    }
  }
  return to;
}
const endOf = (fn) => (fn.be >= 0 ? fn.be : (fn.be = exprEnd(fn.M, fn.bs)));

/** The innermost function a position is in. */
function fnAt(M, i) {
  const { fns } = M;
  let lo = 0;
  let hi = fns.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fns[mid].at <= i) best = mid, lo = mid + 1;
    else hi = mid - 1;
  }
  let fn = best < 0 ? null : fns[best];
  while (fn && endOf(fn) < i) fn = fn.parent;
  return fn;
}

/** The parts between the commas of [a, b): [from, to] each, trimmed; `angles` where a type's commas do not count. */
function split(M, a, b, angles = false) {
  const { bare, close } = M;
  const out = [];
  let from = a;
  let depth = 0;
  for (let i = a; i < b && out.length < 80; i++) {
    const ch = bare[i];
    if ((ch === "(" || ch === "[" || ch === "{" || ch === "`") && close[i] && close[i] < b) i = close[i];
    else if (angles && ch === "<" && ID.test(bare[i - 1] ?? "")) depth++;
    else if (angles && ch === ">" && depth && bare[i - 1] !== "=") depth--;
    else if (ch === "," && !depth) out.push([from, i]), (from = i + 1);
  }
  out.push([from, b]);
  return out.map(([s, e]) => trim(M, s, e)).filter(([s, e], i, all) => e > s || i < all.length - 1);
}
function trim(M, a, b) {
  while (a < b && /\s/.test(M.bare[a])) a++;
  while (b > a && /\s/.test(M.bare[b - 1])) b--;
  return [a, b];
}

/** The names a pattern sets: { a, b: c, d: { e } = {}, ...rest } -> [{ name, path }]. */
function pattern(M, a, b, path = [], out = []) {
  [a, b] = trim(M, a, b);
  const { bare, close } = M;
  const list = bare[a] === "[";
  if (!list && bare[a] !== "{") {
    const m = /^(?:\.\.\.\s*)?([A-Za-z_$][\w$]*)/.exec(bare.slice(a, Math.min(b, a + 120)));
    if (m) out.push({ name: m[1], path });
    return out;
  }
  if (!close[a] || out.length > 60) return out;
  split(M, a + 1, close[a]).forEach(([s, e], i) => {
    const t = bare.slice(s, Math.min(e, s + 160));
    if (t.startsWith("...")) return void pattern(M, s, e, path, out);
    if (list) return void pattern(M, s, e, [...path, `#${i}`], out);
    const m = /^(?:([A-Za-z_$][\w$]*)|["'][^"']*["'])\s*(:)?/.exec(t);
    if (!m) return;
    const key = m[1] ?? M.code.slice(s + 1, s + m[0].indexOf(m[0][0], 1));
    if (m[2]) pattern(M, s + m[0].length, e, [...path, key], out);
    else out.push({ name: key, path: [...path, key] });
  });
  return out;
}

/** The parameters of a function: [{ names: [{ name, path }], whole, type, deco }]. */
function paramsOf(fn) {
  if (fn.params) return fn.params;
  const { M } = fn;
  if (fn.one) return (fn.params = [{ names: [{ name: fn.one, path: [] }], whole: fn.one, type: "", deco: "" }]);
  fn.params = split(M, fn.po + 1, fn.pc, true).map(([a, b]) => {
    let deco = "";
    for (let n = 0; M.bare[a] === "@" && n < 6; n++) {
      const m = /^@[\w$.]+\s*/.exec(M.bare.slice(a, a + 80));
      let e = a + (m?.[0].length ?? 1);
      if (M.bare[e] === "(" && M.close[e]) e = M.close[e] + 1;
      deco += M.code.slice(a, e);
      a = skip(M.bare, e, b);
    }
    const mod = /^(?:(?:private|public|protected|readonly|override)\s+)+/.exec(M.bare.slice(a, a + 60));
    if (mod) a += mod[0].length;
    const names = pattern(M, a, b);
    let k = "{[".includes(M.bare[a]) && M.close[a] ? M.close[a] + 1 : a;
    while (k < b && /[\w$.?\s]/.test(M.bare[k])) k++;
    let type = "";
    if (M.bare[k] === ":") {
      let e = k + 1;
      for (let angle = 0; e < b; e++) {
        const ch = M.bare[e];
        if (ch === "<") angle++;
        else if (ch === ">" && M.bare[e - 1] !== "=") angle--;
        else if (ch === "=" && M.bare[e + 1] !== ">" && !angle) break;
        else if ((ch === "{" || ch === "(" || ch === "[") && M.close[e]) e = M.close[e];
      }
      type = M.code.slice(k + 1, e).trim();
    }
    return { names, whole: "{[".includes(M.bare[a]) ? null : names[0]?.name, type, deco, field: !!mod };
  });
  return fn.params;
}

/** Every name a file sets: Map(name -> [{ path, from, at }]); `from` is where what it is set to starts. */
function declared(M) {
  const { bare, close } = M;
  const out = new Map();
  let n = 0;
  const add = (name, d) => (out.has(name) ? out.get(name).push(d) : out.set(name, [d]));
  for (const m of bare.matchAll(/\b(?:const|let|var)\s+/g)) {
    let i = m.index + m[0].length;
    for (let go = 0; go < 12 && n < 8000; go++) {
      const a = i;
      if (bare[i] === "{" || bare[i] === "[") {
        if (!close[i]) break;
        i = close[i] + 1;
      } else while (i < bare.length && ID.test(bare[i])) i++;
      if (i === a) break;
      const names = pattern(M, a, i);
      i = skip(bare, i, i + 100);
      if (bare[i] === "!" ) i++;
      if (bare[i] === ":") {
        let angle = 0;
        for (let k = 0; i < bare.length && k < 500; i++, k++) {
          const ch = bare[i];
          if (ch === "<") angle++;
          else if (ch === ">" && bare[i - 1] !== "=") angle--;
          else if ((ch === "{" || ch === "(" || ch === "[") && close[i]) i = close[i];
          else if (ch === ";" || ch === ")" || (ch === "=" && bare[i + 1] !== ">" && !angle)) break;
        }
      }
      const loop = /^(of|in)\b/.exec(bare.slice(i, i + 3));
      if (loop) {
        for (const x of names) n++, add(x.name, { path: [loop[1] === "of" ? "*" : "<key>", ...x.path], from: i + 2, at: a });
        break;
      }
      const set = bare[i] === "=" && bare[i + 1] !== "=" && bare[i + 1] !== ">";
      if (set) i++;
      for (const x of names) n++, add(x.name, { path: x.path, from: set ? i : -1, at: a });
      const end = set ? exprEnd(M, skip(bare, i, i + 200), 400) : i;
      if (bare[end] !== ",") break;
      i = skip(bare, end + 1, end + 200);
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ between files

/** Where a word stands by itself before `i`: the `import` of a statement, not that of `importRecipe`. */
function keyword(code, word, i) {
  for (let k = code.lastIndexOf(word, i), n = 0; k >= 0 && i - k < 4000 && n < 200; k = code.lastIndexOf(word, k - 1), n++) {
    if (!ID.test(code[k - 1] ?? "") && !ID.test(code[k + word.length] ?? "")) return k;
    if (!k) break;
  }
  return -1;
}

/** What a file takes from others: Map(local name -> { file, spec, name }), "*" for all of it. */
function taken(x, M) {
  if (M.taken) return M.taken;
  const out = (M.taken = new Map());
  const { code } = M;
  const add = (list, spec, whole) => {
    const file = resolveImport(x.repo.code, M.file, spec);
    const named = /\{([^}]*)\}/.exec(list);
    const rest = list.replace(/\{[^}]*\}/, "").replace(/^\s*type\b/, "");
    const star = /\*\s*as\s+([\w$]+)/.exec(rest);
    if (star) out.set(star[1], { file, spec, name: "*" });
    const def = /^\s*([A-Za-z_$][\w$]*)/.exec(rest.replace(/\*\s*as\s+[\w$]+/, ""));
    if (def) out.set(def[1], { file, spec, name: whole ? "*" : "default" });
    for (const s of named?.[1].split(",") ?? []) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s*(?:as\s+|:\s*)([\w$]+))?/.exec(s);
      if (m) out.set(m[2] ?? m[1], { file, spec, name: m[1] });
    }
  };
  let n = 0;
  for (const m of code.matchAll(/\bfrom\s*["']([^"'\n]{1,300})["']/g)) {
    if (n++ > 400) break;
    const a = keyword(code, "import", m.index);
    if (a < 0 || m.index - a > 4000 || keyword(code, "export", m.index) > a) continue;
    add(code.slice(a + 6, m.index), m[1], false);
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+(\{[^{}=]{0,800}\}|[\w$]+)\s*=\s*(?:await\s+import|require)\s*\(\s*["']([^"'\n]{1,300})["']\s*\)(?:\.([\w$]+))?/g)) {
    if (n++ > 800) break;
    if (m[3] && !m[1].startsWith("{")) out.set(m[1], { file: resolveImport(x.repo.code, M.file, m[2]), spec: m[2], name: m[3] });
    else add(m[1], m[2], true);
  }
  return out;
}

/** The files that import a file, by any path, and Nuxt's own: what is in server/utils is everywhere under server/. */
function importers(x, file) {
  if (!x.back) {
    x.back = new Map();
    for (const p of x.files) for (const to of importsOf(x.repo.code, p)) (x.back.get(to) ?? x.back.set(to, []).get(to)).push(p);
  }
  const auto = x.auto && /^(.*?)server\/utils\//.exec(file);
  return [...(x.back.get(file) ?? []), ...(auto ? x.files.filter((p) => p.startsWith(`${auto[1]}server/`) && p !== file) : [])];
}

/** Where a name of another file is made: { M, fn } or { M, decl }, through files that only pass it on. */
function exported(x, file, name, deep = 0) {
  if (!file || deep > 3 || !FILE.test(file)) return null;
  const M = model(x, file);
  if (!M) return null;
  if (name === "default") {
    const fn = M.fns.find((f) => f.isDefault && !f.parent);
    if (fn) return { M, fn };
    const m = /\bexport\s+default\s+(?:async\s+)?(?:function\s*\*?\s*|class\s+|new\s+)?([\w$]+)|\bmodule\.exports\s*=\s*(?:new\s+|(?:async\s+)?function\s*\*?\s*|class\s+)?([\w$]+)/.exec(M.bare);
    const to = m?.[1] ?? m?.[2];
    return to ? local(M, to) : null;
  }
  const own = local(M, name);
  if (own) return own;
  M.passes ??= /\bfrom\b/.test(M.code) ? [...M.code.matchAll(/\bexport\s*(\*|\{[^{}]{0,2000}\})\s*from\s*["']([^"'\n]{1,300})["']/g)].slice(0, 300) : [];
  for (const m of M.passes) {
    let as = name;
    if (m[1] !== "*") {
      const s = new RegExp(`(?:([\\w$]+)\\s+as\\s+)?(?<![\\w$])${esc(name)}\\s*(?:,|\\})`).exec(m[1]);
      if (!s) continue;
      as = s[1] ?? name;
    }
    const r = exported(x, resolveImport(x.repo.code, file, m[2]), as, deep + 1);
    if (r) return r;
  }
  const t = taken(x, M).get(name);
  return t && t.name !== "*" ? exported(x, t.file, t.name, deep + 1) : null;
}
function local(M, name) {
  const fn = M.fns.find((f) => f.name === name && !f.parent && !f.method && (!f.key || f.up < 0));
  if (fn) return { M, fn };
  const decl = M.decls.get(name)?.find((d) => !fnAt(M, d.at));
  if (decl) return { M, decl, name };
  return new RegExp(`\\bclass\\s+${esc(name)}\\b`).test(M.bare) ? { M, cls: name } : null;
}

/** What a function is part of: the class, the object or the maker function it is written in; null when it stands alone. */
function holder(fn) {
  if (fn.holder !== undefined) return fn.holder;
  const { M } = fn;
  fn.holder = null;
  if (fn.decl && !fn.method) return null;
  let u = fn.up;
  while (u >= 0 && M.bare[u] !== "{") u = M.up[u];
  if (u < 0 || (fn.parent && fn.parent.bs === u)) return null;
  const head = M.bare.slice(Math.max(0, u - 300), u);
  const cls = /\bclass\s+([\w$]+)?[^{};]{0,200}$/.exec(head);
  if (cls) return (fn.holder = { kind: "class", name: cls[1] ?? "default", u });
  if (/\breturn\s*\(?\s*$/.test(head) && fn.parent) return (fn.holder = { kind: "maker", name: fn.parent.name, u });
  const own = nameAt(head);
  if (own) return (fn.holder = { kind: "object", name: own.name, key: own.key, u });
  return (fn.holder = { kind: "object", name: null, u });
}
/** The objects a function is handed out in by its name: `return { list, find: findById }`, `export default { list }`. */
function listed(fn) {
  if (fn.listed) return fn.listed;
  const { M } = fn;
  const out = (fn.listed = []);
  if (!plain(fn.name) || fn.name === "default" || fn.method || fn.key || fn.name.length < 2) return out;
  const { bare } = M;
  let tried = 0;
  for (let i = bare.indexOf(fn.name), n = 0; i >= 0 && n < 400; i = bare.indexOf(fn.name, i + fn.name.length), n++) {
    const after = bare[skip(bare, i + fn.name.length, i + fn.name.length + 20)];
    if ((after !== "," && after !== "}") || ID.test(bare[i - 1] ?? "") || !/[{,:]/.test(bare[skipBack(bare, i) - 1] ?? "")) continue;
    if (tried++ > 30) break;
    const u = wraps(M, i);
    if (u < 0) continue;
    const key = /([\w$]+)\s*:\s*$/.exec(bare.slice(Math.max(u, i - 60), i))?.[1];
    const head = bare.slice(Math.max(0, u - 300), u);
    const by = fnAt(M, u);
    if (by && by === fn.parent && by.name && (/\breturn\s*\(?\s*$/.test(head) || by.bs === u - 1 || /=>\s*\(\s*$/.test(head))) out.push({ as: key ?? fn.name, h: { kind: "maker", name: by.name, u, list: true } });
    else if (!by && !fn.parent) {
      const own = nameAt(head);
      if (own && !own.key) out.push({ as: key ?? fn.name, h: { kind: "object", name: own.name, u } });
    }
  }
  return out;
}
const inClass = (fn) => {
  for (let f = fn; f; f = f.parent) {
    const h = holder(f);
    if (h?.kind === "class") return h;
  }
  return null;
};

const LAYER = /(?:service|repository|repo|store|dao|manager)$/;
/** Whether a name in the code is what a class or an object is usually kept in: `orderRepo`, `orders` for OrderService. */
const same = (a, b) => {
  const n = (s) => String(s ?? "").toLowerCase().replace(/^_|_$/g, "").replace(/(?:instance|impl|class)$/, "");
  const one = (s) => s.replace(/s$/, "");
  const [p, q] = [n(a), n(b)];
  if (p.length < 3 || q.length < 3) return false;
  if (p === q || q.endsWith(p) || p.endsWith(q) || one(p) === one(q) || p.replace(/s(?=service|repo|repository|store|dao|model)/, "") === q.replace(/s(?=service|repo|repository|store|dao|model)/, "")) return true;
  return LAYER.test(p) !== LAYER.test(q) && one(p.replace(LAYER, "")) === one(q.replace(LAYER, ""));
};

/** Every call of a function in the app: { C, args: [[a, b]] }. */
function sites(x, fn) {
  if (fn.sites) return fn.sites;
  fn.sites = [];
  gather(x, fn, holder(fn), fn.name, fn.sites);
  for (const { h, as } of listed(fn)) gather(x, fn, h, as, fn.sites);
  return fn.sites;
}
/** The calls of a function by one name, on what it is part of (`h`) or by itself. */
function gather(x, fn, h, name, out) {
  const { M } = fn;
  const make = name === "constructor" && h?.kind === "class";
  if (make) name = h.name;
  if (!name && !fn.isDefault) return;
  const scan = (N, word, ok) => {
    const re = new RegExp(`(?<![\\w$])${esc(word)}\\s*(?:<[^()<>;]{0,120}(?:<[^()<>;]{0,60}>[^()<>;]{0,40})?>)?\\(`, "g");
    let n = 0;
    for (const m of N.bare.matchAll(re)) {
      if (n++ > MAX.calls || out.length >= MAX.sites) return;
      const po = m.index + m[0].length - 1;
      const pc = N.close[po];
      if (!pc) continue;
      // the function itself, or another of the same name being written
      const b = wordBefore(N.bare, m.index);
      if (b.word === "function" || (make ? b.word !== "new" : b.word === "new")) continue;
      const dot = N.bare[skipBack(N.bare, m.index) - 1] === ".";
      if (!dot && !make && N.bare[skip(N.bare, pc + 1, pc + 40)] === "{" && N.fns.some((f) => f.po === po)) continue;
      if (!ok(N, m.index, dot)) continue;
      out.push({ C: { M: N, fn: fnAt(N, m.index), env: null }, at: m.index, args: split(N, po + 1, pc) });
    }
  };
  /** The name (or `this.name`) a method is called on. */
  const on = (N, i) => {
    let d = skipBack(N.bare, i) - 1;
    if (N.bare[d - 1] === "?" || N.bare[d - 1] === "!") d--;
    return wordBefore(N.bare, d).word;
  };
  const alone = !h || make;
  const kids = new Set(); // the classes that extend this one
  const holds = (N, i) => {
    const r = on(N, i);
    if (N !== M && r === "this") return h.kind === "class" && parentOf(N, inClass(fnAt(N, i))) === h.name;
    if (N === M && r === "this") return inClass(fnAt(N, i))?.u === h.u || h.kind !== "class";
    // `new Report(db).build(name)`
    if (!r) return N !== M && !taken(x, N).has(h.name) ? false : !!new RegExp(`new\\s+${esc(h.name ?? "?")}\\s*\\([^()]*\\)\\s*\\??\\.$`).test(N.bare.slice(Math.max(0, i - 160), i).trimEnd());
    if (h.name && h.name !== "default" && (same(r, h.name) || typeOfName(N, r) === h.name || (kids.size && kids.has(typeOfName(N, r))))) return true;
    const t = N === M ? null : taken(x, N).get(r);
    if (!t) return false;
    if (t.file === M.file) return true;
    const e = t.file && exported(x, t.file, t.name === "*" ? r : t.name);
    // `export const shop = new OrderService(pool)` in a file that puts the app together
    return e?.M === M || (!!e?.name && h.name !== "default" && typeOfName(e.M, e.name) === h.name);
  };
  if (alone) {
    scan(M, name, (N, i, dot) => (!dot || (fn.prop && /^(?:exports|this)$/.test(on(N, i)))) && (!fn.parent || (i > fn.parent.at && i < endOf(fn.parent))));
    if (fn.parent && !make) return;
  } else scan(M, name, (N, i, dot) => dot && holds(N, i));
  // the files that import it, and those that import a file that only passes it on
  const seen = new Set([M.file]);
  let edge = [M.file];
  for (let deep = 0; deep < 3 && edge.length; deep++) {
    const next = [];
    for (const from of edge) {
      for (const p of importers(x, from)) {
        if (seen.has(p) || seen.size > MAX.importers || tooling(p) || out.length >= MAX.sites) continue;
        seen.add(p);
        const raw = x.repo.code.files.get(p) ?? "";
        if (!x.passesOn.has(p)) x.passesOn.set(p, /\bexport\s*(?:\*|\{[^{}]{0,2000}\})\s*from\b/.test(raw));
        if (x.passesOn.get(p)) next.push(p);
        if (!alone && h.kind === "class" && h.name && raw.includes(`extends ${h.name}`)) {
          for (const m of raw.matchAll(new RegExp(`\\bclass\\s+([\\w$]{1,80})\\s+extends\\s+${esc(h.name)}(?![\\w$])`, "g"))) kids.add(m[1]);
          next.push(p);
        }
        // a file that puts the app together: `export const services = { orders: new OrderService(pool) }`
        const makes = !alone && h.kind !== "object" && plain(h.name) && raw.includes(h.name) && /\bexport\b|\bexports\b/.test(raw) && new RegExp(`(?:new\\s+|[=:(,]\\s*)${esc(h.name)}\\s*\\(`).test(raw);
        if (makes && !next.includes(p)) next.push(p);
        if (!alone && !raw.includes(name)) continue;
        const N = model(x, p);
        if (!N || N.client) continue;
        if (!alone) {
          scan(N, name, (_, i, dot) => dot && holds(N, i));
          continue;
        }
        let any = false;
        for (const [as, t] of taken(x, N)) {
          if (!t.file) continue;
          if (t.name === "*") {
            if ((t.file === M.file || exported(x, t.file, name)?.fn === fn) && raw.includes(name)) scan(N, name, (_, i, dot) => dot && on(N, i) === as);
            // `const list = require("./list")`: the file is the function
            if (t.file === M.file && exported(x, t.file, "default")?.fn === fn) scan(N, as, (_, i, dot) => !dot);
            continue;
          }
          if (t.name !== name && !(t.name === "default")) continue;
          const e = make ? exported(x, t.file, t.name) : exported(x, t.file, t.name);
          if (make ? e?.cls === name && e.M === M : e?.fn === fn) scan(N, as, (_, i, dot) => !dot), (any = true);
        }
        if (!any && x.auto && raw.includes(name) && !taken(x, N).has(name) && !N.decls.has(name) && /(?:^|\/)server\/utils\//.test(M.file)) scan(N, name, (_, i, dot) => !dot);
      }
    }
    edge = next;
  }
  // nobody imports it: it is handed around by its name (`request.server.orders.list(...)`, a container, an interface)
  if (!out.length && !alone && !h.list && h.name && h.name !== "default" && h.kind !== "object") {
    for (const p of x.files) {
      if (seen.has(p) || out.length >= MAX.sites) continue;
      const raw = x.repo.code.files.get(p) ?? "";
      if (!raw.includes(`.${name}(`)) continue;
      const N = model(x, p);
      if (N && !N.client) scan(N, name, (_, i, dot) => dot && same(on(N, i), h.name));
    }
  }
}

/** The class that a class extends, by name. */
const parentOf = (M, h) => (h ? /\bextends\s+([\w$]+)[^{}]{0,200}$/.exec(M.bare.slice(Math.max(0, h.u - 300), h.u))?.[1] ?? null : null);

/** The type a name is written with in a file: `private repo: OrderRepo`, `const repo = new OrderRepo(...)`. */
function typeOfName(M, name) {
  M.types ??= new Map();
  if (!M.types.has(name)) {
    const n = esc(name);
    const m = new RegExp(`(?<![\\w$.])${n}\\s*[?!]?\\s*:\\s*(?:typeof\\s+)?([A-Z][\\w$]*)|(?<![\\w$])${n}\\s*(?::[^=\\n]{0,80})?=\\s*(?:await\\s+)?(?:new\\s+)?([\\w$]+)\\s*(?:<[^()\\n]{0,80}>)?\\(`).exec(M.bare);
    M.types.set(name, m?.[1] ?? m?.[2] ?? null);
  }
  return M.types.get(name);
}

/** The function a call names: by itself, on `this`, on something another file gives, or on an instance. */
function called(x, C, words) {
  const { M } = C;
  const m = words.at(-1);
  if (words.length === 1) {
    for (let f = C.fn; f; f = f.parent) {
      const own = M.fns.find((g) => g.name === m && g.parent === f && !g.method && !g.key);
      if (own) return own;
      if (paramsOf(f).some((p) => p.names.some((n) => n.name === m))) return null;
    }
    const own = local(M, m);
    if (own?.fn) return own.fn;
    const t = taken(x, M).get(m);
    if (t) return t.file ? exported(x, t.file, t.name === "*" ? "default" : t.name)?.fn ?? null : null;
    if (own) return null;
    if (x.auto && /(?:^|\/)server\//.test(M.file)) for (const p of x.utils) {
      if (!(x.repo.code.files.get(p) ?? "").includes(m)) continue;
      const e = exported(x, p, m);
      if (e?.fn) return e.fn;
    }
    return null;
  }
  const inFile = (N, holderName) => {
    if (!N) return null;
    const list = N.fns.filter((f) => f.name === m && holder(f));
    return list.find((f) => holderName && same(holder(f).name, holderName)) ?? (list.length === 1 ? list[0] : null);
  };
  if (words[0] === "this" && words.length === 2) {
    const h = inClass(C.fn);
    const own = M.fns.find((f) => f.name === m && holder(f) && holder(f).u === (h?.u ?? (C.fn && holder(C.fn)?.u)));
    if (own || !h) return own ?? null;
    const up = parentOf(M, h);
    const t = up && taken(x, M).get(up);
    return up ? inFile(t?.file ? exported(x, t.file, t.name)?.M : M, up) : null;
  }
  const r = words.at(-2);
  if (words.length > (words[0] === "this" ? 3 : 2)) return null;
  const t = words[0] === "this" ? null : taken(x, M).get(r);
  if (t) {
    if (!t.file) return null;
    if (t.name === "*") return exported(x, t.file, m)?.fn ?? null;
    const e = exported(x, t.file, t.name);
    return e ? inFile(e.M, e.cls ?? e.name) : null;
  }
  const type = typeOfName(M, r);
  const of = type && taken(x, M).get(type);
  if (of?.file) return inFile(exported(x, of.file, of.name)?.M, type);
  if (M.fns.some((f) => f.name === m && holder(f)?.name && (same(r, holder(f).name) || holder(f).name === type))) return inFile(M, type ?? r);
  return null;
}

// ------------------------------------------------------------------------------------------------ checks on the way

/** What a schema or a decorator says when it lets only some values through. */
const PICKS = /\b(?:enum|nativeEnum|literal|number|int\d*|integer|float\d*|boolean|bool|date|bigint|uuid|guid|cuid2?|ulid|nanoid|regex|pattern|refine|superRefine|transform|datetime|iso|ip(?:v4)?|pipe|picklist|oneOf|valid|check|custom|email|file|instanceof|matches|startsWith|base64|hex|slug|Number|Integer|Boolean|Date|Union|Literal|Enum|values|length\(\s*2\s*\))\b|\bcoerce\.(?!string)|\b[iI]s(?:In|Int|UUID|Enum|Numeric|Alpha\w*|Email|Boolean|Float|Date|MongoId|Slug|Number|ISO\w*|Mongo\w*)\b|\bMatches\b|\btoInt\b/;
const OPENS = /\b(?:string|String|str|any|unknown|url|uri|URL|IsString|IsUrl|IsOptional|IsNotEmpty|isString|isURL|notEmpty|exists|trim|optional|text)\b/;
/** Whether a schema's words for one field let any text through: "open", "safe" or "unknown". */
function says(text, kind) {
  const url = kind === "url";
  const t = text.replace(/\bformat["']?\s*:\s*["'](?:uri|url)["']|\.(?:url|uri)\s*\(|\bIsUrl\b|\bisURL\b/g, url ? "string" : "email");
  if (PICKS.test(t.replace(/(["'`])(?:(?!\1)[^\n\\]){0,200}\1/g, (q) => (/^["'`](?:number|integer|boolean|date|email|uuid)["'`]$/.test(q) ? q : '""')))) return "safe";
  return OPENS.test(t) ? "open" : "unknown";
}

/** Where a name's value is written, in this file or the one it comes from: { M, a, b }. */
function written(x, M, name) {
  let d = M.decls.get(name)?.find((v) => v.from >= 0 && !v.path.length);
  let N = M;
  if (!d) {
    const t = taken(x, M).get(name);
    const e = t?.file && t.name !== "*" ? exported(x, t.file, t.name) : null;
    if (e?.decl?.from >= 0) [N, d] = [e.M, e.decl];
  }
  if (!d) return null;
  const a = skip(N.bare, d.from);
  return { M: N, a, b: exprEnd(N, a, 9000) };
}

/** What a schema written at [a, b) says about a field: "open", "safe" or "unknown". */
function fieldOf(x, M, a, b, field, kind, deep = 0) {
  [a, b] = trim(M, a, b);
  const one = /^[A-Za-z_$][\w$]*/.exec(M.bare.slice(a, Math.min(b, a + 80)))?.[0];
  if (one && !/^(?:z|v|s|t|yup|joi|Joi|Type|Yup|type|zod)$/.test(one)) {
    const w = deep < 4 ? written(x, M, one) : null;
    if (w && (w.M !== M || w.a !== a)) {
      const r = fieldOf(x, w.M, w.a, w.b, field, kind, deep + 1);
      if (r !== "unknown") return r;
    }
  }
  const text = M.code.slice(a, Math.min(b, a + 9000));
  if (!field) return /\bobject\s*\(|\bObject\s*\(|\{/i.test(text) ? "unknown" : says(text, kind);
  const m = new RegExp(`(?<![\\w$.])["']?${esc(field)}["']?\\s*:\\s*`).exec(text);
  if (m) {
    const from = a + m.index + m[0].length;
    const v = M.code.slice(from, exprEnd(M, from, 1500));
    const r = says(v, kind);
    if (r !== "unknown") return r;
    const id = /^[A-Za-z_$][\w$]*/.exec(v)?.[0];
    const w = id && deep < 4 ? written(x, M, id) : null;
    return w ? says(w.M.code.slice(w.a, Math.min(w.b, w.a + 1500)), kind) : "unknown";
  }
  if (/\.(?:passthrough|loose|catchall)\s*\(|looseObject|additionalProperties["']?\s*:\s*true/.test(text)) return "open";
  // a schema made from another one: `base.extend({ ... })`, `{ ...paging, q: ... }`
  if (deep < 3) {
    const seen = new Set([one]);
    for (const w of M.bare.slice(a, Math.min(b, a + 3000)).matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?!\s*[:(])/g)) {
      if (seen.has(w[0]) || seen.size > 12) continue;
      seen.add(w[0]);
      const at = written(x, M, w[0]);
      const r = at ? fieldOf(x, at.M, at.a, at.b, field, kind, deep + 1) : "unknown";
      if (r !== "unknown") return r;
    }
  }
  return "unknown";
}

/** What a written type says about a value: "safe" (a number), { narrow } (a few fixed words, or a cast), or null. */
function typed(x, M, type, path, deep = 0) {
  let t = type.trim().replace(/^\|\s*/, "");
  if (!t || deep > 5) return null;
  for (let m, n = 0; n < 4 && (m = /^(?:Partial|Readonly|Required|Promise|NonNullable|Awaited)<([^]*)>$/.exec(t)); n++) t = m[1].trim();
  const key = path.find(plain);
  if (!key) {
    if (/^(?:number|bigint|boolean|Date|Buffer|Uint8Array|ArrayBuffer|Blob|File|ReadableStream)\b(?!\s*\|\s*string)/.test(t)) return "safe";
    if (/^(?:["'`]|keyof\b|\(?typeof\b|\([^()]*\btypeof\b)/.test(t)) return { narrow: "keyof" };
  } else {
    const m = new RegExp(`(?<![\\w$])${esc(key)}\\??\\s*:\\s*`).exec(t);
    if (m && t.startsWith("{")) {
      let e = m.index + m[0].length;
      const from = e;
      for (let d = 0; e < t.length; e++) {
        if (/[{(<[]/.test(t[e])) d++;
        else if (/[)}\]]/.test(t[e]) || (t[e] === ">" && t[e - 1] !== "=")) { if (--d < 0) break; }
        else if (!d && /[;,\n]/.test(t[e]) && !/^\s*\|/.test(t.slice(e + 1, e + 40))) break;
      }
      return typed(x, M, t.slice(from, e), path.slice(path.indexOf(key) + 1), deep + 1);
    }
  }
  const name = /^([A-Z][\w$]*)(?:\s*\|\s*(?:undefined|null))*$/.exec(t)?.[1];
  if (!name) return null;
  const k = `${M.file}\n${name}`;
  let at = x.typesAt.get(k);
  if (at === undefined) x.typesAt.set(k, (at = typeAt(x, M, name)));
  if (!at) return null;
  if (at.enum) return key ? null : { narrow: name };
  const r = typed(x, at.M, at.text, path, deep + 1);
  return r?.narrow ? { narrow: key ? r.narrow : name } : r;
}
function typeAt(x, M, name, deep = 0) {
  const m = new RegExp(`\\b(?:(type)\\s+${esc(name)}\\s*(?:<[^<>=]{0,80}>)?\\s*=|(interface|class)\\s+${esc(name)}\\b[^{;]{0,200}|(enum)\\s+${esc(name)}\\b)`).exec(M.code);
  if (m?.[3]) return { M, enum: true };
  const a = m && skip(M.bare, m.index + m[0].length);
  if (m?.[1]) {
    // a type may go on with | on the next lines, or be an object
    const b = M.bare[a] === "{" && M.close[a] ? M.close[a] + 1 : exprEnd(M, a, 1500);
    return { M, text: M.code.slice(a, b) };
  }
  if (m) return M.bare[a] === "{" && M.close[a] ? { M, text: M.code.slice(a, M.close[a] + 1), cls: m[2] === "class" } : null;
  const t = deep < 3 ? taken(x, M).get(name) : null;
  const N = t?.file ? model(x, t.file) : null;
  return N ? typeAt(x, N, t.name === "default" ? name : t.name, deep + 1) : null;
}

const ROUTE_CALL = /\.(?:get|post|put|patch|delete|del|all|use|head|options|route|add|handle|addRoute|GET|POST|PUT|PATCH|DELETE|openapi)$/;
const WRAPS = /^(?:define\w*Handler|eventHandler|cachedEventHandler|with[A-Z]\w*|(?:async|express|api|route|safe)?[hH]andler|\w*[aA]sync(?:Handler|Middleware|Route|Wrap(?:per)?)?|catch(?:Async|Errors?)\w*|wrap\w*|tryCatch\w*|createHandler|Deno\.serve|serve|NextAuth)$/;
const MESSAGE = /\.(?:on|addEventListener)$/;
const RPC = /\.(?:query|mutation|subscription|action|handler|serverAction)$/;
const isRoute = (fn) => !!fn.inline && (ROUTE_CALL.test(fn.inline.callee) || WRAPS.test(fn.inline.callee) || RPC.test(fn.inline.callee) || MESSAGE.test(fn.inline.callee));

/** The function a check of a value would stand in: past the callbacks it hands to map, forEach or a transaction. */
function region(M, fn) {
  let f = fn;
  while (f?.parent && f.inline && !f.name && !isRoute(f)) f = f.parent;
  return f ? { key: f.at, a: f.at, b: Math.min(endOf(f), f.at + 60_000) } : { key: -1, a: 0, b: Math.min(M.code.length, 60_000) };
}

const REQUESTY = /^(?:_?req|_?request|c|ctx|context|event|evt|e|this|props|args|res|data|input|value|result|rows?|String|await)$/;
const CHECKER = /(?<![\w$])(?:[\w$]{1,40}\??\.){0,3}([\w$]{0,40}(?:valid|assert|check|ensure|allow|safe|verif|sanit|escape|quot|guard|clean|permit|block|private|internal|parseInt|parseFloat|number|strip|encode|slug|whitelist|ident)[\w$]{0,40})$/i;
/** Words with a check's name in them that check nothing: `checkout(branch)`, `createStripeCustomer(email)`, `getPostBySlug(slug)`. */
const NO_CHECK = /check(?:out|box|point|sum|list)|stripe|quota|incident|(?<=[a-z\d])By[A-Z]\w*$/gi;
const ONLY_SCHEME = /^\/\^(?:\((?:\?:)?)?(?:https?\??|http\|https|https\|http|webcal|ftp|\|)+\)?:(?:\\\/\\\/|\\\/\{2\})?(?:\.[+*])?\$?\/[a-z]*$/;
const AROUND = {
  url: /\.host(?:name)?\b|\.origin\b|is_?private|private_?(?:ip|host|range|addr|net)|ssrf|\bdns\b|lookup\(|ipaddr|allowed\w*|allow_?(?:list|host|url|domain)|whitelist|useAgent|\bagent\s*:|dispatcher|\bsafe(?!Parse)[A-Z_]\w*|is_?safe|is_?public|public_?url|blocked|hmac|startsWith\(\s*["'`]https?:\/\/[\w$-]|endsWith\(/i,
  file: /startsWith\(\s*(?!["'`](?:image|video|audio|text|application|data:|https?|Bearer))|relative\(|realpath|includes\(\s*["'`](?:\.\.|\/|\\)|indexOf\(\s*["'`]\.\.|\\\.\\\.|\.\{2|sanitiz|isInside|isWithin|insideOf|safe_?(?:join|path|name|file)|resolveSafe|\broot\s*:/i,
};

/** A signature that is compared: what the token says was written by the app itself, whoever hands it in. */
const SIGNED = /timing_?safe|safe_?compare|createVerify|constructEvent|\bunsign\s*\(|(?<![\w$])(?:sig|signature|hmac|mac|digest|expected(?:Sig\w{0,20}|Hash|Mac)?)\b[^\n;=!]{0,60}[!=]==?|[!=]==?\s{0,4}(?:[\w$]{1,40}\.){0,3}(?:sig|signature|hmac|mac|digest|expected(?:Sig\w{0,20}|Hash|Mac)?)\b|(?<![\w$])(?:sign|hmac|digest)\w{0,30}\([^()\n]{0,80}\)\s{0,4}[!=]==?/i;

/** Whether the function a value passes through checks it: by its name, or by the names of the fields it is read from. */
function guarded(x, M, fn, names, kind) {
  const r = region(M, fn);
  const at = `${kind}\n${r.key}`;
  let around = M.guards.get(at);
  const text = M.code.slice(r.a, r.b);
  if (around === undefined) M.guards.set(at, (around = !!AROUND[kind]?.test(text) || SIGNED.test(text)));
  if (around) return true;
  const field = names.at(-1);
  // `if (path.basename(name) !== name) return`
  if (kind === "file" && /basename\([^()\n]{1,80}\)\s*[!=]==?|[!=]==?\s*(?:path\.)?basename\(/.test(text)) return true;
  for (const n of new Set(names)) {
    // (`check(input)` says little about input.sort, but `list.includes(value)` is about the value itself)
    if (!plain(n) || (REQUESTY.test(n) && (names.length > 1 || REQ_NAME.test(n)))) continue;
    const k = `${at}\n${n}\n${names.join(".")}`;
    let g = M.guards.get(k);
    if (g === undefined) M.guards.set(k, (g = checked(x, M, text, r, n, field, kind, names)));
    if (g) return true;
  }
  return false;
}
/** Whether the app looked the value up in its own data first and turned away what it does not have. */
function known(M, fn, names, at) {
  const r = region(M, fn);
  const n = names.filter((v) => plain(v) && !REQUESTY.test(v)).at(-1);
  if (!n || at <= r.a) return false;
  const text = M.bare.slice(r.a, at);
  for (const m of text.matchAll(new RegExp(`(?:const|let)\\s+([\\w$]{1,60})\\s*(?::[^=;\\n]{0,80})?=\\s*(?:await\\s+)?[\\w$.]{0,80}(?:find|get|load|lookup|[bB]y[A-Z])[\\w$]{0,40}\\((?=[^;]{0,300}?(?<![\\w$])${esc(n)}(?![\\w$]))`, "g"))) {
    if (m[1] !== n && new RegExp(`if\\s*\\(\\s*!\\s*${esc(m[1])}(?![\\w$])[^{};\\n]{0,80}\\)\\s*\\{?\\s*(?:return|throw|res\\b|reply\\b|notFound)`).test(text.slice(m.index))) return true;
  }
  return false;
}
function checked(x, M, text, r, n, field, kind, names) {
  // (`isEmail(form.email)` says nothing about `form.city`)
  const other = n === field ? "" : `(?!\\??\\.(?!(?:${names.filter(plain).map(esc).join("|")})(?![\\w$]))[\\w$])`;
  const N = `(?:String\\(\\s{0,20}|\\(?\\s{0,20})?(?:[\\w$]{1,40}\\??\\.){0,4}${esc(n)}(?![\\w$])${other}`;
  if (new RegExp(`\\.(?:includes|has|indexOf|hasOwn|hasOwnProperty|contains|match|exec)\\(\\s*(?:[^()\\n]{0,80},\\s*)?${N}(?!\\s*\\()`).test(text)) return true;
  for (const m of text.matchAll(new RegExp(`\\.test\\(\\s*${N}`, "g"))) {
    // `/^https?:\/\//.test(url)` says what kind of address it is, not where it goes
    const re = /\/(?:[^/\n\\[]|\\.|\[(?:[^\]\n\\]|\\.){0,80}\]){1,200}\/[a-z]*$/.exec(text.slice(Math.max(0, m.index - 240), m.index))?.[0];
    if (!(kind === "url" && re && ONLY_SCHEME.test(re))) return true;
  }
  if (new RegExp(`(?<!(?:const|let|var)\\s{1,3})(?<![\\w$.])${N}\\s+in\\s+[\\w$]|\\bswitch\\s*\\(\\s*${N}\\s*\\)|(?<![\\w$])(?:[A-Z][A-Z0-9_]{2,40}|[\\w$]{0,30}(?:[mM]ap|[cC]olumns|[fF]ields|[sS]orts?|[lL]ookup|[aA]llowed|[tT]able|By))\\[\\s*${N}\\s*\\]`).test(text)) return true;
  for (const m of text.matchAll(new RegExp(`(?<![\\w$])([\\w$]{1,60})\\(\\s*(?:[^()\\n]{0,80},\\s*)?${N}(?!\\s*\\()`, "g"))) {
    const f = m[1];
    if (/^(?:isArray|isString|safeParse\w*|parse|parseAsync|isAuth\w*|String|encodeURI)$|revalid|invalidat/i.test(f) || ((kind === "url" || kind === "file") && /^(?:encode|parse)/i.test(f))) continue;
    if (/^is[A-Z]/.test(f) || CHECKER.test(f.replace(NO_CHECK, ""))) return true;
  }
  const not = [...text.matchAll(new RegExp(`(?<!typeof\\s{1,3})(?<![\\w$.])(?:[\\w$]{1,40}\\??\\.){0,4}${esc(n)}\\s*!==?\\s*["'\`]([^"'\`\\n]{1,60})["'\`]`, "g"))].filter((m) => !/^(?:string|undefined|null|all|any|object|All)$/.test(m[1]));
  if (not.length > 1 || (not.length && /^[^{};\n]{0,80}\)\s{0,4}\{?\s{0,20}(?:return|throw|res\b|reply\b|[\w$.]{1,40}\s?=[^=])/.test(text.slice(not[0].index + not[0][0].length, not[0].index + not[0][0].length + 240)))) return true;
  if (new RegExp(`${N}\\s*===?\\s*["'\`][^"'\`\\n]{1,60}["'\`]\\s*\\|\\|\\s*${N}\\s*===?\\s*["'\`]`).test(text)) return true;
  // `["id", "name"].some((name) => name === sort)`
  if (new RegExp(`\\.(?:some|every|find|findIndex|filter)\\(\\s{0,20}\\(?[\\w$]{1,40}\\)?\\s{0,4}=>\\s{0,20}(?:[\\w$.]{1,60}(?:\\(\\))?\\s{0,4}===?\\s{0,4}${N}|${N}\\s{0,4}===?\\s{0,4}[\\w$])`).test(text)) return true;
  // the whole thing went past a schema whose answer is not what is used later
  for (const m of text.matchAll(new RegExp(`(?<![\\w$.])([\\w$.]{1,80})\\.(?:safeP|p)arse(?:Async)?\\(\\s*(?:await\\s+)?${N}`, "g"))) {
    if (/^(?:JSON|qs|querystring|url|path|Date)$/.test(m[1])) continue;
    const a = r.a + m.index;
    if (fieldOf(x, M, a, a + m[1].length, field === n ? null : field, kind) !== "open" && fieldOf(x, M, a, a + m[1].length, field, kind) !== "open") return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------------------ what a visitor sends

const REQ_NAME = /^_?(?:req|request|ctx|context|c|event|evt|e|r)$/;
const REQ_TYPE = /\b(?:\w*Request|H3Event|RequestEvent|APIGateway\w*Event\w*|HonoContext|Context|APIContext|LoadEvent)\b/;
const SECTIONS = { query: "query", "query()": "query", "queries()": "query", queryStringParameters: "query", multiValueQueryStringParameters: "query", searchParams: "query", body: "body", rawBody: "body", "json()": "body", "formData()": "body", "text()": "body", "parseBody()": "body", "body()": "body", params: "params", "param()": "params", "params()": "params", pathParameters: "params", "valid()": "valid", "header()": "header", headers: "header", cookies: "header" };

/** What part of the request a path of names reads: { section, field }, or null. */
function sent(path, kind) {
  let i = 0;
  while (i < 2 && /^(?:req|request|\$?request)$/.test(path[i])) i++;
  const k = path[i];
  if (/^(?:url|nextUrl|URL|originalUrl)$/.test(k) && (path[i + 1] === "searchParams" || path[i + 1] === "<search>")) return { section: "query", field: last(path.slice(i + 2)) };
  if (k === "file" || k === "files") return path.includes("originalname") ? { section: "file", field: "originalname" } : null;
  const section = Object.hasOwn(SECTIONS, k ?? "") ? SECTIONS[k] : null;
  if (!section || (section === "header" && kind !== "sql" && kind !== "shell")) return null;
  return { section, field: last(path.slice(i + 1)) };
}

/** How a function comes to be called from outside: "http", "page", "rpc", "message", "resolver", "input", or null. */
function entry(fn) {
  if (fn.entry !== undefined) return fn.entry;
  const { M } = fn;
  const c = fn.inline?.callee ?? "";
  let as = null;
  if (RPC.test(c)) as = "rpc";
  else if (MESSAGE.test(c)) {
    const what = /^\s*["'`]([\w:.-]+)["'`]/.exec(M.code.slice(fn.inline.open + 1, fn.inline.open + 80))?.[1];
    as = what && /(?:socket|ws|io|conn\w*|client|peer|wss)\.on$/i.test(c) && !/^(?:connect\w*|close|error|disconnect\w*|open|end|drain|ready|exit|ping|pong)$/.test(what) ? "message" : null;
  } else if (ROUTE_CALL.test(c) || WRAPS.test(c)) as = "http";
  if (!as && /^(?:query|form|command|prerender)$/.test(c) && /["']\$app\/server["']/.test(M.code)) as = "remote";
  const h = holder(fn);
  if (!as && fn.name && !fn.parent) {
    if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL|loader|action|load|handler|getServerSideProps|generateMetadata|onRequest\w*)$/.test(fn.name)) as = "http";
    else if (fn.isDefault || new RegExp(`\\bexport\\s+default\\s+(?:async\\s+)?(?:function\\s+)?${esc(fn.name)}\\b`).test(M.bare)) as = /(?:^|\/)(?:page|layout|route)\.[jt]sx?$/.test(M.file) ? "page" : /(?:^|\/)(?:api|server|routes)\//.test(M.file) ? "http" : null;
    if (!as && /RequestHandler|ServerLoad|LoaderFunction|ActionFunction|APIRoute|NextApiHandler|RouteHandler/.test(fn.type ?? "")) as = "http";
  }
  if (!as && h?.kind === "object") {
    if (h.name === "actions") as = "http";
    else if (/^(?:Query|Mutation|Subscription)$/.test(h.name ?? "")) as = "resolver";
    else if (fn.name === "handler" && /\bdefineAction\s*\(\s*$/.test(M.bare.slice(Math.max(0, h.u - 40), h.u))) as = "input";
  }
  return (fn.entry = as);
}

/** A server action: every argument of it is what the browser says. */
function isAction(fn) {
  if (fn.parent && !fn.inline) return false;
  if (fn.M.bare[fn.bs] === "{" && /^\{\s*["']use server["']/.test(fn.M.text.slice(fn.bs, fn.bs + 60))) return true;
  return fn.M.server && !fn.parent && !!fn.name && !holder(fn) && new RegExp(`\\bexport\\s+(?:default\\s+)?(?:async\\s+function|const)\\s+${esc(fn.name)}\\b|\\bexport\\s*\\{[^{}]{0,1000}\\b${esc(fn.name)}\\b`).test(fn.M.bare);
}

/** What a parameter of a function holds of the request, or null when it is not one a visitor fills. */
function role(x, fn, i, path, kind) {
  const p = paramsOf(fn)[i];
  const { M } = fn;
  if (!p || M.client) return null;
  if (p.deco) {
    const d = /@(Query|Body|Param|Params|Args|Req|Request|UploadedFile)\s*\(([^]*)\)/.exec(p.deco);
    if (!d) return null;
    if (/^Req/.test(d[1])) return sent(path, kind);
    if (d[1] === "UploadedFile") return path.includes("originalname") ? { section: "file", field: "originalname" } : null;
    const key = /["'`]([\w-]+)["'`]/.exec(d[2])?.[1];
    if (/Pipe/.test(d[2].replace(/\bValidationPipe\b|\bDefaultValuePipe\b/g, ""))) return null;
    const field = key ?? last(path);
    if (!field) return null;
    if (key) return { section: "query", field };
    // the class that says what the body looks like, with its checks above each field
    const at = typeAt(x, M, p.type.replace(/\s*\|.*$/, ""));
    if (!at?.text) return /^(?:any|unknown|Record\b|\{)/.test(p.type) ? { section: "body", field } : null;
    const f = new RegExp(`(?:^|[;{}\\n])\\s*((?:@[\\w$]+\\([^\\n]{0,200}\\)\\s*)*)(?:readonly\\s+|public\\s+)?${esc(field)}\\s*[?!]?\\s*(:[^;\\n]{0,200})`).exec(at.text);
    if (!f) return null;
    return says(`${f[1]} ${f[2]}`, kind) === "open" ? { section: "body", field } : null;
  }
  if (p.whole && (REQ_NAME.test(p.whole) || REQ_TYPE.test(p.type))) {
    const s = sent(path, kind);
    if (s) return { ...s, http: true };
  }
  if (isAction(fn)) return { section: "body", field: last(path) ?? p.whole };
  const as = entry(fn);
  if (as === "rpc") return i === 0 && /^(?:input|parsedInput|data)$/.test(path[0] ?? "") ? { section: "rpc", field: last(path.slice(1)) } : i === 0 ? sent(path, kind) : null;
  if (as === "message") return i === 0 ? { section: "message", field: last(path) } : null;
  if (as === "resolver") return i === 1 ? { section: "args", field: last(path) } : null;
  if (as === "remote") return i === 0 ? { section: "remote", field: last(path) } : null;
  if (as === "input") return i === 0 ? { section: "input", field: last(path) } : null;
  if (as === "page") return i === 0 && /^(?:searchParams|params)$/.test(path[0] ?? "") ? { section: path[0] === "params" ? "params" : "query", field: last(path.slice(1)) } : null;
  // `({ query }, res)`, `(request, { params })`, `getServerSideProps(context)`
  if (as !== "http" || !((i === 0 && !p.whole) || (i === 1 && path[0] === "params") || fn.name === "getServerSideProps")) return null;
  const s = sent(path, kind);
  return s && { ...s, http: true };
}

/** Whether the route in front of a handler lets only some values of a field through. */
function atTheDoor(x, fn, s, kind) {
  const { M } = fn;
  if (fn.guardAt?.[`${kind} ${s.section} ${s.field}`] !== undefined) return fn.guardAt[`${kind} ${s.section} ${s.field}`];
  const said = (N, a, b) => {
    const t = N.code.slice(a, b);
    if (!t.trim()) return false;
    if (s.field && s.section !== "body" && new RegExp(`:${esc(s.field)}\\s*[({][^"'\`\\n]`).test(t)) return true;
    if (!/valid|schema|celebrate|sanit|\b(?:query|body|param|check|input)\s*[(:]|z\.object/i.test(t)) return false;
    const chain = s.field && new RegExp(`["'\`]${esc(s.field)}["'\`]\\s*\\)([^,;]{0,300})`).exec(t);
    if (chain && says(chain[1], kind) === "safe") return true;
    // a schema that names the parts of the request, and not this one
    const parts = [...t.matchAll(/(?<![\w$])(querystring|query|body|params|headers|response)\s*:/g)].map((m) => m[1].replace("querystring", "query"));
    if (parts.length && !parts.includes(s.section) && /^(?:query|body|params)$/.test(s.section)) return false;
    return fieldOf(x, N, a, b, s.field, kind) !== "open";
  };
  // a function of the app's own in front of it that looks at this field: `router.get("/", onlySorts(["id"]), ...)`
  const looks = (N, a, b) => {
    if (!s.field) return false;
    const word = new RegExp(`(?<![\\w$])${esc(s.field)}(?![\\w$])`);
    const reads = (g) => {
      const end = Math.min(endOf(g), g.at + 20_000);
      const text = g.M.code.slice(g.at, end);
      // (the field by its name, or the part of the request it is in: `Query.safeParse(req.query)`)
      return (word.test(text) && (!!AROUND[kind]?.test(text) || checked(x, g.M, text, { a: g.at }, s.field, s.field, kind, [s.field])))
        || (/^(?:query|body|params)$/.test(s.section) && s.section !== s.field && checked(x, g.M, text, { a: g.at }, s.section, s.field, kind, [s.section, s.field]));
    };
    let n = 0;
    for (const m of N.bare.slice(a, b).matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\.\s*([\w$]+))?(\s*\()?/g)) {
      if (n++ > 40) break;
      const at = a + m.index;
      const g = N.fns.find((f) => f.at === at) ?? called(x, { M: N, fn: fnAt(N, a - 1) }, m[2] ? [m[1], m[2]] : [m[1]]);
      if (!g || g === fn) continue;
      if (reads(g)) return true;
      // `onlyKnownHosts("url")`: told which field to look at
      const po = m[3] ? at + m[0].length - 1 : -1;
      if (po > 0 && N.close[po] > po && split(N, po + 1, N.close[po]).some(([c, d]) => literal(N, c, d) === s.field) && /\[\s*[\w$]+\s*\]/.test(g.M.bare.slice(g.at, endOf(g)))) return true;
    }
    for (const f of N.fns) if (f.at > b) break;
    else if (f.at >= a && !f.one && f.bs >= 0 && endOf(f) <= b && reads(f)) return true;
    return false;
  };
  /** What runs before every route of a router: `router.use(listQuery)`. */
  const before = (N, i) => {
    let n = 0;
    for (const m of N.bare.slice(0, i).matchAll(/\.\s*(?:use|addHook)\s*\(/g)) {
      const po = m.index + m[0].length - 1;
      if (n++ > 30) break;
      if (N.close[po] > po && N.close[po] < i && looks(N, po + 1, N.close[po])) return true;
    }
    return false;
  };
  let r = false;
  if (s.section === "rpc" || s.section === "input") {
    // `.input(schema)` before `.query(`, `.inputSchema(schema)` before `.action(`; `input: schema` next to the handler
    if (s.section === "input") {
      const u = holder(fn).u;
      const m = /\binput\s*:/.exec(M.code.slice(u, fn.at));
      r = !m || fieldOf(x, M, u + m.index + m[0].length, exprEnd(M, u + m.index + m[0].length), s.field, kind) !== "open";
    } else {
      const a = chainStart(M, fn.inline.open);
      const m = [...M.bare.slice(a, fn.inline.open).matchAll(/\.(?:input|inputSchema|schema|validator|inputValidator)\s*\(/g)].at(-1);
      const o = m ? a + m.index + m[0].length : -1;
      r = !m || fieldOf(x, M, o, M.close[o - 1], s.field, kind) !== "open";
    }
  } else if (s.section === "remote") {
    const [a, b] = split(M, fn.inline.open + 1, M.close[fn.inline.open])[0];
    r = a === fn.at || (literal(M, a, b) !== "unchecked" && fieldOf(x, M, a, b, s.field, kind) !== "open");
  } else if (s.section === "args") {
    x.sdl ??= x.files.map((p) => x.repo.code.files.get(p) ?? "").filter((t) => /\btype\s+(?:Query|Mutation)\b|\binput\s+\w+\s*\{/.test(t)).slice(0, 30).join("\n").slice(0, 300_000);
    r = !s.field || !new RegExp(`\\b${esc(s.field)}\\s*:\\s*\\[?\\s*(?:String|ID)\\b`).test(x.sdl);
  } else if (s.http !== undefined || /^(?:query|body|params|valid)$/.test(s.section)) {
    if (fn.inline && isRoute(fn)) r = said(M, fn.inline.open + 1, fn.at) || looks(M, fn.inline.open + 1, fn.at) || before(M, fn.at);
    if (!r && fn.name && !fn.parent) {
      // a handler that a router names: `router.get("/", validate(listSchema), orders.list)`
      for (const p of [M.file, ...importers(x, M.file)].slice(0, 30)) {
        if (r || !(x.repo.code.files.get(p) ?? "").includes(fn.name)) continue;
        const N = model(x, p);
        let n = 0;
        for (const m of N?.bare.matchAll(new RegExp(`(?<![\\w$])${esc(fn.name)}(?![\\w$]|\\s*[(:=])`, "g")) ?? []) {
          if (r || n++ > 30) break;
          const o = around(N, m.index);
          if (o >= 0 && ROUTE_CALL.test(N.bare.slice(Math.max(0, o - 40), o).trimEnd())) r = said(N, o + 1, m.index) || looks(N, o + 1, m.index) || before(N, m.index);
        }
      }
    }
    // `router.param("name", (req, res, next, name) => ...)`
    if (s.section === "params" && s.field && !r) r = new RegExp(`\\.param\\(\\s{0,20}["'\`]${esc(s.field)}["'\`]\\s{0,20},`).test(M.code) && !/\bc(?:tx)?\.req\.param\b/.test(M.code);
    if (s.section === "valid" && !r) r = !(fn.inline && isRoute(fn));
    // a segment that the framework matches first: src/routes/orders/[id=integer]
    if (s.section === "params" && s.field && new RegExp(`\\[${esc(s.field)}=\\w+\\]`).test(M.file)) r = true;
  }
  (fn.guardAt ??= {})[`${kind} ${s.section} ${s.field}`] = r;
  return r;
}
/** The bracket that is open at a position, looking back. */
function around(M, i) {
  for (let k = i - 1, n = 0; k >= 0 && n < 1500; k--, n++) {
    const ch = M.bare[k];
    if ((ch === ")" || ch === "]" || ch === "}" || ch === "`") && M.close[k] < k) k = M.close[k];
    else if (ch === "(") return k;
    else if (ch === "{" || ch === ";") return -1;
  }
  return -1;
}
/** Where the chain of names and calls that ends before `end` starts: `a.b(c).d` */
function chainStart(M, end) {
  const { bare, close } = M;
  let k = skipBack(bare, end);
  for (let n = 0; n < 60; n++) {
    const ch = bare[k - 1];
    if (ch === ")" || ch === "]" || ch === "`") {
      if (!(close[k - 1] < k - 1)) return k;
      k = close[k - 1];
      const g = genericBack(bare, skipBack(bare, k));
      if (/[\w$)\]]/.test(bare[g - 1] ?? "") && !CONTROL.test(wordBefore(bare, g).word)) {
        k = g;
        continue;
      }
    } else if (ID.test(ch ?? "")) {
      const w = wordBefore(bare, k);
      if (CONTROL.test(w.word)) return k;
      k = w.at;
    } else if (ch === ">") {
      const g = genericBack(bare, k);
      if (g === k) return k;
      k = g;
      continue;
    } else if (ch === '"' || ch === "'") k = Math.max(0, bare.lastIndexOf(ch, k - 2));
    else return k;
    let j = skipBack(bare, k);
    if (bare[j - 1] !== ".") return k;
    j--;
    if (bare[j - 1] === "?" || bare[j - 1] === "!") j--;
    k = skipBack(bare, j);
  }
  return k;
}

// ------------------------------------------------------------------------------------------------ what an expression holds

const FOLD = /^(?:json|text|formData|query|queries|param|params|valid|parseBody|header|body)$/;
const PASS = /^(?:trim|trimStart|trimEnd|toString|toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase|slice|substring|substr|join|reverse|sort|toSorted|toReversed|flat|values|entries|catch|finally|padEnd|padStart|valueOf|unwrap)$/;

/** The operators at the top of [a, b): where a choice, an `||`, a `+` is. Null when it cannot be read. */
function cut(M, a, b) {
  const { bare, close } = M;
  const out = { q: -1, colon: -1, or: [], and: [], plus: [], cmp: false, math: false, unary: false, as: -1, arrow: false };
  let operand = true;
  let opened = 0;
  for (let i = a; i < b; i++) {
    const ch = bare[i];
    if (ch === " " || ch === "\n" || ch === "\t" || ch === "\r") continue;
    const nx = bare[i + 1];
    if (ch === "(" || ch === "[" || ch === "{" || ch === "`") {
      if (!(close[i] > i && close[i] < b)) return null;
      i = close[i];
      operand = false;
    } else if (ch === '"' || ch === "'") {
      const e = bare.indexOf(ch, i + 1);
      if (e < 0 || e >= b) return null;
      i = e;
      operand = false;
    } else if (ID.test(ch)) {
      let e = i;
      while (e < b && ID.test(bare[e])) e++;
      const w = bare.slice(i, e);
      const free = bare[i - 1] !== ".";
      if (free && !operand && (w === "as" || w === "satisfies")) out.as = out.as < 0 ? i : out.as;
      else if (free && (w === "in" || w === "instanceof")) (out.cmp = true), (operand = true);
      else if (free && /^(?:typeof|void|delete|yield)$/.test(w)) out.unary ||= i === a;
      else if (!(free && (w === "await" || w === "new"))) operand = false;
      i = e - 1;
    } else if (ch === "?") {
      if (nx === "." && !/\d/.test(bare[i + 2] ?? "")) i++;
      else if (nx === "?") out.or.push(i++), (operand = true);
      else (operand = true), out.q < 0 ? (out.q = i) : opened++;
    } else if (ch === ":") {
      if (out.q < 0) return null;
      if (out.colon < 0 && opened-- === 0) out.colon = i;
      operand = true;
    } else if (ch === "|" && nx === "|") out.or.push(i++), (operand = true);
    else if (ch === "&" && nx === "&") out.and.push(i++), (operand = true);
    else if (ch === "=" && nx === ">") return { ...out, arrow: true };
    else if (ch === "=" && nx === "=") (out.cmp = true), (operand = true), (i += bare[i + 2] === "=" ? 2 : 1);
    else if (ch === "!") {
      if (nx === "=") (out.cmp = true), (operand = true), (i += bare[i + 2] === "=" ? 2 : 1);
      else if (operand) out.unary ||= i === a;
    } else if (ch === "<") {
      const g = operand ? null : /^<[^()=;<>]{0,160}(?:<[^()<>;]{0,60}>[^()<>;]{0,40})?>\s*[(`]/.exec(bare.slice(i, i + 300));
      if (g) i += g[0].length - 2;
      else (out.cmp = true), (operand = true);
    } else if (ch === ">") (out.cmp = true), (operand = true);
    else if (ch === "+") {
      if (nx === "+") i++;
      else if (operand) out.unary ||= i === a;
      else out.plus.push(i), (operand = true);
    } else if (ch === "/" && operand) {
      const e = bare.indexOf("/", i + 1);
      if (e < 0 || e >= b) return null;
      i = e;
      operand = false;
    } else if (ch === "-" || ch === "*" || ch === "/" || ch === "%") {
      if (operand) out.unary ||= i === a;
      else (out.math = true), (operand = true);
    } else if (ch === "=" || ch === ";" || ch === ",") return null;
  }
  return out;
}
const pieces = (a, b, at, len) => {
  const out = [];
  for (const i of at) out.push([a, i]), (a = i + len);
  return [...out, [a, b]];
};

/** A chain read apart: its root, and the steps after it (a name, an index, a call). */
function chain(M, a, b) {
  const { bare, close } = M;
  const steps = [];
  let root;
  let i = a;
  const ch = bare[i];
  if (ID.test(ch) && !/\d/.test(ch)) {
    let e = i;
    while (e < b && ID.test(bare[e])) e++;
    const w = bare.slice(i, e);
    if (w === "new") {
      const m = /^\s+([\w$.]+)\s*(?:<[^()]{0,80}>)?\s*\(/.exec(bare.slice(e, Math.min(b, e + 200)));
      if (!m) return null;
      const po = e + m[0].length - 1;
      if (!(close[po] > po)) return null;
      root = { t: "new", name: m[1], args: split(M, po + 1, close[po]), at: i };
      i = close[po] + 1;
    } else if (/^(?:function|class|async|import)$/.test(w)) return null;
    else (root = { t: "name", name: w, at: i }), (i = e);
  } else if (ch === "(" || ch === "`" || ch === "[" || ch === "{") {
    if (!(close[i] > i && close[i] < b)) return null;
    root = { t: ch, a: i + 1, b: close[i], at: i };
    i = close[i] + 1;
  } else return null;
  while (i < b && steps.length < 60) {
    const c = bare[i];
    if (/\s/.test(c) || c === "!") i++;
    else if (c === "?" && bare[i + 1] === ".") {
      i += 2;
      if (ID.test(bare[i])) i--;
      if (bare[i] === "." || bare[i] === "?") i = bare.indexOf(".", i);
      if (bare[i] !== ".") continue;
      let e = i + 1;
      while (e < b && ID.test(bare[e])) e++;
      steps.push({ p: bare.slice(i + 1, e) });
      i = e;
    } else if (c === ".") {
      let e = skip(bare, i + 1, b);
      if (bare[e] === "#") e++;
      const s = e;
      while (e < b && ID.test(bare[e])) e++;
      if (e === s) return null;
      steps.push({ p: bare.slice(s, e) });
      i = e;
    } else if (c === "[") {
      if (!(close[i] > i && close[i] < b)) return null;
      steps.push({ i: [i + 1, close[i]] });
      i = close[i] + 1;
    } else if (c === "(") {
      if (!(close[i] > i && close[i] < b)) return null;
      steps.push({ args: split(M, i + 1, close[i]), po: i });
      i = close[i] + 1;
    } else if (c === "`") return null; // a tagged text: its library keeps the values apart
    else if (c === "<") {
      const g = /^<[^()=;<>]{0,160}(?:<[^()<>;]{0,60}>[^()<>;]{0,40})?>\s*(?=\()/.exec(bare.slice(i, i + 300));
      if (!g) return null;
      i += g[0].length;
    } else return null;
  }
  return { root, steps, a, b };
}

/** The text of a plain string that is all of [a, b), or null. */
const literal = (M, a, b) => {
  const q = M.bare[a];
  return (q === '"' || q === "'" || q === "`") && M.bare.indexOf(q, a + 1) === b - 1 ? M.code.slice(a + 1, b - 1) : null;
};
const ADDRESS = /(?:ur[il]|href|link|endpoint|web_?hook|callback|feed|address|host|domain|website|site)s?$/i;
const FROM_DB = /\b(?:db|prisma|knex|drizzle|sql|pool|client|conn(?:ection)?|query|select|find\w*|first|collection|model|\w*[rR]epo\w*|supabase|fetchOne|fetchAll|returning|rows|SELECT)\b/;

/**
 * Whether what stands at [a, b), or the part of it that `path` names, is what a visitor sent as they sent it.
 * Gives { M, at, hops, paste, text } (where the words come in, where they were first pasted into a text), a `stored`
 * column for an address read from the database, or null.
 */
function ev(T, C, a, b, path) {
  const { M } = C;
  [a, b] = trim(M, a, b);
  if (M.bare.startsWith("...", a)) a += 3;
  if (b <= a || T.deep > MAX.deep || T.steps++ > MAX.steps || T.x.all++ > MAX.all) return null;
  const memo = T.x.memo[T.kind];
  const key = `${M.file}\n${a}\n${b}\n${path.join(".")}\n${C.env?.id ?? ""}\n${T.start ? 1 : ""}`;
  if (memo.has(key)) return memo.get(key);
  memo.set(key, null);
  T.deep++;
  const r = value(T, C, a, b, path);
  T.deep--;
  memo.set(key, r);
  return r;
}
const first = (list, f) => {
  let kept = null;
  for (const v of list) {
    const r = f(v);
    if (r && !r.stored) return r;
    kept ??= r;
  }
  return kept;
};

function value(T, C, a, b, path) {
  const { M } = C;
  const { bare, close } = M;
  for (let n = 0; n < 8; n++) {
    [a, b] = trim(M, a, b);
    if (/^await\s/.test(bare.slice(a, a + 6))) a += 6;
    else if (bare[a] === "(" && close[a] === b - 1) a++, b--;
    else if (bare[b - 1] === "!" && b - a > 1) b--;
    else break;
  }
  const c = cut(M, a, b);
  if (!c || c.arrow) return null;
  if (c.q >= 0) {
    if (c.colon < 0) return null;
    // `dir === "desc" ? dir : "asc"`: in the first half the value is the one it was compared to
    const eq = /^\s*([\w$.?]+)\s*===?\s*["'`]/.exec(M.code.slice(a, c.q))?.[1];
    const yes = eq && M.code.slice(c.q + 1, c.colon).trim() === eq ? null : ev(T, C, c.q + 1, c.colon, path);
    return yes && !yes.stored ? yes : ev(T, C, c.colon + 1, b, path) ?? yes;
  }
  if (c.or.length) return first(pieces(a, b, c.or, 2), ([s, e]) => ev(T, C, s, e, path));
  if (c.and.length) return ev(T, C, c.and.at(-1) + 2, b, path);
  if (c.cmp) return null;
  if (c.as >= 0) return ev(T, C, a, c.as, path);
  if (c.plus.length) return c.unary || path.some(plain) ? null : pasted(T, C, a, pieces(a, b, c.plus, 1).map(([s, e]) => part(M, s, e)));
  if (c.unary || c.math) return null;
  const ch = chain(M, a, b);
  return ch && steps(T, C, ch, ch.steps.length, path);
}
/** A piece of a text that is put together: { lit } or { a, b }. */
const part = (M, a, b) => {
  [a, b] = trim(M, a, b);
  const lit = literal(M, a, b);
  return lit === null || (M.bare[a] === "`" && M.bare.slice(a, b).includes("${")) ? { a, b } : { lit };
};
const TAIL = /\.\w{1,8}["'`]?$/;

/** A text put together from pieces: whether a visitor's words are in it where they matter for this kind of call. */
function pasted(T, C, at, parts) {
  const lits = parts.map((p) => p.lit ?? "");
  let r = null;
  let here = at;
  if (T.start) {
    // an address: only what decides the host counts
    let before = "";
    let i = 0;
    for (; i < parts.length; i++) {
      if (parts[i].lit !== undefined) before += parts[i].lit;
      else if (!/^\s*(?:(?:https?|wss?):)?(?:\/\/)?$/i.test(before)) return null;
      else break;
    }
    if (i === parts.length) return null;
    r = ev(T, C, parts[i].a, parts[i].b, []);
    if (!r || /^\.[a-z0-9-]+\.?[a-z]/i.test(parts[i + 1]?.lit ?? "")) return null;
    here = parts[i].a;
  } else {
    for (let i = 0; i < parts.length && !r; i++) {
      if (parts[i].lit !== undefined) continue;
      r = ev(T, C, parts[i].a, parts[i].b, []);
      here = parts[i].a;
      if (r && T.kind === "file" && TAIL.test(lits.slice(i + 1).join(""))) r = null;
    }
  }
  if (!r) return null;
  const key = `${C.M.file}:${region(C.M, C.fn).key}`;
  return { ...r, text: `${r.text ?? ""}\n${lits.join(" ").slice(0, 1500)}`.slice(-4000), paste: r.paste?.key === key ? r.paste : { M: C.M, at: here, key }, met: r.met ?? { M: C.M, at: here } };
}

/** What the first `k` steps of a chain give, and then the part of it that `path` names. */
function steps(T, C, ch, k, path) {
  const { M } = C;
  if (k === 0) return root(T, C, ch, path);
  const s = ch.steps[k - 1];
  if (s.p) return /^(?:length|byteLength|ok)$/.test(s.p) || (s.p === "size" && k > 1 && !SECTIONS[ch.steps[k - 2].p]) ? null : steps(T, C, ch, k - 1, [s.p, ...path]);
  if (s.i) {
    const lit = literal(M, ...trim(M, ...s.i));
    const n = /^\s*\d+\s*$/.test(M.bare.slice(...s.i));
    return steps(T, C, ch, k - 1, [lit ?? (n ? `#${M.bare.slice(...s.i).trim()}` : "*"), ...path]);
  }
  if (k === 1) return ch.root.t === "name" ? byName(T, C, ch, ch.root.name, s.args, path) : null;
  const m = ch.steps[k - 2].p;
  return m ? method(T, C, ch, k, m, s.args, path) : null;
}

function root(T, C, ch, path) {
  const { M } = C;
  const { root: r } = ch;
  if (r.t === "name") return name(T, C, r.name, r.at, path);
  if (r.t === "(") return ev(T, C, r.a, r.b, path);
  if (r.t === "`") return path.some(plain) ? null : pasted(T, C, r.at, template(M, r.at));
  if (r.t === "[") {
    const items = split(M, r.a, r.b);
    if (/^#\d+$/.test(path[0] ?? "")) {
      const it = items[Number(path[0].slice(1))];
      return it ? ev(T, C, it[0], it[1], path.slice(1)) : null;
    }
    if (path[0] === "<key>") return null;
    return first(items, ([a, b]) => ev(T, C, a, b, M.bare.startsWith("...", a) ? ["*", ...path.slice(1)] : path.slice(1)));
  }
  if (r.t === "{") return object(T, C, r.a, r.b, path);
  if (/^(?:URL|url\.URL)$/.test(r.name)) {
    const [one] = r.args;
    if (!one) return null;
    if (path[0] === "searchParams") return ev(T, C, one[0], one[1], ["<search>", ...path.slice(1)]);
    return !path.length || path[0] === "href" ? ev(T, C, one[0], one[1], []) : null;
  }
  if (/^(?:URLSearchParams|Set|String|Array)$/.test(r.name)) return r.args[0] ? ev(T, C, r.args[0][0], r.args[0][1], path) : null;
  return null;
}
/** The pieces of a template: its texts and what is put between them. */
function template(M, open) {
  const out = [];
  let from = open + 1;
  const end = M.close[open];
  for (let i = M.bare.indexOf("${", from); i >= 0 && i < end; i = M.bare.indexOf("${", from)) {
    const e = M.close[i + 1];
    if (!(e > i) || e > end) break;
    out.push({ lit: M.code.slice(from, i) }, { a: i + 2, b: e });
    from = e + 1;
  }
  return [...out, { lit: M.code.slice(from, end) }].filter((p) => p.lit !== "");
}
function object(T, C, a, b, path) {
  const { M } = C;
  if (!path.length) return null;
  const want = path[0];
  let spread = [];
  let hit = null;
  const all = [];
  for (const [s, e] of split(M, a, b)) {
    const t = M.code.slice(s, Math.min(e, s + 120));
    if (t.startsWith("...")) {
      spread.push([s + 3, e]);
      continue;
    }
    const dyn = M.bare[s] === "[" && M.close[s] > s ? M.close[s] : 0;
    if (dyn && want === "<key>") {
      const r = ev(T, C, s + 1, dyn, path.slice(1));
      if (r) return r;
    }
    const m = dyn ? null : /^(?:(?:async\s+)?([A-Za-z_$][\w$]*)|["']([^"'\n]*)["'])\s*(:|\(|$)/.exec(t);
    if (!m) continue;
    const v = m[3] === ":" ? [s + m[0].length, e] : m[3] === "" && m[1] ? [s, e] : null;
    if (!v) continue;
    if ((m[1] ?? m[2]) === want) (hit = v), (spread = []);
    all.push(v);
  }
  if (hit) return ev(T, C, hit[0], hit[1], path.slice(1));
  if (want === "*") {
    const r = first(all, ([s, e]) => ev(T, C, s, e, path.slice(1)));
    if (r) return r;
  }
  return first(spread, ([s, e]) => ev(T, C, s, e, path));
}

/** What a name holds where it is used: what it was set to in the nearest function, a parameter, or another file's. */
function name(T, C, n, at, path) {
  if (/^(?:undefined|null|true|false|NaN|Infinity|process|console|Math|window|document)$/.test(n)) return null;
  const { M } = C;
  const { x } = T;
  const names = [n, ...path.filter(plain)];
  let owner = null;
  let r = null;
  let bound = false;
  for (let f = C.fn; ; f = f.parent) {
    const defs = M.decls.get(n)?.filter((d) => fnAt(M, d.at) === f || (f && d.at >= f.at && d.at < f.pc && fnAt(M, d.at) === f)) ?? [];
    if (defs.length) {
      owner = f;
      bound = true;
      const d = defs.filter((v) => v.at < at).at(-1) ?? defs[0];
      const E = { ...C, fn: f };
      const end = d.from >= 0 ? exprEnd(M, skip(M.bare, d.from)) : 0;
      if (end) r = ev(T, E, d.from, end, [...d.path, ...path]);
      if (r) r = { ...r, text: `${M.code.slice(d.from, Math.min(end, d.from + 400))}\n${r.text ?? ""}` };
      if (!r || r.stored) r = later(T, C, n, f, path, d) ?? r;
      break;
    }
    if (n === "this") {
      bound = true;
      r = field(T, C, path);
      break;
    }
    if (f) {
      const ps = paramsOf(f);
      const i = ps.findIndex((p) => p.names.some((v) => v.name === n));
      if (i >= 0) {
        owner = f;
        bound = true;
        const p = ps[i].names.find((v) => v.name === n);
        r = parameter(T, C, f, i, [...p.path, ...path], at);
        if (!r) r = later(T, C, n, f, path, null);
        break;
      }
    }
    if (!f) break;
  }
  if (!bound) {
    if (n === "Astro") {
      const s = sent(path, T.kind);
      return s ? { M, at, hops: 0 } : null;
    }
    const t = taken(x, M).get(n);
    const e = t?.file && t.name !== "*" ? exported(x, t.file, t.name) : null;
    // (only a text put together there from a request could matter: a constant of another file is not one)
    return e?.decl?.from >= 0 && path.length === 0 && T.deep < 8 ? ev(T, { M: e.M, fn: null, env: null }, e.decl.from, exprEnd(e.M, skip(e.M.bare, e.decl.from)), path) : null;
  }
  if (!r) return null;
  if (T.kind !== "url" && known(M, C.fn, names, at)) return null;
  if (guarded(x, M, C.fn, names, T.kind) || (owner && owner !== C.fn && guarded(x, M, owner, names, T.kind))) return null;
  return r;
}

/** What is put into a name after it was made: `q += ...`, `sort = ...`, `parts.push(...)`, `opts.sort = ...`. */
function later(T, C, n, f, path, d) {
  const { M } = C;
  const a = f ? f.at : 0;
  const b = f ? endOf(f) : Math.min(M.bare.length, 200_000);
  if (b - a > 200_000) return null;
  const key = `${n}\n${a}`;
  M.later ??= new Map();
  if (!M.later.has(key)) {
    const list = [];
    const re = new RegExp(`(?<![\\w$.])${esc(n)}(?:\\.([A-Za-z_$][\\w$]*))?\\s*(?:((?:\\+|\\?\\?|\\|\\|)?=)(?![=>])|(\\())`, "g");
    re.lastIndex = a;
    for (let m = re.exec(M.bare); m && m.index < b && list.length < 40; m = re.exec(M.bare)) list.push({ at: m.index, end: m.index + m[0].length, p: m[1], set: m[2], call: !!m[3] });
    M.later.set(key, list);
  }
  return first(M.later.get(key), (m) => {
    if (d && m.at === d.at) return null;
    const E = { ...C, fn: fnAt(M, m.at) };
    if (m.set) {
      const s = skip(M.bare, m.end);
      if (!m.p) {
        const r = ev(T, E, s, exprEnd(M, s), path);
        // `query += " AND name = '" + name + "'"`: the start of the text is where the name was made
        return r && d?.from >= 0 ? { ...r, text: `${M.code.slice(d.from, Math.min(exprEnd(M, skip(M.bare, d.from)), d.from + 400))}\n${r.text ?? ""}`, paste: r.paste ?? (m.set === "+=" ? { M, at: s, key: `${M.file}:${region(M, E.fn).key}` } : undefined) } : r;
      }
      return path[0] === m.p || path[0] === "*" ? ev(T, E, s, exprEnd(M, s), path.slice(1)) : null;
    }
    if (!m.call || !/^(?:push|unshift|add|append)$/.test(m.p ?? "") || !(path[0] === "*" || /^#/.test(path[0] ?? ""))) return null;
    const po = m.end - 1;
    return M.close[po] > po ? first(split(M, po + 1, M.close[po]), ([s, e]) => ev(T, E, s, e, path.slice(1))) : null;
  });
}

/** `this.table`: what the class was made with, or what a method of it puts there (`this.parts.push(text)`). */
function field(T, C, path) {
  const { M } = C;
  const h = inClass(C.fn);
  if (!h || !plain(path[0])) return null;
  const make = M.fns.find((f) => f.name === "constructor" && holder(f)?.u === h.u);
  const i = make ? paramsOf(make).findIndex((p) => p.field && p.whole === path[0]) : -1;
  if (i >= 0) return parameter(T, { M, fn: make, env: null }, make, i, path.slice(1), make.po);
  const end = M.close[h.u];
  if (end - h.u > 200_000) return null;
  M.fields ??= new Map();
  const key = `${h.u}\n${path[0]}`;
  if (!M.fields.has(key)) M.fields.set(key, [...M.bare.slice(h.u, end).matchAll(new RegExp(`\\bthis\\.#?${esc(path[0])}\\s{0,20}(?:((?:\\+|\\?\\?|\\|\\|)?=)(?![=>])|\\.(?:push|unshift|add)\\s?(\\())`, "g"))].slice(0, 20).map((m) => ({ at: h.u + m.index, end: h.u + m.index + m[0].length, set: !!m[1] })));
  return first(M.fields.get(key), (m) => {
    const E = { M, fn: fnAt(M, m.at), env: null };
    if (!E.fn || E.fn === C.fn) return null;
    const s = skip(M.bare, m.end);
    if (m.set) return ev(T, E, s, exprEnd(M, s), path.slice(1));
    return (path[1] === "*" || /^#/.test(path[1] ?? "")) && M.close[m.end - 1] > m.end ? first(split(M, m.end, M.close[m.end - 1]), ([a, b]) => ev(T, E, a, b, path.slice(2))) : null;
  });
}

const LISTED = /\.(map|flatMap|forEach|filter|some|every|find|findIndex|reduce|then)$/;
function parameter(T, C, fn, i, path, at) {
  const { x } = T;
  const { M } = fn;
  const p = paramsOf(fn)[i];
  if (C.env?.fn === fn) {
    const { args, C: from } = C.env;
    const arg = args[i];
    if (!arg || args.slice(0, i + 1).some(([a]) => from.M.bare.startsWith("...", a))) return null;
    return typed(x, M, p.type, path) === "safe" ? null : ev(T, from, arg[0], arg[1], [...C.env.pre, ...path]);
  }
  const on = fn.inline && !fn.name ? LISTED.exec(fn.inline.callee)?.[1] : null;
  if (on) {
    if (i !== (on === "reduce" ? 1 : 0)) return null;
    const dot = skipBack(M.bare, M.bare.lastIndexOf(".", fn.inline.open));
    const end = M.bare[dot - 1] === "?" ? dot - 1 : dot;
    return ev(T, { ...C, fn: fn.parent }, chainStart(M, end), end, on === "then" ? path : ["*", ...path]);
  }
  // a job that a worker takes from a queue: what was put in it, wherever that is
  if (i === 0 && path[0] === "data" && fn.inline && /^(?:Worker|new Worker)$|\.process$/.test(fn.inline.callee) && T.hops < MAX.hops) return queued(T, path.slice(1));
  const kindOf = typed(x, M, p.type, path);
  const s = role(x, fn, i, path, T.kind);
  if (s) {
    if (kindOf === "safe" && !s.http) return null;
    return guarded(x, M, fn, [s.field ?? ""], T.kind) || atTheDoor(x, fn, s, T.kind) ? null : { M, at, hops: 0 };
  }
  if (kindOf === "safe" || (fn.inline && !fn.name) || T.hops >= MAX.hops) return null;
  T.hops++;
  const cast = kindOf?.narrow && new RegExp(`\\bas\\s+(?:${esc(kindOf.narrow)}\\b|keyof\\b|["'(]|any\\b|never\\b|unknown\\b)`);
  const r = first(sites(x, fn), ({ C: from, args }) => {
    const arg = args[i];
    if (!arg || args.slice(0, i + 1).some(([a]) => from.M.bare.startsWith("...", a))) return null;
    if (cast) {
      // a few fixed words by its type: only a cast lets something else in
      const g = region(from.M, from.fn);
      if (!cast.test(from.M.code.slice(g.a, g.b))) return null;
    }
    const v = ev(T, from, arg[0], arg[1], path);
    return v && { ...v, hops: v.hops + 1 };
  });
  T.hops--;
  return r;
}

/** What the app puts in a queue: `imports.add("fetch", { feedUrl: req.body.feedUrl })`. */
function queued(T, path) {
  const { x } = T;
  x.jobs ??= x.files.filter((p) => /\bbull(?:mq)?\b|[qQ]ueue/.test(x.repo.code.files.get(p) ?? "") && /\.add\s*\(/.test(x.repo.code.files.get(p))).slice(0, 60);
  T.hops++;
  const r = first(x.jobs, (p) => {
    const M = model(x, p);
    if (!M || M.client || !path.length) return null;
    return first([...M.bare.matchAll(/\.\s*add\s*\(/g)].slice(0, 40), (m) => {
      const po = m.index + m[0].length - 1;
      const args = M.close[po] > po ? split(M, po + 1, M.close[po]) : [];
      // the name comes first in bullmq, and may be left out in bull
      const arg = args[1] && !/^\{\s*(?:delay|attempts|repeat|removeOn|jobId|priority|backoff)/.test(M.bare.slice(...args[1])) ? args[1] : args[0];
      return arg ? ev(T, { M, fn: fnAt(M, m.index), env: null }, arg[0], arg[1], path) : null;
    });
  });
  T.hops--;
  return r && { ...r, hops: r.hops + 1 };
}

/** What a function of the app gives back when it is called with these arguments. */
function result(T, C, fn, args, path, pre = []) {
  if (T.inside > 4) return null;
  fn.returns ??= returnsOf(fn);
  T.inside++;
  const D = { M: fn.M, fn, env: { id: `${C.M.file}:${args[0]?.[0] ?? fn.at}:${C.env?.id ?? ""}`, fn, args, C, pre } };
  const r = first(fn.returns, ([a, b]) => ev(T, D, a, b, path));
  T.inside--;
  return r;
}
function returnsOf(fn) {
  const { M } = fn;
  if (fn.expr) return [[fn.bs, endOf(fn)]];
  const out = [];
  for (const m of M.bare.slice(fn.bs, endOf(fn)).matchAll(/(?<![\w$.])return\b(?!\s*[;}])/g)) {
    const i = fn.bs + m.index + 6;
    if (out.length < 20 && fnAt(M, i) === fn) out.push([i, exprEnd(M, skip(M.bare, i))]);
  }
  return out;
}

const PATHS = /^(?:node:)?path(?:\/posix|\/win32)?$/;
function asked(T, C, section, path, at) {
  const { M } = C;
  if (M.client || !/(?:^|\/)(?:server|api|routes|middleware)\//.test(M.file)) return null;
  const f = last(path);
  return guarded(T.x, M, C.fn, [section, f ?? ""], T.kind) ? null : { M, at, hops: 0 };
}

/** A call by a name alone: `String(x)`, `getQuery(event)`, `buildOrder(sort)`. */
function byName(T, C, ch, n, args, path) {
  const { M } = C;
  const { x } = T;
  const own = called(x, C, [n]);
  if (own) return result(T, C, own, args, path) ?? (selects(M, args) ? seen(T, C, ch, ch.b, path) : null);
  const one = args[0];
  if (!one) return null;
  const go = (p) => ev(T, C, one[0], one[1], p);
  if (/^(?:String|decodeURIComponent|decodeURI|unescape|atob|structuredClone|Object|toRaw|unref|toValue|use)$/.test(n)) return go(path);
  const spec = taken(x, M).get(n)?.spec ?? "";
  if (PATHS.test(spec)) return /^(?:join|resolve|normalize)$/.test(n) ? joined(T, C, args) : null;
  if (/^(?:fileURLToPath|pathToFileURL)$/.test(n)) return go(path);
  if (/^(?:getQuery|readBody|readFormData|readRawBody|getRouterParams|readMultipartFormData)$/.test(n)) return asked(T, C, n === "getQuery" ? "query" : n === "getRouterParams" ? "params" : "body", path, ch.a);
  if (n === "getRouterParam") return args[1] ? asked(T, C, "params", [literal(M, ...args[1]) ?? "*"], ch.a) : null;
  if (/^(?:readValidatedBody|getValidatedQuery|getValidatedRouterParams)$/.test(n) && args[1]) {
    const [a, b] = args[1];
    // `schema.parse`, or `(body) => schema.safeParse(body)`
    const m = /(?:=>\s*)?([\w$.]+)\.(safeP|p)arse(?:Async)?\b/.exec(M.bare.slice(a, b));
    if (!m) return null;
    const s = a + m.index + m[0].indexOf(m[1]);
    const rest = m[2] === "safeP" ? path.slice(path[0] === "data" ? 1 : 0) : path;
    return fieldOf(x, M, s, s + m[1].length, last(rest), T.kind) === "open" ? asked(T, C, "body", rest, ch.a) : null;
  }
  return seen(T, C, ch, ch.b, path);
}
const joined = (T, C, args) => (T.start ? null : pasted(T, C, args[0]?.[0] ?? 0, args.flatMap(([a, b], i) => [...(i ? [{ lit: "/" }] : []), part(C.M, a, b)])));
const WORDS = /(?:notes?|comments?|name|title|description|message|body|text|bio|subject|content|caption|review|reason|about|label|summary|headline|question|answer|feedback|address|city|company|website)$/i;
/** The app's own `query("SELECT ...", [id])`: what comes back was in the database, whatever it does inside. */
const selects = (M, args) => !!args[0] && /^\s*["'`]\s*(?:SELECT|select|WITH|with)\s/.test(M.code.slice(args[0][0], args[0][0] + 200));
/** What was read from the database, an address or somebody's text: which column, for the search of who can save it. */
function seen(T, C, ch, end, path) {
  const p = last(path);
  if (!p || !(T.kind === "url" ? ADDRESS : T.kind === "html" ? WORDS : /$^/).test(p) || !FROM_DB.test(C.M.code.slice(ch.a, Math.min(end, ch.a + 1500)))) return null;
  const text = C.M.code.slice(ch.a, Math.min(Math.max(end, ch.b), ch.a + 1500));
  // (what comes along from a second table could be a column of either)
  const table = path.filter((v) => plain(v) && !/^(?:rows|data|results?|recordset|items|docs)$/.test(v)).length > 1 || /join\b|\b(?:include|with)\s*:/i.test(text) ? null : tableOf(text, 0);
  return { stored: p, table, M: C.M, at: ch.a, hops: 0 };
}
const TABLE = /\b(?:[\w$]{0,30}[pP]risma|db|tx|trx)\s{0,4}\.\s{0,20}(?!select|insert|update|delete|from|query|collection)(\w{2,60})\s{0,4}\.\s{0,4}(?:find|create|update|upsert)|\.\s{0,4}(?:from|into|insert|update|insertInto|updateTable|selectFrom|collection|table)\(\s{0,20}["'`]?(\w{2,60})["'`]?\s{0,4}\)|\b(?:FROM|from|INTO|into|UPDATE|update)\s{1,20}["`]?(?:\w{1,40}\.)?(\w{2,60})|\b(?:knex|db|trx)\(\s{0,4}["'`](\w{2,60})["'`]\s{0,4}\)|\b([a-z]\w{1,40}?)(?:Repo|Repository|Model)\.\w|\b([A-Z]\w{1,60})\.(?:find|create|update|insert)/g;
/** The table a piece of code reads or writes, when it says so: "webhook" for prisma.webhook, FROM webhooks, webhookRepo. */
function tableOf(text, which = -1) {
  const m = [...text.matchAll(TABLE)].at(which);
  return m ? m.slice(1).find(Boolean).toLowerCase().replace(/_/g, "").replace(/ies$/, "y").replace(/s$/, "") : null;
}

/** Whether a name is a parameter or a value of the functions around: `const { path } = await params`. */
const bound = (C, n) => {
  for (let f = C.fn; f; f = f.parent) if (paramsOf(f).some((p) => p.names.some((v) => v.name === n)) || C.M.decls.get(n)?.some((d) => fnAt(C.M, d.at) === f)) return true;
  return false;
};
function method(T, C, ch, k, m, args, path) {
  const { M } = C;
  const { x } = T;
  const on = (p) => steps(T, C, ch, k - 2, p);
  const go = (i, p) => (args[i] ? ev(T, C, args[i][0], args[i][1], p) : null);
  const base = k === 2 && ch.root.t === "name" ? ch.root.name : null;
  if (base === "Object") {
    if (m === "keys" || m === "getOwnPropertyNames") return go(0, ["<key>"]);
    if (m === "entries") return path[1] === "#0" ? go(0, ["<key>"]) : path[1] === "#1" ? go(0, ["*", ...path.slice(2)]) : null;
    if (m === "values") return go(0, path.length ? path : ["*"]);
    if (m === "assign") return first(args, ([a, b]) => ev(T, C, a, b, path));
    return m === "fromEntries" || m === "freeze" ? go(0, path) : null;
  }
  if (base === "JSON") return m === "parse" ? go(0, []) : T.kind === "shell" ? go(0, path) ?? go(0, ["*"]) : null;
  if (base === "Array") return (m === "from" || m === "of") && args.length === 1 ? go(0, path) : null;
  if (base === "Promise") return /^(?:all|resolve)$/.test(m) ? go(0, path) : null;
  if (base === "Buffer") return m === "from" ? go(0, []) : null;
  if (base && /^(?:Math|Number|Date|String|crypto|console)$/.test(base)) return null;
  const spec = base ? taken(x, M).get(base)?.spec ?? "" : "";
  if (PATHS.test(spec) || (ch.root.name === "path" && !spec && /^(?:join|resolve|normalize|basename|extname|dirname)$/.test(m) && !bound(C, "path"))) return /^(?:join|resolve|normalize)$/.test(m) ? joined(T, C, args) : null;
  if (/^(?:node:)?(?:querystring|qs)$/.test(spec)) return m === "parse" ? go(0, []) : null;
  if (/^(?:node:)?url$/.test(spec)) return m === "parse" && path[0] === "query" ? go(0, ["<search>", ...path.slice(1)]) : null;
  if (/^(?:safeP|p)arse(?:Async)?$|^(?:validate(?:Async|Sync)?|cast)$/.test(m) && args.length) {
    // valibot gives the schema first: v.parse(schema, value)
    const two = spec === "valibot" && args.length > 1;
    const s = two ? args[0] : [ch.a, k === 2 ? ch.root.at + (ch.root.name?.length ?? 0) : upTo(M, ch, k)];
    const rest = /^safe/.test(m) ? path.slice(/^(?:data|output)$/.test(path[0] ?? "") ? 1 : 0) : m === "validate" && path[0] === "value" ? path.slice(1) : path;
    if (rest[0] === "<key>") return /\b(?:passthrough|loose|looseObject|catchall)\b/.test(M.code.slice(...s)) ? go(two ? 1 : 0, rest) : null;
    return fieldOf(x, M, s[0], s[1], last(rest), T.kind) === "open" ? go(two ? 1 : 0, rest) : null;
  }
  const words = ch.steps.slice(0, k - 1).every((s) => s.p) && ch.root.t === "name" ? [ch.root.name, ...ch.steps.slice(0, k - 1).map((s) => s.p)] : null;
  const own = words && !REQ_NAME.test(words[0]) ? called(x, C, words) : null;
  if (own) return result(T, C, own, args, path) ?? (selects(M, args) ? seen(T, C, ch, ch.steps[k - 1].po, path) : null);
  const lit = args[0] ? literal(M, ...args[0]) : null;
  if (FOLD.test(m)) {
    const r = on([`${m}()`, ...(lit === null ? [] : [lit]), ...path]);
    if (r) return r;
  }
  if (m === "get" || m === "getAll") return on([lit ?? "*", ...path]) ?? seen(T, C, ch, ch.steps[k - 1].po, path);
  if (m === "join") return on(path.length ? path : ["*"]) ?? null;
  if (m === "split") return on(path.slice(1));
  if (m === "at" || m === "pop" || m === "shift") return on(["*", ...path]) ?? on(path) ?? seen(T, C, ch, ch.steps[k - 1].po, path);
  if (m === "concat") return first([null, ...args], (g) => (g ? ev(T, C, g[0], g[1], path) : on(path)));
  if (m === "replace" || m === "replaceAll") return keeps(T.kind, args[0] ? M.code.slice(...args[0]) : "") ? on(path) : null;
  if (PASS.test(m)) return on(path);
  if (m === "filter") return /^\s*(?:Boolean|\(?\s*([\w$]+)\s*\)?\s*=>\s*(?:!!\s*)?\1(?:\.trim\(\)|\.length(?:\s*>\s*0)?)?)\s*$/.test(args[0] ? M.code.slice(...args[0]) : "") ? on(path) : null;
  if (m === "map" || m === "flatMap" || m === "then") {
    const fn = args[0] && M.fns.find((f) => f.at === args[0][0]);
    if (!fn) {
      // `rows.map(toRow)`: the app's own function, given each element
      const by = args[0] ? M.code.slice(...args[0]) : "";
      if (/^(?:String|decodeURIComponent|decodeURI)$/.test(by)) return on(path);
      const own = plain(by) ? called(x, C, [by]) : null;
      return own ? result(T, C, own, [[ch.a, upTo(M, ch, k)]], m === "then" ? path : path.slice(1), m === "then" ? [] : ["*"]) : null;
    }
    fn.returns ??= returnsOf(fn);
    return first(fn.returns, ([a, b]) => ev(T, { ...C, fn }, a, b, m === "then" ? path : path.slice(1)));
  }
  return seen(T, C, ch, ch.steps[k - 1].po, path);
}
/** Where the part of a chain before its step `k - 1` (the method's name) ends. */
const upTo = (M, ch, k) => skipBack(M.bare, M.bare.lastIndexOf(".", ch.steps[k - 1].po));
/** Whether a replace leaves what an attack needs: only one that takes the marks of it out is a check. */
function keeps(kind, what) {
  if (/\[\^|\\W|\\D/.test(what)) return false;
  if (kind === "url") return true;
  if (kind === "file") return !/\.\.|\\\.|\\\/|\/["'`]$/.test(what) || /^\/\^/.test(what);
  return !/['"`<>&;]./.test(what.slice(1)) || /^["'`][\w :/.-]*["'`]$/.test(what);
}

// ------------------------------------------------------------------------------------------------ the calls that must not get it

const SQL_START = /^\s*(?:\(\s*)?(?:SELECT\s[^;]{0,1500}?\bFROM\b|select\s[^;]{0,1500}?\bfrom\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|insert\s+into\b|UPDATE\s+[\w"`.$ {}]{1,80}\s+SET\b|update\s+[\w"`.$ {}]{1,80}\s+set\b|DELETE\s+FROM\b|delete\s+from\b|WITH\s+\w+\s+AS\b|with\s+\w+\s+as\b|(?:ALTER|DROP|CREATE|TRUNCATE)\s+(?:TABLE|DATABASE|INDEX|VIEW|SCHEMA)\b)/;
const SQLISH = /\b(?:SELECT\s[^;]{0,1500}?\bFROM|select\s[^;]{0,1500}?\bfrom|INSERT\s+INTO|insert\s+into|UPDATE\s+\S{1,80}\s+SET|update\s+\S{1,80}\s+set|DELETE\s+FROM|delete\s+from|ORDER\s+BY|order\s+by|(?:ALTER|DROP|CREATE|TRUNCATE)\s+(?:TABLE|DATABASE|INDEX|VIEW|SCHEMA))\b/;
const TAGS = /<\/?(?:html|body|head|title|div|p|h[1-6]|span|a|ul|ol|li|td|th|tr|table|form|input|script|style|strong|em|b|i|br|button|section|main|header|footer|pre|code|img|label|svg)\b/i;
const HTTP = /(?<![\w$.])(?:(?:\$?fetch|ofetch|axios|got|ky|needle|superagent|nodeFetch|fetchFn)(?:\.(?:get|post|put|patch|delete|head|request|stream|raw|native))?|(?:https?|undici)\.(?:get|request|fetch))\s*(?:<[^()=;<>]{0,120}(?:<[^()<>;]{0,60}>[^()<>;]{0,40})?>)?\s*\(|(?<![\w$])(?:page|tab|browserPage)\.goto\s*\(/g;
const FILES = /(?<![\w$])(?:(fs|fsp|fsPromises|promises|fse|Deno|res|response|Bun)\s*\.\s*)?(?:promises\s*\.\s*)?(readFile|readFileSync|createReadStream|unlink|unlinkSync|writeFile|writeFileSync|createWriteStream|appendFile|appendFileSync|rm|rmSync|copyFile|copyFileSync|rename|renameSync|readdir|readdirSync|sendFile|download|readTextFile|readTextFileSync|remove|outputFile|readJson|file)\s*\(/g;
const RAW = /\.\s*(\$queryRawUnsafe|\$executeRawUnsafe|unsafe|raw|whereRaw|andWhereRaw|orWhereRaw|orderByRaw|havingRaw|groupByRaw|joinRaw|selectRaw|fromRaw|literal)\s*(?:<[^()=;<>]{0,120}(?:<[^()<>;]{0,60}>[^()<>;]{0,40})?>)?\s*\(/g;
const RUNS = /(?<![\w$])(?:query|execute|prepare|exec|all|get|run|each|many|one|any|none|oneOrNone|manyOrNone|queryRaw|queryRow|queryRows|queryOne|queryAll|executeSql|batch|sql|raw|q|dbQuery|runQuery|fetchAll|fetchOne)\s*(?:<[^()=;<>]{0,120}(?:<[^()<>;]{0,60}>[^()<>;]{0,40})?>)?\s*\(/g;
const BUILDS = /\.\s*(?:where|andWhere|orWhere|orderBy|addOrderBy|having|groupBy|addSelect|select)\s*\(/g;
const CODE = /(?<![\w$.])(?:ejs\.(?:render|compile)|[hH]andlebars\.(?:compile|precompile)|hbs\.(?:compile|handlebars\.compile)|pug\.(?:render|compile)|nunjucks\.(?:renderString|compile)|(?:_|lodash)\.template|doT\.(?:template|compile)|eta\.renderString|[eE]ta\.render|vm\.(?:runInNewContext|runInThisContext|runInContext|compileFunction)|eval)\s*\(|\bnew\s+(?:Function|AsyncFunction|vm\.Script)\s*\(/g;
const SENDS = /(?<![\w$])(?:(?:res|response|reply)(?:\s*\.\s*(?:status|type|code|set|header|setHeader|contentType)\s*\([^()\n]{0,120}\))*\s*\.\s*(send|end|write)|(?:c|ctx)\s*\.\s*(html))\s*\(|\bnew\s+(?:Next)?(Response)\s*\(/g;
const MAYBE = /\b(?:SELECT|select|INSERT|insert|UPDATE|update|DELETE|delete|ALTER|DROP|TRUNCATE)\s|Raw\w*\s*[(<]|\.\s*(?:unsafe|raw|literal)\s*[(<]|child_process|execa|shelljs|\bfetch\s*[(<]|axios|\bgot\b|\bky\b|needle|superagent|undici|https?\.(?:get|request)|\.goto\(|readFile|ReadStream|WriteStream|sendFile|\.download\(|unlink|writeFile|appendFile|\brm(?:Sync)?\(|readdir|\.(?:send|end|html)\s*\(|Response\s*\(|\.(?:compile|template|renderString|render)\s*\(|\beval\s*\(|new\s+Function|\bvm\.|createQueryBuilder/;

/** The names in a file that run a line of text in a shell: child_process's exec, promisified, or taken from another file. */
function shells(x, M) {
  if (M.shells) return M.shells;
  const out = (M.shells = { exec: new Set(), start: new Set(), space: new Set(), own: new Set() });
  for (const [as, t] of taken(x, M)) {
    if (/^(?:node:)?child_process$/.test(t.spec)) {
      if (t.name === "*" || t.name === "default") out.space.add(as);
      else if (/^exec(?:Sync)?$/.test(t.name)) out.exec.add(as);
      else if (/^(?:spawn|spawnSync|execFile|execFileSync)$/.test(t.name)) out.start.add(as);
    } else if (t.spec === "execa") (/^execaCommand(?:Sync)?$/.test(t.name) ? out.exec : out.start).add(as);
    else if (t.spec === "shelljs") (t.name === "exec" ? out.exec : out.space).add(as);
    else if (t.file && t.name !== "*" && x.wrapped.has(t.file) && t.file !== M.file) {
      const N = model(x, t.file);
      if (N && shells(x, N).exec.has(t.name)) out.exec.add(as);
    }
  }
  // `const run = promisify(exec)`, and a class's own `private run = promisify(exec)`
  if (out.exec.size || out.space.size) {
    for (const m of M.bare.matchAll(/(?<![\w$])([\w$]+)\s*=\s*(?:[\w$]{1,40}\.)?promisify\s*\(\s*(?:([\w$]+)\s*\.\s*)?([\w$]+)\s*\)/g)) if (m[2] ? out.space.has(m[2]) && m[3] === "exec" : out.exec.has(m[3])) (/\b(?:const|let|var)\s+$/.test(M.bare.slice(Math.max(0, m.index - 12), m.index)) ? out.exec : out.own).add(m[1]);
  }
  for (const m of M.code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:[\w$]{1,40}\.)?promisify\s*\(\s*require\s*\(\s*["'](?:node:)?child_process["']\s*\)\s*\.\s*exec\s*\)/g)) out.exec.add(m[1]);
  return out;
}

/** Every hole of these kinds in the source files: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const files = [...repo.code.files.keys()].filter((p) => FILE.test(p) && !tooling(p));
  const x = { repo, files, models: new Map(), typesAt: new Map(), passesOn: new Map(), all: 0, memo: { sql: new Map(), shell: new Map(), url: new Map(), file: new Map(), html: new Map(), code: new Map() } };
  x.auto = repo.paths.some((p) => /(?:^|\/)(?:nuxt|nitro)\.config\.[cm]?[jt]s$/.test(p));
  x.utils = x.auto ? files.filter((p) => /(?:^|\/)server\/utils\//.test(p)) : [];
  const saved = [];
  // (a shell's exec can go by the app's own name for it: `export const sh = promisify(exec)`)
  x.wrapped = new Set(files.filter((p) => (repo.code.files.get(p) ?? "").includes("child_process")));
  for (const file of files) {
    if (/\.(?:vue|svelte)$/i.test(file) || !(MAYBE.test(repo.code.files.get(file) ?? "") || (x.wrapped.size && importsOf(repo.code, file).some((p) => x.wrapped.has(p))))) continue;
    const M = CLIENT.test(repo.code.files.get(file)) ? null : model(x, file);
    if (M) sinks(x, add, M, saved);
  }
  for (const s of saved.slice(0, 20)) {
    const by = savedBy(x, s);
    if (by) add(s.kind === "url" ? "fetch-saved" : "html-saved", place(s.M.file, s.M.text, s.at, by.M === s.M ? {} : { from: `${by.M.file}:${lineOf(by.M.text, by.at)}` }));
  }
  return found;
}

function sinks(x, add, M, saved) {
  const { bare, code, close } = M;
  /** Follows what a call is given, and names the place when it is the visitor's own. */
  const look = (id, kind, at, a, b, o = {}) => {
    const fn = fnAt(M, at);
    const T = { x, kind, start: kind === "url", steps: 0, deep: 0, hops: 0, inside: 0 };
    const r = ev(T, { M, fn, env: null }, a, b, o.path ?? []);
    if (!r) return;
    if (r.stored) {
      if (kind === "html" && !TAGS.test(r.text ?? "")) return;
      // (where the text is put together is the line to mend, not where the page is sent)
      const [N, i] = kind === "html" && r.met ? [r.met.M, r.met.at] : [M, at];
      if (!guarded(x, M, fn, [r.stored], kind) && !guarded(x, r.M, fnAt(r.M, r.at), [r.stored], kind)) saved.push({ M: N, at: skip(N.bare, i), prop: r.stored, table: r.table, kind });
      return;
    }
    if (kind === "sql" && !o.sure && !SQLISH.test(`${code.slice(a, Math.min(b, a + 3000))}\n${r.text ?? ""}`)) return;
    if (kind === "html" && !TAGS.test(r.text ?? "")) return;
    if (AROUND[kind] && guarded(x, M, fn, [], kind)) return;
    // the line to mend: where the words are pasted in, when that is not where the call is
    const here = `${M.file}:${region(M, fn).key}`;
    const pasted = kind === "html" ? r.met : r.paste && (kind === "sql" || (kind === "shell" && r.paste.key !== here)) ? r.paste : null;
    const [N, i] = pasted ? [pasted.M, skip(pasted.M.bare, pasted.at)] : [M, at];
    if (tooling(N.file)) return;
    add(id, place(N.file, N.text, i, r.M.file === N.file ? {} : { from: `${r.M.file}:${lineOf(r.M.text, r.at)}` }));
  };
  const calls = (re, f) => {
    let n = 0;
    for (const m of bare.matchAll(re)) {
      if (n++ > MAX.calls) return;
      const po = m.index + m[0].length - 1;
      if (close[po] > po) f(m, po, split(M, po + 1, close[po]));
    }
  };
  // SQL: a text that is a query, wherever it goes; then what the calls that take one are given
  if (SQLISH.test(code) || /Raw\w*\s*[(<]|\.\s*(?:unsafe|raw|literal)\s*[(<]|createQueryBuilder/.test(code)) {
    let n = 0;
    for (const m of code.matchAll(/(?<![\w$)\]>])`(?=\s*\(?\s*[A-Za-z]{4,8}\s)|(?<=[\s(=,:+?&|])["'](?=\s*(?:SELECT|INSERT|UPDATE|DELETE|select|insert|update|delete)\s)/g)) {
      if (n++ > MAX.calls) break;
      const at = m.index;
      if (bare[at] !== m[0]) continue;
      if (m[0] === "`") {
        if (close[at] > at && /(?:^|[^\w$])(?:return|await|=>|[=(,:[?|&+])\s*$/.test(bare.slice(Math.max(0, at - 24), at)) && bare.slice(at, close[at]).includes("${") && SQL_START.test(code.slice(at + 1, Math.min(close[at], at + 2500)))) look("sql-passed", "sql", at, at, close[at] + 1, { sure: true });
      } else {
        const b = exprEnd(M, at);
        if (/["'`]\s*\+/.test(code.slice(at, b)) && SQL_START.test(code.slice(at + 1, Math.min(b, at + 2500)))) look("sql-passed", "sql", at, at, b, { sure: true });
      }
    }
    calls(RAW, (m, po, args) => {
      const on = wordBefore(bare, m.index).word;
      if (!args.length || (m[1] === "raw" && !/(?:sql|prisma|knex|db|trx|conn\w*|sequelize|client|pool|database|em|kysely|manager|qb|query\w*)$/i.test(on)) || (m[1] === "literal" && !/sequelize|sql/i.test(on))) return;
      if (m[1] === "unsafe" && !/(?:sql|db|pg|postgres|client|conn\w*|tx|trx)$/i.test(on)) return;
      look("sql-passed", "sql", m.index + 1, ...args[0], { sure: true });
    });
    calls(RUNS, (m, po, args) => {
      if (!args.length) return;
      const [a, b] = args[0];
      if (bare[a] === "{") {
        const p = /[{,]\s*(text|sql|query)\s*[:,}]/.exec(bare.slice(a, Math.min(b, a + 3000)));
        if (p && SQLISH.test(code)) look("sql-passed", "sql", m.index, a, b, { path: [p[1]] });
      } else if (/[A-Za-z_$(`"']/.test(bare[a])) look("sql-passed", "sql", m.index, a, b);
    });
    if (/createQueryBuilder|getRepository|InjectRepository/.test(code)) {
      calls(BUILDS, (m, po, args) => {
        const t = args.length ? bare.slice(...args[0]) : "";
        if (/^[`"']/.test(t) && (t.includes("${") || /["'`]\s*\+/.test(t))) look("sql-passed", "sql", m.index + 1, ...args[0], { sure: true });
      });
    }
  }
  const sh = shells(x, M);
  if (sh.exec.size || sh.start.size || sh.space.size || /\bBun\.spawn/.test(code)) {
    calls(/(?<![\w$.])(?:([\w$]+)\s*\.\s*)?([\w$]+)\s*\(/g, (m, po, args) => {
      if (!args.length) return;
      const text = (m[1] === "this" ? sh.own.has(m[2]) : m[1] ? sh.space.has(m[1]) && /^exec(?:Sync)?$|^command(?:Sync)?$/.test(m[2]) : sh.exec.has(m[2])) || (sh.start.has(m[1]) && /^command(?:Sync)?$/.test(m[2]));
      if (text) return look("command-passed", "shell", m.index, ...args[0]);
      const start = m[1] ? (sh.space.has(m[1]) && /^(?:spawn|spawnSync|execFile|execFileSync)$/.test(m[2])) || (m[1] === "Bun" && /^spawn(?:Sync)?$/.test(m[2])) : sh.start.has(m[2]);
      if (!start) return;
      const all = code.slice(po, close[po]);
      const list = args.find(([a]) => bare[a] === "[");
      if (/\bshell\s*:\s*(?:true|["'`])/.test(all)) for (const [a, b] of [args[0], ...(list && list !== args[0] ? split(M, list[0] + 1, list[1] - 1) : [])]) look("command-passed", "shell", m.index, a, b);
      // `spawn("sh", ["-c", line])`
      else if (list && /["'`](?:\/bin\/|\/usr\/bin\/)?(?:sh|bash|zsh|cmd(?:\.exe)?|powershell)["'`][^\]]{0,60}["'`](?:-\w*c|\/c|-Command)["'`]/.test(all)) for (const [a, b] of split(M, list[0] + 1, list[1] - 1)) look("command-passed", "shell", m.index, a, b);
    });
  }
  calls(HTTP, (m, po, args) => {
    if (!args.length) return;
    const [a, b] = args[0];
    if (bare[a] !== "{") return look("fetch-passed", "url", m.index, a, b);
    if (!/\bbaseURL\b/.test(bare.slice(a, b))) look("fetch-passed", "url", m.index, a, b, { path: ["url"] });
  });
  if (/undici|["']request["']|request-promise/.test(code)) calls(/(?<![\w$.])(?:request|rp)\s*\(/g, (m, po, args) => ["undici", "request", "request-promise", "request-promise-native"].includes(taken(x, M).get(wordBefore(bare, po).word)?.spec) && args.length && look("fetch-passed", "url", m.index, ...args[0], bare[args[0][0]] === "{" ? { path: ["url"] } : {}));
  calls(FILES, (m, po, args) => {
    if (!args.length) return;
    const [, on, f] = m;
    if (/^(?:sendFile|download)$/.test(f) ? !/^res/.test(on ?? "") : on ? /^res/.test(on) || (f === "file" && on !== "Bun") : f === "file" || !/^(?:node:)?fs(?:\/promises)?$|^fs-extra$/.test(taken(x, M).get(f)?.spec ?? "")) return;
    if (bare[m.index - 1] === ".") return;
    if (/\broot\s*[:,}]/.test(bare.slice(args[0][1], close[po]))) return;
    look("file-passed", "file", m.index, ...args[0]);
  });
  calls(CODE, (m, po, args) => {
    if (/Function/.test(m[0])) return args.forEach(([a, b]) => look("code-passed", "code", m.index, a, b));
    if (args.length) look("code-passed", "code", m.index, ...args[0]);
  });
  calls(SENDS, (m, po, args) => {
    if (!args.length) return;
    const all = code.slice(m.index, close[po]);
    const g = region(M, fnAt(M, m.index));
    const near = code.slice(g.a, g.b);
    if (m[3] ? !/text\/html/i.test(all) : /text\/plain|text\/csv|application\/(?!x-www)|image\/|\.type\(\s*["'`](?!html|text\/html)/i.test(m[2] ? all : near)) return;
    look("html-passed", "html", m.index, ...args[0]);
  });
}

/** Who can save what is read later: a write of that column with what a visitor sent. */
function savedBy(x, s) {
  const camel = s.prop.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
  const snake = s.prop.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  const names = new RegExp(`(?<![\\w$.])(?:${[...new Set([s.prop, camel, snake])].map(esc).join("|")})(?![\\w$])`, "g");
  // (the same name of a column in another table is another thing)
  const other = (text) => {
    const w = s.table && tableOf(text);
    return !!w && w !== s.table;
  };
  for (const p of x.files) {
    const raw = x.repo.code.files.get(p) ?? "";
    if ((!raw.includes(camel) && !raw.includes(snake)) || !/insert|update|create|save|upsert|\.set\(|\.add\(|INSERT|UPDATE/.test(raw)) continue;
    const M = model(x, p);
    if (!M || M.client || /\.(?:vue|svelte)$/.test(p)) continue;
    const T = { x, kind: s.kind, start: s.kind === "url", steps: 0, deep: 0, hops: 0, inside: 0 };
    const ask = (i, a, b, path) => {
      const fn = fnAt(M, i);
      const r = ev(T, { M, fn, env: null }, a, b, path);
      return r && !r.stored && !guarded(x, M, fn, [], s.kind) ? r : null;
    };
    let n = 0;
    // `.update({ callback_url: url })`, `data: { webhookUrl }`, `.values({ feedUrl: body.feedUrl })`
    for (const m of M.bare.matchAll(names)) {
      if (n++ > 60) break;
      const u = wraps(M, m.index);
      if (u < 0 || !writes(M, u) || other(M.code.slice(Math.max(0, u - 300), u))) continue;
      const e = skip(M.bare, m.index + m[0].length);
      const r = M.bare[e] === ":" ? ask(m.index, e + 1, exprEnd(M, skip(M.bare, e + 1)), []) : /[,}]/.test(M.bare[e]) && /[{,]/.test(M.bare[skipBack(M.bare, m.index) - 1]) ? ask(m.index, m.index, m.index + m[0].length, []) : null;
      if (r) return r;
    }
    // `UPDATE shops SET webhook_url = $1`, and the values next to it
    n = 0;
    for (const m of M.code.matchAll(new RegExp(`\\b(?:INSERT\\s+INTO|insert\\s+into|UPDATE|update)\\s[^;"'\`]{0,600}\\b(?:${esc(snake)}|${esc(camel)})\\b`, "g"))) {
      if (n++ > 20) break;
      const o = around(M, m.index);
      if (o < 0 || !(M.close[o] > o) || other(m[0].slice(0, 120))) continue;
      // `.prepare("UPDATE ...").run(a, b)`, `query("UPDATE ...", [a, b])`
      const after = /^\s*\.\s*(?:run|bind|execute|get|all)\s*\(/.exec(M.bare.slice(M.close[o] + 1, M.close[o] + 60));
      const list = after ? split(M, M.close[o] + 1 + after[0].length, M.close[M.close[o] + after[0].length]) : split(M, o + 1, M.close[o]).slice(1).flatMap(([a, b]) => (M.bare[a] === "[" ? split(M, a + 1, b - 1) : [[a, b]]));
      for (const [a, b] of list) {
        const word = /([\w$]+)\W*$/.exec(M.bare.slice(a, b).split(/\?\?|\|\|/)[0])?.[1] ?? "";
        if (s.kind === "url" ? !ADDRESS.test(word) : word !== camel && word !== snake) continue;
        const r = ask(a, a, b, []);
        if (r) return r;
      }
    }
  }
  return null;
}
/** The object a position is written in. */
function wraps(M, i) {
  for (let k = i - 1, n = 0; k >= 0 && n < 3000; k--, n++) {
    const ch = M.bare[k];
    if ((ch === ")" || ch === "]" || ch === "}" || ch === "`") && M.close[k] < k) k = M.close[k];
    else if (ch === "{") return k;
    else if (ch === "(" || ch === "[" || ch === ";") return -1;
  }
  return -1;
}
/** Whether an object is what a call writes to the database. */
function writes(M, u) {
  let k = u;
  for (let n = 0; n < 4 && k >= 0; n++) {
    const head = M.bare.slice(Math.max(0, k - 80), k).trimEnd();
    if (/\.\s*(?:insert|update|create|createMany|upsert|set|values|save|insertOne|updateOne|findByIdAndUpdate|findOneAndUpdate|add|insertInto)\s*(?:<[^()]{0,60}>)?\($/.test(head) || /\.\s*(?:update\w*|findByIdAndUpdate|findOneAndUpdate)\s*\([^()]{0,70}(?:\([^()]*\))?,$/.test(head)) return true;
    if (!/(?:^|[\s{,(])(?:data|create|update|\$set|set|values)\s*:$|\($|\[$/.test(head)) return false;
    k = M.up[k];
    while (k >= 0 && M.bare[k] !== "{" && M.bare[k] !== "(") k = M.up[k];
    if (k >= 0 && M.bare[k] === "(") return /\.\s*(?:insert|update|create|createMany|upsert|set|values|save|insertOne|add)\s*(?:<[^()]{0,60}>)?$/.test(M.bare.slice(Math.max(0, k - 80), k).trimEnd());
  }
  return false;
}
