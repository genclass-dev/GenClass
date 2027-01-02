// Who may do it, and to whose record, in a JavaScript or TypeScript app: a record found by the address alone, a staff
// action that asks only for a sign-in, a route its project's gate leaves out, a gate the address can talk its way past,
// an account row written with whatever came, and rows of people sent out with their password hashes. logic.mjs has the
// shapes one file shows by itself; here the lookup, the check and the table may each be in another file.
//
// Invariants:
// - It reads the way a person would: the handler, what stands in front of it, the project's own functions it calls
//   (three steps), and the tables as the schema describes them. Whatever cannot be followed is not named.
// - A record counts as somebody's only when its table has an owner column and another query of the same project filters
//   by it with the asker's own id (not the id of the customer staff look up), and no list shows the table to everybody
//   signed in. Any other use of the signed-in person on the way, in a helper too, is taken for the check.
// - A name is the signed-in person only when the request did not say it, and a role that is written is not one asked for.
// - Pure once the files are read, and bounded: a file is taken apart once, by position, never by a pattern without a limit.

import { importsOf, resolveImport } from "../code.mjs";
import { AUTH, CLIENT, collector, place, TOOLING } from "./base.mjs";
import { signedBySender } from "./doors-words.mjs";
import { exprEnd, lineOf, mask, namesOf } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "record-anyone": {
    title: "Any signed-in person can open somebody else's record", score: 74, cwe: ["CWE-639", "CWE-862"],
    why: "The record is found only by the id in the request. The app knows who is signed in, but it never checks that the record is theirs. Someone who changes the id sees another person's data.",
    fix: "Put the owner in the same lookup, the way your other queries on this table do: where id = the id and the owner column = the signed-in person's own id. Answer 404 when nothing is found.",
  },
  "record-anyone-change": {
    title: "Any signed-in person can change somebody else's record", score: 76, cwe: ["CWE-639", "CWE-862"],
    why: "The record to change or delete is picked only by the id in the request. The app knows who is signed in, but it never checks that the record is theirs. Someone who changes the id changes another person's data.",
    fix: "Put the owner in the same query, the way your other queries on this table do: where id = the id and the owner column = the signed-in person's own id. Stop with 404 when no row was changed.",
  },
  "staff-action-anyone": {
    title: "Any signed-in person can do something meant for staff", score: 78, cwe: ["CWE-862", "CWE-285"],
    why: "This only asks that somebody is signed in, while what is next to it asks for a staff role. Every customer with an account can call it, because hiding the button does not stop the request.",
    fix: "Call the same role check here that the functions next to it call, on the first line, before anything is read or changed.",
  },
  "layout-check-only": {
    title: "This can be called without signing in, the page's check does not cover it", score: 80, cwe: ["CWE-862", "CWE-306"],
    why: "Only the layout or the page looks at who is signed in, and that code does not run before this one. Anyone can send the request straight to its address, with no account.",
    fix: "Check the signed-in person here too, on the first line (in SvelteKit: if (!locals.user) redirect(303, \"/login\")), or for every address of the folder in hooks.server.ts or your root middleware.",
  },
  "gate-left-out": {
    title: "Your sign-in check does not cover this address", score: 80, cwe: ["CWE-862", "CWE-306"],
    why: "The routes next to it are kept safe by a check that runs in front of them, but the list of addresses in that check does not have this one. The route has no check of its own, so anyone can open it without an account.",
    fix: "Add this address to the list in the check that runs in front (the matcher or the list of prefixes), or ask for the signed-in person in the route itself.",
  },
  "people-open": {
    title: "Anyone can read people's private details at this address", score: 78, cwe: ["CWE-306", "CWE-862", "CWE-200"],
    why: "This address answers with people's details or amounts from your database, and nothing in it or in front of it asks who is calling. The routes next to it do ask. Anyone who opens the address gets the data, with no account.",
    fix: "Ask for the signed-in person on the first line, the way the routes next to it do, and answer 401 when there is none.",
  },
  "gate-any-text": {
    title: "Anyone can skip your sign-in check by adding a word to the address", score: 84, cwe: ["CWE-288", "CWE-863"],
    why: "The check lets a request through when some text is anywhere in its address, and that includes what comes after the question mark. Adding that text to any address, like ?x=/public/, opens it without signing in.",
    fix: "Compare the path only, from its start: new URL(request.url, \"http://x\").pathname.startsWith(\"/public/\"), or better, mark each open route itself.",
  },
  "gate-never-runs": {
    title: "Your sign-in check never runs for your routes", score: 82, cwe: ["CWE-862", "CWE-306"],
    why: "In Fastify, a hook added inside a plugin counts only for routes inside that same plugin. This plugin has the check and no routes, so every route of the app answers without it.",
    fix: "Wrap the plugin so its hook reaches the rest of the app: import fp from \"fastify-plugin\" and export default fp(async (app) => { ... }).",
  },
  "account-any-field": {
    title: "A person can make themselves an admin by adding one field", score: 82, cwe: ["CWE-915", "CWE-269"],
    why: "Everything that was sent is written to the account, also fields your form never shows. This table keeps roles, plans or credits too, so one extra field in the request changes them.",
    fix: "Write only the fields you name: a schema that keeps just those (z.object without .loose() or .passthrough()), or data: { name: input.name, phone: input.phone }.",
  },
  "people-rows-sent": {
    title: "Password hashes or tokens are sent to the browser", score: 68, cwe: ["CWE-201", "CWE-200", "CWE-522"],
    why: "Whole rows of people go to the browser, and this table keeps their password hash or a token. The page may show only a name, but whoever opens the browser's tools can read and copy the rest.",
    fix: "Ask the database only for what the page shows, for example select: { id: true, name: true, email: true }.",
  },
};

// ------------------------------------------------------------------------------------------------ a file, taken apart

const JS = /\.[cm]?[jt]sx?$/i;
const LONG = 400_000;
const MANY = 40_000;
const WORDS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "new", "with", "super", "import", "async", "of", "in", "and", "or"]);
const METHODS = /^(?:GET|POST|PUT|PATCH|DELETE)$/;

/** A name without its case, its underscores and its plural: `user_id`, `userId`; `Categories`, `category`. */
const flat = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
const one = (t) => flat(t).replace(/ies$/, "y").replace(/(?<![su])s$/, "");
const skip = (t, i, to = t.length) => {
  while (i < to && (t[i] === " " || t[i] === "\n" || t[i] === "\t" || t[i] === "\r")) i++;
  return i;
};
const back = (t, i) => {
  while (i > 0 && (t[i - 1] === " " || t[i - 1] === "\n" || t[i - 1] === "\t" || t[i - 1] === "\r")) i--;
  return i;
};
const isWord = (c) => c !== undefined && /[\w$]/.test(c);

/** The dotted name that ends right before `i`, over a type in <> : `db.order.findFirst`, "" when there is none. */
function nameBefore(bare, i) {
  let k = back(bare, i);
  if (bare[k - 1] === ">") {
    let d = 0;
    const stop = Math.max(0, k - 240);
    for (k--; k >= stop; k--) {
      if (bare[k] === ">" && bare[k - 1] !== "=") d++;
      else if (bare[k] === "<" && --d === 0) break;
    }
    if (d) return { name: "", from: i };
  }
  const end = k;
  const stop = Math.max(0, k - 160);
  for (;;) {
    let j = k;
    while (j > stop && isWord(bare[j - 1])) j--;
    if (j === k) break;
    k = j;
    let p = back(bare, j);
    if (bare[p - 1] !== ".") break;
    p--;
    if (bare[p - 1] === "?" || bare[p - 1] === "!") p--;
    p = back(bare, p);
    if (!isWord(bare[p - 1])) return { name: bare.slice(k, end).replace(/[\s?!]/g, ""), from: k, open: true };
    k = p;
  }
  return { name: bare.slice(k, end).replace(/[\s?!]/g, ""), from: k };
}

/** The file by its brackets: { file, text, code, bare, match, around, opens, fns }, or null when it is not one written by hand. */
function read(x, file) {
  if (x.parts.has(file)) return x.parts.get(file);
  const text = x.repo.code.files.get(file) ?? x.repo.files.get(file);
  let s = null;
  if (text !== undefined && text.length <= LONG && !text.split("\n", 3).some((l) => l.length > 20_000)) {
    if (!x.repo.cache.has(file)) {
      const m = mask(text);
      let names = null;
      x.repo.cache.set(file, { text, ...m, get names() { return (names ??= namesOf(m.code, m.bare)); } });
    }
    const { code, bare } = x.repo.cache.get(file);
    const match = new Int32Array(bare.length).fill(-1);
    const around = new Int32Array(bare.length).fill(-1);
    const opens = [];
    const stack = [];
    for (let i = 0; i < bare.length; i++) {
      const c = bare[i];
      if (c === "(" || c === "[" || c === "{") {
        around[i] = stack.length ? stack.at(-1) : -1;
        stack.push(i);
        opens.push(i);
      } else if (c === ")" || c === "]" || c === "}") {
        const want = c === ")" ? "(" : c === "]" ? "[" : "{";
        let k = stack.length - 1;
        while (k >= 0 && k > stack.length - 4 && bare[stack[k]] !== want) k--;
        if (k >= 0 && bare[stack[k]] === want) {
          match[i] = stack[k];
          match[stack[k]] = i;
          stack.length = k;
        }
      }
    }
    if (opens.length <= MANY) {
      s = { file, text, code, bare, match, around, opens, fns: [], byName: new Map(), server: /^\s*["']use server["']/.test(code) };
      functions(s);
    }
  }
  x.parts.set(file, s);
  return s;
}

/** Every function: { name, at, params: [from, to], body: [from, to], call }; `call`: the bracket it is an argument in, or -1. */
function functions(s) {
  const { bare, match, around } = s;
  const add = (at, params, from, name) => {
    const block = bare[from] === "{" && match[from] >= 0;
    const body = block ? [from + 1, match[from]] : [from, exprEnd(bare, from, 20_000)];
    const up = around[at] ?? -1;
    const fn = { name, at, params, body, block, call: up >= 0 && bare[up] === "(" ? up : -1, up };
    s.fns.push(fn);
    if (name && !s.byName.has(name)) s.byName.set(name, fn);
  };
  for (const i of s.opens) {
    if (bare[i] !== "(" || match[i] < 0) continue;
    const j = match[i];
    let k = skip(bare, j + 1);
    if (bare[k] !== "=" && bare[k] !== ":" && bare[k] !== "{") continue;
    let arrow = bare.startsWith("=>", k);
    if (bare[k] === ":") {
      const t = /^:[^;=]{1,240}?=>\s*/.exec(bare.slice(k, k + 260));
      const b = /^:[^;={}()]{0,200}(?:\{[^{}]{0,200}\}[^;={}()]{0,40})?(?=\{)/.exec(bare.slice(k, k + 460));
      if (t) (arrow = true), (k += t[0].length);
      else if (b) k += b[0].length;
      else continue;
    } else if (arrow) k = skip(bare, k + 2);
    const before = bare.slice(Math.max(0, i - 160), i);
    if (arrow) {
      const h = /(?:(?<![\w$.])(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{1,120})?=\s*|([\w$]+)\s*[:=]\s*|exports\.([\w$]+)\s*=\s*)(?:async\s*)?(?:<[^()]{1,60}>\s*)?$/.exec(before);
      add(i, [i + 1, j], k, h?.[1] ?? h?.[2] ?? h?.[3] ?? null);
      continue;
    }
    if (bare[k] !== "{") continue;
    const said = /\bfunction\b\s*\*?\s*([\w$]*)\s*(?:<[^()]{1,80}>)?\s*$/.exec(before);
    const method = said ? null : /(?:^|[{},;\n)])\s*(?:(?:public|private|protected|static|async|override)\s+){0,4}([\w$]+)\s*(?:<[^()]{1,80}>)?\s*$/.exec(before);
    if (!said && (!method || WORDS.has(method[1]))) continue;
    const kept = said && !said[1] ? /(?:(?:const|let|var)\s+([\w$]+)\s*=|exports\.([\w$]+)\s*=|([\w$]+)\s*:)\s*(?:async\s+)?function\b[^(]*$/.exec(before) : null;
    add(i, [i + 1, j], k, said?.[1] || method?.[1] || kept?.[1] || kept?.[2] || kept?.[3] || (/\bexport\s+default\s+(?:async\s+)?function\b[^(]*$/.test(before) ? "default" : null));
    if (said?.[1] && /\bexport\s+default\b[^(]*$/.test(before) && !s.byName.has("default")) s.byName.set("default", s.fns.at(-1));
  }
  for (const m of bare.matchAll(/(?<![\w$.)\]])([A-Za-z_$][\w$]{0,60})\s{0,4}=>\s{0,20}/g)) if (m[1] !== "async") add(m.index, [m.index, m.index + m[1].length], m.index + m[0].length, /(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{1,120})?=\s*(?:async\s+)?$/.exec(bare.slice(Math.max(0, m.index - 160), m.index))?.[1] ?? null);
  // const getOrder = asyncHandler(async (req, res) => ...), cache(async (id) => ...): known by the name it is kept under
  for (const f of s.fns) if (!f.name && f.call >= 0) {
    const c = nameBefore(bare, f.call);
    const kept = c.name ? /(?:(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{1,120})?|exports\.([\w$]+)\s*)=\s*$/.exec(bare.slice(Math.max(0, c.from - 200), c.from)) : null;
    const name = kept?.[1] ?? kept?.[2];
    if (name && !/^(?:setTimeout|setInterval|new|Promise)$/.test(c.name) && !/\.(?:map|filter|find|reduce|forEach|then|sort|some|every)$/.test(c.name) && !s.byName.has(name)) {
      f.name = name;
      f.wrapped = c.name;
      s.byName.set(name, f);
    }
  }
  s.fns.sort((a, b) => a.body[0] - b.body[0]);
}

/** The pieces between a bracket and its end, split at its own commas: [[from, to]]. */
function pieces(s, open) {
  const out = [];
  const end = s.match[open];
  if (end < 0) return out;
  let from = open + 1;
  for (let i = from; i <= end; i++) {
    const c = s.bare[i];
    if (i === end || c === ",") {
      const a = skip(s.bare, from, i);
      const b = back(s.bare, i);
      if (b > a) out.push([a, b]);
      from = i + 1;
    } else if ((c === "(" || c === "[" || c === "{") && s.match[i] > i) i = s.match[i];
  }
  return out;
}

/** The entries of an object: [{ key, from, to, spread, short }]. */
function entries(s, open) {
  return pieces(s, open).map(([a, b]) => {
    if (s.bare.startsWith("...", a)) return { key: null, spread: true, from: skip(s.bare, a + 3), to: b };
    const m = /^(?:["'`]([\w$.-]+)["'`]|([\w$]+))\s*(:|$|\()/.exec(s.code.slice(a, Math.min(b, a + 160)));
    if (!m) return { key: null, from: a, to: b };
    if (m[3] === ":") return { key: m[1] ?? m[2], at: a, from: skip(s.bare, a + m[0].length), to: b };
    return m[3] === "(" ? { key: m[2], at: a, from: a, to: b, method: true } : { key: m[2], at: a, from: a, to: b, short: true };
  });
}

/** What is called on the result: `.where(...).limit(1)` after the bracket that closes at `close`. */
function chain(s, close) {
  const out = [];
  for (let k = close + 1, n = 0; n < 40; n++) {
    k = skip(s.bare, k);
    if (s.bare[k] === "!") k = skip(s.bare, k + 1);
    if (s.bare.startsWith("?.", k)) k++;
    if (s.bare[k] !== ".") break;
    k = skip(s.bare, k + 1);
    let e = k;
    while (isWord(s.bare[e])) e++;
    if (e === k) break;
    const name = s.bare.slice(k, e);
    let o = skip(s.bare, e);
    if (s.bare[o] === "<") {
      const g = /^<[^()]{0,160}?>\s*(?=\()/.exec(s.bare.slice(o, o + 180));
      if (g) o += g[0].length;
    }
    if (s.bare[o] === "(" && s.match[o] > 0) {
      out.push({ name, open: o, close: s.match[o] });
      k = s.match[o] + 1;
    } else {
      out.push({ name, open: -1, close: -1 });
      k = e;
    }
  }
  return out;
}

/** What names of a file are set to, by where: Map(name -> [{ from, to, at, whole, key }]). */
function defsOf(s) {
  if (s.defs) return s.defs;
  s.defs = new Map();
  for (const m of s.bare.matchAll(/\b(?:const|let|var)\s+(?=([{[]|[A-Za-z_$]))/g)) {
    const a = m.index + m[0].length;
    let e = a;
    const list = [];
    if (m[1] === "{" || m[1] === "[") {
      if (s.match[a] < 0) continue;
      e = s.match[a] + 1;
      const inner = s.bare.slice(a, Math.min(e, a + 3000));
      for (const y of inner.matchAll(/(?:(?<![\w$])([\w$]+)\s{0,4}:\s{0,4})?(?<![\w$])([A-Za-z_$][\w$]*)\s{0,4}(?=[,}\]=\n])/g)) list.push([y[2], y[1] ?? y[2]]);
    } else {
      while (isWord(s.bare[e])) e++;
      list.push([s.bare.slice(a, e), null]);
    }
    const eq = /^\s*(?::[^=;]{1,240})?=(?![=>])\s*/.exec(s.bare.slice(e, e + 300));
    if (!eq) continue;
    const from = e + eq[0].length;
    const to = exprEnd(s.bare, from, 20_000);
    for (const [name, key] of list) {
      if (!s.defs.has(name)) s.defs.set(name, []);
      s.defs.get(name).push({ name, from, to, at: m.index, key, whole: key === null });
    }
  }
  return s.defs;
}
const inside = (range, i) => range[0] <= i && i < range[1];
/** The function a position is in: the innermost, or null. */
function fnAt(s, i) {
  let hit = null;
  for (const f of s.fns) {
    if (f.body[0] > i) break;
    if (inside(f.body, i)) hit = f;
  }
  return hit;
}
/** What a name stands for at a place: the last thing it was set to in a function around it, or in the file. */
function def(s, name, pos) {
  let hit = null;
  for (const d of defsOf(s).get(name) ?? []) {
    if (d.at >= pos) break;
    if (d.home === undefined) d.home = fnAt(s, d.at);
    if (!d.home || inside(d.home.body, pos)) hit = d;
  }
  return hit;
}

/** The names a function takes, in order: [[{ name, key }]], one list for each parameter. */
function takes(s, fn) {
  if (fn.takes) return fn.takes;
  const [a, b] = fn.params;
  if (s.bare[a - 1] !== "(") return (fn.takes = [[{ name: s.bare.slice(a, b), key: null }]]);
  return (fn.takes = pieces(s, a - 1).map(([from, to]) => {
    // Nest puts a decorator in front: @Param("id") id: string
    const deco = /^@([\w$]+)\s*\(/.exec(s.bare.slice(from, from + 60));
    const k = deco ? skip(s.bare, s.match[from + deco[0].length - 1] + 1) : from;
    if (s.bare[k] === "{" && s.match[k] > 0) return entries(s, k).flatMap((e) => {
      // ({ input: { id }, ctx: { user } }): each name under the word it was taken from
      if (!e.short && !e.spread && s.bare[e.from] === "{" && s.match[e.from] > 0) return entries(s, e.from).map((y) => ({ name: /^[\w$]+/.exec(s.bare.slice(y.from, y.to))?.[0], key: e.key, deco: deco?.[1] }));
      return [{ name: /^[\w$]+/.exec(s.bare.slice(e.from, e.to))?.[0] ?? e.key, key: e.key ?? "...", deco: deco?.[1] }];
    }).filter((y) => y.name);
    const n = /^(?:(?:public|private|protected|readonly)\s+){0,3}(?:\.\.\.)?([\w$]+)\s*\??\s*(?::\s*([^=]{0,80}))?/.exec(s.bare.slice(k, to));
    return n ? [{ name: n[1], key: null, type: n[2]?.trim(), deco: deco?.[1] }] : [];
  }));
}

// ------------------------------------------------------------------------------------------------ from file to file

/** What a file's own names are in other files: Map(name -> { file, name }), `*` for a whole module. */
function imports(x, s) {
  if (s.imports) return s.imports;
  s.imports = new Map();
  const names = (list, file) => {
    for (const p of list.split(",")) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?\s*$/.exec(p);
      if (m) s.imports.set(m[2] ?? m[1], { file, name: m[1] });
    }
  };
  for (const m of s.code.matchAll(/\bimport\s+(?:type\s+)?([\w$]+)?\s{0,3},?\s{0,3}(?:\{([^{}]{0,3000})\}|\*\s+as\s+([\w$]+))?\s{0,3}from\s{0,3}["']([^"'\n]+)["']/g)) {
    const file = resolveImport(x.repo.code, s.file, m[4]);
    if (!file) continue;
    if (m[1]) s.imports.set(m[1], { file, name: "default" });
    if (m[2]) names(m[2], file);
    if (m[3]) s.imports.set(m[3], { file, name: "*" });
  }
  for (const m of s.code.matchAll(/\b(?:const|let|var)\s+(?:([\w$]+)|\{([^{}]{0,3000})\})\s*=\s*(?:await\s+import|require)\s*\(\s*["']([^"'\n]+)["']\s*\)/g)) {
    const file = resolveImport(x.repo.code, s.file, m[3]);
    if (!file) continue;
    if (m[1]) s.imports.set(m[1], { file, name: "*" });
    else names(m[2], file);
  }
  return s.imports;
}

/** A function a file gives under a name, also through a file that only passes it on: { s, fn } or null. */
function given(x, file, name, deep = 0) {
  const s = read(x, file);
  if (!s) return null;
  if (name === "default") {
    const fn = s.byName.get("default");
    if (fn) return { s, fn };
    // export default fp(async (app) => ...), export default defineEventHandler(...), export default name
    const at = s.bare.search(/\bexport\s+default\b|\bmodule\.exports\s*=/);
    if (at < 0) return null;
    const named = /^(?:export\s+default|module\.exports\s*=)\s*([\w$]+)\s*;?\s*(?:\n|$)/.exec(s.bare.slice(at, at + 200))?.[1];
    if (named && s.byName.has(named)) return { s, fn: s.byName.get(named) };
    const near = s.fns.filter((f) => f.at > at && f.at - at < 300).sort((a, b) => a.at - b.at)[0];
    return near ? { s, fn: near } : null;
  }
  if (s.byName.has(name)) return { s, fn: s.byName.get(name) };
  if (deep < 2 && /\bexport\s*(?:\{|\*)/.test(s.bare)) for (const to of importsOf(x.repo.code, file)) {
    const hit = given(x, to, name, deep + 1);
    if (hit) return hit;
  }
  return null;
}

/** The project's own function behind a call: `findGuest`, `orders.byId`, `this.orders.findOne`; null when it is not sure which. */
function called(x, s, name) {
  const key = `${s.file}\n${name}`;
  if (x.calls.has(key)) return x.calls.get(key);
  x.calls.set(key, null);
  const parts = name.replace(/^this\./, "").split(".");
  const last = parts.at(-1);
  const from = imports(x, s).get(parts[0]);
  let hit = null;
  if (parts.length === 1 && !name.startsWith("this.")) hit = from ? given(x, from.file, from.name === "*" ? "default" : from.name) : s.byName.has(last) ? { s, fn: s.byName.get(last) } : null;
  else if (parts.length === 1) hit = s.byName.has(last) ? { s, fn: s.byName.get(last) } : null;
  else if (from) hit = given(x, from.file, last);
  else if (!/^(?:prisma|db|tx|trx|knex|console|Math|JSON|Object|Array|Promise|res|req|request|response|reply|z|c|ctx|event|process|Date|String|Number)$/.test(parts[0])) {
    // an object made here, or given to the class: whichever of the files used here has that function, when only one does
    const list = importsOf(x.repo.code, s.file).map((p) => (x.repo.code.files.get(p)?.includes(last) ? given(x, p, last) : null)).filter(Boolean);
    if (list.length === 1) hit = list[0];
  }
  x.calls.set(key, hit);
  return hit;
}

/** Every call in a part of a file: [{ name, open, at }]. */
function callsIn(s, from, to) {
  const out = [];
  let a = 0;
  let b = s.opens.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (s.opens[m] < from) a = m + 1;
    else b = m;
  }
  for (; a < s.opens.length && s.opens[a] < to && out.length < 600; a++) {
    const i = s.opens[a];
    if (s.bare[i] !== "(") continue;
    const n = nameBefore(s.bare, i);
    if (n.name && !WORDS.has(n.name) && !/\bfunction\s*$/.test(s.bare.slice(Math.max(0, n.from - 12), n.from))) out.push({ name: n.name, open: i, at: n.from, loose: n.open });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the tables

const PEOPLE = /^(?:user|account|member|staff|agent|customer|employee|admin|profile|person|people|patient|teacher|student|operator|client|guest|contact|lead|subscriber|driver|tenant|candidate|applicant|appuser|authuser)$/;
const SECRET = /^(?:password|passwordhash|passwd|hashedpassword|pwhash|pwd|passhash|passworddigest|encryptedpassword|apitoken|apikey|apisecret|secretkey|totpsecret|mfasecret|otpsecret|twofactorsecret|resettoken|passwordresettoken|refreshtoken|accesstoken|sessiontoken|recoverycodes)$/;
const RANK = /^(?:role|roles|isadmin|admin|isstaff|issuperuser|superuser|permissions?|accesslevel|userrole|plan|plantier|tier|credits?|balance|creditbalance|walletbalance|subscriptiontier|subscriptionstatus|ispro|ispremium|isowner)$/;
const PERSON_KEY = /^(?:user|owner|customer|member|account|profile|patient|student|buyer|seller|author|createdby|holder)(?:id)?$/;
const GROUP_KEY = /^(?:org|organi[sz]ation|team|workspace|tenant|company|household|clinic|school|shop|store|merchant|restaurant|venue|business|agency)id$/;
const SHOWN = /^(?:ispublic|public|published|publishedat|visibility|isprivate|private|ispublished|listed|islisted|slug|shared|isshared|likes?|likecount|viewcount)$/;
const PRIVATE = /^(?:order|invoice|message|conversation|chat|thread|document|payment|payout|subscription|ticket|address|booking|appointment|reservation|transaction|statement|bill|receipt|prescription|visit|labresult|medicalrecord|patient|record|claim|loan|quote|contract|payslip|expense|refund|shipment|parcel|application|report|note|bankaccount|card|paymentmethod|client|customer|guest|contact|lead|employee|user|member|account|staff|agent|student|file|attachment|upload|apikey|session|note|task|todo|project|journal|memo|draft|deal|budget|goal|expensereport|timesheet|proposal|resume|portfolio|case|policy|device|location|alert)$/;
const PERSONAL = /email|phone|mobile|\btel\b|birth|\bdob\b|clinical|medical|diagnos|allerg|passport|\bssn\b|iban|salary|income|address(?!es\b)|notes?\b|reason|amount|total|cents|balance|payment|card|message|body|content|token|secret|password/i;

/** Every table the project describes, by its flat name: { name, kind, cols: Map(flat -> written), links: Map(flat -> table), text }. */
function tables(x) {
  if (x.tables) return x.tables;
  const all = (x.tables = new Map());
  const add = (names, kind, cols, links, text) => {
    const t = { name: names[0], kind, cols: new Map(cols.map((c) => [flat(c), c])), links: new Map(links.map(([c, to]) => [flat(c), to])), text };
    for (const n of names) {
      const k = one(n);
      const had = all.get(k);
      if (had && had !== t) for (const [c, w] of t.cols) had.cols.has(c) || had.cols.set(c, w);
      if (had && had !== t) for (const [c, w] of t.links) had.links.set(c, w);
      else all.set(k, t);
    }
  };
  const sql = (text) => {
    for (const m of text.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:["`[]?\w+["`\]]?\.)?["`[]?(\w+)["`\]]?\s*\(/gi)) {
      let d = 0;
      let e = m.index + m[0].length - 1;
      const stop = Math.min(text.length, e + 12_000);
      const from = e + 1;
      const cols = [];
      const links = [];
      let piece = from;
      for (; e < stop; e++) {
        if (text[e] === "(") d++;
        else if (text[e] === ")") d--;
        if (d === 0 || (d === 1 && text[e] === ",")) {
          const p = text.slice(piece, e).replace(/--[^\n]*/g, "").trim();
          const c = /^["`[]?(\w+)["`\]]?\s+\w/.exec(p)?.[1];
          const fk = /^(?:constraint\s+\S+\s+)?foreign\s+key\s*\(\s*["`]?(\w+)["`]?\s*\)\s*references\s+["`]?(?:\w+["`]?\.["`]?)?(\w+)/i.exec(p);
          if (fk) links.push([fk[1], one(fk[2])]);
          else if (c && !/^(?:primary|foreign|unique|constraint|check|key|index)$/i.test(c)) {
            cols.push(c);
            const r = /\breferences\s+["`]?(?:\w+["`]?\.["`]?)?(\w+)/i.exec(p)?.[1];
            if (r) links.push([c, one(r)]);
          }
          piece = e + 1;
          if (d === 0) break;
        }
      }
      add([m[1]], "sql", cols, links, text.slice(from, e));
    }
  };
  for (const [p, text] of x.repo.conf) {
    if (/\.sql$/i.test(p) && text.length < 1_000_000) sql(text);
    if (!/\.prisma$/.test(p)) continue;
    const models = [...text.matchAll(/^model\s+(\w+)\s*\{([^}]*)\}/gm)];
    const known = new Set(models.map((m) => m[1]));
    for (const m of models) {
      const cols = [];
      const links = [];
      for (const l of m[2].split("\n")) {
        const c = /^\s*(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(l);
        if (!c) continue;
        if (!known.has(c[2])) cols.push(c[1]);
        else {
          links.push([c[1], one(c[2])]);
          const fk = /fields:\s*\[\s*(\w+)\s*\]/.exec(c[5])?.[1];
          if (fk) links.push([fk, one(c[2])]);
        }
      }
      const map = /@@map\(\s*(?:name:\s*)?"([^"]+)"\)/.exec(m[2])?.[1];
      add([m[1], ...(map ? [map] : [])], "prisma", cols, links, m[2]);
    }
  }
  // (every source file: a migration is not part of the app's code, and says the most about its tables)
  for (const [p, text] of x.repo.files) {
    if (!JS.test(p) || text.length > LONG) continue;
    if (/create\s+table/i.test(text)) sql(text);
    const wants = /(?:pg|mysql|sqlite)Table\s*\(|\bcreateTable\s*\(|TableCreator|\bSchema\s*(?:<[^>\n]{0,80}>)?\s*\(\s*\{|@Entity\s*\(|\.define\s*\(\s*["'`]|\.init\s*\(\s*\{/.test(text);
    const s = wants ? read(x, p) : null;
    if (!s) continue;
    for (const c of callsIn(s, 0, s.bare.length)) {
      const last = c.name.split(".").at(-1);
      const list = /Table$|^define$|^model$|^init$|^createTable$/.test(last) ? pieces(s, c.open) : null;
      if (!list?.length) continue;
      const said = /^["'`](\w+)["'`]$/.exec(s.code.slice(...list[0]))?.[1];
      const kept = /(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{0,120})?=\s*(?:await\s+)?$/.exec(s.bare.slice(Math.max(0, c.at - 160), c.at))?.[1];
      const from = (e) => [e.key, one(/references\s*\(\s*(?:\(\)\s*(?::\s*\w+\s*)?=>\s*)?([\w$]+)|\bref\s*:\s*["'`](\w+)|model\s*:\s*["'`]?(\w+)/.exec(s.code.slice(e.from, e.to))?.slice(1).find(Boolean) ?? "")];
      if (/^(?:pg|mysql|sqlite)?Table$|^create\w*Table$|Table$/.test(last) && said && list[1]) {
        if (last === "createTable" || !/^(?:\(|\{|[\w$]+\s*=>)/.test(s.bare.slice(...list[1]))) {
          // knex and kysely: t.integer("merchant_id").references("id").inTable("merchants"), .addColumn("user_id", ...)
          const body = s.code.slice(list[1][0], list[1][1]);
          const cols = [...body.matchAll(/\.\s*(\w+)\s*\(\s*["'`](\w+)["'`]([^\n;]*)/g)].filter((m) => !/^(?:references|inTable|index|unique|primary|foreign|dropColumn|comment|raw|on|onDelete|onUpdate|defaultTo|default)$/.test(m[1]));
          add([said], "sql", cols.map((m) => m[2]).concat(chain(s, s.match[c.open]).filter((y) => y.name === "addColumn").map((y) => /["'`](\w+)/.exec(s.code.slice(y.open, y.close))?.[1]).filter(Boolean)), cols.map((m) => [m[2], one(/inTable\(\s*["'`](\w+)/.exec(m[3])?.[1] ?? "")]).filter(([, to]) => to), body);
          if (last === "createTable") continue;
        }
        const o = s.bare[list[1][0]] === "{" ? list[1][0] : s.bare.indexOf("{", list[1][0]);
        if (o > 0 && o < list[1][1]) {
          const es = entries(s, o).filter((e) => e.key);
          const cols = es.map((e) => e.key);
          add([kept ?? said, said], "drizzle", cols, es.map(from).filter(([, to]) => to), s.code.slice(o, s.match[o]));
          x.drizzle.add(kept ?? said);
        }
      } else if (last === "define" && said && list[1] && s.bare[list[1][0]] === "{") {
        const es = entries(s, list[1][0]).filter((e) => e.key);
        add([said, ...(kept ? [kept] : [])], "sequelize", es.map((e) => e.key), es.map(from).filter(([, to]) => to), s.code.slice(...list[1]));
      } else if (last === "init" && /^[A-Z]\w*\.init$/.test(c.name) && s.bare[list[0][0]] === "{") {
        const es = entries(s, list[0][0]).filter((e) => e.key);
        add([c.name.split(".")[0]], "sequelize", es.map((e) => e.key), es.map(from).filter(([, to]) => to), s.code.slice(...list[0]));
      } else if (last === "model" && said && /mongoose/.test(s.text)) {
        const o = /\bSchema\s*(?:<[^>\n]{0,80}>)?\s*\(\s*(?=\{)/.exec(s.bare);
        if (!o) continue;
        const es = entries(s, o.index + o[0].length).filter((e) => e.key);
        add([said], "mongoose", es.map((e) => e.key), es.map(from).filter(([, to]) => to), s.code.slice(o.index, s.match[o.index + o[0].length] + 400));
      }
    }
    for (const m of s.bare.matchAll(/@Entity\s*\([^()]{0,200}\)\s*(?:@\w+\([^()]{0,200}\)\s*){0,4}export\s+(?:default\s+)?class\s+(\w+)[^{]{0,120}\{/g)) {
      const o = m.index + m[0].length - 1;
      if (s.match[o] < 0) continue;
      const body = s.code.slice(o, s.match[o]);
      const cols = [...body.matchAll(/^[ \t]*(?:@\w+\([^()\n]{0,160}(?:\([^()\n]{0,80}\)[^()\n]{0,80})?\)[ \t]*){0,4}(?:(?:public|readonly)[ \t]+)?(\w+)[ \t]*[!?]?[ \t]*:[ \t]*(\w+)/gm)];
      add([m[1]], "typeorm", cols.map((y) => y[1]), cols.filter((y) => /^[A-Z]/.test(y[2]) && !/^(?:Date|String|Number|Boolean|Record|Promise|Buffer)$/.test(y[2])).map((y) => [y[1], one(y[2])]), body);
    }
  }
  return all;
}

const signsIn = (t) => !!t && [...t.cols.keys()].some((c) => /^(?:password|hashedpassword|passhash|encryptedpassword)/.test(c));
/** The columns that say whose a record is: Map(flat -> "person" | "group"). */
function ownersOf(x, t) {
  if (t.owners) return t.owners;
  t.owners = new Map();
  const all = tables(x);
  x.groups ??= new Set([...new Set(all.values())].filter((y) => signsIn(y) || /^(?:user|staff|membership|member|employee)$/.test(one(y.name))).flatMap((y) => [...y.cols.keys()].filter((c) => /.id$/.test(c) && !PERSON_KEY.test(c) && !/^(?:provider|stripe|google|github|external|public|clerk|auth|session|avatar|image|photo|role|manager|parent|last|current|active|selected|default|telegram|discord|apple|facebook|slack|twitter|device|push|refer|invite|plan|price|product|subscription|theme|language|locale|country|city|timezone|status|type|level)/.test(c))));
  for (const c of t.cols.keys()) {
    const to = t.links.get(c);
    const p = to ? all.get(to) : null;
    if (/^(?:id|_id)$/.test(c)) continue;
    if (p ? /^(?:user|account|member|profile)$/.test(to) || signsIn(p) : PERSON_KEY.test(c) && (/id$/.test(c) || t.kind === "mongoose")) t.owners.set(c, "person");
    // customer_id where customers have no password here: whose it is, once a query asks for the signed-in person's own
    else if (p && PEOPLE.test(to)) t.owners.set(c, "maybe");
    else if (GROUP_KEY.test(c) || x.groups.has(c)) t.owners.set(c, "group");
  }
  return t.owners;
}

// ------------------------------------------------------------------------------------------------ what is asked of them

const READS = /^(?:findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|findById|findByPk|findOne|findOneBy|findOneOrFail|findOneByOrFail|findAll|find|findBy)$/;
const CHANGES = /^(?:update|updateMany|updateOne|findByIdAndUpdate|findOneAndUpdate)$/;
const REMOVES = /^(?:delete|deleteMany|deleteOne|destroy|remove|findByIdAndDelete|findByIdAndRemove|findOneAndDelete|softDelete|del)$/;
const ADDS = /^(?:create|insert|insertOne|save|upsert)$/;

/**
 * What a file asks of the database: [{ s, at, end, table, op, conds: [{ key, from, to, fixed }], open, picks, set, data, many, shows }].
 * `open`: a condition that was not read in full; `picks`: the columns asked for as written, null for all of them;
 * `data`: what is written, as a range.
 */
function queries(x, s) {
  if (s.queries) return s.queries;
  s.queries = [];
  const all = tables(x);
  const add = (q) => {
    const t = all.get(one(q.table));
    if (t && s.queries.length < 2000) s.queries.push({ s, conds: [], open: false, picks: null, set: [], data: null, shows: "", ...q, t });
  };
  if (/\b(?:select|update|delete|insert)\b/i.test(s.code)) asked(s, add);
  if (!/\.\s*(?:find|update|delete|destroy|remove|from|where|create|insert|save|upsert)|\b(?:db|knex|trx)\s*[(<]/.test(s.bare)) return s.queries;
  for (const c of everyCall(s)) {
    const parts = c.name.split(".");
    const verb = parts.at(-1);
    const list = () => pieces(s, c.open);
    const op = READS.test(verb) ? "read" : CHANGES.test(verb) ? "update" : REMOVES.test(verb) ? "delete" : ADDS.test(verb) ? "insert" : null;
    if (verb === "from" || verb === "selectFrom" || verb === "updateTable" || verb === "deleteFrom") {
      builder(x, s, c, verb, list(), add);
      continue;
    }
    if (!op) {
      // knex: db("orders").where({ id })
      if (/^(?:this\.)?(?:db|knex|trx|tx|conn|database|kx|k|pg|mysql)$/.test(c.name)) {
        const name = /^\(\s*["'`](\w+)(?:\s+as\s+\w+)?["'`]\s*\)/.exec(s.code.slice(c.open, c.open + 90))?.[1];
        if (name) knex(s, c, name, add);
      }
      continue;
    }
    if (parts.length < 2 && !c.loose) continue;
    const recv = parts.at(-2) ?? "";
    const t = all.get(one(recv.replace(/(?:Repository|Repo|Model|Table)$/, "")));
    const args = list();
    if (parts.at(-3) === "query" && t?.kind === "drizzle") {
      const o = args[0] && s.bare[args[0][0]] === "{" ? entries(s, args[0][0]) : [];
      const w = o.find((e) => e.key === "where");
      const q = { at: c.at, end: s.match[c.open], table: recv, op: "read", many: verb === "findMany", picks: said(s, o.find((e) => e.key === "columns")), shows: said(s, o.find((e) => e.key === "with")) ?? "" };
      if (w) Object.assign(q, drizzled(s, w.from, w.to));
      add(q);
      continue;
    }
    // drizzle: db.update(orders).set(...).where(...)
    if (/^(?:update|delete|insert)$/.test(verb) && args.length === 1 && /^[\w$.]+$/.test(s.bare.slice(...args[0]))) {
      const name = s.bare.slice(...args[0]).split(".").at(-1);
      if (x.drizzle.has(name)) {
        const after = chain(s, s.match[c.open]);
        const w = after.find((y) => y.name === "where");
        const put = after.find((y) => /^(?:set|values)$/.test(y.name));
        const data = put ? pieces(s, put.open)[0] : null;
        const q = { at: c.at, end: after.at(-1)?.close > 0 ? after.at(-1).close : s.match[c.open], table: name, op, data, set: data && s.bare[data[0]] === "{" ? entries(s, data[0]).map((e) => e.key ?? "...") : [] };
        if (w) Object.assign(q, drizzled(s, ...(pieces(s, w.open)[0] ?? [w.open, w.open])));
        add(q);
        continue;
      }
    }
    if (!args.length && op !== "read") continue;
    const obj = args[0] && s.bare[args[0][0]] === "{" ? entries(s, args[0][0]) : null;
    if (t?.kind === "prisma" && parts.length > 1 && (!args.length || obj)) {
      const by = (k) => obj?.find((e) => e.key === k);
      const w = by("where");
      const data = by("data") ?? by("update");
      const o = data && s.bare[data.from] === "{" ? entries(s, data.from) : [];
      add({ at: c.at, end: s.match[c.open], table: recv, op, many: verb === "findMany", picks: said(s, by("select")), hides: said(s, by("omit")), shows: said(s, by("include")) ?? "", data: data ? [data.from, data.to] : null, set: o.map((e) => e.key ?? "..."), ...(w ? where(s, w) : {}) });
      continue;
    }
    if (t?.kind === "mongoose" && parts.length === 1 + 1) {
      const after = chain(s, s.match[c.open]);
      const byId = /ById|ByPk/.test(verb);
      const sel = after.find((y) => y.name === "select");
      const data = args[1] ?? null;
      const inner = data && s.bare[data[0]] === "{" ? entries(s, data[0]) : [];
      const put = inner.find((e) => e.key === "$set");
      add({ at: c.at, end: s.match[c.open], table: recv, op, many: /^(?:find|findAll)$/.test(verb), picks: sel ? s.code.slice(sel.open + 1, sel.close) : args[1] && op === "read" ? s.code.slice(...args[1]) : null, shows: after.filter((y) => y.name === "populate").map((y) => s.code.slice(y.open, y.close)).join(" "), data: op === "insert" ? args[0] : put ? [put.from, put.to] : data, set: (put && s.bare[put.from] === "{" ? entries(s, put.from) : inner).map((e) => e.key ?? "..."), ...(byId ? { conds: [{ key: "id", from: args[0][0], to: args[0][1] }] } : args[0] && op !== "insert" ? where(s, { from: args[0][0], to: args[0][1] }) : {}) });
      continue;
    }
    if (t?.kind === "sequelize") {
      const at = verb === "update" ? args[1] : args[0];
      const o = at && s.bare[at[0]] === "{" ? entries(s, at[0]) : [];
      const w = o.find((e) => e.key === "where");
      add({ at: c.at, end: s.match[c.open], table: recv, op, many: verb === "findAll", picks: said(s, o.find((e) => e.key === "attributes")), shows: said(s, o.find((e) => e.key === "include")) ?? "", data: op === "update" || op === "insert" ? args[0] : null, set: op === "update" && s.bare[args[0][0]] === "{" ? entries(s, args[0][0]).map((e) => e.key ?? "...") : [], ...(verb === "findByPk" ? { conds: [{ key: "id", from: args[0][0], to: args[0][1] }] } : w ? where(s, w) : {}) });
      continue;
    }
    // TypeORM: a repository by its type, wherever the class or the file says it
    const model = repository(s, recv);
    if (model && all.get(one(model))) {
      const o = obj ?? [];
      const w = o.find((e) => e.key === "where");
      const plain = /^(?:delete|update|softDelete)$/.test(verb) && args[0] && !obj;
      const data = verb === "update" ? args[1] : op === "insert" ? args[0] : null;
      add({ at: c.at, end: s.match[c.open], table: model, op, many: /^(?:find|findBy|findAll)$/.test(verb), picks: said(s, o.find((e) => e.key === "select")), shows: said(s, o.find((e) => e.key === "relations")) ?? "", data, set: data && s.bare[data[0]] === "{" ? entries(s, data[0]).map((e) => e.key ?? "...") : [], ...(plain ? { conds: [{ key: "id", from: args[0][0], to: args[0][1] }] } : w ? where(s, w) : /By(?:OrFail)?$/.test(verb) || op !== "read" && op !== "insert" ? where(s, { from: args[0][0], to: args[0][1] }) : {}) });
    }
  }
  return s.queries;
}

const everyCall = (s) => {
  if (!s.allCalls) {
    s.allCalls = [];
    for (const i of s.opens) {
      if (s.bare[i] !== "(") continue;
      const n = nameBefore(s.bare, i);
      if (n.name && !WORDS.has(n.name)) s.allCalls.push({ name: n.name, open: i, at: n.from, loose: n.open });
      else if (n.open) s.allCalls.push({ name: n.name, open: i, at: n.from, loose: true });
    }
  }
  return s.allCalls;
};
/** The type a repository was made for: `private orders: Repository<Order>`, `const orders = source.getRepository(Order)`. */
function repository(s, name) {
  if (!/Repository/.test(s.bare)) return null;
  if (!s.repos) {
    s.repos = new Map();
    for (const m of s.bare.matchAll(/([\w$]+)\s*[!?]?\s*:\s*Repository\s*<\s*(\w+)\s*>|([\w$]+)\s*=\s*[\w$. ]{0,60}getRepository\s*\(\s*(\w+)\s*\)/g)) s.repos.set(m[1] ?? m[3], m[2] ?? m[4]);
  }
  return s.repos.get(name) ?? null;
}
const said = (s, e) => (e ? s.code.slice(e.from, e.to) : null);

/** The conditions of `where: { ... }`: { conds, open }. */
function where(s, w) {
  let from = w.from;
  if (s.bare[from] !== "{") {
    const name = /^[\w$]+$/.exec(s.bare.slice(w.from, w.to))?.[0];
    const d = name ? def(s, name, w.from) : null;
    if (!d?.whole || s.bare[d.from] !== "{") return { conds: [], open: true };
    from = d.from;
  }
  const conds = [];
  let open = false;
  for (const e of entries(s, from)) {
    if (!e.key || e.spread || /^(?:AND|OR|NOT|\$)/.test(e.key)) open = true;
    else if (s.bare[e.from] === "{") {
      const eq = entries(s, e.from).find((y) => /^(?:equals|\$eq)$/.test(y.key ?? ""));
      if (eq) conds.push({ key: e.key, from: eq.from, to: eq.to, fixed: fixed(s, eq.from, eq.to) });
      else conds.push({ key: e.key, from: e.from, to: e.to, fixed: true, wide: !/^(?:in|not|gt|gte|lt|lte|notIn)$/.test(entries(s, e.from)[0]?.key ?? "") });
    } else conds.push({ key: e.key, from: e.from, to: e.to, fixed: fixed(s, e.from, e.to) });
  }
  return { conds, open: open || conds.some((c) => c.wide) };
}
/** A value that is the same for everybody: a word, a number, true, null, an enum's own. */
const fixed = (s, a, b) => /^(?:["'`][^"'`$]*["'`]|-?[\d._]+|true|false|null|undefined|new Date\(\)|[A-Z]\w*\.[A-Z]\w*)(?:\s+as\s+\w+)?$/.test(s.code.slice(a, b).trim());

/** Drizzle's conditions: eq(orders.id, id), and(eq(...), eq(...)): { conds, open }. */
function drizzled(s, a, b, deep = 0) {
  const arrow = /^\(?[^()]{0,40}(?:\{[^{}]{0,80}\}[^()]{0,20})?\)?\s*=>\s*/.exec(s.bare.slice(a, Math.min(b, a + 200)));
  if (arrow) a += arrow[0].length;
  const m = /^([\w$]+)\s*\(/.exec(s.bare.slice(a, Math.min(b, a + 60)));
  const o = m ? a + m[0].length - 1 : -1;
  if (!m || deep > 4) {
    // const mine = and(...), then .where(mine)
    const d = /^[\w$]+$/.test(s.bare.slice(a, b)) ? def(s, s.bare.slice(a, b), a) : null;
    return d?.whole && deep < 3 ? drizzled(s, d.from, d.to, deep + 1) : { conds: [], open: true };
  }
  const list = pieces(s, o);
  if (m[1] === "eq" && list.length === 2) return { conds: [{ key: s.code.slice(...list[0]).trim().split(".").at(-1), from: list[1][0], to: list[1][1], fixed: fixed(s, ...list[1]) }], open: false };
  if (/^(?:ne|gt|gte|lt|lte|isNull|isNotNull)$/.test(m[1])) return { conds: [], open: false };
  if (m[1] !== "and") return { conds: [], open: true };
  const all = list.map((y) => drizzled(s, y[0], y[1], deep + 1));
  return { conds: all.flatMap((y) => y.conds), open: all.some((y) => y.open) };
}

/** `.select(...).from(orders).where(...)`, `.from("orders")` of Supabase, Kysely's `.selectFrom("orders")`. */
function builder(x, s, c, verb, args, add) {
  if (!args[0]) return;
  const after = chain(s, s.match[c.open]);
  const end = after.filter((y) => y.close > 0).at(-1)?.close ?? s.match[c.open];
  const word = /^["'`](\w+)(?:\s+as\s+\w+)?["'`]$/.exec(s.code.slice(...args[0]))?.[1];
  const names = after.filter((y) => /[jJ]oin$/.test(y.name)).map((y) => s.code.slice(y.open, y.close)).join(" ");
  if (verb === "from" && !word) {
    const name = s.bare.slice(...args[0]).split(".").at(-1);
    if (!x.drizzle.has(name)) return;
    const dot = back(s.bare, s.bare.lastIndexOf(".", c.open));
    const o = s.bare[dot - 1] === ")" ? s.match[dot - 1] : -1;
    const sel = o >= 0 ? nameBefore(s.bare, o) : null;
    if (!sel || !/^(?:.*\.)?select(?:Distinct)?$/.test(sel.name) && !/select(?:Distinct)?$/.test(s.bare.slice(Math.max(0, o - 20), o))) return;
    const w = after.find((y) => y.name === "where");
    const picks = pieces(s, o)[0];
    let from = sel.from;
    // the statement starts at its receiver, over a call: useDb()\n.select(...)
    for (let i = 0; i < 4 && s.bare[back(s.bare, from) - 1] === "."; i++) {
      const e = back(s.bare, back(s.bare, from) - 1);
      if (s.bare[e - 1] !== ")" || s.match[e - 1] < 0) break;
      const up = nameBefore(s.bare, s.match[e - 1]);
      if (!up.name) break;
      from = up.from;
    }
    add({ at: from, end, table: name, op: "read", many: !after.some((y) => y.name === "get") && !/^\s*const\s+\[/.test(s.bare.slice(s.bare.lastIndexOf("\n", from - 1) + 1, from + 40)), picks: picks ? s.code.slice(...picks) : null, joins: names, ...(w ? drizzled(s, ...(pieces(s, w.open)[0] ?? [w.open, w.open])) : {}) });
    return;
  }
  if (!word) return;
  const eqs = after.filter((y) => /^(?:eq|where|match)$/.test(y.name)).map((y) => pieces(s, y.open));
  const open = after.some((y) => /^(?:or|filter|in|contains|not|match|whereRef|\$if|whereExists)$/.test(y.name)) || eqs.some((l) => l.length < 2);
  const conds = eqs.filter((l) => l.length >= 2 && (l.length === 2 || /^["'`]=["'`]$/.test(s.code.slice(...l[1])))).map((l) => ({ key: s.code.slice(...l[0]).replace(/["'`]/g, "").split(".").at(-1), from: l.at(-1)[0], to: l.at(-1)[1], fixed: fixed(s, ...l.at(-1)) }));
  if (verb === "from") {
    // Supabase answers by its row rules, which another set reads, unless the key that skips them is used
    if (!/service_?role/i.test(s.code) && !importsOf(x.repo.code, s.file).some((p) => /service_?role/i.test(x.repo.code.files.get(p) ?? "") && /admin|service/i.test(p + c.name))) return;
    const put = after.find((y) => /^(?:update|insert|upsert|delete)$/.test(y.name));
    const sel = after.find((y) => y.name === "select");
    const data = put && put.name !== "delete" ? pieces(s, put.open)[0] : null;
    const cols = sel ? s.code.slice(sel.open + 1, sel.close).trim() : "";
    add({ at: c.at, end, table: word, op: !put ? "read" : put.name === "upsert" ? "insert" : put.name, conds, open, picks: !cols || /^["'`]\s*\*\s*["'`]/.test(cols) ? null : cols, data, set: data && s.bare[data[0]] === "{" ? entries(s, data[0]).map((e) => e.key ?? "...") : [], many: !put && !after.some((y) => /single/i.test(y.name)) });
    return;
  }
  const sel = after.filter((y) => y.name === "select");
  const put = after.find((y) => y.name === "set");
  const data = put ? pieces(s, put.open)[0] : null;
  add({ at: c.at, end, table: word, op: verb === "selectFrom" ? "read" : verb === "updateTable" ? "update" : "delete", conds, open, joins: names, picks: after.some((y) => y.name === "selectAll") || !sel.length ? null : sel.map((y) => s.code.slice(y.open, y.close)).join(" "), data, set: data && s.bare[data[0]] === "{" ? entries(s, data[0]).map((e) => e.key ?? "...") : [], many: verb === "selectFrom" && !after.some((y) => /TakeFirst/.test(y.name)) });
}

function knex(s, c, table, add) {
  const after = chain(s, s.match[c.open]);
  const conds = [];
  let open = after.some((y) => /^(?:whereRaw|whereIn|whereExists|modify|orWhere\w*|whereNot\w*|join\w*|whereNull|andWhereRaw|where\w*Raw)$/.test(y.name) && !/^(?:whereNull|whereNot)$/.test(y.name));
  for (const y of after.filter((z) => /^(?:where|andWhere)$/.test(z.name))) {
    const l = pieces(s, y.open);
    if (l.length === 1) {
      const w = where(s, { from: l[0][0], to: l[0][1] });
      conds.push(...w.conds);
      open ||= w.open;
    } else if (l.length >= 2) conds.push({ key: s.code.slice(...l[0]).replace(/["'`]/g, "").split(".").at(-1), from: l.at(-1)[0], to: l.at(-1)[1], fixed: fixed(s, ...l.at(-1)) || l.length > 2 && !/^["'`]=["'`]$/.test(s.code.slice(...l[1])) });
  }
  const put = after.find((y) => /^(?:update|insert|del|delete)$/.test(y.name));
  const sel = after.filter((y) => /^(?:select|first|column|pluck|count|sum)$/.test(y.name) && y.close > y.open + 1);
  const data = put && /update|insert/.test(put.name) ? pieces(s, put.open)[0] : null;
  const picks = sel.map((y) => s.code.slice(y.open + 1, y.close)).join(" ");
  add({ at: c.at, end: after.filter((y) => y.close > 0).at(-1)?.close ?? s.match[c.open], table, op: !put ? "read" : /del/.test(put.name) ? "delete" : put.name, conds, open, picks: !picks || /\*/.test(picks) ? null : picks, data, set: data && s.bare[data[0]] === "{" ? entries(s, data[0]).map((e) => e.key ?? "...") : [], many: !put && !after.some((y) => y.name === "first") });
}

/** SQL written in the code: each statement with the values it is given. */
function asked(s, add) {
  let last = -1;
  for (const m of s.code.matchAll(/(["'`])\s{0,20}(?:select|update|delete\s+from|insert\s+into)\b/gi)) {
    const a = m.index;
    if (a < last || s.bare[a] !== m[1]) continue;
    let e = a + 1;
    const exprs = [];
    let sql = "";
    const stop = Math.min(s.code.length, a + 8000);
    for (; e < stop; e++) {
      const c = s.code[e];
      if (c === m[1] && s.bare[e] === c) break;
      if (m[1] === "`" && c === "$" && s.bare[e] === "$" && s.code[e + 1] === "{" && s.match[e + 1] > 0) {
        exprs.push([skip(s.bare, e + 2), back(s.bare, s.match[e + 1])]);
        sql += ` :e${exprs.length - 1} `;
        e = s.match[e + 1];
      } else sql += c;
    }
    if (e >= stop) continue;
    last = e;
    statement(s, a, e, sql, exprs, add);
  }
}

function statement(s, a, e, sql, exprs, add) {
  // where its values are: tagged (sql`...`), beside it ([id]), or on what is called with it (.get(id))
  let open = s.opens[lowest(s.opens, a) - 1] ?? -1;
  while (open >= 0 && s.match[open] < e) open = s.around[open];
  const uses = [];
  const tagged = isWord(s.bare[a - 1]) || s.bare[a - 1] === ">";
  const own = open >= 0 && s.bare[open] === "(" ? pieces(s, open) : [];
  const mine = own.findIndex(([p, q]) => p <= a && e < q && s.bare.slice(p, a).trim() === "");
  const list = (r) => (r ? (s.bare[r[0]] === "[" ? pieces(s, r[0]) : s.bare[r[0]] === "{" ? entries(s, r[0]) : [r]) : null);
  if (mine >= 0) {
    const callee = nameBefore(s.bare, open).name;
    if (/(?:^|\.)prepare$/.test(callee)) {
      const run = chain(s, s.match[open]).filter((y) => /^(?:get|all|run|first|bind|iterate|raw)$/.test(y.name) && y.open > 0);
      const kept = /(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{0,160})?=\s*(?:await\s+)?$/.exec(s.bare.slice(Math.max(0, nameBefore(s.bare, open).from - 260), nameBefore(s.bare, open).from))?.[1];
      if (run.length) uses.push({ at: a, values: pieces(s, (run.find((y) => y.name === "bind") ?? run[0]).open), end: run.at(-1).close });
      else if (kept) for (const c of everyCall(s)) {
        const p = c.name.split(".");
        if (p.length === 2 && p[0] === kept && /^(?:get|all|run|first|bind)$/.test(p[1]) && uses.length < 12) uses.push({ at: c.at, values: pieces(s, c.open), end: s.match[c.open] });
      }
    } else uses.push({ at: a, values: list(own[mine + 1]), end: s.match[open] });
  } else if (tagged) uses.push({ at: a, values: [], end: e });
  else {
    // const text = "SELECT ..."; pool.query(text, [id])
    const kept = /(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{0,60})?=\s*$/.exec(s.bare.slice(Math.max(0, a - 160), a))?.[1];
    if (kept) for (const c of everyCall(s)) if (c.open > e && /(?:query|execute|one|oneOrNone|any|many|get|all|run|raw)$/.test(c.name) && uses.length < 6) {
      const l = pieces(s, c.open);
      if (l[0] && s.bare.slice(...l[0]) === kept && def(s, kept, c.open)?.from === a) uses.push({ at: a, values: list(l[1]), end: s.match[c.open] });
    }
  }
  if (!uses.length) uses.push({ at: a, values: null, end: e });

  let t = sql.replace(/--[^\n]*/g, " ").replace(/["`[\]]/g, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 6 && t.includes("("); i++) t = t.replace(/\b(now|current_date|current_timestamp)\s?\(\)/gi, "$1").replace(/\([^()]*\)/g, (g) => (/:e\d+|\$\d|\?|@\w/.test(g) ? " <in> " : " <fn> "));
  const op = /^(select|update|delete|insert)/i.exec(t)?.[1].toLowerCase();
  const table = (op === "select" ? /\bfrom (?:only )?(?:\w+\.)?(\w+)/i : op === "update" ? /^update (?:only )?(?:\w+\.)?(\w+)/i : op === "delete" ? /^delete from (?:\w+\.)?(\w+)/i : /^insert into (?:\w+\.)?(\w+)/i).exec(t)?.[1];
  if (!table) return;
  const w = t.search(/\bwhere\b/i);
  const head = w < 0 ? t.replace(/\b(?:limit|order by|returning)\b.*$/i, "") : t.slice(0, w);
  const tail = w < 0 ? "" : t.slice(w + 5).replace(/\b(?:order by|group by|limit|returning|for update|on conflict|having|offset)\b.*$/i, "");
  // which value a mark stands for: the n-th of the list, or a name
  let n = (t.slice(0, w < 0 ? 0 : w).match(/\?/g) ?? []).length;
  const at = (mark, values) => {
    if (/^:e/.test(mark)) return exprs[+mark.slice(2)] ?? null;
    if (!values) return null;
    if (/^\$\d/.test(mark)) return values[+mark.slice(1) - 1] ?? null;
    if (mark === "?") return values[n++] ?? null;
    return values.find((v) => v.key === mark.slice(1)) ?? null;
  };
  const from = op === "select" ? t.search(/\bfrom\b/i) : -1;
  const picks = op === "select" ? t.slice(6, from) : null;
  const between = op === "select" ? t.slice(from, w < 0 ? undefined : w) : "";
  for (const u of uses) {
    n = (t.slice(0, w < 0 ? 0 : w).match(/\?/g) ?? []).length;
    const conds = [];
    let wide = /\bor\b|\bnot\b|\bexists\b|<in>|\bunion\b/i.test(tail) || /:e\d+|\$\d|\?|@\w/.test(between.replace(/<in>/g, "?"));
    for (const p of tail.split(/\band\b/i)) {
      const c = /^\s*(?:(\w+)\.)?(\w+)\s*(?:::\s*\w+)?\s*(=|<=|>=|<>|!=|<|>|\bis\b|\b(?:i?like)\b)\s*(.+?)\s*$/i.exec(p);
      if (!c) {
        if (p.trim()) wide = true;
        continue;
      }
      const mark = /^(:e\d+|\$\d+|\?|[:@]\w+)(?:::\s*\w+)?$/.exec(c[4])?.[1];
      if (mark) {
        const v = at(mark, u.values);
        conds.push({ key: c[2], from: v ? (v[0] ?? v.from) : -1, to: v ? (v[1] ?? v.to) : -1, fixed: c[3] !== "=" });
      } else if (/^(?:'[^']*'|-?[\d.]+|true|false|null|not null|now|current_\w+)\b/i.test(c[4])) conds.push({ key: c[2], from: -1, to: -1, fixed: true });
      else wide = true;
    }
    const star = picks !== null && /(?:^|[\s,])(?:\w+\.)?\*(?:\s*(?:,|$))/.test(picks);
    const set = op === "update" ? [...head.replace(/^.*?\bset\b/i, ",").matchAll(/(?:^|,)\s*(?:\w+\.)?(\w+)\s*=/g)].map((y) => y[1]) : [];
    add({ at: u.at, end: u.end, table, op: op === "select" ? "read" : op, conds, open: wide, picks: star || picks === null ? null : picks.replace(/:e\d+/g, (y) => ` ${text(s, exprs[+y.slice(2)])} `), set, many: !/\blimit 1\b/i.test(t) && w < 0, joins: between, sql: true });
  }
}
/** What a piece of a statement stands for: the constant list of columns it is a name of, or the name. */
function text(s, r) {
  const t = r ? s.code.slice(...r) : "";
  const d = /^[\w$]+$/.test(t) ? def(s, t, r[0]) : null;
  return d?.whole ? s.code.slice(d.from, Math.min(d.to, d.from + 600)) : t;
}
/** The first bracket at or after a place. */
function lowest(opens, i) {
  let a = 0;
  let b = opens.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (opens[m] < i) a = m + 1;
    else b = m;
  }
  return a;
}

// ------------------------------------------------------------------------------------------------ the ways in

const EXPORTED = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|const)\b[^\n]*$/;
const parent = (p) => p.replace(/\/?[^/]*$/, "");
/** The address a route file answers, as `/api/orders/:id`, or null. */
function address(file) {
  const m = /(?:^|\/)app\/(?:(.*)\/)?(?:route|page)\.[jt]sx?$/.exec(file) ?? /(?:^|\/)pages\/(api\/.*)\.[jt]sx?$/.exec(file) ?? /(?:^|\/)server\/((?:api|routes)\/.*)\.[jt]s$/.exec(file) ?? /(?:^|\/)src\/routes\/(?:(.*)\/)?\+(?:server|page\.server|layout\.server)\.[jt]s$/.exec(file);
  if (!m) return null;
  let list = (m[1] ?? "").split("/").filter((p) => p && !/^\(.*\)$/.test(p) && !p.startsWith("@"));
  if (/(?:^|\/)server\/(?:api|routes)\//.test(file)) list = list.map((p, i) => (i === list.length - 1 ? p.replace(/\.(?:get|post|put|patch|delete)$/i, "") : p)).filter((p, i) => i || p !== "routes");
  if (list.at(-1) === "index") list.pop();
  return `/${list.map((p) => (/^\[\[?\.\.\./.test(p) ? ":rest*" : /^\[/.test(p) ? `:${p.replace(/[[\]]/g, "")}` : p)).join("/")}`;
}

/**
 * Every function a request reaches: [{ s, fn, kind, name, way, guards, open }]. `guards`: what is written in front of
 * it, as text; `open`: where its line is (the call it is given to, when it has one).
 */
function handlersOf(x, s) {
  if (s.handlers) return s.handlers;
  const out = (s.handlers = []);
  const { file, bare, code } = s;
  const add = (fn, kind, o = {}) => out.some((h) => h.fn === fn) || out.push({ s, fn, kind, name: o.name ?? fn.name, way: o.way ?? address(file), guards: o.guards ?? "", method: o.method ?? null, at: o.at ?? fn.at });
  const isRoute = /(?:^|\/)app\/(?:.*\/)?route\.[jt]sx?$/.test(file) || /(?:^|\/)\+server\.[jt]s$/.test(file);
  const isPageServer = /(?:^|\/)\+(?:page|layout)\.server\.[jt]s$/.test(file);
  const inPages = /(?:^|\/)pages\/api\//.test(file);
  const nitro = /(?:^|\/)server\/(?:api|routes)\//.test(file);
  const remix = !isRoute && /["'](?:react-router|@remix-run\/[\w-]+|@react-router\/[\w-]+)["']|\+types\//.test(code);
  const actions = isPageServer ? def(s, "actions", bare.length) : null;
  const graph = /\b(?:Query|Mutation|Queries|Mutations)\b/.test(bare) && !/\bcreateTRPC|useQuery|useMutation/.test(bare);
  const page = /(?:^|\/)pages\/(?!api\/)/.test(file) && /\bgetServerSideProps\b/.test(bare);
  // export default withAuth(handler), export const GET = withAuth(list), export { handler as GET }
  if (isRoute || inPages) {
    for (const m of bare.matchAll(inPages ? /\bexport\s+(default)\s+([\w$.]+)\s*\(/g : /\bexport\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*(?::[^=\n]{1,100})?=\s*([\w$.]+)\s*\(/g)) {
      const list = pieces(s, m.index + m[0].length - 1);
      const named = list.map(([a, b]) => s.byName.get(bare.slice(a, b))).filter(Boolean);
      if (named.length === 1) add(named[0], "http", { name: m[1], method: m[1] === "default" ? null : m[1], guards: `${m[2]} ${list.map(([a, b]) => code.slice(a, b)).join(" , ")}`.slice(0, 2000) });
    }
    for (const m of isRoute ? bare.matchAll(/\bexport\s*\{([^{}]{1,300})\}/g) : []) for (const y of m[1].matchAll(/([\w$]+)\s+as\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) if (s.byName.has(y[1])) add(s.byName.get(y[1]), "http", { name: y[2], method: y[2] });
  }
  for (const fn of s.fns) {
    // what the function is given to: withAuth(async (req) => ...), router.get("/x", auth, async (req, res) => ...)
    const callee = fn.call >= 0 ? nameBefore(bare, fn.call) : null;
    const lead = (i) => bare.slice(Math.max(0, i - 200), i);
    if (isRoute) {
      const own = METHODS.test(fn.name ?? "") && fn.up === -1 ? fn.name : null;
      const wrapped = !own && callee ? /\bexport\s+const\s+(GET|POST|PUT|PATCH|DELETE)\s*(?::[^=]{1,100})?=\s*$/.exec(lead(callee.from))?.[1] : null;
      if (own || wrapped) add(fn, "http", { name: own ?? wrapped, method: own ?? wrapped, guards: wrapped ? callee.name : "", at: own ? fn.at : callee.from });
      continue;
    }
    if (isPageServer) {
      if (fn.name === "load" && fn.up === -1) add(fn, "load");
      else if (actions && inside([actions.from, actions.to], fn.at) && (s.around[fn.at] === actions.from || (callee && s.around[fn.call] === actions.from))) add(fn, "form", { method: "POST" });
      continue;
    }
    if (inPages) {
      if (fn.name === "default" || s.byName.get("default") === fn || (callee && /\bexport\s+default\s*$/.test(lead(callee.from)))) add(fn, "http", { guards: callee?.name ?? "" });
      continue;
    }
    if (nitro && callee && /^(?:define\w*|event|cached\w*)(?:Handler|EventHandler)$/i.test(callee.name)) {
      add(fn, "nitro", { guards: callee.name, method: /\.(get|post|put|patch|delete)\.[jt]s$/i.exec(file)?.[1].toUpperCase() ?? null });
      continue;
    }
    if (remix && /^(?:loader|action|clientLoader)$/.test(fn.name ?? "") && fn.up === -1 && fn.name !== "clientLoader") {
      add(fn, fn.name === "loader" ? "load" : "form", { way: null });
      continue;
    }
    if (page && fn.name === "getServerSideProps") {
      add(fn, "load", { guards: fn.wrapped ?? "", way: null });
      continue;
    }
    // export const remove = authAction.schema(input).action(async ({ parsedInput, ctx }) => ...), withUser(input, async (data) => ...)
    if (s.server && callee && !fn.name?.startsWith("use") && !fnAt(s, fn.at)) {
      const m = made(s, fn);
      if (m) {
        add(fn, "made", { name: m.name, method: "POST", way: null, guards: m.text });
        continue;
      }
    }
    if (graph && fn.params[1] > fn.params[0]) {
      const m = resolver(s, fn, callee);
      if (m) {
        add(fn, "graph", { name: m.name, method: m.of === "Query" ? "GET" : "POST", way: null, guards: m.guards });
        continue;
      }
    }
    if (s.server && fn.up === -1 && fn.name && EXPORTED.test(bare.slice(Math.max(0, fn.at - 200), fn.at))) {
      add(fn, "action", { method: "POST", way: null });
      continue;
    }
    if (fn.block && /^\s*["']use server["']/.test(code.slice(fn.body[0], fn.body[0] + 60))) {
      add(fn, "action", { method: "POST", way: null });
      continue;
    }
    if (/(?:^|\/)app\/(?:.*\/)?page\.[jt]sx?$/.test(file)) {
      if (fn.up === -1 && s.byName.get("default") === fn) add(fn, "page");
      continue;
    }
    if (callee) {
      const verb = /(?:^|\.)(get|post|put|patch|delete|all)$/.exec(callee.name)?.[1];
      if (verb && (callee.name !== verb || (callee.open && chained(s, callee.from)))) {
        const list = pieces(s, fn.call);
        const way = /^["'`]([^"'`]*)["'`]$/.exec(code.slice(...(list[0] ?? [0, 0])))?.[1];
        const me = list.findIndex(([a, b]) => a <= fn.at + 6 && fn.body[1] <= b + 1);
        if (way !== undefined && /^(?:\/|\*|$)/.test(way) && me > 0 && !/axios|http|client|fetch|agent|request|cache|redis|nock|server\.use/i.test(callee.name)) {
          add(fn, "router", { way, method: verb.toUpperCase(), at: callee.from, guards: list.slice(1, me).map(([a, b]) => code.slice(a, b)).join(" , "), name: null });
          out.at(-1).router = callee.name.split(".").slice(0, -1).join(".");
          out.at(-1).call = fn.call;
        }
        continue;
      }
      const steps = /(?:^|\.)(query|mutation)$/.exec(callee.name)?.[1];
      if (steps) {
        const from = Math.max(0, fn.call - 3000);
        const before = bare.slice(from, fn.call);
        const head = [...before.matchAll(/([\w$]+)\s*:\s*([\w$.]*[pP]rocedure\b)/g)].at(-1);
        if (head) {
          add(fn, "trpc", { name: head[1], guards: `${head[2]} ${before.slice(head.index + head[0].length)}`, method: steps === "mutation" ? "POST" : "GET", at: from + head.index, way: null });
          continue;
        }
      }
    }
    // Nest: @Get(":id") findOne(@Param("id") id: string)
    if (fn.name && fn.up >= 0 && bare[fn.up] === "{" && /@Controller\b/.test(bare)) {
      const start = bare.lastIndexOf(fn.name, fn.at);
      const stop = Math.max(bare.lastIndexOf("}", start), bare.lastIndexOf(";", start), fn.up);
      const deco = code.slice(Math.max(stop, start - 600), start);
      const verb = /@(Get|Post|Put|Patch|Delete)\s*\(/.exec(deco)?.[1];
      if (verb) add(fn, "nest", { method: verb.toUpperCase(), guards: `${deco} ${code.slice(Math.max(0, bare.lastIndexOf("@Controller", start) - 400), bare.indexOf("{", bare.lastIndexOf("@Controller", start)))}`, way: `/${/@Controller\s*\(\s*["'`]([^"'`]*)/.exec(code)?.[1] ?? ""}/${/@(?:Get|Post|Put|Patch|Delete)\s*\(\s*["'`]([^"'`]*)/.exec(deco)?.[1] ?? ""}`.replace(/\/+/g, "/") });
    }
  }
  // a route that names its handler: router.get("/:id", requireUser, orders.show)
  if (/\.\s*(?:get|post|put|patch|delete)\s*(?:<[^()\n]{0,80}>)?\(/.test(bare)) for (const c of everyCall(s)) {
    const verb = /(?:^|\.)(get|post|put|patch|delete)$/.exec(c.name)?.[1];
    if (!verb || (verb === c.name && !c.loose)) continue;
    let list = pieces(s, c.open);
    let router = c.name.split(".").slice(0, -1).join(".");
    if (c.loose) {
      // router.route("/:id").get(protect, show).put(protect, save)
      const path = pathOf(s, c.at);
      if (!path) continue;
      list = [path.at, ...list];
      router = path.router;
    }
    if (!/["'`]/.test(code[list[0]?.[0]] ?? "")) continue;
    const end = list.at(-1);
    if (list.length < 2 || !end || !/^["'`]\/?[^"'`]*["'`]$/.test(code.slice(...list[0]))) continue;
    const name = /^(?:[\w$]+\(\s*)?((?:[\w$]+\.)*[\w$]+)(?:\.bind\([^)]*\))?\s*\)?$/.exec(bare.slice(...end))?.[1];
    const hit = name ? called(x, s, name) : null;
    if (hit && hit.fn.params[1] > hit.fn.params[0]) {
      const h = { s: hit.s, fn: hit.fn, kind: "router", name: null, way: code.slice(...list[0]).slice(1, -1), method: verb.toUpperCase(), at: hit.fn.at, guards: list.slice(1, -1).map(([a, b]) => code.slice(a, b)).join(" , "), router, call: c.open, front: s };
      out.push(h);
    }
  }
  return out;
}

/** A server action made by a call: { name, text }, `text` what makes it and what that is made of; or null. */
function made(s, fn) {
  let from = fn.call;
  let c = nameBefore(s.bare, from);
  const parts = [s.code.slice(from + 1, fn.at)];
  // back over the chain: base.schema(...).action(
  for (let i = 0; i < 8 && c.open; i++) {
    const e = back(s.bare, back(s.bare, c.from) - 1);
    if (s.bare[e - 1] !== ")" || s.match[e - 1] < 0) return null;
    parts.unshift(s.code.slice(s.match[e - 1], e), c.name);
    c = nameBefore(s.bare, s.match[e - 1]);
  }
  if (!c.name || c.open) return null;
  const name = /\bexport\s+const\s+([\w$]+)\s*(?::[^=\n]{1,160})?=\s*(?:await\s+)?$/.exec(s.bare.slice(Math.max(0, c.from - 260), c.from))?.[1];
  return name ? { name, text: [c.name, ...parts].join(" ").slice(0, 4000) } : null;
}

/** A field of a GraphQL Query or Mutation: { name, of, guards }, or null. */
function resolver(s, fn, callee) {
  const up = callee ? s.around[fn.call] : fn.up;
  if (!(up >= 0) || s.bare[up] !== "{" || takes(s, fn).length < 2) return null;
  const of = /(?:\b(Query|Mutation)\s*:\s*|\b(?:const|let)\s+\w*?(Query|Queries|Mutation|Mutations)(?:Resolvers?)?\s*(?::[^=\n]{1,160})?=\s*)$/.exec(s.bare.slice(Math.max(0, up - 260), up));
  const name = callee ? /([\w$]+)\s*:\s*$/.exec(s.bare.slice(Math.max(0, callee.from - 80), callee.from))?.[1] : fn.name;
  return of && name ? { name, of: /^Q/.test(of[1] ?? of[2]) ? "Query" : "Mutation", guards: callee ? `${callee.name} ${s.code.slice(fn.call + 1, fn.at)}` : "" } : null;
}

/** What a name is made of, through the files it comes from: `authAction` -> its .use(...) and those of what it extends. */
function madeOf(x, s, name, deep = 0) {
  const to = defsOf(s).has(name) ? { file: s.file, name } : imports(x, s).get(name);
  const o = to ? read(x, to.file) : null;
  const d = o ? (defsOf(o).get(to.name) ?? []).find((y) => y.whole) : null;
  if (!d) return "";
  const t = o.code.slice(d.from, Math.min(d.to, d.from + 6000));
  const base = /^\s*([\w$]+)\s*[.(]/.exec(t)?.[1];
  let all = t;
  // .use(enforceRole("ADMIN")): what that function says counts too
  for (const m of t.matchAll(/\.\s*use\s*\(\s*(?!async\b|function\b)([\w$]+)(?!\s*=>)\b/g)) {
    const hit = called(x, o, m[1]);
    all += `\n${m[1]} ${hit ? hit.s.code.slice(hit.fn.at, hit.fn.body[1]).slice(0, 4000) : defsOf(o).has(m[1]) ? madeOf(x, o, m[1], deep + 1) : "requestGuard"}`;
  }
  return base && base !== name && deep < 4 ? `${all}\n${madeOf(x, o, base, deep + 1)}` : all;
}

/** Whether a verb is called on what `new Hono()` or `Router()` gives, over the ones called before it. */
function chained(s, i) {
  for (let n = 0; n < 60; n++) {
    const e = back(s.bare, back(s.bare, i) - 1);
    if (s.bare[back(s.bare, i) - 1] !== "." || s.bare[e - 1] !== ")" || s.match[e - 1] < 0) return false;
    const up = nameBefore(s.bare, s.match[e - 1]);
    if (/(?:^|\.)(?:Hono|Router|OpenAPIHono|Elysia|express|createRouter|createApp|factory)$/.test(up.name)) return true;
    if (!up.open || !/^(?:get|post|put|patch|delete|all|use|basePath|route|onError|notFound)$/.test(up.name)) return false;
    i = up.from;
  }
  return false;
}

/** The address of `router.route("/:id").get(...)`, from the place of a verb called on it: { at, router }, or null. */
function pathOf(s, i) {
  for (let n = 0; n < 6; n++) {
    const e = back(s.bare, back(s.bare, i) - 1);
    if (s.bare[back(s.bare, i) - 1] !== "." || s.bare[e - 1] !== ")" || s.match[e - 1] < 0) return null;
    const up = nameBefore(s.bare, s.match[e - 1]);
    if (/\.route$/.test(up.name)) return { at: pieces(s, s.match[e - 1])[0] ?? null, router: up.name.replace(/\.route$/, "") };
    if (!/^(?:get|post|put|patch|delete|all)$/.test(up.name)) return null;
    i = up.from;
  }
  return null;
}

const routerCovers = (pattern, way) => pattern === null || /^\/?\*?$/.test(pattern) || way === pattern || way.startsWith(`${pattern.replace(/\/?\*.*$/, "").replace(/\/$/, "")}/`) || way === pattern.replace(/\/?\*.*$/, "");

const push = (map, k, v) => (map.has(k) ? map.get(k).push(v) : map.set(k, [v]));
/** What is put in front of routers: { uses: Map(file -> [{ at, path, text }]), mounts: Map(child file -> [{ s, at, path, guards }]) }. */
function fronts(x) {
  if (x.fronts) return x.fronts;
  const uses = new Map();
  const mounts = new Map();
  for (const [file, text] of x.repo.code.files) {
    if (!JS.test(file) || TOOLING.test(file) || !/\.(?:use|route|register|addHook)\s*(?:<[^()\n]{0,80}>)?\(/.test(text)) continue;
    const s = read(x, file);
    if (!s) continue;
    for (const c of everyCall(s)) {
      const verb = /\.(use|route|register|addHook)$/.exec(c.name)?.[1];
      if (!verb) continue;
      const list = pieces(s, c.open);
      if (!list.length) continue;
      const path = verb === "addHook" ? null : /^["'`]([^"'`]*)["'`]$/.exec(s.code.slice(...list[0]))?.[1] ?? (verb === "register" ? /\bprefix\s*:\s*["'`]([^"'`]*)/.exec(s.code.slice(...(list[1] ?? [0, 0])))?.[1] ?? "" : null);
      const rest = verb === "register" ? list.slice(0, 1) : verb === "addHook" ? list.slice(1) : list.slice(path === null ? 0 : 1);
      const names = rest.map(([a, b]) => /^([\w$.]+)(?:\s*\(|$)/.exec(s.bare.slice(a, b))?.[1] ?? null);
      const inline = rest.length ? /^require\s*\(\s*["'`]([^"'`\n]+)["'`]\s*\)$/.exec(s.code.slice(...rest.at(-1)))?.[1] : null;
      const child = inline ? { file: resolveImport(x.repo.code, file, inline) } : names.length ? imports(x, s).get((names.at(-1) ?? "").split(".")[0]) : null;
      const router = child?.file && routes(x, child.file) ? child.file : null;
      const guards = rest.slice(0, router ? -1 : undefined).map(([a, b]) => s.code.slice(a, Math.min(b, a + 4000))).join(" , ");
      if (router) push(mounts, router, { s, at: c.at, path: path ?? "", guards });
      if (guards) push(uses, file, { at: c.at, path, text: guards });
    }
  }
  return (x.fronts = { uses, mounts });
}
const routes = (x, file) => {
  const t = x.repo.code.files.get(file) ?? "";
  return /\.\s*(?:get|post|put|patch|delete|route)\s*(?:<[^()\n]{0,120}(?:\{[^{}\n]{0,200}\}[^()\n]{0,60})?>)?\(\s*["'`\n]/.test(t) || /export\s+default\s+(?:async\s+)?function\s+\w*[rR]outes?\b/.test(t);
};

/** Everything in front of a router's handler, as text, with the files it is written in: { text, bodies }. */
function inFront(x, h) {
  if (h.inFront) return h.inFront;
  const list = [{ s: h.front ?? h.s, text: h.guards }];
  if (h.kind === "router") {
    const { uses, mounts } = fronts(x);
    const climb = (s, at, way, deep) => {
      for (const u of uses.get(s.file) ?? []) if ((u.at < at || deep) && routerCovers(u.path, way)) list.push({ s, text: u.text });
      if (deep < 4) for (const m of (mounts.get(s.file) ?? []).slice(0, 4)) {
        list.push({ s: m.s, text: m.guards });
        h.path ??= `${m.path}${way}`.replace(/\/+/g, "/");
        climb(m.s, m.at, `${m.path}${way}`.replace(/\/+/g, "/"), deep + 1);
      }
    };
    climb(h.front ?? h.s, h.call ?? h.at, h.way ?? "", 0);
  }
  let text = list.map((y) => y.text).join(" , ");
  const bodies = [];
  // requireAuth("admin"), withAuth(handler, ["support"]): a role, handed to a check that takes any
  const named = /["'`](?:super_?)?(?:admin|staff|manager|owner|support|editor|moderator|operator)s?["'`]/i.test(text);
  if (named) text += " hasRole";
  if (h.kind === "made" || h.kind === "trpc") bodies.push(madeOf(x, h.s, /^[\w$]+/.exec(h.guards)?.[0] ?? ""));
  for (const { s, text: t } of list) for (const m of t.matchAll(/(?<![\w$."'`])([A-Za-z_$][\w$]*(?:\.[\w$]+)?)/g)) {
    const hit = bodies.length < 30 ? called(x, s, m[1]) : null;
    if (hit) bodies.push(hit.s.code.slice(hit.fn.at, hit.fn.body[1]).slice(0, 4000));
  }
  // if (opts.roles && ...): asked only where roles are handed to it
  const said = bodies.join("\n").replace(named ? /(?!)/ : /\bif\s{0,3}\(\s{0,3}(?:[\w$]+\s{0,3}\??\.\s{0,3})?(?:roles?|allowedRoles|requiredRoles?|permissions?)\s{0,3}(?:\??\.\s{0,3}length\s{0,3}(?:>\s{0,3}0\s{0,3})?)?&&[^\n]{0,300}/g, "");
  return (h.inFront = { text, bodies: said });
}

// ------------------------------------------------------------------------------------------------ who is asking

/** A call that says who is signed in: getUser(), auth(), requireMember(), getServerSession(options), parent() of a layout. */
const SAYS = /^(?:.*\.)?(?:auth|session|parent|protect|currentUser|current_user|validateRequest|getAuth|getIronSession|useSession|(?:get|require|load|read|fetch|resolve|current|ensure|verify|check|assert|with|must|need|authenticate|authorize|validate|decode)(?:[A-Z]\w*)?(?:Auth|Session|User|Member|Staff|Agent|Admin|Login|SignedIn|LoggedIn|Account|Token|Jwt|JWT|Viewer|Customer|Identity|Principal|Employee|Owner|Profile|Me)\w*|authenticate|requireAuth\w*|jwtVerify|verifyToken|verifyJwt|getUserSession|getClaims)$/;
/** The signed-in person as the framework hands them on. */
const HELD = String.raw`(?:(?:req|request|ctx|context|locals|event|c|res)\s*\??\.\s*)(?:locals\s*\??\.\s*|context\s*\??\.\s*|state\s*\??\.\s*|session\s*\??\.\s*|auth\s*\??\.\s*|raw\s*\??\.\s*)?(?:(?:user|session|staff|member|account|agent|customer|viewer|currentUser|admin|tenant|org|merchant|employee|patient|student|teacher|driver|owner|client|profile|person|principal|company|team|workspace|shop)(?:Id|ID|_id)?|auth|uid|claims|jwtPayload|tokenPayload)\b|\blocals\s*\??\.\s*[\w$]+|\bc\s*\.\s*(?:get|var)\b`;
/** Names that are the signed-in person, unless the request said them: `const userId = formData.get("userId")` is somebody else. */
const BARE = ["userId", "sessionUser", "currentUser"];
const KNOWN = new RegExp(`${HELD}|\\bparent\\s*\\(\\s*\\)|\\b(?:protected|authed|private|auth|member|user|signedIn|loggedIn)Procedure\\b|AuthGuard|\\bUseGuards\\b|@CurrentUser|\\b(?:auth|currentUser|getServerSession|getServerAuthSession|validateRequest|getUserSession|getAuth)\\s*\\(|\\b(?:get|require|load|read|ensure|verify|check|with|is|must|authenticate|authorize)(?:[A-Z]\\w*)?(?:Auth|Session|User|Member|Staff|Agent|Admin|Login|SignedIn|LoggedIn|Token|Jwt|Viewer|Customer|Employee|Authenticated|Merchant)\\w*|\\b(?:signedIn|loggedIn|authenticate|authMiddleware|requireLogin|passport|jwtVerify|isAuthenticated|protect|auth)\\b|\\b(?:auth|authed|authenticated|authorized|protected|private|secure|user|signedIn|loggedIn)(?:Server)?(?:Action|Client)\\w*|\\b\\w+With(?:Auth|User|Session)\\b`);
const ROLE = /\broles?\b|\bisAdmin\b|\bis_admin\b|\bisStaff\b|\bis_staff\b|hasRole|[pP]ermission|\bability\b|\bADMIN\b|[sS]uper_?[uU]ser|(?:require|assert|ensure|check|verify|is|only|must(?:Be)?|with|need)_?(?:[A-Z]\w*)?(?:Admin|Staff|Owner|Manager|Role|Editor|Moderator|Operator|Superuser)\b|(?:admin|staff|owner|manager|moderator|editor)s?(?:Procedure|Only)|@Roles/;
/** What a check of whose record it is looks like by its name. */
const TIES = /\b(?:\w*(?:[oO]wn(?:s|ed|er|ership)?(?=[A-Z(]|\b)|[aA]ccess(?!Token)|[bB]elong|[pP]olicy|[pP]ermission|[aA]llowed|[aA]uthori[sz]e(?!d?User)|[sS]cope[dF]?|[aA]bility|[mM]embership)\w*|can[A-Z]\w*|is(?:Member|Participant)\w*)\s*\(/;

/**
 * Whether the handler does anything with the signed-in person besides asking that there is one: compares, looks up,
 * passes on. A name shown on the page and a "changed by" column are nothing; what is not understood counts as a use.
 */
function usesPerson(x, s, fn, ids) {
  let from = fn.body[0];
  const to = fn.body[1];
  const t = s.bare.slice(from, to).split("");
  const wipe = (a, b) => {
    for (let i = Math.max(0, a - from); i < Math.min(t.length, b - from); i++) if (t[i] !== "\n") t[i] = " ";
  };
  const people = new Set();
  // names the function is handed: (req, { user }), ({ ctx }), (session)
  for (const list of takes(s, fn)) for (const p of list) if (/^(?:user|session|auth|staff|member|agent|account|viewer|currentUser|me|claims|userId|admin|customer|employee|jwt|tokenPayload)$/i.test(p.name) || /User|Session|Principal/.test(p.deco ?? "")) people.add(p.name);
  const sentHere = new Set(ids);
  sentHere.top = true;
  for (const n of BARE) {
    const d = def(s, n, to - 1);
    if (!ids.includes(n) && !(d && inside([from, to], d.at) && fromRequest(x, s, d.from, d.to, sentHere))) people.add(n);
  }
  const touches = (text) => /(?<![\w$])params\b|(?<![\w$])(?:slug|body|input|formData|form)\b/.test(text) || ids.some((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, "\\$")}(?![\\w$])`).test(text));
  for (const list of defsOf(s).values()) for (const d of list) {
    if (!inside([from, to], d.at)) continue;
    const e = s.bare.slice(d.from, d.to);
    const call = /^(?:await\s+)?([\w$.?!]+)\s*(?:<[^()]{0,80}>)?\(/.exec(e.trim())?.[1]?.replace(/[?!]/g, "");
    const held = new RegExp(`^(?:await\\s+)?(?:${HELD})`).test(e.trim());
    if (held && !call) (people.add(d.name), wipe(d.at, d.to));
    else if (call && (SAYS.test(call) || held)) {
      // requireMember(orgId): it is asked about this very record
      if (touches(e.slice(e.indexOf("(")).replace(/\b(?:req|request|event|headers\(\)|cookies\(\))\b/g, "")) && !/^c\.get$/.test(call)) return true;
      people.add(d.name);
      wipe(d.at, d.to);
    }
  }
  for (const c of callsIn(s, from, to)) {
    if (SAYS.test(c.name) && !/^\s*(?:const|let)\b/.test(s.bare.slice(s.bare.lastIndexOf("\n", c.at) + 1, c.at))) {
      if (touches(s.bare.slice(c.open, s.match[c.open]).replace(/\b(?:req|request|event)\b/g, ""))) return true;
      wipe(c.at, s.match[c.open] + 1);
    }
    if (/^(?:console|logger|log)\.\w+$|(?:^|\.)log\.\w+$|^(?:audit|logger|track|capture)\w*$/.test(c.name)) wipe(c.open, s.match[c.open]);
  }
  const who = `(?:${HELD}${people.size ? `|(?<![\\w$.])(?:${[...people].map((n) => n.replace(/\$/g, "\\$")).join("|")})(?![\\w$])` : ""})`;
  const path = `${who}(?:\\(\\s*\\))?(?:\\s*[?!]?\\.\\s*(?:user|session|data|id|userId|sub))*`;
  let b = t.join("");
  // if (!user) return ...; if (!session?.user) ...
  const bits = new RegExp(`${path}|\\b(?:null|undefined|typeof)\\b|[\\s!()&|=?]`, "g");
  for (const m of [...b.matchAll(/(?<![\w$])if\s{0,3}\(/g)]) {
    const o = from + m.index + m[0].length - 1;
    const e = s.match[o];
    if (e > o && e - o < 400 && !b.slice(o + 1 - from, e - from).replace(bits, "")) b = b.slice(0, o - from) + " ".repeat(e - o) + b.slice(e - from);
  }
  b = b.replace(new RegExp(`(?<![\\w$])\\w*(?:By|_by|actor)(?:_?[iI]d)?\\s*:\\s*${who}(?:\\s*[?!]?\\.\\s*[\\w$]+)*`, "g"), (m) => " ".repeat(m.length));
  b = b.replace(new RegExp(`${path}\\s*[?!]?\\.\\s*(?:name|fullName|firstName|displayName|username|image|avatar|avatarUrl|locale|timezone|theme|language)\\b`, "g"), (m) => " ".repeat(m.length));
  // return { invoice, user }, { me: user.id }: shown, not compared
  for (const c of [...b.matchAll(/\breturn\s*(?=\{)|\b(?:json|send|render)\s*\(\s*(?=\{)/g)]) {
    const o = from + c.index + c[0].length;
    if (s.match[o] < 0) continue;
    for (const e of entries(s, o)) if (e.key && !e.method && new RegExp(`^${who}(?:\\s*[?!]?\\.\\s*[\\w$]+)*$`).test(s.bare.slice(e.from, e.to))) b = b.slice(0, e.from - from) + " ".repeat(e.to - e.from) + b.slice(e.to - from);
  }
  if (new RegExp(who).test(b)) return true;
  // the whole request handed to something of the project's own: it may look there
  for (const c of callsIn(s, from, to)) {
    if (/(?:^|\.)(?:json|parse|safeParse|parseAsync|validate\w*|readBody|readValidatedBody|getQuery|getRouterParams?|getValidatedQuery|setUserSession|getRequestURL|next|log|formData|parseForm\w*|parseMultipart\w*|handle\w*Error|send|setHeader|setResponseStatus|getHeader|getCookie)$/.test(c.name) || SAYS.test(c.name)) continue;
    if (pieces(s, c.open).some(([p, q]) => /^(?:req|request|event|ctx|context|locals|c)$/.test(s.bare.slice(p, q)))) return true;
  }
  return TIES.test(b);
}

// ------------------------------------------------------------------------------------------------ what the request says

const REQUEST = /(?<![\w$.])(?:params\b|(?:await\s+)?searchParams\b|(?:req|request)\s*\??\.\s*(?:params|query|body|nextUrl|url)\b|(?:ctx|context|event)\s*\??\.\s*(?:params|query|body|url|pathParameters|queryStringParameters|request\s*\.\s*(?:body|query|params))\b|c\s*\.\s*req\s*\.\s*(?:param|query|valid|json|parseBody)\s*\(|getRouterParams?\s*\(|getQuery\s*\(|readBody\s*\(|readValidatedBody\s*\(|getValidatedQuery\s*\(|(?:request|req)\s*\.\s*(?:json|formData)\s*\()|\.searchParams\b|(?<![\w$.])(?:formData|form|fd|data|body)\s*\.\s*get\s*\(/;

/** Whether what is written from `a` to `b` is the request's own word: from its address or body, not looked up. */
function fromRequest(x, s, a, b, tainted, deep = 0) {
  if (a < 0 || deep > 6) return false;
  const t = s.bare.slice(a, b);
  if (/\.\s*(?:find\w*|has|includes|indexOf)\s*\(/.test(t)) return false;
  if (tainted.top && REQUEST.test(t)) return true;
  if (/^\s*["'`\d]/.test(t) && !/\$\{/.test(t)) return false;
  for (const m of t.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$])(?!\s*\()(?!\s*:(?!:))/g)) {
    const d = def(s, m[1], a);
    if (d) {
      const e = s.bare.slice(d.from, d.to);
      if (queries(x, s).some((q) => d.from <= q.at && q.at < d.to)) continue;
      const call = /^(?:await\s+)?([\w$.]+)\s*(?:<[^()]{0,80}>)?\(/.exec(e.trim())?.[1];
      // the project's own function looked it up, or only read it
      if (call && !(tainted.top && REQUEST.test(e))) {
        const hit = called(x, s, call);
        if (hit && (/^await\b/.test(e.trim()) || queries(x, hit.s).some((q) => inside(hit.fn.body, q.at)))) continue;
        if (!hit && /^await\b/.test(e.trim()) && !/(?:parse|safeParse|parseAsync|validate\w*)$/.test(call)) continue;
      }
      if (fromRequest(x, s, d.from, d.to, tainted, deep + 1)) return true;
    } else if (tainted.has(m[1])) return true;
  }
  return false;
}

/** The names a handler is given that hold the request's own words. */
function saidTo(h) {
  const out = new Set();
  takes(h.s, h.fn).forEach((list, i) => {
    for (const p of list) {
      if (h.kind === "action") {
        if (!/^(?:prev\w*|_\w*|state)$/.test(p.name) || i > 0) out.add(p.name);
      } else if (h.kind === "made") {
        if (/^(?:parsedInput|input|bindArgsParsedInputs|data|formData|values|payload|args|id|\w+Id)$/.test(p.name) && p.key !== "ctx" || /^(?:parsedInput|input|data)$/.test(p.key ?? "")) out.add(p.name);
      } else if (h.kind === "graph") {
        if (i === 1) out.add(p.name);
      } else if (h.kind === "nest") {
        if (/^(?:Param|Query|Body)$/.test(p.deco ?? "")) out.add(p.name);
      } else if (/^(?:params|searchParams|input|body|query)$/.test(p.name) || /^(?:params|input|body|query)$/.test(p.key ?? "")) out.add(p.name);
    }
  });
  out.top = true;
  return out;
}

/**
 * The queries a handler reaches with the request's own words, through the project's functions three steps deep:
 * [{ q, s, fn, tainted, path: [{ s, fn, ids }], call }]. `call`: where the handler calls the first of them.
 */
function reach(x, h) {
  if (h.reach) return h.reach;
  const out = (h.reach = []);
  const seen = new Set();
  const walk = (s, fn, tainted, path, call) => {
    const key = `${s.file}:${fn.at}:${[...tainted].join()}`;
    if (seen.has(key) || seen.size > 40) return;
    seen.add(key);
    const here = [...path, { s, fn, ids: [...tainted] }];
    for (const q of queries(x, s)) if (inside(fn.body, q.at)) out.push({ q, s, fn, tainted, path: here, call });
    if (path.length >= 3) return;
    for (const c of callsIn(s, ...fn.body)) {
      if (SAYS.test(c.name)) continue;
      const hit = called(x, s, c.name);
      if (!hit || (hit.s === s && inside(hit.fn.body, c.at)) || inside(fn.body, hit.fn.at) && hit.s === s) continue;
      const args = pieces(s, c.open);
      const into = new Set();
      takes(hit.s, hit.fn).forEach((list, i) => {
        const a = args[i];
        if (!a) return;
        const obj = s.bare[a[0]] === "{" ? entries(s, a[0]) : null;
        for (const p of list) {
          const e = obj && p.key ? obj.find((y) => y.key === p.key) : null;
          const r = e ? [e.from, e.to] : obj && p.key ? null : a;
          if (r && fromRequest(x, s, r[0], r[1], tainted)) into.add(p.name);
        }
      });
      walk(hit.s, hit.fn, into, here, call ?? c.at);
    }
  };
  walk(h.s, h.fn, saidTo(h), [], null);
  return out;
}

// ------------------------------------------------------------------------------------------------ the rules

const AREA = /(?:^|[/._-])(?:admin|staff|backoffice|back-office|moderat\w*|internal|manage(?:r|ment)?|superadmin|console)(?:[/._-]|$)/i;
const ADMIN = /(?:^|[/._-])(?:admin|superadmin|backoffice|back-office|internal|debug)(?:[/._-]|$)/i;
/** Addresses and names that are open to everybody on purpose. */
const OPEN = /public|share|webhook|hooks?(?=\/|$)|cron|health|status|ping|auth(?![a-z])|sign-?(?:in|up|out)|log-?(?:in|out)|register|forgot|reset|verif|invit|contact|newsletter|subscribe|feedback|checkout|cart|embed|widget|feed|rss|sitemap|og(?=\/|$)|track|unsubscribe|callback|oauth|demo|search|config|settings\/public|catalog|availab|pricing|lookup|waitlist|rsvp|guest|csrf|token|metrics|robots|manifest|inngest|trpc|graphql/i;
const KEYED = /token|slug|code|key|hash|secret|signature|email|handle|username/i;
/** Another way the project may keep people apart, that no single handler shows. */
const APART = /set_config\s*\(|current_setting\s*\(|\bSET\s+LOCAL\s+app\.|enable\s+row\s+level\s+security|(?:for|with|by)Tenant\s*\(|tenantPrisma|enhance\s*\(\s*prisma|@zenstackhq|accessibleBy\s*\(|\$allOperations|\$allModels/i;

/** Whether a value is the signed-in person's own id, in so many words: `user.id`, `req.customerId`, a name set from one of these. */
function ownWords(s, c, key, deep = 0) {
  const t = s.bare.slice(c.from, c.to).trim();
  if (/(?:params|query|body|input|args|searchParams|formData)\b/.test(t)) return false;
  if (new RegExp(`^(?:${HELD}|(?:user|session|me|viewer|currentUser|auth|claims|employee|customer|patient|student|member|driver|agent|staff)\\b(?=\\s*[?!]?\\.))`).test(t)) return true;
  const d = /^[\w$]+$/.test(t) ? def(s, t, c.from) : null;
  if (!d || deep > 2) return false;
  const call = /^(?:await\s+)?([\w$.]+)\s*\(/.exec(s.bare.slice(d.from, Math.min(d.to, d.from + 120)))?.[1];
  return call ? SAYS.test(call) : ownWords(s, d, key, deep + 1);
}
/** Which owner columns of each table the project itself filters by, with somebody's own id: Map(table -> Set). */
function filtered(x) {
  if (x.filtered) return x.filtered;
  const out = (x.filtered = new Map());
  for (const file of x.files) {
    const s = read(x, file);
    if (!s) continue;
    for (const q of queries(x, s)) for (const c of q.conds) {
      const key = flat(c.key ?? "");
      if (c.fixed || c.from < 0 || !ownersOf(x, q.t).has(key)) continue;
      const t = s.code.slice(c.from, c.to);
      const last = flat(/([\w$]+)[\s)!\]"'`]*$/.exec(t)?.[1] ?? "");
      if (ownersOf(x, q.t).get(key) === "maybe" && !ownWords(s, c, key)) continue;
      if (/\b(?:user|session|member|staff|me|agent|account|auth|viewer|ctx|locals|employee|admin|profile|operator|customer|patient|owner|current\w*|\w*User)\b/.test(t) || last === key || last.endsWith(key) || last === "userid" || last === "uid") {
        if (!out.has(q.t)) out.set(q.t, new Set());
        out.get(q.t).add(key);
      }
    }
  }
  return out;
}

/** Whether some query on a table asks for the asker's own rows, and not only for those of the id in the request (staff looking at one customer's orders). */
function proven(x, t, key) {
  if (!x.sent) {
    // what the request itself said, by the place of the condition it ends up in
    x.sent = new Set();
    for (const file of x.files) {
      const s = x.parts.get(file);
      if (s) for (const h of handlersOf(x, s)) for (const { q, s: at, tainted } of reach(x, h)) for (const c of q.conds) if (!c.fixed && c.from >= 0 && fromRequest(x, at, c.from, c.to, tainted)) x.sent.add(`${at.file}:${c.from}`);
    }
  }
  return x.files.some((file) => {
    const s = read(x, file);
    return !!s && queries(x, s).some((q) => q.t === t && q.conds.some((c) => flat(c.key ?? "") === key && !c.fixed && c.from >= 0 && !x.sent.has(`${file}:${c.from}`)));
  });
}
/** The columns a query brings out hold something about a person or their money. */
function personal(x, q) {
  const list = q.picks === null || q.picks === undefined ? [...q.t.cols.values()].join(" ") : q.picks;
  const words = list.replace(/([a-z])([A-Z])/g, "$1_$2").replace(/_/g, " ");
  // what a company's own staff filter by their company is the company's
  const kept = PRIVATE.test(one(q.t.name)) || [...(filtered(x).get(q.t) ?? [])].some((k) => ownersOf(x, q.t).get(k) === "group");
  return kept && (q.picks === null ? true : PERSONAL.test(words) || PERSONAL.test(list));
}
const open = (t) => [...t.cols.keys()].some((c) => SHOWN.test(c));

/** Whether what a query found goes out in the answer: returned, sent, shown. */
function goesOut(s, fn, at) {
  const range = [s.bare.lastIndexOf("\n", at) + 1, at];
  const before = s.bare.slice(Math.max(fn.body[0], range[0] - 200), at);
  if (!fn.block) return true;
  if (/\breturn\s+(?:await\s+)?[^;{}]*$/.test(before) || /(?:json|send|render)\s*\([^;]*$/.test(before)) return true;
  const list = [...defsOf(s).values()].flat().filter((d) => d.from <= at && at < d.to && inside(fn.body, d.at));
  const after = s.bare.slice(at, fn.body[1]);
  if (/\b(?:ctx|context)\s*\.\s*body\s*=\s*(?:await\s+)?[^;\n]*$/.test(before) || list.some((d) => new RegExp(`\\b(?:ctx|context)\\s*\\.\\s*body\\s*=\\s*(?:\\{[^{}]{0,300}?)?(?<![\\w$.])${d.name.replace(/\$/g, "\\$")}(?![\\w$])`).test(after))) return true;
  return list.some((d) => new RegExp(`(?:\\breturn\\b|\\b(?:json|send|render|end|write|Response|html|body)\\s*\\()[^;]{0,1500}?(?<![\\w$]|[^.]\\.)${d.name.replace(/\$/g, "\\$")}(?![\\w$])`).test(after));
}

const ASKED = /\b(?:clientInput|rawInput|getRawInput|input|schema|inputSchema|requestGuard)\b/;
/** Whether a change only counts something: `views: { increment: 1 }`, `$inc: { likes: 1 }`. Anybody may do that. */
const COUNTER = /^(?:(?:total|num)?(?:view|like|click|hit|download|play|impression|share|visit|vote|upvote|downvote|read|scan|use|open)s?(?:count(?:er)?|total)?|updatedat|last\w*at)$/;
function counts(q) {
  if (q.op !== "update" || !q.set.length) return false;
  const inc = q.set.some((k) => k === "$inc") ? [...q.s.code.slice(...q.data).matchAll(/([\w$]+)["'`]?\s*:/g)].map((m) => m[1]).filter((k) => k !== "$inc") : q.set;
  return inc.length > 0 && inc.every((k) => COUNTER.test(flat(k)));
}
/** Whether the app shows every signed-in person all the rows of a table: a team's own board, not somebody's record. */
function shared(x, t) {
  if (!x.shared) {
    x.shared = new Set();
    for (const file of x.files) {
      const s = x.parts.get(file);
      if (s) for (const h of handlersOf(x, s)) {
        const lists = reach(x, h).filter(({ q }) => q.op === "read" && q.many && !q.open && q.conds.every((c) => c.fixed) && !/\b(?:count|sum|avg|group)\b/i.test(q.picks ?? ""));
        if (!lists.length) continue;
        const way = `${file} ${h.path ?? h.way ?? ""}`;
        const f = inFront(x, h);
        const mine = s.code.slice(h.fn.at, h.fn.body[1]);
        // a list for staff, or one that nobody guards at all, says nothing about what people may see
        if (AREA.test(way) || /cron|export|webhook|report/i.test(way) || ROLE.test(f.text) || ROLE.test(f.bodies) || ROLE.test(mine) || asksRole(x, h) || (h.kind === "page" && near(x, s).some((y) => asksRole(x, y)))) continue;
        if (!KNOWN.test(mine) && !KNOWN.test(f.text) && !/\b401\b/.test(f.text + f.bodies)) continue;
        for (const { q } of lists) x.shared.add(q.t);
      }
    }
  }
  return x.shared.has(t);
}

/** A record found, changed or deleted by the request's id alone, by somebody the app knows. */
function records(x, add, h) {
  if (h.kind === "form" && h.name === "login") return;
  const way = `${h.s.file} ${h.path ?? h.way ?? ""}`;
  const hits = reach(x, h).filter(({ q, s, tainted }) => {
    if (q.op === "insert" || q.open || q.many && q.op !== "read" || counts(q)) return false;
    const owners = ownersOf(x, q.t);
    if (!owners.size || q.conds.some((c) => owners.has(flat(c.key)))) return false;
    const own = filtered(x).get(q.t);
    if (!own) return false;
    const free = q.conds.filter((c) => !c.fixed);
    if (free.length !== 1 || !/^_?id$/i.test(free[0].key) && one(free[0].key) !== `${one(q.t.name)}id`) return false;
    if (q.op === "read" ? !personal(x, q) || open(q.t) : PEOPLE.test(one(q.t.name)) && signsIn(q.t)) return false;
    return fromRequest(x, s, free[0].from, free[0].to, tainted);
  });
  if (!hits.length || APART.test(x.apart())) return;
  // router.param("id", check) runs in front of every address with :id
  if (h.kind === "router" && /\.\s*param\s*\(\s*["'`]\w+["'`]\s*,/.test((h.front ?? h.s).code)) return;
  const front = inFront(x, h);
  const mine = h.s.code.slice(h.fn.at, h.fn.body[1]);
  // (a signed message from another server: its sender owns no record, and the signature says it may)
  const its = (s) => (name) => {
    const hit = called(x, s, name);
    return hit?.fn.body ? { text: hit.s.code.slice(hit.fn.at, hit.fn.body[1]), look: its(hit.s) } : null;
  };
  if (signedBySender(mine, h.s.bare.slice(h.fn.at, h.fn.body[1]), its(h.s))) return;
  if (ADMIN.test(way) || TIES.test(front.text) || /param|[oO]wn|[aA]ccess(?!_?[tT]oken)|[bB]elong|load[A-Z]|[sS]cope|[tT]enant|[pP]olic|can[A-Z]/.test(front.text.replace(/["'`][^"'`\n]*["'`]/g, "").replace(/zValidator|@Param\b/g, "")) || (/\bparams\b/.test(front.bodies) && /user|session/i.test(front.bodies))) return;
  // @UseGuards(JwtAuthGuard, OrderGuard): a guard of the project's own may look at the record
  if (h.kind === "nest" && [...h.guards.matchAll(/@UseGuards\s*\(([^\n]{0,300})/g)].some((m) => (m[1].match(/\b[A-Z]\w*/g) ?? []).some((n) => !/Auth|J[wW][tT]|Session|Throttl|SignedIn|LoggedIn/.test(n)))) return;
  if (h.kind === "made" || h.kind === "trpc") {
    const base = /^[\w$]+/.exec(h.guards)?.[0] ?? "";
    const by = called(x, h.s, base);
    if (by ? /\b(?:prisma|db|sql|knex|pool|supabase)\b/.test(by.s.code.slice(...by.fn.body)) : ASKED.test(front.bodies)) return;
  }
  if (h.kind === "graph" && /(?<![\w$.])(?!(?:is|require|ensure|must)?_?(?:[aA]uth\w*|[sS]ignedIn|[lL]oggedIn)\b|(?:combine|compose|pipe)Resolvers\b|async\b)[A-Za-z_$][\w$]*/.test(h.guards)) return;
  if (h.kind === "graph" && /graphql-shield|@(?:auth|is[A-Z]|has[A-Z]|own|can[A-Z]|require|allow|deny)\w*/.test(x.apart())) return;
  const known = KNOWN.test(mine) || KNOWN.test(front.text) || (h.kind === "graph" && takes(h.s, h.fn).slice(2).flat().some((p) => /^(?:user|userId|session|currentUser|me|viewer|auth)$/.test(p.name))) || /\b401\b/.test(front.text + front.bodies) || (h.kind === "load" && !!layoutOf(x, h.s.file));
  const staff = ROLE.test(front.text) || ROLE.test(front.bodies) || ROLE.test(mine) || AREA.test(way) || asksRole(x, h);
  for (const { q: found, s, fn, path, call } of hits) {
    const q = found.op === "read" && savedAfter(s, fn, found) ? { ...found, op: "update" } : found;
    const owners = ownersOf(x, q.t);
    const own = [...filtered(x).get(q.t)].filter((k) => proven(x, q.t, k));
    // staff look at every customer's record, but not at another company's
    const keys = own.filter((k) => owners.get(k) === "group" || !staff);
    if (!known && !path.some((p) => KNOWN.test(p.s.code.slice(...p.fn.body)))) continue;
    if (shared(x, q.t) && !keys.some((k) => owners.get(k) === "group")) continue;
    if (!keys.length || (staff && /isAdmin|super|platform|ADMIN/.test(`${front.text} ${mine}`))) continue;
    if (path.some((p) => usesPerson(x, p.s, p.fn, p.ids))) continue;
    // await getOrder(id), which looks at the signed-in person itself, before the record is deleted
    if (path.some((p) => asksInside(x, p.s, p.fn, p.ids, path))) continue;
    // the owner is looked at afterwards: booking.userId, row.user_id
    const names = [...owners.keys()].map((k) => q.t.cols.get(k)).filter(Boolean);
    const said = new RegExp(`(?:\\.|\\[\\s*["'\`])\\s*(?:${names.map((n) => `${n}|${n.replace(/_(\w)/g, (_, c) => c.toUpperCase())}`).join("|")})\\b(?!["'\`]?\\s*:)`);
    if (path.some((p) => said.test(p.s.code.slice(...p.fn.body).replace(/(["'`])(?:select|with)\b[\s\S]{0,4000}?\1/gi, "")))) continue;
    if (q.op === "read" && !goesOut(s, fn, q.at) || q.op === "read" && call !== null && !goesOut(h.s, h.fn, call)) continue;
    // what it reads, it reads to change something of the asker's own
    if (q.op === "read" && s !== h.s && hits.some((y) => y.q.op !== "read")) continue;
    add(q.op === "read" ? "record-anyone" : "record-anyone-change", place(s.file, s.text, q.at, s === h.s ? {} : { from: `${h.s.file}:${lineOf(h.s.text, h.at)}` }));
  }
}

/** Whether something the function calls with the request's id does look at who is asking, two steps deep. */
function asksInside(x, s, fn, ids, path, deep = 0) {
  const tainted = new Set(ids);
  tainted.top = true;
  return callsIn(s, ...fn.body).some((c) => {
    const hit = SAYS.test(c.name) ? null : called(x, s, c.name);
    if (!hit || path.some((p) => p.fn === hit.fn) || hit.fn === fn) return false;
    const given = pieces(s, c.open).map(([a, b]) => fromRequest(x, s, a, b, tainted));
    if (!given.includes(true)) return false;
    const names = takes(hit.s, hit.fn).filter((_, i) => given[i]).flat().map((p) => p.name);
    return usesPerson(x, hit.s, hit.fn, names) || (deep < 1 && asksInside(x, hit.s, hit.fn, names, path, deep + 1));
  });
}

/** A record that is found, changed and saved: order.isPaid = true; await order.save(). */
function savedAfter(s, fn, q) {
  if (!/^(?:mongoose|sequelize|typeorm)$/.test(q.t.kind)) return false;
  const d = [...defsOf(s).values()].flat().find((y) => y.whole && y.from <= q.at && q.at < y.to && inside(fn.body, y.at));
  return !!d && new RegExp(`(?<![\\w$.])${d.name.replace(/\$/g, "\\$")}\\s*\\.\\s*(?:save|remove|deleteOne|destroy|update)\\s*\\(`).test(s.bare.slice(d.to, fn.body[1]));
}

/** Whether a `load` turns away whoever is not signed in: not one that sends a new member to a welcome page, or that leaves some addresses open. */
function turnsAway(x, file) {
  const s = read(x, file);
  const fn = s?.byName.get("load");
  if (!fn || !/\bredirect\s*\(|\berror\s*\(/.test(s.code.slice(...fn.body))) return false;
  const code = s.code.slice(...fn.body);
  if (callsIn(s, ...fn.body).some((c) => /^(?:require|ensure|assert|must)/.test(c.name) && SAYS.test(c.name))) return true;
  for (const m of s.bare.slice(...fn.body).matchAll(/(?<![\w$.])if\s{0,3}\(/g)) {
    const o = fn.body[0] + m.index + m[0].length - 1;
    const cond = s.match[o] > o ? s.code.slice(o + 1, Math.min(s.match[o], o + 400)) : "";
    const gone = /!\s*\(?\s*(?:await\s+)?(?:event\s*\.\s*)?(?:locals\b|\w*(?:[sS]ession|[uU]ser|[aA]uth|[tT]oken|[mM]ember|[aA]ccount)\w*\b|sid\b|me\b)|\b(?:role|isAdmin|user|session)\b\s*(?:!==?|===?\s*(?:null|undefined))/;
    if (!gone.test(cond) || /\b(?:pathname|route|url)\b/.test(cond) || /(?<![!\w$.]\s{0,2})\b(?:event\s*\.\s*)?(?:locals\s*\??\.\s*)?(?:user|session)\s*&&/.test(cond)) continue;
    // if (OPEN.includes(url.pathname)) return ... in front of it
    return !/\bif\s*\([^\n]{0,200}\b(?:pathname|route\s*\.\s*id)\b[^\n]{0,200}\)\s*\{?\s*return\b/.test(code);
  }
  return false;
}

/** The layout's own check in front of a SvelteKit page: its file, or null. */
function layoutOf(x, file) {
  for (let dir = parent(file); ; dir = parent(dir)) {
    for (const ext of ["ts", "js"]) {
      const p = `${dir}/+layout.server.${ext}`;
      const t = x.repo.code.files.get(p);
      if (t && turnsAway(x, p)) return p;
    }
    if (!dir || /(?:^|\/)routes$/.test(dir)) return null;
  }
}

/** Whether a check the handler calls looks at a role, in the project's own code. */
function asksRole(x, h) {
  return callsIn(h.s, ...h.fn.body).some((c) => {
    if (ROLE.test(c.name)) return true;
    const hit = SAYS.test(c.name) || /^(?:assert|require|ensure|check|verify|guard)/.test(c.name) ? called(x, h.s, c.name) : null;
    return !!hit && ROLE.test(looks(hit)) && /redirect|throw|return\s+(?:null|false)|notFound|forbidden|40[13]|error/i.test(looks(hit));
  });
}
/** A check's own words: what it compares, not the columns it reads. */
const looks = (hit) => hit.s.code.slice(...hit.fn.body).replace(/\brole\s*:\s*(?:true|\w+\.role)\b|\bselect\b[^`"']{0,300}\bfrom\b/gi, "");

/** A role as a field of what is sent, read or set: `role: z.enum(...)`, `input.role`, `formData.get("role")`, `user.isAdmin = ...`. */
const SENT_ROLE = /\broles?\s*\??\s*:\s*(?:(?:z|v|yup|Joi|t|Type)\s*\.[^,}\n]*|true\b|string\b|[A-Z]\w*(?=\s*[;,})]))|\b(?:input|body|data|parsedInput|values|args|params|payload|dto)\s*\.\s*(?:roles?|isAdmin|is_admin)\b|\b\w+\s*\.\s*(?:role|isAdmin|is_admin)\s*=(?![=>])|\b(?:isAdmin|is_admin)\s*:\s*[\w$.]+|\.\s*get\s*\(\s*["'`]role["'`]\s*\)|\b(?:const|let)\s+(?:role\s*=|\{[^{}]{0,200}\brole\b[^{}]{0,200}\}\s*=\s*(?=(?:await\s+)?(?:req|request|input|body|data|parsedInput|values|args|\w+\s*\.\s*(?:safeP|p)arse)\b))/g;
/** What a handler says, without what it writes to a table: setting somebody's role is not asking for one. */
function unwritten(x, h) {
  const [from, to] = h.fn.body;
  let t = h.s.code.slice(from, to);
  const wipe = (a, b) => (t = t.slice(0, Math.max(0, a - from)) + " ".repeat(Math.max(0, b - Math.max(a, from))) + t.slice(Math.max(0, b - from)));
  for (const q of queries(x, h.s)) if (inside(h.fn.body, q.at) && q.end < to && /^(?:update|insert)$/.test(q.op)) {
    if (q.sql) wipe(q.at, q.end);
    else if (q.data) wipe(...q.data);
  }
  return t.replace(SENT_ROLE, " ");
}

/** Something for staff that asks only for a sign-in, next to others that ask for the role. */
function forStaff(x, add, s) {
  const list = handlersOf(x, s);
  const group = list.length > 1 || !AREA.test(s.file) ? list : list.concat(near(x, s));
  if (group.length < 2 && !AREA.test(s.file)) return;
  const strong = (h) => {
    if (h.strong === undefined) {
      const f = inFront(x, h);
      h.strong = ROLE.test(f.text.replace(SENT_ROLE, "")) || ROLE.test(f.bodies) || asksRole(x, h) || ROLE.test(unwritten(x, h));
    }
    return h.strong;
  };
  const sure = group.filter(strong);
  if (!sure.length) return;
  for (const h of list) {
    if (strong(h) || h.kind === "load" || h.kind === "page" || (h.method === "GET")) continue;
    const mine = h.s.code.slice(h.fn.at, h.fn.body[1]);
    const front = inFront(x, h);
    if (!KNOWN.test(mine) && !KNOWN.test(front.text)) continue;
    if (OPEN.test(h.name ?? "") || /\b(?:like|vote|follow|bookmark|comment|rate|my[A-Z]|own)/i.test(h.name ?? "")) continue;
    const hits = reach(x, h).map((y) => (y.q.op === "read" && savedAfter(y.s, y.fn, y.q) ? { ...y, q: { ...y.q, op: "update", set: [] } } : y)).filter(({ q, s: at, tainted }) => (q.op === "update" || q.op === "delete") && !q.open && q.conds.some((c) => /^_?id$|id$/i.test(c.key) && !c.fixed && fromRequest(x, at, c.from, c.to, tainted)) && !q.conds.some((c) => ownersOf(x, q.t).has(flat(c.key))));
    if (!hits.length || TIES.test(mine) || TIES.test(front.text) || usesPerson(x, h.s, h.fn, [...saidTo(h)])) continue;
    // in a folder for staff one neighbour is enough; elsewhere the same column must be a staff matter next to it
    const area = AREA.test(s.file) || AREA.test(h.path ?? h.way ?? "") || (h.kind === "trpc" && AREA.test(/([\w$]*[aA]dmin[\w$]*)\s*=\s*[\w$.]*[rR]outer/.exec(s.bare)?.[1]?.replace(/([a-z])([A-Z])/g, "$1-$2") ?? ""));
    const same = hits.find(({ q }) => sure.some((o) => reach(x, o).some((y) => y.q.t === q.t && y.q.op === q.op && (q.op === "delete" || y.q.set.some((c) => q.set.includes(c))))));
    const table = hits.some(({ q }) => sure.some((o) => reach(x, o).some((y) => y.q.t === q.t && y.q.op !== "read")));
    const byId = (o) => reach(x, o).some((y) => signsIn(y.q.t) && y.q.t === hits[0].q.t && y.q.conds.some((c) => /^_?id$/i.test(c.key) && !c.fixed && fromRequest(x, y.s, c.from, c.to, y.tainted)));
    const accounts = signsIn(hits[0].q.t) && sure.filter(byId).length > 1 && list.every((o) => o === h || strong(o) || !byId(o));
    if (area ? !(table || sure.length > 1 || sure[0].kind === "page") : !(same && sure.filter((o) => reach(x, o).some((y) => y.q.t === same.q.t && y.q.op !== "read")).length > 1 && list.filter((o) => !strong(o)).length === 1) && !accounts) continue;
    add("staff-action-anyone", place(h.s.file, h.s.text, h.at, { from: `${sure[0].s.file}:${lineOf(sure[0].s.text, sure[0].at)}` }));
  }
}
/** The page and the layouts a file of a staff folder belongs to, as ways in of their own. */
function near(x, s) {
  const out = [];
  for (let dir = parent(s.file), i = 0; dir && i < 5; dir = parent(dir), i++) for (const f of [`${dir}/page.tsx`, `${dir}/layout.tsx`, `${dir}/page.jsx`, `${dir}/layout.jsx`]) {
    const o = x.repo.code.files.has(f) ? read(x, f) : null;
    const fn = o?.byName.get("default");
    if (fn && /redirect\s*\(|notFound\s*\(|forbidden\s*\(|unauthorized\s*\(/.test(o.code)) out.push({ s: o, fn, kind: "page", name: "default", guards: "", at: fn.at, way: null });
  }
  return out;
}

/** What a handler and everything of the project's own it calls says, two steps deep. */
function whole(x, h) {
  const seen = new Set();
  let all = h.s.code.slice(h.fn.at, h.fn.body[1]);
  const go = (s, fn, deep) => {
    for (const c of callsIn(s, ...fn.body)) {
      const hit = called(x, s, c.name);
      const key = hit && `${hit.s.file}:${hit.fn.at}`;
      if (!hit || seen.has(key) || seen.size > 30) continue;
      seen.add(key);
      all += `\n${c.name}\n${hit.s.code.slice(hit.fn.at, hit.fn.body[1]).slice(0, 8000)}`;
      if (deep < 2) go(hit.s, hit.fn, deep + 1);
    }
  };
  go(h.s, h.fn, 1);
  return all;
}
const SAID = new RegExp(`${AUTH.source}|\\blocals\\b|\\bcookies\\b|authorization|[pP]assword|\\bcaptcha`, "i");

/** A form action or an endpoint that leaves the check to a layout's load, which does not run for it. */
function layouts(x, add, s) {
  const svelte = /(?:^|\/)\+(?:page\.server|server)\.[jt]s$/.test(s.file);
  const list = handlersOf(x, s).filter((h) => h.kind === "form" || h.kind === "http" || (!svelte && h.kind === "load"));
  if (!list.length || OPEN.test(address(s.file) ?? s.file.split("/").slice(-2).join("/"))) return;
  let front = null;
  if (svelte) {
    front = layoutOf(x, s.file);
    const load = handlersOf(x, s).find((h) => h.kind === "load");
    if (!front && load && turnsAway(x, s.file)) front = s.file;
    if (!front) return;
    // the hook that sees every request turns people away, or nobody can tell
    if (hookRefuses(x)) return;
  } else {
    front = parentRoute(x, s.file);
    if (!front) return;
  }
  for (const h of list) {
    const says = whole(x, h);
    if (SAID.test(says)) continue;
    const hits = reach(x, h).filter(({ q }) => (q.op === "read" ? h.kind !== "form" && personal(x, q) && !open(q.t) && !q.conds.some((c) => KEYED.test(c.key)) : !counts(q)));
    if (!hits.length) continue;
    add("layout-check-only", place(s.file, s.text, h.at, { from: `${front}:1` }));
  }
}

/** Whether SvelteKit's hook, or something it hands the request to, may turn people away: then nobody can tell from here. */
function hookRefuses(x) {
  if (x.refuses !== undefined) return x.refuses;
  const no = /\bredirect\s*\(|\berror\s*\(|\b40[13]\b|\bfail\s*\(|SvelteKitAuth|authorization/i;
  return (x.refuses = [...x.repo.code.files].some(([p, t]) => {
    if (!/(?:^|\/)hooks\.server\.[jt]s$/.test(p)) return false;
    if (no.test(t) || /export\s*(?:\{[^}]{0,200}\}|\*)\s*from/.test(t)) return true;
    const s = read(x, p);
    if (!s) return true;
    // sequence(first, guard): each is a hook of its own, and one from a package cannot be read
    for (const c of everyCall(s)) {
      const names = /(?:^|\.)sequence$/.test(c.name) ? pieces(s, c.open).map(([a, b]) => /^[\w$.]+/.exec(s.bare.slice(a, b))?.[0] ?? "") : [c.name];
      for (const n of names) {
        const hit = n ? called(x, s, n) : null;
        if (hit ? hit.s !== s && no.test(hit.s.code.slice(...hit.fn.body)) : names !== null && /sequence$/.test(c.name) && !defsOf(s).has(n)) return true;
      }
    }
    return false;
  }));
}

/** The route above this one in a React Router or Remix app that asks for a sign-in in its own loader, or null. */
function parentRoute(x, file) {
  if (!/(?:^|\/)routes\//.test(file)) return null;
  const asks = (p) => {
    const s = p && p !== file ? read(x, p) : null;
    const h = s ? handlersOf(x, s).find((y) => y.name === "loader") : null;
    const t = h ? s.code.slice(...h.fn.body) : "";
    return h && KNOWN.test(t) && (/\bredirect\b|40[13]/.test(t) || /\brequire[A-Z]\w*\s*\(/.test(t));
  };
  for (const [p, t] of x.repo.code.files) if (/(?:^|\/)(?:root|entry\.server|routes)\.[jt]sx?$/.test(p) && /\bmiddleware\b/.test(t)) return null;
  // app/routes.ts: layout("routes/console.tsx", [route("team", "routes/team.tsx")])
  for (const [p] of x.repo.code.files) {
    if (!/(?:^|\/)app\/routes\.[jt]s$/.test(p)) continue;
    const s = read(x, p);
    if (!s) continue;
    const me = s.code.indexOf(file.slice(parent(p).length + 1));
    if (me < 0) continue;
    for (let o = s.around[s.opens[lowest(s.opens, me) - 1]]; o >= 0; o = s.around[o]) {
      if (s.bare[o] !== "(") continue;
      const up = /["'`]([\w./$-]+\.[jt]sx?)["'`]/.exec(s.code.slice(o, o + 200))?.[1];
      if (up && asks(`${parent(p)}/${up.replace(/^\.\//, "")}`)) return `${parent(p)}/${up.replace(/^\.\//, "")}`;
    }
    return null;
  }
  // flat names: routes/_app.tsx is above routes/_app.team.tsx
  const m = /^(.*\/routes\/)(.+?)(?:\/route)?\.([jt]sx?)$/.exec(file);
  if (!m) return null;
  for (let name = m[2]; name.includes("."); ) {
    name = name.replace(/\.[^.]*$/, "");
    for (const p of [`${m[1]}${name}.${m[3]}`, `${m[1]}${name}/route.${m[3]}`]) if (x.repo.code.files.has(p) && asks(p)) return p;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ the gate in front

/** One pattern of a list as a test of an address, or null when it is not one this knows. */
function pattern(p) {
  if (/\(\?|\[|\\/.test(p)) return null;
  const re = p.replace(/\((?:\.\*)\)/g, "\u0001").replace(/\/:\w+\*/g, "\u0002").replace(/\/:\w+\+/g, "\u0003").replace(/\/:\w+\?/g, "\u0004").replace(/:\w+/g, "\u0005").replace(/\/\*\*$|\/\*$/g, "\u0002").replace(/\*/g, "\u0001").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\u0001/g, ".*").replace(/\u0002/g, "(?:/.*)?").replace(/\u0003/g, "/.+").replace(/\u0004/g, "(?:/[^/]+)?").replace(/\u0005/g, "[^/]+");
  return new RegExp(`^${re}/?$`);
}
const PROTECTS = /protect|private|secure|signed|login_?required|requires?|guard|member|closed|restrict|locked|authenticated|needs/i;
const LETS = /public|open|allow|skip|free|anon|except|bypass|exclu|ignor|white|unprotected|unauth|without/i;

/** The file whose check runs in front of the routes: { file, line, covers(address) -> true | false | null }, or null. */
function gate(x, file) {
  const s = read(x, file);
  if (!s) return null;
  const { code, bare } = s;
  if (!KNOWN.test(code) && !/clerkMiddleware|withAuth|jwtVerify|getToken|cookies/.test(code)) return null;
  if (!/redirect|\b40[13]\b|createError|[uU]nauthori[sz]ed|protect\s*\(|rewrite\s*\(/.test(code)) return null;
  const words = (a, b) => [...code.slice(a, b).matchAll(/(["'`])(\/[^"'`\n]*)\1/g)].map((m) => m[2]);
  const at = bare.search(/\bmatcher\s*:/);
  const from = at < 0 ? -1 : skip(bare, bare.indexOf(":", at) + 1);
  const matcher = from < 0 ? null : bare[from] === "[" ? words(from, s.match[from]) : words(from, exprEnd(bare, from));
  if (from >= 0 && !matcher.length) return null;
  const inMatcher = (p) => {
    if (!matcher) return true;
    const list = matcher.map((m) => (/^\/\(\(\?!([^()]*(?:\([^()]*\)[^()]*)*)\)\.\*\)$/.exec(m) ? !m.slice(5).split(/[|(]/).some((w) => w && /^\w[\w/-]*/.test(w) && p.slice(1).startsWith(/^\w[\w/-]*/.exec(w)[0])) : /^\/\(([\w|]+)\)\(\.\*\)$/.test(m) ? /^\/\(([\w|]+)\)/.exec(m)[1].split("|").some((w) => p.startsWith(`/${w}`)) : pattern(m) ? pattern(m).test(p) : null));
    return list.includes(true) ? true : list.includes(null) ? null : false;
  };
  // const PROTECTED = ["/account", "/api/orders"]; if (!PROTECTED.some((p) => pathname.startsWith(p))) return;
  const asks = [];
  let unsure = false;
  for (const list of defsOf(s).values()) for (const d of list) {
    const o = bare.slice(d.from, Math.min(d.to, d.from + 60)).search(/\[/);
    if (o < 0 || !/^(?:new\s+Set\s*(?:<\w+>)?\(\s*|createRouteMatcher\s*\(\s*)?\[/.test(bare.slice(d.from, d.from + 60)) || !d.whole) continue;
    const paths = words(d.from + o, s.match[d.from + o]);
    if (!paths.length) continue;
    const used = bare.slice(d.to).search(new RegExp(`(?<![\\w$.])${d.name.replace(/\$/g, "\\$")}(?![\\w$])`));
    if (used < 0) continue;
    const near = bare.slice(Math.max(0, d.to + used - 60), d.to + used + 240);
    const not = new RegExp(`!\\s*${d.name.replace(/\$/g, "\\$")}\\s*[.(]`).test(near);
    const leaves = /^[^;{}]{0,200}?\)\s*\{?\s*return\b\s*(?:;|\n|\}|(?:NextResponse\.next|next|resolve)\s*\()/.test(near.slice(60));
    if (LETS.test(d.name) || (!not && leaves)) unsure ||= !LETS.test(d.name) && !leaves;
    else if (PROTECTS.test(d.name) || (not && leaves)) asks.push(...paths);
    else unsure = true;
  }
  const single = [...code.matchAll(/(!\s*)?(?:[\w$]+\s*\.\s*){0,3}(?:pathname|path|url)\s*\.\s*startsWith\(\s*["'`](\/[^"'`\n]*)["'`]\s*\)/g)];
  if (single.length) {
    // if (pathname.startsWith("/api/admin")) { ...the check... }, or if (!pathname.startsWith("/dashboard")) return
    if (!asks.length) for (const m of single) {
      const after = code.slice(m.index, m.index + 300);
      const leaves = /^[^;{}]{0,200}?\)\s*\{?\s*return\b\s*(?:;|\n|\}|(?:NextResponse\.next|next|resolve)\s*\()/.test(after);
      if (m[1] && leaves) asks.push(m[2]);
      else if (!m[1] && leaves) continue;
      else unsure = true;
    }
  }
  const under = (p) => asks.some((a) => (/[:(*]/.test(a) ? pattern(a)?.test(p) ?? true : p === a || p.startsWith(a.endsWith("/") ? a : `${a}/`)));
  if (!matcher && !asks.length) return null;
  return { file, line: lineOf(s.text, from >= 0 && !asks.length ? at : Math.max(0, bare.search(/\[/))), covers: (p) => {
    const m = inMatcher(p);
    if (m !== true) return m;
    if (asks.length) return under(p) || (unsure ? null : false);
    return unsure ? null : true;
  } };
}

/** The routes a gate's own list leaves out. */
function gates(x, add) {
  for (const file of x.files) {
    const next = /^((?:.*\/)?)(?:src\/)?(?:middleware|proxy)\.[jt]s$/.exec(file);
    const nuxt = /^((?:.*\/)?)server\/middleware\/[^/]+\.[jt]s$/.exec(file);
    if (!next && !nuxt) continue;
    const g = gate(x, file);
    if (!g) continue;
    const root = (next ?? nuxt)[1].replace(/src\/$/, "");
    const mine = [];
    for (const p of x.files) {
      if (!p.startsWith(root) || (next ? !/(?:^|\/)app\/(?:.*\/)?route\.[jt]sx?$|(?:^|\/)pages\/api\//.test(p) : !/(?:^|\/)server\/api\//.test(p))) continue;
      const s = read(x, p);
      const way = address(p);
      if (!s || !way) continue;
      for (const h of handlersOf(x, s)) mine.push({ h, way, covered: g.covers(way.replace(/:rest\*/g, "x").replace(/:\w+/g, "1")) });
    }
    const bare = (m) => (m.bare ??= !SAID.test(whole(x, m.h).replace(/\b\w*[aA]uthor(?:s|Id|Name)?\b/g, "")) && !wrapped(x, m.h));
    const leaning = mine.filter((m) => m.covered !== false && bare(m));
    for (const m of mine) {
      if (m.covered !== false || OPEN.test(m.way) || /:(?:\w*(?:token|slug|code|key|hash|secret))\b/i.test(m.way) || !bare(m)) continue;
      if (!leaning.length || !worth(x, m.h)) continue;
      add("gate-left-out", place(m.h.s.file, m.h.s.text, m.h.at, { from: `${g.file}:${g.line}` }));
    }
  }
}
/** Whether a route nobody is asked at gives out people's data or changes records. */
function worth(x, h) {
  const list = reach(x, h);
  if (list.some(({ q }) => q.conds.some((c) => KEYED.test(c.key)))) return false;
  return list.some(({ q }) => (q.op === "update" || q.op === "delete" ? q.conds.some((c) => !c.fixed) && !counts(q) : q.op === "read" && !open(q.t) && (personal(x, q) && somebodys(x, q) && (q.picks !== null || q.t.cols.size > 0) && holdsPeople(q))));
}
/** Whether the rows are about customers or belong to somebody: not a list of shops, or of the people to call. */
function somebodys(x, q) {
  const name = one(q.t.name);
  if (/\b(?:bio|photo|headline|speciali[sz]\w*|about)\b/i.test((q.picks ?? "").replace(/_/g, " "))) return false;
  if (PEOPLE.test(name)) return signsIn(q.t) || !/^(?:agent|staff|driver|teacher|operator|admin|profile|person|people|contact)$/.test(name);
  return ownersOf(x, q.t).size > 0 || /^(?:order|invoice|message|conversation|payment|payout|booking|appointment|reservation|transaction|bill|receipt|prescription|labresult|medicalrecord|claim|loan|payslip|refund|application|paymentmethod|bankaccount|address)$/.test(name);
}
const holdsPeople = (q) => /email|phone|mobile|birth|\bdob\b|clinical|medical|address|total|amount|cents|salary|iban|balance/i.test(q.picks ?? [...q.t.cols.values()].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " "));

/** Express, Hono: several routers are mounted behind the same check, and one is not. */
function mounted(x, add) {
  const { uses, mounts } = fronts(x);
  const by = new Map();
  for (const [child, list] of mounts) for (const m of list) by.set(m.s, [...(by.get(m.s) ?? []), { ...m, child }]);
  for (const [s, list] of by) {
    const own = (uses.get(s.file) ?? []).filter((u) => KNOWN.test(u.text) || ROLE.test(u.text));
    const kept = list.filter((m) => KNOWN.test(m.guards) || ROLE.test(m.guards) || own.some((u) => u.path !== null && u.path !== "" && u.at < m.at && routerCovers(u.path, m.path || "/")));
    if (kept.length < 2) continue;
    // a check in front of everything, or something not understood
    if (own.some((u) => (u.path === null || /^\/?\*?$/.test(u.path)) && !mounts.size) || (uses.get(s.file) ?? []).some((u) => u.path === null && (KNOWN.test(u.text) || AUTH.test(u.text)) && refuses(x, s, u.text))) continue;
    for (const m of list) {
      if (kept.includes(m) || OPEN.test(m.path) || !m.path || /^\/$/.test(m.path) || OPEN.test(m.child.split("/").at(-1))) continue;
      const c = read(x, m.child);
      if (!c || SAID.test(c.code.replace(/\b\w*[aA]uthor(?:s|Id|Name)?\b/g, ""))) continue;
      const h = handlersOf(x, c).find((y) => y.kind === "router" && !OPEN.test(y.way ?? "") && !SAID.test(whole(x, y)) && worth(x, y));
      if (h) add("gate-left-out", place(h.s.file, h.s.text, h.at, { from: `${s.file}:${lineOf(s.text, m.at)}` }));
    }
  }
}

/** A route inside something of the project's own that may ask: withAuth(...), defineMemberHandler(...). */
function wrapped(x, h) {
  if (h.kind === "router" || !h.guards || /^(?:define(?:Cached|Lazy)?|cached|lazy)?EventHandler$/i.test(h.guards)) return false;
  const hit = called(x, h.s, h.guards);
  return !hit || SAID.test(`${h.guards} ${hit.s.code.slice(hit.fn.at, hit.fn.body[1])}`);
}

/** A route that gives out people's data and asks nobody, while the ones next to it do. */
function unasked(x, add) {
  const known = (h) => (h.asks ??= SAID.test(`${whole(x, h)}\n${inFront(x, h).text}\n${inFront(x, h).bodies}`.replace(/\b\w*[aA]uthor(?:s|Id|Name)?\b/g, "")));
  const list = x.files.flatMap((p) => (x.parts.get(p) ? handlersOf(x, x.parts.get(p)).filter((h) => /^(?:http|nitro|router)$/.test(h.kind)) : []));
  if (list.length < 3 || list.length > 1500) return;
  const inFrontOf = x.files.filter((p) => /(?:^|\/)(?:middleware|proxy|hooks\.server)\.[jt]s$|(?:^|\/)server\/middleware\//.test(p) && SAID.test(x.repo.code.files.get(p)));
  const covers = inFrontOf.map((p) => gate(x, p)?.covers ?? (() => null));
  const hooked = x.files.some((p) => /addHook\s*\(\s*["'`](?:onRequest|preHandler|preValidation)/.test(x.repo.code.files.get(p)) && SAID.test(x.repo.code.files.get(p)));
  for (const h of list) {
    const way = h.path ?? h.way ?? "";
    if (h.method && h.method !== "GET") continue;
    if (OPEN.test(way) || OPEN.test(h.s.file.split("/").slice(-2).join("/")) || /:(?:\w*(?:token|slug|code|key|hash|secret))\b/i.test(way) || !worth(x, h) || !reach(x, h).some(({ q }) => q.op === "read" && !open(q.t) && personal(x, q) && holdsPeople(q)) || known(h)) continue;
    if (h.kind === "router" ? hooked || !h.path && !/\b(?:express|fastify|Fastify)\s*\(\s*|new\s+(?:Hono|Koa|Elysia)\b/.test(h.s.bare) : covers.some((c) => c(way.replace(/:rest\*/g, "x").replace(/:\w+/g, "1")) !== false)) continue;
    if (wrapped(x, h) || layoutOf(x, h.s.file)) continue;
    const dir = parent(parent(h.s.file));
    const beside = list.filter((o) => o !== h && (o.s === h.s || parent(o.s.file) === parent(h.s.file) || parent(parent(o.s.file)) === dir || o.s.file.startsWith(`${dir}/`)));
    if (beside.filter(known).length < 2) continue;
    add("people-open", place(h.s.file, h.s.text, h.at));
  }
}

/** Whether a check turns people away; one that only fills in who is asking does not. */
function refuses(x, s, text) {
  const name = /^\s*([\w$.]+)/.exec(text)?.[1];
  const hit = name ? called(x, s, name) : null;
  return !hit || /\b40[13]\b|[uU]nauthori|redirect|throw/.test(hit.s.code.slice(...hit.fn.body));
}

/** The whole address, with what comes after the question mark. */
const WHOLE = String.raw`(?:(?:req|request|event\.request|ctx\.request|c\.req|event\.node\.req|req\.raw)\s*\.\s*(?:url|originalUrl|raw\.url)|(?:url|nextUrl|req\.nextUrl|request\.nextUrl|event\.url)\s*\.\s*href|(?:ctx|context)\s*\.\s*(?:url|originalUrl|href))`;
/** A check that lets a request through because some text is anywhere in its address. */
function anyText(x, add, s) {
  if (!/\b(?:url|originalUrl|href)\b/.test(s.bare)) return;
  const spots = [];
  const text = new RegExp(`(?<![\\w$.])${WHOLE}\\s*\\??\\.\\s*(includes|endsWith|indexOf|match|search)\\s*\\(`, "g");
  for (const m of s.bare.matchAll(text)) spots.push({ at: m.index, open: m.index + m[0].length - 1, verb: m[1] });
  for (const m of s.bare.matchAll(new RegExp(`\\.\\s*test\\s*\\(\\s*(?=${WHOLE}\\s*\\))`, "g"))) spots.push({ at: m.index, open: m.index, verb: "test" });
  for (const p of spots) {
    const fn = fnAt(s, p.at);
    if (!fn) continue;
    // the function that decides is the one the answer leaves: a callback of .some() is inside it
    let host = fn;
    while (host && !host.block) {
      const up = s.fns.filter((f) => f !== host && f.body[0] < host.at && host.body[1] <= f.body[1]).at(-1);
      if (!up) break;
      host = up;
    }
    if (!host.block) continue;
    const arg = s.code.slice(p.open + 1, Math.max(p.open + 1, s.match[p.open]));
    if (/^\s*["'`][?#&]/.test(arg)) continue;
    if (p.verb === "test" || p.verb === "match" || p.verb === "search") {
      const re = p.verb === "test" ? /(\/(?:\\.|[^/\\\n])+\/)\w*\s*$/.exec(s.code.slice(Math.max(0, p.at - 200), p.at))?.[1] ?? "" : arg.trim();
      if (!/^\//.test(re) || /^\/\(?\^/.test(re) || /\[\^\?|\\\?/.test(re)) continue;
    }
    // if (...) return / next(): the request goes on without the check
    const start = s.bare.lastIndexOf("if", p.at);
    let o = start < 0 ? -1 : skip(s.bare, start + 2);
    let cond;
    let lead;
    if (o < 0 || s.bare[o] !== "(" || s.match[o] < p.at || p.at - o > 300) {
      // const isOpen = LIST.some((p) => req.url.includes(p)); if (isOpen) return next()
      const d = [...defsOf(s).values()].flat().find((y) => y.whole && y.from <= p.at && p.at < y.to && inside(host.body, y.at) && y.to - y.from < 600);
      const asked = d ? new RegExp(`(?<![\\w$.])if\\s{0,3}\\(\\s{0,3}${d.name.replace(/\$/g, "\\$")}\\s{0,3}\\)`).exec(s.bare.slice(d.to, host.body[1])) : null;
      if (!asked) continue;
      o = d.to + asked.index + asked[0].indexOf("(");
      cond = s.bare.slice(d.from, d.to);
      lead = s.bare.slice(d.from, p.at);
    } else {
      cond = s.bare.slice(o + 1, s.match[o]);
      lead = s.bare.slice(o + 1, p.at);
    }
    if (/&&/.test(cond) || /!\s*(?:[\w$.]+\s*\.\s*some\s*\([^()]*(?:\([^()]*\))?\s*=>\s*)?$/.test(lead) || (p.verb === "indexOf" && !/^\s*(?:!==?\s*-1|>\s*-1|>=\s*0)/.test(s.bare.slice(s.match[p.open] + 1, s.match[p.open] + 20)))) continue;
    if (!/^\s*\{?\s*(?:return\b\s*(?:;|\n|\}|(?:await\s+)?(?:next|done|NextResponse\.next|resolve)\s*\(|true\b|undefined\b|null\b)|(?:await\s+)?next\s*\()/.test(s.bare.slice(s.match[o] + 1, s.match[o] + 80))) continue;
    // and after it, the check itself: somebody is turned away
    const rest = s.code.slice(s.match[o], host.body[1]);
    if (!/\b40[13]\b|[uU]nauthori[sz]ed|redirect\s*\(\s*["'`(][^)]*(?:log-?in|sign-?in|auth)|jwtVerify|jwt\.verify|isAuthenticated|authenticate/.test(rest)) continue;
    add("gate-any-text", place(s.file, s.text, p.at));
  }
}

/** Fastify: a plugin that adds the check and holds no routes, not wrapped so that it reaches the others. */
function unplugged(x, add, s) {
  if (!/\.addHook\s*\(/.test(s.bare) || /fastify-plugin|skip-override/.test(s.code)) return;
  for (const m of s.code.matchAll(/([\w$]+)\.addHook\s*\(\s*["'`](?:onRequest|preHandler|preValidation|preParsing)["'`]/g)) {
    let fn = fnAt(s, m.index);
    while (fn && !takes(s, fn)[0]?.some((p) => p.name === m[1])) fn = s.fns.filter((f) => f.body[0] < fn.at && fn.body[1] <= f.body[1] && f !== fn).at(-1);
    if (!fn) continue;
    const body = s.code.slice(...fn.body);
    const app = m[1].replace(/\$/g, "\\$");
    if (!/jwtVerify|\b401\b|[uU]nauthori[sz]ed/.test(body) || new RegExp(`\\b${app}\\s*\\.\\s*(?:get|post|put|patch|delete|route|all)\\s*[(<]`).test(body) || /\.register\s*\(\s*(?:import\(|\w*[rR]out|autoload|AutoLoad)/.test(body)) continue;
    // handed to register() somewhere, next to routes that count on it
    const used = x.files.some((p) => {
      const o = p === s.file ? null : read(x, p);
      if (!o || !/\.register\s*\(/.test(o.bare)) return false;
      const names = [...imports(x, o)].filter(([, to]) => to.file === s.file).map(([n]) => n);
      return names.some((n) => new RegExp(`\\.register\\s*\\(\\s*${n.replace(/\$/g, "\\$")}\\b`).test(o.bare)) && [...o.bare.matchAll(/\.register\s*\(/g)].length > 1;
    });
    const refs = x.files.some((p) => p !== s.file && /onRequest\s*:|preHandler\s*:|\.authenticate\b/.test(x.repo.code.files.get(p)));
    if (used && !refs && !/export\s+default\s+\w+\s*\(/.test(s.bare)) add("gate-never-runs", place(s.file, s.text, m.index));
  }
}

// ------------------------------------------------------------------------------------------------ what is written, what is sent

const LOOSE = /\bz(?:od)?\s*\.\s*looseObject\s*\(|\.\s*passthrough\s*\(\s*\)|\.\s*loose\s*\(\s*\)|\.\s*catchall\s*\(\s*z\s*\.\s*(?:any|unknown)|\bv\s*\.\s*looseObject\s*\(|\.unknown\s*\(\s*(?:true)?\s*\)|allowUnknown\s*:\s*true/;
/** The schema a name stands for, here or in the file it comes from: its text, or null. */
function schemaText(x, s, name) {
  const d = [...(defsOf(s).get(name) ?? [])].find((y) => y.whole);
  if (d) return s.code.slice(d.from, d.to);
  const to = imports(x, s).get(name);
  const o = to ? read(x, to.file) : null;
  const e = o ? (defsOf(o).get(to.name) ?? []).find((y) => y.whole) : null;
  return e ? o.code.slice(e.from, e.to) : null;
}

/** Whether an expression is all of what was sent: "loose" a schema that keeps unknown fields, "param" an action's object, "body" the body as it is; null. */
function everything(x, h, s, a, b, tainted, deep = 0) {
  if (deep > 6 || a < 0) return null;
  a = skip(s.bare, a, b);
  let t = s.bare.slice(a, b).trim().replace(/^await\s+/, "").replace(/\s+as\s+[\w$<>.[\] ]+$/, "");
  a = s.bare.indexOf(t, a);
  const code = s.code.slice(a, a + t.length);
  if (t[0] === "{" && s.match[a] === a + t.length - 1) {
    const list = entries(s, a);
    for (const e of list) if (e.spread) {
      const v = everything(x, h, s, e.from, e.to, tainted, deep + 1);
      if (v && !list.some((y) => y.key && RANK.test(flat(y.key)) && y.from > e.from)) return v;
    }
    return null;
  }
  const parsed = /^([\w$]+)\s*\.\s*(?:parse|safeParse|parseAsync|safeParseAsync|validate|validateAsync|validateSync)\s*\(/.exec(t);
  if (parsed) return LOOSE.test(schemaText(x, s, parsed[1]) ?? "") ? "loose" : null;
  const read1 = /^(?:readValidatedBody|getValidatedQuery)\s*\(\s*\w+\s*,\s*(?:\(?\w+\)?\s*=>\s*)?([\w$]+)\s*\.\s*(?:parse|safeParse)/.exec(t);
  if (read1) return LOOSE.test(schemaText(x, s, read1[1]) ?? "") ? "loose" : null;
  if (/^c\s*\.\s*req\s*\.\s*valid\s*\(/.test(t)) {
    const schema = /[zv]Validator\s*\(\s*["'`](?:json|form)["'`]\s*,\s*([\w$]+)/.exec(h.guards ?? "")?.[1];
    return schema && LOOSE.test(schemaText(x, s, schema) ?? "") ? "loose" : null;
  }
  if (tainted.top && /^(?:(?:req|request|ctx\.request)\s*\.\s*body|(?:req|request|c\.req)\s*\.\s*json\s*\(\s*\)|readBody\s*(?:<[^()]*>)?\(\s*\w+\s*\))$/.test(t)) return "body";
  const form = /^Object\s*\.\s*fromEntries\s*\(\s*(?:([\w$]+)|await\s+(?:event\s*\.\s*)?(?:req|request)\s*\.\s*formData\s*\(\s*\))(?:\s*\.\s*entries\s*\(\s*\))?\s*\)$/.exec(t);
  if (form) {
    const d = form[1] ? def(s, form[1], a) : null;
    return !form[1] || (d ? /\.\s*formData\s*\(\s*\)\s*$/.test(s.bare.slice(d.from, d.to)) : /[fF]orm(?:Data)?$/.test(form[1]) && tainted.has(form[1])) ? "body" : null;
  }
  if (/^Object\s*\.\s*fromEntries\s*\(/.test(t)) return null;
  const m = /^([\w$]+)((?:\s*[?!]?\.\s*(?:data|output|value))?)$/.exec(t);
  if (!m) return null;
  const d = def(s, m[1], a);
  if (d) {
    if (d.whole || (d.key === "data" && /safeParse/.test(s.bare.slice(d.from, d.to)))) return everything(x, h, s, d.from, d.to, tainted, deep + 1);
    // const { password, ...rest } = body
    const rest = new RegExp(`\\.\\.\\.\\s*${m[1].replace(/\$/g, "\\$")}\\s*\\}`).exec(s.bare.slice(d.at, d.from));
    if (!rest || RANK_WORD.test(s.bare.slice(d.at, d.from))) return null;
    return everything(x, h, s, d.from, d.to, tainted, deep + 1);
  }
  if (m[2] || !tainted.has(m[1])) return null;
  for (const list of takes(s, fnAt(s, a) ?? h.fn)) for (const p of list) if (p.name === m[1] && p.key === null) return /^(?:string|number|boolean|Date|FormData|File)\b/.test(p.type ?? "") ? null : tainted.how ?? "param";
  return tainted.how ?? "param";
}
const RANK_WORD = /\b(?:role|roles|isAdmin|is_admin|admin|plan|credits?|balance|tier|permissions?|isStaff|is_staff)\b/;

/** The whole of what was sent, written to an account that keeps roles, plans or credits. */
function accounts(x, add, h) {
  const list = reach(x, h).filter(({ q }) => (q.op === "update" || q.op === "insert") && q.data && PEOPLE.test(one(q.t.name)) && [...q.t.cols.keys()].some((c) => RANK.test(c)));
  if (!list.length) return;
  const front = inFront(x, h);
  if (ROLE.test(front.text) || ROLE.test(front.bodies) || asksRole(x, h) || AREA.test(`${h.s.file} ${h.path ?? h.way ?? ""}`)) return;
  // another machine, which shows a key or a signature
  if (/process\.env\.\w*(?:KEY|SECRET|TOKEN)|timingSafeEqual|constructEvent|[sS]ignature|\bverify(?:Webhook|Signature)\w*\s*\(/.test(`${h.s.code.slice(h.fn.at, h.fn.body[1])} ${h.kind === "router" ? front.bodies.replace(/\bjwt\s*\.\s*verify\s*\([^;\n]*/g, "") : ""}`.replace(/\bJWT_\w+/g, ""))) return;
  for (const { q, s, tainted, path } of list) {
    const how = everything(x, h, s, q.data[0], q.data[1], tainted);
    if (!how) continue;
    // logic.mjs names a route's body written where it was read; here it is a server action's form, or it went through a function or a loose schema
    const near = path.length === 1;
    if (how === "body" && near && !/^(?:action|made)$/.test(h.kind)) continue;
    if (how === "param" && near && h.kind !== "action" && h.kind !== "nest" && h.kind !== "trpc") continue;
    if (how === "param" && !near && !came(x, h, path, 0)) continue;
    if (h.kind === "trpc" && how === "param" && !(LOOSE.test(h.guards) || !/\.input\s*\(/.test(h.guards))) continue;
    // Nest drops what a class does not name only when it is told to
    if (h.kind === "nest" && (/whitelist\s*:\s*true|ZodValidationPipe/.test(x.apart()) || takes(h.s, h.fn).flat().some((p) => p.deco === "Body" && !/^(?:any|Partial<|Prisma\.|Record<|[A-Z]\w*(?:Dto|DTO|Input|Entity)?)/.test(p.type ?? "any")))) continue;
    const texts = path.map((p) => p.s.code.slice(...p.fn.body)).join("\n");
    if (RANK_WORD.test(texts.replace(/\bselect\s*:\s*\{[^{}]{0,600}\}|\brole\s*:\s*["'`]\w+["'`]/g, "")) || /\bpick\s*\(|\bomit\s*\(|whitelist|allowed|sanitiz|hasOwn/i.test(texts)) continue;
    add("account-any-field", place(s.file, s.text, q.at, s === h.s ? {} : { from: `${h.s.file}:${lineOf(h.s.text, h.at)}` }));
  }
}
/** Whether the first call on the way was given all of what was sent, not an object of named fields. */
function came(x, h, path, i) {
  const { s, fn } = path[i];
  const to = path[i + 1];
  const tainted = i === 0 ? saidTo(h) : new Set(path[i].ids);
  for (const c of callsIn(s, ...fn.body)) {
    const hit = called(x, s, c.name);
    if (hit?.fn !== to.fn) continue;
    for (const [a, b] of pieces(s, c.open)) {
      const how = everything(x, h, s, a, b, tainted);
      if (how === "body" || how === "loose" || (how === "param" && (h.kind === "action" || h.kind === "nest" || i > 0))) return i + 2 >= path.length || came(x, h, path, i + 1);
    }
  }
  return false;
}

/** Whole rows of a table that keeps password hashes or tokens, on their way to the browser. */
function sent(x, add, h) {
  if (h.kind === "form" || h.kind === "graph" || h.kind === "action" && h.method !== "POST") return;
  const secret = (t) => t && [...t.cols.keys()].some((c) => SECRET.test(c)) && !/select\s*:\s*false|toJSON|exclude\s*:|defaultScope/.test(t.text);
  const all = tables(x);
  const look = (s, fn, deep) => {
    const out = [];
    for (const q of queries(x, s)) {
      if (q.op !== "read" || !inside(fn.body, q.at) || q.hides) continue;
      const bad = q.picks === null && secret(q.t) ? q.t : null;
      // include: { author: true }: the rows of that table come along whole
      const along = !bad && q.shows ? [...q.shows.matchAll(/["'`]?(\w+)["'`]?\s*:\s*true\b/g)].map((m) => all.get(q.t.links.get(flat(m[1])) ?? "")).find(secret) : null;
      if ((bad || along) && !(bad && /\bselect\b|\bcount\b/.test(q.joins ?? "") && q.sql && q.picks !== null)) out.push({ s, q, at: q.at, end: q.end, along: !!along });
    }
    if (deep < 2) for (const c of callsIn(s, ...fn.body)) {
      const hit = SAYS.test(c.name) ? null : called(x, s, c.name);
      if (!hit || hit.fn === fn) continue;
      const inner = look(hit.s, hit.fn, deep + 1).find((y) => leaves(x, hit.s, hit.fn, y, true, h));
      if (inner) out.push({ ...inner, s, at: c.at, end: s.match[c.open], q0: inner.q0 ?? inner.q, s0: inner.s0 ?? inner.s, q: null });
    }
    return out;
  };
  for (const y of look(h.s, h.fn, 0)) {
    if (!leaves(x, h.s, h.fn, y, false, h)) continue;
    const q = y.q ?? y.q0;
    const s = y.q ? h.s : y.s0;
    if (x.hides()) return;
    add("people-rows-sent", place(s.file, s.text, q.at, y.q ? {} : { from: `${h.s.file}:${lineOf(h.s.text, y.at)}` }));
  }
}
/** Whether the rows found at `y.at` leave the function whole: returned, or handed to a component that runs in the browser. */
function leaves(x, s, fn, y, any, h) {
  const { bare } = s;
  const after = chain(s, y.end).length ? "." : bare[skip(bare, y.end + 1)];
  const tail = after === "." && chain(s, y.end).every((c) => /^(?:lean|exec|limit|sort|skip|all|get|rows|0)$/.test(c.name)) ? ";" : after;
  if (tail === "." || tail === "[") return false;
  const lead = bare.slice(Math.max(fn.body[0], y.at - 200), y.at);
  if ((!fn.block && !lead.trim().replace(/^await$/, "")) || /\breturn\s+(?:\(?\s*await\s+)?(?:\{\s*[\w$]+\s*:\s*(?:await\s+)?)?$/.test(lead)) return h.kind !== "page" || any;
  for (const list of defsOf(s).values()) for (const d of list) {
    if (!(d.from <= y.at && y.at < d.to) || !inside(fn.body, d.at) || !/^(?:await\s+)?$/.test(bare.slice(d.from, y.at).trim() ? `${bare.slice(d.from, y.at).trim()} ` : "") || !(d.whole || bare[d.at + bare.slice(d.at, d.at + 12).search(/[[{]/)] === "[")) continue;
    const n = d.name.replace(/\$/g, "\\$");
    const rest = bare.slice(d.to, fn.body[1]);
    if (new RegExp(`\\bdelete\\s+${n}\\b|(?<![\\w$.])${n}\\s*[.[][^;\\n]{0,60}=(?!=)|\\}\\s*=\\s*${n}\\b|=\\s*${n}\\s*\\.\\s*map|\\bfor\\s*\\([^)]*\\bof\\s+${n}\\b`).test(rest)) continue;
    for (const r of rest.matchAll(/\breturn\s*/g)) {
      const at = d.to + r.index + r[0].length;
      const word = (o, e) => new RegExp(`^(?:JSON\\s*\\.\\s*parse\\s*\\(\\s*JSON\\s*\\.\\s*stringify\\s*\\(\\s*${n}\\s*\\)\\s*\\)|${n})$`).test(bare.slice(o, e).trim());
      if (word(at, exprEnd(bare, at))) return h.kind !== "page" || any;
      const call = /^(?:data|defer|json)\s*\(\s*/.exec(bare.slice(at, at + 20));
      const o = call ? at + call[0].length : at;
      if (call && s === h.s && !y.along && /^json/.test(call[0])) continue;
      if (bare[o] !== "{" || s.match[o] < 0) continue;
      const list1 = entries(s, o);
      const props = list1.find((e) => e.key === "props");
      const es = props && bare[props.from] === "{" ? entries(s, props.from) : list1;
      if (es.some((e) => e.key && !e.method && word(e.from, e.to))) return h.kind !== "page" || any;
    }
    if (y.along && new RegExp(`\\b(?:json|send)\\s*\\(\\s*(?:\\{[^{}]{0,200}?(?:[\\w$]+\\s*:\\s*)?)?${n}\\s*[,})]`).test(rest)) return true;
    // <Profile user={user} />, where Profile runs in the browser
    if (h.kind === "page") for (const m of rest.matchAll(new RegExp(`<([A-Z][\\w$]*)\\b[^<>]{0,400}?=\\{\\s*${n}\\s*\\}`, "g"))) {
      const to = imports(x, s).get(m[1]);
      if (to && CLIENT.test(x.repo.code.files.get(to.file) ?? "")) return true;
    }
  }
  return false;
}

/** Every hole of these kinds in the source files: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const memo = new Map();
  const once = (k, make) => () => (memo.has(k) ? memo.get(k) : (memo.set(k, make()), memo.get(k)));
  const x = { repo, parts: new Map(), calls: new Map(), tables: null, drizzle: new Set(), files: [] };
  for (const [file, text] of repo.code.files) if (JS.test(file) && !TOOLING.test(file) && text.length <= LONG && !CLIENT.test(text) && !/\.d\.ts$/.test(file)) x.files.push(file);
  const some = (re) => x.files.map((p) => repo.code.files.get(p)).concat([...repo.conf].filter(([p]) => /\.sql$/.test(p)).map(([, t]) => t)).map((t) => re.exec(t)?.[0]).filter(Boolean).join("\n");
  x.apart = once("apart", () => some(new RegExp(`${APART.source}|whitelist\\s*:\\s*true|ZodValidationPipe|graphql-shield|@(?:auth|is[A-Z]|has[A-Z]|own|can[A-Z]|require|allow|deny)\\w*(?=\\s*(?:\\(|\\n|on\\b))`, "i")));
  x.hides = once("hides", () => /\S/.test(some(/\bomit\s*:\s*\{[^{}]{0,200}\{[^{}]{0,200}(?:password|hash|token|secret)|\$extends\s*\(|class-transformer|ClassSerializerInterceptor|set\s*\(\s*["'`]toJSON/i)));
  tables(x);
  for (const file of x.files) {
    const text = repo.code.files.get(file);
    const looks = /\b(?:url|originalUrl|href)\b/.test(text) && /\.\s*(?:includes|endsWith|indexOf|match|search|test)\s*\(/.test(text) && /\b40[13]\b|[uU]nauthori|[aA]uth|jwt|redirect/.test(text);
    if (!looks && !STARTS.test(text) && !STARTS.test(file)) continue;
    const s = read(x, file);
    if (!s) continue;
    if (looks) anyText(x, add, s);
    unplugged(x, add, s);
    if (!x.tables.size) continue;
    const list = handlersOf(x, s);
    if (!list.length) continue;
    forStaff(x, add, s);
    layouts(x, add, s);
    for (const h of list) {
      records(x, add, h);
      accounts(x, add, h);
      sent(x, add, h);
    }
  }
  if (x.tables.size) {
    gates(x, add);
    mounted(x, add);
    unasked(x, (id, p) => found.get("gate-left-out")?.some((y) => y.file === p.file) || add(id, p));
  }
  return found;
}
/** A word every file with a way in has, in its name or its text. */
const STARTS = /(?:^|\/)(?:route|page|\+server|\+page\.server|\+layout\.server|middleware|proxy)\.[jt]sx?$|(?:^|\/)(?:pages\/api|server\/(?:api|routes|middleware))\/|["']use server["']|\b(?:loader|action)\b|\.\s*(?:get|post|put|patch|delete|all|use|addHook)\s*(?:<[^()\n]{0,200}>)?\(|[pP]rocedure\b|@Controller\b|\bgetServerSideProps\b|\b(?:Query|Mutation|Queries|Mutations)(?:Resolvers?)?\s*[:=]/;
