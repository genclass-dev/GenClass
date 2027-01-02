// The ways into an app in Java or Kotlin (doors.mjs): the addresses the annotations of Spring, JAX-RS (Quarkus, Jersey),
// Micronaut and the servlets give a method, those told in code (Spring's RouterFunctions, Ktor, Javalin: `toldIn`), what
// the method and the classes it calls do, and what asks who is there: a chain of Spring Security, an annotation that
// something switches on, a check of the app's own that a stranger is followed through (`stranger`), or the framework.
//
// Invariants:
// - A sign-in that is said to be there and is not costs more than one that was missed. `gate` is given only when, for
//   every app the code runs in, every profile that may be on and every branch of the configuration, what was read turns a
//   stranger away. Where these disagree, or a part could not be read, no sign-in is claimed and `unread` says why.
// - Read from the text, no parser and nothing run: `values` says what an expression stands for (constants, lists, matchers,
//   the app's settings), and what it cannot tell stays a hole in the text that may be anything, never a guess.
// - The rules of a chain are read in the order they are asked (`walk`), helpers and branches too, and only where Spring
//   takes rules from: a matcher in csrf(...) or requiresChannel(...) is none.
// - A file made to hold the check up does not: what is followed is counted (MOST.steps, MOST.judged), and past that nothing
//   is claimed; ways in that were not read are counted and handed on (`more`).

import { asShown, joined, shownAt } from "./doors-words.mjs";
import { hide } from "./hide.mjs";

/** One method's text as far as it says what is done. */
const DOES = {
  reads: /\.\s*(?:find|query|select|load|exists|count)\w*\s*\(|\.\s*(?:get(?:One|ById|ReferenceById)|listAll|streamAll)\s*\(|\bSELECT\s/,
  writes: /\.\s*(?:save|insert|persist|merge|saveAll|saveAndFlush|batchUpdate|executeUpdate)\w*\s*\(|(?:jdbc\w*|[tT]emplate|[rR]epo\w*|mapper|dao)\s*\.\s*update\w*\s*\(|\bINSERT\s+INTO\b|\bUPDATE\s+[\w".`]{1,60}\s+(?:\w+\s+)?SET\b/,
  deletes: /\.\s*delete\w*\s*\(|\bDELETE\s+FROM\b/,
  pays: /\b(?:PaymentIntent|Charge|Refund|Transfer|Payout)\s*\.\s*create\s*\(|\bcom\.stripe\b|\bSessionCreateParams\b/,
  sends: /\b\w*[mM]ail\w*\s*\.\s*send\w*\s*\(|\bSimpleMailMessage\b|\bMimeMessageHelper\b/,
  model: /\b[cC]hatClient\b|\bChatModel\b|\bOpenAi\w*/,
  files: /\bFiles\s*\.\s*(?:write|copy|move|delete|newOutputStream|newBufferedWriter|createDirector)\w*\s*\(|\.\s*transferTo\s*\(|\bnew\s+FileOutputStream\b/,
  runs: /\bProcessBuilder\b|\bgetRuntime\s*\(\s*\)\s*\.\s*exec\b/,
  opens: /\b[rR]estTemplate\b|\b[wW]ebClient\b|\bRestClient\b|\bHttpClient\b|\bnew\s+URL\s*\(|\bopenStream\s*\(/,
};
/**
 * The most addresses one annotation gives, and the most ways in of one file: a file made to fill the memory gets no
 * further. `steps`: words of configuration and expressions looked at in one repository, what comes after is not read.
 */
const MOST = { addresses: 60, doors: 2000, steps: 1_500_000, judged: 20_000_000 };

const folder = (file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
/** Adds to a list that a map keeps by a key. */
const put = (map, k, v) => (map.has(k) ? map.get(k).push(v) : map.set(k, [v]));
/** `f(k)`, worked out once for each `k`. */
function once(f) {
  const had = new Map();
  return (k) => {
    if (!had.has(k)) had.set(k, f(k));
    return had.get(k);
  };
}

/** Whether a word stands anywhere in a file, looked for once for each file. */
function inFile(re) {
  const had = new WeakMap();
  return (u) => {
    if (!had.has(u)) had.set(u, re.test(u.bare));
    return had.get(u);
  };
}

// ------------------------------------------------------------------------------------------------ addresses

/** A part of a text that could not be read, with its name: it may stand for anything, slashes too. */
const HOLE = /\u0001([^\u0002]*)\u0002/;
const HOLES = /\u0001([^\u0002]*)\u0002/g;
const hole = (name) => `\u0001${name.replace(/[\u0000-\u0020]+/g, " ").trim().slice(0, 60)}\u0002`;
const unknown = (name = "") => [{ verb: null, text: hole(name) }];

/** "/orders/{id:\\d+}" -> "/orders/:id"; Micronaut's "/orders{?max,page}" -> "/orders" */
const way = (p) => p.replace(/\{[?&][^{}]*\}/g, "").replace(/\{[*/+#.]?(\w+)(?:\*|\?|\.\.\.)?(?::(?:[^{}]|\{[^{}]*\})*)?\}|<(\w+)>/g, (_, a, b) => `:${a ?? b}`).replace(/\{\.\.\.\}/g, "*");
/** An address as it is shown: a part that could not be read stands there by its name. */
const shown = (p) => p.replace(HOLES, (_, name) => (/^\$\{/.test(name) ? name : `{${name}}`));

/** Whether one part of a pattern (`*`, `?`, `{id}`, `v{n}`) fits one part of an address. No regular expression: a row of stars must not take for ever. */
function partFits(p, s) {
  const q = p.replace(/\{[^{}]*\}/g, "*").replace(/\*{2,}/g, "*");
  let i = 0;
  let k = 0;
  let star = -1;
  let from = 0;
  while (k < s.length) {
    if (i < q.length && (q[i] === "?" || q[i] === s[k]) && q[i] !== "*") i++, k++;
    else if (q[i] === "*") (star = i++), (from = k);
    else if (star >= 0) (i = star + 1), (k = ++from);
    else return false;
  }
  while (q[i] === "*") i++;
  return i === q.length;
}
/** A pattern or an address in its parts. `any[i]`: the part is any number of parts (`**`, `{*rest}`, one that could not be read). */
function shaped(key) {
  const [address, text] = [key[0] === "a", key.slice(1)];
  const many = (x) => HOLE.test(x) || (!address && (x === "**" || /^\{\*\w+\}$/.test(x)));
  // (a hole may hold slashes: what stands beside it in its part cannot be told from it)
  const parts = text.replace(HOLES, "\u0001\u0002").split("/").filter(Boolean).map((x) => (many(x) ? "**" : x)).filter((x, i, l) => x !== "**" || address || l[i - 1] !== "**").slice(0, 60);
  return { parts, any: parts.map((x) => (address ? x === "**" && HOLE.test(text) : x === "**")), hole: HOLE.test(text), slash: /[^/*]\/$/.test(text) };
}
const SHAPES = new Map();
function shape(key) {
  if (SHAPES.size > 20_000) SHAPES.clear();
  if (!SHAPES.has(key)) SHAPES.set(key, shaped(key));
  return SHAPES.get(key);
}
/** Whether two of them can be the same address. */
function meets(p, a) {
  // row[i]: the first i parts of the pattern fit the parts of the address read so far
  let row = [true];
  p.parts.forEach((_, i) => row.push(row[i] && p.any[i]));
  a.parts.forEach((part, k) => {
    const next = [a.any[k] && row[0]];
    p.parts.forEach((x, i) => next.push(p.any[i] ? row[i + 1] || next[i] || row[i] : a.any[k] ? row[i + 1] || next[i] || row[i] : row[i] && partFits(x, part)));
    row = next;
  });
  return row[p.parts.length];
}
/** Whether an address fits a pattern of Spring Security: 2 it does, 1 it may (a part of either could not be read), 0 it does not. */
function fit(pattern, address) {
  // (both start with the same setting: whatever it is, it is the same)
  const start = /^\/?(\u0001[^\u0002]*\u0002)/.exec(address);
  if (start && /^\/?(\u0001[^\u0002]*\u0002)(?=\/|$)/.exec(pattern)?.[1] === start[1]) return fit(pattern.replace(HOLE, ""), address.replace(HOLE, ""));
  const p = shape(`p${pattern}`);
  const a = shape(`a${address}`);
  if (p.parts.length && a.parts.length && !p.any[0] && !a.any[0] && !partFits(p.parts[0], a.parts[0])) return 0;
  if (!meets(p, a)) return 0;
  if (p.hole) return 1;
  if (a.hole) {
    // sure only where the pattern takes in all that can come after what was read
    const n = a.any.indexOf(true);
    return p.any.at(-1) && meets(p, { parts: a.parts.slice(0, n), any: a.any.slice(0, n) }) ? 2 : 1;
  }
  // (`/admin/` is not `/admin`, though some versions take one for the other)
  return p.slash ? 1 : 2;
}
/** The same for one thing a rule names: { verb, text }, or { not: [...] }. `lets`: the rule lets people in. */
function fits(item, q, lets) {
  if (item.not) return 2 - Math.max(0, ...item.not.map((x) => fits(x, q, !lets)));
  // a door that answers every method is as open as its most open one; what a browser asks first (OPTIONS) is not the door
  if (item.verb && (q.verb ? item.verb !== q.verb : !lets || /^(?:OPTIONS|HEAD|TRACE)$/.test(item.verb))) return 0;
  return fit(item.text, q.address);
}
const fitsAny = (items, q, lets) => items.reduce((most, x) => (most === 2 ? 2 : Math.max(most, fits(x, q, lets))), 0);

// ------------------------------------------------------------------------------------------------ the text of a file

const space = (u, k) => u.bare.charCodeAt(k) <= 32;
/** The next place that is no white space. */
function after(u, k) {
  while (k < u.bare.length && space(u, k)) k++;
  return k;
}
/** The last place before `k` that is none. */
function before(u, k) {
  k--;
  while (k >= 0 && space(u, k)) k--;
  return k;
}
function trim(u, from, to) {
  while (from < to && space(u, from)) from++;
  while (to > from && space(u, to - 1)) to--;
  return [from, to];
}
const opens = (u, k) => (u.bare[k] === "(" || u.bare[k] === "[" || u.bare[k] === "{") && u.pair[k] > k;
/** The pieces between two places, cut at `ch` where no bracket is open: [[from, to]]. */
function split(u, from, to, ch) {
  const out = [];
  let start = from;
  for (let k = from; k < to; k++) {
    if (u.bare[k] === ch && (ch !== "+" || (u.bare[k - 1] !== "+" && u.bare[k + 1] !== "+"))) out.push([start, k]), (start = k + 1);
    else if (opens(u, k)) k = u.pair[k];
  }
  out.push([start, to]);
  return out.map(([a, b]) => trim(u, a, b)).filter(([a, b]) => a < b);
}
/** The arguments between the bracket at `open` and its end: [[from, to]]. */
const argsAt = (u, open) => split(u, open + 1, u.pair[open], ",");
const isKotlin = (u) => /\.kt$/.test(u.file);

/** Where a Kotlin expression ends: the line that no other goes on from; `then`: one that stands before an `else` too. */
function lineEnd(u, i, end, then = false) {
  for (let k = (i = after(u, i)); k < end; k++) {
    if (opens(u, k)) k = u.pair[k];
    else if (u.bare[k] === "\n" && !/(?:[=,+\-*/&|.?:(]|->)\s*$/.test(u.bare.slice(Math.max(i, k - 80), k)) && !/^\s*(?:\?*\.|\?:|&&|\|\||[+\-*/]|else\b)/.test(u.bare.slice(k, k + 200))) return k;
    else if (u.bare[k] === ";" || u.bare[k] === "}" || u.bare[k] === ")") return k;
    else if (then && u.bare[k] === "e" && /^[\s})]else\b/.test(u.bare.slice(k - 1, k + 5)) && !/\bif\b/.test(u.bare.slice(Math.max(i, k - 400), k))) return k;
  }
  return end;
}
/** Where a value that starts at `i` ends: its `;`, `,` or closing bracket, in Kotlin its line. */
function valueEnd(u, i, end) {
  const last = isKotlin(u) ? lineEnd(u, i, end) : end;
  for (let k = i; k < last; k++) {
    if (opens(u, k)) k = u.pair[k];
    else if (";,)]}".includes(u.bare[k])) return k;
  }
  return last;
}
/** Where a statement that starts at `k` ends, with all that belongs to an `if` or a loop. */
function statementEnd(u, k, end, deep = 0) {
  for (let n = 0; n < 2000; n++) {
    k = after(u, k);
    if (k >= end || deep > 40) return end;
    if (u.bare[k] === "{") return u.pair[k] > k ? u.pair[k] + 1 : end;
    const head = /^(?:if|for|while|switch|when|try|do|else|catch|finally)\b/.exec(u.bare.slice(k, k + 8))?.[0];
    if (!head) {
      if (isKotlin(u)) return lineEnd(u, k, end, deep > 0);
      for (; k < end; k++) {
        if (opens(u, k)) k = u.pair[k];
        else if (u.bare[k] === ";" || u.bare[k] === "}") return k + (u.bare[k] === ";" ? 1 : 0);
      }
      return end;
    }
    let at = after(u, k + head.length);
    if (u.bare[at] === "(" && u.pair[at] > at) at = u.pair[at] + 1;
    const to = statementEnd(u, at, end, deep + 1);
    const next = /^(?:else|catch|finally)\b/.exec(u.bare.slice(after(u, to), after(u, to) + 8))?.[0];
    if (!next) return to;
    k = after(u, to);
  }
  return end;
}
const NAME = /[A-Za-z_]\w*/y;
/** The links of `A.b("x").c`: [{ name, at, open }], `open` the bracket of a call or -1; null when the text is something else. */
function linksOf(u, from, to) {
  const out = [];
  let k = after(u, from);
  if (/^new\s/.test(u.bare.slice(k, k + 4))) k = after(u, k + 4);
  for (;;) {
    if (u.bare[k] === "<") {
      const m = /^<[\w\s,.?<>[\]]{0,200}?>(?=\s*\w)/.exec(u.bare.slice(k, k + 220));
      if (!m) return null;
      k = after(u, k + m[0].length);
    }
    NAME.lastIndex = k;
    const m = NAME.exec(u.bare);
    if (!m || k + m[0].length > to || out.length > 60) return null;
    const link = { name: m[0], at: k, open: -1 };
    k = after(u, k + m[0].length);
    if (u.bare[k] === "<") {
      const g = /^<[\w\s,.?<>[\]]{0,200}>(?=\s*\()/.exec(u.bare.slice(k, k + 220));
      if (g) k = after(u, k + g[0].length);
    }
    if (u.bare[k] === "(" && u.pair[k] > k && u.pair[k] < to) {
      link.open = k;
      k = after(u, u.pair[k] + 1);
    }
    // (`map { it + "/x" }`, in Kotlin)
    if (u.bare[k] === "{" && u.pair[k] > k && u.pair[k] < to && isKotlin(u)) {
      link.block = k;
      k = after(u, u.pair[k] + 1);
    }
    out.push(link);
    if (k >= to) break;
    if (u.bare.startsWith("!!", k)) k = after(u, k + 2);
    if (u.bare.startsWith("?.", k)) k += 2;
    else if (u.bare[k] === ".") k++;
    else break;
    k = after(u, k);
  }
  return k >= to ? out : null;
}

/** Back from `k` over the annotations that stand before it, to where the member before ends. */
function headFrom(u, k, stop) {
  const kotlin = isKotlin(u);
  let from = k;
  for (let i = k - 1; i > stop; i--) {
    const ch = u.bare[i];
    if (ch === ")" || ch === "]") {
      const o = u.pair[i];
      if (o < 0) continue;
      i = o;
    } else if (ch === ";" || ch === "}" || ch === "{") break;
    else if (ch === "\n") {
      // (Kotlin ends a member with its line, and so does an empty line: only an annotation above belongs to what is below)
      if (!kotlin && !/\n\s*$/.test(u.bare.slice(Math.max(stop, i - 200, 0), i))) continue;
      let e = i - 1;
      while (e > stop && /\s/.test(u.bare[e])) e--;
      if (u.bare[e] === ")" && u.pair[e] >= 0) e = before(u, u.pair[e]);
      if (!/@[\w.:]+\s*$/.test(u.bare.slice(Math.max(stop, e - 100, 0), e + 1))) break;
    }
    from = i;
  }
  return from;
}

/** Where the body of a class opens whose name ends at `k`, or -1: a Kotlin class may have none. */
function classBody(u, k) {
  const kotlin = isKotlin(u);
  for (const end = Math.min(u.bare.length, k + 6000); k < end; k++) {
    const ch = u.bare[k];
    if (ch === "{") return u.pair[k] > k ? k : -1;
    if (ch === ";" || ch === "}" || ch === "=") return -1;
    if (opens(u, k)) k = u.pair[k];
    else if (kotlin && ch === "\n" && !/[,:(<]\s*$/.test(u.bare.slice(Math.max(0, k - 80), k)) && !/^\s*(?:[{:,(]|(?:private|internal|protected|@\w+|constructor)\b[^\n]{0,60}\()/.test(u.bare.slice(k, k + 200))) return -1;
  }
  return -1;
}
/** The classes of a file: { u, name, head, type, from, to, top, decl, inner, outer }. `from` to `to` is the body, `top` to `decl[1]` all that stands before it. */
function classesOf(u) {
  const out = [];
  for (const m of u.bare.matchAll(/(@)?\b(annotation\s+class|enum\s+class|class|interface|record|object|enum)\s+([A-Z]\w*)/g)) {
    if (out.length >= 3000) break;
    const named = m.index + m[0].length;
    const open = classBody(u, named);
    if (open < 0 && !isKotlin(u)) continue;
    const end = open < 0 ? lineEnd(u, named, Math.min(u.bare.length, named + 6000)) : open;
    const top = headFrom(u, m.index, Math.max(-1, m.index - 6000));
    out.push({ u, name: m[3], head: u.code.slice(top, Math.min(end, m.index + 4000)), type: m[2] === "interface" && !m[1], note: !!m[1] || /^annotation/.test(m[2]), enum: /^enum/.test(m[2]), top, decl: [named, end], from: open < 0 ? end : open, to: open < 0 ? end : u.pair[open] + 1, inner: [], outer: null });
  }
  const open = [];
  for (const c of out) {
    while (open.length && open.at(-1).to <= c.from) open.pop();
    if (open.length && c.to > c.from) (c.outer = open.at(-1)), c.outer.inner.push(c);
    if (c.to > c.from) open.push(c);
  }
  return out;
}
/** Whether a place of a class is one of a class inside it. */
const within = (c, i) => c.inner.some((k) => i > k.from && i < k.to);

/** The method whose name stands before the bracket at `open`: { u, name, open, from, body, to, params, text }, with the text above it. */
function methodAt(c, open) {
  const { u } = c;
  const close = u.pair[open];
  const name = /([A-Za-z_]\w*)\s*$/.exec(u.bare.slice(Math.max(c.from, open - 80), open))?.[1];
  if (close < open || !name) return null;
  const rest = /^[^{};=]{0,200}/.exec(u.bare.slice(close + 1, close + 201))[0].length + close + 1;
  let to = rest;
  let body = -1;
  if (u.bare[rest] === "{" && u.pair[rest] > 0) (body = rest), (to = u.pair[rest] + 1);
  else if (u.bare[rest] === "=") (body = rest), (to = lineEnd(u, rest + 1, c.to));
  const from = headFrom(u, open, c.from || -1);
  return { u, name, open, from, body, to, params: u.code.slice(open + 1, close), text: u.code.slice(from, to) };
}
/** The annotations between two places, those inside brackets left out: [{ name, at, open, to }]. */
function notesIn(u, from, to) {
  const out = [];
  for (let k = from; k < to && out.length < 60; k++) {
    if (opens(u, k)) k = u.pair[k];
    else if (u.bare[k] === "@") {
      const m = /^@(?:\w+:)?(?:\w+\.){0,12}(\w+)\s*/.exec(u.bare.slice(k, k + 300));
      if (!m || m[1] === "interface") continue;
      const next = k + m[0].length;
      const open = u.bare[next] === "(" && u.pair[next] > next ? next : -1;
      const end = open < 0 ? k + m[0].trimEnd().length : u.pair[open] + 1;
      out.push({ u, name: m[1], at: k, open, to: end });
      k = end - 1;
    }
  }
  return out;
}
/** The arguments of an annotation by their names: Map(name -> [[from, to]]), "" for those without one. */
function given(a) {
  const out = new Map();
  if (a.open >= 0) for (const [from, to] of argsAt(a.u, a.open)) {
    const m = /^(\w+)\s*=(?!=)\s*/.exec(a.u.bare.slice(from, Math.min(to, from + 80)));
    put(out, m?.[1] ?? "", [from + (m?.[0].length ?? 0), to]);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ settings and builds

/** A text without what stands between two marks, the marks too; one that does not close goes to the end. */
function without(text, from, to) {
  let out = "";
  for (let k = 0; ; ) {
    const a = text.indexOf(from, k);
    if (a < 0) return out + text.slice(k);
    const b = text.indexOf(to, a + from.length);
    out += `${text.slice(k, a)} `;
    if (b < 0) return out;
    k = b + to.length;
  }
}
/** What stands between two marks, each time. */
function between(text, from, to) {
  const out = [];
  for (let k = 0; out.length < 5000; ) {
    const a = text.indexOf(from, k);
    const b = a < 0 ? -1 : text.indexOf(to, a + from.length);
    if (b < 0) return out;
    out.push(text.slice(a + from.length, b));
    k = b + to.length;
  }
  return out;
}

/** "security.permitAll", "security.permit-all" and "SECURITY.PERMIT_ALL" are one setting. */
const plainKey = (k) => k.toLowerCase().replace(/[-_]/g, "");
const unquoted = (t) => t.trim().replace(/^(["'])([\s\S]*)\1$/, "$2");
/** The settings of an application.yml or application.properties: Map(key -> texts). Those of a part for one profile are left out, and `more` says which keys they change. */
function settingsOf(file, text) {
  const out = new Map();
  const more = new Set();
  const lines = text.slice(0, 400_000).split(/\r?\n/).slice(0, 20_000);
  let here = [];
  let mine = !/(?:application|bootstrap)-(?!default\b)[\w-]+\.\w+$/.test(file);
  const flush = () => {
    // (Quarkus: `%prod.` is what the running app has, `%dev.` what only the developers have)
    const prod = [];
    here = here.filter(([k, v]) => {
      const m = /^%\{?([\w,]+)\}?\.(.+)$/.exec(k);
      if (m && m[1].split(",").includes("prod")) prod.push([m[2], v]);
      else if (m && !m[1].split(",").every((x) => DEVELOPERS.test(x))) more.add(m[2].replace(/\[\d+\]/g, ""));
      return !m;
    });
    here.push(...prod);
    for (const [k, v] of here) mine && !here.some(([x]) => /^spring\.(?:config\.activate\.on-?profile|profiles)$/.test(x)) ? put(out, k, v) : more.add(k.replace(/\[\d+\]/g, ""));
    here = [];
  };
  if (/\.properties$/.test(file)) {
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (/^#---/.test(line)) flush();
      while (/\\$/.test(line) && i + 1 < lines.length && line.length < 20_000) line = line.slice(0, -1) + lines[++i].trim();
      const m = /^\s*([^#!=:\s][^=:]{0,200}?)\s*[=:]\s*(.*)$/.exec(line.slice(0, 20_000));
      if (m) here.push([plainKey(m[1].replace(/"/g, "")), m[2].trim()]);
    }
    flush();
    return { out, more };
  }
  // one level for each key or list the line stands in: { at: how far in it stands, key, n: the items so far }
  let open = [];
  for (const raw of lines) {
    if (/^---/.test(raw)) {
      flush();
      open = [];
      continue;
    }
    let rest = raw.replace(/(?:^|\s)#.*$/, "").trimEnd();
    if (!rest.trim()) continue;
    let at = rest.length - rest.trimStart().length;
    rest = rest.trimStart();
    while (/^-(?:\s|$)/.test(rest)) {
      while (open.length && (open.at(-1).at > at || (open.at(-1).at === at && open.at(-1).item))) open.pop();
      const list = open.at(-1);
      const key = `${list?.key ?? ""}[${list ? list.n++ : 0}]`;
      open.push({ at, key, n: 0, item: true });
      const skipped = rest.length - rest.slice(1).trimStart().length;
      rest = rest.slice(skipped);
      at += skipped;
    }
    const m = /^("[^"]{0,200}"|'[^']{0,200}'|[^\s:#"'[{][^:#]{0,200}?)\s*:(?:\s+(.*))?$/.exec(rest);
    if (!m) {
      if (open.length && rest) here.push([open.at(-1).key, unquoted(rest)]);
      continue;
    }
    while (open.length && open.at(-1).at >= at) open.pop();
    const key = [open.at(-1)?.key, plainKey(unquoted(m[1]))].filter(Boolean).join(".");
    if (m[2] === undefined || m[2] === "" || /^[|>][+-]?$/.test(m[2])) open.push({ at, key, n: 0 });
    else if (/^\[.*\]$/.test(m[2])) m[2].slice(1, -1).split(",").forEach((x, i) => here.push([`${key}[${i}]`, unquoted(x)]));
    else here.push([key, unquoted(m[2])]);
  }
  flush();
  return { out, more };
}
/** Settings files put together: { any, get(key) -> texts or null, under(key) -> [[rest of the key, text]] }. */
function settings(files) {
  const all = files.map((f) => settingsOf(f.file, f.text));
  const has = new Map();
  for (const { out } of all) for (const [k, v] of out) has.set(k, v.at(-1));
  const other = new Set(all.flatMap((x) => [...x.more]));
  // (what only the developers' own profile changes is no matter)
  const grave = all.filter((x, i) => !DEVELOPERS.test(/-([\w-]+)\.\w+$/.exec(files[i].file)?.[1] ?? "")).flatMap((x) => [...x.more]);
  const get = (name) => {
    const key = plainKey(name);
    // (what a profile's own file changes is not known here)
    if (other.has(key)) return null;
    if (has.has(key)) return has.get(key).split(",").map((x) => x.trim()).filter(Boolean);
    const list = [];
    for (let i = 0; has.has(`${key}[${i}]`); i++) list.push(has.get(`${key}[${i}]`));
    return list.length ? list : null;
  };
  const under = (name) => [...has].filter(([k]) => k.startsWith(plainKey(name))).map(([k, v]) => [k.slice(plainKey(name).length), v]);
  return { any: files.length > 0, get, under, changed: (name) => other.has(plainKey(name)), unsure: (name) => grave.some((k) => k.startsWith(plainKey(name))) };
}

/** What brings Spring Security into a Spring Boot app, with a sign-in on every address until the app says otherwise. */
const BRINGS = /^(?:spring-boot-starter-(?:security|oauth2-(?:client|resource-server|authorization-server)|security-oauth2-(?:client|resource-server|authorization-server))|okta-spring-boot-starter|keycloak-spring-boot-starter|spring-cloud-azure-starter-active-directory(?:-b2c)?|azure-(?:spring-boot-starter-)?active-directory(?:-spring-boot-starter)?)$/;
const TAKES = /(?<![\w.])(?:implementation|api|compile|runtimeOnly|runtime|providedCompile|providedRuntime)(?![\w.])[ \t]*/g;
/** Where the bracket at `open` of a text closes, or -1. */
function closing(t, open) {
  const [a, b] = t[open] === "(" ? ["(", ")"] : ["{", "}"];
  for (let k = open, n = 0; k < t.length; k++) if (t[k] === a) n++;
  else if (t[k] === b && --n === 0) return k;
  return -1;
}
/** What a piece of a Gradle file takes in: [{ name, group }], [{ path }] for a project of its own. `names`: the version catalog's. */
function takesIn(t, names) {
  const out = [];
  let n = 0;
  for (const m of t.matchAll(TAKES)) {
    if (n++ > 3000) break;
    const at = m.index + m[0].length;
    let end = t[at] === "(" ? closing(t.slice(at, at + 6000), 0) : -1;
    if (end >= 0) end += at;
    else for (end = at; end < t.length && end < at + 2000 && (t[end] !== "\n" || /,\s*$/.test(t.slice(Math.max(at, end - 20), end))); ) end++;
    const s = t.slice(at, end);
    for (const p of s.matchAll(/\bproject\s*\(\s*(?:path\s*[:=]\s*)?["']([\w:./-]{1,200})["']/g)) out.push({ path: p[1] });
    for (const p of s.matchAll(/\bprojects\.([\w.]{1,200})/g)) out.push({ path: p[1].replace(/\.(?:dependencyProject|get)$/, "") });
    for (const p of s.matchAll(/["']([\w.-]{1,120}):([\w.-]{1,120})(?::[^"'\n]{0,80})?["']/g)) out.push({ group: p[1], name: p[2] });
    const name = /\bname\s*[:=]\s*["']([\w.-]{1,120})["']/.exec(s);
    if (name) out.push({ name: name[1] });
    for (const p of s.matchAll(/\b(?:libs|\w{1,40}Libs|deps)\.([\w.]{1,160})/g)) {
      const alias = p[1].replace(/\.get$/, "").replace(/[-_.]/g, "-");
      for (const n of names.get(alias) ?? [alias]) out.push({ name: n });
    }
  }
  return out;
}
/** The names of a version catalog (gradle/libs.versions.toml): Map(alias -> artifacts). */
function catalogOf(text) {
  const out = new Map();
  const plain = (a) => a.replace(/[-_.]/g, "-");
  for (const m of text.matchAll(/^[ \t]*([\w-]{1,120})[ \t]*=[ \t]*(?:["'][\w.-]{1,120}:([\w.-]{1,120})[:"']|\{[^{}\n]{0,300}?\b(?:module[ \t]*=[ \t]*["'][\w.-]{1,120}:|name[ \t]*=[ \t]*["'])([\w.-]{1,120})["'])/gm)) out.set(plain(m[1]), [m[2] ?? m[3]]);
  for (const m of text.matchAll(/^[ \t]*([\w-]{1,120})[ \t]*=[ \t]*\[([^\]]{0,4000})\]/gm)) out.set(`bundles-${plain(m[1])}`, [...m[2].matchAll(/["']([\w.-]+)["']/g)].flatMap((x) => out.get(plain(x[1])) ?? [x[1]]));
  return out;
}

/**
 * The parts of a repository, by their build files, and which of them run together: { of(file), apps(part) }. An app:
 * { parts: Set, libs: Set } of names it takes in, its own parts' too.
 * @param {(part: object | null) => boolean} starts  whether a part has a class an app is started by
 */
function partsOf(builds, starts) {
  const names = new Map(builds.filter((b) => /\.toml$/.test(b.file)).flatMap((b) => [...catalogOf(b.text)]));
  const list = builds.filter((b) => !/\.toml$/.test(b.file)).map(({ file, text }) => {
    const dir = folder(file);
    if (/\.xml$/.test(file)) {
      let t = without(text, "<!--", "-->");
      // (what is only named there for others to take is taken in by nobody yet)
      for (const tag of ["dependencyManagement", "build", "reporting", "modules", "profiles", "exclusions"]) t = without(t, `<${tag}>`, `</${tag}>`);
      const tag = (s, name) => new RegExp(`<${name}>\\s*([^<\\s]+)`).exec(s)?.[1] ?? null;
      const parent = between(t, "<parent>", "</parent>")[0] ?? "";
      const own = without(t, "<parent>", "</parent>");
      const top = without(own, "<dependencies>", "</dependencies>");
      const takes = between(own, "<dependency>", "</dependency>").filter((d) => tag(d, "scope") !== "test").map((d) => ({ name: tag(d, "artifactId"), group: tag(d, "groupId") }));
      return { dir, name: tag(top, "artifactId") ?? dir.split("/").at(-1), group: tag(top, "groupId") ?? tag(parent, "groupId"), parent: tag(parent, "artifactId"), takes, below: [], to: [], war: tag(top, "packaging") === "war" };
    }
    let t = without(text, "/*", "*/").replace(/(?<![:"'\w])\/\/[^\n]*/g, " ");
    const below = [];
    const to = [];
    // a root file speaks for the projects under it, for all or by name
    for (let n = 0; n < 200; n++) {
      const m = /(?<![\w.])(?:(subprojects|allprojects|configure\s*\(\s*(?:subprojects|allprojects)[^{}\n]{0,80}\))|buildscript|(?:configure\s*\(\s*)?project\s*\(\s*["']([\w:./-]{1,200})["']\s*\)\s*\)?)\s*\{/.exec(t);
      if (!m) break;
      const open = m.index + m[0].length - 1;
      const end = closing(t, open);
      const inside = takesIn(t.slice(open, end < 0 ? t.length : end), names);
      if (m[1]) below.push(...inside);
      else if (m[2]) to.push({ path: m[2], takes: inside });
      t = `${t.slice(0, m.index)} ${end < 0 ? "" : t.slice(end + 1)}`;
    }
    return { dir, name: dir.split("/").at(-1), group: null, parent: null, takes: takesIn(t, names), below, to, gradle: true, war: /(?:\bid\s*\(?\s*|\bplugin\s*:\s*)["']war["']/.test(text) };
  });
  const byDir = [...list].sort((a, b) => b.dir.length - a.dir.length);
  const of = once((file) => byDir.find((b) => b.dir === "" || file.startsWith(`${b.dir}/`)) ?? null);
  const plain = (s) => s.toLowerCase().split(/[:/.]/).map((x) => x.replace(/[^a-z\d]/g, "")).filter(Boolean);
  /** The part a Gradle path means (`:libs:web`, `projects.libs.web`): the folder that ends like it, the nearest one. */
  const endings = new Map();
  for (const b of list) if (b.gradle) plain(b.dir).slice(-12).forEach((_, i, l) => put(endings, l.slice(i).join("/"), b));
  const atPath = (path, from) => {
    const fits = [...(endings.get(plain(path).join("/")) ?? [])].slice(0, 200);
    const near = (b) => { let n = 0; while (n < b.dir.length && b.dir[n] === from.dir[n]) n++; return n; };
    return fits.sort((a, b) => near(b) - near(a) || a.dir.length - b.dir.length)[0] ?? null;
  };
  const under = (a, b) => a !== b && (b.dir === "" || a.dir.startsWith(`${b.dir}/`));
  /** All a part takes in itself: what it names, what its parent gives to all, what a root file says for it. */
  const takes = once((part) => {
    const out = [...part.takes];
    for (let p = part, n = 0; p?.parent && n < 10; n++) {
      p = list.find((b) => b !== p && !b.gradle && b.name === p.parent);
      if (p) out.push(...p.takes);
    }
    for (const b of list) if (b.gradle && under(part, b)) out.push(...b.below, ...b.to.filter((x) => atPath(x.path, b) === part).flatMap((x) => x.takes));
    return out;
  });
  const byName = new Map();
  for (const b of list) if (!b.gradle) put(byName, b.name, b);
  /** The parts and the names of others that a part takes in itself. */
  const needs = once((part) => {
    const parts = new Set();
    const libs = new Set();
    for (const d of takes(part)) {
      const to = d.path ? atPath(d.path, part) : (byName.get(d.name) ?? []).find((b) => !d.group || !b.group || /\$\{/.test(d.group + b.group) || b.group === d.group);
      if (to) parts.add(to);
      else if (d.name) libs.add(d.name);
    }
    return { parts, libs };
  });
  const inside = once((part) => {
    const parts = new Set([part]);
    const libs = new Set();
    for (const p of parts) {
      if (!p) continue;
      for (const x of needs(p).parts) parts.add(x);
      for (const x of needs(p).libs) libs.add(x);
    }
    return { parts, libs };
  });
  return {
    of,
    apps: once((part) => {
      // (a file no build file speaks for: what the repository's build files take in is all that is known)
      if (!part) return [{ parts: new Set([null]), libs: new Set(list.flatMap((b) => [...inside(b).libs])) }];
      const takers = list.filter((b) => inside(b).parts.has(part));
      const started = takers.filter(starts);
      const ends = started.length ? started : takers.length > 200 ? takers : takers.filter((b) => !takers.some((o) => o !== b && inside(o).parts.has(b) && !inside(b).parts.has(o)));
      return (ends.length ? ends : [part]).map(inside);
    }),
  };
}

// ------------------------------------------------------------------------------------------------ what a name stands for

/** Frameworks' own ways to name a set of addresses. */
const STATIC = ["/css/**", "/js/**", "/images/**", "/webjars/**", "/fonts/**", "/favicon.*", "/*/icon-*"];
const SIGN_INS = ["/oauth2/**", "/.well-known/**", "/connect/**", "/userinfo"];
const VERBS = "GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE";
const A_VERB = new RegExp(`^(?:(?:[a-z.]+\\.)?(?:HttpMethod|RequestMethod)\\s*\\.\\s*)?(${VERBS})(?:\\s*\\.\\s*(?:name|toString)\\s*\\(\\s*\\))?$`);
const ONE_PATH = /^(?:AntPathRequestMatcher|AntPathServerWebExchangeMatcher|MvcRequestMatcher|PathPatternParserServerWebExchangeMatcher|antMatcher|mvcMatcher|pathPattern|pathMatchers|pattern|matcher)$/;
const LISTS = /^(?:arrayOf|listOf|setOf|sequenceOf|mutableListOf|mutableSetOf|arrayListOf|hashSetOf|linkedSetOf|emptyArray|emptyList|emptySet|(?:Array|Linked|Hash|LinkedHash|Tree|CopyOnWriteArray)(?:List|Set))$/;
const LISTERS = /^(?:Arrays|List|Set|Stream|Collections|ImmutableList|ImmutableSet|Lists|Sets|ArrayUtils|ObjectArrays|Flux)$/;
const LISTING = /^(?:of|ofNullable|asList|copyOf|stream|singletonList|singleton|unmodifiable\w+|newArrayList|newHashSet|concat|addAll|add|fromIterable|fromArray)$/;
/** What a list or a text goes through and stays what it is. */
const SAME = /^(?:toArray|toTypedArray|stream|parallelStream|toList|toSet|toMutableList|clone|distinct|collect|asList|asSequence|asIterable|sorted|trim|strip|toString|intern|orEmpty|build|filterNotNull|iterator)$/;

const VALUES = inFile(/@Value\b/);
/** What the project's classes are, and what the names in them stand for. */
function project(units, partOf, conf) {
  const w = { spent: 0, judged: 0, units, partOf };
  /** Runs `f` with steps of its own: a file made to use them up must not cost the project its addresses. */
  w.apart = (which, f) => {
    const before = w.spent;
    w.spent = w[which] ?? 0;
    const out = f();
    w[which] = w.spent;
    w.spent = before;
    return out;
  };
  const classes = (w.classes = units.flatMap((u) => (u.classes = classesOf(u))));
  const byName = new Map();
  /** The classes that fill in an interface, or build on a class, by its name. */
  w.fills = new Map();
  /** The project's own annotations, by name: `@AdminOnly` stands for what is written above it. */
  w.own = new Map();
  /** Kotlin's values outside of any class. */
  const loose = new Map();
  for (const c of classes) {
    put(byName, c.name, c);
    if (c.note) w.own.set(c.name, c);
    const said = c.u.bare.slice(c.decl[0], Math.min(c.decl[1], c.decl[0] + 4000)).replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/g, " ").replace(/<[^<>]*(?:<[^<>]*>[^<>]*)*>/g, " ");
    const up = /(?:\bimplements\b|\bextends\b|:)([\s\S]*)$/.exec(said)?.[1] ?? "";
    c.ups = [...new Set([...up.matchAll(/\b([A-Z]\w*)/g)].map((m) => m[1]))].slice(0, 20);
    for (const name of c.ups) put(w.fills, name, c);
  }
  for (const u of units) if (isKotlin(u)) for (const m of u.bare.matchAll(/^(?:(?:private|internal|public|const)[ \t]+)*val[ \t]+(\w+)/gm)) put(loose, m[1], { u, from: m.index });
  /** The class a name means in a file: the one of the same file, then of the same part, first. */
  w.named = (name, u) => {
    const all = byName.get(name) ?? [];
    return all.find((c) => c.u === u) ?? all.find((c) => partOf(c.u) === partOf(u)) ?? all[0];
  };
  /** The package a file says it is in, "" where it says none. */
  w.pack = once((u) => /^[ \t]*package[ \t]+([\w.]+)/m.exec(u.bare.slice(0, 40_000))?.[1] ?? "");
  const naming = once((name) => units.filter((u) => u.bare.includes(name) && (w.spent += 1 + (u.bare.length >> 12)) && new RegExp(`\\b${name}\\b`).test(u.bare)));
  /** Whether a class is taken in by name, `@Import(Rules.class)`, `new Rules(users)`, anywhere but in itself. */
  w.takenIn = once((c) => {
    const re = new RegExp(`(?<!\\w)${c.name}\\s*(?:\\(|<|(?:\\.|::)\\s*class\\b)`, "g");
    return naming(c.name).some((u) => [...u.bare.matchAll(re)].some((m) => u !== c.u || m.index < c.top || m.index >= c.to));
  });
  w.naming = naming;
  /** A class and what it builds on in the project, the nearest first. */
  w.line = once((c) => {
    const out = [c];
    for (const x of out) for (const name of x.ups ?? []) {
      const up = w.named(name, x.u);
      if (up && !out.includes(up) && out.length < 20) out.push(up);
    }
    return out;
  });
  w.methods = once((c) => {
    const out = [];
    const bare = c.u.bare.slice(c.from, c.to);
    for (const m of bare.matchAll(isKotlin(c.u) ? /\bfun\s+(?:<[^<>\n]{0,80}>\s*)?(?:[\w.<>?]{1,80}\.)?([a-z_]\w*)\s*\(/g : /[\w>\])?]\s+([a-z_]\w*)\s*\(/g)) {
      const open = c.from + m.index + m[0].length - 1;
      if (within(c, open)) continue;
      if (/\b(?:return|new|else|throw)\s+$/.test(c.u.bare.slice(Math.max(0, open - m[1].length - 12), open - m[1].length))) continue;
      const fn = methodAt(c, open);
      if (fn) out.push(Object.assign(fn, { c }));
    }
    return out;
  });
  const byMethod = once((c) => {
    const map = new Map();
    for (const fn of w.methods(c)) if (!map.has(fn.name) || (map.get(fn.name).body < 0 && fn.body >= 0)) map.set(fn.name, fn);
    return map;
  });
  /** A method of a class by its name: its own, one it is handed down, or, where it is only promised, the one that fills it in. */
  w.method = (c, name) => {
    let bare = null;
    for (const x of w.line(c)) {
      const fn = byMethod(x).get(name);
      if (fn?.body >= 0) return fn;
      bare ??= fn;
    }
    for (const k of w.fills.get(c.name) ?? []) if (byMethod(k).get(name)?.body >= 0) return byMethod(k).get(name);
    return bare;
  };
  w.ownMethod = (c, name) => byMethod(c).get(name);
  /** What a Kotlin file holds outside of its classes, as if it were one: `fun Route.orders() { }`. */
  w.outside = once((u) => ({ u, name: "", head: "", ups: [], top: 0, decl: [0, 0], from: 0, to: u.bare.length, inner: (u.classes ?? []).filter((c) => !c.outer), outer: null }));
  const free = once((name) => units.filter((u) => isKotlin(u) && u.bare.includes(name)).map((u) => byMethod(w.outside(u)).get(name)).filter((fn) => fn?.body >= 0));
  /** The project's method that a call means: `check(request)`, `verifier.check(token)`, `Guards.check(x)`, Kotlin's `call.check()`. */
  w.callee = (at, of, name) => {
    const c = of ? w.named(/^[A-Z]/.test(of) ? of : (w.typeOf(at, of) ?? ""), at.u) : at.c;
    return (c && w.method(c, name)) || (isKotlin(at.u) ? (free(name).find((fn) => fn.u === at.u) ?? free(name).find((fn) => partOf(fn.u) === partOf(at.u)) ?? free(name)[0]) : null) || null;
  };
  const says = once((fn) => /\bthrow\b|\borElseThrow\b/.test(fn.u.bare.slice(fn.body, fn.to)) || REFUSES.test(fn.text) || ENDS.test(fn.text));
  const asks = once((fn) => [...fn.u.bare.slice(fn.body, fn.to).matchAll(/(?<![\w.])(?:this\s*\.\s*)?(?:(\w+)\s*\.\s*)?([a-z]\w*)\s*\(/g)].slice(0, 60).map((m) => w.callee({ u: fn.u, c: fn.c, fn }, m[1], m[2])).filter((g) => g?.body >= 0 && g !== fn));
  const refusing = (fn, deep) => says(fn) || (deep < 2 && asks(fn).some((g) => refusing(g, deep + 1)));
  /** Whether a method, or one of the project that it calls, can turn somebody away at all. */
  w.refuses = once((fn) => refusing(fn, 0));
  /** What a method is given: [{ text, name }]. */
  w.params = (fn) => split(fn.u, fn.open + 1, fn.u.pair[fn.open], ",").map(([a, b]) => ({ text: fn.u.bare.slice(a, b), name: (isKotlin(fn.u) ? /(\w+)\s*:/ : /(\w+)\s*$/).exec(fn.u.bare.slice(a, b))?.[1] }));

  /** The annotations above a class or a method, the project's own ones told by what stands above them. */
  const spread = (notes) => {
    const out = [...notes];
    for (const a of out) {
      const c = out.length < 80 ? w.own.get(a.name) : null;
      if (c) for (const x of notesIn(c.u, c.top, c.decl[0])) if (!out.some((y) => y.at === x.at && y.u === x.u) && !/^(?:Target|Retention|Documented|Inherited|interface)$/.test(x.name)) out.push({ ...x, by: a.by ?? a });
    }
    return out;
  };
  w.notesOf = once((c) => spread(notesIn(c.u, c.top, c.decl[0])));
  w.notesOn = once((fn) => spread(notesIn(fn.u, fn.from, fn.open)));

  /** What a pattern finds between two places of a file, looked for once; a long text is counted by its length. */
  const found = new WeakMap();
  const find = (u, from, to, key, make, text = u.bare) => {
    if (!found.has(u)) found.set(u, new Map());
    const had = found.get(u);
    const id = `${from}:${to}:${key}`;
    if (!had.has(id)) {
      if ((w.spent += 1 + ((to - from) >> 8)) > MOST.steps) return null;
      had.set(id, make().exec(text.slice(from, to)));
    }
    return had.get(id);
  };
  /** Where a name is given its value between two places: [from, to], or null. */
  const valueIn = (u, from, to, name) => {
    const type = "\\s*:\\s*[\\w<>?,. \\[\\]]{1,80}";
    const said = isKotlin(u) ? `(?:(?<=\\b(?:val|var)\\s{1,9})${name}(?:${type})?\\s*|(?<![\\w$.])${name}${type}\\s*)` : `(?<=[\\w>\\]]\\s{1,20})${name}\\s*(?:\\[\\s*\\]\\s*)?`;
    const m = find(u, from, to, `= ${name}`, () => new RegExp(`${said}=(?![=>])`));
    return m ? [from + m.index + m[0].length, valueEnd(u, from + m.index + m[0].length, to)] : null;
  };
  /** The setting a field or a parameter is filled from: `@Value("${app.open}") String[] open`. */
  const settingIn = (u, from, to, name) => (!VALUES(u) ? null : find(u, from, to, `@ ${name}`, () => new RegExp(`@Value\\s*\\(\\s*(?:value\\s*=\\s*)?"([^"\\n]{1,300})"\\s*\\)[^;{}()=@]{0,120}?(?<![\\w$])${name}(?![\\w$(])`), u.code)?.[1]);
  /** The type a name was declared with, near a place of the code. */
  const typeOf = (at, name) => {
    const re = () => (isKotlin(at.u) ? new RegExp(`\\b${name}\\s*:\\s*([A-Z]\\w*)`) : new RegExp(`\\b([A-Z]\\w*)(?:\\s*<[^<>\\n]{0,80}>)?\\s+${name}\\b`));
    for (const [u, from, to] of [at.fn && [at.fn.u, at.fn.from, at.fn.to], at.c && [at.c.u, at.c.top, at.c.to], [at.u, 0, at.u.bare.length]].filter(Boolean)) {
      const type = find(u, from, to, `: ${name}`, re)?.[1];
      if (type) return type;
    }
    return null;
  };
  w.typeOf = typeOf;
  /** Whether a name of the class is filled from the app's settings: `@Value("${sync.key}") String key`, `System.getenv("SYNC_KEY")`. */
  w.fromSettings = (at, name) => !!at.c && w.line(at.c).some((x) => find(x.u, x.top, x.to, `$ ${name}`, () => new RegExp(`@(?:Value|ConfigProperty|Property)\\s*\\((?:[^()]|\\([^()]*\\)){0,300}\\)[^;{}()=@]{0,120}?(?<![\\w$])${name}(?![\\w$(])|(?<![\\w$.])${name}\\s*(?::\\s*\\w+\\??\\s*)?=\\s*(?:System\\s*\\.\\s*getenv|\\w*[eE]nv(?:ironment)?\\s*\\.\\s*get)`), x.u.code));
  const settingsOfPart = once((part) => settings(conf.filter((f) => conf.length && w.together(part, f.file))));
  w.settings = (u) => settingsOfPart(partOf(u));

  const all = (lists) => Object.assign(lists.flat().slice(0, 2000), { many: true });
  /** Texts put one behind the other; lists put together. */
  const together = (lists) => {
    if (lists.some((l) => l.many)) return all(lists);
    let out = [""];
    for (const l of lists) out = l.length * out.length > 400 ? [hole("")] : out.flatMap((a) => l.map((x) => a + x.text));
    return out.map((text) => ({ verb: null, text }));
  };
  /** A text with the settings it names filled in: `${api.prefix}/orders`. A whole list where it is only that. */
  w.filled = (u, text) => {
    const set = w.settings(u);
    const one = /^\s*(?:#\{\s*'\s*)?\$\{([^${}:]{1,200})(?::([^{}]*))?\}(?:'\.split\(\s*'[^']{1,3}'\s*\)\s*\})?\s*$/.exec(text);
    const said = (key, other) => set.get(key.trim()) ?? (other !== undefined && set.any && !set.changed(key) ? other.split(",").map((x) => x.trim()).filter(Boolean) : null);
    if (one) {
      const list = said(one[1], one[2]);
      return list ? Object.assign(list.map((x) => ({ verb: null, text: x })), { many: list.length !== 1 }) : unknown(`\${${one[1].trim()}}`);
    }
    return [{ verb: null, text: text.replace(/\$\{([^${}:]{1,200})(?::([^{}]*))?\}/g, (_, key, other) => {
      const list = said(key, other);
      return list?.length === 1 ? list[0] : hole(`\${${key.trim()}}`);
    }) }];
  };
  /** A text as it is written, in Kotlin with the names inside it. */
  const written = (at, raw, deep) => {
    const plain = (s) => s.replace(/[\u0000-\u0002]/g, "").replace(/\\([\s\S])/g, (_, c) => ({ n: "\n", t: "\t" })[c] ?? c);
    if (!isKotlin(at.u) || !/(?<!\\)\$/.test(raw)) return [{ verb: null, text: plain(raw) }];
    const out = [];
    let k = 0;
    for (const m of raw.matchAll(/(?<!\\)\$(?:\{\s*([\w.]{1,120})\s*\}|(\w{1,60})|\{([^{}]{0,200})\})/g)) {
      out.push([{ verb: null, text: plain(raw.slice(k, m.index)) }]);
      const names = (m[1] ?? m[2])?.split(".");
      out.push((names && w.valueOf(at, names, deep + 1)) || unknown(m[1] ?? m[2] ?? ""));
      k = m.index + m[0].length;
    }
    return together([...out.map((l) => (l.length === 1 ? Object.assign([...l], { many: false }) : l)), [{ verb: null, text: plain(raw.slice(k)) }]]);
  };

  /** A name set in a place of the project, read there; what is added to the list afterwards belongs to it. */
  const set = (at, range, name, deep) => {
    const out = w.values(at, range[0], range[1], deep + 1);
    const { u } = at;
    if (!out.many && !/\bnew\b/.test(u.bare.slice(range[0], Math.min(range[1], range[0] + 8)))) return out;
    const more = [];
    for (const m of u.bare.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*(?:\\.\\s*(?:add|addAll|addFirst|addLast)\\s*\\(|\\+=)`, "g"))) {
      const open = m.index + m[0].length - 1;
      if (more.length > 200) break;
      if (u.bare[open] === "(" && u.pair[open] > open) more.push(...argsAt(u, open).map(([a, b]) => w.values(at, a, b, deep + 1)));
      else more.push(w.values(at, open + 1, valueEnd(u, open + 1, u.bare.length), deep + 1));
    }
    return more.length ? all([out, ...more]) : out;
  };
  /** The texts an enum gives its names: Map(NAME -> text), read where each has just one. */
  const enumOf = once((c) => {
    const out = new Map();
    const end = split(c.u, c.from + 1, c.to - 1, ";")[0];
    for (const [a, b] of end ? split(c.u, end[0], end[1], ",") : []) {
      const m = /^([A-Z]\w*)\s*\(/.exec(c.u.bare.slice(a, Math.min(b, a + 200)));
      const open = m ? a + m[0].length - 1 : -1;
      if (!m || !(c.u.pair[open] > open)) continue;
      const texts = argsAt(c.u, open).map(([x, y]) => w.values({ u: c.u, c }, x, y, 1)).filter((l) => l.length === 1 && /^\//.test(l[0].text));
      if (texts.length === 1) out.set(m[1], texts[0]);
    }
    return out;
  });
  const inClass = (c, name, deep) => {
    for (const x of w.line(c)) {
      const { u } = x;
      const value = valueIn(u, x.decl[0], x.to, name);
      if (value) return set({ u, c: x }, value, name, deep);
      const key = settingIn(u, x.decl[0], x.to, name);
      if (key) return w.filled(u, key.replace(/\\\$/g, "$"));
      if (x.enum && enumOf(x).has(name)) return enumOf(x).get(name);
    }
    return null;
  };
  /** Classes whose names a file takes in as its own: `import static com.x.Paths.*`. */
  const taken = once((u) => [...u.code.slice(0, 60_000).matchAll(/^[ \t]*import[ \t]+(?:static[ \t]+)?[\w.]{0,300}?\b([A-Z]\w{0,100})\.(\w{1,100}|\*)[ \t]*;?[ \t]*$/gm)].slice(0, 500).map((m) => ({ in: m[1], name: m[2] })));
  /** What a name stands for, or null: ["OPEN"], ["Paths", "OPEN"], ["this", "open"], ["props", "open"]. */
  w.valueOf = (at, names, deep = 0) => {
    if (deep > 8 || w.spent++ > MOST.steps) return null;
    const name = names.at(-1);
    const of = names.length > 1 ? names.at(-2) : null;
    if (!of && at.env?.has(name)) return at.env.get(name);
    if (of && /^[A-Z]/.test(of) && of !== "Companion") {
      const c = w.named(of, at.u);
      return c ? inClass(c, name, deep) : null;
    }
    if (!of || of === "this" || of === "Companion") {
      if (at.fn && !of) {
        const value = valueIn(at.fn.u, at.fn.open, at.fn.to, name);
        if (value) return set(at, value, name, deep);
        const key = settingIn(at.fn.u, at.fn.open, at.fn.to, name);
        if (key) return w.filled(at.u, key.replace(/\\\$/g, "$"));
      }
      for (let c = at.c; c; c = c.outer) {
        const v = inClass(c, name, deep);
        if (v) return v;
      }
      for (const t of taken(at.u)) if (t.name === name || t.name === "*") {
        const v = w.named(t.in, at.u) ? inClass(w.named(t.in, at.u), name, deep) : null;
        if (v) return v;
      }
      const near = (loose.get(name) ?? []).find((x) => x.u === at.u) ?? (isKotlin(at.u) ? loose.get(name)?.[0] : null);
      return near ? set({ u: near.u }, valueIn(near.u, near.from, near.u.bare.length, name) ?? [0, 0], name, deep) : null;
    }
    return held(at, of, [{ name, open: -1 }], deep);
  };
  /** What an object of the app's own holds: `props.getOpen()`, `props.open`, `props.getApi().open()`; what is left of the links goes on with it. */
  const held = (at, name, links, deep) => {
    const type = typeOf(at, name);
    let c = type ? w.named(type, at.u) : null;
    const note = c && notesIn(c.u, c.top, c.decl[0]).find((a) => a.name === "ConfigurationProperties");
    const prefix = note ? [...(given(note).get("prefix") ?? []), ...(given(note).get("value") ?? []), ...(given(note).get("") ?? [])].map(([a, b]) => w.values({ u: note.u, c }, a, b, deep + 1)[0].text)[0] : null;
    let key = note ? (prefix ?? "") : null;
    for (let i = 0; c && i < links.length; i++) {
      const l = links[i];
      const got = /^(?:get|is)([A-Z]\w*)$/.exec(l.name)?.[1];
      const prop = got ? got[0].toLowerCase() + got.slice(1) : l.name;
      const rest = links.slice(i + 1);
      if (key !== null) {
        key = key ? `${key}.${prop}` : prop;
        const list = w.settings(at.u).get(key);
        if (list) return through(at, all([list.map((text) => ({ verb: null, text }))]), rest, deep);
      }
      const fn = l.open >= 0 ? w.method(c, l.name) : null;
      if (fn && key === null) return through(at, returned(at, fn, l, deep), rest, deep);
      const next = w.named(typeOf({ u: c.u, c }, prop) ?? "", c.u);
      if (next && next !== c && rest.length && !next.enum) {
        c = next;
        continue;
      }
      // (the app's settings may say otherwise, and they were not there to read)
      if (key !== null && (!w.settings(at.u).any || w.settings(at.u).changed(key))) return unknown(`\${${key}}`);
      const v = inClass(c, prop, deep);
      return v ? through(at, v, rest, deep) : unknown(key ? `\${${key}}` : `${name}.${prop}`);
    }
    return null;
  };
  /** What a method of the project gives back, with what it is called with in its place; read where it has one `return`. */
  const returned = (at, fn, link, deep) => {
    const { u } = fn;
    if (fn.body < 0 || deep > 6) return unknown(fn.name);
    const env = new Map();
    const names = w.params(fn).map((x) => x.name);
    if (link.open >= 0) argsAt(at.u, link.open).forEach(([a, b], i) => names[i] && env.set(names[i], w.values(at, a, b, deep + 1)));
    const inner = { u, c: fn.c, fn, env };
    if (u.bare[fn.body] === "=") return w.values(inner, fn.body + 1, fn.to, deep + 1);
    const all = [...u.bare.slice(fn.body, fn.to).matchAll(/\breturn\b/g)];
    const from = all.length === 1 ? fn.body + all[0].index + 6 : -1;
    return from < 0 ? unknown(fn.name) : w.values(inner, from, valueEnd(u, from, fn.to), deep + 1);
  };

  /** What comes out of the links after a value: `.toArray(String[]::new)`, `.split(",")`, `.map(p -> p + "/**")`. */
  const through = (at, value, links, deep) => {
    const { u } = at;
    let v = value;
    for (const l of links) {
      const args = l.open >= 0 ? argsAt(u, l.open) : [];
      const text = args.length === 1 ? u.code.slice(...args[0]) : "";
      if (SAME.test(l.name)) continue;
      if (l.name === "split") {
        const by = /^["']\s*(?:\\\\s\*)?([,;| ])(?:\\\\s\*)?\s*["']$/.exec(text)?.[1];
        if (!by) return unknown();
        v = all([v.flatMap((x) => x.text.split(by).map((t) => ({ verb: null, text: t.trim() })).filter((x) => x.text))]);
      } else if (l.name === "map" || l.name === "flatMap") {
        const [a, b] = l.block ? [l.block + 1, u.pair[l.block]] : (args[0] ?? [0, 0]);
        if (/^[\w.[\]\s]+::\s*\w+$/.test(u.bare.slice(a, b))) continue;
        const lambda = /^\s*\(?\s*(\w+)\s*\)?\s*->\s*/.exec(u.bare.slice(a, b));
        if (!lambda && !l.block) return unknown();
        const env = new Map(at.env ?? []);
        const from = a + (lambda?.[0].length ?? 0);
        v = all(v.slice(0, 200).map((x) => (env.set(lambda?.[1] ?? "it", [x]), w.values({ ...at, env }, from, b, deep + 1))));
      } else if ((l.name === "plus" || l.name === "concat") && args.length === 1) v = together([v, w.values(at, ...args[0], deep + 1)]);
      else return unknown();
    }
    return v;
  };
  /** The addresses a matcher names, or null when these links are none. */
  const matcher = (at, links, deep) => {
    const { u } = at;
    const first = links[0].name;
    const list = (texts) => all([texts.map((text) => ({ verb: null, text }))]);
    if (/^(?:PathRequest|StaticResourceRequest|toH2Console|toStaticResources)$/.test(first)) return links.some((l) => l.name === "toH2Console") ? list([joined(w.settings(u).get("spring.h2.console.path")?.[0] ?? "/h2-console", "**")]) : list(STATIC);
    if (/^(?:\w*EndpointRequest|toAnyEndpoint)$/.test(first)) return list([joined(w.settings(u).get("management.endpoints.web.base-path")?.[0].replace(/^\/$/, "") || "/actuator", "**")]);
    // (Spring's own server for sign-ins has its addresses)
    if (links.at(-1).name === "getEndpointsMatcher" || links.at(-1).name === "endpointsMatcher") return list(SIGN_INS);
    const last = links.filter((l) => l.open >= 0).at(-1);
    if (first === "AnyRequestMatcher" || /^any(?:Exchange|Request)$/.test(last?.name ?? "")) return list(["/**"]);
    if (!last) return null;
    const args = argsAt(u, last.open);
    if (ONE_PATH.test(last.name) && args.length) {
      const before = links.slice(0, links.indexOf(last)).filter((l) => /^(?:basePath|servletPath)$/.test(l.name) && l.open >= 0).map((l) => argsAt(u, l.open)[0]).filter(Boolean);
      return named(at, last.name === "MvcRequestMatcher" ? args.slice(1) : args, deep).map((x) => ({ ...x, text: before.reduceRight((t, a) => joined(w.values(at, ...a, deep + 1)[0].text, t), x.text) }));
    }
    if (/^(?:Or\w*Matcher|anyOf|matchers)$/.test(last.name)) {
      const out = all(args.map((a) => w.values(at, ...a, deep + 1)));
      return out.some((x) => /^\u0001[^\u0002]*\u0002$/.test(x.text)) ? unknown(last.name) : out;
    }
    if (/^(?:Negated\w*Matcher|not)$/.test(last.name) && args.length === 1) return [{ not: w.values(at, ...args[0], deep + 1), text: "" }];
    return /Matcher$/.test(last.name) ? unknown(last.name) : null;
  };
  /** The arguments of a matcher, a method first or last: [{ verb, text }]. Only a method: every address. */
  const named = (at, args, deep = 0) => {
    const { u } = at;
    let verb = null;
    const out = [];
    for (const [a, b] of args) {
      const t = u.code.slice(a, Math.min(b, a + 200)).trim();
      const v = (A_VERB.exec(t) ?? new RegExp(`^"(${VERBS})"$`).exec(t) ?? new RegExp(`^HttpMethod\\s*\\.\\s*valueOf\\s*\\(\\s*"(${VERBS})"\\s*\\)$`).exec(t))?.[1];
      if (v) verb = v;
      else if (!/^(?:true|false|null)$/.test(t)) out.push(...w.values(at, a, b, deep + 1));
    }
    const list = out.length || !verb ? out : [{ verb: null, text: "/**" }];
    return (verb ? list.map((x) => (x.not ? { ...x, not: x.not.map((y) => ({ ...y, verb: y.verb ?? verb })) } : { ...x, verb: x.verb ?? verb })) : list).map(rooted);
  };
  /** (a pattern that does not start at the root means nothing to Spring, or not the same in all versions) */
  const rooted = (x) => (x.not || /^[/\u0001]/.test(x.text) ? x : /^\*\*$/.test(x.text) ? { ...x, text: "/**" } : { ...x, text: hole(x.text) });
  w.matched = (at, args) => {
    const out = named(at, args);
    return out.length ? out : unknown();
  };

  /** Where the value of a name of a method, its class or the classes it builds on is written: { u, c, from, to }, or null. */
  w.rangeOf = (at, name) => {
    const own = at.fn ? valueIn(at.fn.u, at.fn.open, at.fn.to, name) : null;
    if (own) return { u: at.fn.u, c: at.c, from: own[0], to: own[1] };
    for (let c = at.c; c; c = c.outer) for (const x of w.line(c)) {
      const v = valueIn(x.u, x.decl[0], x.to, name);
      if (v) return { u: x.u, c: x, from: v[0], to: v[1] };
    }
    return null;
  };
  /** The text of a constant of the class, as it is written. */
  w.constant = (at, name) => {
    const v = w.rangeOf(at, name);
    return v ? v.u.code.slice(v.from, Math.min(v.to, v.from + 200)).trim() : null;
  };

  /**
   * What an expression stands for, as far as it can be read: [{ verb, text }] (`many`: a list), a part that could not be
   * read as a hole in the text. `at`: { u, c, fn, env }, the file, the class and the method it stands in, and names set there.
   */
  w.values = (at, from, to, deep = 0) => {
    const { u } = at;
    [from, to] = trim(u, from, to);
    while (u.bare[from] === "(" && u.pair[from] === to - 1) [from, to] = trim(u, from + 1, to - 1);
    // (Kotlin's `*LIST`, Java's `(String[]) x`)
    if (u.bare[from] === "*") [from, to] = trim(u, from + 1, to);
    const cast = /^\(\s*String\s*(?:\[\s*\])?\s*\)/.exec(u.bare.slice(from, from + 40));
    if (cast) [from, to] = trim(u, from + cast[0].length, to);
    const none = () => unknown(u.code.slice(from, Math.min(to, from + 60)));
    if (from >= to || deep > 10 || to - from > 60_000 || w.spent++ > MOST.steps) return none();
    const sum = split(u, from, to, "+");
    if (sum.length > 1) return together(sum.map(([a, b]) => w.values(at, a, b, deep + 1)));
    const bare = u.bare.slice(from, to);
    if (/^"""/.test(bare)) return written(at, u.code.slice(from + 3, to - 3), deep);
    if (/^(?:"[^"]*"|'[^']*')$/.test(bare)) return written(at, u.code.slice(from + 1, to - 1), deep);
    const made = /^new\s+[\w.]+\s*\[\s*\]\s*(?=\{)/.exec(bare.slice(0, 200));
    if (made) from += made[0].length;
    if ((u.bare[from] === "{" || u.bare[from] === "[") && u.pair[from] === to - 1) return all(argsAt(u, from).map(([a, b]) => w.values(at, a, b, deep + 1)));
    // (what a browser asks before another site's request: the method OPTIONS)
    if (/^(?:\(?\s*\w+\s*\)?\s*->\s*)?CorsUtils\s*(?:::|\.)\s*isPreFlightRequest\b/.test(bare.slice(0, 200))) return [{ verb: "OPTIONS", text: "/**" }];
    const links = linksOf(u, from, to);
    if (!links) return none();
    const [first, second] = links;
    const match = matcher(at, links, deep);
    if (match) return match;
    const inside = (l) => all(argsAt(u, l.open).map(([a, b]) => w.values(at, a, b, deep + 1)));
    if (first.open >= 0 && LISTS.test(first.name)) return through(at, inside(first), links.slice(1), deep);
    if (LISTERS.test(first.name) && second?.open >= 0 && LISTING.test(second.name)) return through(at, inside(second), links.slice(2), deep);
    if (first.name === "String" && second?.open >= 0) {
      const args = argsAt(u, second.open).map(([a, b]) => w.values(at, a, b, deep + 1));
      if (second.name === "valueOf" && args.length === 1) return through(at, args[0], links.slice(2), deep);
      if (second.name === "join" && args.length) return through(at, together(args.slice(1).flatMap((l, i) => (i ? [args[0], l] : [l]))), links.slice(2), deep);
      if (second.name === "format" && args[0]?.length === 1) {
        const rest = args.slice(1);
        return through(at, together(args[0][0].text.split(/%s/).flatMap((t, i) => (i ? [rest[i - 1] ?? unknown(), [{ verb: null, text: t }]] : [[{ verb: null, text: t }]]))), links.slice(2), deep);
      }
      return none();
    }
    // a name, one of another class, or what a method of the project gives
    let n = links.findIndex((l) => l.open >= 0);
    if (n < 0) n = links.length;
    const names = links.slice(0, n).map((l) => l.name);
    const seen = names.length ? w.named(names.at(-1), u) : null;
    if (seen?.enum && links[n]?.name === "values") return through(at, all([...enumOf(seen).values()]), links.slice(n + 1).filter((l) => l.name !== "map"), deep);
    for (let k = names.length; k > 0; k--) {
      // (`props.open` is one of the object's own, not a name `open` of this class)
      const v = k === 1 || /^[A-Z]|^this$/.test(names[k - 2]) ? w.valueOf(at, names.slice(0, k), deep + 1) : null;
      if (!v) continue;
      const rest = links.slice(k);
      return w.named(names[k - 2] ?? "", u)?.enum ? v : through(at, v, rest, deep);
    }
    const call = links[n];
    if (call && (!n || (n === 1 && /^(?:this|super)$/.test(names[0])))) {
      for (let c = at.c; c; c = c.outer) {
        const fn = w.method(c, call.name);
        if (fn) return through(at, returned(at, fn, call, deep), links.slice(n + 1), deep);
      }
    } else if (call && /^[A-Z]/.test(names.at(-1))) {
      const fn = seen ? w.method(seen, call.name) : null;
      if (fn) return through(at, returned(at, fn, call, deep), links.slice(n + 1), deep);
    } else if (names.length && names[0] !== "this") return held(at, names[0], links.slice(1), deep) ?? none();
    else if (names.length > 1) return held(at, names[1], links.slice(2), deep) ?? none();
    return none();
  };
  return w;
}

// ------------------------------------------------------------------------------------------------ expressions that let in

/**
 * Whether a condition holds: true, false, or null when that cannot be told. `atom`: what one part of it says. Knows
 * `and`, `or`, `not` in Spring's words and in signs, and the `&`, `|`, `!` of a profile.
 */
function holds(text, atom, deep = 0) {
  const t = text.trim();
  if (!t || deep > 20 || t.length > 3000) return null;
  const cut = (re) => {
    const out = [];
    let from = 0;
    let n = 0;
    let quote = null;
    for (let k = 0; k < t.length; k++) {
      const ch = t[k];
      if (quote) quote = ch === quote ? null : quote;
      else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "(" || ch === "[") n++;
      else if (ch === ")" || ch === "]") n--;
      else if (!n) {
        re.lastIndex = k;
        const m = re.exec(t);
        if (m && (!/^\w/.test(m[0]) || !/[\w.#]/.test(t[k - 1] ?? " "))) out.push(t.slice(from, k)), (from = k + m[0].length), (k = from - 1);
      }
    }
    return [...out, t.slice(from)];
  };
  const any = cut(/\|\|?|\bor\b/iy);
  if (any.length > 1) {
    const all = any.map((x) => holds(x, atom, deep + 1));
    return all.includes(true) ? true : all.includes(null) ? null : false;
  }
  const every = cut(/&&?|\band\b/iy);
  if (every.length > 1) {
    const all = every.map((x) => holds(x, atom, deep + 1));
    return all.includes(false) ? false : all.includes(null) ? null : true;
  }
  const not = /^(?:!(?!=)|not\b)\s*/i.exec(t);
  if (not) {
    const is = holds(t.slice(not[0].length), atom, deep + 1);
    return is === null ? null : !is;
  }
  if (t[0] === "(" && t.at(-1) === ")") return holds(t.slice(1, -1), atom, deep + 1);
  return atom(t);
}
/** Whether an expression of Spring's lets a stranger in: "hasRole('ADMIN') or permitAll()". */
const letsIn = (text) => holds(text, saysOf);
function saysOf(t) {
  if (/^(?:permitAll|isAnonymous)\s*(?:\(\s*\))?$|^true$/.test(t)) return true;
  if (/^(?:denyAll|isAuthenticated|isFullyAuthenticated|isRememberMe|authenticated|fullyAuthenticated)\s*(?:\(\s*\))?$|^false$/.test(t)) return false;
  if (/^(?:#oauth2\s*\.\s*)?has(?:Any|All)?(?:Role|Authority|Authoritie|Scope)s?\s*\([^()]*\)$/.test(t)) return /ANONYMOUS/.test(t);
  if (/^hasIpAddress\s*\([^()]*\)$/.test(t)) return false;
  // (someone who has not signed in is somebody to Spring too: "anonymousUser", who is not null and counts as authenticated)
  if (/^(?:authentication|(?:authentication\s*\.\s*)?(?:principal|name))\s*(?:!=|\bne\b)\s*null$|^authentication\s*\.\s*(?:isAuthenticated\s*\(\s*\)|authenticated)(?:\s*==\s*true)?$/.test(t)) return true;
  const who = /^(?:authentication\s*\.\s*)?(?:principal|name)\s*(!=|==|\beq\b|\bne\b)\s*['"]anonymousUser['"]$/.exec(t)?.[1];
  return who ? who === "==" || who === "eq" : null;
}

// ------------------------------------------------------------------------------------------------ the chains

const RULED = /^(?:authorizeHttpRequests|authorizeRequests|authorizeExchange)$/;
const MATCHERS = /^(?:(?:request|ant|mvc|path|regex)Matchers|matchers|anyRequest|anyExchange)$/;
/** The parts of a chain with pages of their own, and the page that is meant where none is named. */
const ITS_PAGES = { __proto__: null, formLogin: ["loginPage", "/login"], oauth2Login: ["loginPage", "/login"], saml2Login: ["loginPage", "/login"], openidLogin: ["loginPage", "/login"], logout: ["logoutUrl", "/logout"] };
const SCOPES = /^(?:securityMatchers?|antMatcher|mvcMatcher|regexMatcher|requestMatchers?)$/;
/** Words without which a piece of code has no rule in it. */
const MARKS = /\b(?:authorize(?:HttpRequests|Requests|Exchange)?|(?:ant|mvc|path|regex|request|security)Matchers?|matchers|anyRequest|anyExchange|ignoring|applyDefaultSecurity)\b/g;
/** Whether a rule stands between two places. */
function marked(u, from, to) {
  u.marks ??= [...u.bare.matchAll(MARKS)].map((m) => m.index);
  let a = 0;
  let b = u.marks.length;
  while (a < b) {
    const mid = (a + b) >> 1;
    if (u.marks[mid] < from) a = mid + 1;
    else b = mid;
  }
  return a < u.marks.length && u.marks[a] < to;
}
/** Where the links end that go on from `k`; `and`: at `.and()`, where the rules of older versions end. */
function chainEnd(u, k, end, and = true) {
  for (let n = 0; n < 5000; n++) {
    const dot = after(u, k);
    if (u.bare[dot] !== "." || dot >= end) return k;
    NAME.lastIndex = after(u, dot + 1);
    const m = NAME.exec(u.bare);
    if (!m) return k;
    if (and && m[0] === "and") return dot;
    k = NAME.lastIndex;
    const open = after(u, k);
    if ((u.bare[open] === "(" || (u.bare[open] === "{" && isKotlin(u))) && u.pair[open] > open) k = u.pair[open] + 1;
    const block = after(u, k);
    if (u.bare[block] === "{" && isKotlin(u) && u.pair[block] > block) k = u.pair[block] + 1;
  }
  return k;
}
/** The word a chain of calls starts with: `http` for `http.csrf(...).requestMatchers`, looked for back from its name. */
function rootOf(u, i) {
  let name = null;
  for (let n = 0; n < 400; n++) {
    let k = before(u, i);
    if (u.bare[k] === "?" || u.bare[k] !== ".") return name;
    k = before(u, k);
    while ((u.bare[k] === ")" || u.bare[k] === "}") && u.pair[k] >= 0) k = before(u, u.pair[k]);
    let from = k + 1;
    while (from > 0 && /\w/.test(u.bare[from - 1])) from--;
    if (from > k) return name;
    name = u.bare.slice(from, k + 1);
    i = from;
  }
  return null;
}

/** What a rule lets happen: true a stranger gets in, false not, null when that cannot be told. */
function decided(w, at, name, open) {
  const { u } = at;
  const text = open >= 0 ? u.code.slice(open + 1, u.pair[open]) : "";
  if (/^(?:permitAll|anonymous)$/.test(name)) return true;
  if (/^(?:authenticated|fullyAuthenticated|rememberMe|denyAll|hasIpAddress|hasVariable)$/.test(name)) return false;
  if (/^has(?:Any|All)?(?:Role|Authority|Authoritie|Scope)s?$/.test(name)) return /ANONYMOUS/.test(text);
  if (name !== "access" || open < 0) return null;
  return decidedBy(w, at, ...(argsAt(u, open)[0] ?? [open + 1, open + 1]));
}
/** The same for what is handed to `access(...)`, and for the last word of Kotlin's `authorize(...)`. */
function decidedBy(w, at, from, to, deep = 0) {
  const { u } = at;
  const links = linksOf(u, from, to);
  if (/^"/.test(u.bare.slice(from, to))) return letsIn(w.values(at, from, to)[0]?.text.replace(HOLES, "?") ?? "");
  const last = links?.at(-1);
  if (!last || deep > 6) return null;
  if (last.name === "allOf" || last.name === "anyOf") {
    const all = argsAt(u, last.open).map(([a, b]) => decidedBy(w, at, a, b, deep + 1));
    const [one, other] = last.name === "allOf" ? [false, true] : [true, false];
    return all.includes(one) ? one : all.includes(null) || !all.length ? null : other;
  }
  if (last.name === "WebExpressionAuthorizationManager" && last.open >= 0) return letsIn(w.values(at, ...(argsAt(u, last.open)[0] ?? [from, from]))[0].text.replace(HOLES, "?"));
  if (last.name === "access") return null;
  const is = decided(w, at, last.name, last.open);
  if (is !== null || last.open >= 0) return is;
  // a name for the expression: `private static final String STAFF = "hasRole('STAFF')"`
  const said = w.valueOf(at, links.map((l) => l.name))?.[0]?.text;
  return said && !HOLE.test(said) ? letsIn(said) : null;
}

/**
 * What a piece of a security configuration does, step by step, in the order Spring is told:
 *   { items, lets, at }  a rule: the first that fits a request decides
 *   { first }            pages of the sign-in itself that are open, whatever a rule says
 *   { zone, steps }      a place for rules; `zone`: what happens where none fits, "strict" (nobody) or "loose" (everybody)
 *   { scope }            the addresses the chain is for
 *   { fork, why }        branches, one of which is taken
 *   { dark, why }        something with rules in it that could not be read
 *   { inside }           the steps of a method that is called here
 *   { end }              the method is left here, `end`: "return" or "throw"
 * `zone`: null outside of a place for rules, else { reg }, the name the rules are given to there.
 */
function walk(w, at, from, to, zone, deep = 0) {
  const { u } = at;
  const out = [];
  const dark = (why) => out.push({ dark: true, why });
  if (deep > 30) return [{ dark: true }];
  const word = /[A-Za-z_]\w*|\?/g;
  let k = from;
  /** The rules given to a place for them, from what stands in its brackets. */
  const ruled = (a, b, strict, block) => {
    [a, b] = trim(u, a, b);
    const bare = u.bare.slice(a, Math.min(b, a + 300));
    const lambda = /^\(?\s*(?:[\w.<>]+\s+)?(\w+)\s*(?::\s*[\w.<>]+\s*)?\)?\s*->\s*/.exec(bare);
    const steps = lambda || block ? walk(w, at, a + (lambda?.[0].length ?? 0), b, { reg: lambda?.[1] ?? null }, deep + 1) : /^(?:Customizer\s*\.\s*)?withDefaults\s*\(\s*\)$/.test(bare) ? [] : handed(a, b);
    out.push({ zone: strict, steps });
  };
  /** Rules that stand somewhere else: `this::rules`, `rules()`, `new Rules()`, a name for a lambda. */
  const handed = (a, b) => {
    const ref = /^([\w.]+)\s*::\s*(\w+)$/.exec(u.bare.slice(a, Math.min(b, a + 300)));
    const links = ref ? null : linksOf(u, a, b);
    const names = ref ? [...ref[1].split("."), ref[2]] : (links?.map((l) => l.name) ?? []);
    const found = names.length ? followed(names, null, { reg: null }) : null;
    if (found) return found;
    const range = links?.length === 1 && links[0].open < 0 ? w.rangeOf(at, names[0]) : null;
    const lambda = range ? /^\(?\s*(\w+)\s*\)?\s*->\s*/.exec(range.u.bare.slice(range.from, Math.min(range.to, range.from + 200)).trimStart()) : null;
    if (lambda) return walk(w, { ...at, u: range.u, c: range.c }, range.from, range.to, { reg: lambda[1] }, deep + 1);
    return [{ dark: true, why: `it is given rules by ${shownAt(u, a, Math.min(b, a + 200))}` }];
  };
  /** The steps of a method of the project that is given the rules or the chain, or null where there is no such method. */
  const followed = (names, open, into) => {
    const name = names.at(-1);
    const of = names.at(-2);
    let c = null;
    if (!of || of === "this") {
      for (c = at.c; c && !w.method(c, name) && !w.named(name, u); ) c = c.outer;
    } else c = w.named(/^[A-Z]/.test(of) ? of : (w.typeOf(at, of) ?? ""), u);
    let fn = c && !(!of && /^[A-Z]/.test(name)) ? w.method(c, name) : null;
    // `new Rules()`, a class whose one method takes the rules
    const made = !fn && /^[A-Z]/.test(name) ? w.named(name, u) : null;
    if (made) fn = w.methods(made).find((f) => /^(?:customize|configure|init|accept)$/.test(f.name) && f.body >= 0) ?? null;
    if (!fn || fn.body < 0) return null;
    if ((at.trail ?? []).includes(fn) || deep > 12 || (w.spent += 50) > MOST.steps) return [{ dark: true }];
    const env = new Map();
    const params = w.params(fn);
    if (open !== null) argsAt(u, open).forEach(([a, b], i) => params[i]?.name && !/Security|Registry|Spec|Configurer/.test(params[i].text) && env.set(params[i].name, w.values(at, a, b)));
    const http = params.find((p) => /\b(?:Server)?HttpSecurity\b(?!\s*>)/.test(p.text))?.name;
    const reg = params.find((p) => /Registry|Spec\b|Configurer/.test(p.text))?.name ?? null;
    const inner = { u: fn.u, c: fn.c, fn, env, http: http ?? at.http, regs: new Map(), trail: [...(at.trail ?? []), fn] };
    return [{ inside: walk(w, inner, fn.body + 1, fn.to, into && (reg || !http) ? { reg: reg ?? into.reg } : null, deep + 1) }];
  };
  /** A rule: what it names, and what is said after it. */
  const rule = (i, name, open) => {
    const items = /^any/.test(name) ? [{ verb: null, text: "/**" }] : /^regex/.test(name) ? unknown(name) : w.matched(at, argsAt(u, open));
    const dot = after(u, u.pair[open] + 1);
    NAME.lastIndex = u.bare[dot] === "." ? after(u, dot + 1) : u.bare.length;
    const said = NAME.exec(u.bare)?.[0];
    // (`requestMatchers("/a").requestMatchers("/b")` names addresses only, for a chain or for what is ignored)
    if (said && (MATCHERS.test(said) || said === "and")) {
      out.push({ items, lets: null, at: i, u });
      return u.pair[open] + 1;
    }
    const next = said ? after(u, NAME.lastIndex) : -1;
    const call = said && u.bare[next] === "(" && u.pair[next] > next ? next : -1;
    out.push({ items, lets: said ? decided(w, at, said, call) : null, at: i, u });
    return call >= 0 ? u.pair[call] + 1 : u.pair[open] + 1;
  };
  while (k < to) {
    word.lastIndex = k;
    const m = word.exec(u.bare);
    if (!m || m.index >= to) break;
    if (w.spent++ > MOST.steps) return [...out, { dark: true }];
    const i = m.index;
    const name = m[0];
    const next = after(u, i + name.length);
    const call = u.bare[next] === "(" && u.pair[next] > next ? next : -1;
    const block = isKotlin(u) ? after(u, call >= 0 ? u.pair[call] + 1 : next) : -1;
    const lambda = block >= 0 && u.bare[block] === "{" && u.pair[block] > block ? block : -1;
    const past = Math.max(call >= 0 ? u.pair[call] + 1 : 0, lambda >= 0 ? u.pair[lambda] + 1 : 0, i + name.length);
    k = i + name.length;
    const prev = before(u, i);
    const dotted = u.bare[prev] === ".";
    if (name === "?") {
      // a choice between two: `on ? a.anyRequest().authenticated() : a.anyRequest().permitAll()`
      if (/[<,]/.test(u.bare[prev] ?? "") || /[.:>,]/.test(u.bare[next] ?? "") || !marked(u, i, to)) continue;
      const end = valueEnd(u, i + 1, to);
      const other = split(u, i + 1, end, ":");
      if (other.length !== 2) {
        dark();
        k = end;
        continue;
      }
      out.push({ fork: other.map(([a, b]) => walk(w, at, a, b, zone, deep + 1)), why: "a condition" });
      k = end;
    } else if (name === "if" && call >= 0 && !dotted) {
      const ways = [];
      let open = call;
      let end = i;
      let all = false;
      let why = u.code.slice(call + 1, Math.min(u.pair[call], call + 61)).replace(/\s+/g, " ").trim();
      for (let n = 0; n < 200; n++) {
        const body = after(u, u.pair[open] + 1);
        end = statementEnd(u, body, to);
        const is = all ? false : certain(w, at, open + 1, u.pair[open]);
        if (is !== false) ways.push(walk(w, at, body, end, zone, deep + 1));
        all ||= is === true;
        const other = after(u, end);
        if (!/^else\b/.test(u.bare.slice(other, other + 5)) || other >= to) break;
        const then = after(u, other + 4);
        const again = /^if\b/.test(u.bare.slice(then, then + 3)) ? after(u, then + 2) : -1;
        if (again >= 0 && u.bare[again] === "(" && u.pair[again] > again) {
          open = again;
          continue;
        }
        end = statementEnd(u, then, to);
        if (!all) ways.push(walk(w, at, then, end, zone, deep + 1));
        all = true;
        break;
      }
      if (!all) ways.push([]);
      if (ways.length === 1) out.push(...ways[0]);
      else if (ways.some((x) => x.length)) out.push({ fork: ways, why });
      k = Math.max(end, k);
      if (out.at(-1)?.end) return out;
    } else if (name === "for" && call >= 0) {
      const head = /^\s*(?:(?:final\s+)?[\w.<>,?[\] ]{1,120}?\s(\w+)\s*:(?!:)|(\w+)\s+in\b)\s*/.exec(u.bare.slice(call + 1, u.pair[call]));
      const end = statementEnd(u, u.pair[call] + 1, to);
      const env = new Map(at.env ?? []);
      if (head) env.set(head[1] ?? head[2], w.values(at, call + 1 + head[0].length, u.pair[call]));
      out.push(...walk(w, { ...at, env }, u.pair[call] + 1, end, zone, deep + 1));
      k = end;
    } else if ((name === "switch" || name === "when") && !dotted && marked(u, i, to)) {
      const open = after(u, call >= 0 ? u.pair[call] + 1 : next);
      if (u.bare[open] !== "{" || !(u.pair[open] > open)) continue;
      const cuts = casesOf(u, open);
      const ways = cuts.map(([a, b]) => walk(w, at, a, b, zone, deep + 1));
      if (ways.some((x) => x.length)) out.push({ fork: cuts.other ? ways : [...ways, []], why: call >= 0 ? shownAt(u, call + 1, Math.min(u.pair[call], call + 201)) : "a condition" });
      k = u.pair[open] + 1;
    } else if (name === "return" || name === "throw") {
      const end = isKotlin(u) ? lineEnd(u, k, to) : statementEnd(u, k, to);
      const label = /^@\w+/.exec(u.bare.slice(k, k + 80));
      return [...out, ...walk(w, at, k + (label?.[0].length ?? 0), Math.min(end, to), zone, deep + 1), { end: name }];
    } else if (name === "ignoring" && call >= 0) {
      const end = chainEnd(u, past, to, false);
      const inner = walk(w, at, past, end, { reg: null }, deep + 1);
      out.push(...inner.map((s) => (s.items ? { ...s, lets: true } : { items: unknown(name), lets: true })));
      k = end;
    } else if (RULED.test(name) && (call >= 0 || lambda >= 0) && !zone) {
      const strict = name === "authorizeRequests" ? "loose" : "strict";
      const args = call >= 0 ? argsAt(u, call) : [];
      if (lambda >= 0) ruled(lambda + 1, u.pair[lambda], strict, true);
      else if (args.length) ruled(call + 1, u.pair[call], strict);
      else {
        const end = chainEnd(u, past, to);
        out.push({ zone: strict, steps: walk(w, at, past, end, { reg: null }, deep + 1) });
        // `var rules = http.authorizeRequests();`, and the rules are given to that name below
        const held = /(\w+)\s*=[^=;{}]{0,400}$/.exec(u.bare.slice(Math.max(from, i - 420), i))?.[1];
        if (held) (at.regs ??= new Map()).set(held, strict);
        k = end;
        continue;
      }
      k = past;
    } else if (!zone && ITS_PAGES[name] && (call >= 0 || lambda >= 0)) {
      // `formLogin().loginPage("/login").permitAll()`: Spring puts those pages before every rule
      const [a, b] = lambda >= 0 ? [lambda + 1, u.pair[lambda]] : argsAt(u, call).length ? [call + 1, u.pair[call]] : [past, chainEnd(u, past, to)];
      if (/\bpermitAll\b(?!\s*[(=]\s*false)/.test(u.bare.slice(a, b))) {
        const items = [];
        for (const p of u.bare.slice(a, b).matchAll(/\b(loginPage|loginProcessingUrl|failureUrl|logoutUrl|logoutSuccessUrl)\s*([(=])\s*/g)) {
          const at0 = a + p.index + p[0].length;
          for (const x of w.values(at, at0, p[2] === "(" ? u.pair[after(u, a + p.index + p[1].length)] : valueEnd(u, at0, b))) items.push({ verb: null, text: x.text.replace(/\?.*$/s, ""), of: p[1] });
        }
        if (!items.some((x) => x.of === ITS_PAGES[name][0])) items.push({ verb: null, text: ITS_PAGES[name][1] });
        out.push({ first: items });
      }
      k = lambda < 0 && !argsAt(u, call).length ? b : past;
    } else if (zone && MATCHERS.test(name) && call >= 0) k = rule(i, name, call);
    else if (zone && name === "authorize" && call >= 0) {
      // Kotlin's own form: authorize(HttpMethod.GET, "/admin/**", hasRole("ADMIN"))
      const args = argsAt(u, call).map(([a, b]) => [a + (/^\w+\s*=(?!=)\s*/.exec(u.bare.slice(a, Math.min(b, a + 60)))?.[0].length ?? 0), b]);
      const last = args.pop();
      const every = !args.length || /^any(?:Request|Exchange)$/.test(u.bare.slice(...args[0]).trim());
      if (last) out.push({ items: every ? [{ verb: null, text: "/**" }] : w.matched(at, args), lets: decidedBy(w, at, ...last), at: i, u });
      k = past;
    } else if (zone && name === "dispatcherTypeMatchers" && call >= 0) k = chainEnd(u, past, to) === past ? past : after(u, after(u, past) + 1);
    else if ((name === "forEach" || name === "onEach") && dotted && (call >= 0 || lambda >= 0) && marked(u, i, past)) {
      const [a, b] = lambda >= 0 ? [lambda + 1, u.pair[lambda]] : [call + 1, u.pair[call]];
      const param = /^\s*\(?\s*(\w+)\s*\)?\s*->\s*/.exec(u.bare.slice(a, Math.min(b, a + 200)));
      let start = prev;
      for (let n = 0; n < 400 && start > from; n++) {
        const c = u.bare[start - 1];
        if (c === ")" && u.pair[start - 1] >= 0) start = u.pair[start - 1];
        else if (/[\w.\s]/.test(c) && !/[;{}\n]\s*$/.test(u.bare.slice(Math.max(0, start - 2), start))) start--;
        else break;
      }
      const env = new Map(at.env ?? []).set(param?.[1] ?? "it", w.values(at, start, prev));
      out.push({ inside: walk(w, { ...at, env }, a + (param?.[0].length ?? 0), b, zone, deep + 1) });
      k = past;
    } else if (!zone && at.regs?.has(name) && u.bare[next] === ".") {
      const end = chainEnd(u, i + name.length, to);
      out.push({ zone: at.regs.get(name), steps: walk(w, at, next, end, { reg: name }, deep + 1) });
      k = end;
    } else if (!zone && SCOPES.test(name) && (call >= 0 || lambda >= 0) && (dotted ? rootOf(u, i) === (at.http ?? "http") : /^securityMatchers?$/.test(name))) {
      const args = call >= 0 ? argsAt(u, call) : [];
      const [a, b] = lambda >= 0 ? [lambda + 1, u.pair[lambda]] : [call + 1, u.pair[call]];
      const end = !args.length && lambda < 0 ? chainEnd(u, past, to) : past;
      if (/^regex/.test(name)) out.push({ scope: unknown(name) });
      else if (args.length && !/->/.test(u.bare.slice(a, Math.min(b, a + 120)))) out.push({ scope: w.matched(at, args) });
      else out.push({ scope: walk(w, at, end === past ? a : past, end === past ? b : end, { reg: null }, deep + 1).flatMap((s) => (s.end ? [] : (s.items ?? unknown(name)))) });
      k = end;
    } else if (call >= 0 || lambda >= 0) {
      const of = dotted ? /(\w+)\s*$/.exec(u.bare.slice(Math.max(0, prev - 60), prev))?.[1] : null;
      const inside = call >= 0 ? u.bare.slice(call + 1, Math.min(u.pair[call], call + 400)) : "";
      const given = zone ? zone.reg : (at.http ?? "http");
      const handsOn = !!given && new RegExp(`(?<![\\w$.])${given}(?![\\w$(.])`).test(inside);
      if (name === "applyDefaultSecurity" && handsOn) out.push({ scope: SIGN_INS.map((text) => ({ verb: null, text })) }, { zone: "strict", steps: [] });
      else if (of === "super" && name === "configure" && handsOn && !zone) {
        const up = w.configured(at.c, 1);
        // (what the class of the framework does when it is asked: a sign-in for all)
        out.push(...(up ? [{ inside: walk(w, { ...at, u: up.u, c: up.c, fn: up, http: w.params(up).find((x) => /HttpSecurity/.test(x.text))?.name ?? "http", regs: new Map() }, up.body + 1, up.to, null, deep + 1) }] : [{ zone: "strict", steps: [] }]));
      } else if ((name === "apply" || name === "with") && call >= 0 && !zone && rootOf(u, i) === (at.http ?? "http")) {
        // the project's own piece of configuration
        const first = argsAt(u, call)[0];
        const links = first ? linksOf(u, ...first) : null;
        const type = links && (w.named(links.at(-1).name, u) ?? w.named(/\bnew\s+([A-Z]\w*)/.exec((w.method(at.c, links[0].name) ?? w.method(w.named(links[0].name, u) ?? at.c, links.at(-1).name))?.text ?? "")?.[1] ?? "", u) ?? w.named(w.typeOf(at, links[0].name) ?? "", u));
        for (const fn of type ? w.methods(type).filter((f) => /^(?:init|configure)$/.test(f.name)) : []) if (marked(fn.u, fn.from, fn.to)) out.push(...(followed([type.name, fn.name], null, null) ?? []));
      } else if (handsOn && !/^(?:log|logger)$/i.test(of ?? "")) {
        const steps = of === "this" || !of || /^\w+$/.test(of) ? followed(of ? [of, name] : [name], call, zone) : null;
        if (steps) out.push(...steps);
        else if (zone || !dotted || rootOf(u, i) !== given) dark(`it is changed by ${of ? `${of}.` : ""}${name}, which is not in the project`);
      } else if (marked(u, i, past)) {
        // (rules inside something else's brackets: whether they are given at all is not known, but for Kotlin's own words)
        if (/^(?:http|apply|also|run|let|with|invoke|try|do|else|catch|finally|synchronized|HttpSecurityDsl|WebSecurityCustomizer|while)$/.test(name) || name === at.http) continue;
        out.push({ fork: [[{ inside: walk(w, at, k, past, zone, deep + 1) }], []], why: `${name}(...)` });
      }
      k = past;
    }
  }
  return out;
}
/** The branches of a `switch` or a `when` whose body opens at `open`: [[from, to]], `other`: one of them takes what is left. */
function casesOf(u, open) {
  const cuts = [];
  let other = false;
  const word = /\b(?:case|default|else)\b|->/y;
  for (let k = open + 1; k < u.pair[open] && cuts.length < 200; k++) {
    if (opens(u, k)) {
      k = u.pair[k];
      continue;
    }
    word.lastIndex = k;
    const m = /[a-z-]/.test(u.bare[k]) && !/\w/.test(u.bare[k - 1] ?? "") ? word.exec(u.bare) : null;
    if (!m) continue;
    other ||= m[0] === "default" || m[0] === "else";
    // (`case X ->` is one cut, at its arrow)
    if (m[0] === "->" ? cuts.length && !u.bare.slice(cuts.at(-1), k).includes("\n") && !/[;}]/.test(u.bare.slice(cuts.at(-1), k)) : false) cuts.pop();
    cuts.push(k + m[0].length);
    k += m[0].length - 1;
  }
  return Object.assign(cuts.map((a, i) => [a, cuts[i + 1] ?? u.pair[open]]), { other });
}
/** Whether a condition of the configuration surely holds: a constant, or a profile that is only on for the developers. */
function certain(w, at, from, to) {
  const t = at.u.code.slice(from, Math.min(to, from + 600)).trim();
  return holds(t, (x) => {
    if (x === "true" || x === "false") return x === "true";
    const names = /\b(?:acceptsProfiles|matchesProfiles)\s*\(\s*(?:Profiles\s*\.\s*of\s*\(\s*)?((?:"[^"]*"\s*,?\s*){1,20})\)?/.exec(x);
    if (names) {
      const is = [...names[1].matchAll(/"([^"]*)"/g)].map((m) => holds(m[1], (p) => (DEVELOPERS.test(p) ? false : null)));
      return is.includes(true) ? true : is.includes(null) ? null : false;
    }
    if (/^[A-Z][A-Z\d_]*$/.test(x)) return { true: true, false: false }[w.constant(at, x)] ?? null;
    return null;
  });
}

/** Profiles that are on only where the developers run the app. */
const DEVELOPERS = /^(?:dev|devel|development|developer|local|localhost|localdev|tests?|testing|(?:integration|unit|it|e2e)(?:[-_]?tests?)?|ci|mock|no-?(?:auth|sec|security)|insecure|unsecured?)$/i;

/**
 * What the steps of a chain say of one request: the states it can end in, [{ scope, is, why }]. `scope`: whether the
 * chain is for that address (2, 1 it may be, 0); `is`: "open", "shut" or null, with `why` it cannot be told.
 */
function outcomes(w, steps, q) {
  const run = (list, states) => {
    for (const s of list) {
      if (states.length > 32) return [{ ...states[0], is: "dark", why: null }];
      if (states.every((x) => x.end)) return states;
      if ((w.judged += 1 + (s.items?.length ?? 0)) > MOST.judged) return [{ ...states[0], is: "dark", why: null }];
      const go = (f) => states.flatMap((x) => (x.end ? [x] : f(x)));
      if (s.first) states = go((x) => {
        // (one that is named by a setting may be any address that sounds like it)
        const f = fitsAny(s.first.filter((y) => !HOLE.test(y.text) || /log-?(?:in|on|out)|sign-?(?:in|on|out)|\bauth\b/i.test(q.address)), q, true);
        return [f === 2 ? { ...x, is: "open" } : f ? { ...x, maybe: { ...x.maybe, open: s.first } } : x];
      });
      else if (s.scope) states = go((x) => [{ ...x, scope: fitsAny(s.scope, q, true) }]);
      else if (s.zone) states = run(s.steps, states.map((x) => ({ ...x, none: x.end ? x.none : s.zone, was: x.end }))).filter((x) => x.end !== "throw" || x.was).map(({ was, ...x }) => ({ ...x, end: was }));
      else if (s.inside) states = run(s.inside, states.map((x) => ({ ...x, held: [x.end, x.held] }))).filter((x) => x.end !== "throw" || x.held[0]).map((x) => ({ ...x, end: x.held[0], held: x.held[1] }));
      else if (s.fork) states = [...new Map(go((x) => s.fork.flatMap((way) => run(way, [{ ...x, fork: x.fork ?? s.why }]))).map((x) => [JSON.stringify([x.scope, x.is, x.none, x.end, x.held, x.maybe]), x])).values()];
      else if (s.end) states = go((x) => [{ ...x, end: s.end }]);
      else if (s.dark) states = go((x) => [x.is ? x : { ...x, is: "dark", why: s.why }]);
      else if (s.items) states = go((x) => {
        if (x.is) return [x];
        const f = fitsAny(s.items, q, s.lets !== false);
        if (!f) return [x];
        if (s.lets === null) return [{ ...x, is: "dark", why: null }];
        const is = s.lets ? "open" : "shut";
        if (f === 1) return [{ ...x, maybe: { ...x.maybe, [is]: x.maybe?.[is] ?? s.items } }];
        return [{ ...x, is }];
      });
    }
    return states;
  };
  return run(steps, [{ scope: 2, is: null, none: null, end: null }]).filter((x) => x.end !== "throw").map((x) => {
    let is = x.is ?? (x.none === "strict" ? "shut" : "open");
    let why = x.why ?? null;
    const other = is === "shut" ? x.maybe?.open : is === "open" ? x.maybe?.shut : null;
    if (other) (is = "dark"), (why = settingIn(other));
    return { scope: x.scope, is: is === "dark" ? null : is, why, fork: x.fork ?? null };
  });
}
/** The setting that a rule takes its addresses from, for the reason that is given. */
function settingIn(items) {
  const name = items.map((x) => HOLE.exec(x.text ?? "")?.[1]).find((x) => /^\$\{/.test(x ?? ""));
  return name ? `the addresses it lets in or not are in the setting ${name}` : null;
}

/** When a class or a method of a configuration counts: [{ kind, holds(on) }], `on` what is switched on. */
function conditions(w, u, notes) {
  const out = [];
  for (const a of notes) {
    if (!/^(?:Profile|Conditional\w*|(?:If|Unless)Build(?:Profile|Property)|LookupIfProperty|Requires)$/.test(a.name)) continue;
    if (a.name === "Requires" && !/\b(?:property|env)\s*=/.test(u.code.slice(a.at, a.to))) continue;
    const args = given(a);
    const texts = (key) => (args.get(key) ?? []).flatMap(([from, to]) => w.values({ u: a.u, c: null }, from, to).map((x) => x.text));
    if (/Profile$/.test(a.name)) {
      const names = [...texts(""), ...texts("value")];
      out.push({ profiles: names.flatMap((n) => n.match(/[\w.-]+/g) ?? []), holds: (on) => {
        const is = names.map((n) => holds(n, (p) => on.has(p) || (p === "default" && !on.size)));
        const any = is.includes(true) || (is.includes(null) ? null : false);
        return /^Unless/.test(a.name) && any !== null ? !any : any;
      } });
    } else if (a.name === "ConditionalOnMissingBean" && /SecurityFilterChain|SecurityWebFilterChain|WebSecurityConfigurer/.test(u.code.slice(a.at, a.to))) out.push({ last: true });
    else if (a.name === "ConditionalOnProperty") {
      const prefix = texts("prefix")[0];
      const keys = [...texts(""), ...texts("name"), ...texts("value")].map((k) => (prefix ? `${prefix.replace(/\.$/, "")}.${k}` : k));
      const having = texts("havingValue")[0] ?? "";
      const missing = args.has("matchIfMissing") && /\btrue\b/.test(a.u.code.slice(...args.get("matchIfMissing")[0]));
      const set = w.settings(u);
      const is = keys.map((k) => {
        if (!set.any || set.changed(k)) return null;
        const v = set.get(k)?.join(",");
        return v === undefined ? missing : /\$\{/.test(v) ? null : having ? v.toLowerCase() === having.toLowerCase() : v.toLowerCase() !== "false";
      });
      const known = is.includes(false) ? false : is.includes(null) ? null : true;
      out.push(known !== null ? { holds: () => known } : { setting: keys.join(", "), holds: (on) => {
        // (the same setting asked for "true" here and for "false" there is one switch)
        const off = /^(?:false|off|no|none|disabled)$/i.test(having);
        return on.has(`=${keys.join()}`) ? !off : off;
      } });
    } else if (!/^ConditionalOn(?:Web\w*Application|Class|Warfile\w*)$/.test(a.name)) {
      const text = u.code.slice(a.at, a.to).replace(/\s+/g, " ");
      out.push({ setting: text.slice(0, 80), holds: (on) => on.has(`=${text}`), other: `=${text}` });
    }
  }
  return out;
}
const NUMBERS = { HIGHEST_PRECEDENCE: -2147483648, LOWEST_PRECEDENCE: 2147483647, BASIC_AUTH_ORDER: 2147483642, ACCESS_OVERRIDE_ORDER: 2147483640, DEFAULT_FILTER_ORDER: -100 };
/** The place a chain is asked at, by its `@Order`; `other` without one. */
function orderOf(w, c, notes, other) {
  const a = notes.find((x) => x.name === "Order");
  if (!a) return other;
  const arg = given(a).get("")?.[0] ?? given(a).get("value")?.[0];
  if (!arg) return NUMBERS.LOWEST_PRECEDENCE;
  let sum = 0;
  for (const m of a.u.code.slice(...arg).matchAll(/([+-]?)\s*(?:(\d[\d_]*)|(?:\w+\s*\.\s*)*(\w+))/g)) {
    const n = m[2] ? Number(m[2].replace(/_/g, "")) : (NUMBERS[m[3]] ?? Number(w.constant({ u: a.u, c }, m[3])));
    if (!Number.isFinite(n)) return null;
    sum += m[1] === "-" ? -n : n;
  }
  return sum;
}

/** The classes of older versions that are a chain by themselves, with the place they are asked at. */
const ADAPTERS = { WebSecurityConfigurerAdapter: 100, ResourceServerConfigurerAdapter: 3, KeycloakWebSecurityConfigurerAdapter: 100, VaadinWebSecurity: 100, VaadinWebSecurityConfigurerAdapter: 100, AadWebSecurityConfigurerAdapter: 100, AadResourceServerWebSecurityConfigurerAdapter: 100 };
const SECURITY = inFile(/\b(?:SecurityFilterChain|SecurityWebFilterChain|\w*SecurityConfigurerAdapter|ResourceServerConfigurerAdapter|VaadinWebSecurity|WebSecurityCustomizer|HttpSecurity|ServerHttpSecurity|Shiro(?:Web)?Filter(?:FactoryBean|ChainDefinition)|(?:Reactive|Servlet)?(?:Web)?SecurityAutoConfiguration)\b/);

/** Shiro's rules, in the order they are put: `map.put("/login", "anon"); map.put("/**", "authc")`. */
function shiroRules(w, c, fn) {
  const { u } = fn;
  const out = [];
  for (const m of u.bare.slice(fn.body, fn.to).matchAll(/\.\s*(?:put|addPathDefinition)\s*\(/g)) {
    const at = fn.body + m.index;
    const [path, how] = argsAt(u, at + m[0].length - 1);
    if (!path || !how || out.length > 2000) continue;
    const items = w.matched({ u, c, fn }, [path]);
    const said = w.values({ u, c, fn }, ...how)[0].text;
    if (/^"?\//.test(u.code.slice(...path).trim()) || !HOLE.test(items[0].text)) out.push({ items, at, u, lets: HOLE.test(said) ? null : /^\s*(?:anon|logout|noSessionCreation\s*(?:,\s*anon)?)\b/.test(said) ? true : false });
  }
  return out.length ? out : [{ dark: true }];
}

/** The chains of Spring Security of the project: [{ u, at, part, order, when, steps, ignore }]. */
function chainsOf(w) {
  const out = [];
  const takesHttp = (fn) => /\b(?:Server)?HttpSecurity\b(?!\s*>)/.test(fn.params);
  /** `configure(HttpSecurity http)` of a class or of the nearest it builds on. */
  w.configured = (c, from = 0) => w.line(c).slice(from).flatMap((x) => w.methods(x)).find((f) => f.name === "configure" && takesHttp(f) && f.body >= 0);
  for (const c of w.classes) {
    if (c.type || c.note || (!SECURITY(c.u) && !w.line(c).some((x) => x.ups?.some((n) => ADAPTERS[n]))) || w.spent > MOST.steps) continue;
    const head = w.notesOf(c);
    if (head.some((a) => a.name === "TestConfiguration")) continue;
    const add = (fn, more) => {
      const http = w.params(fn).find((x) => /HttpSecurity\b|\bWebSecurity\b/.test(x.text))?.name ?? "http";
      const at = { u: fn.u, c: fn.c, fn, http, env: new Map(), regs: new Map(), trail: [fn] };
      const steps = walk(w, at, fn.body + 1, fn.to, null);
      const when = [...conditions(w, c.u, head), ...(c.outer ? conditions(w, c.u, w.notesOf(c.outer)) : []), ...(fn.c === c ? conditions(w, fn.u, w.notesOn(fn)) : [])];
      // (`anonymous(a -> a.authorities("ROLE_USER"))` gives a stranger rights of his own)
      if (/\banonymous\s*[({][^;]{0,400}?\bauthorities\b/.test(fn.u.bare.slice(fn.body, fn.to))) steps.unshift({ dark: true, why: "it gives rights to who is not signed in" });
      out.push({ u: fn.u, c, at: fn.open, part: w.partOf(c.u), when, steps, ...more });
    };
    const adapter = w.line(c).flatMap((x) => x.ups ?? []).find((n) => ADAPTERS[n]);
    if (adapter && !/\babstract\s+class\b/.test(c.u.bare.slice(c.top, c.decl[0]))) {
      const own = w.configured(c);
      const order = orderOf(w, c, head, ADAPTERS[adapter]);
      if (own) add(own, { order });
      else out.push({ u: c.u, c, at: c.from, part: w.partOf(c.u), when: conditions(w, c.u, head), order, steps: [{ zone: "strict", steps: [] }] });
    }
    for (const fn of w.methods(c)) {
      if (fn.body < 0) continue;
      const notes = w.notesOn(fn);
      const bean = notes.some((a) => a.name === "Bean");
      if (/\bShiro(?:Web)?Filter(?:FactoryBean|ChainDefinition)\b/.test(c.u.bare.slice(fn.from, fn.to))) {
        out.push({ u: c.u, c, at: fn.open, part: w.partOf(c.u), when: conditions(w, c.u, [...head, ...notes]), order: 0, steps: [{ zone: "loose", steps: shiroRules(w, c, fn) }] });
        continue;
      }
      const says = c.u.bare.slice(fn.from, fn.open) + c.u.bare.slice(c.u.pair[fn.open] + 1, fn.body);
      if (bean && takesHttp(fn)) add(fn, { order: orderOf(w, c, notes, NUMBERS.LOWEST_PRECEDENCE) });
      // (a chain put together without the builder: what it asks is not read)
      else if (bean && /\bSecurity(?:Web)?FilterChain\b/.test(says)) out.push({ u: c.u, c, at: fn.open, part: w.partOf(c.u), when: conditions(w, c.u, [...head, ...notes]), order: NUMBERS.LOWEST_PRECEDENCE, steps: [{ dark: true }] });
      else if (/\bignoring\s*\(/.test(c.u.bare.slice(fn.body, fn.to)) && (bean || /\bWebSecurity\b/.test(fn.params))) add(fn, { order: -Infinity, ignore: true });
    }
  }
  return out;
}

/** The annotations by which Spring makes a class it finds a part of the app. */
const PARTS = /^(?:(?:SpringBoot)?Configuration|SpringBootApplication|Component|Service|(?:Rest)?Controller(?:Advice)?|Repository|Named|Singleton|ApplicationScoped|Dependent)$/;
/** The packages a Spring Boot app looks for its parts in, or null where that is not known. */
function lookedIn(w, classes) {
  const main = classes.filter((c) => w.notesOf(c).some((a) => a.name === "SpringBootApplication"));
  if (main.length !== 1) return null;
  const out = [];
  for (const c of classes) {
    // (a scan written on the main class takes the place of its own)
    const scans = w.notesOf(c).filter((a) => /^ComponentScans?$/.test(a.name));
    for (const a of scans.length || c !== main[0] ? scans : w.notesOf(c).filter((x) => x.name === "SpringBootApplication")) {
      const args = given(a);
      const under = (keys) => keys.flatMap((k) => args.get(k) ?? []);
      const names = under(["", "value", "basePackages", "scanBasePackages"]).flatMap(([x, y]) => w.values({ u: a.u, c }, x, y)).map((x) => x.text.replace(/(?:\.\*+)+$/, ""));
      const types = under(["basePackageClasses", "scanBasePackageClasses"]).flatMap(([x, y]) => [...a.u.bare.slice(x, y).matchAll(/(\w+)\s*(?:\.|::)\s*class\b/g)].map((m) => w.named(m[1], a.u)));
      if (a.name === "ComponentScans" || names.some((x) => HOLE.test(x) || /[*$]/.test(x)) || types.includes(undefined)) return null;
      out.push(...names, ...types.map((t) => w.pack(t.u)), ...(names.length || types.length ? [] : [w.pack(c.u)]));
    }
  }
  return [...new Set(out)];
}
/** Why a class of an app's configuration may not be in force: nothing makes it, or it stands where the app does not look. Null where nothing speaks against it. */
function absent(w, c, roots) {
  const notes = w.notesOf(c);
  if (w.takenIn(c) || notes.some((a) => a.name === "AutoConfiguration")) return null;
  if (!notes.some((a) => PARTS.test(a.name) || (w.older && /^Enable\w*Security$/.test(a.name)))) return `${c.u.file} has no @Configuration, and nothing that takes it in was seen`;
  const mine = w.pack(c.u);
  return !roots || !mine || roots.some((r) => !r || mine === r || mine.startsWith(`${r}.`)) ? null : `${c.u.file} is not in a package where the app looks for its parts (${roots.join(", ").slice(0, 120)})`;
}

/** Whether Spring's chains turn a stranger away in one app: { gate }, { unread } with the reason, or {}. */
function springFront(w, app, q) {
  const { chains } = app;
  if (app.unread) return { unread: app.unread };
  if (!chains.length) return app.starts ? { gate: { file: "Spring Security, which asks for a sign-in everywhere unless told otherwise" } } : {};
  const profiles = [...new Set(chains.flatMap((c) => c.when.flatMap((x) => x.profiles ?? [])))].filter((p) => !DEVELOPERS.test(p) && p !== "default").slice(0, 8);
  const switches = [...new Set(chains.flatMap((c) => c.when.filter((x) => x.setting).map((x) => x.other ?? `=${x.setting.split(", ").join()}`)))].slice(0, 4);
  const found = [];
  for (const base of [[], ...profiles.map((p) => [p])]) for (let n = 0; n < 1 << switches.length; n++) {
    const on = new Set([...base, ...switches.filter((_, i) => n & (1 << i))]);
    // (what is switched is no profile: `@Profile("default")` is asked without it)
    const only = new Set(base);
    let live = chains.filter((c) => c.when.every((x) => x.last || x.holds(x.profiles ? only : on) !== false));
    const unsure = live.some((c) => c.when.some((x) => !x.last && x.holds(x.profiles ? only : on) === null));
    if (live.some((c) => !c.ignore && !c.when.some((x) => x.last))) live = live.filter((c) => !c.when.some((x) => x.last));
    found.push({ ...judged(w, live, q, app), on: [...base, ...switches.filter((_, i) => n & (1 << i))], unsure });
  }
  if (found.every((x) => x.is === "shut" && !x.unsure)) return { gate: { file: found.find((x) => x.u)?.u.file ?? chains[0].u.file } };
  if (found.every((x) => x.is === "open")) return {};
  const dark = found.find((x) => x.is === null);
  if (dark) return { unread: dark.why };
  const file = (chains.find((c) => c.when.length) ?? chains[0]).u.file;
  const what = switches.length ? `the setting ${switches.map((s) => s.slice(1)).join(", ")}` : "the profile the app is started with";
  return { unread: `${file} asks for a sign-in or not by ${what.replace(/the setting @/, "@")}` };
}
/** The same for the chains that are there at once: { is, u, why }. */
function judged(w, live, q, app) {
  if (!live.some((c) => !c.ignore)) {
    if (!app.starts && !live.length) return { is: "open" };
    if (!live.length) return { is: "shut" };
  }
  const says = [];
  let sure = false;
  const groups = [...new Set(live.map((c) => c.order))].sort((a, b) => (a ?? 0) - (b ?? 0));
  for (const order of groups.includes(null) ? [null] : groups) {
    const all = (groups.includes(null) ? live : live.filter((c) => c.order === order)).map((c) => ({ c, scoped: c.steps.some((s) => s.scope), out: outcomes(w, c.steps, q) }));
    // a chain for some addresses is asked before the one for all: the app would not start otherwise
    for (const scoped of [true, false]) {
      for (const x of all.filter((y) => y.scoped === scoped && !y.c.ignore)) for (const o of x.out) if (o.scope) says.push({ ...o, u: x.c.u }), (sure ||= o.scope === 2 && x.out.every((y) => y.scope === 2));
      for (const x of all.filter((y) => y.c.ignore === true && scoped)) {
        const open = ignoredBy(w, x.c.steps, q);
        if (open) says.push({ is: "open", why: null, u: x.c.u, ignored: true }), (sure ||= open === 2);
      }
      if (sure) break;
    }
    if (sure) break;
  }
  if (!sure) says.push(live.some((c) => !c.ignore) || !app.starts ? { is: "open", none: true } : { is: "shut" });
  const [first] = says;
  if (says.every((s) => s.is === "shut")) return { is: "shut", u: first.u };
  if (says.every((s) => s.is === "open")) return { is: "open", u: first.u };
  const dark = says.find((s) => s.is === null) ?? says.find((s) => s.fork);
  const file = (dark ?? says.find((s) => s.u) ?? { u: live[0].u }).u?.file ?? live[0].u.file;
  if (HOLE.test(q.address) && !says.some((s) => s.is === null)) return { is: null, why: `the address could not be read: ${shown(q.address)}` };
  if (dark?.is === null) return { is: null, why: dark.why ? `${file}: ${dark.why}` : `${file} has a rule that could not be read` };
  if (dark) return { is: null, why: `${file} asks for a sign-in or not by a condition: ${asShown(dark.fork, 80)}` };
  return { is: null, why: `${file} has a rule that could not be read` };
}
/** Whether a request goes through one chain of an app: 2 it does, 1 it may, 0. The first chain that is for an address has it for itself. */
function through(w, chains, own, q) {
  const scoped = (c) => c.steps.some((s) => s.scope);
  const scope = (c) => {
    const all = outcomes(w, c.steps, q).map((x) => x.scope);
    return all.every((x) => x === all[0]) ? (all[0] ?? 0) : 1;
  };
  let is = scope(own);
  for (const c of chains) {
    if (c === own || !is) continue;
    const sure = c.order !== null && own.order !== null && (c.ignore || c.order < own.order || !scoped(own));
    const first = c.ignore || c.order === null || own.order === null || c.order < own.order || (c.order === own.order && scoped(c));
    const f = first ? (c.ignore ? ignoredBy(w, c.steps, q) : scope(c)) : 0;
    if (f) is = f === 2 && sure && !c.when.length ? 0 : 1;
  }
  return is;
}
/** Whether an address is one that no chain looks at: 2, 1 it may be, 0. */
function ignoredBy(w, steps, q) {
  let most = 0;
  const go = (list, cap) => {
    for (const s of list) {
      if ((w.judged += 1 + (s.items?.length ?? 0)) > MOST.judged) return void (most = Math.max(most, 1));
      if (s.items) most = Math.max(most, Math.min(cap, fitsAny(s.items, q, true)));
      else if (s.fork) s.fork.forEach((x) => go(x, 1));
      else go(s.inside ?? s.steps ?? [], cap);
      if (s.dark) most = Math.max(most, 1);
    }
  };
  go(steps, 2);
  return most;
}

// ------------------------------------------------------------------------------------------------ annotations that ask

/** What only names roles, rights or a sign-in of the app's: `("hasRole('ADMIN')")`, `("ROLE_ADMIN")`, `("auth-jwt")`. */
const NAMES_ROLES = /^(?:@(?:Pre|Post)Authorize)?\s?\(\s?(?:value = )?"(?:(?:\s?(?:and|or|&&|\|\|)\s?)?(?:has(?:Any)?(?:Role|Authority)\((?:'[\w:.-]{1,40}'(?:, ?)?){1,10}\)|isAuthenticated\(\))){1,6}"\s?\)$|^(?:@(?:Secured|RolesAllowed|PermissionsAllowed|Requires(?:Roles|Permissions)|SaCheck(?:Role|Permission)))?\s?\(\s?(?:value = )?\{?\s?(?:"[\w:.-]{1,40}"(?:, ?)?){1,10}\s?\}?\s?\)$/;
/** An annotation, or what `authenticate` is given, in a reason: the roles it names stay, any other text goes. */
const shownMark = (u, from, to) => ((text) => (NAMES_ROLES.test(text) ? hide(text).slice(0, 80) : shownAt(u, from, Math.min(to, from + 600), 80)))(u.code.slice(from, Math.min(to, from + 600)).replace(/\s+/g, " "));
/** The annotations that ask, in the families that are switched on one by one: Spring's three, Shiro's and Sa-Token's. */
const FAMILY = {
  PreAuthorize: "pre", PostAuthorize: "pre",
  Secured: "secured",
  RolesAllowed: "jsr250", DenyAll: "jsr250", PermitAll: "jsr250", Authenticated: "jsr250", PermissionsAllowed: "jsr250", AnonymousAllowed: "jsr250",
  RequiresAuthentication: "shiro", RequiresUser: "shiro", RequiresRoles: "shiro", RequiresPermissions: "shiro", RequiresGuest: "shiro",
  SaCheckLogin: "satoken", SaCheckRole: "satoken", SaCheckPermission: "satoken", SaIgnore: "satoken",
};
const FAMILIES = [...new Set(Object.values(FAMILY))];
const SHIRO = inFile(/\bAuthorizationAttributeSourceAdvisor\b/);
const SATOKEN = inFile(/\bnew\s+Sa(?:Annotation)?Interceptor\b|\bSaInterceptor\s*[({]/);
/** Which families the annotations of an app's own configuration switch on: a Set. */
function switchedOn(w, classes, roots) {
  const on = new Set();
  for (const c of classes) {
    if (SHIRO(c.u)) on.add("shiro");
    if (SATOKEN(c.u)) on.add("satoken");
    const notes = w.notesOf(c);
    const a = notes.find((x) => /^Enable(?:Global|Reactive)?MethodSecurity$/.test(x.name));
    if (!a || absent(w, c, roots)) continue;
    // (one that is not there in every profile is not there for sure)
    if (conditions(w, c.u, notes).some((x) => !x.holds || x.holds(new Set()) !== true || (x.profiles ?? []).some((p) => !DEVELOPERS.test(p) && x.holds(new Set([p])) !== true))) continue;
    const args = given(a);
    const flag = (name, other) => (args.has(name) ? /\btrue\b/.test(a.u.code.slice(...args.get(name)[0])) : other);
    const older = a.name === "EnableGlobalMethodSecurity";
    if (flag("prePostEnabled", !older)) on.add("pre");
    if (a.name !== "EnableReactiveMethodSecurity" && flag("securedEnabled", false)) on.add("secured");
    if (a.name !== "EnableReactiveMethodSecurity" && flag("jsr250Enabled", false)) on.add("jsr250");
  }
  return on;
}
/** What one annotation says of a stranger: true he gets in, false not, null when that cannot be read. */
function lets(w, a, c) {
  if (/^(?:PermitAll|AnonymousAllowed|RequiresGuest|SaIgnore)$/.test(a.name)) return true;
  if (/^(?:DenyAll|Authenticated|PermissionsAllowed|Requires\w+|SaCheck\w+)$/.test(a.name)) return false;
  const texts = a.open < 0 ? [] : [...given(a).values()].flat().flatMap(([from, to]) => w.values({ u: a.u, c }, from, to));
  if (FAMILY[a.name] !== "pre") return texts.some((x) => /ANONYMOUS(?:LY)?\b/i.test(x.text));
  if (!texts.length || texts.every((x) => !x.text.replace(HOLES, "").trim())) return null;
  // (a check of the app's own, `@owns.order(#id)`, is taken for one, unless it says yes to a stranger or never looks who it is)
  let dark = false;
  // (and `#name == 'x'` asks for what anybody can send)
  const says = (t) => saysOf(t) ?? (/authentication|principal|returnObject|\bname\b|\bhas\w+\s*\(|[@?]/.test(t) || !/#\w/.test(t) ? null : (dark = true));
  const is = texts.some((x) => holds(x.text.slice(0, 3000).replace(HOLES, "?").replace(/@(\w{1,80})\s*\.\s*(\w{1,80})\s*\((?:[^()]|\([^()]*\))*\)/g, (all, bean, name) => {
    const right = ownRight(w, a.u, bean, name, all);
    if (right === null) dark = true;
    return right === false ? all : "true";
  }), says) === true);
  return is && dark ? null : is;
}
/** What a method of the app's own bean says of a stranger: true yes, false no or not known, null when it never looks who it is. */
function ownRight(w, u, bean, name, call) {
  const type = bean[0].toUpperCase() + bean.slice(1);
  const c = w.classes.find((k) => w.notesOf(k).some((n) => n.open >= 0 && n.u.code.slice(n.open, n.to).includes(`"${bean}"`))) ?? w.named(type, u) ?? w.named(`${type}Impl`, u);
  const fn = c && w.method(c, name);
  if (!(fn?.body >= 0)) return false;
  const at = { u: fn.u, c: fn.c, fn, env: envOf(w, fn), q: { address: "\u0001\u0002", verb: null, to: { c: fn.c, fn } } };
  // (`authentication` is somebody there: "anonymousUser")
  for (const x of w.params(fn)) if (/\bAuthentication\b/.test(x.text)) at.env.set(x.name, { somebody: true });
  if (fn.u.bare[fn.body] === "=" ? isTrue(w, at, fn.u.code.slice(fn.body + 1, fn.to)) === true : stranger(w, at, fn.body + 1, fn.to, "answer") === "passes") return true;
  const who = /authenti|principal|securitycontext|session|user|member|account|owner|role|token|jwt|current|request/i;
  return who.test(call.slice(call.indexOf("("))) || who.test(fn.text) || w.params(fn).some((x) => who.test(x.text)) ? false : null;
}
/**
 * What the annotations over a method ask: { who } that asks, { idle } one that nothing switches on, { unread }, { open }
 * one that lets everybody in, or null. The nearest counts: the method's own, then its class's.
 * @param {Set<string>} on  the families that are read  @param {boolean} apart  Spring: each family is asked by itself
 */
function asked(w, c, fn, on, apart, after) {
  const line = w.line(c);
  const over = line.slice(1).map((x) => w.ownMethod(x, fn.name)).filter((f) => f && f !== fn);
  const levels = [w.notesOn(fn), over.flatMap((f) => w.notesOn(f)), w.notesOf(c), line.slice(1).flatMap((x) => w.notesOf(x))].map((l) => l.filter((a) => Object.hasOwn(FAMILY, a.name) && (after || a.name !== "PostAuthorize")));
  let idle = null;
  let open = null;
  let unread = null;
  for (const families of apart ? FAMILIES.map((f) => [f]) : [FAMILIES]) {
    const level = levels.find((l) => l.some((a) => families.includes(FAMILY[a.name])));
    for (const a of (level ?? []).filter((x) => families.includes(FAMILY[x.name]))) {
      const is = lets(w, a, c);
      const shows = a.by ?? a;
      if (is === false && on.has(FAMILY[a.name])) return { who: shownMark(shows.u, shows.at, shows.to) };
      if (is === false) idle ??= `@${a.name}`;
      else if (is) open ??= { open: true };
      else unread ??= `what @${a.name} asks there could not be read`;
    }
  }
  return idle ? { idle } : unread ? { unread } : open;
}

/** `quarkus.http.auth.permission...` of an app: whether it turns a stranger away: true, false, or null where nothing is said. */
function quarkusFront(set, q) {
  const has = new Map();
  for (const [key, text] of set.under("quarkus.http.auth.permission.")) {
    const m = /^("?[^".]+"?)\.(paths|policy|methods|enabled)(?:\[\d+\])?$/.exec(key);
    if (!m) continue;
    const one = has.get(m[1]) ?? has.set(m[1], {}).get(m[1]);
    one[m[2]] = [one[m[2]], text].filter(Boolean).join(",");
  }
  let best = null;
  // (an address that starts with a slash is said whole, with the name the app stands under)
  const root = (set.get("quarkus.http.root-path")?.[0] ?? "").replace(/^\/?|\/$/g, (m, i) => (i ? "" : "/")).replace(/^\/$/, "");
  for (const p of has.values()) {
    if (!p.paths || !p.policy || p.enabled === "false") continue;
    // (at an address that only has rules for other methods nobody is let in)
    const other = p.methods && q.verb && !p.methods.split(/\s*,\s*/).includes(q.verb);
    if (p.methods && !q.verb && p.policy !== "permit") continue;
    for (const whole of p.paths.split(/\s*,\s*/).filter(Boolean)) {
      if (root && whole[0] === "/" && !`${whole}/`.startsWith(`${root}/`) && whole !== "/*") continue;
      const path = root && whole[0] === "/" && whole !== "/*" ? whole.slice(root.length) : whole;
      const f = fit(`/${path.replace(/^\//, "")}`.replace(/\/\*$/, "/**"), q.address);
      if (!f) continue;
      // (one without a star is for that address alone, and goes before all others)
      const long = /\*/.test(path) ? path.replace(/\*+$/, "").length : 1e6;
      if (best && (best.long > long || (best.long === long && other && !best.other) || (best.long === long && best.by && !p.methods))) continue;
      const is = other || p.policy !== "permit";
      const by = !!p.methods && !other;
      best = { long, other, by, is: best?.long === long && !best.other && best.by === by ? best.is || is : f === 1 ? null : is };
    }
  }
  return best?.is ?? null;
}
/** Micronaut's `intercept-url-map`: the same. */
function micronautFront(set, q) {
  const has = [];
  for (const [key, text] of set.under("micronaut.security.intercepturlmap")) {
    const m = /^\[(\d+)\]\.(pattern|access|httpmethod)(?:\[\d+\])?$/.exec(key);
    if (m) (has[Number(m[1]) % 1000] ??= { access: [] }), m[2] === "access" ? has[Number(m[1]) % 1000].access.push(text) : (has[Number(m[1]) % 1000][m[2]] = text);
  }
  // (one for the method asked for goes before one for all of them)
  for (const r of [...has.filter((x) => x?.httpmethod), ...has.filter((x) => !x?.httpmethod)]) {
    if (!r?.pattern || (r.httpmethod && r.httpmethod.toUpperCase() !== q.verb)) continue;
    if (fit(r.pattern, q.address)) return !r.access.some((x) => /isAnonymous/.test(x));
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ what the app asks itself

/** Where someone who is signed in has something, and a stranger nothing. */
const SHOWS = /\b(?:getUserPrincipal|getRemoteUser|getCookies|getCookie|getUserInfo|getCallerPrincipal|isUserInRole)\s*\(|\b(?:basicAuthCredentials|\w*[sS]essionAttribute|firstHeader)\s*(?:<[^<>()\n]{0,60}>\s*)?\((?![^()]*,)|\bsessions\s*\.\s*get\s*[<(]|\bprincipal\s*(?:<\s*[A-Z]|\(\s*\))|(?<!\b(?:response|resp|res)\s*\.\s*)\bcookie\s*\(\s*"[^"\n]{1,60}"\s*\)|\b(?:header|cookie)\s*\(\s*(?:"[^"\n]{0,60}(?:auth|token|key|session|user)[^"\n]{0,60}"|[\w.]{0,60}(?:AUTH|TOKEN|KEY|Authorization)\w{0,40})\s*\)|\bcookies\s*\[|\bheaders\s*(?:\[|\.\s*\w+\s*\()\s*(?:"[^"\n]{0,60}(?:auth|token|key|session|user)|[\w.]{0,60}(?:AUTH|TOKEN|KEY))|\bgetSession\s*\(\s*false\s*\)|\bgetFirst\s*\(\s*(?:"[^"\n]{0,60}(?:auth|token|key)|[\w.]{0,60}AUTHORIZATION)|\bgetHeader(?:String|s)?\s*\((?:\s*\)\s*\.\s*\w+\s*\()?\s*(?:"[^"\n]{0,60}(?:auth|token|key|session|user)[^"\n]{0,60}"|[\w.]{0,60}(?:AUTH|TOKEN|KEY|HEADER)\w{0,40})|\b(?:getAttribute|ctx\s*\.\s*attribute|attributes\s*\.\s*getOrNull)\s*\(\s*(?:"[^"\n]{0,60}"|[\w.]{1,80})\s*\)/i;
/** What the sender writes himself: a header, a cookie. Only what is asked of it says whether it is a true one. */
const SENT = /header|cookie|basicAuth|getFirst/i;
/** A header or a cookie that says who somebody is and proves nothing: `X-User-Id: 1`, `isAdmin=true`. */
const A_NAME = /"(?![^"]*(?:token|auth|key|sess|secret|sig|jwt|sid|pass|cred))[^"\n]{0,40}(?:user|uid|role|admin|account|member|tenant|e?mail|customer|staff)[^"\n]{0,40}"/i;
const A_WORD = /^(?:true|yes|y|on|ok|1|admin\w{0,9}|staff|user|member|manager|owner|root|superuser|internal)$/i;
/** What may be done with what was sent that does not ask whether it is true. */
const PLAIN = /^(?:get\w*|headers?|cookies?|firstHeader|request|of|ofNullable|orElse|filter|requireNonNull\w*|valueOf|toString|String|substring\w*|remove(?:Prefix|Suffix)|replace\w*|split|trim|strip\w*|to(?:Lower|Upper)\w*|lowercase|uppercase|length|is(?:Not|Null)\w*|is(?:Empty|Blank|Present)|nonNull|has(?:Text|Length)|startsWith|endsWith|contains|matches|equals\w*|info|debug|warn|error|trace|println?|printf|put|append|format|set\w*|if|when)$/;
const plain = (t) => [...t.matchAll(/(\w+)\s*\(/g)].every((m) => PLAIN.test(m[1]));
/** Whether there is something where a stranger has nothing: he is signed in, he wrote it himself (`forged`, and the header with a signature or a key, where that is what is asked for), or the password he sent is right. */
const has = (at, v) => (v.pass ? !!at.right : !!at.signed || ((!!at.forged || !!at.pass) && !!v.sent));
/** What anybody has who asks for the page first, or can write there himself: it says nothing of who he is. */
const ANYBODY = /"[^"\n]{0,40}(?:captcha|csrf|xsrf|turnstile|idempot|basket|cart\b|locale|lang(?:uage)?\b|theme|consent|visitor|guest|request-?id|user-?agent|referr?er|accept|content-|host\b|origin\b|forwarded|flash|step\b)[^"\n]{0,40}"|\b\w{0,40}(?:captcha|csrf|xsrf|user_?agent)/i;
/** Sends the page to the sign-in. */
const TO_SIGN_IN = /^"redirect:[^"]{0,40}(?:login|signin|sign-in)/;
/** A password that is sent is looked at: `encoder.matches(sent, hash)`, `guests.matches(password, hash)`, `findByEmailAndPassword(...)`. */
const SIGNS_IN = /\b(?:\w*encoder|\w*hasher|bcrypt\w*|argon\w*|passwords?)\s*\.\s*(?:matches|check(?:pw|password|hash)?|verify\w*)\s*\([^;]*,|\.\s*(?:matches|check\w*|verify\w*)\s*\((?=[^;]{0,300}pass(?:word|wd|code)|[^;]{0,300}pwd)[^;]*,|\bauthenticate\s*\(\s*(?:new\s+)?UsernamePasswordAuthenticationToken\b|\bfind\w*By\w*And(?:Password|Passwd|Pwd|Pin|Code|Otp)\w*\s*\(/i;
const SAYS_NO = /\b\w*[mM]anager\s*\.\s*authenticate\s*\(|\bthrow\b[^;\n]{0,80}(?:Credential|Unauthori[sz]ed|Forbidden|Authenticat|NotAuthori[sz]ed|Login|Password)/;
const PASSWORD = /pass(?:word|wd|code|phrase)|pwd\b|\b(?:otp|pin|code)\b|getCode\b|hash/i;
/** Two things that are sent are the same: the password, and the password once more. */
const TWICE = /confirm|repeat|retype|again|password2/i;
/** A signature of what is sent is looked at, or a record is looked for by the token of a link. */
const SIGNED = /\bconstructEvent\w*\s*\(|\b(?:verif|valid|check|is(?=\w*(?:valid|match|correct|verif|good|right)))\w*(?:signature|hmac)\w*\s*\(|\bverif\w*webhook\w*\s*\(|\b(?:verif|valid|isValid|check)\w*\s*\((?=[^;]{0,300}(?:signature|\bsig\b|hmac))/i;
const BY_TOKEN = /\b(?:find|get|load)\w*By\w*Token\w*\s*\(/;
const SETTINGS = /(?:Properties|Props|Settings|Config|Configuration|Environment)$/;
/** What an expression compares with what only some know: { sure: 3 } a password, a signature or a key of the app's (`kind`), { sure: 2 } the token of a link, { sure: 1 } something that is called a code or a setting, or null. */
function compares(w, at, t) {
  const m = SIGNED.exec(t) ?? SIGNS_IN.exec(t) ?? BY_TOKEN.exec(t) ?? /\b(?:login|signIn|authenticate)\s*\((?=[^;]*pass)/i.exec(t);
  if (m) {
    const [, of, name] = /(?:(\w+)\s*\.\s*)?(\w+)\s*$/.exec(t.slice(0, m.index + m[0].indexOf("("))) ?? [];
    const fn = name ? w.callee(at, of, name) : null;
    // (one of the project's own that compares nothing is none: `boolean verifySignature(...) { return true; }`)
    if (fn?.body >= 0 && !/[=!]=|\b(?:\w*equal|match|check|verif|valid|construct|compar|authenticat|find|parse)\w*\s*\(/i.test(fn.u.bare.slice(fn.body, fn.to))) return null;
    // (`policy.check(password, name)` asks whether it is a good one, `findByShopAndCode` for a thing in a shop)
    const weak = (/^\./.test(m[0]) && !/hash|crypt|encoded|stored|getPass|\.\s*password\b(?!\s*\()/i.test(t)) || /AndCode/.test(m[0]);
    return SIGNED.test(t) ? { sure: 3, kind: "signature" } : { sure: weak ? 1 : BY_TOKEN.test(m[0]) ? 2 : 3 };
  }
  const known = /\b(?:getenv|getProperty)\s*\(\s*"/.test(t);
  if (!/\bequals\w*\s*\(|\b(?:isEqual|contentEquals)\s*\(|[^=!<>]==|!=/.test(t) || (!known && /"/.test(t)) || /\bnull\b/.test(t) || TWICE.test(t)) return null;
  const params = at.fn ? w.params(at.fn).map((p) => p.name) : [];
  const names = [...t.matchAll(/(?<![\w.])(this\s*\.\s*)?([a-zA-Z_]\w*)/g)];
  if (names.some((x) => !x[1] && params.includes(x[2])) && (known || names.some((x) => (x[1] || !params.includes(x[2])) && (w.fromSettings(at, x[2]) || SETTINGS.test(w.typeOf(at, x[2]) ?? ""))))) return /\bsig\b|signature|hmac/i.test(t) ? { sure: 3, kind: "signature" } : { sure: /key|secret|token|pass|pwd|credential/i.test(t) ? 3 : 1, kind: "secret" };
  if (/\bsig\b|signature|hmac/i.test(t)) return { sure: 3, kind: "signature" };
  if (/\bMessageDigest\s*\.\s*isEqual\b/.test(t) && !/checksum|etag|crc/i.test(t)) return { sure: 3, kind: "secret" };
  return PASSWORD.test(t) ? { sure: /pass|pwd|otp|pin\b/i.test(t) ? 3 : 1 } : null;
}
/** The same where that is what is asked for (`at.pass`), kept in `at.seen`. */
function told(w, at, t) {
  const is = at.pass ? compares(w, at, t) : null;
  if (is) (at.seen.sure = Math.max(at.seen.sure ?? 0, is.sure)), (at.seen.kind ??= is.kind);
  return is;
}
/** What is missing where a text says `?: throw` or `.orElseThrow()`: the expression before it, or null where it may be there for a stranger too. */
function missing(text) {
  const end = text.search(/\?:\s*(?:throw|return|run)\b|\.\s*orElseThrow\s*\(/);
  let from = end;
  for (let n = 0; from > 0; from--) {
    const ch = text[from - 1];
    if (")]}".includes(ch)) n++;
    else if ("([{".includes(ch) ? n-- === 0 : ch === "," && !n) break;
  }
  const t = text.slice(from, Math.max(from, end));
  // (`orders.find(id, user?.name)`: that finds something for nobody too)
  return end < 0 || /\((?:[^()]|\([^()]*\))*?(?:\?\.|\?\s*null\b|\bnull\s*:)/.test(t) ? null : t;
}
/** Spring Security's own word for who is there: for a stranger it is somebody, called "anonymousUser". */
const SOMEBODY = /\bSecurityContextHolder\b|\bgetSecurityContext\s*\(/;
const PATHS = /\bget(?:RequestURI|ServletPath|PathInfo|RequestURL|RequestPath|Path)\s*\(\s*\)|\b(?:requestURI|servletPath)\b|\b(?:request|req|ctx|context|call|exchange|uri(?:Info)?)\s*(?:\(\s*\)\s*)?\.\s*(?:path|uri|matchedPath)\b(?!\s*\(\s*[^)\s])/;
/** JAX-RS tells the address without its beginning, and without a slash. */
const PART = /\b(?:getUriInfo|uriInfo)\b/;
/** The annotation that a check looks for on the method that is asked for. */
const LOOKED = /\b(?:getAnnotation|getMethodAnnotation|hasMethodAnnotation|isAnnotationPresent|findAnnotation|hasAnnotation|findMergedAnnotation|isAnnotated)\s*\((?:[^()]|\([^()]*\)){0,120}?\b(\w+)\s*(?:\.\s*class|::\s*class)/;
const DENIED = /\b40[13]\b|UNAUTHORIZED|FORBIDDEN|\bunauthorized\s*\(|\bforbidden\s*\(|\bHttpStatusCode\s*\.\s*(?:Unauthorized|Forbidden)\b/;
/** What an answer is made with. */
const ANSWERS = /^(?:if|switch|when|catch|return|ok|status|accepted|noContent|badRequest|notFound|unprocessableEntity|unauthorized|forbidden|internalServerError|body|build|entity|type|contentType|header|headers|cookie|of|ofEntries|entry|mapOf|listOf|to|asList|error|message|get|getMessage|toString|format|json|text|result|respond\w*|write|getWriter|append|serverError|just|empty|build\w*)$/;
/** An answer that says the form was filled in wrongly. */
const WRONG_FORM = /\b(?:badRequest|notFound|unprocessableEntity)\s*\(|\b(?:BAD_REQUEST|NOT_FOUND|UNPROCESSABLE_ENTITY)\b|\bstatus\s*\(\s*4(?:00|04|22)\b/;
/** Writes a no down: `sendError(401)`, a redirect to the sign-in. The code goes on behind it, and so may the request. */
const REFUSES = /\bsendError\s*\(|\b(?:sendR|respondR|r)edirect\s*\(|\b(?:setStatus(?:Code)?|status|respond)\s*\([^;]{0,80}(?:\b40[13]\b|UNAUTHORIZED|FORBIDDEN|\bUnauthorized\b|\bForbidden\b)|\bstatus\s*=\s*[^;\n]{0,40}(?:\b40[13]\b|UNAUTHORIZED|FORBIDDEN)/;
/** Ends the request there, whatever comes after it: JAX-RS, Javalin, Ktor. */
const ENDS = /\babortWith\s*\(|\bskipRemaining(?:Handlers|Tasks)\s*\(|(?<![\w.])finish\s*\(\s*\)/;
/** Too often, too much or closed for work: not a word about who it is. */
const BUSY = /\b(?:sendError|setStatus|setStatusCode|ResponseStatusException|status|setRawStatusCode)\s*\([^;]{0,120}\b(?:4(?:05|13|29)|503|(?:SC_)?(?:TOO_MANY_REQUESTS|SERVICE_UNAVAILABLE|METHOD_NOT_ALLOWED|PAYLOAD_TOO_LARGE))\b|\b(?:TooManyRequests|RateLimit\w*)Exception\b/;
const GOES_ON = /\b\w*[cC]hain\s*\.\s*(?:doFilter|filter)\s*\(|\bproceed\s*\(|\b(?:next|handler)\s*\.\s*(?:handle|invoke|filter)\s*\(|(?<![\w.])next\s*\(\s*\w|\bsuper\s*\.\s*(?:doFilter\w*|preHandle|service)\s*\(/;
/** The name a filter has for what comes next, `chain`, `next`, `joinPoint`, wherever it stands: a RegExp, or null. */
function nextOf(w, fn) {
  if (fn.next !== undefined) return fn.next;
  // (a lambda's: the second of two, and the first of the three of Javalin's access manager)
  const name = fn.names ? fn.names[{ 2: 1, 3: 0 }[fn.names.length]] : w.params(fn).find((p) => /Chain\b|\bHandler(?:Filter)?Function\b|JoinPoint\b|\bHandler\b|->/.test(p.text))?.name;
  return (fn.next = name ? new RegExp(`(?<![\\w.])${name}\\b`, "g") : null);
}
/** What a filter does between two places with what comes next: "passes" on to it, what a method says that it is handed to, or null. */
function onward(w, at, from, to, deep) {
  const { u } = at;
  const text = u.bare.slice(from, to);
  if (GOES_ON.test(text)) return "passes";
  const name = nextOf(w, at.fn);
  for (const m of name ? text.matchAll(name) : []) {
    const then = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    if (/^\s*(?:\.\s*(?:doFilter|filter|handle|proceed|invoke)\s*)?\(/.test(then)) return "passes";
    if (/^\s*\./.test(then)) continue;
    const call = /^\s*(?:return\s+)?(?:this\s*\.\s*)?(?:(\w+)\s*\.\s*)?([a-z]\w*)\s*(?=\([^(){}]*\)\s*;?\s*$)/.exec(text);
    const fn = call && deep < 6 ? w.callee(at, call[1], call[2]) : null;
    if (!(fn?.body >= 0) || fn === at.fn || !nextOf(w, fn)) return "unknown";
    return stranger(w, handed(w, at, fn, after(u, from + call[0].length)), fn.body + 1, fn.to, "filter", deep + 1);
  }
  return null;
}
/** What a method of the project stands in when it is called with what is between the brackets at `open`. */
function handed(w, at, fn, open) {
  const inner = { ...at, u: fn.u, c: fn.c, fn, env: new Map(), trapped: false, refused: false };
  const params = w.params(fn);
  argsAt(at.u, open).forEach(([a, b], i) => params[i]?.name && inner.env.set(params[i].name, standsFor(w, at, at.u.code.slice(a, b)) ?? {}));
  return inner;
}

/**
 * What happens to a stranger, who has no session, no token and no cookie, in a check of the app's own between two places:
 * "asks" he is turned away, "throws" the same by an exception, "passes", "busy" (nobody gets in just now), "unknown",
 * "refused" (a no was written, and the code goes on behind it), or null: it goes on, and nothing was said.
 * `at`: { u, c, fn, env, q, signed, forged }: `env` what the names stand for, `q` what is asked for: { address, verb, to },
 * `to` the method it is for ({ c, fn }); `signed`: he is no stranger; `forged`: he sends the headers and cookies that are
 * asked for, with something made up in them; `pass`: what is asked for is a password, a code or a key, `right`: a right one.
 * "left": the method is left with nothing done, as for a form that was filled in wrongly. `sort`: "answer" a method that says yes or no, "filter" one that calls the next, "check" one that throws
 * or ends, "gives" one that gives back an answer or nothing, "handler" the method that does the work itself.
 */
function stranger(w, at, from, to, sort, deep = 0) {
  const { u, env } = at;
  const say = (a, b) => u.code.slice(a, Math.min(b, a + 1500)).trim();
  for (let k = after(u, from); k < to && u.bare[k] !== "}"; ) {
    if ((w.spent += 2) > MOST.steps || deep > 14) return "unknown";
    if (u.bare[k] === ";" && (k = after(u, k + 1))) continue;
    const end = Math.min(Math.max(statementEnd(u, k, to), k + 1), to);
    const word = /^(?:if|try|for|while|do|switch|when|return|throw)\b/.exec(u.bare.slice(k, k + 8))?.[0];
    // (one expression that is the whole of a method or a lambda is what it gives back)
    const head = word ?? ((/^(?:filter|answer)$/.test(sort) || u.bare[at.fn.body] === "=") && u.bare[at.fn.body] !== "{" && k === after(u, at.fn.body + 1) && u.bare[k] !== "{" && after(u, end) >= to ? "return" : undefined);
    let is = null;
    // (`setStatus(401)` alone: what is fetched after it goes out all the same)
    if (sort === "handler" && at.refused && head !== "throw" && at.works(u, k, end, true)) return "passes";
    // (a handler that wrote its no and has more to do than to finish the answer)
    if (sort === "handler" && at.refused && head !== "return" && head !== "throw" && !env.get(/^\w+/.exec(u.bare.slice(k, k + 80))?.[0])?.answer && !/^\{|^(?:\w*[rR]esp?\w*|ctx|call|context|out|\w*[wW]riter|log\w*)\s*\./i.test(say(k, end))) return "unknown";
    if (!/^(?:if|try|for|while|do|switch|when)$/.test(head) && u.bare[k] !== "{" && BUSY.test(say(k, end)) && !/->/.test(say(k, end))) is = "busy";
    else if (u.bare[k] === "{") is = stranger(w, at, k + 1, end - 1, sort, deep + 1);
    else if (head !== "if" && head !== "try" && ENDS.test(say(k, end)) && !/->|\{/.test(say(k, end))) is = "asks";
    else if (head === "if") {
      const open = after(u, k + 2);
      if (u.bare[open] !== "(" || !(u.pair[open] > open)) return "unknown";
      const then = after(u, u.pair[open] + 1);
      const mid = Math.min(statementEnd(u, then, to, 1), end);
      const other = after(u, mid);
      const cond = isTrue(w, at, say(open + 1, u.pair[open]), deep);
      const own = () => ({ ...at, env: new Map(env) });
      const a = cond === false ? null : stranger(w, cond ? at : own(), then, mid, sort, deep + 1);
      const b = cond === true || other >= end ? null : stranger(w, cond === false ? at : own(), after(u, other + 4), end, sort, deep + 1);
      // (nobody is told no by an empty answer too: `if (user == null) return;`)
      if (sort === "handler" && cond && /^\{?\s*return(?:@\w+)?(?:\s+null)?\s*;?\s*\}?$/.test(say(then, mid))) is = "asks";
      else if (cond !== null) is = cond ? a : b;
      // (who comes too often is not let in, and his first request goes the other way)
      else if (a === "busy" || b === "busy") is = a === "busy" ? b : a;
      else if (a || b) {
        const goes = (v) => !v || v === "refused";
        const rest = goes(a) || goes(b) ? (stranger(w, at, end, to, sort, deep + 1) ?? (sort === "filter" ? "asks" : "passes")) : null;
        // (told no, and what comes behind it is done all the same: whether he was the one told is not known)
        const [x, y] = [a, b].map((v) => (v === "throws" ? "asks" : v === "refused" ? (rest === "asks" ? "asks" : "unknown") : (v ?? (rest === "refused" ? "unknown" : rest === "throws" ? "asks" : rest))));
        return x === y || y === "left" ? x : x === "left" ? y : "unknown";
      }
    } else if (head === "try") {
      const body = u.bare.indexOf("{", k);
      if (body < 0 || !(u.pair[body] > body)) return "unknown";
      const caught = [];
      for (const m of u.bare.slice(u.pair[body] + 1, end).matchAll(/\bcatch\s*\([^()]{0,300}\)\s*\{/g)) {
        const at0 = u.pair[body] + 1 + m.index + m[0].length - 1;
        if (caught.length < 8 && u.pair[at0] > at0) caught.push(stranger(w, { ...at, env: new Map(env) }, at0 + 1, u.pair[at0], sort, deep + 1));
      }
      const turned = caught.length > 0 && caught.every((x) => x === "asks" || x === "throws");
      is = stranger(w, { ...at, trapped: turned }, body + 1, u.pair[body], sort, deep + 1);
      if (is === "throws" && caught.length) is = turned ? "asks" : caught.every((x) => x === caught[0]) ? caught[0] : "unknown";
      // (what stands in `finally` is done even after a `return`)
      const last = /\bfinally\s*\{/.exec(u.bare.slice(u.pair[body] + 1, end));
      const at1 = last ? u.pair[body] + last.index + last[0].length : -1;
      if (last && u.pair[at1] > at1) is = onward(w, at, at1, u.pair[at1], deep) ?? (is ?? stranger(w, at, at1 + 1, u.pair[at1], sort, deep + 1));
    } else if (head === "throw") is = "throws";
    else if (head === "return") {
      const said = say(word ? k + 6 : k, end).replace(/;$/, "").trim();
      const kept = /^@\w+\s*/.exec(said);
      const text = kept ? said.slice(kept[0].length) : said;
      // (a no at the end of a chain of calls, `.orElse(status(401))`, is for a wrong password as well as for nobody)
      const which = /^(?:handler|filter)$/.test(sort) && !/->/.test(text) ? /^([^?]{1,300}?)\s\?\s([^?]{1,600}?)\s:\s([^?]{1,600})$/.exec(text) : null;
      const picked = which ? ({ true: which[2], false: which[3] }[isTrue(w, at, which[1], deep)] ?? "") : /->|\b(?:switchIfEmpty|onError\w+|orElse\w*)\s*\(|\?:/.test(text) ? "" : text;
      const does = () => called(w, at, word ? k + 6 : k, end, sort, deep) ?? (at.refused ? "refused" : "passes");
      const v = standsFor(w, at, text);
      const lost = missing(text) !== null && standsFor(w, at, missing(text));
      if (at.forged && !/^(?:answer|filter)$/.test(sort) && v?.used) is = "throws";
      else if ((lost?.who && !has(at, lost)) || (v?.pass && !has(at, v) && (/\bauthenticate\s*\(/.test(text) || (sort === "handler" && DENIED.test(text))))) is = "throws";
      else if (sort === "handler" && at.refused && /^(?!null$|false$)[a-z]\w*$/.test(text)) is = "unknown";
      else if (sort === "handler") is = at.refused || DENIED.test(picked) || REFUSES.test(picked) || TO_SIGN_IN.test(picked) ? "asks" : /^(?:new\s+ModelAndView\s*\(\s*)?"(?:[\w-]+\/){0,4}(?:log-?in|sign-?in)(?:[-_]?(?:page|form))?(?:\.\w+)?"/i.test(picked) ? ((at.seen.page = true), "asks") : does();
      else if (sort === "gives") is = DENIED.test(text) || REFUSES.test(text) ? "asks" : at.refused ? "refused" : /^(?:null|Optional\s*\.\s*empty\s*\(\s*\)|)$/.test(text) ? "passes" : "unknown";
      else if (sort === "filter") is = (which && picked ? (GOES_ON.test(picked) || picked.search(nextOf(w, at.fn) ?? GOES_ON) >= 0 ? "passes" : null) : onward(w, at, k, end, deep)) ?? "asks";
      else if (sort === "answer") is = ({ true: "passes", false: "asks" })[isTrue(w, at, text, deep)] ?? "unknown";
      else is = REFUSES.test(text) ? "refused" : does();
      if (sort === "handler" && is === "passes") {
        if (at.right) at.seen.acted = Math.max(at.seen.acted ?? 0, at.works(u, k, end));
        else if (at.seen.sure ? !at.works(u, k, end) : WRONG_FORM.test(picked) && !at.works(u, k, end, true)) is = "left";
      }
    } else if (head === "for") {
      const open = after(u, k + 3);
      const each = /^\s*(?:(?:final\s+)?[\w.<>,?[\] ]{1,80}?\s(\w+)\s*:(?!:)|(\w+)\s+in\b)\s*/.exec(u.bare.slice(open + 1, Math.max(open + 1, u.pair[open])));
      const over = each ? say(open + 1 + each[0].length, u.pair[open]) : "";
      if (each && !standsFor(w, at, over)?.who) {
        const list = w.values(at, open + 1 + each[0].length, u.pair[open]);
        const inner = stranger(w, { ...at, env: new Map(env).set(each[1] ?? each[2], { texts: list }) }, u.pair[open] + 1, end, sort, deep + 1);
        // (one round that leaves the method leaves it; whether it is reached was told by `texts`)
        is = inner && list.some((x) => !HOLE.test(x.text)) ? inner : inner ? "unknown" : null;
      } else if (!each && stranger(w, { ...at, env: new Map(env) }, u.pair[open] + 1, end, sort, deep + 1)) is = "unknown";
    } else if (head) is = REFUSES.test(say(k, end)) || (sort === "filter" && onward(w, at, k, end, deep)) || /\b(?:return|throw)\b/.test(say(k, end)) ? "unknown" : null;
    else {
      const text = say(k, end).replace(/;$/, "");
      const set = /^(?:(?:final\s+)?(?:val|var|[\w.<>,?[\]]{1,80})\s+)?(\w+)\s*(?::\s*[\w.<>?]{1,80}\s*)?=(?!=)\s*([\s\S]*)$/.exec(text);
      const value = standsFor(w, at, set ? set[2] : text);
      const none = value?.who && !has(at, value);
      const goes = sort === "filter" ? onward(w, at, k, end, deep) : null;
      if (goes) is = goes;
      else if (value?.used && at.forged) is = "throws";
      else if (value?.who && !none && /\?:/.test(text)) is = null;
      else if (none && sort === "handler" && (/\?:\s*return(?:@\w+)?\s*$/.test(text) || (/\?:\s*return\b/.test(text) && (DENIED.test(text) || REFUSES.test(text) || TO_SIGN_IN.test(text.slice(text.search(/\?:\s*return\b/)).replace(/^\?:\s*return(?:@\w+)?\s*/, "")))))) is = "asks";
      // (`headers["X-Signature"] ?: return@post call.respond(Unauthorized)`: only where nothing is there)
      else if (REFUSES.test(text.replace(/\?:\s*return\b[\s\S]*$/, "")) && !/->|\{/.test(text)) is = "refused";
      // Kotlin's `?: return`, Java's `.orElseThrow()`: what is missing there is what he should have shown
      else if (none && sort === "filter" && /\?:\s*return\b/.test(text)) is = "asks";
      else if (none && /\?:\s*(?:throw\b|return\s+false\b|run\s*\{[\s\S]{0,300}(?:sendError|40[13]|UNAUTHORIZED|Unauthorized|Forbidden))|\.\s*orElseThrow\s*\(/.test(text) && missing(text) !== null && ((v) => v?.who && !has(at, v))(standsFor(w, at, missing(text).replace(/^\s*(?:(?:final\s+)?(?:val|var|[\w.<>,?[\]]{1,80})\s+)?\w+\s*(?::\s*[\w.<>?]{1,80}\s*)?=(?!=)/, "")))) is = "throws";
      else if (none && value.pass && /\b(?:authenticate|constructEvent\w*)\s*\(/.test(text)) is = "throws";
      else if (none && at.trapped && /\b\w*(?:verif|pars|decod|valid|authenticat)\w*\s*\(|\.\s*(?:substring|split|replace|getValue)\s*\(/i.test(set ? set[2] : text)) is = "throws";
      else is = called(w, at, k, end, sort, deep);
      // (a check that comes after the work is none)
      if (sort === "handler" && at.signed && at.works(u, k, end, true)) at.seen.worked = true;
      const did = sort === "handler" && !is ? at.works(u, k, end) : 0;
      if (did) at.seen.acted = Math.max(at.seen.acted ?? 0, did);
      if (did && !(at.right && did === 1)) return "passes";
      // (`boolean ok = token == null || good(token)` is a question, and is asked where `ok` is)
      const question = set && /[=!]=|&&|\|\||^!|\.\s*(?:startsWith|endsWith|contains|match\w*|anyMatch|noneMatch|any|none|equals\w*)\s*[({]/.test(set[2]) && !/\?(?![.:])|\?:/.test(set[2]);
      if (set && !is) env.set(set[1], question || !value ? { text: set[2] } : value);
      if (value?.who && !at.by) at.shown ??= text;
    }
    // (a no that was only written down stops nobody: what comes next is done for him too)
    if (is === "refused" && head !== "return") (at.refused = true), (is = null);
    if (is) return is;
    k = after(u, end);
  }
  return at.refused ? "refused" : null;
}
/** What a statement calls of the project, where that is a check of its own: "asks", "throws", "refused", or null. */
function called(w, at, from, to, sort, deep) {
  const { u } = at;
  if (deep > 5) return null;
  if (/\bStpUtil\s*\.\s*check(?:Login|Role\w*|Permission\w*)\s*\(|\bgetSubject\s*\(\s*\)\s*\.\s*check(?:Role|Permission)s?\s*\(/.test(u.bare.slice(from, Math.min(to, from + 400)))) return at.signed ? null : "throws";
  for (const m of u.bare.slice(from, Math.min(to, from + 600)).matchAll(/(?<![\w.])(?:this\s*\.\s*)?(?:(\w+)\s*\.\s*)?([a-z]\w*)\s*(?=\()/g)) {
    const open = after(u, from + m.index + m[0].length);
    if (!(u.pair[open] > open)) continue;
    const fn = w.callee(at, m[1], m[2]);
    if (!fn || fn.body < 0 || fn === at.fn || u.bare[open] !== "(" || !w.refuses(fn)) continue;
    const is = stranger(w, handed(w, at, fn, open), fn.body + 1, fn.to, "check", deep + 1);
    if (is === "unknown" && at.forged) return is;
    if (is !== "throws" && is !== "asks" && is !== "refused") continue;
    // (`rows.forEach(r -> check(q))`, `fast || check(q)`: it may never be called, or its no is caught there)
    if (/->|\{|&&|\|\||\?:|\s\?\s/.test(u.bare.slice(from, from + m.index))) return "unknown";
    return (at.shown ??= `${m[2]}()`), is;
  }
  return null;
}
/** Which address a text asks for: "part" without its beginning (JAX-RS), "whole" with the name the app stands under before it. */
const pathIn = (w, t) => (PART.test(t) ? "part" : w.under && /\brequestUR[IL]\b|\bgetRequestUR[IL]\b/.test(t) ? "whole" : true);
/** What an expression is to a stranger: { who } nothing (`sent`: unless he writes it there himself, `name`: and it only says who he is, `used`: it is made of that by something that may look whether it is true), { somebody }, { path }, { verb }, { note } an annotation, { texts }, { text } not told yet, or null. */
function standsFor(w, at, text) {
  const t = text.trim().replace(/^\(\s*[A-Z][\w.<>]*\s*\)\s*/, "").replace(/!!$/, "");
  const name = /^\w+$/.test(t) ? at.env.get(t) : null;
  if (name) return name;
  if (/^"[^"]*"$/.test(t)) return { texts: [{ text: t.slice(1, -1) }] };
  const looks = LOOKED.test(t) ? [...t.matchAll(new RegExp(LOOKED.source, "g"))].map((m) => ({ note: m[1], on: lookedOn(w, at, t, m) })) : [];
  if (looks.length) return { note: looks[0].note, on: looks.every((x) => x.on === looks[0].on) ? looks[0].on : null };
  if (SOMEBODY.test(t) && !/\bgetUserPrincipal\b/.test(t)) return { somebody: true };
  if (told(w, at, t)) return { who: true, pass: true };
  if (SHOWS.test(t)) {
    if (ANYBODY.test(t)) return null;
    const mine = SENT.test(SHOWS.exec(t)[0]);
    const name = mine && A_NAME.test(t);
    return { who: true, name, sent: mine && (name || plain(t)), used: mine && !name && !plain(t) };
  }
  if (/^(?!handler)(?:\w+\s*\.\s*){0,3}(?:getMethod\s*\(\s*\)|(?:httpM|m)ethod(?:\s*\(\s*\))?)(?:\s*\.\s*(?:name|toString)\s*\(\s*\))?$|\bgetMethodValue\s*\(/.test(t) && !/handler/i.test(t)) return { verb: true };
  if (PATHS.test(t)) return { path: pathIn(w, t) };
  if (/\b(?:routeRoles|permittedRoles)\s*\(\s*\)/.test(t)) return { roles: at.q.roles ?? [] };
  let out = null;
  for (const m of t.slice(0, 600).replace(/"[^"]*"/g, '""').matchAll(/(?<![\w.])([a-z]\w*)\b/g)) {
    const v = at.env.get(m[1]);
    if (v?.who) return { who: true, pass: v.pass, name: v.name, sent: v.sent && (v.name || plain(t)), used: v.used || (v.sent && !v.name && !plain(t)) };
    if (v?.somebody || v?.path) out ??= v.path ? { path: v.path } : { somebody: true };
    if (v?.session && /\.\s*getAttribute\s*\(/.test(t)) return ANYBODY.test(t) ? null : { who: true };
  }
  return out;
}
/** Whether a condition holds for a stranger who asks for `at.q`: true, false, or null when that cannot be told. */
function isTrue(w, at, text, deep = 0) {
  const { q } = at;
  const texts = (t) => {
    const v = standsFor(w, at, t);
    if (v?.texts) return v.texts;
    const lits = [...t.matchAll(/"([^"\n]{0,300})"/g)].map((m) => ({ text: m[1] }));
    if (/^(?:(?:Arrays|List|Set)\s*\.\s*\w+|listOf|setOf|arrayOf)?\s*\(?\s*"/.test(t) && lits.length) return lits;
    const names = /^(?:(?:Arrays\s*\.\s*(?:asList|stream)|Stream\s*\.\s*of)\s*\(\s*)?([\w.]+?)\s*\)?(?:\s*\.\s*stream\s*\(\s*\))?$/.exec(t)?.[1];
    return names ? w.valueOf(at, names.split(".")) : null;
  };
  w.spent += 3;
  /** One test of the address against texts, any of which will do. */
  const some = (list, how, of) => {
    const path = q.address;
    if (!list?.length || HOLE.test(path)) return null;
    if (of?.path === "whole" && !/^(?:contains|endsWith)$/.test(how)) return null;
    if (of?.path === "part") return list.some((x) => HOLE.test(x.text)) ? null : list.some((x) => `${path}/`.includes(`/${x.text.replace(/^\/|\/$/g, "")}${how === "startsWith" ? "" : "/"}`));
    const is = list.map((x) => (x.not || HOLE.test(x.text) ? null : how === "startsWith" ? path.startsWith(x.text) : how === "endsWith" ? path.endsWith(x.text) : how === "contains" ? path.includes(x.text) : /^match/.test(how) ? fit(x.text, path) === 2 : path === x.text));
    return is.includes(true) ? true : is.includes(null) ? null : false;
  };
  return holds(text, (t) => {
    if (t === "true" || t === "false") return t === "true";
    const turned = /^null\s*(==|!=)=?\s*([\s\S]+)$/.exec(t);
    let m = turned ? [t, turned[2], turned[1]] : /^([\s\S]+?)\s*(==|!=)=?\s*null$/.exec(t);
    if (m) {
      const v = standsFor(w, at, m[1]);
      const none = v?.who ? !has(at, v) : v?.note ? !annotated(w, q.to, v.note, v.on) : v?.somebody ? false : null;
      return none === null ? null : (m[2] === "==") === none;
    }
    m = /^([\s\S]+?)\s+(?:instanceof|is)\s+([\w.]+)(?:\s+\w+)?$/.exec(t);
    if (m) return /HandlerMethod$/.test(m[2]) ? true : /ResourceHttpRequestHandler$/.test(m[2]) ? false : /Anonymous/.test(m[2]) ? (standsFor(w, at, m[1])?.somebody ? !at.signed : null) : standsFor(w, at, m[1])?.who || standsFor(w, at, m[1])?.somebody ? has(at, standsFor(w, at, m[1])) : null;
    m = /^([\s\S]+?)\s*(==|!=)=?\s*([\s\S]+)$/.exec(t);
    const equal = m ? null : /^([\s\S]+?)\s*\.\s*equals(?:IgnoreCase)?\s*\(\s*([\s\S]+)\)$/.exec(t);
    const same = m ?? (equal && [t, equal[1], "==", equal[2]]);
    if (same) {
      const [a, b] = [standsFor(w, at, same[1]), standsFor(w, at, same[3])];
      const verb = /\b(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|TRACE)\b/i.exec(a?.verb ? same[3] : same[1])?.[1].toUpperCase();
      let is = null;
      if (/anonymousUser/.test(t)) is = !at.signed;
      else if ((a?.verb || b?.verb) && verb) is = /^(?:OPTIONS|HEAD|TRACE)$/.test(verb) ? false : q.verb ? q.verb === verb : null;
      else if (a?.path || b?.path) is = some(texts(a?.path ? same[3] : same[1]), "equals", a?.path ? a : b);
      else if ((a?.who && !has(at, a)) || (b?.who && !has(at, b))) is = false;
      else if ((a?.sent || b?.sent) && at.forged && texts(a?.sent ? same[3] : same[1])?.every((x) => A_WORD.test(x.text))) is = true;
      else if (told(w, at, t)) is = !!at.right;
      return is === null ? null : (same[2] === "==") === is;
    }
    if (at.pass && standsFor(w, at, t)?.pass) return !!at.right !== /\bnone(?:Match)?\s*[({]|\bis(?:Empty|Null)\s*(?:\(\s*\))?$/.test(t);
    // `path.startsWith("/public")`, `OPEN.contains(path)`, `matcher.match("/x/**", path)`, `OPEN.stream().anyMatch(path::startsWith)`
    m = /^([\s\S]+?)\s*\.\s*(startsWith|endsWith|contains|matches)\s*\(\s*([\s\S]+)\)$/.exec(t);
    const [of, sent] = m ? [standsFor(w, at, m[1]), standsFor(w, at, m[3])] : [];
    if (of?.roles) return m[2] === "contains" ? of.roles.includes(/\w+$/.exec(m[3])?.[0]) : null;
    if (of?.path && m[2] !== "matches") return some(texts(m[3]), m[2], of);
    // (`header.startsWith("Bearer ")`: anybody can write that)
    if (of?.sent && at.forged && has(at, of)) return texts(m[3]) && !standsFor(w, at, m[3])?.who ? true : null;
    if (m?.[2] === "contains" && sent?.path) return some(texts(m[1]), "equals", sent);
    m = /^([\s\S]+?)\s+(!?)in\s+(\w+)$/.exec(t);
    if (m && standsFor(w, at, m[1])?.path) return ((is) => (is === null ? null : !m[2] === is))(some(texts(m[3]), "equals", standsFor(w, at, m[1])));
    m = /^\w+\s*\.\s*match\s*\(\s*([\s\S]+?)\s*,\s*([\s\S]+)\)$/.exec(t);
    if (m && standsFor(w, at, m[2])?.path) return some(texts(m[1]), "match", standsFor(w, at, m[2]));
    m = /^([\s\S]+?)\s*\.\s*(anyMatch|noneMatch|any|none)\s*[({]([\s\S]+)[)}]$/.exec(t);
    if (m) {
      const how = /\b(startsWith|endsWith|contains|match|equals)\b/.exec(m[3])?.[1];
      const path = standsFor(w, at, m[3].replace(/::[\s\S]*$/, "").replace(/^\s*\w+\s*->/, ""))?.path ?? (PATHS.test(m[3]) ? pathIn(w, m[3]) : null);
      const is = how && path ? some(texts(m[1]), how, { path }) : null;
      return is === null ? null : /^none/.test(m[2]) ? !is : is;
    }
    // (Quarkus: `identity.isAnonymous()`)
    const nobody = /^(?:this\s*\.\s*)?(\w+)\s*\.\s*isAnonymous(?:\s*\(\s*\))?$/.exec(t);
    if (nobody && w.typeOf(at, nobody[1]) === "SecurityIdentity") return !at.signed;
    const v = standsFor(w, at, t);
    if (v?.note) return annotated(w, q.to, v.note, v.on);
    const roles = /^([\s\S]+?)\s*\.\s*isEmpty\s*\(\s*\)$/.exec(t);
    if (roles && standsFor(w, at, roles[1])?.roles) return !standsFor(w, at, roles[1]).roles.length;
    if (v?.somebody) return /\.\s*isAuthenticated\s*\(\s*\)$|\.\s*isAuthenticated$/.test(t) ? true : null;
    const call = /(?:^|[.\s(!])(\w+)\s*(?:\([^()]*(?:\([^()]*\)[^()]*)*\))?$/.exec(t)?.[1] ?? "";
    if (v?.who) return has(at, v) !== (/^(?:is)?(?:Null|Empty|Blank|New|Expired|Anonymous|Missing|Absent)\w*$|^(?:is|has)?(?:In|Un|Not?)(?=[A-Z]|valid)\w*$/i.test(call) && !/^(?:is|has)?Not(?:Empty|Blank|Null)|^interceptor/i.test(call) && !/^(?:is)?in(?:clud|dex)/i.test(call));
    if (v?.text !== undefined && v.text !== t && deep < 4) return isTrue(w, at, v.text, deep + 1);
    // a question to the project itself: `isPublic(request)`, `auth.isLoggedIn(request)`
    m = /^(?:this\s*\.\s*)?(?:(\w+)\s*\.\s*)?([a-z]\w*)\s*\(([\s\S]*)\)$/.exec(t);
    const fn = m ? w.callee(at, m[1], m[2]) : null;
    if (!fn || fn.body < 0 || deep > 4) return null;
    const inner = { ...at, u: fn.u, c: fn.c, fn, env: new Map(), trapped: false, refused: false };
    const args = m[3].split(/,(?![^()]*\))/);
    w.params(fn).forEach((p, i) => p.name && inner.env.set(p.name, standsFor(w, at, args[i] ?? "") ?? {}));
    if (fn.u.bare[fn.body] === "=") return isTrue(w, inner, fn.u.code.slice(fn.body + 1, fn.to), deep + 1);
    return { passes: true, asks: false, throws: false }[stranger(w, inner, fn.body + 1, fn.to, "answer", deep + 6)] ?? null;
  });
}
/** Where a check looks for an annotation: "class", "method", or null where that cannot be told. `m`: what LOOKED found in the text. */
function lookedOn(w, at, text, m) {
  const near = text.slice(Math.max(0, m.index - 120), m.index + m[0].length);
  if (/\b(?:get)?(?:[bB]eanType|[dD]eclaringClass|[rR]esourceClass|[tT]argetClass|Class|JavaClass)\b\s*(?:\(|\.)|\b(?:javaClass|clazz|klass|beanType)\b/.test(near)) return "class";
  if (/MethodAnnotation\b|\b(?:getMethod|getResourceMethod|resourceMethod|method)\b/.test(near)) return "method";
  return { Method: "method", Class: "class" }[w.typeOf(at, /(\w+)\s*\.\s*$/.exec(near.slice(0, near.length - m[0].length))?.[1] ?? "-")] ?? null;
}
/** Whether the method a check is asked about, or its class, has an annotation of that name; `on`: only the one of them. */
const annotated = (w, to, name, on = null) => !!to && [...(on === "class" ? [] : w.notesOn(to.fn)), ...(on === "method" ? [] : w.notesOf(to.c))].some((a) => a.name === name);
/** Whether a pattern of AspectJ's, "app.admin..*Controller", is for a class: true, false, or null where that cannot be told. */
function ofType(w, pattern, c) {
  const p = pattern.trim();
  if (p === "*" || p === "*..*") return true;
  if (p.endsWith("+")) return w.line(c).some((x) => ofType(w, p.slice(0, -1), x)) || null;
  const last = /[^.]*$/.exec(p)[0] || "*";
  if (!partFits(last, c.name)) return false;
  // (a name without its package is one the file of the check takes in)
  if (!p.includes(".") || !w.pack(c.u) || c.outer) return null;
  return fit(`/${p.replace(/\.$/, ".*").replace(/\.\./g, "/**/").replace(/\./g, "/")}`, `/${w.pack(c.u).replace(/\./g, "/")}/${c.name}`) === 2;
}
/** Whether a pointcut is for a method: "execution(* app.admin..*(..)) && !@annotation(Open)": true, false, or null. `at`: where it is written. */
function cuts(w, at, text, to, deep = 0) {
  return holds(text, (t) => {
    const [, kind, inside] = /^(@?[\w.]+)\s*\(([\s\S]*)\)$/.exec(t) ?? [];
    if (!kind || deep > 6) return null;
    const last = /@?\s*(?:[\w.]*\.)?(\w+)(?:\s+\*)?\s*$/.exec(inside)?.[1] ?? "";
    if (/^@(?:annotation|within|target)$/.test(kind) || (kind === "within" && /^\s*\(?@/.test(inside))) {
      const name = /^[A-Z]/.test(last) ? last : w.typeOf(at, last || "-");
      return name ? annotated(w, to, name, kind === "@annotation" ? "method" : "class") : null;
    }
    if (kind === "within") return ofType(w, inside, to.c);
    if (kind === "execution") {
      const m = /^\s*(?:@(?:[\w.]*\.)?(\w+)\s+)?(?:public\s+)?([\w.*<>[\]?]+)\s+(?:([\w.*]+\+?)\.)?([\w*]+)\s*\(\s*([^()]*?)\s*\)/.exec(inside);
      if (!m) return null;
      // (`app..*(..)`: every method of every class below app)
      const is = [!m[1] || annotated(w, to, m[1], "method"), !m[3] || ofType(w, m[3], to.c), partFits(m[4], to.fn.name), m[2] === "*" || null, m[5] === ".." || (m[5] ? null : !to.fn.params.trim())];
      return is.includes(false) ? false : is.includes(null) ? null : true;
    }
    const of = /^(?:[\w.]*?(\w+)\.)?(\w+)$/.exec(kind);
    const c = of && !kind.startsWith("@") ? (of[1] ? w.named(of[1], at.u) : at.c) : null;
    const fn = c && w.method(c, of[2]);
    const note = fn && w.notesOn(fn).find((a) => a.name === "Pointcut");
    return note ? cuts(w, { u: fn.u, c: fn.c, fn }, cutOf(w, note, fn), to, deep + 1) : null;
  });
}
/** The pointcut an annotation is written with. */
const cutOf = (w, a, fn) => ["", "value", "pointcut"].flatMap((k) => given(a).get(k) ?? []).slice(0, 1).map((r) => w.values({ u: a.u, c: fn.c, fn }, ...r)[0].text)[0] ?? "";
/** For which methods a `@ControllerAdvice` is: a question to ask of { c, fn }, or null where it is for all. */
function advised(w, a) {
  const args = given(a);
  if (!args.size) return null;
  const types = (keys) => keys.flatMap((k) => args.get(k) ?? []).flatMap((r) => [...a.u.bare.slice(...r).matchAll(/(\w+)\s*(?:\.|::)\s*class\b/g)].map((m) => m[1]));
  const packs = ["", "value", "basePackages"].flatMap((k) => args.get(k) ?? []).flatMap((r) => w.values({ u: a.u, c: null }, ...r)).map((x) => x.text);
  packs.push(...types(["basePackageClasses"]).map((n) => (w.named(n, a.u) ? w.pack(w.named(n, a.u).u) : hole(n))));
  const [notes, up] = [types(["annotations"]), types(["assignableTypes"])];
  return (to) => {
    const mine = w.pack(to.c.u);
    if (packs.some((p) => p && mine && `${mine}.`.startsWith(`${p}.`)) || notes.some((n) => annotated(w, to, n, "class")) || w.line(to.c).some((x) => up.includes(x.name))) return true;
    return packs.length && (!mine || packs.some((p) => HOLE.test(p))) ? null : false;
  };
}

/**
 * The checks of the app's own that stand before its methods: interceptors, filters, aspects and what fills in a
 * parameter: [{ u, part, name, c, fn, sort, on, off, meant, note, chain, home, why, param, skip }]. `on`: the addresses,
 * null for all; `meant`: says of { c, fn } whether it is for that method; `note`: the annotation it goes by; `chain`: the
 * chain of Spring Security it is a part of; `home`: the class that must be in force for it; `why`: why it may not be there.
 */
const checkOf = (fn, sort, more) => ({ u: fn.u, name: "", c: fn.c, fn, sort, on: null, off: [], meant: null, note: null, param: null, skip: null, ...more });
/** Whether what stands at a place is only done sometimes: under an `if`, or (`early`) behind a statement with a `return`. */
const hangs = (u, from, to, place, early = true) => [...u.bare.slice(from, place).matchAll(early ? /\b(?:if|when|switch|return)\b/g : /\b(?:if|when|switch)\b/g)].slice(0, 100).some((m) => statementEnd(u, from + m.index, to) > place !== (m[0] === "return"));
/** Whether a class or a method of a configuration counts whatever is switched on. */
const always = (w, u, notes) => !conditions(w, u, notes).some((x) => !x.holds || x.holds(new Set()) !== true);
/** The addresses of a servlet's own patterns: only `/x/*` is all below /x, `/x/**` is that text alone, which nobody asks for. */
const servlet = (items) => items.filter((x) => HOLE.test(x.text) || !/[*?{]/.test(x.text.replace(/\/\*$/, ""))).map((x) => ({ ...x, text: x.text.replace(/\/\*$/, "/**") }));
function guardsOf(w, chains) {
  const out = [];
  // (what is past the most of them is said to be there, and not what it does)
  const add = (c, fn, sort, more) => fn?.body >= 0 && out.length < 300 && out.push(checkOf(fn, sort, { u: c.u, part: w.partOf(c.u), name: c.name, ...more, ...(out.length === 299 ? { why: "there are more checks of the app's own than are read" } : {}) }));
  const scans = w.units.some((u) => /@ServletComponentScan\b/.test(u.bare)) || !w.units.some((u) => /@SpringBootApplication\b/.test(u.bare));
  for (const c of w.classes) {
    if (c.type || c.note || w.spent > MOST.steps || out.length >= 300 || !always(w, c.u, w.notesOf(c))) continue;
    const ups = w.line(c).flatMap((x) => x.ups ?? []);
    const notes = w.notesOf(c);
    if (/\baddInterceptor\s*\(/.test(c.u.bare.slice(c.from, c.to))) {
      const fn = w.methods(c).find((f) => f.name === "addInterceptors" && f.body >= 0);
      for (const m of fn ? fn.u.bare.slice(fn.body, fn.to).matchAll(/\baddInterceptor\s*\(/g) : []) {
        const at = { u: fn.u, c, fn };
        const open = fn.body + m.index + m[0].length - 1;
        const type = fn.u.pair[open] > open ? typeIn(w, at, open + 1, fn.u.pair[open]) : null;
        const ready = /\bSa(?:Route)?Interceptor\b[^;]{0,200}\bcheckLogin\b/.test(fn.u.bare.slice(open, Math.max(open, fn.u.pair[open])));
        if (!type && !ready) continue;
        const rule = { u: c.u, home: c, on: null, off: [], vague: hangs(fn.u, fn.body, fn.to, open) };
        for (const l of linksAfter(fn.u, open)) {
          if (l.name === "addPathPatterns") rule.on = [...(rule.on ?? []), ...w.matched(at, argsAt(fn.u, l.open))];
          if (l.name === "excludePathPatterns") rule.off.push(...w.matched(at, argsAt(fn.u, l.open)));
        }
        if (ready) add(c, fn, "ready", rule);
        else add(type, w.method(type, "preHandle"), "answer", rule);
      }
    }
    if (ups.some((n) => /^(?:Filter|OncePerRequestFilter|GenericFilterBean|GenericFilter|HttpFilter|WebFilter)$/.test(n))) {
      const fn = ["doFilterInternal", "doFilter", "filter"].map((n) => w.method(c, n)).find((f) => f?.body >= 0);
      for (const place of filtered(w, c, notes, scans, chains)) add(c, fn, "filter", { ...place, skip: w.method(c, "shouldNotFilter") });
    }
    if (ups.includes("ContainerRequestFilter")) {
      const bound = notes.find((a) => w.own.has(a.name))?.name ?? null;
      // (`register(AuthFilter.class)`, or a DynamicFeature that does so for the methods with an annotation)
      const put = new RegExp(`\\bregister\\s*\\(\\s*(?:new\\s+)?${c.name}\\b`);
      const by = bound || notes.some((a) => a.name === "Provider") ? null : w.classes.find((k) => w.naming(c.name).includes(k.u) && put.test(k.u.bare.slice(k.from, k.to)));
      const vague = !!by && hangs(by.u, by.from, by.to, by.from + by.u.bare.slice(by.from, by.to).search(put), false);
      const why = listed(w, by?.ups.includes("DynamicFeature") ? by : c);
      const feature = by?.ups.includes("DynamicFeature") ? by.u.code.slice(by.from, by.to) : "";
      const look = LOOKED.exec(feature);
      const only = look?.[1];
      const on = look && lookedOn(w, { u: by.u, c: by }, feature, look);
      // (`if (!method.isAnnotationPresent(Free.class))`: before all but those)
      const not = !!look && /!\s*[\w.]*(?:\([^()]*\)[\w.]*){0,3}$/.test(feature.slice(Math.max(0, look.index - 120), look.index)) !== /^[^{};]{0,80}\)\s*==\s*null/.test(feature.slice(look.index + look[0].length, look.index + look[0].length + 100));
      if (bound || notes.some((a) => a.name === "Provider") || (by && (only || !by.ups.includes("DynamicFeature")))) add(c, w.method(c, "filter"), "check", { why, vague: only && !bound ? /&&|\|\|/.test(feature) : vague, note: bound ?? (not ? null : only), meant: bound ? (to) => annotated(w, to, bound) : only ? (to) => annotated(w, to, only, on) !== not : null });
    }
    // Micronaut's and Quarkus's own: `@Filter("/**") implements HttpServerFilter`, `@ServerFilter` with `@RequestFilter`, `@ServerRequestFilter`
    const put = notes.find((a) => /^(?:Server)?Filter$/.test(a.name));
    const over = () => (put.open < 0 ? null : ((l) => (l.length ? w.matched({ u: put.u, c }, l) : null))([...(given(put).get("") ?? []), ...(given(put).get("value") ?? []), ...(given(put).get("patterns") ?? [])]));
    if (put && ups.some((n) => /HttpServerFilter$/.test(n))) add(c, ["doFilterOnce", "doFilter"].map((n) => w.method(c, n)).find((f) => f?.body >= 0), "filter", { on: over() });
    if (ASKS_FIRST(c.u)) for (const fn of w.methods(c)) if (w.notesOn(fn).some((a) => a.name === "ServerRequestFilter" || (put && a.name === "RequestFilter"))) add(c, fn, "gives", { on: put ? over() : null });
    if (notes.some((a) => a.name === "Aspect")) for (const fn of w.methods(c)) {
      const a = w.notesOn(fn).find((x) => /^(?:Before|Around)$/.test(x.name));
      if (!a) continue;
      const at = { u: fn.u, c, fn };
      const it = /^\s*@annotation\s*\(\s*(?:[\w.]*\.)?(\w+)\s*\)\s*$/.exec(cutOf(w, a, fn))?.[1];
      add(c, fn, a.name === "Around" ? "filter" : "check", { home: c, note: it && (/^[A-Z]/.test(it) ? it : w.typeOf(at, it)), meant: (to) => cuts(w, at, cutOf(w, a, fn), to) });
    }
    // (`@ModelAttribute void check(...)`: run before every method of its controller, or of all it is an advice for)
    const all = notes.find((a) => /^(?:Rest)?ControllerAdvice$/.test(a.name));
    if (MODELS(c.u)) for (const fn of w.methods(c)) if (w.notesOn(fn).some((a) => a.name === "ModelAttribute")) add(c, fn, "check", { quiet: true, home: all ? c : null, meant: all ? advised(w, all) : (to) => w.line(to.c).includes(c) });
    if (ups.includes("HandlerMethodArgumentResolver")) {
      const text = w.method(c, "supportsParameter")?.text ?? "";
      const note = /hasParameterAnnotation\s*\(\s*(\w+)\s*(?:\.|::)\s*class/.exec(text)?.[1];
      const type = /\b(\w+)\s*(?:\.|::)\s*class(?:\.java)?\s*(?:\.\s*(?:isAssignableFrom|equals)|\)|;|\n)/.exec(text)?.[1];
      if (note || type) add(c, w.method(c, "resolveArgument"), "check", { param: note ? new RegExp(`@${note}\\b`) : new RegExp(`(?<![\\w@])${type}\\b`) });
    }
  }
  return out;
}
/** The calls that go on after the bracket at `open`: [{ name, open }]. */
function linksAfter(u, open) {
  const out = [];
  for (let k = u.pair[open] + 1; out.length < 40; ) {
    const m = /^\s*\.\s*(\w+)\s*(?=\()/.exec(u.bare.slice(k, k + 200));
    const o = m ? after(u, k + m[0].length) : -1;
    if (o < 0 || !(u.pair[o] > o)) break;
    out.push({ name: m[1], open: o });
    k = u.pair[o] + 1;
  }
  return out;
}
/** The class of the object an expression gives: `new LoginCheck(users)`, a field, a method of the configuration that makes it. */
function typeIn(w, at, from, to) {
  const last = linksOf(at.u, from, to)?.at(-1);
  if (!last) return null;
  const made = last.open >= 0 ? w.method(at.c, last.name) : null;
  return w.named(last.name, at.u) ?? w.named((made ? /\bnew\s+([A-Z]\w*)/.exec(made.text)?.[1] : w.typeOf(at, last.name)) ?? "", at.u) ?? null;
}
const MODELS = inFile(/@ModelAttribute\b/);
const ASKS_FIRST = inFile(/@(?:ServerRequestFilter|RequestFilter)\b/);
const LISTS_ALL = inFile(/\bResourceConfig\b|\bjersey\s*\(\s*\)|\b(?:getClasses|getSingletons)\s*\(/);
/** Why a filter of JAX-RS may not be there: the app names what it takes in, class by class or by package, and this one is not among it. */
function listed(w, c) {
  const all = w.units.filter((u) => LISTS_ALL(u) && /\bResourceConfig\b|\bApplication\b|\bjersey\s*\(/.test(u.bare) && w.together(w.partOf(c.u), u.file));
  if (!all.length || all.some((u) => w.naming(c.name).includes(u) && u !== c.u)) return null;
  const packs = all.flatMap((u) => [...u.bare.matchAll(/\bpackages\s*\(|\bPROVIDER_PACKAGES\s*,/g)].flatMap((m) => {
    const open = m[0].endsWith("(") ? m.index + m[0].length - 1 : u.bare.lastIndexOf("(", m.index);
    // (`packages(Main.class.getPackage().getName())`: its own)
    return argsAt(u, open).slice(m[0].endsWith("(") ? 0 : 1).flatMap(([a, b]) => (/getPackage/.test(u.bare.slice(a, b)) ? [w.pack(u)] : w.values({ u, c: null }, a, b).flatMap((x) => x.text.split(/[;,\s]+/))));
  }));
  const mine = w.pack(c.u);
  return packs.some((p) => !mine || `${mine}.`.startsWith(`${p}.`)) ? null : `${c.u.file} is a filter that nothing was seen to register`;
}
/**
 * The places a filter is put at: [{ on, vague, chain, home, boot }], `on` a list of addresses or null for all, `vague` only
 * sometimes, `boot` by Spring Boot, which puts every filter it makes before the whole app that nobody registers.
 */
function filtered(w, c, notes, scans, chains) {
  const out = [];
  const web = notes.find((a) => a.name === "WebFilter");
  if (web && scans) {
    const args = given(web);
    const all = ["", "value", "urlPatterns"].flatMap((k) => args.get(k) ?? []);
    return [all.length ? { on: servlet(w.matched({ u: web.u, c }, all)) } : { why: `${c.u.file} stands before the servlets it names, and which ways in are theirs was not read` }];
  }
  let kept = false;
  let made = notes.some((a) => /^(?:Component|Service|Named|Provider|ApplicationScoped|Singleton)$/.test(a.name)) ? c : null;
  const near = new Set(w.naming(c.name));
  for (const k of w.classes) {
    if (!near.has(k.u) || k === c) continue;
    for (const fn of w.methods(k)) {
      const text = fn.u.bare.slice(fn.from, fn.to);
      if ((w.spent += text.length >> 8) > MOST.steps) return [{ why: "there is more code than is read" }];
      if (fn.body < 0 || !new RegExp(`\\b${c.name}\\b`).test(text)) continue;
      const vague = !always(w, k.u, [...w.notesOf(k), ...w.notesOn(fn)]);
      const bean = w.notesOn(fn).some((a) => a.name === "Bean");
      const add = /\baddFilter\w*\s*\(/.exec(text);
      if (/\bFilterRegistrationBean\b/.test(text)) {
        if (!bean) continue;
        const enabled = /\b(?:setEnabled\s*\(|isEnabled\s*=)\s*(\w+)/.exec(text)?.[1] ?? "true";
        const m = [...text.matchAll(/\b(?:addUrlPatterns|setUrlPatterns)\s*\(|\burlPatterns\s*=(?!=)/g)].map((x) => fn.from + x.index + x[0].length);
        kept = true;
        if (enabled !== "false") out.push({ home: k, vague: vague || enabled !== "true", on: m.length ? servlet(m.flatMap((i) => w.matched({ u: fn.u, c: k, fn }, fn.u.bare[i - 1] === "(" ? argsAt(fn.u, i - 1) : [[i, valueEnd(fn.u, i, fn.to)]]))) : null });
      } else if (add) {
        const chain = chains.find((x) => x.u === fn.u && x.at === fn.open) ?? null;
        out.push({ home: k, chain, vague: vague || !chain || hangs(fn.u, fn.body, fn.to, fn.from + add.index) });
      } else if (bean && (new RegExp(`\\b${c.name}\\b`).test(fn.u.bare.slice(fn.from, fn.open)) || new RegExp(`(?:\\breturn(?:\\s+new)?|=)\\s+${c.name}\\s*\\(`).test(text))) made = k;
    }
  }
  return kept || !made ? out : [...out, { home: made, boot: !w.line(c).some((x) => x.ups?.includes("WebFilter")) }];
}
/** What a check of the app's own does with a stranger who asks for a method: "asks", "unknown", or null. */
function guarded(w, g, q, c, fn, roles, chains) {
  if (g.param && !g.param.test(fn.params)) return null;
  const meant = g.meant ? g.meant({ c, fn }) : true;
  if (meant === false) return null;
  const on = g.chain ? through(w, chains, g.chain, q) : g.on ? fitsAny(g.on, q, false) : 2;
  const off = g.off.length ? fitsAny(g.off, q, true) : 0;
  if (!on || off === 2) return null;
  // (one that asks neither for the address nor for the method does the same everywhere: it is read once)
  let is = g.same;
  if (is === undefined) {
    let used = false;
    const told = (v) => ((used = true), v);
    // (Javalin's access manager is handed the roles of the way in, as the third)
    const env = (f) => (g.roles && f === g.fn ? envOf(w, f).set((f.names ?? w.params(f).map((p) => p.name))[2], { roles: told(roles) ?? [] }) : envOf(w, f));
    const at = (f) => ({ u: f.u, c: f.c, fn: f, env: env(f), q: { get address() { return told(q.address); }, get verb() { return told(q.verb); }, get to() { return told({ c, fn }); }, get roles() { return told(roles); } } });
    is = does(w, g, at);
    if (!used) g.same = is;
  }
  if (is === "asks") return on === 2 && !off && meant && !g.vague && !g.why ? "asks" : "unknown";
  // (most of these only fetch what the page shows)
  return g.quiet || (is === "sent" && (on !== 2 || off || !meant)) ? null : is;
}
/** The same for a check that is asked: "asks", "unknown", "sent" where a header or a cookie is asked for and nothing of what is in it, or null when it lets a stranger through. */
function does(w, g, at) {
  if (g.sort === "ready") return "asks";
  let skip = false;
  if (g.skip?.body >= 0) skip = g.skip.u.bare[g.skip.body] === "=" ? isTrue(w, at(g.skip), g.skip.u.code.slice(g.skip.body + 1, g.skip.to)) : ({ passes: true, asks: false }[stranger(w, at(g.skip), g.skip.body + 1, g.skip.to, "answer")] ?? null);
  if (skip === true) return null;
  if (g.sort === "filter" && !GOES_ON.test(g.fn.text) && !nextOf(w, g.fn)) return "unknown";
  const run = (forged) => stranger(w, { ...at(g.fn), forged }, g.fn.body + 1, g.fn.to, g.sort) ?? (g.sort === "filter" ? "asks" : null);
  const is = run(false);
  if (is === "asks" || is === "throws" || (is === "refused" && g.sort === "filter")) return skip !== false ? "unknown" : (run(true) ?? "passes") === "passes" ? "sent" : "asks";
  return is === "unknown" || is === "refused" ? "unknown" : null;
}
/** What the parameters of a method are to a stranger. */
function envOf(w, fn) {
  const env = new Map();
  const params = split(fn.u, fn.open + 1, fn.u.pair[fn.open], ",");
  w.params(fn).forEach((p, i) => {
    const text = fn.u.code.slice(...params[i]);
    if (!p.name) return;
    if (/\bHttpSession\b/.test(text)) env.set(p.name, { session: true });
    else if (/\b(?:Http)?Servlet(?:Http)?Response\b/.test(text)) env.set(p.name, { answer: true });
    else if (/@AuthenticationPrincipal\b|\bPrincipal\b|\bAuthentication\b|@Cookie(?:Value|Param)\b|@(?:RequestHeader|HeaderParam|RestHeader|Header)\s*\([^)]{0,80}"(?:[^"]{0,40}(?:auth|token|key)[^"]{0,40})"/i.test(text) && !/HandlerMethod/.test(text) && !ANYBODY.test(text)) env.set(p.name, { who: true, sent: /@\w*(?:Header|Cookie)/.test(text), name: A_NAME.test(text) });
  });
  return env;
}
/**
 * The check a handler makes itself, before it does anything: { who } what it reads, { why } it is none, or null. `works`:
 * whether something is done between two places. `pass`: the check of a password, a code, a key or a signature that is
 * sent, { sent, signature, secret }: a wrong one is told no, or nothing is done for it that is done for a right one.
 */
function asksItself(w, c, fn, works, pass = null) {
  if (fn.body < 0) return null;
  if (/@SessionAttribute\b(?!s)(?![^)]{0,200}required\s*=\s*false)/.test(fn.params)) return { who: "@SessionAttribute" };
  const text = fn.u.code.slice(fn.open, fn.to);
  if (!pass && !w.refuses(fn) && !DENIED.test(text) && !/getAttribute|getHeader|getUserPrincipal|getRemoteUser|getCookies|getSession|@RequestHeader|@CookieValue|Principal|StpUtil|getSubject|\bAuthentication\b|\b\w*(?:[aA]uth|[sS]ession|[lL]ogin|[tT]oken)\w*\s*\./.test(text)) return null;
  const run = (signed, forged) => {
    const at = { u: fn.u, c: fn.c ?? c, fn, env: envOf(w, fn), q: { address: "\u0001\u0002", verb: null, to: { c, fn } }, works, signed: signed && !pass, right: signed && !!pass, pass, forged, seen: {} };
    // (a wrong password that is counted or written down is still a wrong one; behind the check every call does something: 1)
    if (pass) at.works = (u, from, to, reads) => {
      const text = u.bare.slice(from, to);
      if (/attempt|fail|audit|count|lock|histor|log|\bprint/i.test(text)) return 0;
      return works(u, from, to, reads) ? 2 : at.seen.sure && !compares(w, at, u.code.slice(from, to)) && [...text.matchAll(/(?<!\bnew\s{1,9})\b([a-z]\w*)\s*(?:\(|(?<=\.\s{0,4}\w{1,40}\s{0,4})\{)/g)].some((m) => !ANSWERS.test(m[1])) ? 1 : 0;
    };
    return [stranger(w, at, fn.body + 1, fn.to, "handler") ?? "passes", at];
  };
  const turned = (is) => is === "asks" || is === "throws" || is === "refused";
  const [is, at] = run(false);
  // (a sign-out sends away whoever comes, a sign-in page shows itself to a stranger and has nothing for the others)
  const [then, other] = turned(is) || (pass && is === "left") ? run(true) : [];
  if (!then || turned(then)) return null;
  if (pass) return at.seen.sure && ((turned(is) && pass.denies) || (at.seen.sure > 1 && other.seen.acted + at.seen.sure > 3)) ? { sent: true, [at.seen.kind ?? "sent"]: true } : null;
  if (at.seen.page && !other.seen.worked) return null;
  const who = asShown(SHOWS.exec(text)?.[0].replace(/\s*\($/, "") ?? at.shown ?? "a check of its own", 80);
  return run(false, true)[0] !== "passes" ? { who } : { why: `${fn.u.file} ${ONLY_SENT}` };
}

// ------------------------------------------------------------------------------------------------ ways in told in code

const TOLD = inFile(/\bRouterFunction\b|\b(?:coR|r)outer\s*\{|\brouting\s*\{|\bRout(?:e|ing)\s*\.\s*\w+\s*\(|\bJavalin\b|\bEndpointGroup\b/);
const JAVALIN = inFile(/\bJavalin\b|\bEndpointGroup\b/);
const LAMBDA = /^(?:\([^()]{0,200}\)|[\w ,:<>?.]{0,200}?)\s*->\s*/;
/** A lambda, or what stands in Kotlin's braces, as a method without a name; `names`: what it is given. */
function piece(at, a, b) {
  const { u } = at;
  [a, b] = trim(u, a, b);
  const head = LAMBDA.exec(u.bare.slice(a, Math.min(b, a + 420)))?.[0] ?? "";
  const from = a + head.length;
  const block = u.bare[from] === "{" && u.pair[from] > from;
  const to = block ? u.pair[from] + 1 : b;
  return { u, c: at.c, name: "", open: from, from, body: block ? from : from - 1, to, params: "", text: u.code.slice(from, to), names: head.replace(/->|[()]/g, " ").split(",").map((x) => /(\w+)\s*(?::[^,]*)?$/.exec(x.trim())?.[1]) };
}
/**
 * The ways in that are written as calls: Spring's RouterFunctions, Ktor's `routing { }`, Javalin's app: [{ u, at, fn, c,
 * verb, ways, fronts, roles, lost }]. `fronts`: lists of what stands before it there: { who } asks, { guard } a check of
 * the app's own (guardsOf), { why } could not be read. `lost`: where it is put was not seen. With `left`: how many
 * were not read, and one for each place that was given up.
 */
function toldIn(w) {
  const out = [];
  let left = 0;
  const met = new Set();
  const word = /[A-Za-z_]\w*/g;
  const texts = (at, [a, b]) => w.values(at, a + (/^\w+\s*=(?!=)\s*/.exec(at.u.bare.slice(a, Math.min(b, a + 40)))?.[0].length ?? 0), b).map((x) => x.text);
  const guard = (fn, sort, more) => ({ guard: checkOf(fn, sort, more) });
  /** What a Javalin app asks before all of its ways in, one list for each part of the repository. */
  const shared = once(() => []);
  const several = once((part) => w.units.filter((u) => w.partOf(u) === part).flatMap((u) => u.bare.match(/\bJavalin\s*\.\s*create\w*\s*[({]/g) ?? []).length > 1);
  const apps = once((u) => new Set([...u.bare.matchAll(/\bJavalin\s+(\w+)|(\w+)\s*(?::\s*Javalin\s*)?=\s*Javalin\s*\.|(\w+)\s*:\s*Javalin\b|\bmount\s*\(\s*(\w+)\s*->/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4])));
  /** The file of a plugin of Ktor's that is the project's own and turns somebody away. */
  const denies = once((u) => DENIED.test(u.code) || REFUSES.test(u.code));
  const plugins = once((name) => (/^\w+$/.test(name) ? w.naming(name) : []).find((u) => isKotlin(u) && new RegExp(`\\bval\\s+${name}\\s*=\\s*create\\w*Plugin\\b`).test(u.bare) && denies(u)));
  /** The method a handler is: `orders::all`, a lambda, an object of a class that handles. */
  const handlerOf = (at, a, b) => {
    const { u } = at;
    const text = u.bare.slice(a, Math.min(b, a + 400)).trim();
    const ref = /^(?:[\w.]*?(\w+))?\s*::\s*(\w+)$/.exec(text);
    if (ref) return w.callee(at, ref[1] === "this" ? undefined : ref[1], ref[2]) ?? piece(at, a, b);
    const last = LAMBDA.test(text) ? null : linksOf(u, a, b)?.at(-1);
    const c = last ? typeIn(w, at, a, b) : null;
    const fn = c ? ["handle", "filter", "apply", "invoke", "addEndpoints"].map((n) => w.method(c, n)).find((f) => f?.body >= 0) : null;
    const range = last && !fn ? w.rangeOf(at, last.name) : null;
    return fn ?? (range ? piece({ ...at, u: range.u, c: range.c }, range.from, range.to) : piece(at, a, b));
  };
  /** What a predicate of Spring's asks for: `GET("/x").and(accept(JSON))`, `path("/api")`, `"/api" and accept(JSON)`. */
  const wants = (at, [a, b]) => {
    const text = at.u.bare.slice(a, b);
    const all = [...text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE|path)\s*\(/g)].flatMap((m) => {
      const arg = argsAt(at.u, a + m.index + m[0].length - 1)[0];
      return (arg ? texts(at, arg) : [""]).map((t) => ({ verb: m[1] === "path" ? null : m[1], text: t }));
    });
    const quote = all.length ? -1 : text.indexOf('"');
    const paths = quote < 0 ? all.filter((x) => !x.verb).map((x) => x.text) : texts(at, [a + quote, a + text.indexOf('"', quote + 1) + 1]);
    const verbs = all.some((x) => x.verb) ? all.filter((x) => x.verb) : [{ verb: new RegExp(`\\bmethod\\s*\\(\\s*(?:HttpMethod\\s*\\.\\s*)?(${VERBS})\\b`).exec(text)?.[1] ?? null, text: "" }];
    return verbs.flatMap((x) => (paths.length ? paths : [""]).map((p) => ({ verb: x.verb, text: x.text ? joined(p, x.text) : p })));
  };
  /** Ktor's `get<Orders.One> { }`: the address stands on the class. */
  const resource = (at, name, deep = 0) => {
    const c = w.named(name.split(".").at(-1), at.u);
    const note = c && notesIn(c.u, c.top, c.decl[0]).find((a) => a.name === "Resource");
    const own = note ? texts({ u: note.u, c }, given(note).values().next().value?.[0] ?? [0, 0])[0] : hole(name);
    const up = c && deep < 6 ? /\bparent\s*:\s*([\w.]+)/.exec(c.u.bare.slice(...c.decl))?.[1] : null;
    return [up ? joined(resource(at, up, deep + 1)[0], own) : own];
  };
  /** Reads the calls between two places. `x`: { kind, base, fronts, all: a filter counts for all that stands there, verb, chain, lost, deep }. */
  const tree = (at, from, to, x) => {
    const { u } = at;
    if (x.deep > 12) return void left++;
    const start = out.length;
    const here = [];
    const mine = { ...x, fronts: [...x.fronts, here], deep: x.deep + 1, chain: -1 };
    const go = (a, b, more) => tree(at, a, b, { ...mine, ...more });
    const under = (paths) => x.base.flatMap((b) => paths.map((p) => joined(b, p))).slice(0, MOST.addresses);
    // (a method of the project that has routes in it, read where it is called)
    const into = (fn, more, again) => {
      if (!(fn?.body >= 0) || fn === at.fn || kindOf(fn) !== x.kind) return;
      if (again || !(at.trail ?? []).includes(fn)) met.add(fn), tree({ u: fn.u, c: fn.c, fn, trail: [...(at.trail ?? []), fn] }, fn.body + 1, fn.to, { ...mine, all: false, ...more });
      k = past;
    };
    let k = from;
    let past = from;
    while (k < to) {
      word.lastIndex = k;
      const m = word.exec(u.bare);
      if (!m || m.index >= to) return;
      if ((w.spent += 2) > MOST.steps) return void left++;
      const [name, i] = [m[0], m.index];
      const dotted = u.bare[before(u, i)] === ".";
      k = i + name.length;
      let next = after(u, k);
      const typed = u.bare[next] === "<" ? /^<\s*([\w.]{1,80})\??\s*>\s*(?=[({])/.exec(u.bare.slice(next, next + 100)) : null;
      next += typed?.[0].length ?? 0;
      const call = u.bare[next] === "(" && u.pair[next] > next ? next : -1;
      const tail = isKotlin(u) ? after(u, call >= 0 ? u.pair[call] + 1 : next) : -1;
      const block = tail >= 0 && u.bare[tail] === "{" && u.pair[tail] > tail ? tail : -1;
      past = block >= 0 ? u.pair[block] + 1 : call >= 0 ? u.pair[call] + 1 : k;
      // (a filter of Spring's counts for the routes of its own chain only)
      if (x.kind === "spring" && !x.all && !dotted && x.chain !== i && !/^(?:return|val|var|if|else)$/.test(name)) {
        const end = chainEnd(u, past, to, false);
        if (end > past) {
          go(i, end, { chain: i });
          k = end;
          continue;
        }
      }
      if (call < 0 && block < 0) continue;
      // (what is put there under a condition stands before nothing outside it)
      if (name === "if" && x.kind !== "spring" && call >= 0) {
        go(u.pair[call] + 1, (k = Math.max(past, statementEnd(u, i, to))), { maybe: true });
        continue;
      }
      const args = call >= 0 ? argsAt(u, call) : [];
      const inner = () => (block >= 0 ? piece(at, block + 1, u.pair[block]) : handlerOf(at, ...args.at(-1)));
      // (the last of the lists is its own, for the filters that are written behind it)
      const add = (verb, paths, fn, more) => (out.length < MOST.doors ? out.push({ u, at: i, fn, c: fn.c ?? at.c, verb, ways: under(paths), fronts: [...mine.fronts, []], lost: x.lost, ...more }) : left++, (k = past));
      const handles = (r) => !!r && /->|::|^\s*(?:new\b|\{)/.test(u.bare.slice(r[0], Math.min(r[1], r[0] + 300)));
      const VERB_IN = x.kind === "spring" ? /^(?:GET|POST|PUT|PATCH|DELETE)$/ : /^(?:get|post|put|patch|delete)$/;
      const verb = VERB_IN.test(name) ? name.toUpperCase() : null;
      const of = dotted ? /(\w+)\s*(?:\([^()]*\))?\s*\.\s*$/.exec(u.bare.slice(Math.max(0, i - 300), i))?.[1] : undefined;
      if (x.kind === "spring") {
        if (verb && (block >= 0 || args.length > 1 || handles(args[0]))) {
          const lead = block >= 0 || args.length > 1 ? args[0] : null;
          add(verb, !lead || /^\s*(?:accept|contentType|all|headers|queryParam|param)\b/.test(u.bare.slice(...lead)) ? [""] : texts(at, lead), inner());
        } else if (/^(?:route|andRoute)$/.test(name) && args.length > 1) for (const p of wants(at, args[0])) add(p.verb, [p.text], inner());
        else if (name === "route" && call >= 0 && !args.length) go(past, (k = chainEnd(u, past, to, false)), { all: true });
        else if (/^(?:path|nest|andNest)$/.test(name) && (args.length > 1 || (dotted && block >= 0) || (args.length && block >= 0))) {
          let lead = args[0];
          if (!lead) {
            // (`"/api".nest { }`: what stands before the dot)
            const end = before(u, before(u, i)) + 1;
            let a = u.bare[end - 1] === ")" && u.pair[end - 1] >= 0 ? u.pair[end - 1] : u.bare.lastIndexOf('"', end - 2);
            while (a > from && /[\w.]/.test(u.bare[a - 1])) a--;
            lead = [Math.max(a, from), end];
          }
          const base = under(wants(at, lead).map((p) => p.text));
          if (block >= 0) go(block + 1, u.pair[block], { base, all: true });
          // (what is built on a builder that is handed in, `b -> b.GET(...)`, has all its filters; anything else is a chain)
          else go(...args[1], { base, all: /^\s*\(?\s*\w+[^()]{0,80}\)?\s*->/.test(u.bare.slice(...args[1]).slice(0, 200)) });
          k = past;
        } else if (/^(?:and|andOther|add|other)$/.test(name) && args.length === 1 && block < 0) go(...args[0], { all: false }), (k = past);
        else if (/^(?:filter|before)$/.test(name) && (block >= 0 || args.length === 1)) {
          const f = guard(inner(), name === "filter" ? "filter" : "check");
          if (x.all) here.push(f);
          else for (let n = start; n < out.length; n++) {
            const own = out[n].fronts.at(-1);
            if (own.length < 40) own.push(own.length < 39 ? f : { why: "more filters stand before it than are read" });
          }
          w.spent += (out.length - start) >> 3;
          k = past;
        } else into(w.callee(at, of === "this" ? undefined : of, name));
      } else if (x.kind === "ktor") {
        if (dotted) continue;
        const hand = x.hands?.get(name);
        if (hand && call >= 0) tree(hand.at, hand.from, hand.to, { ...mine, hands: hand.hands }), (k = past);
        else if ((verb || name === "webSocket") && (block >= 0 || args.length > 1)) add(verb ?? "GET", args.length ? texts(at, args[0]) : typed ? resource(at, typed[1]) : [""], inner());
        else if (name === "handle" && block >= 0) add(x.verb ?? null, [""], inner());
        else if (name === "route" && block >= 0) go(block + 1, u.pair[block], { base: under(args.length ? texts(at, args[0]) : [""]), verb: args[1] ? /\bHttpMethod\s*\.\s*(\w+)/.exec(u.bare.slice(...args[1]))?.[1].toUpperCase() : x.verb }), (k = past);
        else if (name === "authenticate" && block >= 0) {
          const said = call >= 0 ? u.code.slice(call, u.pair[call] + 1) : "";
          const words = `authenticate${call >= 0 ? shownMark(u, call, u.pair[call] + 1) : ""}`;
          const free = /\boptional\s*=\s*true\b|\bAuthenticationStrategy\s*\.\s*Optional\b/.test(said);
          const names = args.filter(([a, b]) => !/^\s*(?:optional|strategy|configurations)\s*=/.test(u.bare.slice(a, b))).flatMap((r) => texts(at, r));
          const front = free ? [] : (names.length ? names : [""]).some((n) => careless().has(n)) ? [{ why: `${words} lets in every name and password that is sent` }] : /\boptional\s*=(?!\s*false)|\bstrategy\s*=(?!\s*AuthenticationStrategy)/.test(said) || skipped() ? [{ why: `${words} lets some requests through, and which could not be read` }] : [{ who: words.slice(0, 80) }];
          go(block + 1, u.pair[block], { fronts: [...mine.fronts, front] });
          k = past;
        } else if (name === "intercept" && block >= 0) here.push(guard(inner(), "check")), (k = past);
        else if (name === "install" && args.length) {
          const plugin = plugins(u.bare.slice(...args[0]).trim());
          if (plugin) here.push({ why: `${plugin.file} has a check of the app's own, and what it lets through could not be read` });
        } else {
          const fn = w.callee(at, undefined, name);
          // (`fun Route.staff(build: Route.() -> Unit) { authenticate("x") { build() } }`: what it is handed stands where it is called)
          const last = block >= 0 && fn ? w.params(fn).at(-1)?.name : null;
          into(fn, { hands: last ? new Map([[last, { at, from: block + 1, to: u.pair[block], hands: x.hands }]]) : null }, block >= 0);
        }
      } else {
        const root = dotted ? rootOf(u, i) : null;
        const app = dotted ? apps(u).has(root) || root === "Javalin" || /^(?:routes|router|ApiBuilder)$/.test(of ?? "") : x.all;
        const lead = args.length && !handles(args[0]) && (args.length > 1 || block >= 0) ? args[0] : null;
        const main = () => (block >= 0 ? inner() : handlerOf(at, ...args[lead ? 1 : 0]));
        const list = shared(w.partOf(u));
        if (!app && !(args.some(([a, b]) => apps(u).has(u.bare.slice(a, b))) || (x.all && !dotted))) {
          // (rules handed to the settings of an app that is just made)
          if (!/^(?:accessManager|apiBuilder|mount)$/.test(name)) continue;
        }
        if (verb && app && (args.length || block >= 0)) add(verb, lead ? texts(at, lead) : [""], main(), { roles: args.slice(lead ? 2 : 1).flatMap(([a, b]) => u.bare.slice(a, b).match(/\b[A-Z][A-Z\d_]+\b/g) ?? []) });
        else if (name === "path" && lead) {
          const fn = main();
          go(fn.body + 1, fn.to, { base: under(texts(at, lead)), all: true });
          k = past;
        } else if (/^(?:routes|apiBuilder|mount|addEndpoints)$/.test(name) && (args.length === 1 || block >= 0)) {
          const fn = main();
          met.add(fn);
          tree({ u: fn.u, c: fn.c, fn: fn.name ? fn : at.fn }, fn.body + 1, fn.to, { ...mine, all: true });
          k = past;
        } else if (/^before(?:Matched)?$/.test(name) && (args.length || block >= 0)) {
          // (`/admin/*` is what lies below /admin; whether it is /admin too differs)
          const on = lead ? under(texts(at, lead)).flatMap((t) => (/^\/\*$/.test(t) ? ["/**"] : /\/\*$/.test(t) ? [`${t.slice(0, -1)}{x}/**`, `${t.slice(0, -1)}${hole("")}`] : [t.replace(/\*$/, "/**")])) : x.base.map((b) => joined(b, "**"));
          list.push(x.maybe || several(w.partOf(u)) ? { why: `${u.file} has a check that is put there under a condition, or before another app` } : guard(main(), "check", { on: on.map((text) => ({ verb: null, text })) }));
          k = past;
        } else if (name === "accessManager" && (args.length || block >= 0)) list.push(x.maybe || several(w.partOf(u)) ? { why: `${u.file} has an access manager that is put there under a condition, or before another app` } : guard(main(), "filter", { roles: true })), (k = past);
        else if (name === "crud" && lead) {
          const c = typeIn(w, at, ...args[1]);
          for (const [n, v] of Object.entries({ getAll: "GET", create: "POST", getOne: "GET", update: "PATCH", delete: "DELETE" })) {
            const fn = c && w.method(c, n);
            if (fn?.body >= 0) add(v, texts(at, lead).map((t) => (/^(?:getAll|create)$/.test(n) ? t.replace(/\/[^/]*$/, "") : t)), fn);
          }
        } else into(/^[A-Z]/.test(name) ? built(w.named(name, u)) : w.callee(at, of, name), { all: x.all });
      }
    }
  };
  /** Whether what Ktor's `validate { UserIdPrincipal(it.name) }` does between two places is the same for every name and password. */
  const blind = (at, a, b, deep = 0) => {
    const text = at.u.bare.slice(a, b).replace(/^[\s{]*[\w\s,:]{1,80}->/, "");
    if (!/\w/.test(text) || /\b(?:if|when|null|throw|try)\b|\?[.:]|[=!]=|&&|\|\||\b[a-z]\w*\s*\{/.test(text)) return false;
    return [...text.matchAll(/(\.\s*)?\b([a-z]\w*)\s*\(/g)].every((m) => {
      const fn = m[1] || deep > 3 ? null : w.callee(at, undefined, m[2]);
      return fn?.body >= 0 ? blind({ u: fn.u, c: fn.c, fn }, fn.body + 1, fn.to, deep + 1) : !!m[1] && PLAIN.test(m[2]);
    });
  };
  /** The names of the providers that let in whoever sends a name and a password. */
  const careless = once(() => new Set(w.units.flatMap((u) => (isKotlin(u) ? [...u.bare.matchAll(/\b(?:basic|form|bearer)\s*(?=[({])/g)] : []).flatMap((m) => {
    const open = m.index + m[0].length;
    const body = u.bare[open] === "(" && u.pair[open] > open ? after(u, u.pair[open] + 1) : open;
    const said = u.bare[body] === "{" && u.pair[body] > body ? /\b(?:validate|authenticate)\s*\{/.exec(u.bare.slice(body, u.pair[body])) : null;
    const from = said ? body + said.index + said[0].length : -1;
    return said && u.pair[from - 1] > 0 && blind({ u, c: null }, from, u.pair[from - 1]) ? (body === open ? [""] : texts({ u, c: null }, argsAt(u, open)[0])) : [];
  }))));
  // (a way of the app's own to sign in, `provider("x") { }`, which never says no, is none)
  const skipped = once(() => w.units.some((u) => isKotlin(u) && (/\bskipWhen\s*\{/.test(u.bare) || (/\bprovider\s*(?:\([^()\n]{0,200}\)\s*)?\{/.test(u.bare) && !/\bchallenge\s*\(/.test(u.bare)))));
  /** The constructor of a class. */
  const built = once((c) => {
    const m = c ? new RegExp(`(?<![\\w.])${c.name}\\s*\\(`).exec(c.u.bare.slice(c.from, c.to)) : null;
    const fn = m ? methodAt(c, c.from + m.index + m[0].length - 1) : null;
    return fn?.body >= 0 ? Object.assign(fn, { c }) : null;
  });
  /** Whether routes are told in a method: "spring", "ktor", "javalin", or null. */
  const kindOf = once((fn) => {
    if (!TOLD(fn.u)) return null;
    const text = fn.u.bare.slice(fn.from, fn.to);
    if (/\bRouterFunction\b|\b(?:coR|r)outer\s*\{/.test(text)) return "spring";
    if (/\bfun\s+(?:<[^<>\n]{0,80}>\s*)?(?:Route|Routing)\s*\.\s*\w+\s*\(/.test(text.slice(0, 600))) return "ktor";
    if (!JAVALIN(fn.u)) return null;
    return /\bJavalin\b/.test(fn.params) || fn.name === "addEndpoints" || /\bApiBuilder\b/.test(fn.u.bare) || [...text.matchAll(/(?<![\w.])(?:this\s*\.\s*)?(\w+)\s*\.\s*(?:get|post|put|patch|delete|before|routes|crud)\s*\(/g)].some((m) => apps(fn.u).has(m[1])) ? "javalin" : null;
  });
  const every = w.units.filter((u) => TOLD(u)).flatMap((u) => [...u.classes.filter((c) => !c.note).flatMap((c) => [...w.methods(c), ...(JAVALIN(u) && built(c) ? [built(c)] : [])]), ...(isKotlin(u) ? w.methods(w.outside(u)) : [])]).filter((fn) => fn.body >= 0);
  // (what stands in a class or a file outside every method: `init { app.routing { } }`)
  for (const u of w.units) if (TOLD(u)) for (const { index: i } of [...u.bare.matchAll(/\brouting\s*\{|\bJavalin\s*\.\s*create\w*\s*[({]|\binit\s*\{/g)].slice(0, 100)) {
    if (every.length > 20_000 || every.some((f) => f.u === u && f.from <= i && i < f.to)) continue;
    const c = u.classes.filter((k) => !k.note && k.from <= i && i < k.to).at(-1) ?? w.outside(u);
    every.push({ u, c, name: "", open: i, from: i, body: i - 1, to: statementEnd(u, i, c.to ?? u.bare.length), params: "", text: "" });
  }
  const read = (fn, kind, more) => {
    met.add(fn);
    tree({ u: fn.u, c: fn.c, fn }, fn.body + 1, fn.to, { kind, base: [""], fronts: kind === "javalin" ? [shared(w.partOf(fn.u))] : [], all: false, chain: -1, deep: 0, ...more });
  };
  for (const fn of every) {
    const text = fn.u.bare.slice(fn.body, fn.to);
    if (/\bJavalin\s*\.\s*create\w*\s*[({]/.test(text)) read(fn, "javalin");
    else if (/\brouting\s*\{/.test(text)) read(fn, "ktor");
    else if (kindOf(fn) === "spring" && w.notesOn(fn).some((a) => a.name === "Bean")) read(fn, "spring");
  }
  // (a piece nobody was seen to put anywhere is a way in all the same, at an address that may start with more)
  for (const fn of every) if (!met.has(fn) && kindOf(fn)) read(fn, kindOf(fn), { all: fn.name === "addEndpoints", lost: "where these routes are put was not seen" });
  // (one way in put there twice, with a sign-in before it and without: `if (on) authenticate { build() } else build()`)
  const least = new Map();
  const key = (d) => `${d.u.file}:${d.verb}:${d.ways}:${d.lost ? d.at : ""}`;
  const many = (d) => d.fronts.reduce((n, l) => n + l.length, 0);
  for (const d of out) least.set(key(d), Math.min(least.get(key(d)) ?? Infinity, many(d)));
  const told = new Set();
  if (w.spent > MOST.steps) for (const d of out) d.hint = "there is more code than is read";
  return { left, told: out.map((d) => (many(d) > least.get(key(d)) ? { ...d, fronts: [[{ why: "it is put there twice, and one of the two has less in front of it" }]] } : d)).filter((d) => !told.has(`${d.at}:${key(d)}`) && told.add(`${d.at}:${key(d)}`)) };
}

// ------------------------------------------------------------------------------------------------ the ways in

const VERB = { Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH", Delete: "DELETE" };
const CONTROLLER = /^(?:(?:Rest)?Controller|RequestMapping|Path)$/;
/** An interface with addresses that calls another app, and is no way into this one. */
const CLIENT = /^(?:FeignClient|RegisterRestClient|Client|HttpExchange)$/;
const MAPPED = /@(?:[\w.]{0,200}\.)?(?:(Get|Post|Put|Patch|Delete|Request)Mapping|(Get|Post|Put|Patch|Delete)Exchange|(GET|POST|PUT|PATCH|DELETE)|(Get|Post|Put|Patch|Delete))\b/g;

/** What a file has in it that may be a way into an app, for whoever wants to know before the files are read. */
export const JVM_WAYS = /@(?:RestController|Controller|RequestMapping|Path|WebServlet|RepositoryRestResource)\b|\bRouterFunction\b|\b(?:coR|r)outer\s*\{|\brouting\s*\{|\bJavalin\b/;
const MICRONAUT = inFile(/\bio\.micronaut\b/);
const SHORT = inFile(/@(?:Get|Post|Put|Patch|Delete)\b/);
const LONG = inFile(/@\w+Mapping\b/);
const PREFIXES = inFile(/\baddPathPrefix\s*\(/);
const UNDER = ["server.servlet.context-path", "server.context-path", "spring.webflux.base-path", "quarkus.http.root-path", "micronaut.server.context-path"];
const QUESTION = /^(?:Query|Mutation)Mapping$|^Dgs(?:Query|Mutation)$/;
const GRAPHQL = inFile(/@(?:(?:Query|Mutation)Mapping|Dgs(?:Query|Mutation))\b/);

/**
 * Every way in of the units (doors.mjs unit) of a repository, as doors.mjs wants them: { way, method, segs, does, takes,
 * front, gate, unread }, the rules of Spring Security that ask for a sign-in, and how many ways in were left out, as far
 * as that was seen (`more`).
 *
 * A sign-in is claimed only where it was read: a rule, a chain or a profile that could not be read, or two that
 * disagree, leave the door as one in front of which none was seen, with `unread` saying what it was.
 * @param {any[]} units
 * @param {{ file: string, text: string }[]} builds  pom.xml and build.gradle files; where they are there, the version
 *   catalog (libs.versions.toml) and the app's settings (application.yml, application.properties) too
 * @param {(file: string) => void} [reading]  told which file is being read
 */
export function jvmDoors(units, builds, reading = () => {}) {
  units = units.filter((u) => !/(?:^|\/)src\/(?:test|\w+Test)\//.test(u.file));
  const conf = builds.filter((b) => /(?:^|\/)(?:application|bootstrap)[\w-]*\.(?:ya?ml|properties)$/.test(b.file));
  const started = new Set();
  const app = partsOf(builds.filter((b) => !conf.includes(b)), (part) => started.has(part));
  const partOf = (u) => app.of(u.file);
  for (const u of units) if (/@SpringBootApplication\b|\bSpringApplication\b|\brunApplication\s*<|\bstatic\s+void\s+main\s*\(|^[ \t]*fun\s+main\s*\(|@QuarkusMain\b/m.test(u.bare)) started.add(partOf(u));
  for (const u of units) reading(u.file);
  const w = project(units, partOf, conf);
  w.under = conf.some((f) => /\bcontext-?path\b|\bbase-?path\b|\broot-?path\b/i.test(f.text));
  w.together = (part, file) => app.apps(part).some((a) => a.parts.has(app.of(file)));
  // (up to Spring Security 5 `@EnableWebSecurity` and its like were a `@Configuration` by themselves)
  w.older = builds.some((b) => /spring-boot-starter-parent<\/artifactId>\s*<version>\s*[12]\.|spring-security-\w+<\/artifactId>\s*<version>\s*[345]\.|springframework\.boot["'`)]+\s*version\s*\(?["']?[12]\./.test(b.text)) || units.some((u) => /\bjavax\.servlet\b|\bWebSecurityConfigurerAdapter\b|\.\s*(?:ant|mvc)Matchers\s*\(/.test(u.bare));

  const chains = chainsOf(w);
  const known = knownOf(w, app, conf, chains, guardsOf(w, chains));
  const appsOf = once((part) => app.apps(part).map(known));

  const { reach, doesOf, askedBelow } = workOf(w);
  const out = [];
  let more = 0;
  const texts = (at, ranges) => ranges.flatMap(([a, b]) => w.values(at, a, b).map((x) => x.text));
  /** The addresses an annotation gives: its `value`, `path` or only text; [""] when it names none. */
  const addressesOf = (a, c) => w.apart("paths", () => {
    const args = given(a);
    // (`${api.prefix}/orders` is filled in from the app's settings)
    const all = texts({ u: a.u, c }, [...(args.get("") ?? []), ...(args.get("value") ?? []), ...(args.get("path") ?? []), ...(args.get("uri") ?? []), ...(args.get("urlPatterns") ?? [])]).map((x) => (/\$\{/.test(x) ? w.filled(a.u, x)[0].text : x));
    return all.length ? all.slice(0, 4000) : [""];
  });
  const prefixes = prefixesOf(w);
  /**
   * One method that answers, with all that was seen of it: `p` its parameters, `ways` its addresses, `verbs` its methods,
   * `fronts` what stands before it where it is told in code (toldIn), `jax` whether its annotations ask by themselves.
   */
  const tell = ({ u, at, fn, c, p, ways, verbs, jax = false, micronaut = false, rest = false, fronts = null, roles, lost = null, hint = lost, also = [], count = { mine: 0 } }) => {
    const apps = appsOf(partOf(c.u));
    const all = reach(fn);
    const does = [...new Set([...doesOf(all), ...also])];
    const acts = does.some((d) => ACTS.test(d));
    const works = (v, from, to, reads) => {
      const part = { u: v, c: fn.c ?? c, open: from, to, text: v.code.slice(from, to) };
      if (reads) return doesOf(reach(part)).length > 0;
      return doesOf([part]).some((d) => ACTS.test(d)) || (acts && doesOf(reach(part)).some((d) => ACTS.test(d)));
    };
    const says = apps.map((a) => {
      const on = micronaut ? (a.micronaut || !a.libs.length) && !/false/.test(a.set.get("micronaut.security.enabled")?.[0] ?? "") : rest ? a.jax || w.notesOf(c).some((n) => /^(?:Stateless|Stateful)$/.test(n.name)) : a.quarkus;
      if (rest && /@Auth\b(?!\s+(?:final\s+)?Optional\b)/.test(p)) return a.auth ? { who: "@Auth" } : { idle: "@Auth" };
      const s = asked(w, c, fn, on ? ALL : jax ? new Set() : a.on, !(jax || a.quarkus), !acts);
      return s?.who || jax ? s : ((who) => (who ? { who } : s))(askedBelow(fn, a.on));
    });
    const who = says.every((s) => s?.who) ? says[0].who : null;
    const idle = says.find((s) => s?.idle)?.idle;
    const texts = all.map((f) => f.text).join("\n");
    const signs = once(() => (/pass|pwd|hash|otp|\bpin|code|token|secret|key|sig|mac\b|equal/i.test(texts) ? asksItself(w, c, fn, works, { denies: DENIED.test(texts) || SAYS_NO.test(texts) }) : null));
    let itself = null;
    const takesOf = (verb) => {
      const sent = verb !== "GET" && verb !== null;
      return [
        /@(?:RequestBody|ModelAttribute|RequestPart|Valid|Body)\b/.test(p) || (sent && /@(?:RequestParam|FormParam|RestForm)\b/.test(p)) ? "body" : "",
        /@(?:QueryParam|RestQuery|QueryValue)\b/.test(p) || (!sent && /@RequestParam\b/.test(p)) ? "query" : "",
        /@(?:RequestHeader|CookieValue|HeaderParam|CookieParam|Header|RestHeader)\b/.test(p) ? "headers" : "",
        /\bMultipartFile\b|\bPart\b|\bFilePart\b|\bFileUpload\b|\bCompletedFileUpload\b/.test(p) ? "file" : "",
        fronts && /\bbodyTo\w+\s*\(|\bbodyAs\w*\s*\(|\bawaitBody\w*\b|\breceive\w*\s*[<(]|\bformParam\w*\s*\(|\bbody\s*\(\s*\w+(?:\.|::)class\b/.test(fn.text) ? "body" : "",
        fronts && /\bqueryParam\w*\b/i.test(fn.text) ? "query" : "",
      ].filter(Boolean);
    };
    const addresses = [...new Set(ways.map(way))];
    // (the rules are asked without the name the whole app stands under)
    const top = UNDER.map((k) => apps[0].set.get(k)?.[0]).find(Boolean) ?? "";
    for (const verb of verbs.length ? verbs : [null]) {
      const takes = takesOf(verb);
      for (const address of addresses) {
        if (count.mine++ >= MOST.doors) {
          more++;
          continue;
        }
        const q = { address: address.replace(/:\w+/g, "x"), verb };
        let f = who ? {} : micronaut ? micronautAsks(apps, q, says) : inFront(w, apps, q, rest || apps.some((a) => a.quarkus), says.some((s) => s?.open));
        if (lost && f.gate) f = { unread: lost };
        if (!who && !f.gate) f = toldFront(w, fronts, q, c, fn, roles) ?? ownFront(w, apps, q, c, fn) ?? f;
        if (!who && !f.who && !f.gate) itself ??= asksItself(w, c, fn, works) ?? {};
        const why = f.unread ?? itself?.why ?? (f.gate ? null : (says.find((s) => s?.unread)?.unread ?? (idle ? `${idle} is written there, and nothing that switches it on was seen` : hint ?? (apps.some((a) => a.war) ? "the app may have rules in WEB-INF/web.xml, which is not read" : null))));
        const by = who ?? f.who ?? (f.gate ? null : itself.who);
        out.push({
          way: shown(way(joined(top, address))), method: verb, name: fn.name, segs: [...(fronts && fn.name ? [{ u, at, from: at, to: lineEnd(u, at, u.bare.length), params: "" }] : []), { u: fn.u, at: fronts && fn.name ? fn.open : at, from: fn.open, to: fn.to, params: "" }], jvm: true, does, takes, gate: f.gate ?? null,
          unread: by ? null : why, front: by ? { ...(itself?.who && signs()), who: by } : f.gate ? null : signs(),
        });
      }
    }
  };
  /** The methods of a class that answer, `tops` before their own addresses. */
  const answers = ({ c, tops, topVerbs, rest, micronaut, count, hint, trail = [c] }) => {
    const done = new Set();
    const line = w.line(c);
    for (const x of line) for (const m of x.u.bare.slice(x.from, x.to).matchAll(MAPPED)) {
      const i = x.from + m.index;
      if ((m[4] && !micronaut) || within(x, i) || (x !== c && CLIENT.test(w.notesOf(x)[0]?.name ?? ""))) continue;
      // past this annotation and those after it, to the method's own bracket
      let k = i;
      for (let a; (a = /^\s*@[\w.]+\s*/.exec(x.u.bare.slice(k, k + 200))); ) {
        k += a[0].length;
        if (x.u.bare[k] === "(") k = x.u.pair[k] > 0 ? x.u.pair[k] + 1 : x.to;
      }
      const open = x.u.bare.indexOf("(", k);
      const said = open > 0 && open < x.to ? methodAt(x, open) : null;
      if (!said) continue;
      said.c = x;
      // the method that is run: the class's own, where the address stands on what it builds on
      const own = x === c ? said : line.slice(0, line.indexOf(x)).map((y) => w.ownMethod(y, said.name)).find((f) => f?.body >= 0);
      const fn = own ?? said;
      if (done.has(`${fn.u.file}:${fn.open}`)) continue;
      done.add(`${fn.u.file}:${fn.open}`);
      const at = notesIn(x.u, i, open).find((a) => a.at === i) ?? { u: x.u, name: "", at: i, open: -1, to: i };
      const path = m[3] ? notesIn(x.u, said.from, open).find((a) => a.name === "Path") : at;
      const verb = m[3] ?? VERB[m[1] ?? m[2] ?? m[4]];
      const verbs = verb ? [verb] : verbsOf(at).length ? verbsOf(at) : topVerbs;
      const p = fn === said ? fn.params : `${said.params} ${fn.params}`;
      const ends = path ? addressesOf(path, x) : [""];
      more += Math.max(0, tops.length * ends.length - Math.min(tops.length, MOST.addresses) * Math.min(ends.length, MOST.addresses));
      tell({ u: fn.u, at: x === c ? i : fn.open, fn, c, p, verbs, jax: rest || micronaut, micronaut, rest, ways: tops.slice(0, MOST.addresses).flatMap((a) => ends.slice(0, MOST.addresses).map((b) => joined(a, b))), count, hint });
    }
    // (JAX-RS: a method with an address and no verb gives the object whose methods answer below it)
    if (rest && trail.length < 4) for (const x of line) for (const fn of w.methods(x)) {
      const path = count.mine < MOST.doors ? w.notesOn(fn).find((a) => a.name === "Path") : null;
      if (!path || w.notesOn(fn).some((a) => A_VERB.test(a.name))) continue;
      const names = `${fn.u.bare.slice(fn.from, fn.open)} ${fn.u.bare.slice(fn.u.pair[fn.open], fn.to)}`.slice(0, 4000).matchAll(/\b[A-Z]\w*/g);
      const sub = [...names].map((m) => w.named(m[0], fn.u)).find((k) => k && !trail.includes(k) && w.line(k).some((y) => /@(?:GET|POST|PUT|PATCH|DELETE)\b/.test(y.u.bare.slice(y.from, y.to))));
      const who = sub && asked(w, x, fn, ALL, false, true)?.who;
      if (sub) answers({ c: sub, tops: tops.flatMap((a) => addressesOf(path, x).map((b) => joined(a, b))).slice(0, MOST.addresses), topVerbs: [], rest, micronaut, count, hint: who ? `${who} is on ${fn.name}(), which only leads there` : hint, trail: [...trail, sub] });
    }
  };
  for (const c of w.classes) {
    if (c.note) continue;
    const notes = w.notesOf(c);
    const line = w.line(c);
    const servlet = notes.find((a) => a.name === "WebServlet");
    if (servlet) {
      const held = notes.find((a) => a.name === "ServletSecurity");
      const says = held ? held.u.code.slice(held.at, held.to) : "";
      const front = /httpMethodConstraints/.test(says) ? { why: "@ServletSecurity asks for some methods, and for which could not be read" } : /rolesAllowed|EmptyRoleSemantic\s*\.\s*DENY/.test(says) ? { who: "@ServletSecurity" } : null;
      const every = new Map(line.flatMap((x) => w.methods(x)).reverse().map((f) => [f.name, f]));
      // (one that goes on to `super.service` stands before the others)
      const before = every.get("service");
      const first = before && /\bsuper\s*\.\s*service\s*\(/.test(before.text) ? { guard: checkOf(before, "filter", { c: before.c ?? c }) } : null;
      for (const fn of every.values()) {
        const verb = /^(?:do(Get|Post|Put|Delete|Patch)|service)$/.exec(fn.name);
        if (verb && fn.body >= 0 && !(first && fn === before)) tell({ u: fn.u, at: fn.open, fn, c, p: fn.params, verbs: verb[1] ? [verb[1].toUpperCase()] : [], ways: addressesOf(servlet, c).filter(Boolean), fronts: [[front, first].filter(Boolean)] });
      }
      continue;
    }
    const rest = line.some((x) => w.notesOf(x).some((a) => a.name === "Path"));
    if (!notes.some((a) => CONTROLLER.test(a.name)) && !(rest && !c.type && !/\babstract\s+class\b/.test(c.head))) continue;
    if (notes.some((a) => CLIENT.test(a.name))) continue;
    // (what builds on it is the way in)
    const built = (w.fills.get(c.name) ?? []).filter((k) => !k.type && k !== c);
    if ((c.type || /\babstract\s+class\b/.test(c.head)) && built.some((k) => rest || w.notesOf(k).some((a) => CONTROLLER.test(a.name)))) continue;
    reading(c.u.file);
    const micronaut = MICRONAUT(c.u) || (SHORT(c.u) && !LONG(c.u));
    const apps = appsOf(partOf(c.u));
    const top = line.map((x) => w.notesOf(x).find((a) => (micronaut ? a.name === "Controller" : a.name === "RequestMapping" || a.name === "Path" || a.name === "HttpExchange"))).find(Boolean);
    const base = rest ? apps[0].base : "";
    const front = prefixes.filter((p) => !rest && notes.some((a) => a.name === "RestController" || (p.all && a.name === "Controller")) && w.together(partOf(c.u), p.u.file)).map((p) => p.text)[0] ?? "";
    const tops = (top ? addressesOf(top, c) : [""]).map((t) => joined(joined(front, base), t));
    const topVerbs = top ? verbsOf(top) : [];
    answers({ c, tops, topVerbs, rest, micronaut, count: { mine: 0 } });
  }
  // GraphQL: one address for every question, and it asks only where all of them do
  const asks = new Map();
  for (const c of w.classes) if (!c.note && !c.type && GRAPHQL(c.u)) for (const fn of w.methods(c)) if (w.notesOn(fn).some((a) => QUESTION.test(a.name))) put(asks, partOf(c.u), { c, fn });
  for (const [part, all] of asks) {
    const { set } = appsOf(part)[0];
    const start = out.length;
    const count = { mine: 0 };
    for (const { c, fn } of all) tell({ u: fn.u, at: fn.open, fn, c, p: "@RequestBody", verbs: ["POST"], ways: [["spring.graphql.http.path", "spring.graphql.path", "dgs.graphql.path"].map((k) => set.get(k)?.[0]).find(Boolean) ?? "/graphql"], count });
    const mine = out.splice(start);
    const open = mine.find((d) => !d.gate && !d.front?.who);
    const one = open ? { ...open, front: null, unread: open.unread ?? (mine.some((d) => d.front) ? "some of the questions it answers ask who is there, and others do not" : null) } : mine[0];
    if (one) out.push({ ...one, does: [...new Set(mine.flatMap((d) => d.does))] });
  }
  // Spring Data REST: every repository is a way in by itself, with nothing written for it
  for (const c of w.classes) {
    const at = c.type && appsOf(partOf(c.u)).some((a) => a.rest) ? /\b\w*Repository\s*<\s*([A-Z]\w*)/.exec(c.u.bare.slice(...c.decl)) : null;
    const note = at && w.notesOf(c).find((a) => /^(?:Repository)?RestResource$/.test(a.name));
    const { set } = at ? appsOf(partOf(c.u))[0] : {};
    const hidden = (a) => !!a && /\bfalse\b/.test(a.u.bare.slice(...(given(a).get("exported")?.[0] ?? [0, 0])));
    if (!at || hidden(note) || (!note && /annotated/i.test(set.get("spring.data.rest.detection-method")?.[0] ?? "")) || w.notesOf(c).some((a) => a.name === "NoRepositoryBean")) continue;
    const name = note && given(note).has("path") ? addressesOf({ ...note, name: "" }, c)[0] : `${at[1][0].toLowerCase()}${at[1].slice(1)}s`.replace(/([^aeiou])ys$/, "$1ies").replace(/(s|x|z|ch|sh)s$/, "$1es");
    const top = joined(set.get("spring.data.rest.base-path")?.[0] ?? "", name);
    for (const [verb, one, names, does] of [["GET", false, ["findAll"], "reads"], ["GET", true, ["findById"], "reads"], ["POST", false, ["save"], "writes"], ["PUT", true, ["save"], "writes"], ["PATCH", true, ["save"], "writes"], ["DELETE", true, ["deleteById", "delete"], "deletes"]]) {
      const own = names.map((n) => w.ownMethod(c, n)).filter(Boolean);
      if (own.some((f) => w.notesOn(f).some((a) => a.name === "RestResource" && hidden(a)))) continue;
      const fn = own[0] ?? { u: c.u, c, name: names[0], open: c.decl[0], from: c.decl[0], body: -1, to: c.decl[1], params: "", text: "" };
      tell({ u: c.u, at: fn.open, fn, c, p: verb === "GET" ? "" : "@RequestBody", verbs: [verb], ways: [one ? `${top}/{id}` : top], also: [does] });
    }
  }
  const { told, left } = toldIn(w);
  for (const d of told) tell({ ...d, p: d.fn.params, verbs: [d.verb] });
  more += left;
  return { doors: out, gates: gatesOf(chains), more };
}
/** What is known of one app: its chains, what it takes in, the annotations it reads. */
function knownOf(w, app, conf, chains, guards) {
  return once((a) => {
    const mine = w.units.filter((u) => a.parts.has(w.partOf(u)));
    const classes = w.classes.filter((c) => a.parts.has(w.partOf(c.u)));
    const libs = [...a.libs];
    const own = chains.filter((c) => a.parts.has(c.part));
    const set = settings(conf.filter((f) => a.parts.has(app.of(f.file))));
    const said = (re) => mine.find((u) => re.test(u.bare) && re.test(u.bare.replace(/^[ \t]*import\b.*$/gm, "")));
    const excluded = !!said(/\bexclude\w*\s*=[^)]{0,2000}\w*SecurityAutoConfiguration\b/) || /SecurityAutoConfiguration/.test((set.get("spring.autoconfigure.exclude") ?? []).join());
    const quarkus = libs.some((l) => /^quarkus-/.test(l)) || mine.some((u) => /\bio\.quarkus\b/.test(u.bare));
    const boots = libs.some((l) => /^spring-boot(?!.*(?:plugin|test))/.test(l)) || !!said(/@(?:SpringBootApplication|EnableAutoConfiguration)\b/);
    const has = (l) => libs.includes(`spring-security-${l}`);
    const roots = lookedIn(w, classes);
    // (rules in a file of XML, which is not read: `<http><intercept-url .../>`)
    const xml = said(/@ImportResource\b/) ? /@ImportResource\b[^)]{0,400}/.exec(said(/@ImportResource\b/).code)[0].match(/[\w-]+\.xml/)?.[0] ?? "a file of XML" : null;
    const dark = own.length || excluded ? null : said(/\b(?:SecurityFilterChain|SecurityWebFilterChain|FilterChainProxy)\b/)?.file;
    const secured = libs.some((l) => BRINGS.test(l)) || (has("web") && has("config"));
    return {
      chains: own, set, quarkus,
      closed: /true/.test(set.get("quarkus.security.jaxrs.deny-unannotated-endpoints")?.[0] ?? "") || !!set.get("quarkus.security.jaxrs.default-roles-allowed"),
      micronaut: libs.some((l) => /^micronaut-security(?!-annotations$)/.test(l)),
      libs,
      rule: said(/\b(?:AbstractSecurityRule|SecurityRuleResult)\b/)?.file ?? null,
      // whether `@RolesAllowed` and its like do anything in JAX-RS: Jersey, Dropwizard and the servers want to be told
      jax: quarkus || !libs.some((l) => /^(?:jersey-|dropwizard-|resteasy-|spring-boot-starter-jersey|(?:jakarta\.)?(?:jakartaee|javaee)-|javaee-|jakarta\.ws\.rs-api|javax\.ws\.rs-api)/.test(l)) || !!said(/\bRolesAllowedDynamicFeature\b|@LoginConfig\b/),
      auth: !!said(/\bAuthDynamicFeature\b|\bAuthValueFactoryProvider\b/),
      rest: libs.some((l) => /^spring-(?:boot-starter-data-rest|data-rest-webmvc)$/.test(l)),
      starts: !excluded && boots && secured,
      war: !boots && [...a.parts].some((p) => p?.war),
      // (a chain that is made some other way than those that are read, or one that may never be made)
      unread: own.map((c) => absent(w, c.c, roots)).find(Boolean) ?? (dark ? `${dark} has a rule that could not be read` : xml && (secured || has("config")) && (!own.length || /secur|auth/i.test(xml)) ? `Spring Security takes rules from ${xml}, which is not read` : !own.length && !excluded && !boots && has("config") ? "Spring Security is taken in, and where its rules are was not seen: they may stand in a file of XML" : null),
      on: new Set([...switchedOn(w, classes, roots), ...(libs.some((l) => /^shiro-\w*-?spring-boot|^shiro-spring-boot/.test(l)) ? ["shiro"] : []), ...(libs.includes("sa-token-spring-aop") ? ["satoken"] : [])]),
      guards: guards.filter((g) => a.parts.has(g.part)).map((g) => ({ ...g, why: g.why ?? (g.home ? absent(w, g.home, roots) : null) ?? (g.boot && libs.length && !boots ? `${g.u.file} is a filter that nothing was seen to put before the app` : null) })),
      base: classes.flatMap((c) => w.notesOf(c).filter((n) => n.name === "ApplicationPath").flatMap((n) => [...given(n).values()].flat().flatMap(([x, y]) => w.values({ u: n.u, c }, x, y).map((v) => v.text))))[0] ?? set.get("spring.jersey.application-path")?.[0] ?? set.get("quarkus.rest.path")?.[0] ?? set.get("quarkus.resteasy.path")?.[0] ?? "",
    };
  });
}
/** What stands in front of an address in every app it is part of: { gate }, { unread } or {}. */
function inFront(w, apps, q, rest, free) {
  const says = apps.map((a) => {
    const spring = a.chains.length || a.starts || a.unread ? springFront(w, a, q) : {};
    if (spring.gate || !rest) return spring;
    const asks = a.quarkus ? (quarkusFront(a.set, q) || (!free && rest && a.closed)) : false;
    if (asks && a.set.unsure("quarkus.http.auth.")) return { unread: "the settings of one profile change quarkus.http.auth, and which profile the app is started with is not known" };
    return asks ? { gate: { file: "quarkus.http.auth.permission, in the app's settings" } } : spring;
  });
  if (says.every((s) => s.gate)) return says[0];
  const dark = says.find((s) => s.unread);
  if (dark) return dark;
  return says.some((s) => s.gate) ? { unread: "one of the apps this is part of asks for a sign-in, another does not" } : {};
}
/** What changes something, costs something or leaves the app. */
const ACTS = /^(?:writes|deletes|pays|sends|files|runs|model)$/;
/** What a handler does, itself and in the project's own methods it calls. */
function workOf(w) {
  /** The method's text and that of the project's own methods it calls, two steps on; behind an interface, what fills it in. */
  const calls = once((f) => {
    const out = [];
    for (const m of f.u.bare.slice(f.open, f.to).matchAll(/(?<![\w.])(?:(?:this\s*\.\s*)?([a-z]\w*)\s*(?:\(\s*\)\s*)?\.\s*)?([a-z_]\w*)\s*(?=\(|\{)/g)) {
      if (out.length > 400) break;
      const type = m[1] ? w.typeOf({ u: f.u, c: f.c }, m[1]) : null;
      const to = m[1] ? (type ? w.named(type, f.u) : null) : f.c;
      if (!to) continue;
      const all = [];
      for (const t of [...w.line(to), ...(to.type || m[1] ? (w.fills.get(to.name) ?? []) : [])].slice(0, 12)) {
        const g = w.ownMethod(t, m[2]);
        if (g && g !== f) all.push(g);
      }
      if (all.length) out.push(Object.assign(all, { at: f.open + m.index, to: f.open + m.index + m[0].length }));
    }
    return out;
  });
  /** The method's text without the names of the project's own methods it calls: `service.save(x)` writes nothing by itself. */
  const alone = (f) => {
    let [text, k] = ["", f.from];
    for (const all of calls(f)) if (all.some((g) => g.body >= 0)) (text += f.u.code.slice(k, all.at)), (k = all.to);
    return text + f.u.code.slice(k, f.to);
  };
  const reach = (fn) => {
    const seen = new Set([fn]);
    let edge = [fn];
    for (let d = 0; d < 2; d++) {
      const next = [];
      for (const f of edge) for (const g of calls(f).flat()) if (!seen.has(g) && seen.size < 40) seen.add(g), next.push(g);
      edge = next;
    }
    return [...seen];
  };
  const doesOf = (list) => {
    const text = list.map((f) => f.text).join("\n");
    const does = Object.keys(DOES).filter((d) => DOES[d].test(text));
    // a changed record of an open transaction is saved without a word
    if (!does.includes("writes") && list.some((f) => /@Transactional\b(?!\s*\(\s*readOnly\s*=\s*true)/.test(f.text) && /\.\s*set[A-Z]\w*\s*\(/.test(f.text))) does.push("writes");
    return does;
  };
  /** The annotation of a service that asks before anything is done: every method the handler calls that does something has one. */
  const askedBelow = (fn, on) => {
    if (doesOf([{ ...fn, text: alone(fn) }]).length) return null;
    let who = null;
    for (const all of calls(fn)) {
      if (!doesOf(all.flatMap((g) => reach(g))).length) continue;
      const one = all.map((g) => (g.c === fn.c ? null : asked(w, g.c, g, on, true, false)?.who)).find(Boolean);
      if (!one) return null;
      who ??= `${one} on ${all[0].name}`;
    }
    return who;
  };
  return { reach, doesOf, askedBelow };
}
const ALL = new Set(FAMILIES);
/** The methods a `@RequestMapping` names. */
function verbsOf(a) {
  const range = given(a).get("method")?.[0];
  return range ? [...new Set([...a.u.bare.slice(...range).matchAll(new RegExp(`\\b(${VERBS})\\b`, "g"))].map((m) => m[1]))] : [];
}
/** What Micronaut asks: with its security, everything that is not let in by name. */
function micronautAsks(apps, q, says) {
  if (says.some((s) => s?.open)) return {};
  const all = apps.map((a) => (a.micronaut ? micronautFront(a.set, q) ?? !/false/.test(a.set.get("micronaut.security.enabled")?.[0] ?? "") : false));
  // (a rule of the app's own is asked with the others, and may let in before they do)
  const own = apps.find((a) => a.rule)?.rule;
  if (own && all.every((x) => x === true)) return { unread: `${own} has a rule that could not be read` };
  if (all.every((x) => x === true) && apps.some((a) => a.set.unsure("micronaut.security."))) return { unread: "the settings of one environment change micronaut.security, and which one the app is started in is not known" };
  return all.every((x) => x === true) ? { gate: { file: "Micronaut Security, which asks for a sign-in everywhere unless told otherwise" } } : {};
}
const ONLY_SENT = "looks whether a header or a cookie is there, and never whether what is in it is true";
/** What the checks of the app's own do before a method: { gate }, { who }, { unread }, or null when there is none. */
function ownFront(w, apps, q, c, fn) {
  const says = apps.map((a) => {
    const all = a.guards.map((g) => ({ g, is: guarded(w, g, q, c, fn, null, a.chains) }));
    return all.find((x) => x.is === "asks") ?? all.find((x) => x.is === "unknown") ?? all.find((x) => x.is === "sent") ?? null;
  });
  if (!says.every(Boolean)) return null;
  const { g } = says.find((x) => x.is !== "asks") ?? says[0];
  if (says.some((x) => x.is === "sent")) return { unread: `${g.fn.u.file} ${ONLY_SENT}` };
  if (says.some((x) => x.is !== "asks")) return { unread: g.why ?? `${g.fn.u.file} asks for something itself, and at which addresses could not be read` };
  return g.note ? { who: `@${g.note}` } : { gate: { file: g.u.file } };
}
/** The same for what stands before a way in that is told in code (toldIn). */
function toldFront(w, fronts, q, c, fn, roles) {
  let dark = null;
  let n = 0;
  for (const f of (fronts ?? []).flat()) {
    if (f.who) return { who: f.who };
    if (n++ > 300) return { unread: "more checks stand before it than are read" };
    const is = f.guard ? guarded(w, f.guard, q, c, fn, roles) : "unknown";
    if (is === "asks") return { gate: { file: f.guard.u.file } };
    if (is === "sent") dark ??= { unread: `${f.guard.u.file} ${ONLY_SENT}` };
    if (is === "unknown") dark ??= { unread: f.why ?? `${f.guard.u.file} asks for something itself, and at which addresses could not be read` };
  }
  return dark;
}
/** What a configuration puts before the addresses of its controllers: `addPathPrefix("/api", ...)`: [{ u, text, all }]. */
function prefixesOf(w) {
  const out = [];
  for (const c of w.classes) {
    if (!PREFIXES(c.u)) continue;
    for (const fn of w.methods(c)) for (const m of fn.u.bare.slice(fn.open, fn.to).matchAll(/\baddPathPrefix\s*\(/g)) {
      const [first, which] = argsAt(fn.u, fn.open + m.index + m[0].length - 1);
      if (!first || out.length > 20) continue;
      const by = which ? fn.u.bare.slice(...which) : "";
      // (one for some packages only is not told here, and changes no address)
      if (/\bRestController\b/.test(by) || /->\s*true\s*$/.test(by) || /forAnyHandlerType/.test(by)) out.push({ u: fn.u, text: w.values({ u: fn.u, c, fn }, ...first)[0]?.text ?? "", all: !/\bRestController\b/.test(by) });
    }
  }
  return out;
}
/** The rules that ask, one for each file of configuration: [{ u, at, covers }]. */
function gatesOf(chains) {
  const out = [];
  for (const c of chains) {
    if (c.ignore || c.when.length || out.some((g) => g.u === c.u)) continue;
    const shut = [];
    let scope = null;
    const go = (steps) => {
      for (const s of steps) {
        if (s.scope) scope = s.scope;
        else if (s.items && s.lets === false && s.u === c.u) shut.push(s);
        else go(s.inside ?? s.steps ?? []);
      }
    };
    go(c.steps);
    const plain = (items) => items.filter((x) => x.text && !HOLE.test(x.text)).map((x) => x.text);
    if (scope && plain(scope).length !== scope.length) continue;
    const covers = [...new Set(shut.flatMap((r) => (scope && r.items[0]?.text === "/**" ? plain(scope) : plain(r.items))))];
    if (covers.length) out.push({ u: c.u, at: shut[0].at, covers });
  }
  return out;
}
