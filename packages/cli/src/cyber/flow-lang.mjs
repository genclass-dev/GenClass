// What a visitor sends, followed through the app's own functions: a route hands the word to a service, the service to a
// query. Python, PHP, Ruby, Go, Java and Kotlin. lang.mjs names the holes that are open inside one function; this set
// names the ones where the word comes in at one place and does its harm at another, up to a few files away.
//
// How it reads: a file is cut into words once (lex), its functions are found (outline), and each function is walked
// once, in the order it is written (analyze). A value is a row of pieces: fixed text, "not known", or an origin: the
// visitor, a parameter of this function, a field of its object, a stored record. What a function does with its
// parameters (which of them reach a dangerous call, which of them come back) is its summary, and a call uses the summary
// of what it calls. So a hole is found where a visitor's piece meets a summary, whatever lies between.
//
// Invariants:
// - It leans to saying nothing: what an unknown call gives back is not the visitor's, a function that cannot be told
//   from another of the same name is not followed, and a number, an enum, a lookup, an escape or any test of the value
//   in any function on the way keeps the rule quiet. So does a test of the same key of the request that runs before the
//   handler (a before_action, a decorator, a form's rules), and one inside a method the object is asked (filter.Validate()).
// - Only a crossing is reported: the place is where the dangerous call is, `from` is where the visitor's word comes in.
// - Bounded: every file has an allowance of steps that grows with its size, and every function is walked once.

import { collector, place, TOOLING } from "./base.mjs";
import { lineOf } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "sql-flow": {
    title: "A visitor's word ends up inside a database query", score: 85, cwe: ["CWE-89"],
    why: "One function takes the word from the request and another pastes it into the SQL text, often as the column to sort by. A stranger can write SQL there and read other tables, passwords included.",
    fix: "Look the word up in a fixed list before it goes into the text: columns = {\"name\": \"name\", \"price\": \"price_cents\"}, then columns.get(sort, \"name\"), and only ASC or DESC for the direction. Pass ordinary values next to the query as parameters.",
  },
  "command-flow": {
    title: "A visitor's word ends up inside a shell command", score: 92, cwe: ["CWE-78", "CWE-77"],
    why: "One function takes the word from the request and another pastes it into a command line. A stranger who sends $(...) or a semicolon runs their own command on your server.",
    fix: "Start the program with a list of arguments and no shell: subprocess.run([\"tool\", value]) in Python, proc_open([\"tool\", $value], ...) in PHP, system(\"tool\", value) in Ruby, exec.Command(\"tool\", value) in Go, new ProcessBuilder(\"tool\", value) in Java.",
  },
  "command-stored": {
    title: "Text a user saved ends up inside a shell command", score: 82, cwe: ["CWE-78", "CWE-77"],
    why: "The command line is put together with a text that users can fill in themselves. Someone who saves $(...) or a quote and a semicolon there runs their own command on your server.",
    fix: "Start the program with a list of arguments and no shell: subprocess.run([\"tool\", value]) in Python, proc_open([\"tool\", $value], ...) in PHP, system(\"tool\", value) in Ruby.",
  },
  "fetch-flow": {
    title: "A visitor can make your server open any address", score: 70, cwe: ["CWE-918"],
    why: "The address comes from the request and another function opens it as it is. A stranger can point it at machines only your server can reach, such as an internal admin page or the cloud's own page of keys.",
    fix: "Before opening it, read the host out of the address and compare it with a fixed list of hosts you allow, accept https only, and do not follow redirects.",
  },
  "file-flow": {
    title: "A visitor can choose which file your server opens", score: 75, cwe: ["CWE-22"],
    why: "The file name comes from the request and another function puts it into a path. A stranger who sends ../ in it reaches files outside the folder.",
    fix: "Keep only the last part of the name (os.path.basename, basename(), File.basename, filepath.Base), or resolve the full path and check it is still inside the folder before opening it.",
  },
  "template-flow": {
    title: "A visitor can write the template your server fills in", score: 86, cwe: ["CWE-1336", "CWE-94"],
    why: "The text of the template itself comes from the request. Template languages can run code, so a stranger can read your settings and run commands.",
    fix: "Keep templates in your own files and pass the visitor's words in as data. For placeholders, replace a few fixed names with a plain text replace.",
  },
  "template-stored": {
    title: "Text a user saved is run as a template on your server", score: 84, cwe: ["CWE-1336", "CWE-94"],
    why: "Users can save this text, and the server runs it as a template. Template languages can run code, so one saved text can read your settings and run commands.",
    fix: "Do not run saved text as a template. Replace the few placeholders you offer with a plain text replace: re.sub(r\"\\{\\{\\s*(\\w+)\\s*\\}\\}\", lambda m: values.get(m[1], \"\"), text) in Python, strtr($text, $values) in PHP, gsub with a hash in Ruby.",
  },
  "unserialize-flow": {
    title: "What a visitor sends is turned back into live objects", score: 90, cwe: ["CWE-502"],
    why: "The bytes come from the request and another function rebuilds objects from them. This way of reading data can run code while it reads, so a stranger can take over the server.",
    fix: "Take JSON from visitors: json.loads, json_decode, JSON.parse or your JSON library. For YAML use yaml.safe_load.",
  },
};

const langOf = (p) => (/\.blade\.php$/i.test(p) ? null : ({ py: "py", php: "php", phtml: "php", rb: "rb", go: "go", java: "java", kt: "kt" }[p.slice(p.lastIndexOf(".") + 1).toLowerCase()] ?? null));
const group = (lang) => (lang === "kt" ? "java" : lang);
const set = (t) => new Set(t.split(/\s+/).filter(Boolean));
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9*]/g, "");

// ------------------------------------------------------------------------------------------------- a file into words

const ID = { py: /[A-Za-z_]\w*/y, go: /[A-Za-z_]\w*/y, java: /[A-Za-z_$][\w$]*/y, kt: /[A-Za-z_]\w*/y, php: /\$?[A-Za-z_\\][\w\\]*/y, rb: /@{0,2}[A-Za-z_]\w*(?:[?!](?![=~]))?/y };
const NUM = /\d\w*(?:\.\d\w*)?/y;
const OP = /\?->|<=>|===|!==|\|\|=|\?\?=|->|=>|::|:=|&\.|\?\.|\?\?|\?:|\|\||&&|==|!=|<=|>=|\+=|\.=|-=|\*=|\/=|=~|!~|<<|<-|\*\*|[\s\S]/y;
const SHUT = { "(": ")", "[": "]", "{": "}" };
const BEFORE_REGEX = set("if unless when and or not return match in elsif while");
const at = (re, text, i) => {
  re.lastIndex = i;
  return re.exec(text)?.[0] ?? "";
};

/**
 * The words of `text` between `from` and `to`: { k: "id" | "num" | "str" | "sym" | "re" | "op" | "nl", v, at, end, m, p, ind,
 * parts, tick, words }[]. `m`: the bracket that goes with this one; `p`: the bracket around it; `ind`: how deep the line
 * after a "nl" starts; `parts`: a string's fixed text ({ s }) and what is pasted into it ({ T, spec }). Null when the
 * allowance `box.n` is used up.
 */
function lex(text, lang, from, to, box, deep = 0) {
  const T = [];
  const open = [];
  const pending = [];
  const endless = new Set();
  const hash = lang === "py" || lang === "rb" || lang === "php";
  const lines = lang === "py" || lang === "rb" || lang === "go" || lang === "kt";
  let ls = from;
  const put = (k, v, i, end) => {
    const l = T[T.length - 1];
    if (l && l.k === "nl") {
      if (k === "op" && lang !== "py" && (v === "." || v === "&." || v === "?." || v === "?:" || v === "||" || v === "&&")) T.pop();
      else l.ind = i - ls;
    }
    const t = { k, v, at: i, end, m: -1, p: open.length ? open[open.length - 1] : -1, ind: -1, parts: null, tick: false, words: null };
    T.push(t);
    return t;
  };

  /** What is pasted into a string at `k`: { from, to, end, spec }, or null. */
  const hole = (k, paste) => {
    let i;
    if (paste === "{") {
      if (text[k] !== "{" || text[k + 1] === "{") return null;
      i = k + 1;
    } else if (paste === "#") {
      if (text[k] !== "#" || text[k + 1] !== "{") return null;
      i = k + 2;
    } else if (text[k] === "{" && text[k + 1] === "$" && lang === "php") i = k + 1;
    else if (text[k] !== "$") return null;
    else if (text[k + 1] === "{") i = k + 2;
    else {
      const m = at(lang === "php" ? /\$[A-Za-z_]\w*(?:\[[^\]\n"']{0,60}\]|->\w+)?/y : /\$[A-Za-z_]\w*/y, text, k);
      return m ? { from: lang === "php" ? k : k + 1, to: k + m.length, end: k + m.length, spec: "" } : null;
    }
    let d = 0;
    let cut = -1;
    for (let j = i, max = Math.min(to, i + 800); j < max; j++) {
      box.n--;
      const c = text[j];
      if (c === '"' || c === "'") {
        const e = text.indexOf(c, j + 1);
        if (e > 0 && e < j + 200) j = e;
      } else if (c === "(" || c === "[" || c === "{") d++;
      else if (c === "}" && d === 0) return { from: i, to: cut < 0 ? j : cut, end: j + 1, spec: cut < 0 ? "" : text.slice(cut, j) };
      else if (c === ")" || c === "]" || c === "}") d--;
      else if (lang === "py" && d === 0 && cut < 0 && (c === ":" || (c === "!" && text[j + 1] !== "="))) cut = j;
    }
    return null;
  };

  /** A string's insides from `i` until `close`: { end, parts }, or null when it does not end. */
  const inside = (i, close, multi, esc, paste, stop = to) => {
    const parts = [];
    let s = i;
    let k = i;
    const cut = (e) => e > s && parts.push({ s: text.slice(s, e), T: null, spec: "" });
    for (; k < stop; k++) {
      box.n--;
      const c = text[k];
      if (close && text.startsWith(close, k)) break;
      if (c === "\n" && !multi) return null;
      if (c === "\\" && esc) {
        k++;
        continue;
      }
      if (!paste || (c !== "{" && c !== "#" && c !== "$")) continue;
      if (paste === "{" && c === "{" && text[k + 1] === "{") {
        k++;
        continue;
      }
      const h = deep < 3 ? hole(k, paste) : null;
      if (!h) continue;
      const inner = lex(text, lang, h.from, h.to, box, deep + 1);
      cut(k);
      parts.push({ s: null, T: inner ?? [], spec: h.spec });
      k = h.end - 1;
      s = h.end;
    }
    if (k >= stop && close) return null;
    cut(k);
    return { end: k + close.length, parts };
  };

  const string = (i, before) => {
    const q = text[i];
    const three = text.startsWith(q + q + q, i);
    if (lang === "py") return inside(i + (three ? 3 : 1), three ? q + q + q : q, three, true, /f/i.test(before) ? "{" : null);
    if ((lang === "java" || lang === "kt") && q === '"' && three) return inside(i + 3, '"""', true, lang === "java", lang === "kt" ? "$" : null);
    if (lang === "kt") return inside(i + 1, q, false, true, q === '"' ? "$" : null);
    if (q === "`" && lang === "go") return inside(i + 1, q, true, false, null);
    if (lang === "php" || lang === "rb") return inside(i + 1, q, true, true, q === "'" ? null : lang === "php" ? "$" : "#");
    return inside(i + 1, q, false, true, null);
  };
  const addString = (i, r, tick = false) => {
    const t = put("str", null, i, r.end);
    t.parts = r.parts;
    t.tick = tick;
    if (r.parts.every((x) => x.s !== null)) t.v = r.parts.map((x) => x.s).join("");
    return t;
  };

  let i = from;
  if (lang === "php" && !deep) i = text.indexOf("<?");
  if (i < 0) return T;
  while (i < to) {
    if (--box.n < 0) return null;
    const ch = text[i];
    if (ch === "\n") {
      if (pending.length) {
        for (const h of pending.splice(0)) {
          if (endless.has(h.name)) continue;
          const stop = new RegExp(`^[ \\t]*${h.name}\\b`, "gm");
          stop.lastIndex = i + 1;
          const m = stop.exec(text);
          if (!m || m.index > to) {
            endless.add(h.name);
            continue;
          }
          const r = inside(i + 1, "", true, true, h.paste, m.index);
          h.t.parts = r?.parts ?? [];
          h.t.v = h.t.parts.every((x) => x.s !== null) ? h.t.parts.map((x) => x.s).join("") : null;
          i = m.index + m[0].length;
        }
        ls = text.lastIndexOf("\n", i - 1) + 1;
        if (text[i] !== "\n") continue;
      }
      const l = T[T.length - 1];
      const top = open.length ? T[open[open.length - 1]].v : "";
      if (lines && l && l.k !== "nl" && top !== "(" && top !== "[" && !(lang === "py" && top === "{") && !(lang !== "py" && l.k === "op" && /^(?:[+,.=/*%&?:(]|\|\||&&|:=|\+=|<<|==|!=|\?:|=>)$/.test(l.v))) put("nl", "\n", i, i + 1);
      i++;
      ls = i;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "\\" && text[i + 1] === "\n") {
      i += 2;
      ls = i;
      continue;
    }
    if (lang === "php" && ch === "<" && text[i + 1] === "?") {
      const tag = at(/<\?(?:php\b|=)?/y, text, i);
      if (tag === "<?=") put("id", "echo", i, i + 3);
      i += tag.length;
      continue;
    }
    if (lang === "php" && ch === "?" && text[i + 1] === ">") {
      put("op", ";", i, i + 2);
      const next = text.indexOf("<?", i + 2);
      if (next < 0) break;
      i = next;
      continue;
    }
    if ((ch === "#" && hash && !(lang === "php" && text[i + 1] === "[")) || (ch === "/" && text[i + 1] === "/" && lang !== "py" && lang !== "rb")) {
      let e = text.indexOf("\n", i);
      if (e < 0) e = to;
      if (lang === "php") {
        const shut = text.slice(i, e).indexOf("?>");
        if (shut >= 0) e = i + shut;
      }
      i = e;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*" && lang !== "py" && lang !== "rb") {
      const e = text.indexOf("*/", i + 2);
      i = e < 0 ? to : e + 2;
      continue;
    }
    if (lang === "rb") {
      if (ch === "=" && i === ls && text.startsWith("=begin", i)) {
        const e = text.indexOf("\n=end", i);
        i = e < 0 ? to : e + 5;
        continue;
      }
      const l = T[T.length - 1];
      const operand = !l || l.k === "nl" || (l.k === "op" && !")]}".includes(l.v)) || (l.k === "id" && (BEFORE_REGEX.has(l.v) || (/\s/.test(text[i - 1]) && /\S/.test(text[i + 1] ?? " ") && text[i + 1] !== "=")));
      if (ch === "/" && operand) {
        let k = i + 1;
        while (k < to && text[k] !== "/" && text[k] !== "\n") k += text[k] === "\\" ? 2 : 1;
        box.n -= k - i;
        if (text[k] === "/") {
          put("re", text.slice(i, k + 1), i, k + 1);
          i = k + 1;
          continue;
        }
      }
      if (ch === "%" && operand) {
        const m = at(/%[qQwWixI]?[([{|!<]/y, text, i);
        if (m) {
          const o = m.at(-1);
          const shut = SHUT[o] ?? (o === "<" ? ">" : o);
          const kind = m.length === 3 ? m[1] : "";
          const r = inside(i + m.length, shut, true, true, /[qwi]/.test(kind) ? null : "#");
          if (r) {
            const t = addString(i, r, kind === "x");
            if (/[wWiI]/.test(kind)) t.words = (t.v ?? "").split(/\s+/).filter(Boolean);
            i = r.end;
            continue;
          }
        }
      }
      if (ch === ":" && /[A-Za-z_"]/.test(text[i + 1] ?? "") && !/[\w):\]?]/.test(text[i - 1] ?? " ")) {
        const m = at(/:(?:"[^"\n]{0,80}"|[A-Za-z_]\w*[?!]?)/y, text, i);
        if (m) {
          put("sym", m.slice(1).replace(/"/g, ""), i, i + m.length);
          i += m.length;
          continue;
        }
      }
    }
    if (ch === "<" && ((lang === "php" && text.startsWith("<<<", i)) || (lang === "rb" && text[i + 1] === "<"))) {
      const re = lang === "php" ? /<<<[ \t]*(["']?)(\w+)\1/y : /<<[~-]?(["'`]?)([A-Z_]\w*)\1/y;
      re.lastIndex = i;
      const x = re.exec(text);
      if (x) {
        const t = put("str", "", i, i + x[0].length);
        t.parts = [];
        t.tick = x[1] === "`";
        pending.push({ t, name: x[2], paste: x[1] === "'" ? null : lang === "php" ? "$" : "#" });
        i += x[0].length;
        continue;
      }
    }
    if (ch === '"' || ch === "'" || (ch === "`" && (lang === "go" || lang === "php" || lang === "rb"))) {
      const r = string(i, "");
      if (r) {
        addString(i, r, ch === "`" && lang !== "go");
        if (text.slice(i, r.end).includes("\n")) ls = text.lastIndexOf("\n", r.end - 1) + 1;
        i = r.end;
        continue;
      }
      i++;
      continue;
    }
    const id = at(ID[lang], text, i);
    if (id && id !== "\\") {
      const q = text[i + id.length];
      if (lang === "py" && id.length < 3 && (q === '"' || q === "'") && /^[rbuf]+$/i.test(id)) {
        const r = string(i + id.length, id);
        if (r) {
          addString(i, r);
          if (text.slice(i, r.end).includes("\n")) ls = text.lastIndexOf("\n", r.end - 1) + 1;
          i = r.end;
          continue;
        }
      }
      put("id", id, i, i + id.length);
      i += id.length;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      const n = at(NUM, text, i);
      put("num", n, i, i + n.length);
      i += n.length;
      continue;
    }
    const op = at(OP, text, i);
    const t = put("op", op, i, i + op.length);
    if (op === "(" || op === "[" || op === "{") {
      open.push(T.length - 1);
    } else if (op === ")" || op === "]" || op === "}") {
      for (let d = open.length - 1; d >= 0 && d > open.length - 4; d--) {
        if (SHUT[T[open[d]].v] !== op) continue;
        T[open[d]].m = T.length - 1;
        t.m = open[d];
        open.length = d;
        break;
      }
      t.p = open.length ? open[open.length - 1] : -1;
    }
    i += op.length;
  }
  return T;
}

// ----------------------------------------------------------------------------------------- the functions of a file

/** Where the pieces between two places are, at each comma of this level: [from, to][]. */
function split(T, a, b, sep = ",") {
  const out = [];
  let from = a;
  for (let i = a; i < b; i++) {
    const t = T[i];
    if (t.k !== "op") continue;
    if (t.m > i) i = Math.min(t.m, b);
    else if (t.v === "<" && T[i - 1]?.k === "id" && /^[A-Z]/.test(T[i - 1].v)) {
      const e = angle(T, i, b);
      if (e > 0) i = e;
    } else if (t.v === sep) {
      out.push([from, i]);
      from = i + 1;
    }
  }
  if (from < b) out.push([from, b]);
  return out.map(([x, y]) => {
    while (x < y && T[x].k === "nl") x++;
    while (y > x && T[y - 1].k === "nl") y--;
    return [x, y];
  }).filter(([x, y]) => y > x);
}

/** The ">" of a type's "<...>" that opens at `i`, or -1: `Map<String, List<Integer>>`. */
function angle(T, i, b) {
  let d = 0;
  for (let k = i, max = Math.min(b, i + 40); k < max; k++) {
    const t = T[k];
    if (t.k === "id") continue;
    if (t.k !== "op") return -1;
    if (t.v === "<") d++;
    else if (t.v === ">") {
      if (--d === 0) return k;
    } else if (!",.?[]*&@".includes(t.v)) return -1;
  }
  return -1;
}

const said = (T, a, b) => {
  let out = "";
  for (let i = a; i < b && i < a + 60; i++) out += (out && T[i].k !== "op" && T[i - 1].k !== "op" ? " " : "") + (T[i].k === "str" ? `"${T[i].v ?? ""}"` : T[i].v);
  return out;
};

/** The parameters between two brackets: { name, type, head, def: [from, to] | null }[]. */
function params(T, lang, open) {
  const out = [];
  if (!(T[open]?.m > open)) return out;
  for (const [a, b] of split(T, open + 1, T[open].m)) {
    let eq = -1;
    for (let i = a; i < b; i++) {
      if (T[i].k === "op" && T[i].m > i) i = T[i].m;
      else if (T[i].k === "op" && T[i].v === "=") {
        eq = i;
        break;
      }
    }
    const to = eq < 0 ? b : eq;
    const def = eq < 0 ? null : [eq + 1, b];
    if (lang === "py") {
      let i = a;
      let star = "";
      while (T[i]?.k === "op" && (T[i].v === "*" || T[i].v === "**") && i < to) star += T[i++].v;
      if (T[i]?.k !== "id" || i >= to) continue;
      out.push({ name: T[i].v, star, type: T[i + 1]?.v === ":" ? said(T, i + 2, to) : "", head: "", def });
    } else if (lang === "rb") {
      let i = a;
      let star = "";
      while (T[i]?.k === "op" && i < to) star += T[i++].v;
      if (T[i]?.k !== "id" || i >= to) continue;
      const key = T[i + 1]?.v === ":";
      out.push({ name: T[i].v, star, type: "", head: "", key, def: key && b > i + 2 ? [i + 2, b] : def });
    } else if (lang === "php") {
      let i = to - 1;
      while (i > a && !(T[i].k === "id" && T[i].v[0] === "$")) i--;
      if (T[i].k !== "id" || T[i].v[0] !== "$") continue;
      const head = said(T, a, i);
      const type = /(?:^|[\s\]?])([\w\\|]+)\s*(?:&|\.{3})*$/.exec(head)?.[1] ?? "";
      out.push({ name: T[i].v, star: "", type: /^(?:public|private|protected|readonly)$/.test(type) ? "" : type, head, promoted: /\b(?:public|private|protected|readonly)\b/.test(head), def });
    } else if (lang === "go") {
      if (T[a].k !== "id") continue;
      out.push({ name: T[a].v, star: "", type: said(T, a + 1, b).replace(/\s/g, ""), head: "", def: null });
    } else if (lang === "kt") {
      let c = a;
      while (c < to && !(T[c].v === ":" && T[c].k === "op")) c = T[c].m > c ? T[c].m + 1 : c + 1;
      if (c >= to || T[c - 1]?.k !== "id") continue;
      out.push({ name: T[c - 1].v, star: "", type: said(T, c + 1, to), head: said(T, a, c - 1), def });
    } else {
      const i = to - 1;
      if (T[i].k !== "id" || i === a) continue;
      let k = a;
      while (k < i && T[k].v === "@") {
        k += 2;
        while (T[k]?.v === ".") k += 2;
        if (T[k]?.v === "(" && T[k].m > k) k = T[k].m + 1;
      }
      out.push({ name: T[i].v, star: "", type: said(T, k, i).replace(/^final\s+/, ""), head: said(T, a, k), def });
    }
  }
  // Go: "column, direction string"
  if (lang === "go") for (let i = out.length - 2; i >= 0; i--) out[i].type ||= out[i + 1].type;
  return out;
}

const NOT_NAMES = set("if for foreach while switch catch synchronized when return new else elseif match do try with use fn function func fun super this assert throw print echo and or not in is lambda");
const ROUTES = set("get post put patch delete");

/** A file taken apart: { file, lang, text, T, fns, classes, top }; null when it is too large for its allowance. */
function outline(file, text) {
  const lang = langOf(file);
  const box = { n: text.length * 6 + 20_000 };
  const T = lex(text, lang, 0, text.length, box);
  if (!T) return null;
  const F = { file, lang, text, T, fns: [], classes: [], skip: new Map(), types: new Map(), top: null };
  const fn = (name, start, from, to, list, o = {}) => {
    if (to < from) return null;
    const x = { F, name, start, from, to, params: list, cls: null, head: "", ctor: false, state: 0, sum: null, checks: null, derives: [], ...o };
    F.fns.push(x);
    return x;
  };
  const cls = (name, start, from, to, o = {}) => {
    const x = { name, start, from, to, head: "", params: [], ...o };
    F.classes.push(x);
    return x;
  };
  const before = (i) => {
    let k = i - 1;
    for (const min = Math.max(0, i - 160); k >= min; k--) {
      const t = T[k];
      if (t.k === "nl" && lang !== "kt" && lang !== "java") break;
      if (t.k !== "op") continue;
      if ((t.v === ")" || t.v === "]") && t.m >= 0) k = t.m;
      else if (t.v === ";" || t.v === "{" || t.v === "}") break;
    }
    return Math.max(0, k + 1);
  };

  if (lang === "py" || lang === "rb") {
    const open = [];
    let ind = 0;
    let deco = -1;
    for (let i = 0; i < T.length; i++) {
      const starts = i === 0 || T[i - 1].k === "nl";
      if (T[i].k === "nl") {
        ind = T[i].ind;
        if (lang === "py") while (open.length && open.at(-1).ind >= ind) open.pop().x.to = i;
        continue;
      }
      if (!starts) continue;
      if (lang === "py" && T[i].v === "@" && T[i].k === "op") {
        if (deco < 0) deco = i;
        continue;
      }
      const from = deco < 0 ? i : deco;
      deco = -1;
      if (T[i].k !== "id") continue;
      let k = i;
      if (lang === "py") {
        if (T[k].v === "async") k++;
        if (T[k]?.v === "def" && T[k + 1]?.k === "id") {
          let o = k + 2;
          if (T[o]?.v === "[" && T[o].m > 0) o = T[o].m + 1;
          if (T[o]?.v !== "(" || T[o].m < 0) continue;
          let c = T[o].m + 1;
          while (c < T.length && T[c].k !== "nl" && T[c].v !== ":") c = T[c].m > c ? T[c].m + 1 : c + 1;
          const x = fn(T[k + 1].v, from, c + 1, T.length, params(T, lang, o), { head: text.slice(T[from].at, T[i].at) });
          if (x) open.push({ ind, x });
          i = c;
        } else if (T[k]?.v === "class" && T[k + 1]?.k === "id") {
          let c = k + 2;
          while (c < T.length && T[c].k !== "nl" && T[c].v !== ":") c = T[c].m > c ? T[c].m + 1 : c + 1;
          open.push({ ind, x: cls(T[k + 1].v, from, c + 1, T.length, { head: text.slice(T[from].at, T[Math.min(c, T.length - 1)].at) }) });
          i = c;
        }
        continue;
      }
      let e = i;
      if (T[i].v === "end") {
        while (open.length && open.at(-1).ind >= ind) open.pop().x.to = i;
        continue;
      }
      if (/^(?:private|protected|public|private_class_method|memoize)$/.test(T[i].v) && T[i + 1]?.v === "def") k = i + 1;
      if (T[k].v === "def") {
        let n = k + 1;
        let own = false;
        if (T[n]?.v === "self" && T[n + 1]?.v === ".") (n += 2), (own = true);
        if (T[n]?.k !== "id") continue;
        let list = [];
        let c = n + 1;
        if (T[c]?.v === "(" && T[c].m > 0) (list = params(T, lang, c)), (c = T[c].m + 1);
        if (T[c]?.v === "=") {
          e = c + 1;
          while (e < T.length && T[e].k !== "nl") e = T[e].m > e ? T[e].m + 1 : e + 1;
          fn(T[n].v, i, c + 1, e, list, { own });
          i = e - 1;
          continue;
        }
        e = c;
        while (e < T.length && T[e].k !== "nl") e++;
        const x = fn(T[n].v, i, c, T.length, list, { own, ctor: T[n].v === "initialize" });
        if (T[e - 1].v === "end" && e > c) x.to = e - 1;
        else open.push({ ind, x });
        i = c - 1;
      } else if ((T[i].v === "class" || T[i].v === "module") && T[i + 1]?.k === "id") {
        while (e < T.length && T[e].k !== "nl") e++;
        const name = said(T, i + 1, e).split(/[<\s;]/)[0].split("::").pop();
        const x = cls(name, i, e, T.length, { head: said(T, i, e) });
        if (T[e - 1].v === "end") x.to = e;
        else open.push({ ind, x });
        i = e - 1;
      } else if (T[i].v === "scope" && T[i + 1]?.k === "sym") {
        // scope :sorted, ->(column, direction) { order("#{column} #{direction}") }
        let o = i + 2;
        while (o < T.length && T[o].k !== "nl" && T[o].v !== "{" && T[o].v !== "do") o = T[o].v === "(" && T[o].m > o ? o + 1 + T[o].m - o : o + 1;
        if (T[o]?.v !== "{" || T[o].m < 0) continue;
        let list = [];
        for (let q = i + 3; q < o; q++) if (T[q].v === "(") list = params(T, lang, q);
        fn(T[i + 1].v, i, o + 1, T[o].m, list, { own: true, scope: true });
        i = T[o].m;
      } else if (ROUTES.has(T[i].v) && T[i + 1]?.k === "str") {
        while (e < T.length && T[e].k !== "nl" && T[e].v !== "do") e++;
        if (T[e]?.v !== "do") continue;
        const x = fn("", i, e + 1, T.length, [], { head: said(T, i, e) });
        open.push({ ind, x });
      }
    }
  } else {
    for (let i = 0; i < T.length; i++) {
      const t = T[i];
      if (t.k !== "id") continue;
      const v = t.v;
      if (/^(?:class|interface|record|struct|enum|object|trait)$/.test(v) && !(T[i - 1]?.k === "op" && /^(?:\.|::|->)$/.test(T[i - 1].v))) {
        const named = lang === "go" ? T[i - 1] : T[i + 1]?.v === "class" ? T[i + 2] : T[i + 1];
        if (named?.k !== "id" || NOT_NAMES.has(named.v)) continue;
        let list = [];
        let o = i + 1;
        for (const max = Math.min(T.length, i + 120); o < max && T[o].v !== "{" && T[o].v !== ";"; o++) {
          if (T[o].v === "(" && T[o].m > o) {
            if (!list.length) list = params(T, lang, o);
            o = T[o].m;
          }
        }
        const start = lang === "go" ? i - 2 : before(i);
        const block = T[o]?.v === "{" && T[o].m > o;
        if (block || list.length) cls(named.v, Math.max(0, start), block ? o + 1 : o, block ? T[o].m : o, { head: text.slice(T[Math.max(0, start)].at, T[Math.min(o, T.length - 1)].at), params: list, enum: v === "enum" || (lang === "kt" && T[i - 1]?.v === "enum") });
        continue;
      }
      if (lang === "go" && v === "func") {
        let o = i + 1;
        let recv = null;
        if (T[o]?.v === "(" && T[o].m > o && T[T[o].m + 1]?.k === "id") (recv = said(T, o + 1, T[o].m)), (o = T[o].m + 1);
        if (T[o]?.k !== "id") continue;
        const name = T[o].v;
        o++;
        if (T[o]?.v === "[" && T[o].m > o) o = T[o].m + 1;
        if (T[o]?.v !== "(" || T[o].m < 0) continue;
        let k = T[o].m + 1;
        while (k < T.length && T[k].v !== "{" && T[k].k !== "nl") k = T[k].m > k ? T[k].m + 1 : k + 1;
        if (T[k]?.v !== "{" || T[k].m < 0) continue;
        const r = recv ? /^(\w+)?\s*\*?\s*(\w+)/.exec(recv.replace(/\*/g, " ")) : null;
        fn(name, i, k + 1, T[k].m, params(T, lang, o), { recv: r?.[1] ?? null, cls: r ? { name: r[2], head: "", params: [] } : null });
        i = k;
        continue;
      }
      if (lang === "php" && v === "function") {
        const n = T[i + 1]?.v === "&" ? i + 2 : i + 1;
        if (T[n]?.k !== "id" || T[n + 1]?.v !== "(" || T[n + 1].m < 0) continue;
        let k = T[n + 1].m + 1;
        while (k < T.length && T[k].v !== "{" && T[k].v !== ";") k++;
        if (T[k]?.v !== "{" || T[k].m < 0) continue;
        const start = before(i);
        fn(T[n].v, start, k + 1, T[k].m, params(T, lang, n + 1), { head: text.slice(T[start].at, t.at), ctor: T[n].v === "__construct", own: /\bstatic\b/.test(said(T, start, i)) });
        i = k;
        continue;
      }
      if (lang !== "java" && lang !== "kt") continue;
      if (T[i + 1]?.v !== "(" || T[i + 1].m < 0 || NOT_NAMES.has(v)) continue;
      let k = T[i + 1].m + 1;
      if (lang === "kt") {
        let b = i - 1;
        while (b > i - 12 && b >= 0 && T[b].v !== "fun" && /^(?:id|op)$/.test(T[b].k) && !/^[;{}()=]$/.test(T[b].v)) b--;
        if (T[b]?.v !== "fun") continue;
        if (T[k]?.v === ":") while (k < T.length && !/^(?:[{=;}]|\n)$/.test(T[k].v)) k++;
        while (T[k]?.k === "nl") k++;
        const start = before(b);
        const head = text.slice(T[start].at, T[b].at);
        if (T[k]?.v === "{" && T[k].m > k) fn(v, start, k + 1, T[k].m, params(T, lang, i + 1), { head }), (i = k);
        else if (T[k]?.v === "=") {
          let e = k + 1;
          while (e < T.length && T[e].k !== "nl" && T[e].v !== "}") e = T[e].m > e ? T[e].m + 1 : e + 1;
          fn(v, start, k + 1, e, params(T, lang, i + 1), { head, expr: true });
          i = k;
        }
        continue;
      }
      if (T[k]?.v === "throws") while (k < T.length && T[k].v !== "{" && T[k].v !== ";") k++;
      if (T[k]?.v !== "{" || T[k].m < 0) continue;
      const b = T[i - 1];
      if (!b || !(b.k === "id" || b.v === ">" || b.v === "]" || b.v === "}" || b.v === ";" || b.v === "{" || b.v === ")") || /^(?:new|return|else|throw)$/.test(b.v)) continue;
      const start = before(i);
      fn(v, start, k + 1, T[k].m, params(T, lang, i + 1), { head: text.slice(T[start].at, t.at), plain: start === i });
      i = k;
    }
  }

  // which class each function is in
  const spans = F.classes.slice().sort((a, b) => a.start - b.start);
  const open = [];
  let c = 0;
  for (const x of F.fns) {
    while (c < spans.length && spans[c].start <= x.start) open.push(spans[c++]);
    while (open.length && open.at(-1).to <= x.start) open.pop();
    if (!x.cls && lang !== "go") x.cls = open.findLast((s) => s.from <= x.start && x.start < s.to) ?? null;
    if (lang === "java" && x.cls?.name === x.name) x.ctor = true;
    if (lang === "py") {
      if (x.name === "__init__") x.ctor = true;
      if (x.cls && /^(?:self|cls)$/.test(x.params[0]?.name ?? "")) x.me = x.params.shift().name;
    }
    F.skip.set(x.start, x.to);
  }
  F.top = { F, name: "", start: 0, from: 0, to: T.length, params: [], cls: null, head: "", ctor: false, state: 0, sum: null, checks: null, derives: [], isTop: true };
  return F;
}

// ------------------------------------------------------------------------------------------------- what a value is

/**
 * A value: { p: Piece[], f: Map(key -> value) | null, list: value[] | null, ty, n, ... }. A piece: { s } fixed text, { u }
 * not known, or { o: origin, via } with `via` the names it went by, [function, key][]: a test of any of them stops it.
 * An origin: { k: "visitor", key, at, fn, seg, url }, { k: "param", i, path }, { k: "field", name }, { k: "stored", col, of }.
 */
const V = (p, o) => ({ p, f: null, list: null, ty: null, n: null, vobj: false, req: null, me: false, ...o });
const U = V([{ u: true }]);
const lit = (s) => V([{ s }]);
const known = (n) => V([{ u: true }], { n });
const live = (v) => v.p.some((x) => x.o && x.o.k !== "stored");
const any = (v) => live(v) || (!!v.f && [...v.f.values()].some(any)) || (!!v.list && v.list.some(any));
const MAX = 60;
const join = (...vs) => {
  const p = [];
  for (const v of vs) for (const x of flat(v)) if (p.length < MAX) p.push(x);
  return V(p.length ? p : [{ s: "" }]);
};
/** A value as one text: a list's items one after the other. */
const flat = (v) => (v.list ? v.list.slice(0, 40).flatMap((x) => (v.buf ? flat(x) : [...flat(x), { s: " " }])).slice(0, MAX) : v.p);
/** A text that grows: StringBuilder, strings.Builder, bytes.Buffer. */
const BUFFER = /^(?:StringBuilder|StringBuffer|Builder|Buffer)$/;
const buffer = (ty, first = []) => V([{ u: true }], { ty, buf: true, list: first });
/** One of several values: the one a stranger can decide, when there is one. */
const choose = (vs) => vs.find(any) ?? vs.find((v) => v.p.some((x) => x.o)) ?? vs.find((v) => v.p.every((x) => x.s !== undefined)) ?? vs[0] ?? U;
const constant = (v) => !v.list && v.p.every((x) => x.s !== undefined);
const words = (p) => p.map((x) => x.s ?? " ? ").join("");
const textOf = (v) => (constant(v) ? words(v.p) : null);

const mark = (C, v, key) => {
  if (!v.p.some((x) => x.o)) return v;
  return { ...v, p: v.p.map((x) => (x.o ? { ...x, via: [...x.via.slice(-10), [C.fn, key]] } : x)) };
};
const visitor = (C, i, key, name, o = {}) => V([{ o: { k: "visitor", key: name, at: i, fn: C.fn, seg: !!o.seg, url: !!o.url }, via: [[C.fn, key]] }], { vobj: !!o.vobj, only: !!o.only, ty: o.ty ?? null, decl: o.decl ?? null });

// what gives back the same text it was given
const SAME = set(`str unquote unquote_plus urllib.parse.unquote parse.unquote bytes b64decode base64.b64decode base64.urlsafe_b64decode json.loads
  text sqlalchemy.text sa.text db.text Path pathlib.Path PurePath os.path.abspath os.path.normpath os.path.realpath os.path.expanduser io.BytesIO BytesIO io.StringIO StringIO
  urlparse urlsplit parse.urlparse parse.urlsplit urllib.parse.urlparse urllib.parse.urlsplit furl yarl.URL URL httpx.URL urllib.request.Request request.Request RawSQL literal_column
  trim rtrim ltrim substr mb_substr mb_strimwidth strip_tags nl2br strtolower strtoupper ucfirst lcfirst strval stripslashes urldecode rawurldecode base64_decode json_decode mb_strtolower realpath nl2br html_entity_decode DB.raw Expression Uri
  String Arel.sql URI URI.parse Addressable.URI.parse URI.decode_www_form_component CGI.unescape Base64.decode64 Base64.strict_decode64 Base64.urlsafe_decode64 JSON.parse Pathname StringIO.new File.expand_path
  strings.TrimSpace strings.ToLower strings.ToUpper strings.Trim strings.TrimRight strings.TrimLeft strings.TrimPrefix strings.TrimSuffix string filepath.Clean path.Clean url.Parse url.PathUnescape url.QueryUnescape bytes.NewReader strings.NewReader bytes.NewBufferString
  String.valueOf Objects.requireNonNull Objects.toString Optional.ofNullable URI.create Paths.get Path.of File UriComponentsBuilder.fromUriString UriComponentsBuilder.fromHttpUrl StringReader ByteArrayInputStream Base64.getDecoder.decode InputStreamReader BufferedInputStream Uri.parse`);
const KEEP = set(`strip lstrip rstrip lower upper title capitalize casefold trim strip_tags toLowerCase toUpperCase lowercase uppercase to_s to_str downcase upcase squish chomp toString decode encode
  first presence freeze dup build GET timeout header toUri orElse orElseThrow toPath resolve expanduser absolute normalize openConnection concat read getvalue as_posix toURL toURI toAbsolutePath value stripLeading stripTrailing
  strip! downcase! String text unicode_normalize to_path orEmpty trimIndent trimMargin render_as_string String to_sym readAllBytes getBytes toByteArray readText bytes`);
const JOINS = set("os.path.join path.join File.join filepath.Join path.Join Paths.get Path.of Rails.root.join Path pathlib.Path");
const FORMATS = set("sprintf vsprintf fmt.Sprintf String.format format Kernel.format fmt.Sprint");
const READ = set("get getlist fetch dig pop setdefault getOrDefault Get getFirst input query post string cookie header require permit slice to_unsafe_h to_h with_defaults only except all getAll");
const CAST = /^(?:int|float|bool|len|round|abs|intval|floatval|boolval|count|strlen|Integer|Float|Atoi|ParseInt|ParseUint|ParseFloat|ParseBool|parseInt|parseLong|parseDouble|valueOf|UUID|fromString|to_i|to_f|toInt|toLong|toIntOrNull|toLongOrNull|Decimal|BigDecimal|date|strtotime|fromisoformat|tryFrom|from|enum|hash|md5|sha1|bin2hex|crc32)$/;

/** Strings that are filled in: "ORDER BY %s" % x, "{}".format(x), sprintf("%s", $x). A %d is a number whatever goes in. */
function filled(text, args, named) {
  const p = [];
  let n = 0;
  let from = 0;
  const re = /%(?:\((\w+)\))?[-+0-9.]*([sdifvqrxXu%])|\{(\w*)(?::[^{}\n]{0,20})?\}/g;
  for (let m; (m = re.exec(text)) && p.length < MAX; ) {
    if (m[2] === "%") continue;
    p.push({ s: text.slice(from, m.index) });
    from = m.index + m[0].length;
    const key = m[1] ?? m[3];
    const v = key && !/^\d+$/.test(key) ? named?.get(norm(key)) : args[key ? Number(key) : n++];
    if (v && !(m[2] && "dixXuf".includes(m[2]))) p.push(...flat(v));
    else p.push({ u: true });
  }
  p.push({ s: text.slice(from) });
  return V(p.filter((x) => x.s !== "").slice(0, MAX));
}

// ------------------------------------------------------------------------------------------------ the whole project

/** Where each function and type of the project is, found without taking the files apart: { fns, types }, by language. */
function indexOf(files) {
  const fns = new Map();
  const types = new Map();
  const note = (map, lang, name, file) => {
    const k = `${group(lang)} ${name}`;
    const l = map.get(k);
    if (!l) map.set(k, [file]);
    else if (l.length < 40 && l.at(-1) !== file) l.push(file);
  };
  const FN = {
    py: /\bdef[ \t]+(\w+)/g,
    rb: /\bdef[ \t]+(?:self\.)?([\w?!]+)|\bscope[ \t]+:(\w+)/g,
    go: /\bfunc[ \t]+(?:\([^()\n]{0,80}\)[ \t]*)?(\w+)/g,
    php: /\bfunction[ \t]+&?(\w+)/g,
    java: /[\w>\]][ \t]+([a-zA-Z]\w*)[ \t]?\(/g,
    kt: /\bfun[ \t]+(?:<[^<>\n]{0,60}>[ \t]*)?(?:\w+\.)?(\w+)/g,
  };
  for (const [file, { lang, text }] of files) {
    for (const m of text.matchAll(FN[lang])) note(fns, lang, m[1] ?? m[2], file);
    for (const m of text.matchAll(lang === "go" ? /^[ \t]*(?:type[ \t]+)?(\w+)[ \t]+struct\b/gm : /\b(?:class|record|interface|enum|object|module|trait)[ \t]+(?:class[ \t]+)?(\w+)/g)) note(types, lang, m[1], file);
  }
  return { fns, types };
}

const open = (R, file) => {
  if (!R.open.has(file)) {
    const x = R.files.get(file);
    R.open.set(file, x ? outline(file, x.text) : null);
  }
  return R.open.get(file);
};

/** A class of the project: { F, c }, or null when there is none or more than one that could be meant. */
function classOf(R, lang, name, near) {
  if (!name) return null;
  const key = `${group(lang)} ${name}`;
  const list = R.index.types.get(key);
  if (!list || list.length > 40) return null;
  const top = near.split("/")[0];
  const hits = (list.length > 6 ? list.filter((p) => p.split("/")[0] === top) : list).map((p) => open(R, p)).filter(Boolean).flatMap((F) => F.classes.filter((c) => c.name === name).map((c) => ({ F, c })));
  return nearest(hits, near);
}
/** Of several things with one name, the one in the folder nearest to `file`; null when two are as near. */
function nearest(list, file) {
  if (list.length < 2) return list[0] ?? null;
  const a = file.split("/");
  const far = (x) => {
    if (x.F.file === file) return 99;
    const b = x.F.file.split("/");
    let n = 0;
    while (n < a.length - 1 && n < b.length - 1 && a[n] === b[n]) n++;
    return n;
  };
  const all = list.map(far);
  const best = Math.max(...all);
  return all.indexOf(best) === all.lastIndexOf(best) ? list[all.indexOf(best)] : null;
}

const TEXT_TYPE = /^(?:final\s*)?(?:(?:typing\.)?(?:Optional|Annotated|Union|List|Sequence|Iterable|Set)\[|\?|\*|\[\]|List<|Set<|Collection<|Optional<|java\.lang\.)*(?:str|String|CharSequence|string|mixed|array|Any|any|object|Object|dict|Dict|Mapping|Map|HashMap|bytes|byte|iterable|HttpUrl|AnyUrl|AnyHttpUrl|URI|URL|Path|File|InputStream|url\.Values|url\.URL|map|Uri|uri)\b/;
/** Java and Kotlin: what stands on a parameter or a field and says nothing about what the text may be. */
const PLAIN_NOTE = /^(?:(?:Request|Query|Path|Form|Header|Cookie|Bean|Matrix|Rest)Param|Request(?:Body|Header|Part)|(?:Path|Matrix)Variable|CookieValue|QueryValue|ModelAttribute|DefaultValue|Not(?:Null|Blank|Empty)|Non[Nn]ull|Null(?:able|Unmarked)|Size|Length|Min|Max|Valid|Validated|Parameter|Api(?:Param|ModelProperty)|Schema|Json\w*|Serial\w*|Column|Lob|Id|Getter|Setter|Builder|Default|Override|Deprecated|SuppressWarnings|Body|Part|Header|Query|Field|Param|Hidden|JvmField|Autowired|Name|Named)$/;
/** Whether one of the annotations in `text` is of a kind that may look at the value: @Pattern, @OneOf, one of the app's own. */
const noted = (text) => [...text.replace(/"[^"\n]*"/g, "").matchAll(/@(?:\w+:)?(?:\w+\.)*(\w+)/g)].some((m) => !PLAIN_NOTE.test(m[1]));

const URL_TYPE = /\b(?:HttpUrl|AnyUrl|AnyHttpUrl|URL|URI|url\.URL|URLField)\b/;

/** Go: whether the rules in a field's tags only ask that there is something, and how long it is. */
const TAG_WEAK = (l) => [...l.matchAll(/\b(?:binding|validate|valid):"([^"\n]{0,400})"/g)].every((m) => m[1].split(",").every((r) => /^(?:-|required\w*|omitempty|omitnil|dive|structonly|(?:min|max|len|gte?|lte?)=.*|url|uri|http_url|)$/.test(r.trim())));

/** What a field of a type may hold: "text", "url" (an address, checked for its shape only), or null for anything else. */
function fieldOf(R, F, type, key, decl = null) {
  const lang = F.lang;
  let body = decl;
  if (!body) {
    const h = classOf(R, lang, type, F.file);
    if (!h || h.c.enum || /@\w*(?:Valid(?!ated\b)|Allowed|Safe|Check|Constraint)\w*/.test(h.c.head) || ownAsks(h).has(norm(key))) return null;
    const T = h.F.T;
    const a = T[Math.min(h.c.start, T.length - 1)]?.at ?? 0;
    body = h.F.text.slice(a, Math.min(T[Math.min(h.c.to, T.length - 1)]?.end ?? a, a + 6000));
  }
  const word = (re) => body.split("\n").find((l) => re.test(l)) ?? "";
  const w = key.replace(/[^\w]/g, "");
  if (!w) return null;
  if (lang === "py") {
    if (new RegExp(`(?:validator|validates)\\(\\s*[^)\\n]{0,80}["']${w}["']|def (?:clean|validate)_${w}\\b|def (?:clean|validate)\\(|model_validator|root_validator`).test(body)) return null;
    const form = word(new RegExp(`^\\s+${w}\\s*=\\s*(?:\\w+\\.)?\\w*Field\\(`));
    if (form) return /validators\s*=|choices\s*=|Regexp|AnyOf|Regex|Choice|Select|Integer|Float|Decimal|Date|Boolean|Slug|Email|UUID|Enum/.test(form.replace(/validators\s*=\s*\[\s*(?:(?:DataRequired|InputRequired|URL|Length|Optional)\([^)]{0,60}\)[\s,]*)*\]/, "")) ? null : /URLField/.test(form) ? "url" : /(?:Char|String|Text|TextArea|JSON)Field/.test(form) ? "text" : null;
    const l = word(new RegExp(`^\\s+${w}\\s*:`));
    if (!l || /pattern\s*=|regex\s*=|Literal|Enum|constr|Validator|Predicate/.test(l)) return null;
    const t = l.slice(l.indexOf(":") + 1).trim();
    return URL_TYPE.test(t) ? "url" : TEXT_TYPE.test(t) ? "text" : null;
  }
  if (lang === "go") {
    const l = word(new RegExp(`^\\s*(?:\\w+,\\s*)*${w}\\b[\\s,\\w]*?\\s+\\S`, "i"));
    if (!l || !TAG_WEAK(l)) return null;
    const t = l.replace(/^\s*[\w, ]*?\s+(?=[\w*[\]])/, "").trim();
    return /^(?:\*|\[\])*(?:string|any|interface)\b/.test(t) || /^\s*\w+\s+(?:\*|\[\])*string\b/.test(l) ? "text" : null;
  }
  const re = new RegExp(`\\b(?:String|URL|URI|string|mixed)\\??\\s+\\$?${w}\\b|\\b${w}\\s*:\\s*(?:String|URL|URI)\\b`, "i");
  const list = body.split(/\n/);
  const n = list.findIndex((l) => re.test(l));
  if (n < 0) return null;
  // its annotations: on its own line, and on the lines above it up to the field before
  let around = list[n];
  for (let k = n - 1; k >= 0 && k > n - 8 && /^\s*(?:@|\*|\/|\)|"|regexp|message)/.test(list[k]) && !/;\s*$/.test(list[k]); k--) around = `${list[k]} ${around}`;
  return noted(around) ? null : "text";
}

const GENERIC = set("get find save update create run call send open read write all first where order filter delete add set list show index handle execute query process build make load store fetch search render main init close apply start stop put post test check parse format up down name id key value values keys items count exists map");
const lastOf = (n) => (n ? n.slice(Math.max(n.lastIndexOf("."), n.lastIndexOf("\\")) + 1).replace(/^[$@]+/, "") : "");
const dirOf = (p) => p.slice(0, p.lastIndexOf("/") + 1);
const baseOf = (p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.\w+$/, "");
const escaped = (x) => x.replace(/[$\\.*+?^{}()|[\]]/g, "\\$&");

/** The type a name is declared with in this file, from its own words: "private final PhotoFetcher photos". */
function declared(F, name) {
  const w = lastOf(name);
  if (!w || !/^\w+$/.test(w)) return null;
  if (!F.types.has(w)) {
    const re = {
      java: `\\b([A-Z]\\w*)(?:<[^<>\\n]{0,80}>)?[ \\t]+${w}\\b`,
      php: `(?<![\\w\\\\$])(?!(?:public|private|protected|static|readonly|var|return|as|echo|new|global|and|or)[ \\t])([\\w\\\\]+)[ \\t]+\\$${w}\\b|\\$(?:this->)?${w}[ \\t]*=[ \\t]*\\(?new[ \\t]+([\\w\\\\]+)`,
      go: `\\b${w}[ \\t]+\\*?(?:\\w+\\.)?([A-Z]\\w*)\\b|\\b${w}[ \\t]*:?=[ \\t]*&?(?:\\w+\\.)?(?:New)?([A-Z]\\w*)[({]`,
      kt: `\\b${w}[ \\t]*:[ \\t]*([A-Z]\\w*)|\\b${w}[ \\t]*=[ \\t]*([A-Z]\\w*)\\(`,
      py: `\\b${w}[ \\t]*:[ \\t]*["']?([A-Z]\\w*)|\\b${w}[ \\t]*=[ \\t]*(?:\\w+\\.)?([A-Z]\\w*)\\(`,
      rb: `@?${w}[ \\t]*(?:\\|\\|)?=[ \\t]*([A-Z][\\w:]*)\\.new\\b`,
    }[F.lang];
    const m = new RegExp(re).exec(F.text);
    F.types.set(w, m ? lastOf((m[1] ?? m[2]).replace(/::/g, ".")) : null);
  }
  return F.types.get(w);
}

/** The function of the project a call means: { x, shift }, or null when it cannot be told. */
function target(C, recv, name, count) {
  const { R, F } = C;
  const { lang } = F;
  const g = group(lang);
  const find = (n) => {
    const list = R.index.fns.get(`${g} ${n}`);
    if (!list) return [];
    const top = F.file.split("/")[0];
    const near = list.length > 12 ? list.filter((p) => p.split("/")[0] === top).slice(0, 12) : list;
    return near.map((p) => open(R, p)).filter(Boolean).flatMap((f) => f.fns.filter((x) => x.name === n));
  };
  const fits = (x) => count <= x.params.length || x.params.some((p) => p.star);
  // (Ruby: self.call and call of one class are told apart by who is asked)
  const own = lang === "rb" && !!recv?.n && !recv.ty && !recv.me;
  const one = (list) => {
    const l = list.length === 2 && lang === "rb" ? list.filter((x) => x.own === own) : list;
    const x = nearest(l, F.file);
    return x ? { x, shift: 0 } : null;
  };
  let all = find(name).filter(fits);
  if (lang === "php" && recv && !recv.me) {
    // a query scope of a model: scopeSorted($query, ...) is called as ->sorted(...)
    const scopes = find(`scope${name[0].toUpperCase()}${name.slice(1)}`);
    if (scopes.length && !all.length) {
      const n = lastOf(recv.n?.split(".")[0] ?? "") || recv.ty;
      const mine = scopes.filter((x) => x.cls?.name === n);
      const hit = one(mine.length ? mine : scopes);
      return hit ? { x: hit.x, shift: 1 } : null;
    }
  }
  if (!all.length) return null;
  if (!recv) {
    const here = all.filter((x) => x.F === F);
    if (lang === "py" || lang === "php") {
      const plain = here.filter((x) => !x.cls);
      if (plain.length) return one(plain);
      all = all.filter((x) => !x.cls);
      if (lang === "php") return one(all);
      return one(all.filter((x) => imports(F, x.F.file, name)));
    }
    if (lang === "go") return one(all.filter((x) => !x.cls && dirOf(x.F.file) === dirOf(F.file)));
    const mine = here.filter((x) => x.cls && x.cls.name === C.fn.cls?.name);
    if (mine.length) return one(mine);
    if (lang === "rb") return one(all.filter((x) => !x.cls || /^Application|Concern|Helper|Base|able$/.test(x.cls.name) || new RegExp(`\\b(?:include|extend)[ \\t]+(?:\\w+::)*${x.cls.name}\\b`).test(F.text)));
    if (lang === "kt") return one(all.filter((x) => !x.cls));
    return one(all.filter((x) => new RegExp(`\\bimport[ \\t]+static[ \\t]+[\\w.]*\\b${x.cls?.name ?? "\\u0000"}\\b`).test(F.text)));
  }
  if (recv.me) {
    const mine = all.filter((x) => x.cls?.name === C.fn.cls?.name && (lang === "go" ? dirOf(x.F.file) === dirOf(F.file) : x.F === F));
    return mine.length ? one(mine) : one(all.filter((x) => x.cls && new RegExp(`\\b${x.cls.name}\\b`).test(`${C.fn.cls?.head ?? ""} ${lang === "php" || lang === "rb" ? F.text.slice(0, 20_000) : ""}`)));
  }
  const inClass = (type) => {
    const t = lastOf(type.replace(/::/g, "."));
    const exact = all.filter((x) => x.cls?.name === t);
    if (exact.length) return exact;
    return all.filter((x) => x.cls && (x.cls.name === `${t}Impl` || x.cls.name === `Default${t}` || new RegExp(`(?:implements|extends|:|<)[^{]{0,200}\\b${escaped(t)}\\b`).test(x.cls.head)));
  };
  const nameless = lastOf(recv.n);
  if (recv.ty) {
    const hit = one(inClass(recv.ty));
    if (hit) return hit;
  }
  if (!nameless) {
    const s = all.length === 1 && (all[0].scope || (!GENERIC.has(name) && all[0].params.length >= count));
    return s ? { x: all[0], shift: 0 } : null;
  }
  const stat = one(inClass(nameless));
  if (stat) return stat;
  if (lang === "py") {
    const mod = all.filter((x) => !x.cls && baseOf(x.F.file) === nameless);
    if (mod.length) return one(mod.length > 1 ? mod.filter((x) => dirOf(x.F.file) === dirOf(F.file)) : mod);
    const as = new RegExp(`\\bimport[ \\t]+([\\w.]+)[ \\t]+as[ \\t]+${nameless}\\b`).exec(F.text)?.[1];
    if (as) return one(all.filter((x) => !x.cls && baseOf(x.F.file) === lastOf(as)));
  }
  if (lang === "go") {
    const pkg = all.filter((x) => !x.cls && dirOf(x.F.file).split("/").at(-2) === nameless);
    if (pkg.length) return one(pkg);
  }
  const type = declared(F, nameless);
  if (type) {
    const hit = one(inClass(type));
    if (hit) return hit;
  }
  const w = norm(nameless).replace(/ies$/, "y").replace(/([^s])s$/, "$1");
  const close = all.filter((x) => {
    const n = norm(x.cls?.name ?? "").replace(/([^s])s$/, "$1");
    return n && w.length > 2 && (n === w || n.endsWith(w) || w.endsWith(n) || (n.startsWith(w) && w.length > 4));
  });
  if (close.length === 1) return { x: close[0], shift: 0 };
  return all.length === 1 && (all[0].scope || (!GENERIC.has(name) && !!all[0].cls && all[0].cls.name !== C.fn.cls?.name)) && !type ? { x: all[0], shift: 0 } : null;
}

/** Whether a Python file takes `name` from the other file: from .queries import name, or everything of it. */
function imports(F, file, name) {
  const mod = file.endsWith("/__init__.py") ? baseOf(file.slice(0, -12)) : baseOf(file);
  for (const m of F.text.matchAll(/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]{0,2000}\)|[^\n]{1,400})/gm)) {
    if (m[1].replace(/^\.+/, "").split(".").at(-1) !== mod && !(/^\.+$/.test(m[1]) && file.endsWith("/__init__.py"))) continue;
    if (/\*/.test(m[2]) || new RegExp(`\\b${name}\\b`).test(m[2])) return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------------------ what a visitor sent

const PY_REQ = set("args form values GET POST query_params json data files cookies headers path_params body query match_info FILES COOKIES META PUT view_args get_json get_data post read raw_post stream");
const PHP_READ = set("input query get post string str cookie header json all only except collect getContent getQueryParams getParsedBody getGet getPost getVar getJSON getGetPost request headers cookies getHeaderLine getCookieParams toArray");
const PHP_NOT = set("user method path url ip session route fullUrl is routeIs ajax wantsJson expectsJson isMethod secure host getHost getMethod userAgent file hasFile files bearerToken fingerprint merge boolean integer float date enum filled has missing server attributes safe validated fullUrlWithQuery getUri getClientIp getPathInfo root schemeAndHttpHost");
const GO_CTX = set("Query DefaultQuery Param PostForm DefaultPostForm GetQuery GetHeader QueryParam FormValue Params Cookie Body BodyRaw GetRawData QueryArray Cookies Get QueryParams");
const JAVA_REQ = set("getParameter getHeader getQueryString getParameterMap getParameterValues getInputStream getReader queryParam pathVariable");
const RULES_WEAK = /^(?:nullable|required|sometimes|string|filled|present|bail|url|active_url|max:\d+|min:\d+|between:[\d,]+|size:\d+|starts_with:https?:\/\/.*|array|)$/;

/** One rule of a Laravel form: true when it lets any text through. */
const lets = (v) => {
  const all = v.list ? v.list : [v];
  return all.every((x) => {
    const t = textOf(x);
    return t !== null && t.split("|").every((r) => RULES_WEAK.test(r.trim()));
  });
};

/** What reading `name` of the request gives. `args`: null for a property. */
function fromRequest(C, v, name, args, i) {
  const { lang } = C.F;
  const key = `${v.n ?? "request"}.${args?.[0] && textOf(args[0].v) !== null && args[0].v.p.length ? norm(textOf(args[0].v)) : norm(name)}`;
  const first = args?.[0] ? textOf(args[0].v) : null;
  const all = (o) => visitor(C, i, key, null, { vobj: true, ...o });
  if (lang === "py" && (name === "files" || name === "FILES")) return V([{ u: true }], { files: true, n: "files" });
  if (lang === "py") return PY_REQ.has(name) ? all() : name === "rel_url" ? { ...v, n: "request.rel_url" } : U;
  if (lang === "php") {
    if (name === "validate" || name === "validated" || name === "safe") {
      const rules = args?.find((a) => a.v.f)?.v.f;
      if (rules) return V([{ u: true }], { f: new Map([...rules].map(([k, r]) => [k, lets(r) ? visitor(C, i, `${v.n}.${k}`, k) : U])) });
      if (!v.form) return U;
      if (first !== null && name === "validated") return lets(rulesOf(C, v.form, first)) ? visitor(C, i, `${v.n}.${norm(first)}`, first) : U;
      return V([{ u: true }], { formOf: v.form });
    }
    if (PHP_NOT.has(name)) return U;
    if (args === null && name === "query") return all();
    if (args === null || PHP_READ.has(name)) {
      const k = args === null ? name : first;
      if (k !== null && args !== null && args.length === 0) return all();
      if (k === null || name === "only") return all({ only: name === "only" });
      if (v.form && !lets(rulesOf(C, v.form, k))) return U;
      return visitor(C, i, `${v.n ?? "request"}.${norm(k)}`, k);
    }
    return U;
  }
  if (lang === "go") {
    if (v.req === "ctx") {
      if (name === "Request") return V([{ u: true }], { req: "http", n: `${v.n}.request` });
      return args && GO_CTX.has(name) ? visitor(C, i, `${v.n}.${norm(first ?? name)}`, first, { seg: name === "Param" || name === "Params", vobj: first === null }) : U;
    }
    if (name === "URL") return V([{ u: true }], { req: "url", n: `${v.n}.url` });
    if (v.req === "url") return name === "Query" || name === "RawQuery" ? visitor(C, i, `${v.n}.query`, null, { vobj: true }) : U;
    if (name === "FormValue" || name === "PostFormValue") return visitor(C, i, `${v.n}.${norm(first ?? "")}`, first);
    if (name === "PathValue") return visitor(C, i, `${v.n}.${norm(first ?? "")}`, first, { seg: true });
    return /^(?:Form|PostForm|Header|Body)$/.test(name) ? all() : U;
  }
  if (lang === "rb") return /^(?:params|query_parameters|request_parameters|body|headers|GET|POST|raw_post|cookies)$/.test(name) ? all() : U;
  if (v.req === "ktor") {
    if (name === "request") return { ...v, req: "ktorRequest" };
    if (name === "parameters" || name === "receiveText" || name === "receiveParameters" || name === "queryParameters") return all({ seg: name === "parameters" });
    return U;
  }
  if (v.req === "ktorRequest") return name === "queryParameters" || name === "headers" ? all() : U;
  return args && JAVA_REQ.has(name) ? visitor(C, i, `${v.n}.${norm(first ?? name)}`, first, { vobj: first === null }) : U;
}

/** An uploaded file: only the name it came with is a text the visitor wrote. */
const upload = (C, i, n) => {
  const name = visitor(C, i, `${n}.filename`, "filename");
  return V([{ u: true }], { f: new Map([["filename", name], ["originalfilename", name]]), n });
};

/** The rule a Laravel request class has for a key; an unknown one lets nothing through. */
function rulesOf(C, type, key) {
  const h = classOf(C.R, "php", type, C.F.file);
  const shut = lit("in:x");
  const rules = h?.F.fns.find((x) => x.cls === h.c && x.name === "rules");
  if (!rules) return shut;
  analyze(C.R, rules);
  return rules.sum?.ret?.f?.get(norm(key)) ?? shut;
}

const HANDLER = {
  py: /@\s*[\w.]+\.(?:route|get|post|put|patch|delete|api_route|websocket)\s*\(/,
  java: /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b|@(?:GET|POST|PUT|PATCH|DELETE|Path|Get|Post|Put|Patch|Delete)\b/,
};
const NOT_TEXT = /pattern\s*=|regex\s*=|\bLiteral\b|\bEnum\b|Validator|Predicate|\b(?:Depends|Security|Inject)\b/;

/** What a parameter holds when the function starts. */
function given(C, p, i) {
  const { F, fn, R } = C;
  const { lang } = F;
  const start = F.T[fn.start]?.at ?? 0;
  const param = () => {
    const scalar = p.type && !TEXT_TYPE.test(p.type) && /^\??(?:u?int(?:8|16|32|64)?|integer|float(?:32|64)?|double|decimal|bool(?:ean)?|Integer|Long|long|short|Double|Boolean|UUID|uuid|BigDecimal|Int|date\w*|Date\w*|LocalDate\w*|Instant|time\.\w+|Carbon\w*|DateTime\w*)\b/.test(p.type.replace(/^(?:Optional\[|\*)/, ""));
    return scalar ? known(p.name) : V([{ o: { k: "param", i, path: "" }, via: [[fn, keyName(p.name)]] }], { ty: classy(p.type), n: p.name });
  };
  if (lang === "py") {
    if (/^(?:request|req)$/.test(p.name) && (!p.type || /(?:^|\.)(?:\w*Http)?Request$/.test(p.type))) return V([{ u: true }], { req: "http", n: p.name });
    if (p.name === "form" && fn.name === "form_valid" && fn.cls) {
      const form = /\bform_class\s*=\s*(\w+)/.exec(F.text.slice(F.T[fn.cls.start].at, F.T[Math.min(fn.cls.to, F.T.length - 1)].end))?.[1];
      if (form) return V([{ u: true }], { formOf: form, ty: form });
    }
    if (!HANDLER.py.test(fn.head)) return param();
    const path = /["']([^"']*)["']/.exec(fn.head)?.[1] ?? "";
    const flask = new RegExp(`<(?:(\\w+)(?:\\([^)]*\\))?:)?${p.name}>`).exec(path);
    if (flask) return !flask[1] || flask[1] === "string" || flask[1] === "path" ? mark(C, visitor(C, start, p.name, p.name, { seg: flask[1] !== "path" }), p.name) : known(p.name);
    if (!/\bfastapi\b|\bAPIRouter\b|\blitestar\b/.test(F.text)) return param();
    const def = p.def ? F.text.slice(F.T[p.def[0]].at, F.T[p.def[1] - 1].end) : "";
    const into = /\bDepends\(\s*(\w*)\s*\)/.exec(`${p.type} ${def}`);
    if (into) return depends(C, p, into[1] || (/^Annotated\[\s*(\w+)/.exec(p.type)?.[1] ?? classy(p.type)), start) ?? param();
    if (NOT_TEXT.test(`${p.type} ${def}`) || /^\*/.test(p.star)) return param();
    const seg = new RegExp(`\\{${p.name}\\}`).test(path);
    const t = p.type.replace(/\s*\|\s*None\b/, "").replace(/^(?:Optional|Annotated)\[\s*/, "").replace(/[\],].*$/, "").trim();
    if (/^(?:\w+\.)?UploadFile$/.test(t)) return upload(C, start, p.name);
    if (!t || t === "str" || URL_TYPE.test(t) || /^(?:dict|Any)\b/.test(t)) return visitor(C, start, p.name, p.name, { seg, url: URL_TYPE.test(t), vobj: /^(?:dict|Any)\b/.test(t) });
    if (/^[A-Z]\w+$/.test(t) && /\bBaseModel\b|\bSQLModel\b|Schema\b|Struct\b/.test(classOf(R, "py", t, F.file)?.c.head ?? "")) return visitor(C, start, p.name, null, { vobj: true, ty: t });
    return known(p.name);
  }
  if (lang === "php") {
    const t = lastOf(p.type.replace(/\\/g, "."));
    if (/Request(?:Interface)?$/.test(t) || (!t && /^\$req(?:uest)?$/.test(p.name))) return V([{ u: true }], { req: "http", n: p.name, form: /^(?:Request|\w*RequestInterface)$/.test(t) || !t ? null : t });
    return param();
  }
  if (lang === "go") {
    if (/\*?http\.Request$/.test(p.type)) return V([{ u: true }], { req: "http", n: p.name });
    if (/(?:gin\.Context|echo\.Context|fiber\.Ctx)$/.test(p.type)) return V([{ u: true }], { req: "ctx", n: p.name });
    return param();
  }
  if (lang === "java" || lang === "kt") {
    if (/\b(?:HttpServletRequest|ServerHttpRequest|WebRequest|ServerRequest)\b/.test(p.type)) return V([{ u: true }], { req: "http", n: p.name });
    if (!HANDLER.java.test(fn.head)) return param();
    if (noted(p.head)) return known(p.name);
    if (/^(?:final )?(?:MultipartFile|FilePart)\b/.test(p.type)) return upload(C, start, p.name);
    const seg = /@(?:PathVariable|PathParam)\b/.test(p.head);
    if (/^(?:final )?(?:Optional<)?(?:String|URI|URL)\b\??/.test(p.type)) return visitor(C, start, p.name, p.name, { seg });
    if (/^(?:Map|JsonNode|MultiValueMap)\b/.test(p.type) && /@Request(?:Body|Param)\b/.test(p.head)) return visitor(C, start, p.name, null, { vobj: true });
    const h = classOf(R, lang, classy(p.type), F.file);
    if (h && !h.c.enum && !/@(?:Service|Component|Repository|Entity|Controller)\b/.test(h.c.head)) return visitor(C, start, p.name, null, { vobj: true, ty: h.c.name });
    return known(p.name);
  }
  return param();
}
/** FastAPI's Depends(X): X is made or called with what the visitor sent under the names of its own parameters. Or null. */
function depends(C, p, name, start) {
  const { R, F } = C;
  if (!name) return null;
  const h = classOf(R, "py", name, F.file);
  if (h && /\bBaseModel\b/.test(h.c.head)) return visitor(C, start, p.name, null, { vobj: true, ty: h.c.name });
  const x = h ? h.F.fns.find((f) => f.ctor && f.cls === h.c) : R.index.fns.has(`py ${name}`) ? target(C, null, name, 0)?.x : null;
  // (a dataclass: its fields are the parameters)
  if (h && !x) return /\bdataclass\b/.test(h.c.head) ? visitor(C, start, p.name, null, { vobj: true, ty: h.c.name }) : null;
  if (!x) return null;
  const T = x.F.T;
  const args = x.params.flatMap((q) => {
    const def = q.def ? x.F.text.slice(T[q.def[0]].at, T[q.def[1] - 1].end) : "";
    const t = q.type.replace(/\s*\|\s*None\b/, "").replace(/^(?:Optional|Annotated)\[\s*/, "").replace(/[\],].*$/, "").trim();
    return !q.star && t === "str" && !NOT_TEXT.test(`${q.type} ${def}`) ? [{ key: q.name, v: visitor(C, start, `${p.name}.${q.name}`, q.name), ref: null }] : [];
  });
  if (!args.length) return null;
  if (h) return made(C, h, args);
  analyze(R, x);
  return x.state === 2 && x.sum.ret ? fill(C, x.sum.ret, bound(x, args, 0, C), null) : null;
}
const classy = (t) => /(?:^|[^\w])([A-Z]\w*)(?:<.*>)?\]?\??$/.exec(t ?? "")?.[1] ?? null;

// --------------------------------------------------------------------------------------------- whether it was checked

const keyName = (n) => n;
const MEMBER = set(". -> ?-> &. ?. ::");
const ASK = /^(?:getOrDefault|in_array|array_key_exists|array_search|include\?|member\?|cover\?|key\?|has_key\?|exclude\?|containsKey|contains|Contains|ContainsAny|IndexFunc|fullmatch|preg_match|MatchString|matcher|matches|match\?|equals|equalsIgnoreCase|EqualFold|ctype_\w+|column_exists\?|hasColumn|hasattr|getattr|index)$/;
const ASKS = /valid|check(?!_?(?:out|box|sum|call))|verif|allow|(?<!un)safe|permitted|ensure|assert|sanit|guard|whitelist|trusted|restrict|forbid|reject|is_?public|is_?internal|is_?private/i;
const ASK_OF = set("in? match match? matches start_with? startswith starts_with? startsWith endsWith endswith end_with? equals equalsIgnoreCase isalnum isalpha isdigit isidentifier isdecimal isnumeric contains include? fullmatch");
const EQUAL = set("== != === !== <=> =~ !~");
const SCHEME = /^(?:https?|ftp|file|data|)(?::(?:\/\/)?)?$/i;

/** The name that starts at `i`, with what follows it: { key, end, method, look }. `look`: where to read on, inside the brackets of COLUMNS.get(sort). */
function chainAt(T, i, lang) {
  let root = T[i].v;
  let k = i + 1;
  const segs = [];
  let method = null;
  let look = 0;
  if (/^(?:self|\$this|this)$/.test(root) && MEMBER.has(T[k]?.v) && T[k + 1]?.k === "id") (root = `@${norm(T[k + 1].v)}`), (k += 2);
  else if (root[0] === "@") root = `@${norm(root)}`;
  for (let go = 0; go < 8; go++) {
    const t = T[k];
    if (!t || t.k !== "op") break;
    if (MEMBER.has(t.v) && !(lang === "php" && t.v === ".") && T[k + 1]?.k === "id") {
      const name = T[k + 1].v;
      const call = T[k + 2]?.v === "(" && T[k + 2].m > 0 ? T[k + 2] : null;
      if (ASK_OF.has(name)) {
        method = name;
        break;
      }
      const only = call && (call.m === k + 4 || (T[k + 4]?.v === "," && READ.has(name))) && /^(?:str|sym)$/.test(T[k + 3].k) ? T[k + 3].v : null;
      if (call && call.m > k + 3 && only === null && !READ.has(name)) break;
      if (call && call.m > k + 3 && only === null) look ||= k + 2;
      segs.push(norm(only ?? name.replace(/^get(?=[A-Z])/, "")));
      k = call ? call.m + 1 : k + 2;
    } else if (t.v === "[" && t.m === k + 2 && /^(?:str|sym)$/.test(T[k + 1].k)) {
      segs.push(norm(T[k + 1].v));
      k = t.m + 1;
    } else break;
  }
  return { key: [root, ...segs].join("."), end: k, method, look: look || k - 1 };
}

const LENGTH = /^(?:len|count|strlen|mb_strlen|round|abs)$/;
/** Functions that do something with a value, or only look whether there is one: no check of what it says. */
const DOES = /^(?:empty|isset|is_null|is_string|is_array|isinstance|type|all|any|not|null|nil\?|blank\?|present\?|print|filter_var|is(?:Not)?(?:Null|Blank|Empty)\w*|isNullOr\w+|hasText|hasLength|nonNull|URI|URL)$|^(?:len|count|strlen|mb_strlen)$|exist/i;
const VERB = /^(?:[sS]end|[fF]etch|[rR]un|[dD]ownload|[uU]pload|[sS]ave|[iI]mport|[lL]oad|[oO]pen|[rR]ead|[wW]rite|[gG]et|[sS]et|[fF]ind|[sS]earch|[cC]all|[pP]ost|[pP]ut|[pP]ing|[eE]xec|[eE]xecute|[qQ]uery|[sS]tart|[pP]rocess|[cC]reate|[uU]pdate|[dD]elete|[rR]emove|[iI]nsert|[rR]ender|[cC]onvert|[bB]uild|[mM]ake|[cC]opy|[mM]ove|[lL]og|[pP]arse|[dD]ecode|[bB]ind)(?![a-z])/;
/** Whether the call whose name is at `i` is what a condition asks: if not sort_ok(sort). */
function asked(T, i) {
  let k = i - 1;
  while (k > 1 && T[k].k === "op" && MEMBER.has(T[k].v) && T[k - 1].k === "id") k -= 2;
  const t = T[k];
  if (!t) return false;
  if (t.v === "(") return /^(?:if|elseif|while)$/.test(T[k - 1]?.v ?? "");
  return t.k === "id" ? /^(?:if|elif|elsif|unless|not|and|or|assert)$/.test(t.v) : /^(?:!|&&|\|\|)$/.test(t.v ?? "");
}

/** What the function tests: { key, scheme }[]. `scheme`: only whether an address starts with http. */
function checksOf(fn) {
  if (fn.checks) return fn.checks;
  const { T, lang } = fn.F;
  const out = [];
  const lits = (a, b) => {
    const l = [];
    for (let i = Math.max(a, 0); i < b && i < T.length && T[i].k !== "nl" && !/^[;{]$/.test(T[i].v ?? ""); i++) {
      if (T[i].k === "str") l.push(...(T[i].words ?? [T[i].v ?? "?"]));
      else if (T[i].k === "id" && (/^[A-Z][A-Z_]+$/.test(T[i].v) || /allow|host/i.test(T[i].v))) l.push("?");
    }
    return l;
  };
  const add = (key, l) => out.push({ key, scheme: l.length > 0 && l.every((s) => SCHEME.test(s)) || (/\.scheme$|\.protocol$/.test(key) && !l.includes("?")) });
  for (let i = fn.from; i < fn.to; i++) {
    const t = T[i];
    if (t.k !== "id") continue;
    const prev = T[i - 1];
    if (prev?.k === "op" && MEMBER.has(prev.v) && !(lang === "php" && prev.v === ".")) continue;
    if (T[i + 1]?.v === "(" && t.v[0] !== "$") continue;
    const { key, end, method, look } = chainAt(T, i, lang);
    const next = T[end];
    if (method) add(key, lits(end, end + 10));
    else if (next?.k === "id" && (next.v === "in" || (next.v === "not" && T[end + 1]?.v === "in")) && prev?.v !== "for" && !(prev?.v === "," && T[i - 3]?.v === "for") && lang !== "rb") add(key, [...lits(end, end + 14), ...(lits(end, end + 14).length ? [] : ["?"])]);
    else if (next?.k === "op" && EQUAL.has(next.v) && (T[end + 1]?.k === "re" || (T[end + 1]?.k === "str" && T[end + 1].v !== ""))) add(key, T[end + 1].k === "re" ? [/^\/\\?[A^]?https\?:/.test(T[end + 1].v) ? "http" : "?"] : [T[end + 1].v ?? "?"]);
    else if (prev?.k === "op" && EQUAL.has(prev.v) && T[i - 2]?.k === "str" && T[i - 2].v !== "") add(key, [T[i - 2].v ?? "?"]);
    else if (prev?.k === "id" && /^(?:switch|match|case|when)$/.test(prev.v)) add(key, ["?"]);
    let p = t.p;
    for (let up = 0; up < 3 && p >= fn.from; up++) {
      const o = T[p];
      const c = T[p - 1];
      if (o.v === "[" && c && (c.k === "id" || c.v === ")" || c.v === "]") && c.end === o.at && up === 0 && o.m === end) {
        add(key, ["?"]);
        break;
      }
      if (o.v !== "(") break;
      if (next?.v === ":=" && /^(?:in|not|==|!=)$/.test(T[o.m + 1]?.v ?? "")) {
        add(key, ["?"]);
        break;
      }
      if (c?.k === "id") {
        const app = /^(?:switch|match|when)$/.test(c.v);
        if (app || ASK.test(c.v) || (ASKS.test(c.v) && !/^(?:validate|form_valid)$/.test(c.v)) || (CAST.test(c.v) && !LENGTH.test(c.v)) || (!DOES.test(c.v) && !VERB.test(c.v) && asked(T, p - 1)) || (/^(?:match|search|test)$/.test(c.v) && /^(?:re|regex|[A-Z][A-Z0-9_]*)$/.test(T[p - 3]?.v ?? "")) || /^(?:HasPrefix|HasSuffix|str_starts_with|str_ends_with|strpos|stripos|str_contains|strncmp|preg_replace)$/.test(c.v)) {
          const l = [...lits(p + 1, Math.min(o.m, p + 24)), ...(/^equals/.test(c.v) && T[p - 3]?.k === "str" ? [T[p - 3].v] : [])];
          add(key, l.length ? l : ["?"]);
          break;
        }
        // strtolower($direction) === 'desc'
        const after = T[o.m + 1];
        if (after?.k === "op" && EQUAL.has(after.v) && T[o.m + 2]?.k === "str" && T[o.m + 2].v !== "") {
          add(key, [T[o.m + 2].v ?? "?"]);
          break;
        }
      }
      p = o.p;
    }
    i = Math.max(i, Math.min(look, fn.to));
  }
  // a name made from this one was tested: this one was too
  for (let go = 0; go < 4; go++) {
    const n = out.length;
    for (const { to, from } of fn.derives) for (const c of out.slice(0, n)) if (covers(c.key, to)) for (const f of from) {
      const k = c.key.startsWith(`${to}.`) ? f + c.key.slice(to.length) : f;
      if (out.length < 600 && !out.some((x) => x.key === k && x.scheme === c.scheme)) out.push({ key: k, scheme: c.scheme });
    }
    if (out.length === n) break;
  }
  return (fn.checks = out);
}
const covers = (checked, key) => checked === key || checked.startsWith(`${key}.`) || (key.startsWith(`${checked}.`) && !/^(?:\$?req(?:uest)?|r|c|ctx|params)$/.test(checked));

const GUARDS = {
  "fetch-flow": /allow(?!_?redirects?|_?url_fopen|ed_?methods)\w*|whitelist|ssrf|is_?private|is_?global|is_?loopback|isSiteLocal|getaddrinfo|gethostby|LookupIP|LookupHost|InetAddress|trusted|deny_?list|block_?list|blocked|public_?(?:host|address|ip|url)|Resolv\b|IPAddr/i,
  "file-flow": /is_?relative_to|relative_to\(|commonpath|commonprefix|starts_?with|start_with\?|HasPrefix|basename|secure_filename|safe_join|IsLocal|SecureJoin|OpenRoot|["']\.\.|\\\.\\\.|getCanonicalPath|toRealPath|allow(?:ed|_?list)|whitelist|filepath\.Base|getFileName/i,
  "sql-flow": /allow(?:ed|_?list)|whitelist|sortable|orderable|(?:valid|safe|permitted)_?(?:sort|col|order|field)|quote_ident|sql\.Identifier|quote_(?:table|column)_name|sanitize_sql/i,
  "command-flow": /shlex|escapeshell|shellescape|Shellwords|allow(?:ed|_?list)|whitelist/i,
  "template-flow": /SandboxedEnvironment|sandbox/i,
  "unserialize-flow": /hmac|signature|signed|allowed_classes|SafeLoader|verify|decrypt|serializer|ObjectInputFilter/i,
};
GUARDS["command-stored"] = GUARDS["command-flow"];
GUARDS["template-stored"] = GUARDS["template-flow"];
const bodyOf = (fn) => (fn.body ??= fn.F.text.slice(fn.F.T[fn.start]?.at ?? 0, fn.F.T[Math.min(fn.to, fn.F.T.length - 1)]?.end ?? 0));
const quiet = (rule, fn) => {
  if (fn.isTop && fn.F.fns.length > 3) return false;
  return ((fn.quiet ??= {})[rule] ??= GUARDS[rule].test(bodyOf(fn)));
};
const rootOf = (key) => (key.includes(".") ? key.slice(0, key.indexOf(".")) : key);
/** The tests of a function that are about the name a key starts with. */
function aboutRoot(fn, key) {
  if (!fn.roots) {
    fn.roots = new Map();
    for (const c of checksOf(fn)) {
      const k = rootOf(c.key);
      fn.roots.has(k) ? fn.roots.get(k).push(c) : fn.roots.set(k, [c]);
    }
  }
  return fn.roots.get(rootOf(key)) ?? [];
}
/** Whether a piece was tested under any name it went by. */
const stopped = (rule, x) => x.via.some(([fn, key]) => [aboutRoot(fn, key), fn.told ?? []].some((l) => l.some((c) => covers(c.key, key) && !(c.scheme && rule === "fetch-flow") && (c.rule ?? rule) === rule)));

/** The last part of a key, as the request knows it. */
const leaf = (key) => key.slice(key.lastIndexOf(".") + 1);
const OF_REQUEST = /(?:^|[.@$])(?:params|request|req|args|form|values|json|get|post|query_?params|\$_(?:GET|POST|REQUEST))\b/i;
/**
 * Whether the key of the request a visitor's piece was read from is tested by something that runs before its handler does:
 * a before_action, a before_request, a decorator that names the key, a rule in the routes, the rules of a validator.
 */
function heldBefore(R, o) {
  const { fn } = o;
  if (!o.key) return false;
  const k = norm(o.key);
  if (fn.rules?.has(k)) return true;
  const { lang } = fn.F;
  if (lang === "php" || fn.isTop) return false;
  if (!fn.first) {
    fn.first = new Set();
    for (const x of runsBefore(R, fn)) for (const c of checksOf(x)) if (!c.scheme && OF_REQUEST.test(c.key)) fn.first.add(leaf(c.key));
  }
  if (fn.first.has(k)) return true;
  // @use_args({"sort": fields.Str(validate=...)}, ...), @query_in("sort", [...])
  if (lang === "py") return fn.head.split(/^[ \t]*@/m).some((d) => d.trim() && !HANDLER.py.test(`@${d}`) && new RegExp(`["']${escaped(String(o.key))}["']`).test(d));
  return lang === "rb" && !!R.routes && new RegExp(`(?<!\\w):?${escaped(String(o.key))}(?::|[ \\t]*=>)[ \\t]*(?:/|%r|[A-Z])`).test(R.routes);
}

/** The functions that run before a handler: Rails' before_action of its class and of those it comes from, Flask's before_request. */
function runsBefore(R, fn) {
  const { F } = fn;
  if (F.lang === "py") return (F.first ??= F.fns.filter((x) => /@\s*[\w.]+\.before_(?:app_)?request\b/.test(x.head)).slice(0, 40));
  if (F.lang !== "rb" || !fn.cls) return [];
  return (fn.cls.first ??= beforeActions(R, F, fn.cls)).filter((b) => !b.only || b.only.has(fn.name)).map((b) => b.x);
}

/** Rails: what a controller asks to run before its actions: { x, only }[]. */
function beforeActions(R, F, c) {
  const out = [];
  const line = [];
  for (let at = { F, c }, go = 0; at && go < 4; go++) {
    line.push(at);
    const up = /<\s*([\w:]+)/.exec(at.c.head)?.[1];
    at = up ? classOf(R, "rb", up.split("::").at(-1), at.F.file) : null;
  }
  for (const { F: G, c: k } of line) {
    const body = G.text.slice(G.T[k.start].at, G.T[Math.min(k.to, G.T.length - 1)].end);
    for (const m of body.matchAll(/^[ \t]*(?:prepend_)?before_action[ \t(]([^\n]{1,300})/gm)) {
      if (out.length > 60) return out;
      const only = /\bonly:[ \t]*(\[[^\]]*\]|%i\[[^\]]*\]|:\w+)/.exec(m[1])?.[1];
      for (const n of m[1].replace(/\b(?:only|except|if|unless):.*$/, "").matchAll(/:(\w+[?!]?)/g)) {
        const x = line.map((l) => l.F.fns.find((f) => f.cls === l.c && f.name === n[1])).find(Boolean);
        if (x) out.push({ x, only: only ? new Set(only.match(/\w+/g)) : null });
      }
    }
  }
  return out;
}

// -------------------------------------------------------------------------------------------------- the dangerous calls

const SQL = /\bselect\s|\binsert\s+into\b|\bupdate\s+\S+\s+set\b|\bdelete\s+from\b|\bwhere\s|\border\s+by\b|\bgroup\s+by\b|\bhaving\s/i;
/** A piece of a query: "name = '...'", "title LIKE ..." */
const CONDITION = /[\w"`]\s*(?:=|<|>|!=)|\b(?:i?like|in|between)\b/i;
const DB = /cur|conn|db|database|session|engine|pdo|mysqli|link|tx|pool|wpdb|stmt|jdbc|\bem\b|entity_?manager|sql/i;
const SQL_CALLS = {
  py: set("execute executemany executescript raw read_sql read_sql_query fetch fetchrow fetchval fetch_all fetch_one exec_driver_sql text"),
  php: set("query exec prepare execute_query multi_query unprepared select selectOne statement insert update delete get_results get_row get_var get_col raw fetchAll fetchAssoc fetchAllAssociative fetchAssociative executeQuery executeStatement mysqli_query mysqli_prepare mysqli_multi_query pg_query createQuery createNativeQuery"),
  rb: set("execute exec_query select_all select_one select_values select_rows select_value find_by_sql count_by_sql exec exec_params query where having joins select group from update_all delete_all pluck"),
  go: set("Query QueryRow Exec QueryContext QueryRowContext ExecContext Prepare PrepareContext Queryx QueryRowx NamedQuery NamedExec Select SelectContext Get GetContext Raw Where"),
  java: set("createQuery createNativeQuery prepareStatement prepareCall executeQuery executeUpdate query queryForList queryForObject queryForMap queryForStream queryForRowSet update execute batchUpdate sql createSQLQuery nativeQuery"),
};
const RAW_SQL = { py: set("literal_column RawSQL"), php: set("orderByRaw whereRaw selectRaw havingRaw groupByRaw fromRaw orWhereRaw"), rb: set("order reorder in_order_of"), go: set("Order OrderBy"), java: new Set() };
const HTTP = set("get post put patch delete head request options stream");
const SHELLS = /^(?:.*\/)?(?:sh|bash|zsh|dash|cmd|powershell|pwsh)(?:\.exe)?$/i;
const FILES = {
  py: set("open io.open codecs.open send_file FileResponse os.remove os.unlink shutil.rmtree shutil.copy shutil.copyfile aiofiles.open"),
  php: set("file_get_contents readfile fopen unlink file file_put_contents include require include_once require_once highlight_file"),
  rb: set("File.read File.open File.binread File.delete File.write IO.read File.readlines File.new send_file IO.binread FileUtils.rm"),
  go: set("os.Open os.ReadFile os.Create os.WriteFile os.Remove os.OpenFile os.RemoveAll ioutil.ReadFile http.ServeFile"),
  java: set("Files.readAllBytes Files.newInputStream Files.copy Files.delete Files.deleteIfExists Files.readString Files.lines Files.write Files.newBufferedReader FileInputStream FileReader FileSystemResource FileOutputStream"),
};
const PATH_READS = set("read_text read_bytes open unlink write_text write_bytes rmdir");

const shellList = (v) => {
  const l = v.list;
  return l && l.length > 2 && SHELLS.test(textOf(l[0]) ?? "") && /^[-/]\w*c$/i.test(textOf(l[1]) ?? "") ? l[2] : null;
};

/** Reports or notes what each dangerous call is given. `q`: the call's whole name when nothing in it is a value. */
function sinks(C, recv, name, q, args, i) {
  const { lang } = C.F;
  const g = group(lang);
  const arg = (n, key) => (key && args.find((a) => a.key === key)?.v) || args.filter((a) => !a.key)[n]?.v || null;
  const key = (k) => args.find((a) => a.key === k)?.v ?? null;
  const hit = (rule, v, o) => v && reaches(C, rule, v, i, o);
  const who = lastOf(recv?.n ?? "") || recv?.ty || "";

  // SQL: the first text of the call that reads like a query, or one that is given whole
  if (SQL_CALLS[g].has(name)) {
    const list = args.filter((a) => !a.key || a.key === "sql" || a.key === "query").slice(0, 3).map((a) => a.v);
    const part = /^(?:where|having|Where|Having|text)$/.test(name) && (g === "rb" || g === "go" || (g === "py" && name === "text"));
    const sql = list.find((v) => SQL.test(words(flat(v)).slice(0, 4000))) ?? (part && list[0] && list[0].p.length > 1 && CONDITION.test(words(list[0].p)) ? list[0] : null);
    if (sql) hit("sql-flow", sql, { seen: true });
    else if (g !== "rb" || /^(?:find_by_sql|execute|exec_query|select_all)$/.test(name)) {
      const v = list[0]?.ty === "Context" || /(?:ctx|context)(?:\.\w+)*$/i.test(list[0]?.n ?? "") || (g === "go" && /Context$/.test(name)) || /^(?:mysqli_|pg_)/.test(name) ? list[1] : list[0];
      if (v && !v.list && v.p.length === 1 && v.p[0].o && (DB.test(who) || DB.test(name) || (g === "py" && !recv && name === "text"))) hit("sql-flow", v, { whole: true });
      else if (v?.raw) hit("sql-flow", v, { seen: true });
    }
  } else if (RAW_SQL[g].has(name)) {
    const v = arg(0);
    if (v && (g !== "rb" || v.raw || !C.R.rails6)) hit("sql-flow", v, { seen: true });
  }
  if (g === "py" && name === "order_by" && arg(0)?.raw) hit("sql-flow", arg(0), { seen: true });

  // a shell
  if (g === "py") {
    if (/^(?:os\.system|os\.popen|subprocess\.getoutput|subprocess\.getstatusoutput|asyncio\.create_subprocess_shell|create_subprocess_shell)$/.test(q)) hit("command-flow", arg(0));
    else if (/^(?:subprocess\.)?(?:run|call|check_output|check_call|Popen)$/.test(q)) {
      const v = arg(0, "args");
      if (v && key("shell") && key("shell").n === "True") hit("command-flow", v.list ? v.list[0] ?? U : v);
      else if (v && shellList(v)) hit("command-flow", shellList(v));
    }
  } else if (g === "php") {
    if (!recv && /^(?:exec|shell_exec|system|passthru|popen|proc_open)$/.test(name) && arg(0) && !arg(0).list) hit("command-flow", arg(0));
    else if (!recv && name === "proc_open" && shellList(arg(0) ?? U)) hit("command-flow", shellList(arg(0)));
    else if (/Process\.fromShellCommandline$/.test(q) || (/^Process\.(?:run|start)$/.test(q) && arg(0) && !arg(0).list)) hit("command-flow", arg(0));
  } else if (g === "rb") {
    const plain = args.filter((a) => !a.key);
    if (/^(?:Kernel\.)?(?:system|exec|spawn)$|^(?:IO\.popen|Open3\.(?:capture2e?|capture3|popen3|popen2e?))$/.test(q)) {
      const texts = plain.filter((a) => !a.v.f);
      if (texts.length === 1 && !texts[0].v.list) hit("command-flow", texts[0].v);
      else if (texts.length > 2 && shellList(V([], { list: texts.map((a) => a.v) }))) hit("command-flow", texts[2].v);
    }
  } else if (g === "go") {
    if (/^exec\.Command(?:Context)?$/.test(q)) hit("command-flow", shellList(V([], { list: args.slice(name.endsWith("Context") ? 1 : 0).map((a) => a.v) })));
  } else if (/^(?:new )?ProcessBuilder$/.test(q)) hit("command-flow", shellList(arg(0)?.list ? arg(0) : V([], { list: args.map((a) => a.v) })));
  else if (name === "exec" && (/runtime/i.test(who) || /getRuntime/.test(recv?.n ?? ""))) {
    const v = arg(0);
    if (v?.list) hit("command-flow", shellList(v));
    else if (v && /^\s*(?:\S*\/)?(?:sh|bash|cmd(?:\.exe)?)\s+[-/]c\b/i.test(words(v.p))) hit("command-flow", v);
  }

  // an address the server opens
  if (g === "py") {
    const client = /^(?:httpx\.(?:Async)?Client|requests\.(?:Session|session)|(?:aiohttp\.)?ClientSession|(?:Async)?Client|Session)$/.test(recv?.ty ?? "");
    if ((/^(?:requests|httpx)\.\w+$/.test(q) || client) && HTTP.has(name)) hit("fetch-flow", name === "request" || (name === "stream" && !/^requests/.test(q)) ? arg(1, "url") : arg(0, "url"));
    else if (/^(?:(?:urllib\.)?request\.)?(?:urlopen|urlretrieve)$/.test(q)) hit("fetch-flow", arg(0, "url"));
  } else if (g === "php") {
    if (!recv && /^(?:file_get_contents|fopen|curl_init|getimagesize|simplexml_load_file|get_headers|copy)$/.test(name)) hit("fetch-flow", arg(0));
    else if (!recv && name === "curl_setopt" && /CURLOPT_URL$/.test(arg(1)?.n ?? "")) hit("fetch-flow", arg(2));
    else if (!recv && name === "curl_setopt_array") hit("fetch-flow", arg(1)?.f?.get("curlopturl"));
    else if (/^Http\./.test(recv?.n ? `${recv.n}.` : q) || /^(?:GuzzleHttp\\)?(?:Client|HttpClient)$/.test(lastOf(recv?.ty ?? "")) || (recv && /^(?:http|guzzle|httpClient|http_client)$/i.test(who))) {
      if (name === "request" || name === "send") hit("fetch-flow", arg(1));
      else if (HTTP.has(name)) hit("fetch-flow", arg(0));
    }
  } else if (g === "rb") {
    if (/^(?:URI\.open|Net\.HTTP\.(?:get|get_response|post|post_form|get_print|start)|HTTParty\.\w+|Faraday\.(?:get|post|head|new)|RestClient\.\w+|HTTP\.(?:get|post|head)|Down\.(?:download|open)|Excon\.(?:get|post|new)|Typhoeus\.(?:get|post)|OpenURI\.open_uri|Kernel\.open)$/.test(q)) hit("fetch-flow", arg(0, "url"));
    else if (!recv && name === "open" && /open-uri/.test(C.F.text)) hit("fetch-flow", arg(0));
    else if (recv?.uri && (name === "open" || name === "read")) hit("fetch-flow", recv);
  } else if (g === "go") {
    const client = recv && (/^http\.Client$/.test(recv.ty ?? "") || /client$/i.test(who));
    if (/^http\.(?:Get|Post|Head|PostForm)$/.test(q) || (client && /^(?:Get|Post|Head|PostForm)$/.test(name))) hit("fetch-flow", arg(0));
    else if (q === "http.NewRequest") hit("fetch-flow", arg(1));
    else if (q === "http.NewRequestWithContext") hit("fetch-flow", arg(2));
  } else {
    if (recv?.uri && /^(?:openStream|openConnection|readText|readBytes|getContent)$/.test(name)) hit("fetch-flow", recv);
    else if (/^HttpRequest\.newBuilder$/.test(q) || q === "Jsoup.connect") hit("fetch-flow", arg(0));
    else if (/^(?:getForObject|getForEntity|postForObject|postForEntity|exchange)$/.test(name) && /rest|template|client/i.test(who)) hit("fetch-flow", arg(0));
    else if (name === "uri" && recv && (/web_?client|rest_?client|http/i.test(recv.n ?? "") || recv.ty === "HttpRequest")) hit("fetch-flow", arg(0));
    else if (name === "url" && /Request\.Builder/.test(recv?.ty ?? "")) hit("fetch-flow", arg(0));
    else if (/^ImageIO\.read$|^IOUtils\.\w+$|^FileUtils\.copyURLToFile$/.test(q) && arg(0)?.uri) hit("fetch-flow", arg(0));
  }

  // a file
  if (FILES[g].has(q) || (g === "java" && q === `new ${name}` && FILES.java.has(name))) {
    const v = q === "http.ServeFile" ? arg(2) : q === "File.delete" || arg(0) ? arg(0) : key("path");
    // an address given whole is opened as one, not as a file
    if (v && !(g === "php" && /^(?:file_get_contents|fopen)$/.test(q) && v.p[0]?.o)) hit("file-flow", v);
    if (q === "Files.copy") hit("file-flow", arg(1));
  } else if (g === "java" && name === "transferTo") hit("file-flow", arg(0));
  else if (g === "py" && recv?.path && PATH_READS.has(name)) hit("file-flow", recv);
  else if (g === "php" && recv && /^(?:download|file)$/.test(name) && /response$/.test(recv.n ?? "")) hit("file-flow", arg(0));

  // a template
  if (g === "py") {
    if (/^(?:flask\.)?render_template_string$/.test(q) || (name === "from_string" && /env|jinja|engine|templat|sandbox/i.test(`${recv?.n ?? ""} ${recv?.ty ?? ""}`))) hit("template-flow", arg(0, "source"));
    else if (/^(?:jinja2\.|engines\.\w+\.)?Template$/.test(q) && !/from string import|import string\b/.test(C.F.text)) hit("template-flow", arg(0));
  } else if (g === "php") {
    if (name === "createTemplate" || /^Blade\.(?:render|compileString)$/.test(q)) hit("template-flow", arg(0));
  } else if (g === "rb") {
    if (/^(?:ERB|Erubi\.Engine|Haml\.Engine|Haml\.Template|Slim\.Template)\.new$/.test(q)) hit("template-flow", arg(0));
    else if (!recv && name === "render" && key("inline")) hit("template-flow", key("inline"));
  } else if (g === "java" && q === "Velocity.evaluate") hit("template-flow", arg(3));

  // bytes back into objects
  if (g === "py") {
    if (/^(?:pickle|cPickle|dill|marshal|cloudpickle)\.loads?$|^jsonpickle\.decode$|^yaml\.(?:unsafe_load|full_load)$/.test(q)) hit("unserialize-flow", arg(0));
    else if (q === "yaml.load" && !/Safe|Base/.test(`${key("Loader")?.n ?? ""} ${arg(1)?.n ?? ""}`)) hit("unserialize-flow", arg(0));
  } else if (g === "php") {
    if (!recv && name === "unserialize" && args.length < 2) hit("unserialize-flow", arg(0));
  } else if (g === "rb") {
    if (/^(?:Marshal\.load|YAML\.unsafe_load|Psych\.unsafe_load)$/.test(q)) hit("unserialize-flow", arg(0));
  } else if (g === "java" && q === "new ObjectInputStream") hit("unserialize-flow", arg(0));
}

/** Whether the piece at `n` decides the host: nothing before it but the scheme. */
const leads = (p, n) => p.slice(0, n).every((x) => x.s !== undefined) && /^\s*(?:https?:\/\/)?$/i.test(p.slice(0, n).map((x) => x.s).join(""));
/** Names of stored fields that the app itself fills in. */
const OWN_FIELD = /(?:^|_)(?:id|uuid|status|state|path|file|filename|hash|token|key|slug|number|count|size|width|height|date|at|ext|extension|kind|type|port|pid|version|code|locale|currency)$/i;

/** A dangerous call is given a value: a stranger's piece is reported, a parameter's is noted for who calls this. */
function reaches(C, rule, v, i, o = {}) {
  const p = flat(v);
  const spot = o.spot ?? { file: C.F.file, at: i, F: C.F };
  if (quiet(rule, C.fn)) return;
  p.forEach((x, n) => {
    if (!x.o) return;
    if (rule === "fetch-flow" && !leads(p, n)) return;
    if (x.o.url && rule !== "fetch-flow") return;
    if (x.o.seg && rule === "file-flow") return;
    if (stopped(rule, x) || x.via.some(([fn]) => fn !== C.fn && quiet(rule, fn))) return;
    if (x.o.k === "visitor") {
      if (heldBefore(C.R, x.o)) return;
      if (x.o.fn !== C.fn || o.crossed || x.far) report(C.R, rule, spot, x.o);
      return;
    }
    const stored = rule === "command-flow" ? "command-stored" : rule === "template-flow" ? "template-stored" : null;
    const of = x.o.k === "stored" ? x.o.of : x.o.k === "field" ? x.o.name.split(".").at(-2) : C.fn.params[x.o.i]?.name;
    const col = x.o.k === "stored" ? x.o.col : (x.o.k === "param" && x.o.path) || (x.o.k === "field" && x.o.name.includes(".")) ? x.o.raw : null;
    if (stored && col && !OWN_FIELD.test(col) && !(rule === "command-flow" && !o.crossed && p.length === 1)) {
      const by = writes(C.R, C.F.lang, col, of);
      if (by) C.R.add(stored, { ...place(spot.file, spot.F.text, spot.at), from: by });
    }
    if (x.o.k === "stored" || C.sum.sinks.length > 60) return;
    C.sum.sinks.push({ rule, spot, o: x.o, whole: !!o.whole && p.length === 1, deep: (o.deep ?? 0) + 1 });
  });
}

const ADMIN = /(?<![a-z])(?:is_?admin|require_?admin|admin_?(?:required|only|user|guard|auth)|only_?admin|is_?superuser|superuser|staff_member_required|user_passes_test)|has(?:Any)?(?:Role|Authority)\(\s*["'][^)]{0,80}ADMIN/i;
function report(R, rule, spot, o) {
  const fn = o.fn;
  if (TOOLING.test(spot.file) || TOOLING.test(fn.F.file) || /(?:^|\/)admin/i.test(fn.F.file)) return;
  if (ADMIN.test(`${fn.head} ${fn.cls?.head ?? ""} ${fn.isTop ? "" : bodyOf(fn).slice(0, 4000)}`)) return;
  // (a place is named once, by the first who reaches it)
  const once = `${rule} ${spot.at} ${spot.file}`;
  if (R.said.has(once)) return;
  R.said.add(once);
  R.add(rule, { ...place(spot.file, spot.F.text, spot.at), from: `${fn.F.file}:${lineOf(fn.F.text, o.at)}` });
}

/**
 * Where a visitor can fill in the field `col` of the record `of` themselves: "file:line", or null. The form must be about
 * the same kind of record (its name is said near it), and not one for the people who run the app.
 */
function writes(R, lang, col, of) {
  const kind = norm(lastOf(of ?? "")).replace(/ies$/, "y").replace(/([^s])s$/, "$1");
  if (kind.length < 3 || /^(?:row|record|item|obj|object|data|self|this|result|entry|entity|model|instance|value)$/.test(kind)) return null;
  const k = `${lang} ${kind} ${col}`;
  if (R.writes.has(k)) return R.writes.get(k);
  let out = null;
  if (/^\w{3,60}$/.test(col)) {
    const re = new RegExp({
      py: `\\b(?:request\\.(?:form|POST|json|data|values)|cleaned_data|validated_data|get_json\\(\\))[^\\n]{0,30}["']${col}["']|\\bfields\\s*=\\s*[[(][^\\])]{0,600}["']${col}["']`,
      php: `\\$_(?:POST|REQUEST)\\[["']${col}["']|->(?:input|get|post|string)\\(["']${col}["']|["']${col}["']\\s*=>\\s*(?:\\[\\s*)?["'](?:required|nullable|sometimes|string)`,
      rb: `\\bpermit\\([^)]{0,600}:${col}\\b|\\bparams(?:\\[:\\w+\\])?\\[:${col}\\]`,
    }[lang] ?? "(?!)", "g");
    for (const [file, x] of R.files) {
      if (x.lang !== lang || !x.text.includes(col) || TOOLING.test(file) || /(?:^|\/)admin/i.test(file)) continue;
      re.lastIndex = 0;
      for (let m, n = 0; !out && n < 40 && (m = re.exec(x.text)); n++) {
        const near = x.text.slice(Math.max(0, m.index - 1500), m.index + m[0].length + 400);
        if (norm(`${near} ${file}`).includes(kind) && !ADMIN.test(near)) out = `${file}:${lineOf(x.text, m.index + m[0].length - 1)}`;
      }
      if (out) break;
    }
  }
  R.writes.set(k, out);
  return out;
}

// ------------------------------------------------------------------------------------------------ a function, in order

/** What `key` of a value is. */
function drill(v, key) {
  const k = norm(key);
  if (v.f?.has(k)) return v.f.get(k);
  const x = v.p.length === 1 ? v.p[0] : null;
  if (!x?.o || (v.f && !v.over)) return U;
  if (x.o.k === "visitor") return v.vobj ? V([{ ...x, o: { ...x.o, key }, via: step(x.via, k) }]) : U;
  if (x.o.k === "stored") return V([{ ...x, o: { k: "stored", col: key, of: x.o.col }, via: step(x.via, k) }]);
  const path = x.o.path ? `${x.o.path}.${k}` : k;
  if (path.split(".").length > 3) return U;
  return V([{ o: { ...x.o, path: x.o.k === "param" ? path : "", raw: key, ...(x.o.k === "field" ? { name: `${x.o.name}.${k}` } : {}) }, via: step(x.via, k) }]);
}
const step = (via, k) => via.map(([fn, key]) => [fn, `${key}.${k}`]);

/** The value of a name. */
function lookup(C, name) {
  const { fn, F } = C;
  const lang = F.lang;
  if (name[0] === "@") {
    const k = `@${norm(name)}`;
    return C.env.has(k) ? { ...mark(C, C.env.get(k), k), n: name } : V([{ o: { k: "field", name: norm(name) }, via: [[fn, k]] }], { n: name });
  }
  if (C.env.has(name)) {
    const v = C.env.get(name);
    return { ...mark(C, v, name), n: v.n && v.req ? v.n : name };
  }
  if ((name === "this" && (lang === "java" || lang === "kt")) || name === "$this" || (lang === "py" && name === fn.me) || (lang === "rb" && name === "self") || (fn.recv && name === fn.recv)) return V([{ u: true }], { me: true });
  if (lang === "py" && name === "request" && /\b(?:flask|quart|bottle|sanic)\b/.test(F.text)) return V([{ u: true }], { req: "http", n: "request" });
  if (lang === "php" && /^\$_(?:GET|POST|REQUEST|COOKIE)$/.test(name)) return visitor(C, C.now, name, null, { vobj: true });
  if (lang === "rb") {
    if (name === "params" && fn.cls) {
      if (attrs(fn.cls, F).has(name)) return lookup(C, "@params");
      if (fn.name !== name && F.fns.some((x) => x.cls === fn.cls && x.name === name)) return call(C, null, name, [], C.now);
    }
    if (name === "params" || name === "cookies") return visitor(C, C.now, name, null, { vobj: true });
    if (name === "request") return V([{ u: true }], { req: "http", n: "request" });
  }
  if (lang === "kt" && name === "call" && /\bio\.ktor\b/.test(F.text)) return V([{ u: true }], { req: "ktor", n: "call" });
  if (!fn.isTop) {
    const top = F.top;
    if (top.state === 2 && top.env.has(name)) {
      const v = top.env.get(name);
      if (constant(v)) return { ...v, n: name };
      if ((lang === "java" || lang === "kt") && /^[a-z]/.test(name)) return V([{ o: { k: "field", name: norm(name) }, via: [[fn, name]] }], { n: name, ty: v.ty });
      return { ...U, n: name, ty: v.ty };
    }
    if ((lang === "java" || lang === "kt") && fn.cls && /^[a-z]/.test(name) && fn.cls.params.some((p) => p.name === name)) return V([{ o: { k: "field", name: norm(name) }, via: [[fn, name]] }], { n: name });
  }
  return known(name.replace(/^\\/, "").replace(/\\/g, "."));
}

/** A property, a key or a method of a value. `args`: null for a property. */
function member(C, v, name, args, i) {
  const { lang } = C.F;
  if (v.files) return args?.length && READ.has(name) ? upload(C, i, "upload") : U;
  if (v.req) return fromRequest(C, v, name, args, i);
  if (v.me) {
    if (args) return U;
    if (name === "request" && (lang === "py" || lang === "php")) return V([{ u: true }], { req: "http", n: "request" });
    const k = `@${norm(name)}`;
    if (C.env.has(k)) return { ...mark(C, C.env.get(k), k), n: name };
    return V([{ o: { k: "field", name: norm(name) }, via: [[C.fn, k]] }], { n: name });
  }
  if (v.formOf) {
    if (args) return U;
    if (name === "cleaned_data" || name === "validated_data") return v;
    return lang === "py" ? V([{ u: true }], { f: new Map([["data", fromForm(C, v, name, i)]]) }) : U;
  }
  const first = args?.[0] ? textOf(args[0].v) : null;
  const dotted = v.n ? `${v.n}.${name}` : null;
  if (args && CAST.test(name)) return U;
  if (v.f && (args === null || !args.length) && v.f.has(norm(name.replace(/^get(?=[A-Z])/, "")))) return v.f.get(norm(name.replace(/^get(?=[A-Z])/, "")));
  if (v.builder && args?.length === 1) {
    v.f.set(norm(name.replace(/^(?:set|with)(?=[A-Z])/, "")), args[0].v);
    return v;
  }
  if (v.builder && name === "build") return { ...v, builder: false };
  if (args && READ.has(name) && first !== null && (v.vobj || v.f || v.p[0]?.o)) {
    if (args.some((a) => a.key === "type" || a.key === "cast") || (lang === "py" && name === "get" && args.length > 2)) return U;
    if (/^(?:require|permit|slice|only|except)$/.test(name)) return v.vobj ? { ...v, only: /^(?:permit|slice|only)$/.test(name) } : U;
    return typed(C, v, first);
  }
  const x = v.p.length === 1 ? v.p[0] : null;
  if (v.vobj) {
    if (args === null || !args.length) {
      if (lang === "py" && args && (name === "items" || name === "keys")) return each(v);
      if (KEEP.has(name) || READ.has(name) || /^(?:to_unsafe_h|json|data|text|read|to_dict|dict|model_dump|copy|items|values)$/.test(name)) return v;
      if (v.ty || lang === "php" || lang === "rb" || x?.o?.k === "param") return typed(C, v, name.replace(/^get(?=[A-Z])/, ""));
      return args === null && lang === "py" ? typed(C, v, name) : U;
    }
    return READ.has(name) ? v : U;
  }
  if (args === null) {
    if (x?.o) {
      if (/^(?:length|size|count|content_type|scheme|host|port|hostname|netloc|protocol|suffix|stem|parent|class)$/.test(name) && !v.f) return U;
      if (KEEP.has(name) && lang === "rb") return { ...v, n: null };
      if (x.o.k !== "visitor" && !v.uri) return { ...drill(v, name), n: dotted };
      return lang === "kt" || lang === "rb" ? U : v.uri ? v : U;
    }
    // a field of a record the app looked up
    if (v.n && !/^(?:self|cls|settings|config|os|app|current_app|sys|env|ENV|Rails|configuration)$/i.test(lastOf(v.n)) && /^[a-z$@]/.test(v.n)) return V([{ o: { k: "stored", col: name, of: v.n }, via: [] }], { n: dotted });
    return known(dotted);
  }
  if (name === "format" && lang === "py" && constant(v)) return filled(words(v.p), args.filter((a) => !a.key).map((a) => a.v), new Map(args.filter((a) => a.key).map((a) => [norm(a.key), a.v])));
  if (name === "formatted" || (name === "format" && lang === "kt")) return constant(v) ? filled(words(v.p), args.map((a) => a.v)) : U;
  if (name === "join") {
    if (lang === "py" && args[0]) return join(args[0].v.vobj ? each(args[0].v) : args[0].v);
    if (lang === "rb" && v.list) return join(v);
    if (lang === "rb" || v.path) return { ...join(v, lit("/"), ...args.map((a) => a.v)), path: true };
  }
  if ((name === "resolve" || name === "joinpath") && args.length) return { ...join(v, lit("/"), ...args.map((a) => a.v)), path: true };
  if (lang === "py" && /^(?:items|keys)$/.test(name) && !args.length && x?.o) return each(v);
  if (KEEP.has(name) && (name !== "text" || !args.length)) return x?.o || v.p.length > 1 ? { ...v, n: name === "read" && !v.vobj ? null : v.n } : { ...U, n: dotted };
  if (name === "concat" || name === "append" || name === "plus") return join(v, ...args.map((a) => a.v));
  // a getter: filter.getSort(), filter.sort()
  if (!args.length && x?.o?.k === "param" && (lang === "java" || lang === "kt" || /^get[A-Z]/.test(name))) return { ...drill(v, name.replace(/^get(?=[A-Z])/, "")), n: dotted };
  return { ...U, n: dotted, uri: v.uri && live(v) ? v.uri : false };
}

/** A key of what the visitor sent, when its type lets any text through. */
function typed(C, v, key) {
  if (!v.vobj) return drill(v, key);
  if (!v.ty && !v.decl) return drill(v, key);
  const kind = fieldOf(C.R, C.F, v.ty, key, v.decl);
  if (!kind) return U;
  const d = drill(v, key);
  return kind === "url" ? { ...d, p: d.p.map((x) => (x.o ? { ...x, o: { ...x.o, url: true } } : x)) } : d;
}

/** The pieces of a summary, with what this call passes in their place. */
function fill(C, v, args, recv, depth = 0) {
  const p = [];
  let whole = null;
  for (const x of v.p) {
    if (!x.o || x.o.k === "visitor" || x.o.k === "stored") {
      p.push(x);
      continue;
    }
    const got = given2(C, x.o, args, recv);
    if (!got) {
      p.push({ u: true });
      continue;
    }
    if (v.p.length === 1) whole = got;
    for (const y of flat(got)) p.push(y.o ? { ...y, via: [...x.via.slice(-6), ...y.via].slice(-14), far: true } : y);
  }
  const out = { ...v, p: p.slice(0, MAX), n: null };
  if (whole) (out.f = whole.f), (out.list = whole.list), (out.vobj = whole.vobj), (out.ty ??= whole.ty), (out.decl = whole.decl);
  if (v.f && depth < 2) out.f = new Map([...v.f].map(([k, y]) => [k, fill(C, y, args, recv, depth + 1)]));
  if (v.list && depth < 2) out.list = v.list.slice(0, 20).map((y) => fill(C, y, args, recv, depth + 1));
  return out;
}

/** What a call passes for an origin of the function it calls: a parameter (or a key of one), or a field of its object. */
function given2(C, o, args, recv) {
  if (o.k === "field") {
    if (!recv) return null;
    const [k, ...rest] = o.name.split(".");
    let v = recv.f?.get(k) ?? null;
    if (!v && recv.me) v = C.env.get(`@${k}`) ?? V([{ o: { k: "field", name: k }, via: [[C.fn, `@${k}`]] }]);
    for (const r of rest) v = v && (r === "*" ? each(v) : typed(C, v, r));
    return v;
  }
  let v = args.of(o.i);
  if (!v) return null;
  for (const k of o.path ? o.path.split(".") : []) v = k === "*" ? each(v) : typed(C, v, k);
  // an object of a class is no text
  return v.vobj && v.ty && !v.uri && C.R.index.types.has(`${group(C.F.lang)} ${v.ty}`) && !o.path && o.k === "param" ? { ...v, whole: true } : v;
}

/** Which argument goes to which parameter. */
function bound(x, args, shift, C = null) {
  const plain = args.filter((a) => !a.key && !a.all);
  const spread = C && args.find((a) => a.all)?.v;
  const named = args.filter((a) => a.key);
  return {
    of(i) {
      const p = x.params[i];
      if (!p || i < shift) return null;
      const by = named.find((a) => norm(a.key) === norm(p.name));
      if (by) return by.v;
      if (p.star === "**" && spread && !named.length) return spread;
      if (p.star === "**" || (x.F.lang === "rb" && i === x.params.length - 1 && named.length && plain.length <= i - shift)) return V([{ u: true }], { f: new Map(named.map((a) => [norm(a.key), a.v])) });
      const at = p.key ? null : plain[i - shift]?.v ?? null;
      return at ?? (spread && (spread.vobj || spread.f || spread.p[0]?.o) ? typed(C, spread, p.name) : null);
    },
  };
}

/** A call: its dangers are looked at, a function of the project is followed, and what comes back is told. */
function call(C, recv, name, args, i, isNew = false) {
  const { F, R } = C;
  const { lang } = F;
  C.now = i;
  if (recv?.list && args.length) {
    const more = recv.buf ? /^(?:append|insert|WriteString|Write)$/.test(name) : /^(?:append|push|add|insert|extend|unshift)$/.test(name);
    if (more && recv.list.length < 60) recv.list.push(args.at(-1).v);
    if (more) return recv;
  }
  if (recv?.buf && /^(?:toString|String)$/.test(name)) return join(recv);
  if (lang === "go" && /^fmt\.Fprintf?$/.test(recv?.n ? `${recv.n}.${name}` : "") && args.length > 1) {
    const to = args[0].ref ? C.env.get(args[0].ref) : args[0].v;
    if (to?.buf && to.list.length < 60) to.list.push(constant(args[1].v) ? filled(words(args[1].v.p), args.slice(2).map((a) => a.v)) : join(...args.slice(1).map((a) => a.v)));
  }
  if (lang === "go" && !recv && name === "append" && args.length > 1) return V([{ u: true }], { list: [...(args[0].v.list ?? [args[0].v]), ...args.slice(1).map((a) => a.v)].slice(0, 60) });
  const q = isNew ? `new ${name}` : recv ? (recv.n && !recv.p.some((x) => x.o && x.o.k !== "stored") ? `${recv.n.replace(/^\\/, "")}.${name}` : "") : name;
  sinks(C, recv, name, q, args, i);
  const first = args[0]?.v ?? null;
  const tainted = args.some((a) => any(a.v));

  if (lang === "go") {
    // json.NewDecoder(r.Body).Decode(&in), c.ShouldBindJSON(&in)
    const into = args.find((a) => a.ref ?? (a.name && a.v.ty && (C.env.get(a.name)?.ty ?? C.env.get(a.name)?.decl) && !a.v.p[0]?.o));
    if (!recv && name === "new" && first) return V([{ u: true }], { ty: lastOf(first.n) || null });
    if (into && ((/^(?:Decode|Unmarshal)$/.test(name) && (recv?.vobj || live(first ?? U))) || (recv?.req === "ctx" && /^(?:Should)?Bind\w*$|^BodyParser$|^QueryParser$/.test(name)))) bind(C, into.ref ?? into.name, i);
    // func readJSON(r *http.Request, dst any): the caller's variable is what is read into
    const to = /^(?:Decode|Unmarshal)$/.test(name) && (recv?.vobj || live(first ?? U)) ? args.find((a) => a.v.p[0]?.o?.k === "param" && !a.v.p[0].o.path)?.v.p[0].o.i : undefined;
    if (to !== undefined) C.sum.binds.add(to);
    if (/^(?:chi\.URLParam|chi\.URLParamFromCtx)$/.test(q)) return visitor(C, i, `url.${norm(textOf(args[1]?.v ?? U) ?? "")}`, textOf(args[1]?.v ?? U), { seg: true });
    if (q === "mux.Vars") return visitor(C, i, "vars", null, { vobj: true, seg: true });
    if (/^(?:json\.NewDecoder|io\.ReadAll|ioutil\.ReadAll|bufio\.NewReader|io\.LimitReader|http\.MaxBytesReader)$/.test(q)) return args.map((a) => a.v).find((v) => v.vobj) ?? U;
  }
  if (lang === "php" && !recv) {
    if (name === "request") return args.length ? visitor(C, i, `request.${norm(textOf(first) ?? "")}`, textOf(first)) : V([{ u: true }], { req: "http", n: "request" });
    if (name === "filter_input") return args.length < 3 || /^FILTER_(?:DEFAULT|UNSAFE_RAW|VALIDATE_URL)$/.test(args[2].v.n ?? "") ? visitor(C, i, `input.${norm(textOf(args[1]?.v ?? U) ?? "")}`, textOf(args[1]?.v ?? U)) : U;
    if (name === "file_get_contents" && textOf(first ?? U) === "php://input") return visitor(C, i, "input", null, { vobj: true });
    if (name === "implode" || name === "join") return args[1] ? join(args[1].v) : first ? join(first) : U;
    if (name === "compact") return U;
  }
  if (lang === "php" && recv && /^(?:Input|Request)$/.test(recv.n ?? "") && /^(?:get|input|query|post)$/.test(name)) return visitor(C, i, `request.${norm(textOf(first ?? U) ?? "")}`, textOf(first ?? U));

  if (recv && !recv.req && !recv.me && any(recv)) asksItself(C, recv, name, args.length);
  // Laravel's rules, for whatever reads the same key later in this function
  if (lang === "php" && /^(?:validate|validateWithBag|make)$/.test(name)) for (const a of args) for (const [k, r] of a.v.f ?? []) if (!lets(r)) (C.fn.rules ??= new Set()).add(k);
  if (lang === "go" && tainted && ASKS.test(`${recv?.n ?? ""}.${name}`) && !recv?.req) for (const a of args) if (a.ref) tell(C, a.ref);
  const later = handedOver(C, recv, name, args, i);
  if (later) return later;

  // the project's own function
  const cls = isNew ? classOf(R, lang, /^(?:self|static)$/.test(name) ? C.fn.cls?.name : lastOf(name), F.file) : (lang === "py" || lang === "kt") && /^[A-Z]/.test(name) && (!recv || !recv.p.some((x) => x.o)) ? classOf(R, lang, name, F.file) : lang === "rb" && name === "new" && (recv ? recv.n : C.fn.cls) ? classOf(R, lang, recv ? lastOf(recv.n) : C.fn.cls.name, F.file) : null;
  if (cls) {
    const form = lang === "py" && (args.some((a) => a.v.vobj || a.v.req) ? /Form\b|Serializer\b/ : /\bFlaskForm\b/).test(cls.c.head) ? cls.c.name : null;
    if (form) return V([{ u: true }], { formOf: form, ty: form, n: null, at: i });
    return made(C, cls, args);
  }
  if (lang === "java" && name === "builder" && recv?.n && !args.length) return V([{ u: true }], { f: new Map(), builder: true, ty: lastOf(recv.n) });
  if (/^(?:Map|ImmutableMap)\.of$/.test(q) || (lang === "kt" && /^(?:mutable)?mapOf$/i.test(q))) {
    const f = new Map();
    for (let k = 0; k + 1 < args.length; k += 2) if (textOf(args[k].v) !== null) f.set(norm(textOf(args[k].v)), args[k + 1].v);
    return V([{ u: true }], { f });
  }
  if (/^(?:List|Arrays|Set)\.(?:of|asList)$|^listOf$|^arrayOf$/.test(q)) return V([{ u: true }], { list: args.map((a) => a.v) });
  if (lang === "py" && q === "dict") return V([{ u: true }], { f: new Map(args.filter((a) => a.key).map((a) => [norm(a.key), a.v])) });

  if (!(recv?.req) && (tainted || (lang === "go" && args.some((a) => a.ref && a.v.p[0]?.u)) || recv?.f || recv?.me || (!recv && args.length < 4) || (recv && !recv.p.some((x) => x.o && x.o.k === "visitor") && R.returns.has(`${group(lang)} ${name}`)))) {
    const t = target(C, recv, name, args.length);
    // a method of this object asked by its name alone
    if (t && !recv && t.x.cls && t.x.cls === C.fn.cls) recv = V([{ u: true }], { me: true });
    if (t && t.x !== C.fn) {
      analyze(R, t.x);
      const s = t.x.sum;
      if (s && t.x.state === 2) {
        const got = bound(t.x, args, t.shift, C);
        if (tainted || recv?.f || recv?.me) use(C, t.x, got, recv, i);
        if (tainted) testedBy(C, t.x, got);
        // self._known(): what a method of this object tests of it
        if (recv?.me) for (const c of [...checksOf(t.x), ...(t.x.told ?? [])]) if (c.key[0] === "@" || ((lang === "java" || lang === "kt") && !t.x.params.some((p) => covers(c.key, p.name)))) tell(C, c.key, c.rule ?? null, c.scheme);
        for (const n of s.binds) if (args[n]?.ref) bind(C, args[n].ref, i);
        if (s.ret) return fill(C, s.ret, got, recv);
      }
      return U;
    }
  }
  if (isNew) {
    if (BUFFER.test(name) && lang !== "go") return buffer(name, first ? [first] : []);
    const same = SAME.has(name) && first;
    if (name === "File" && args.length > 1) return { ...join(first, lit("/"), args[1].v), path: true, ty: name };
    return same ? { ...first, uri: /^UR[IL]$/.test(name), path: name === "File", ty: name, n: null } : V([{ u: true }], { ty: name });
  }
  if (CAST.test(name) && !recv) return U;
  if (FORMATS.has(q) || (lang === "rb" && !recv && name === "format")) return first && constant(first) ? filled(words(first.p), args.slice(1).map((a) => a.v)) : U;
  if (JOINS.has(q) && args.length > 1) return { ...join(...args.flatMap((a, n) => (n ? [lit("/"), a.v] : [a.v]))), path: true };
  if (/^(?:strings\.Join|String\.join)$/.test(q)) return join(...args.map((a) => a.v).filter((v) => !constant(v)));
  if (SAME.has(q) && first) return { ...first, n: null, uri: /^(?:UR[IL]|Uri|Addressable)|^url\.|^UriComp/.test(q) && q !== "URI.decode_www_form_component", path: /Path|^os\.path|^File|^filepath/.test(q), raw: /^(?:text|sqlalchemy\.text|sa\.text|db\.text|DB\.raw|Arel\.sql|Expression)$/.test(q), ty: null };
  if (/^(?:HttpRequest\.newBuilder)$/.test(q)) return V([{ u: true }], { ty: "HttpRequest", n: "HttpRequest" });
  if (recv) {
    const v = member(C, recv, name, args, i);
    return lang === "py" && !v.ty && q && /^[A-Z]|[sS]ession$|Client$/.test(name) ? { ...v, ty: q } : v;
  }
  if (lang === "kt" && BUFFER.test(name)) return buffer(name, first ? [first] : []);
  if (lang === "php" && /^(?:storage|public|base|resource|app)_path$/.test(name)) return { ...join(lit("/app/"), ...args.map((a) => a.v)), path: true };
  return V([{ u: true }], { ty: /^[A-Z]/.test(name) ? name : null, n: lang === "php" && name === "response" ? name : null });
}

/** Notes that a name of this function, or all that hangs on it, was tested by somebody else; `rule`: for this rule only. */
const tell = (C, key, rule = null, scheme = false, deep = 0) => {
  const l = (C.fn.told ??= []);
  if (l.length >= 200 || l.some((c) => c.key === key && c.rule === rule && c.scheme === scheme)) return;
  l.push({ key, scheme, rule });
  if (deep < 3) for (const { to, from } of C.fn.derives) if (covers(key, to)) for (const f of from) tell(C, key.startsWith(`${to}.`) ? f + key.slice(to.length) : f, rule, scheme, deep + 1);
};

/** The fields a class tests by itself whenever one is made, filled in or read: in its constructor, an init block, a setter, a getter. */
function ownAsks({ F, c }) {
  if (c.asks) return c.asks;
  c.asks = new Set();
  const take = (x) => {
    for (const { key, scheme } of checksOf(x)) if (!scheme) c.asks.add(norm(key.split(".")[0]));
  };
  if (!F.of) {
    F.of = new Map();
    for (const x of F.fns) if (x.cls) F.of.has(x.cls) ? F.of.get(x.cls).push(x) : F.of.set(x.cls, [x]);
  }
  const mine = F.of.get(c) ?? [];
  for (const x of mine) if (x.ctor || /^(?:__post_init__|__attrs_post_init__|__setattr__)$/.test(x.name) || ((F.lang === "java" || F.lang === "kt") && (/^[gs]et[A-Z]/.test(x.name) || c.params.some((p) => p.name === x.name)))) take(x);
  // what stands in the class outside its functions
  if (F.lang === "java" || F.lang === "kt") {
    let from = c.from;
    for (const x of [...mine, { start: c.to, to: c.to }].sort((a, b) => a.start - b.start)) {
      if (x.start > from) take({ F, from, to: x.start, derives: [] });
      from = Math.max(from, x.to);
    }
  }
  return c.asks;
}
const STOPS = /\b(?:raise|throw|abort|exit|die|halt|panic|head|redirect|HttpResponse\w*|errors?\.New|Errorf|return\s+(?:nil,\s*)?err\w*)\b/;

/** must_be_known(sort): a function that tests what it is given and stops the work tells this one that it was tested. */
function testedBy(C, x, got) {
  if (!STOPS.test(bodyOf(x))) return;
  const names = (v) => new Set(v.p.flatMap((y) => (y.o ? y.via.filter(([fn]) => fn === C.fn).map(([, k]) => k) : [])));
  const own = Object.keys(GUARDS).filter((rule) => quiet(rule, x));
  x.params.forEach((p, i) => {
    const v = got.of(i);
    if (!v || !live(v)) return;
    for (const c of [...checksOf(x), ...(x.told ?? [])]) if (covers(c.key, p.name)) for (const k of names(v)) tell(C, k + (c.key.startsWith(`${p.name}.`) ? c.key.slice(p.name.length) : ""), c.rule ?? null, c.scheme);
    for (const rule of own) for (const k of names(v)) tell(C, k, rule);
  });
}

/** filter.Validate(), params.normalize(): what the method tests of its own object is tested from here on. */
function asksItself(C, recv, name, count) {
  const { lang } = C.F;
  const root = recv.n && /^[$@]?\w+$/.test(recv.n) ? recv.n : null;
  if (!root || !/^(?:py|go|java|kt|php)$/.test(lang) || /^(?:[gs]et|to)[A-Z]/.test(name)) return;
  if (!C.R.index.fns.has(`${group(lang)} ${name}`)) {
    // made by a generator or a library: what it asks cannot be read
    if (!count && lang !== "py" && lang !== "php" && ASKS.test(name)) tell(C, root);
    return;
  }
  const t = target(C, recv, name, count);
  if (!t || !t.x.cls || t.x === C.fn) return;
  const { x } = t;
  const own = new Set(x.params.map((p) => p.name));
  for (const { key, scheme } of checksOf(x)) {
    if (scheme) continue;
    const [first, ...rest] = key.split(".");
    if (first[0] === "@") tell(C, [root, first.slice(1), ...rest].join("."));
    else if (lang === "go" ? first === x.recv && rest.length : (lang === "java" || lang === "kt") && !own.has(first) && /^[a-z]/.test(first)) tell(C, lang === "go" ? [root, ...rest].join(".") : [root, norm(first), ...rest].join("."));
  }
}

/** Work given to a queue, a thread or a class that makes itself: the function that is run in the end is called. Or null. */
function handedOver(C, recv, name, args, i) {
  const { R, F } = C;
  const { lang } = F;
  if (lang === "py") {
    const fn = (v, rest) => {
      const n = v?.n ? v.n.split(".") : [];
      if (!n.length || n.length > 2 || !R.index.fns.has(`py ${n.at(-1)}`)) return null;
      return call(C, n.length > 1 ? (n[0] === C.fn.me ? V([{ u: true }], { me: true }) : known(n[0])) : null, n.at(-1), rest, i), U;
    };
    if (recv && /^(?:delay|send|apply_async)$/.test(name)) {
      if (name !== "apply_async") return fn(recv, args);
      const list = (args.find((a) => a.key === "args") ?? args.find((a) => !a.key))?.v.list ?? [];
      const named = args.find((a) => a.key === "kwargs")?.v.f ?? new Map();
      return fn(recv, [...list.map((v) => ({ key: null, v, ref: null })), ...[...named].map(([key, v]) => ({ key, v, ref: null }))]);
    }
    if (/^(?:add_task|enqueue|submit|to_thread|run_in_threadpool|run_sync)$/.test(name)) return fn(args[0]?.v, args.slice(1));
    if (name === "run_in_executor") return fn(args[1]?.v, args.slice(2));
    return null;
  }
  if (lang === "rb" && recv?.n && /^[A-Z]/.test(recv.n)) {
    const c = () => classOf(R, "rb", lastOf(recv.n.replace(/::/g, ".")), F.file);
    if (/^perform_(?:later|async|now|in|at)$/.test(name)) return c() ? (call(C, V([{ u: true }], { ty: lastOf(recv.n), n: null, f: new Map() }), "perform", /_(?:in|at)$/.test(name) ? args.slice(1) : args, i), U) : null;
    const h = name !== "new" && c();
    const m = h && passesOn(R, h, name);
    return m ? call(C, made(C, h, args), m, [], i) : null;
  }
  if (lang === "php") {
    const job = recv?.n && /^dispatch(?:Sync|Now|AfterResponse)?$/.test(name) ? classOf(R, "php", lastOf(recv.n), F.file) : null;
    const v = job ? made(C, job, args) : /^dispatch(?:_sync)?$/.test(name) && args[0]?.v.f && args[0].v.ty ? args[0].v : null;
    return v ? (call(C, v, "handle", [], i), U) : null;
  }
  return null;
}

/** Ruby: "def self.call(...) = new(...).call", in this class or the one it comes from: the method it asks, or null. */
function passesOn(R, h, name) {
  for (let go = 0, at = h; at && go < 3; go++) {
    const x = at.F.fns.find((f) => f.cls === at.c && f.own && f.name === name);
    if (x) return /^[\s;]*new\s*\(?\s*(?:\.\.\.|\*)[^()\n]{0,60}\)?\.(\w+)\s*$/.exec(x.F.text.slice(x.F.T[x.from]?.at ?? 0, x.F.T[Math.max(x.from, x.to - 1)]?.end ?? 0))?.[1] ?? null;
    const up = /<\s*([\w:]+)/.exec(at.c.head)?.[1];
    at = up ? classOf(R, "rb", up.split("::").at(-1), at.F.file) : null;
  }
  return null;
}

/** The visitor's body is read into a variable of a type. */
function bind(C, name, i) {
  const old = C.env.get(name);
  if (old?.ty || old?.decl) C.env.set(name, visitor(C, i, name, null, { vobj: true, ty: old.ty, decl: old.decl }));
}

/** An object of the project's own class, with what it was made from. */
function made(C, { F: G, c }, args) {
  const f = new Map();
  if (args.some((a) => any(a.v))) {
    const ctor = G.fns.find((x) => x.ctor && x.cls === c);
    if (ctor) {
      analyze(C.R, ctor);
      const got = bound(ctor, args, 0, C);
      for (const [k, v] of ctor.sum?.sets ?? []) f.set(k, fill(C, v, got, null));
      ctor.params.forEach((p, n) => (p.promoted || (C.F.lang === "java" && !f.has(norm(p.name)))) && got.of(n) && f.set(norm(p.name), got.of(n)));
      if (ctor.state === 2) use(C, ctor, got, null, C.now);
    } else {
      const names = c.params.length ? c.params.map((p) => p.name) : G.lang === "py" ? [...G.text.slice(G.T[c.start].at, G.T[Math.min(c.to, G.T.length - 1)].end).matchAll(/^[ \t]+(\w+)[ \t]*:/gm)].map((m) => m[1]) : [];
      names.forEach((n, k) => {
        const v = args.find((a) => a.key && norm(a.key) === norm(n))?.v ?? args.filter((a) => !a.key)[k]?.v;
        if (v && !ownAsks({ F: G, c }).has(norm(n))) f.set(norm(n), v);
      });
    }
  }
  return V([{ u: true }], { ty: c.name, f });
}

/** What the called function does with what this call passes. */
function use(C, x, got, recv, i) {
  for (const s of x.sum.sinks) {
    if (s.deep > 5) continue;
    const v = given2(C, s.o, got, recv);
    if (!v || v.whole) continue;
    const p = flat(v);
    if (!p.some((y) => y.o)) continue;
    const alone = p.length === 1;
    // a helper that runs any query it is given: the query is written here
    if (s.rule === "sql-flow" && s.whole) {
      if (alone) reaches(C, s.rule, v, i, { spot: s.spot, whole: true, crossed: true, deep: s.deep });
      else if (SQL.test(words(p).slice(0, 4000))) reaches(C, s.rule, v, i, { crossed: p.some((y) => y.o?.k === "visitor" && y.o.fn !== C.fn), deep: s.deep });
      continue;
    }
    reaches(C, s.rule, v, i, { spot: s.spot, crossed: true, deep: s.deep });
  }
}

/** The arguments between two brackets: { key, v, ref }[]. */
function argsAt(C, T, a, b, d) {
  const { lang } = C.F;
  return (madeOf(C, T, a, b) ? [[a, b]] : split(T, a, b)).slice(0, 40).map(([x, y]) => {
    if (T[x].k === "id" && T[x + 1]?.k === "op") {
      if ((lang === "py" || lang === "kt") && T[x + 1].v === "=") return { key: T[x].v, v: ev(C, T, x + 2, y, d + 1), ref: null };
      if ((lang === "rb" || lang === "php") && T[x + 1].v === ":" && T[x].v[0] !== "$") return { key: T[x].v, v: x + 2 < y ? ev(C, T, x + 2, y, d + 1) : lookup(C, T[x].v), ref: null };
    }
    if (lang === "rb") {
      let k = x;
      while (k < y && T[k].v !== "=>") k = T[k].m > k ? T[k].m + 1 : k + 1;
      if (k < y && k > x) return { key: k === x + 1 && T[x].k !== "id" ? T[x].v : "=>", v: ev(C, T, k + 1, y, d + 1), ref: null };
    }
    const star = T[x].k === "op" && (T[x].v === "**" || T[x].v === "*") && lang !== "go";
    return { key: null, all: star && T[x].v === "**", v: ev(C, T, star ? x + 1 : x, y, d + 1), ref: T[x].v === "&" && y === x + 2 && T[x + 1].k === "id" ? T[x + 1].v : null, name: y === x + 1 && T[x].k === "id" ? T[x].v : null };
  });
}

/** What stands between [ ] or { }: a list, or keys and values. */
function items(C, T, a, b, d) {
  const f = new Map();
  const list = [];
  for (const [x, y] of split(T, a, b).slice(0, 120)) {
    let c = -1;
    for (let i = x; i < y && i < x + 6; i++) {
      if (T[i].k === "op" && T[i].m > i) i = T[i].m;
      else if (T[i].k === "op" && (T[i].v === "=>" || T[i].v === ":")) {
        c = i;
        break;
      }
    }
    if (c > x) {
      const key = c === x + 1 && /^(?:str|sym|id|num)$/.test(T[x].k) ? T[x].v : null;
      const v = ev(C, T, c + 1, y, d + 1);
      if (key) f.set(norm(key), v);
    } else if (T[x].k === "op" && (T[x].v === "**" || T[x].v === "...")) {
      const v = ev(C, T, x + 1, y, d + 1);
      if (v.f) for (const [k, z] of v.f) f.set(k, z);
    } else list.push(ev(C, T, T[x].v === "*" ? x + 1 : x, y, d + 1));
  }
  return V([{ u: true }], f.size ? { f } : { list });
}

const BOOL = set("== != === !== < > <= >= <=> =~ !~");
const BOOL_WORD = set("in is not instanceof");

/** What an expression is. Every call in it is looked at once, in the order it is written. */
function ev(C, T, a, b, d = 0) {
  C.fuel -= b - a + 1;
  if (a >= b || C.fuel < 0 || d > 24) return U;
  const { lang } = C.F;
  while (a < b && (T[a].k === "nl" || (T[a].k === "id" && /^(?:await|return|yield|raise|throw|echo|print|go|defer|range|then|else)$/.test(T[a].v) && a + 1 < b && T[a + 1].v !== "(") || (T[a].k === "op" && /^[&*@+]$/.test(T[a].v)))) a++;
  while (b > a && (T[b - 1].k === "nl" || T[b - 1].v === "!")) b--;
  if (a >= b) return U;
  if (lang === "php" && T[a].k === "id" && /^(?:include|require)(?:_once)?$/.test(T[a].v) && a + 1 < b && !(T[a + 1].v === "(" && T[a + 1].m === b - 1)) return reaches(C, "file-flow", ev(C, T, a + 1, b, d + 1), T[a].at), U;
  let ask = -1;
  let colon = -1;
  let iff = -1;
  let els = -1;
  let or = null;
  let and = -1;
  let bool = false;
  let assign = -1;
  let arrow = -1;
  const plus = [];
  for (let i = a; i < b; i++) {
    const t = T[i];
    if (t.k === "op") {
      if (t.m > i) {
        i = t.m;
        continue;
      }
      const v = t.v;
      if (v === "<" && T[i - 1]?.k === "id" && /^[A-Z]/.test(T[i - 1].v) && (lang === "java" || lang === "kt")) {
        const e = angle(T, i, b);
        if (e > 0) {
          i = e;
          continue;
        }
      }
      if (v === "?" && ask < 0) ask = i;
      else if (v === ":" && ask >= 0) colon = i;
      else if (v === "||" || v === "??" || v === "?:") (or ??= []).push(i);
      else if (v === "&&") and = i;
      else if (BOOL.has(v)) bool = true;
      else if ((v === "=" || v === ":=" || v === "+=" || v === ".=" || v === "||=" || v === "??=") && assign < 0) assign = i;
      else if (v === "->" && (lang === "java" || lang === "kt")) arrow = i;
      else if ((v === "+" || v === "%" || v === "/" || v === "-" || v === "*" || v === "<<" || (v === "." && lang === "php")) && i > a) plus.push(i);
    } else if (t.k === "id" && i > a) {
      if (t.v === "or") (or ??= []).push(i);
      else if (t.v === "and") and = i;
      else if (lang === "py" && t.v === "if" && iff < 0) iff = i;
      else if (lang === "py" && t.v === "else" && iff >= 0) els = i;
      else if (lang === "py" && t.v === "for") return everyOne(C, T, a, i, b, d + 1);
      else if (BOOL_WORD.has(t.v) && lang !== "rb" && lang !== "php") bool = true;
      else if (t.v === "instanceof") bool = true;
    }
  }
  if (arrow >= 0) return ev(C, T, arrow + 1, b, d + 1), U;
  if (assign > a) return simple(C, T, a, b, d + 1);
  if (ask >= 0 && colon > ask) {
    ev(C, T, a, ask, d + 1);
    return choose([ev(C, T, ask + 1, colon, d + 1), ev(C, T, colon + 1, b, d + 1)]);
  }
  if (iff >= 0) {
    ev(C, T, iff + 1, els < 0 ? b : els, d + 1);
    return choose([ev(C, T, a, iff, d + 1), els < 0 ? U : ev(C, T, els + 1, b, d + 1)]);
  }
  const parts = (cuts) => {
    const out = [];
    let from = a;
    for (const c of [...cuts, b]) {
      out.push(ev(C, T, from, c, d + 1));
      from = c + 1;
    }
    return out;
  };
  if (or) return choose(parts(or));
  if (and >= 0) return ev(C, T, a, and, d + 1), ev(C, T, and + 1, b, d + 1);
  if (bool) {
    for (let i = a, from = a; i <= b; i++) {
      if (i < b && T[i].k === "op" && T[i].m > i) i = T[i].m;
      else if (i === b || (T[i].k === "op" ? BOOL.has(T[i].v) : T[i].k === "id" && BOOL_WORD.has(T[i].v))) {
        if (i > from) ev(C, T, from, i, d + 1);
        from = i + 1;
      }
    }
    return U;
  }
  if (plus.length) {
    const vs = parts(plus.slice(0, 80));
    const kinds = plus.map((i) => T[i].v);
    if (kinds[0] === "%" && (lang === "py" || lang === "rb")) return constant(vs[0]) ? filled(words(vs[0].p), vs[1].list ?? [vs[1]], vs[1].f) : U;
    if (kinds.some((k) => k === "-" || k === "*" || k === "%") || (kinds.includes("/") && lang !== "py")) return U;
    if (kinds.includes("/")) return { ...join(...vs.flatMap((v, n) => (n ? [lit("/"), v] : [v]))), path: true };
    return join(...vs);
  }
  return operand(C, T, a, b, d);
}

/** Python: "f"{k} = ?" for k in data": the list it makes; one that picks with an "if" gives back nothing that is known. */
function everyOne(C, T, a, i, b, d) {
  const top = (from, ...w) => {
    for (let k = from; k < b; k++) {
      if (T[k].k === "op" && T[k].m > k) k = T[k].m;
      else if (T[k].k === "id" && w.includes(T[k].v)) return k;
    }
    return b;
  };
  const c = top(i + 1, "in");
  const e = top(c + 1, "if", "for");
  const xs = ev(C, T, c + 1, e, d);
  if (e < b) return ev(C, T, e + 1, b, d), U;
  const old = [];
  for (let k = i + 1; k < c; k++) if (T[k].k === "id") old.push([T[k].v, C.env.get(T[k].v)]), C.env.set(T[k].v, each(xs));
  const v = ev(C, T, a, i, d);
  for (const [n, o] of old) o ? C.env.set(n, o) : C.env.delete(n);
  return V([{ u: true }], { list: [v] });
}
/** Python: whether what is between two brackets is made in one go: "x for x in xs". */
const madeOf = (C, T, a, b) => {
  if (C.F.lang !== "py") return false;
  for (let k = a + 1; k < b; k++) {
    if (T[k].k === "op" && T[k].m > k) k = T[k].m;
    else if (T[k].k === "id" && T[k].v === "for") return true;
  }
  return false;
};

/** Ruby: the names attr_reader and attr_accessor give a class. */
function attrs(c, F) {
  if (!c) return new Set();
  if (!c.attrs) {
    c.attrs = new Set();
    const body = F.text.slice(F.T[c.start].at, F.T[Math.min(c.to, F.T.length - 1)].end);
    for (const m of body.matchAll(/\battr_(?:reader|accessor)[ \t(]+(:[^\n)]{1,400})/g)) for (const n of m[1].matchAll(/:(\w+)/g)) c.attrs.add(n[1]);
  }
  return c.attrs;
}

const STARTS = set("if unless and or do then while until rescue in end else elsif when not is as");
/** One value with what follows it: a name, its keys, its calls. */
function operand(C, T, a, b, d) {
  const { lang } = C.F;
  const t = T[a];
  let v = U;
  let i = a + 1;
  if (t.k === "str") {
    if (t.words) v = V([{ u: true }], { list: t.words.map(lit) });
    else {
      const p = [];
      for (const x of t.parts.slice(0, 80)) {
        if (x.s !== null) p.push({ s: x.s });
        else if (/^:[^}]*[dfeg%]$/.test(x.spec)) p.push({ u: true });
        else p.push(...flat(ev(C, x.T, 0, x.T.length, d + 1)));
      }
      v = V(p.length ? p.slice(0, MAX) : [{ s: "" }]);
    }
    // two texts side by side are one
    while (i < b && T[i].k === "str" && !T[i].words && (lang === "py" || lang === "rb")) v = join(v, operand(C, T, i, ++i, d + 1));
    if (t.tick) {
      reaches(C, "command-flow", v, t.at);
      v = U;
    }
  } else if (t.k === "num") v = lit(t.v);
  else if (t.k === "sym") v = lit(t.v);
  else if (t.k === "re") v = U;
  else if (t.k === "op") {
    if (t.v === "(" && t.m > a) {
      const inside = said(T, a + 1, Math.min(t.m, a + 5));
      const next = T[t.m + 1];
      const cast = t.m + 1 < b && /^[\w.<>[\]]+$/.test(inside) && next && (next.k !== "op" || next.v === "(") && next.k !== "nl" && t.m <= a + 5 && !(next.k === "id" && STARTS.has(next.v));
      if (cast && /^(?:php|java|go)$/.test(lang)) {
        const x = operand(C, T, t.m + 1, b, d + 1);
        return /^(?:int|integer|float|double|bool|boolean|long|Integer|Long|short)$/.test(inside) ? U : x;
      }
      const l = madeOf(C, T, a + 1, t.m) ? [[a + 1, t.m]] : split(T, a + 1, t.m);
      v = l.length > 1 || T[t.m - 1]?.v === "," ? V([{ u: true }], { list: l.map(([x, y]) => ev(C, T, x, y, d + 1)) }) : ev(C, T, a + 1, t.m, d + 1);
      i = t.m + 1;
    } else if (t.v === "[" && t.m > a) {
      i = t.m + 1;
      if (lang === "go") {
        while (i < b && T[i].v !== "{") i++;
        if (T[i]?.m > i) (v = items(C, T, i + 1, T[i].m, d)), (i = T[i].m + 1);
      } else v = madeOf(C, T, a + 1, t.m) ? ev(C, T, a + 1, t.m, d + 1) : items(C, T, a + 1, t.m, d);
    } else if (t.v === "{" && t.m > a) {
      if (lang === "kt" || lang === "java") walk(C, a + 1, t.m, T);
      else v = items(C, T, a + 1, t.m, d);
      i = t.m + 1;
    } else if (t.v === "->" && lang === "rb") {
      while (i < b && T[i].v !== "{") i = T[i].m > i ? T[i].m + 1 : i + 1;
      if (T[i]?.m > i) walk(C, i + 1, T[i].m, T);
      return U;
    } else if (t.v === "!" || t.v === "-" || t.v === "~") return operand(C, T, Math.min(a + 1, b - 1), b, d + 1), U;
    else if (t.v === "::" && T[i]?.k === "id") return operand(C, T, i, b, d);
    else return U;
  } else if (t.k === "id") {
    const w = t.v;
    if (w === "not") return ev(C, T, a + 1, b, d + 1), U;
    if (w === "lambda" && lang === "py") return U;
    if ((w === "function" || w === "fn" || w === "func" || w === "static") && T[i]) {
      // a function written in place shares the names around it
      let o = i;
      while (o < b && T[o].v !== "(") o++;
      if (T[o]?.m > o) {
        params(T, lang, o).forEach((p) => C.env.set(p.name, reqOf(C, p)));
        let k = T[o].m + 1;
        while (k < b && T[k].v !== "{" && T[k].v !== "=>") k = T[k].m > k ? T[k].m + 1 : k + 1;
        if (T[k]?.v === "{" && T[k].m > k) walk(C, k + 1, T[k].m, T);
        else if (T[k]?.v === "=>") ev(C, T, k + 1, b, d + 1);
      }
      return U;
    }
    if (w === "new" && T[i]?.k === "id") {
      let n = T[i].v;
      let k = i + 1;
      while (T[k]?.v === "." && T[k + 1]?.k === "id" && k + 1 < b) (n = `${n}.${T[k + 1].v}`), (k += 2);
      if (T[k]?.v === "<") k = Math.max(k, angle(T, k, b)) + 1;
      if (T[k]?.v === "(" && T[k].m > k) (v = call(C, null, n.replace(/^\\/, ""), argsAt(C, T, k + 1, T[k].m, d), t.at, true)), (i = T[k].m + 1);
      else if (T[k]?.v === "[" && T[k].m > k) {
        i = T[k].m + 1;
        if (T[i]?.v === "{" && T[i].m > i) (v = items(C, T, i + 1, T[i].m, d)), (i = T[i].m + 1);
      } else (v = V([{ u: true }], { ty: n })), (i = k);
      if (T[i]?.v === "{" && T[i].m > i && i < b) i = T[i].m + 1;
    } else if (T[i]?.v === "(" && T[i].m > i && i < b) {
      v = call(C, null, w.replace(/^\\/, ""), argsAt(C, T, i + 1, T[i].m, d), t.at);
      i = T[i].m + 1;
    } else if (lang === "rb" && i < b && bare(T, i) && !C.env.has(w) && w !== "params") return call(C, null, w, argsAt(C, T, i, b, d), t.at);
    else if (lang === "go" && w === "map" && T[i]?.v === "[") {
      while (i < b && T[i].v !== "{") i = T[i].m > i ? T[i].m + 1 : i + 1;
      if (T[i]?.m > i) (v = items(C, T, i + 1, T[i].m, d)), (i = T[i].m + 1);
    } else if (lang === "rb" && !C.env.has(w) && /^[a-z_]/.test(w) && !/^(?:params|request|cookies|self|nil|true|false|super|session|flash)$/.test(w)) {
      C.now = t.at;
      v = attrs(C.fn.cls, C.F).has(w) ? mark(C, lookup(C, `@${w}`), w) : call(C, null, w, [], t.at);
      if (v.p[0].u && !v.f && !v.n) v = { ...v, n: w };
    } else {
      C.now = t.at;
      v = lookup(C, w);
    }
  }
  for (let go = 0; i < b && go < 60; go++) {
    const o = T[i];
    if (o.k !== "op") break;
    if (MEMBER.has(o.v) && !(lang === "php" && o.v === ".")) {
      let n = T[i + 1];
      if (n?.v === "(" && lang === "go") {
        i = n.m > i ? n.m + 1 : b;
        continue;
      }
      if (n?.v === "<" && lang !== "go") n = T[(i = angle(T, i + 1, b)) + 1];
      if (n?.k !== "id" || i < 0) break;
      i += 2;
      if (lang === "java" && T[i]?.v === "<" && angle(T, i, b) > 0 && T[angle(T, i, b) + 1]?.v === "(") i = angle(T, i, b) + 1;
      if (T[i]?.v === "(" && T[i].m > i && i < b) {
        v = call(C, v, n.v, argsAt(C, T, i + 1, T[i].m, d), n.at);
        i = T[i].m + 1;
      } else if (lang === "rb" && i < b && bare(T, i)) return call(C, v, n.v, argsAt(C, T, i, b, d), n.at);
      else if (lang === "rb" && !(v.n && /^[A-Z]/.test(v.n) && /^[A-Z]/.test(n.v))) v = rubyCall(C, v, n);
      else if (lang === "php" && o.v === "::") v = known(`${v.n ?? ""}.${n.v}`);
      else v = member(C, v, n.v, null, n.at);
    } else if (o.v === "[" && o.m > i) {
      const one = o.m === i + 2 ? T[i + 1] : null;
      const key = one && (one.k === "str" || one.k === "sym" || (one.k === "id" && lang === "php" && one.v[0] !== "$")) ? one.v : null;
      if (v.files) v = upload(C, o.at, "upload");
      else if (key === null) {
        const k = ev(C, T, i + 1, o.m, d + 1);
        // rows[0], path[:200] are still the visitor's; labels[sort] is a lookup
        const slice = one?.k === "num" || T.slice(i + 1, Math.min(o.m, i + 6)).some((x) => x.v === ":" || (x.v === "." && T[i + 2]?.v === "."));
        v = slice && !v.f && !v.list ? v : v.list && one?.k === "num" ? v.list[Number(one.v)] ?? U : v.vobj && textOf(k) === null && any(k) ? v : U;
        if (v.vobj && one?.k === "id") v = V([{ ...v.p[0] }]);
      } else if (v.req) v = fromRequest(C, v, key, null, o.at);
      else if (v.formOf) v = fromForm(C, v, key, o.at);
      else if (v.vobj || v.f || v.p[0]?.o) v = { ...typed(C, v, key), n: v.n ? `${v.n}.${key}` : null };
      else v = v.n && !/^(?:os\.environ|\$_(?:SESSION|SERVER|ENV)|ENV|session|config|settings|app\.config|current_app\.config|g)$/.test(v.n) ? V([{ o: { k: "stored", col: key, of: v.n }, via: [] }], { n: `${v.n}.${key}` }) : U;
      i = o.m + 1;
    } else if (o.v === "{" && o.m > i) {
      if (lang === "go" && v.n && /^[A-Z]/.test(lastOf(v.n))) {
        const x = items(C, T, i + 1, o.m, d);
        v = BUFFER.test(lastOf(v.n)) ? buffer(lastOf(v.n)) : V([{ u: true }], { ty: lastOf(v.n), f: x.f ?? new Map() });
      } else if (lang === "rb" || lang === "kt") walk(C, i + 1, o.m, T), (v = U);
      i = o.m + 1;
    } else if (o.v === "(" && o.m > i) {
      argsAt(C, T, i + 1, o.m, d);
      v = U;
      i = o.m + 1;
    } else if (o.v === "!") i++;
    else break;
  }
  return v;
}

/** Ruby: what follows a name with only a space between is its arguments. */
const bare = (T, i) => {
  const n = T[i];
  if (T[i - 1].end === n.at) return false;
  return n.k === "str" || n.k === "sym" || n.k === "num" || (n.k === "id" && !STARTS.has(n.v)) || (n.k === "op" && (n.v === "[" || n.v === "->" || n.v === "::") && T[i + 1]?.at === n.end);
};
function rubyCall(C, v, n) {
  if (v.vobj || v.req) return member(C, v, n.v, n.v === "read" ? [] : null, n.at);
  if (KEEP.has(n.v)) return member(C, v, n.v, [], n.at);
  if (CAST.test(n.v)) return U;
  const out = call(C, v, n.v, [], n.at);
  if (out !== U && !(out.p[0].u && !out.f && !out.ty)) return out;
  return member(C, v, n.v, null, n.at);
}

/** A checked form's value: form.cleaned_data["url"], when its field lets any text through. */
function fromForm(C, v, key, i) {
  if (C.F.lang === "php") return lets(rulesOf(C, v.formOf, key)) ? visitor(C, i, `form.${norm(key)}`, key) : U;
  const kind = fieldOf(C.R, C.F, v.formOf, key);
  return kind ? visitor(C, i, `form.${norm(key)}`, key, { url: kind === "url" }) : U;
}

/** A parameter of a function written in place: only a request is known. */
function reqOf(C, p) {
  const fake = { ...C, fn: { ...C.fn, head: "" } };
  const v = given(fake, p, 0);
  return v.req ? v : known(p.name);
}

/** An assignment or a plain expression between two places. */
function simple(C, T, a, b, d = 0) {
  const { lang, T: whole } = C.F;
  let eq = -1;
  for (let i = a; i < b; i++) {
    const t = T[i];
    if (t.k !== "op") continue;
    if (t.m > i) i = t.m;
    else if (t.v === "=" || t.v === ":=" || t.v === "+=" || t.v === ".=" || t.v === "||=" || t.v === "??=") {
      eq = i;
      break;
    } else if (t.v === "<<" && lang === "rb" && i === a + 1) {
      eq = i;
      break;
    } else if (t.v === "->" && lang !== "php") return ev(C, T, i + 1, b, d + 1);
  }
  if (eq < 0) {
    if (lang === "go" && T[a].v === "var" && T[a + 1]?.k === "id") {
      const st = T.slice(a + 2, a + 4).findIndex((t) => t.v === "struct");
      const o = a + 3 + st;
      if (st >= 0 && T[o]?.v === "{" && T[o].m > o) C.env.set(T[a + 1].v, V([{ u: true }], { decl: C.F.text.slice(T[o].end, T[T[o].m].at) }));
      else {
        const ty = lastOf(said(T, a + 2, b).replace(/[*[\]]/g, "")) || null;
        C.env.set(T[a + 1].v, BUFFER.test(ty ?? "") ? buffer(ty) : V([{ u: true }], { ty }));
      }
      return U;
    }
    return ev(C, T, a, b, d + 1);
  }
  const op = T[eq].v;
  // sets, values = [], []: each name gets its own
  const right = lang !== "java" && T[eq - 1] && split(T, a, eq).length > 1 ? split(T, eq + 1, b) : [];
  const v = right.length > 1 && right.length === split(T, a, eq).length ? V([{ u: true }], { list: right.map(([x, y]) => ev(C, T, x, y, d + 1)) }) : ev(C, T, eq + 1, b, d + 1);
  const nested = T === whole && C.fn.base !== undefined && (T[a].p !== C.fn.base || (lineDeep(T, a) ?? 0) > (C.fn.ind ?? 0));
  const targets = split(T, a, eq);
  const list = targets.length === 1 && T[targets[0][0]].v === "[" && T[targets[0][0]].m === targets[0][1] - 1 ? split(T, targets[0][0] + 1, T[targets[0][0]].m) : targets;
  list.forEach(([x, y], n) => {
    const val = list.length < 2 ? v : v.list ? v.list[n] ?? U : lang === "go" && n > 0 ? U : v;
    assign(C, T, x, y, op, val, nested);
  });
  return v;
}
/** How deep the line a word is on starts, for the languages that go by lines. */
const lineDeep = (T, i) => (T[i - 1]?.k === "nl" ? T[i - 1].ind : null);

function assign(C, T, a, b, op, v, nested) {
  const { lang } = C.F;
  // the name is the last chain of what is left of the "=": "private String url", "val url: String", "$data['sort']"
  let type = null;
  let i = a;
  if (lang === "java") {
    let k = b - 1;
    while (k > a && T[k].k === "id" && T[k - 1].k !== "op") k--;
    if (T[b - 1].k === "id" && b - 1 > a && !MEMBER.has(T[b - 2].v)) (i = b - 1), (type = classy(said(T, a, b - 1)));
  } else if (lang === "kt") {
    while (i < b && /^(?:val|var|private|const|override|internal|public|protected|lateinit)$/.test(T[i].v)) i++;
    if (T[i + 1]?.v === ":") type = classy(said(T, i + 2, b));
  } else if (lang === "go" && /^(?:var|const)$/.test(T[a].v)) i++;
  else if (lang === "php") while (i < b - 1 && T[i].k === "id" && T[i].v[0] !== "$") i++;
  if (T[i]?.k !== "id") return;
  if (lang === "php" && op === "=" && b === i + 3 && T[i + 1].v === "[" && T[i + 1].m === i + 2) {
    const l = C.env.get(T[i].v);
    if (l?.list) l.list.length < 60 && l.list.push(v);
    else C.env.set(T[i].v, V([{ u: true }], { list: [v] }));
    return;
  }
  const { key } = chainAt(T, i, lang);
  const [root, ...segs] = key.split(".");
  const me = C.fn.recv && root === C.fn.recv && segs.length ? `@${segs.shift()}` : root;
  const from = new Set();
  if (C.fn.derives.length < 400) for (const x of v.p) if (x.o) for (const [fn, k] of x.via) if (fn === C.fn) from.add(k);
  const full = [me, ...segs].join(".");
  if (from.size) C.fn.derives.push({ to: full, from: [...from] });
  const old = segs.length ? null : C.env.get(me);
  if (op === "+=" || op === ".=" || op === "<<") v = join(old ?? U, v);
  else if ((op === "||=" || op === "??=") && old) v = choose([old, v]);
  if (type && !v.ty) v = { ...v, ty: type };
  if (segs.length) {
    const o = C.env.get(me);
    if (segs.length > 1) return;
    const cur = o?.f?.get(segs[0]) ?? (o ? typed(C, mark(C, o, me), segs[0]) : U);
    if (nested && any(cur) && !any(v)) return;
    const f = new Map(o?.f ?? []);
    f.set(segs[0], v);
    // (keys that are not set here are still what the object came with)
    C.env.set(me, { ...(o ?? U), f, over: !!o?.p[0]?.o });
    return;
  }
  // a value put in place only sometimes does not take the visitor's away
  if (nested && old && any(old) && !any(v)) return;
  C.env.set(me, v);
  if (me[0] === "@") {
    const k = me.slice(1);
    if (!C.sum.sets.has(k) || any(v)) C.sum.sets.set(k, v);
  }
}

const HEADS = set("if elif elsif elseif while unless until switch match case when with for foreach else try catch except finally rescue ensure begin do default select synchronized using");
const DECL = set("class interface enum record struct namespace trait object companion package import use static public private protected abstract final data sealed module open internal type");

/** The statements between two places, in the order they are written. */
function walk(C, a, b, T = C.F.T) {
  const { lang } = C.F;
  const main = T === C.F.T;
  for (let i = a; i < b && C.fuel > 0; ) {
    const t = T[i];
    C.fuel--;
    if (main && i !== C.fn.start && C.F.skip.has(i) && !(C.fn.from > i)) {
      const to = C.F.skip.get(i);
      if (to > i) {
        i = to;
        continue;
      }
    }
    if (t.k === "nl" || (t.k === "op" && /^[;{})\],:|]$/.test(t.v)) || (t.v === "async" && lang === "py")) {
      i++;
      continue;
    }
    if (t.k === "id" && HEADS.has(t.v) && T[i + 1]?.v !== "=" && T[i + 1]?.v !== ".") {
      i = heading(C, T, i, b);
      continue;
    }
    // where this statement ends
    let e = i;
    let block = t.k === "id" && DECL.has(t.v) && lang !== "py" && lang !== "rb" && T[i + 1]?.k === "id";
    for (; e < b; e++) {
      const x = T[e];
      if (x.k === "nl") break;
      if (x.k === "id" && lang === "rb" && e > i && /^(?:if|unless|while|until|rescue|do)$/.test(x.v)) break;
      if (x.k !== "op") {
        if (x.k === "id" && /^(?:class|interface|enum|record|trait|object)$/.test(x.v) && e < i + 6 && lang !== "rb") block = true;
        continue;
      }
      if (x.v === ";" || (x.v === "}" && x.m < i) || (x.v === ")" && x.m < i)) break;
      if (x.v === "{" && block) break;
      if (x.m > e) e = x.m;
    }
    e = Math.min(e, b);
    if (e === i) {
      i++;
      continue;
    }
    if (block && T[e]?.v === "{") {
      i = e + 1;
      continue;
    }
    if (t.v === "return" || (C.fn.expr && !C.did) || (lang === "rb" && last(T, e, b))) {
      C.did = true;
      const from = t.v === "return" ? i + 1 : i;
      let to = e;
      if (lang === "go") to = split(T, from, e)[0]?.[1] ?? e;
      const v = simple(C, T, from, to);
      if (main || t.v !== "return") C.sum.ret = C.sum.ret ? choose([C.sum.ret, v]) : v;
    } else simple(C, T, i, e);
    i = e;
  }
}
/** Ruby gives back the last thing a method says. */
const last = (T, e, b) => {
  let k = e;
  while (k < b && T[k].k === "nl") k++;
  return k >= b;
};

/** if, for, with, switch: what is between the word and its block; gives back where the block starts. */
function heading(C, T, i, b) {
  const { lang } = C.F;
  const w = T[i].v;
  if ((lang === "java" || lang === "php" || lang === "kt") && T[i + 1]?.v === "(" && T[i + 1].m > i) {
    const [x, y] = [i + 2, T[i + 1].m];
    if (w === "foreach" || w === "for") {
      let c = x;
      while (c < y && !(T[c].v === "as" || T[c].v === ":" || T[c].v === "in" || T[c].v === ";")) c = T[c].m > c ? T[c].m + 1 : c + 1;
      if (T[c]?.v === ";") for (const [p, q] of split(T, x, y, ";")) simple(C, T, p, q);
      else {
        const xs = ev(C, T, lang === "php" ? x : c + 1, lang === "php" ? c : y);
        const names = [];
        for (let k = lang === "php" ? c + 1 : x; k < (lang === "php" ? y : c); k++) if (T[k].k === "id") names.push(T[k].v);
        if (names.length) C.env.set(names.at(-1), each(xs));
        // foreach ($data as $key => $value)
        if (names.length === 2 && lang === "php") C.env.set(names[0], each(xs));
      }
    } else if (w === "catch") return y + 1;
    else if (w === "try") for (const [p, q] of split(T, x, y, ";")) simple(C, T, p, q);
    else simple(C, T, x, y);
    return y + 1;
  }
  let e = i + 1;
  for (; e < b; e++) {
    const t = T[e];
    if (t.k === "nl") break;
    if (t.k !== "op") {
      if (t.k === "id" && t.v === "then") break;
      continue;
    }
    if (lang === "go" && t.v === "{") break;
    if (lang === "py" && t.v === ":") break;
    if (t.v === "{" && lang !== "py" && lang !== "rb") break;
    if (lang !== "py" && t.v === ":" && (w === "case" || w === "default")) break;
    if (t.v === ";" && lang !== "go") break;
    if (t.m > e) e = t.m;
    else if (t.v === "}" || t.v === ")") break;
  }
  e = Math.min(e, b);
  if (w === "with" && lang === "py") {
    for (const [p, q] of T[i + 1]?.v === "(" && T[i + 1].m === e - 1 ? split(T, i + 2, e - 1) : split(T, i + 1, e)) {
      let as = p;
      while (as < q && T[as].v !== "as") as = T[as].m > as ? T[as].m + 1 : as + 1;
      const v = ev(C, T, p, as);
      if (as < q && T[as + 1]?.k === "id") C.env.set(T[as + 1].v, v);
    }
  } else if (w === "for" && lang !== "go") {
    let c = i + 1;
    while (c < e && T[c].v !== "in") c++;
    const xs = ev(C, T, c + 1, e);
    for (let k = i + 1; k < c; k++) if (T[k].k === "id") C.env.set(T[k].v, each(xs));
  } else if (!/^(?:else|try|finally|ensure|begin|do|default|except|catch|rescue|select)$/.test(w)) for (const [p, q] of split(T, i + 1, e, ";")) simple(C, T, p, q);
  return e;
}
/** One of what is in a value; of a dictionary, one of its keys. The names of a class's own fields are the app's, not the visitor's. */
const each = (v) => {
  if (v.list) return choose(v.list);
  if (v.f || v.only || (v.vobj && v.ty)) return U;
  if (/^(?:param|field)$/.test(v.p[0]?.o?.k ?? "") && v.p.length === 1) return { ...drill(v, "*"), n: null };
  return v.vobj || v.p[0]?.o ? { ...v, n: null } : U;
};

/** Walks one function, once: what it gives back, what it sets, which of its parameters reach a dangerous call. */
function analyze(R, fn) {
  if (fn.state || R.deep > 14) return;
  const F = fn.F;
  if (!fn.isTop && !F.top.state) analyze(R, F.top);
  fn.state = 1;
  R.deep++;
  fn.sum = { ret: null, sinks: [], sets: new Map(), binds: new Set() };
  fn.env = new Map();
  const C = { R, F, fn, env: fn.env, sum: fn.sum, fuel: Math.min(400_000, (fn.to - fn.from) * 30 + 2000), now: F.T[fn.start]?.at ?? 0, did: false };
  fn.base = F.T[fn.from]?.p ?? -1;
  for (let i = fn.from; i < fn.to && i < fn.from + 40; i++) {
    if (F.T[i].k === "nl") {
      fn.ind = F.T[i].ind;
      break;
    }
  }
  fn.params.forEach((p, i) => fn.env.set(p.name, given(C, p, i)));
  if (F.T.length) walk(C, fn.from, Math.min(fn.to, F.T.length));
  R.deep--;
  fn.state = 2;
}

// ------------------------------------------------------------------------------------------------------- all of it

const gives = (v) => v.p.some((x) => x.o?.k === "visitor") || (!!v.f && [...v.f.values()].some((y) => y.p.some((x) => x.o?.k === "visitor")));

/** Files where a visitor's words come in. */
const WEB = {
  py: /\brequest\.(?:args|form|values|GET|POST|query_params|json|data|files|cookies|headers|body|query|match_info|rel_url|get_json|get_data|FILES|COOKIES|META|PUT|stream)\b|\bfastapi\b|\bAPIRouter\b|\b(?:cleaned|validated)_data\b|\bvalidate_on_submit\b/,
  php: /\$_(?:GET|POST|REQUEST|COOKIE)\b|\bRequest\b|\brequest\(|php:\/\/input|\$request\b|filter_input/,
  rb: /\bparams\b|\bcookies\b/,
  go: /http\.Request\b|gin\.Context|echo\.Context|fiber\.Ctx/,
  java: /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b|HttpServletRequest|javax\.ws|jakarta\.ws|@Controller|@Path\b/,
  kt: /@(?:Get|Post|Put|Patch|Delete|Request)Mapping\b|io\.ktor/,
};
/** Files that run a command or a template: what users saved can reach these without a request nearby. */
const RUNS = { py: /shell\s*=\s*True|os\.(?:system|popen)|render_template_string|from_string|\bTemplate\(/, php: /\b(?:shell_exec|exec|system|passthru|popen|proc_open)\s*\(|createTemplate|Blade::render/, rb: /\bsystem\b|`|%x|ERB\.new|\bOpen3\b|\brender\s*\(?\s*inline:/ };

/** What is found: Map(rule -> places). */
export function holes(repo) {
  const { found, add } = collector();
  const files = new Map();
  for (const [file, text] of repo.files) {
    const lang = langOf(file);
    if (lang && text.length < 600_000) files.set(file, { lang, text });
  }
  if (!files.size) return found;
  const R = { files, index: indexOf(files), open: new Map(), writes: new Map(), returns: new Set(), add, deep: 0, rails6: false, routes: "", said: new Set() };
  for (const [file, x] of files) if (x.lang === "rb" && /(?:^|\/)config\/application\.rb$/.test(file)) R.rails6 = Number(/load_defaults\s*\(?\s*([\d.]+)/.exec(x.text)?.[1] ?? 0) >= 6;
  for (const [file, x] of files) if (x.lang === "rb" && /(?:^|\/)config\/routes(?:\/.+)?\.rb$/.test(file) && R.routes.length < 400_000) R.routes += `${x.text}\n`;
  // a method that is given nothing can still hand back what a visitor sent, when its file reads the request
  for (const [key, list] of R.index.fns) if (list.length === 1 && WEB[files.get(list[0]).lang].test(files.get(list[0]).text)) R.returns.add(key);
  const start = (file) => {
    const F = open(R, file);
    if (!F) return;
    analyze(R, F.top);
    for (const fn of F.fns) analyze(R, fn);
  };
  const done = new Set();
  const visit = (file) => !done.has(file) && !TOOLING.test(file) && (done.add(file), start(file));
  for (const [file, x] of files) if (WEB[x.lang].test(x.text) || RUNS[x.lang]?.test(x.text)) visit(file);
  // files that read the request through a helper of the project: post_string("name"), read_json()
  for (let go = 0; go < 2; go++) {
    const names = new Map();
    for (const F of R.open.values()) for (const fn of F?.fns ?? []) if (fn.name.length > 3 && fn.sum && ((fn.sum.ret && gives(fn.sum.ret)) || fn.sum.binds.size)) names.set(fn.name, F.lang);
    if (!names.size) break;
    const re = new RegExp(`(?<![\\w$])(?:${[...names.keys()].slice(0, 200).map(escaped).join("|")})\\s*\\(`);
    for (const [file, x] of files) if (!done.has(file) && re.test(x.text)) visit(file);
  }
  return found;
}
