// Who may do it, and to whose record, in Python, PHP, Ruby, Go, Java and Kotlin: a record found by the id in the address
// that nobody ties to the person signed in, a staff route outside the check the other staff routes have, and a form or
// a body saved whole on a model with a role or a balance. lang.mjs follows a visitor's words into a dangerous call; here
// the call is an ordinary one and what is missing is a check. base.mjs holds the rules for these rules.
//
// How it reads: each file once into its text without comments and without the insides of its strings (openText), its
// functions and their statements. From the whole repository: the tables and models with their columns (tablesOf), who
// guards which handler (guards of a route group, a router, a decorator, a filter), then the three questions.
//
// Invariants:
// - A record is only named when the project itself says whose it is: somewhere else the same table is asked for the
//   signed-in person's own rows. Without that sentence in the code the records may well be everybody's.
// - Any word of a check in the handler, its decorators, its class or its route (an owner compared, a policy, a role, a
//   403, row level security on the table) keeps it quiet, and so does a guard whose name says nothing known.
// - Staff pages, scripts and migrations are not a visitor's.
// - Bounded: one pass over each file, statements and functions are capped, and calls are followed one step.

import { collector, place, TOOLING } from "./base.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "record-any-user": {
    title: "A signed-in person can reach someone else's record", score: 76, cwe: ["CWE-639", "CWE-862"],
    why: "This finds the record only by the id in the address. Anyone with an account can change that number and reach what belongs to another customer. Other pages of your app do ask whose it is.",
    fix: "Ask for the owner in the same lookup (WHERE id = ? AND user_id = ?, with the signed-in person's id) and answer 404 when nothing is found.",
  },
  "staff-route-open": {
    title: "A staff page opens without signing in", score: 84, cwe: ["CWE-306", "CWE-862"],
    why: "The other staff pages next to it check who is asking, and this one was left out. Anyone who knows the address can open it.",
    fix: "Put it in the same group as the other staff routes, or give it the same check they have.",
  },
  "staff-route-any-user": {
    title: "Any signed-in person can open a staff page", score: 78, cwe: ["CWE-862"],
    why: "This page only asks for a sign-in, while the other staff pages next to it also ask for a staff account. Every customer with an account can open it.",
    fix: "Move it into the staff group, or give it the same check the other staff routes have.",
  },
  "fields-role": {
    title: "A visitor can give themselves a role your form never shows", score: 82, cwe: ["CWE-915", "CWE-269"],
    why: "Every field the browser sends is saved, and the role is one of them. Someone who adds it to the request becomes staff or an admin.",
    fix: "Name the fields a visitor may set, and change the role only in a route that asks for an admin first.",
  },
  "fields-credit": {
    title: "A visitor can give themselves credit or a paid plan", score: 72, cwe: ["CWE-915"],
    why: "Every field the browser sends is saved, and the balance or the plan is one of them. Someone who adds it to the request gets it for free.",
    fix: "Name the fields a visitor may set, and change credit and plans only from your payment code.",
  },
};

const FIXES = {
  "record-any-user": {
    py: "Add the owner to the lookup: get_object_or_404(Invoice, pk=pk, user=request.user), filter_by(id=id, user_id=current_user.id), or WHERE id = %s AND user_id = %s. Answer 404 when nothing is found.",
    php: "Start from the signed-in person: $request->user()->invoices()->findOrFail($id), or call $this->authorize('view', $invoice) with a policy. In plain SQL: WHERE id = ? AND user_id = ?.",
    rb: "Start from the signed-in person: current_user.invoices.find(params[:id]). It answers 404 for somebody else's.",
    go: "Add the owner to the query, WHERE id = $1 AND user_id = $2, with the signed-in person's id, and answer 404 when no row comes back.",
    java: "Look it up with its owner, findByIdAndOwnerId(id, user.getId()), and answer 404 when nothing is found.",
    kt: "Look it up with its owner, findByIdAndOwnerId(id, user.id), and answer 404 when nothing is found.",
  },
  fields: {
    py: "List the fields the form may set, fields = [\"name\", \"phone\"], in place of exclude or \"__all__\". Keep the role and money fields in a form of their own behind the staff check.",
    php: "Save only what validate() returns: $data = $request->validate([...]) and then update($data), or $request->only(['name', 'phone']).",
    rb: "Name the fields with permit(:name, :phone), without the role or the balance, and set those only in an admin controller.",
    go: "Decode into a small struct that holds only the fields a visitor may set, then copy them one by one.",
    java: "Take a small class or record with only the fields a visitor may set, and copy them one by one.",
    kt: "Take a small data class with only the fields a visitor may set, and copy them one by one.",
  },
};

// -------------------------------------------------------------------------------------------------- reading a file

const EXT = { py: "py", php: "php", rb: "rb", go: "go", java: "java", kt: "kt" };
const langOf = (p) => (/\.blade\.php$/i.test(p) ? null : EXT[p.slice(p.lastIndexOf(".") + 1).toLowerCase()] ?? null);
const spaces = (t) => t.replace(/[^\n]/g, " ");
const MAX = { file: 600_000, line: 20_000, functions: 2500, steps: 1500, body: 40_000 };

/** A source file: { file, lang, text, code, bare, keyed, close, strings }. `strings`: [from, to] of each string's insides. */
function openText(file, text, lang) {
  const n = text.length;
  const cuts = [];
  const strings = [];
  const dead = {};
  const hash = lang === "py" || lang === "rb" || lang === "php";
  const slash = lang !== "py" && lang !== "rb";
  const eol = (i) => {
    const e = text.indexOf("\n", i);
    return e < 0 ? n : e;
  };
  let i = 0;
  if (lang === "php") {
    const open = text.indexOf("<?");
    i = open < 0 ? n : open;
    cuts.push([0, i]);
  }
  for (; i < n; i++) {
    const c = text[i];
    if (lang === "php" && c === "?" && text[i + 1] === ">") {
      const next = text.indexOf("<?", i + 2);
      cuts.push([i, next < 0 ? n : next]);
      i = (next < 0 ? n : next) - 1;
    } else if (c === "#" && hash) {
      if ((lang === "php" && text[i + 1] === "[") || (lang === "rb" && i > 0 && !/[\s;)\]}]/.test(text[i - 1]))) continue;
      const e = eol(i);
      cuts.push([i, e]);
      i = e - 1;
    } else if (c === "/" && slash && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const e = text[i + 1] === "/" ? eol(i) : text.indexOf("*/", i + 2) + 2;
      const to = e < i + 2 ? n : e;
      cuts.push([i, to]);
      i = to - 1;
    } else if (c === '"' || c === "'" || (c === "`" && lang === "go")) {
      const three = c === '"' || lang === "py" ? c + c + c : null;
      if (three && lang !== "go" && lang !== "php" && lang !== "rb" && text.startsWith(three, i)) {
        const e = text.indexOf(three, i + 3);
        if (e < 0) {
          i += 2;
          continue;
        }
        strings.push([i + 3, e]);
        i = e + 2;
        continue;
      }
      if ((dead[c] ?? -1) >= i || (lang === "rb" && text[i - 1] === "?")) continue;
      const many = lang === "php" || lang === "rb" || c === "`";
      let k = i + 1;
      while (k < n && text[k] !== c && (many || text[k] !== "\n")) k += text[k] === "\\" && c !== "`" ? 2 : 1;
      if (text[k] !== c) {
        dead[c] = k;
        continue;
      }
      strings.push([i + 1, k]);
      i = k;
    } else if ((c === "<" && lang === "php" && text.startsWith("<<<", i)) || (c === "<" && lang === "rb" && /^<<[~-][A-Z"']/.test(text.slice(i, i + 4)))) {
      const m = /^<<[<~-]?[ \t]*["']?(\w+)["']?/.exec(text.slice(i, i + 80));
      const from = m ? eol(i) : n;
      const stop = m ? text.slice(from, from + 20_000).search(new RegExp(`\\n[ \\t]{0,40}${m[1]}\\b`)) : -1;
      if (stop < 0) continue;
      // the rest of the line is read first in Ruby; its brackets close there
      strings.push([from, from + stop + 1]);
      if (lang === "php") i = from + stop;
    }
  }
  strings.sort((a, b) => a[0] - b[0]);
  const blank = (list, all) => {
    let out = "";
    let at = 0;
    for (const [a, b, s] of list) {
      if (a < at) continue;
      out += text.slice(at, a) + (s && all ? " ".repeat(b - a) : spaces(text.slice(a, b)));
      at = b;
    }
    return out + text.slice(at);
  };
  const inner = (list) => blank([...cuts, ...list.map(([a, b]) => [a, b, 1])].sort((a, b) => a[0] - b[0]), true);
  const code = blank(cuts, false);
  const bare = inner(strings);
  // with the short strings that are names left in: session["user_id"]
  const keyed = inner(strings.filter(([a, b]) => b - a > 40 || !/^[\w.:-]*$/.test(text.slice(a, b))));
  const close = new Int32Array(n);
  const open = [];
  const shut = { ")": "(", "]": "[", "}": "{" };
  for (let k = 0; k < n; k++) {
    const c = bare[k];
    if (c === "(" || c === "[" || c === "{") open.push(k);
    else if (c === ")" || c === "]" || c === "}") {
      for (let d = open.length - 1; d >= 0 && d > open.length - 4; d--) {
        if (bare[open[d]] !== shut[c]) continue;
        close[open[d]] = k;
        close[k] = open[d];
        open.length = d;
        break;
      }
    }
  }
  return { file, lang, text, code, bare, keyed, close, strings };
}

/** Where a block of Python ends: the first line after `i` no deeper than `ind`. */
function pyEnd(bare, i, ind) {
  for (let k = bare.indexOf("\n", i); k >= 0; ) {
    const at = k + 1;
    k = bare.indexOf("\n", at);
    let a = at;
    while (bare[a] === " " || bare[a] === "\t") a++;
    if (a < bare.length && bare[a] !== "\n" && bare[a] !== "\r" && bare[a] !== ")" && a - at <= ind) return at;
  }
  return bare.length;
}

/** What is written in front of a function or a class: its annotations and words, back to the statement before it. */
function headAt(f, i) {
  let k = i - 1;
  for (const min = Math.max(0, i - 1500); k > min; k--) {
    const c = f.bare[k];
    if ((c === ")" || c === "]") && f.close[k] && f.close[k] < k) k = f.close[k];
    else if (c === ";" || c === "{" || c === "}") break;
  }
  return f.code.slice(k + 1, i);
}

/** Python's decorators above a line, at its depth. */
function decorators(f, at, ind) {
  let start = at;
  for (let go = 0; go < 12 && start > 0; go++) {
    let a = f.bare.lastIndexOf("\n", start - 2) + 1;
    const line = f.bare.slice(a, start);
    const last = a + line.trimEnd().length - 1;
    if (f.bare[last] === ")" && f.close[last] < a) a = f.bare.lastIndexOf("\n", f.close[last]) + 1;
    if (f.bare[a + ind] !== "@") break;
    start = a;
  }
  return f.code.slice(start, at);
}

/** Where a block of Ruby ends: the first `end` after `from` at the depth `ind`. */
function endWord(f, ind, from) {
  if (!f.ends) {
    f.ends = new Map();
    for (const m of f.bare.matchAll(/^([ \t]*)end\b/gm)) {
      if (!f.ends.has(m[1].length)) f.ends.set(m[1].length, []);
      f.ends.get(m[1].length).push(m.index);
    }
  }
  const list = f.ends.get(ind) ?? [];
  let a = 0;
  for (let b = list.length; a < b; ) {
    const mid = (a + b) >> 1;
    if (list[mid] > from) b = mid;
    else a = mid + 1;
  }
  return Math.min(list[a] ?? f.bare.length, from + MAX.body, f.bare.length);
}

/** The classes of a file: { name, head, bases, at, from, to }. */
function classesOf(f) {
  const out = [];
  for (const m of f.bare.matchAll(/(?<![\w.$:@-])(?:class|record|module|interface)[ \t]+([\w:]+)/g)) {
    if (out.length >= 300) break;
    const line = f.bare.lastIndexOf("\n", m.index) + 1;
    const ind = m.index - line;
    const name = f.code.slice(m.index, m.index + m[0].length).split(/[ \t]+/)[1];
    if (f.lang === "py" || f.lang === "rb") {
      if (f.bare.slice(line, m.index).trim() || (f.lang === "py" && !m[0].startsWith("class"))) continue;
      const shut = f.bare[m.index + m[0].length] === "(" ? f.close[m.index + m[0].length] : 0;
      const eol = f.bare.indexOf("\n", shut || m.index);
      const from = eol < 0 ? f.bare.length : eol;
      out.push({ name, kind: m[0].split(/\s/)[0], head: f.lang === "py" ? decorators(f, line, ind) : "", bases: f.code.slice(m.index + m[0].length, from), at: m.index, from, to: f.lang === "py" ? pyEnd(f.bare, from, ind) : endWord(f, ind, from) });
    } else {
      let open = m.index + m[0].length;
      for (const max = open + 1500; open < max && open < f.bare.length && f.bare[open] !== "{" && f.bare[open] !== ";"; open++) if (f.bare[open] === "(" && f.close[open]) open = f.close[open];
      const body = f.bare[open] === "{" && f.close[open] ? [open + 1, f.close[open]] : [open, open];
      out.push({ name, kind: m[0].split(/\s/)[0], head: headAt(f, m.index), bases: f.code.slice(m.index + m[0].length, open), at: m.index, from: body[0], to: body[1] });
    }
  }
  return out;
}

const NOT_A_NAME = /^(?:if|for|foreach|while|switch|catch|using|synchronized|when|return|new|else|elseif|match|do|try|with|use|fn|function|func|fun|super|this)$/;

/** The named functions of a file: { f, name, head, params, at, from, to, cls, recv }. */
function functionsOf(f) {
  const out = [];
  // functions inside functions are read twice, a file of nothing but openings is not
  let left = 4 * f.bare.length;
  const add = (x) => out.length < MAX.functions && x.to > x.from && (left -= x.to - x.from) > 0 && out.push({ f, recv: "", ...x });
  const { bare, code, close, lang } = f;
  if (lang === "py") {
    for (const m of bare.matchAll(/^([ \t]*)(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(/gm)) {
      const open = m.index + m[0].length - 1;
      if (!close[open]) continue;
      const colon = bare.indexOf(":", close[open]);
      if (colon < 0) continue;
      add({ name: m[2], head: decorators(f, m.index, m[1].length), params: code.slice(open + 1, close[open]), at: m.index + m[1].length, from: colon + 1, to: pyEnd(bare, colon, m[1].length) });
    }
  } else if (lang === "rb") {
    for (const m of bare.matchAll(/^([ \t]*)(?:(?:private|protected)[ \t]+)?def[ \t]+(?:self\.)?([\w?!]+)/gm)) {
      if (out.length >= MAX.functions) break;
      const at = m.index + m[0].length;
      const line = bare.indexOf("\n", at);
      const from = line < 0 ? bare.length : line;
      const one = /^[ \t]*(?:\([^)\n]*\))?[ \t]*=/.test(bare.slice(at, from));
      add({ name: m[2], head: "", params: bare[at] === "(" && close[at] ? code.slice(at + 1, close[at]) : "", at: m.index + m[1].length, from: one ? at : from, to: one ? from : endWord(f, m[1].length, from) });
    }
  } else if (lang === "go") {
    for (const m of bare.matchAll(/^func[ \t]*(?:\(([^()\n]{0,100})\)[ \t]*)?(\w+)[ \t]*\(/gm)) {
      const open = m.index + m[0].length - 1;
      if (!close[open]) continue;
      let k = close[open] + 1;
      while (k < bare.length && bare[k] !== "{" && bare[k] !== "\n") k = bare[k] === "(" && close[k] ? close[k] + 1 : k + 1;
      if (bare[k] === "{" && close[k]) add({ name: m[2], recv: /(\w+)\s*$/.exec((m[1] ?? "").replace(/\[.*/, ""))?.[1] ?? "", head: "", params: code.slice(open + 1, close[open]), at: m.index, from: k + 1, to: close[k] });
    }
  } else {
    const word = lang === "php" ? /\bfunction\s+&?(\w+)\s*\(/g : lang === "kt" ? /\bfun\s+(?:<[^<>\n]{1,60}>\s*)?(?:\w+\.)?(\w+)\s*\(/g : /\b(\w+)\s*\(/g;
    for (const m of bare.matchAll(word)) {
      const open = m.index + m[0].length - 1;
      if (!close[open] || NOT_A_NAME.test(m[1])) continue;
      const w = lang === "java" ? /\s*(?:throws\s+[\w., ]+)?\{/y : /\s*(?::\s*[\w\\?|<>.,]{1,80}(?:[ ,]{1,4}[\w\\?|<>.,]{1,80}){0,4})?\s*[{=]/y;
      w.lastIndex = close[open] + 1;
      const x = w.exec(bare);
      if (!x) continue;
      if (lang === "java" && (!/[\w>\]]\s+$/.test(bare.slice(Math.max(0, m.index - 60), m.index)) || /\b(?:new|return|else|throw)\s+$/.test(bare.slice(Math.max(0, m.index - 20), m.index)))) continue;
      const from = w.lastIndex;
      const to = bare[from - 1] === "{" ? close[from - 1] : bare.indexOf("\n", from);
      add({ name: m[1], head: headAt(f, m.index), params: code.slice(open + 1, close[open]), at: m.index, from, to: to || from });
    }
  }
  return out;
}

/** The statements between two places, one after the other: [from, to][]. What is in brackets belongs to its statement. */
function steps(f, from, to) {
  const { bare, close, lang } = f;
  const lines = lang === "py" || lang === "rb" || lang === "go" || lang === "kt";
  const out = [];
  let a = from;
  const put = (k) => {
    while (a < k && /\s/.test(bare[a])) a++;
    if (k > a && out.length < MAX.steps) out.push([a, k]);
    a = k + 1;
  };
  for (let k = from; k < to; k++) {
    const c = bare[k];
    if ((c === "(" || c === "[") && close[k] > k) k = close[k];
    else if (c === "{" && close[k] > k) {
      const before = bare.slice(Math.max(a, k - 60), k).trimEnd();
      if (lang === "py" || lang === "rb" || (lang === "go" && /[\w\]]$/.test(before) && !/\b(?:else|select|for)$/.test(before) && !/^\s*(?:if|for|switch|select|func)\b/.test(bare.slice(a, a + 60)))) k = close[k];
      else put(k);
    } else if (c === "}" || c === ";") put(k);
    else if (c === "\n" && lines) {
      const before = bare.slice(Math.max(a, k - 60), k).trimEnd();
      if (/(?:[+\-*/&|,.=<\\]|\b(?:and|or))$/.test(before) || /^\s*(?:[.?&]\.?[A-Za-z]|\|\||&&)/.test(bare.slice(k, k + 100))) continue;
      put(k);
    }
  }
  put(to);
  return out;
}

// ------------------------------------------------------------------------------------------- the words of a check

const any = (list) => (list.length ? new RegExp(`(?<![\\w$])(?:${[...new Set(list)].map((x) => x.replace(/[$]/g, "\\$&")).join("|")})(?!\\w)`) : null);
const snake = (t) => t.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
/** One table or model under one name: "pet_files", "PetFile" and "PetFiles" are the same. */
export function tableKey(name) {
  const t = snake(name).replace(/_/g, "");
  if (/ies$/.test(t)) return `${t.slice(0, -3)}y`;
  if (/(?:ss|sh|ch|x)es$/.test(t)) return t.slice(0, -2);
  return /s$/.test(t) && !/(?:ss|us|is)$/.test(t) ? t.slice(0, -1) : t;
}

/** A column that says whose a row is. Whether it is the signed-in person's is seen from how the project uses it. */
const OWNER = /^(?:\w+_)?(?:user|owner|customer|patient|client|member|guest|account|author|student|tenant|buyer|seller|employee|org|organi[sz]ation|company|team|workspace|business|profile|shop|store|restaurant|merchant|vendor|host|renter|subscriber|holder|person|learner|teacher|driver|rider|creator|household|family|membership)(?:_?(?:id|uuid|pk))?$/;
/** Whose data hurts when a stranger reads it, by the table's name or its columns. */
const PRIVATE = /invoice|order|booking|appointment|reservation|payment|receipt|transaction|document|file|attachment|upload|message|conversation|ticket|prescription|record|medical|patient|claim|contract|loan|statement|subscription|address|card|account|report|letter|note|diary|journal|application|resume|quote|estimate|payslip|salary|expense|trip|delivery|shipment|submission|refund|bill|contact|client|customer|transfer|withdrawal|wallet|scan|photo_?id|passport|visit|consult|session|task|todo|project|request/;
const PRIVATE_COLUMN = /^(?:\w+_)?(?:email|phone|mobile|address|street|postcode|zip|iban|ssn|tax_\w+|birth\w*|dob|date_of_birth|diagnosis|salary|balance|total\w*|amount\w*|paid\w*|price_paid)$/;
/** What an app shows to everybody, whoever wrote it. */
const PUBLIC = /^(?:blog|blogpost|post|article|product|listing|comment|review|category|tag|recipe|event|course|lesson|video|song|question|answer|page|story|shop|store|room|property|place|movie|book|game|item|project|photo|image|pet|team|group|organization|company|user|profile)$/;

/** A guard, a filter or a decorator that lets staff through only. */
const STAFF = /(?<![a-z])(?:is_?)?(?:super_?)?(?:admin|staff|superuser|manager|moderator|operator|back_?office|employees?_?only|internal_?only)|(?<![a-z])(?:roles?|permissions?|perms?|abilit(?:y|ies))(?![a-z])|user_passes_test|(?:^|[^a-z])can[:_]|privilege/i;
const isStaff = (t) => STAFF.test(snake(t));
/** A guard that asks for a sign-in. */
const SIGNED = /auth|log_?in|logged|signed?_?in|session|jwt|token|(?:current|require|required|ensure|verify|check|active)_?(?:\w{0,20}_)?(?:user|member|account|customer|patient|guest|client|identity)|(?:user|member|account|customer|patient|client)_?(?:required|only|guard)|protect/i;
const isSigned = (t) => SIGNED.test(snake(t));
/** Any word of an access check in a handler's own code. */
const CHECK = /authori[sz]|granted|polic(?:y|ies)|permission|\bpermit(?:ted|s)?_?\?|(?<![a-z])can(?:_[a-z]|not\b|Access|View|Edit|:|\?|\()|\bgate\b|Gate::|abilit|forbid|denied|\b403\b|allowed|belongs_?to_?(?:user|me|current)|(?:is|check|ensure|verify|require|assert|has|validate|correct|same|must)_?(?:\w{0,16}_?)?(?:own|access|role|perm|admin|staff|superuser|member(?!s)|rights|tenant|user!|allowed)|(?<![a-z])(?:admin|staff|superuser|role|roles|scope|scopes|tenant|visible\w*|shared\w*|participant\w*|collaborator\w*|own(?:ed|er|s|ership)?)(?![a-z])/i;
const says = (re, t) => re.test(t) || re.test(snake(t));
/** A part of an address, a folder or a class that is the staff's. */
const STAFF_AREA = /(?:^|[/\\._:-]|(?<=[a-z]))(?:[Aa]dmin(?:istration|panel)?|[Ss]taff|[Bb]ack-?[Oo]ffice|[Mm]anage(?:ment|r)?|[Mm]oderat(?:ion|or)|[Ss]uper(?:admin|user)|[Oo]perators?|[Cc]ms)(?=$|[/\\._:-]|[A-Z])/;
/** Where anybody may go although it stands next to staff pages. */
const HARMLESS = /log_?(?:in|out)|sign_?(?:in|out|up)|register|password|reset|callback|health|ping|status|webhook|hook|public|(?<![a-z])(?:sessions?|forgot|setup|install|static|assets|accept|me|new|home|index|root|profile|about|help|robots|favicon|csrf|token|refresh|verify|two_?factor|otp|locale|theme)(?![a-z])/i;

// The person signed in, as each language's code names them.
const ME = {
  py: /\bcurrent_(?:user|account|member|customer|org\w*|tenant|patient)\b|\brequest\.(?:user|auth|member(?:ship)?|account|business|organi[sz]ation|company|team|tenant|customer|profile|state\.\w{0,20}(?:user|account|tenant)\w{0,20})\b|\bcontext\.user\b|\bself\.request\.user\b|\bg\.\w{0,20}(?:user|uid|account|member|customer|tenant)\w{0,20}\b|\bsession(?:\.get\(|\[)\s*["'](?:\w*(?:user|uid|account|customer|member|patient|client)\w*|id|email)["']|\bget_jwt_identity\(\)|\bget_current_\w+\(/,
  php: /\bAuth::(?!routes|attempt|login|guard\(\)->attempt)\w+\(|\bauth\(\)|->user\(\)|\$_SESSION\s*\[\s*["']\w*(?:user|uid|id|account|customer|member|patient|client)\w*["']|->getUser\(\)|\b(?:current|require|logged_?in|signed_?in|get_?auth)_?(?:user|customer|patient|member|client|account)\w*\s*\(|\bget_current_user_id\(|\$_SESSION\s*\[\s*["']email["']|\$this->(?:auth|session|identity|currentUser)\b/i,
  rb: /\bcurrent_\w+|\bCurrent\.\w+|\bsession\[:?["']?\w*(?:user|account|id)\w*["']?\]|\bdoorkeeper_token\b/,
  go: /\b\w{0,40}?(?:From(?:Context|Ctx|Request)?|[cC]urrent\w{0,20}|GetUser|[uU]ser(?:ID|Id)|UserFrom\w{0,20}|[sS]essionUser|GetSession\w{0,20}|Claims\w{0,20}|[pP]rincipal\w{0,20}|[iI]dentity\w{0,20})\(\s*(?:r|req|request|ctx|c|w)\b|\.(?:MustGet|Get|GetString|GetInt|GetInt64|GetUint|Locals)\(\s*"\w*(?:user|uid|account|claims|customer|member|identity)\w*"|\.Value\(\s*[\w.]*(?:[uU]ser|[cC]laims|[aA]ccount|[iI]dentity|ctxKey|[mM]ember)/,
  java: /\bSecurityContextHolder\b|\bgetUserPrincipal\(\)|\b(?:current|logged|signedIn|auth\w*)User\w*\(|\bgetCurrent\w+\(|\bgetPrincipal\(|\b(?:current|loggedIn|signedIn|auth\w{0,12}|user|security|request|session|tenant)(?:User|Context|Utils?|Facade|Helper|Holder|Info|Account|Customer)\w{0,12}\.\w*(?:get|id|user|current|require)\w*/i,
};
ME.kt = ME.java;
/** Parameters that are the person signed in. */
function peopleIn(lang, params) {
  const out = [];
  if (lang === "py") for (const m of params.matchAll(/(\w+)\s*:\s*(?:([^,=()]{0,80})=\s*(?:Depends|Security)\(\s*([\w.]+)|((?:Current|Auth\w*|Active|Signed\w*|Logged\w*)\w*))|(\w+)\s*:\s*Annotated\[[^\]]{0,120}(?:Depends|Security)\(\s*([\w.]+)|(\w+)\s*=\s*(?:Depends|Security)\(\s*([\w.]+)/g)) {
    const dep = m[3] ?? m[4] ?? m[6] ?? m[8];
    if (/user|account|member|identity|auth|token|principal|customer|patient|client/i.test(dep) && !/db|session|bearer|scheme/i.test(dep)) out.push(m[1] ?? m[5] ?? m[7]);
  }
  if (lang === "java") for (const m of params.matchAll(/@(?:AuthenticationPrincipal|CurrentUser|LoginUser|AuthUser)(?:\([^)]*\))?\s+(?:final\s+)?[\w.<>]+\s+(\w+)|\b(?:Principal|Authentication|OidcUser|OAuth2User|UserDetails|\w+AuthenticationToken|Jwt)\s+(\w+)/g)) out.push(m[1] ?? m[2]);
  if (lang === "kt") for (const m of params.matchAll(/@(?:AuthenticationPrincipal|CurrentUser|LoginUser)(?:\([^)]*\))?\s+(\w+)|(\w+)\s*:\s*(?:Principal|Authentication|OidcUser|UserDetails|Jwt)\b/g)) out.push(m[1] ?? m[2]);
  return out;
}

// What stands in the address or the body, as each language's code reads it.
const SENT = {
  py: /\brequest\.(?:args|form|values|json|GET|POST|data|query_params|path_params|view_args|get_json|match_info)\b|\bself\.kwargs\b|\bkwargs(?:\[|\.get)/,
  php: /\$_(?:GET|POST|REQUEST)\b|\bfilter_input\(\s*INPUT_(?:GET|POST)|\$request->(?:input|get|query|route|post|integer|string)\(|\$request->(?:id|\w+_id)\b|\brequest\(\s*["']|\$request\[/,
  rb: /\bparams\b/,
  go: /\bURLParam\(|\.PathValue\(|\bmux\.Vars\(|\b(?:c|ctx|e|gc)\.(?:Param|Params|ParamsInt|Query|QueryParam|QueryInt|FormValue|PostForm|DefaultQuery)\(|\.URL\.Query\(\)|\.FormValue\(/,
  java: /\.getParameter\(|\.pathVariable\(/,
  kt: /\bcall\.parameters\b|\bcall\.request\.queryParameters\b|\.getParameter\(|\.pathVariable\(/,
};
/** An id nobody can guess is a key of its own. */
const SECRET_ID = /token|slug|uuid|guid|hash|code|key|secret|signature|email|username|handle/i;

const ASSIGN = {
  py: /^(\w+)(?:\s*,\s*\w+)*\s*(?::[^=]{1,60})?(?::?=)(?!=)\s*/,
  php: /^(\$\w+)\s*=(?![=>])\s*/,
  rb: /^(@{0,2}\w+)\s*(?:\|\|)?=(?![=~>])\s*/,
  go: /^(?:if\s+|var\s+)?(\w+)(?:\s*,\s*\w+)*\s*(?:[\w.*[\]]+\s*)?:?=(?!=)\s*/,
  java: /^(?:final\s+)?(?:[\w.]+(?:<[^=;]{0,80}>)?(?:\[\])?\s+)?(\w+)\s*=(?!=)\s*/,
  kt: /^(?:val|var)\s+(\w+)\s*(?::[^=]{1,60})?=(?!=)\s*/,
};

const ID_NAME = /(?:^|_)(?:id|pk|no|num|number|ref)$|[a-z](?:Id|ID)$|^\$?(?:id|pk)$/;
/** Calls that hand an id on as it came. */
const CONVERTS = /^(?:int|str|intval|strval|trim|strip|to_i|to_s|filter_input|input|get|query|route|post|integer|string|fetch|require|expect|request|[Pp]arse\w*|Atoi|uint|u?int(?:32|64)|toLong\w*|toInt\w*|valueOf|URLParam|PathValue|Vars|Params?|ParamsInt|Query\w*|FormValue|PostForm|DefaultQuery|URL|getParameter|pathVariable|get_json|isset|is_numeric|ctype_digit)$/;

/** A function's statements and what its names hold: who is signed in (`me`, asked with `isMe`; `said` asks for the person's own words only) and what came in the address (`ids`). */
function readFunction(W, fn) {
  if (fn.read) return fn.read;
  const { f } = fn;
  const lang = f.lang;
  const list = steps(f, fn.from, fn.to).map(([a, b]) => ({ a, b, code: f.code.slice(a, b), bare: f.bare.slice(a, b), keyed: f.keyed.slice(a, b) }));
  const me = peopleIn(lang, fn.params);
  const people = any(me);
  const ids = [];
  const uuid = [];
  if (fn.path) {
    for (const p of splitTop(fn.params)) {
      if (lang === "py") {
        const m = /^\*{0,2}(\w+)\s*(?::\s*([^=]*))?(?:=\s*([\s\S]*))?$/.exec(p.trim());
        if (!m || /^(?:self|cls|request|req|db|session|args|kwargs)$/.test(m[1]) || /Depends|Security|Session|Request|Body|File/.test(p) || me.includes(m[1])) continue;
        if (/uuid/i.test(m[2] ?? "")) uuid.push(m[1]);
        else if (fn.path !== "?" && !fn.path.includes(m[1]) && !ID_NAME.test(m[1])) continue;
        else if (!m[2]?.trim() || /^(?:Optional\[)?(?:int|str|Annotated\[(?:int|str))/.test(m[2].trim())) ids.push(m[1]);
      } else if (lang === "php") {
        const m = /^(?:#\[[^\]]*\]\s*)?(?:(\??[\w\\|]+)\s+)?(\$\w+)/.exec(p.trim());
        if (m && (!m[1] || /^\??(?:int|string)$/.test(m[1]))) ids.push(m[2]);
      } else if (lang === "java" || lang === "kt") {
        const m = lang === "java" ? /@(?:PathVariable|RequestParam|PathParam|QueryParam)\b(?:\([^)]*\))?\s+(?:final\s+)?([\w.]+)\s+(\w+)/.exec(p) : /@(?:PathVariable|RequestParam|PathParam|QueryParam)\b(?:\([^)]*\))?\s+(\w+)\s*:\s*([\w.]+)/.exec(p);
        if (!m) continue;
        const [type, name] = lang === "java" ? [m[1], m[2]] : [m[2], m[1]];
        if (/UUID/.test(type)) uuid.push(name);
        else if (ID_NAME.test(name) || /^(?:Long|long|Integer|int|Int|BigInteger)$/.test(type)) ids.push(name);
      }
    }
  }
  for (let go = 0; go < 2; go++) {
    for (const s of list) {
      const m = ASSIGN[lang].exec(s.code);
      if (!m || m[1].length > 60) continue;
      const rest = s.code.slice(m[0].length);
      const mine = ME[lang].test(rest) || any(me)?.test(rest);
      if (mine) {
        if (!me.includes(m[1])) me.push(m[1]);
      } else if (!ids.includes(m[1]) && rest.length < 300 && (ID_NAME.test(m[1]) || /["':](?:\w+_)?id["'\]]|\w+I[dD]["']/.test(rest)) && !SQL.test(rest) && (SENT[lang].test(rest) || any(ids)?.test(rest)) && ![...s.bare.slice(m[0].length).matchAll(/(\w+)\s*\(/g)].some((c) => !CONVERTS.test(c[1]))) {
        ids.push(m[1]);
      }
      if (/uuid/i.test(rest) && !uuid.includes(m[1])) uuid.push(m[1]);
    }
  }
  const ok = ids.filter((x) => !uuid.includes(x) && !SECRET_ID.test(x));
  const isMe = any(me);
  fn.read = { list, me, ids: ok, isMe: (t) => ME[lang].test(t) || (isMe?.test(t) ?? false), said: (t) => ME[lang].test(t) || (people?.test(t) ?? false) };
  return fn.read;
}

/** The pieces of a list at its own commas. */
function splitTop(t) {
  const out = [];
  let d = 0;
  let a = 0;
  let q = "";
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if ("([{<".includes(c)) d++;
    else if (")]}>".includes(c)) d--;
    else if (c === "," && d <= 0) out.push(t.slice(a, i)), (a = i + 1);
  }
  out.push(t.slice(a));
  return out.map((x) => x.trim()).filter(Boolean);
}

// ------------------------------------------------------------------------------------------------ tables and models

const SQL = /\b(?:select\s[\s\S]{0,2000}?\sfrom|update\s+[\w."`[\]]{1,80}\s+set|delete\s+from)\s/i;
const ROLE = /^(?:is_?)?(?:super_?)?(?:admin|staff|superuser|superadmin|moderator|administrator)$|^(?:role|roles|role_id|user_role|permission|permissions|access_level|privileges?|is_owner)$/;
const CREDIT = /^(?:\w+_)?(?:credits?|credit_(?:cents|balance|amount)|balance|balance_cents|wallet|wallet_cents|loyalty_points|store_credit|quota)$|^(?:plan|plan_id|tier|subscription_(?:plan|tier|status)|is_(?:premium|pro|paid|verified|approved)|email_verified|verified|premium)$/;

/** Whether a model's rows are narrowed before anybody asks: by a trait, a concern or a manager of the project's. */
function narrowed(W, f, c, body) {
  const names = f.lang === "php" ? [...body.matchAll(/^[ \t]*use[ \t]+([\w\\, ]{1,300})[;{]/gm)].flatMap((m) => m[1].split(",")) : f.lang === "rb" ? [...body.matchAll(/^[ \t]*include[ \t]+([\w:, ]+)/gm)].flatMap((m) => m[1].split(",")) : f.lang === "py" ? [...body.matchAll(/^[ \t]+objects\s*=\s*(?:\w+\.)*(\w+)/gm)].map((m) => m[1]).concat([...c.bases.matchAll(/[A-Z]\w+/g)].map((m) => m[0])) : [];
  if (f.lang === "py" && names.some((x) => /Tenant|Scoped/.test(x))) return true;
  const asks = { php: /addGlobalScope/, rb: /default_scope|acts_as_tenant|multi_tenant/, py: /\bdef\s+get_queryset\b[\s\S]{0,400}?(?:current|tenant|owner|user|request|context|thread)/i }[f.lang];
  return names.some((x) => (W.classes.get(x.trim().split(/[\\:]/).at(-1)) ?? W.traits(x.trim().split(/[\\:]/).at(-1))).some((y) => y.f.lang === f.lang && asks.test(y.f.code.slice(y.c.from, y.c.to))));
}

/** The project's tables and models by tableKey: { key, cols: Map(name -> raw), models: [], locked, mine: Set(column) }. */
function tablesOf(W) {
  const T = new Map();
  const at = (name) => {
    const key = tableKey(name.split(/[.\\:]/).at(-1).replace(/["`[\]]/g, ""));
    if (!T.has(key)) T.set(key, { key, cols: new Map(), models: [], locked: false, mine: new Set(), fillable: null, guarded: null });
    return T.get(key);
  };
  const column = (t, name, raw) => {
    const k = snake(name);
    if (!t.cols.has(k)) t.cols.set(k, raw.slice(0, 300));
  };
  const sql = (text) => {
    for (const m of text.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?((?:["`[]?\w+["`\]]?\.)?["`[]?\w+["`\]]?)\s*\(/gi)) {
      const t = at(m[1]);
      let d = 1;
      let a = m.index + m[0].length;
      for (let k = a; k < text.length && k < a + 8000; k++) {
        const c = text[k];
        if (c === "(") d++;
        else if (c === ")") d--;
        if ((c === "," && d === 1) || d === 0) {
          const x = /^\s*(?:--[^\n]*\n\s*)*["`[]?(\w+)["`\]]?\s+([\s\S]*)$/.exec(text.slice(a, k));
          if (x && !/^(?:primary|foreign|unique|check|constraint|key|index|exclude)$/i.test(x[1])) column(t, x[1], x[2]);
          a = k + 1;
        }
        if (d === 0) break;
      }
    }
    for (const m of text.matchAll(/\binsert\s+into\s+((?:["`[]?\w+["`\]]?\.)?["`[]?\w+["`\]]?)\s*\(([\w\s,"`[\]]{1,2000})\)/gi)) {
      const t = at(m[1]);
      for (const c of m[2].split(",")) if (/\w/.test(c)) column(t, c.replace(/[^\w]/g, ""), "");
    }
    for (const m of text.matchAll(/\balter\s+table\s+(?:only\s+)?([\w."`]+)\s+(?:enable|force)\s+row\s+level\s+security/gi)) at(m[1]).locked = true;
  };
  for (const [p, t] of W.repo.conf) if (/\.sql$/i.test(p) && t.length < MAX.file) sql(t);
  for (const f of W.files) {
    if (/create\s+table|insert\s+into|row\s+level\s+security/i.test(f.text)) sql(f.code);
    if (f.lang === "php" && /Schema::(?:create|table)/.test(f.code)) {
      for (const m of f.code.matchAll(/Schema::(?:create|table)\(\s*["'](\w+)["']/g)) {
        const t = at(m[1]);
        const end = f.close[f.bare.indexOf("(", m.index)] || m.index;
        for (const c of f.code.slice(m.index, end).matchAll(/\$table->(\w+)\(\s*(?:["'](\w+)["']|(\w+)::class)/g)) if (!/^(?:index|unique|primary|foreign|drop\w*)$/.test(c[1])) column(t, c[2] ?? `${snake(c[3])}_id`, c[1]);
      }
    }
    if (f.lang === "rb" && /create_table/.test(f.code)) {
      for (const m of f.code.matchAll(/create_table[ (]+[:"'](\w+)["']?/g)) {
        const t = at(m[1]);
        const next = f.code.indexOf("create_table", m.index + 12);
        for (const c of f.code.slice(m.index, next < 0 ? m.index + 6000 : Math.min(next, m.index + 6000)).matchAll(/\bt\.(\w+)[ (]+[:"'](\w+)/g)) if (c[1] !== "index") column(t, /^(?:references|belongs_to)$/.test(c[1]) ? `${c[2]}_id` : c[2], c[1]);
      }
    }
    for (const c of f.classes) {
      const body = f.code.slice(c.from, Math.min(c.to, c.from + 20_000));
      let t = null;
      if (f.lang === "py" && /\b(?:Model|Base|SQLModel|DeclarativeBase|AbstractUser|AbstractBaseUser|TimeStampedModel|Document)\b|\btable\s*=\s*True/.test(c.bases) && !/ModelForm|Serializer|BaseModel|Admin|View/.test(c.bases)) {
        t = at(c.name);
        for (const m of body.matchAll(/^[ \t]{1,12}(\w+)[ \t]*(?::[ \t]*([^=\n]{1,120}?))?[ \t]*=[ \t]*([\w.]+)\(/gm)) {
          if (!/Field$|Column$|column$|ForeignKey|OneToOne|^(?:sqlmodel\.)?Field$/.test(m[3])) continue;
          const open = c.from + m.index + m[0].length - 1;
          column(t, m[1], `${m[2] ?? ""} ${f.code.slice(open - m[3].length, f.close[open] || open)}`);
        }
        for (const m of body.matchAll(/^[ \t]{1,12}(\w+)[ \t]*:[ \t]*((?:Mapped\[)?[\w[\]| ."']{1,60})$/gm)) if (!/relationship/.test(m[2])) column(t, m[1], m[2]);
        if (/\btable\s*=\s*True/.test(c.bases)) for (const [k, raw] of schemaOf(W, c.name)?.fields ?? []) column(t, k, raw);
        if (/\bAbstractUser\b|PermissionsMixin/.test(c.bases)) for (const x of ["is_staff", "is_superuser"]) column(t, x, "BooleanField");
      } else if (f.lang === "php" && /\bextends\s+(?:\\?[\w\\]*\\)?(?:Model|Authenticatable|User|Pivot)\b/.test(c.bases) && !/Controller|Request|Policy/.test(c.name)) {
        t = at(c.name);
        for (const m of body.matchAll(/\$(fillable|guarded)\s*=\s*\[([^\]]{0,3000})\]/g)) t[m[1]] = [...m[2].matchAll(/["']([\w*]+)["']/g)].map((x) => x[1]);
        for (const x of t.fillable ?? []) column(t, x, "fillable");
        for (const m of body.matchAll(/belongsTo\(\s*\\?(?:\w+\\)*(\w+)::class/g)) column(t, `${snake(m[1])}_id`, "belongsTo");
        if (/addGlobalScope|function\s+resolveRouteBinding|use\s+[\w\\, ]*(?:Tenant|OwnedBy|BelongsTo)\w*|ScopedBy/.test(body + c.head)) t.locked = true;
      } else if (f.lang === "php" && /[\\@#[]Entity\b/.test(c.head)) {
        t = at(c.name);
        for (const m of body.matchAll(/\b(?:private|protected|public)\s+(?:readonly\s+)?\??([\w\\]+)\s+\$(\w+)/g)) column(t, m[2], m[1]);
      } else if (f.lang === "rb" && /<\s*(?:ApplicationRecord|ActiveRecord::Base)/.test(c.bases)) {
        t = at(c.name);
        for (const m of body.matchAll(/^[ \t]*belongs_to\s+:(\w+)/gm)) column(t, `${m[1]}_id`, "belongs_to");
        if (/default_scope|acts_as_tenant|multi_tenant/.test(body)) t.locked = true;
      } else if ((f.lang === "java" || f.lang === "kt") && /@(?:Entity|Document|Table)\b/.test(c.head)) {
        t = at(c.name);
        for (const m of (f.lang === "java" ? body : `${c.bases}\n${body}`).matchAll(f.lang === "java" ? /((?:@\w+(?:\([^)]{0,200}\))?\s+)*)(?:private|protected|public)\s+(?!static|class)([\w.<>[\]]+)\s+(\w+)\s*[;=]/g : /((?:@[\w:]+(?:\([^)]{0,200}\))?\s+)*)(?:private\s+|override\s+)?va[lr]\s+(\w+)\s*:\s*([\w.<>?]+)/g)) column(t, f.lang === "java" ? m[3] : m[2], `${m[1]} ${f.lang === "java" ? m[2] : m[3]}`);
        if (/@(?:Where|SQLRestriction|Filter|TenantId)\b/.test(c.head + body)) t.locked = true;
        const named = /@Table\(\s*(?:name\s*=\s*)?"(\w+)"/.exec(c.head);
        if (named && tableKey(named[1]) !== t.key) T.set(tableKey(named[1]), t);
      }
      if (t && narrowed(W, f, c, body)) t.locked = true;
      if (t) t.models.push({ f, c, name: c.name, body });
    }
    if (f.lang === "go") {
      for (const m of f.bare.matchAll(/^type[ \t]+(\w+)[ \t]+struct[ \t]*\{/gm)) {
        const open = m.index + m[0].length - 1;
        const body = f.code.slice(open + 1, Math.min(f.close[open] || open + 1, open + 8000));
        const cols = [...body.matchAll(/^[ \t]*([A-Z]\w*)[ \t]+([\w.*[\]]+)([^\n]*)$/gm)];
        const t = { name: m[1], f, at: m.index, cols: new Map(cols.map((x) => [snake(x[1]).replace(/_i_d$/, "_id"), `${x[2]} ${x[3]}`])), gorm: /\bgorm:"|gorm\.Model|\bdb:"|\bbun:"/.test(body) };
        W.structs.set(m[1], [...(W.structs.get(m[1]) ?? []), t]);
        if (t.gorm) {
          const x = at(m[1]);
          for (const [k, raw] of t.cols) column(x, k, raw);
          x.models.push({ f, name: m[1], body });
        }
      }
    }
  }
  // said in a provider: Order::addGlobalScope(...), Route::bind('order', ...)
  for (const f of W.files) if (f.lang === "php" && /::(?:addGlobalScope|bind)\(/.test(f.bare)) for (const m of f.code.matchAll(/\b([A-Z]\w+)::addGlobalScope\(|\bRoute::bind\(\s*["'](\w+)["']/g)) {
    const t = T.get(tableKey(m[1] ?? m[2]));
    if (t) t.locked = true;
  }
  return T;
}

const ownersOf = (t) => [...t.cols.keys()].filter((c) => OWNER.test(c) && !(c === `${t.key}_id` || tableKey(c) === t.key));
const isPrivate = (t) => !PUBLIC.test(t.key) && (PRIVATE.test(t.key) || [...t.cols.keys()].some((c) => PRIVATE_COLUMN.test(c)));

/** Whether a statement reads the owner of a record it holds: order.user_id, $order->user, order["customer_id"], getOwnerId(). */
function ownerRead(t, lang, code) {
  t.ownerProp ??= new RegExp(`(?:\\.|->|\\[\\s*["':]{0,2})(?:get_)?(?:${ownersOf(t).map((c) => c.replace(/_(?:id|uuid|pk)$/, "")).concat("no such column").join("|")})(?:_(?:id|uuid|pk))?(?![a-z])`);
  return t.ownerProp.test(snake(code.replace(new RegExp(ME[lang].source, `${ME[lang].flags}g`), " ")));
}

/** Whether a statement asks for the owner's rows: user=, user_id ==, where('user_id', ...), findByOwnerId(...). */
function ownerAsked(t, lang, code) {
  if (lang !== "py" && lang !== "php" && lang !== "rb") return ownerIn(t, code);
  t.ownerSet ??= new RegExp(`(?<![a-z])(?:${ownersOf(t).map((c) => c.replace(/_(?:id|uuid|pk)$/, "")).concat("no such column").join("|")})(?:_(?:id|uuid|pk))?["']?\\s*(?:=|:(?!:)|,\\s*[^"'\\s])`);
  return t.ownerSet.test(snake(code));
}

/** Whether a text names a column of the table that says whose the row is. */
function ownerIn(t, code) {
  t.ownerWord ??= new RegExp(`(?<![a-z])(?:${ownersOf(t).map((c) => c.replace(/_(?:id|uuid|pk)$/, "")).concat("no such column").join("|")})(?:_(?:id|uuid|pk))?(?![a-z])`);
  return t.ownerWord.test(snake(code));
}

// ------------------------------------------------------------------------------------------- who guards which handler

const PLUMBING = /^(?:get_)?(?:db|database|session|settings|config|pagination|page|logger|bearer|oauth2\w*|security|limiter|client|redis|cache|service|repo\w*|locale|request|background\w*|transaction)|limit|throttle|csrf|cors|cache|gzip|compress|log(?:ger|ging)?$|recover|request_?id|real_?ip|require_(?:http_methods|get|post|safe)|^api_view|(?:parser|renderer|throttle)_classes|never_cache|vary_on|atomic|exempt|marshal|use_(?:args|kwargs)|expects?$|swag|doc$|inject$|sync_to_async|async_to_sync|method_decorator|xframe|staticmethod|classmethod|wraps|property|override|validated|valid$|transactional|response_?body|response_?status|deprecated|operation|api_?response|swagger|extend_schema|action$|timeout|trace|metrics|heartbeat|content_?type|json$|bindings|cookies|locali[sz]ation|cross_?origin/i;
/** A role that is asked about, not only read or written. */
const NEEDS_ROLE = /(?:(?:if|not|unless|!|\band|\bor|&&|\|\||\(|return)\s*)[\w.$>?()[\]"'-]{0,60}?(?:is_?(?:admin|staff|superuser|manager)|(?<![a-z])admin\?|staff\?)|(?<![a-z])roles?["'\])]*(?:\(\))?\s*(?:!==?|===?|not\s+in\b|in\b)|(?:roles?|permissions?)\)?\s*\.\s*(?:includes?\?|contains|has)|in_array\([^)\n]{0,80}role|has_?(?:any_?)?(?:perm|role|authorit)/i;

const DENIES = /\b40[134]\b|forbidden|unauthori[sz]ed|abort|raise|throw|den(?:y|ied)|redirect|not_?found/i;

/** What a guard asks for: "staff", "signed", "none" (it is no check of who), or "other" when nothing says. */
function guardLevel(W, lang, guard) {
  const key = `${lang}:${guard}`;
  if (W.levels.has(key)) return W.levels.get(key);
  const t = guard.replace(/permission_classes|PreAuthorize|middleware|dependencies/g, "");
  const name = /([\w]+)\s*(?:\(|$|::class|:|")/.exec(guard.replace(/^@/, "").replace(/^[\w\\]*[.\\](?=\w)/, ""))?.[1] ?? guard;
  const said = /^(?:middleware|handler?|filter|verifier|authenticator|check)$/i.test(name) ? t : t.replace(/^@/, "").replace(/^\w+\.(?=\w)/, "");
  let level;
  if (isStaff(said)) level = "staff";
  else if (/\bcan:|\bpolicy|own/i.test(t)) level = "other";
  else if (/AllowAny|permitAll/.test(t)) level = "none";
  else if (/^guest$/.test(t) && lang === "php") level = "none";
  const def = level ? null : (W.named.get(lang)?.get(name) ?? [])[0];
  const body = def ? def.f.code.slice(def.from, Math.min(def.to, def.from + 3000)) : "";
  // authorize_invoice, or one that reads the id in the address: it may be the one that asks whose it is
  if (!level && (/authori[sz]e_(?!user|request|session|token|jwt|api|account|middleware|handler|only|first|header)[a-z]/.test(snake(name)) || /\bkwargs(?:\[|\.get)|\bview_args\b|\bpath_params\b|\.PathValue\(|URLParam\(|\bmux\.Vars\(|->route\(|\.Params?\(|getPathVariable|URI_TEMPLATE/.test(body))) level = "other";
  else if (!level && isSigned(said) && !PLUMBING.test(snake(name))) level = "signed";
  else if (!level) {
    if (PLUMBING.test(snake(name)) && !NEEDS_ROLE.test(body)) level = "none";
    else if (NEEDS_ROLE.test(body)) level = "staff";
    else if (/\b401\b|unauthori[sz]ed|login/i.test(body)) level = "signed";
    else level = def && !DENIES.test(body) ? "none" : "other";
  }
  W.levels.set(key, level);
  return level;
}
const levels = (W, lang, guards) => new Set(guards.map((g) => guardLevel(W, lang, g)));

/** The names given to Depends(...) or Security(...) in a text. */
const depends = (t) => [...t.matchAll(/\b(?:Depends|Security)\(\s*([\w.]+)/g)].map((m) => m[1]);

/** FastAPI's routers and Flask's blueprints: `file:name` -> { f, at, prefix, deps, mounts: [{ f, at, prefix, deps }] }. */
function routersOf(W) {
  const R = new Map();
  const py = W.files.filter((f) => f.lang === "py");
  for (const f of py) {
    if (!/\b(?:APIRouter|Blueprint|FastAPI|Flask|Router|NinjaAPI)\(/.test(f.bare)) continue;
    for (const m of f.bare.matchAll(/^(\w+)[ \t]*(?::[ \t]*\w+[ \t]*)?=[ \t]*(?:\w+\.)?(APIRouter|Blueprint|FastAPI|Flask|Router|NinjaAPI)\(/gm)) {
      const open = m.index + m[0].length - 1;
      const args = f.code.slice(open, f.close[open] || open);
      R.set(`${f.file}:${m[1]}`, { f, at: m.index, name: m[1], kind: m[2], prefix: /\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(args)?.[1] ?? "", deps: [...(/\bdependencies\s*=/.test(args) ? depends(args) : []), ...(/\bauth\s*=\s*(?!None\b)[\w[]/.test(args) ? ["auth"] : [])], mounts: [], app: /^(?:FastAPI|Flask)$/.test(m[2]) });
    }
    for (const x of f.functions) {
      const m = /@\s*(\w+)\.before_(?:app_)?request\b/.exec(x.head);
      const r = m && R.get(`${f.file}:${m[1]}`);
      if (r) r.deps.push(x.name);
    }
    for (const m of f.bare.matchAll(/^[ \t]*(\w+)\.before_request\([ \t]*(\w+)/gm)) R.get(`${f.file}:${m[1]}`)?.deps.push(m[2]);
  }
  const find = (f, expr) => {
    const parts = expr.split(".");
    if (parts.length === 1 && R.has(`${f.file}:${expr}`)) return R.get(`${f.file}:${expr}`);
    let [mod, name] = [parts.at(-2), parts.at(-1)];
    const im = new RegExp(`^from[ \\t]+([\\w.]+)[ \\t]+import[^\\n]*?\\b(\\w+)${parts.length === 1 ? `(?:[ \\t]+as[ \\t]+${name})?\\b` : `[ \\t]+as[ \\t]+${mod}\\b`}`, "m");
    const x = parts.length === 1 ? [...f.code.matchAll(/^from[ \t]+([\w.]+)[ \t]+import[ \t]+\(?([^\n)]*)/gm)].map((m) => [m[1], m[2].split(",").map((y) => y.trim().split(/\s+as\s+/)).find((y) => y.at(-1) === name)]).find((y) => y[1]) : im.exec(f.code)?.slice(1).map((v, i) => (i ? [v] : v));
    if (parts.length === 1) {
      if (!x) return null;
      [mod, name] = [x[0].split(".").at(-1), x[1][0]];
    } else if (x) mod = x[1][0];
    const hits = [...R.values()].filter((r) => r.name === name && new RegExp(`(?:^|/)${mod}(?:\\.py|/__init__\\.py)$`).test(r.f.file));
    return hits.length === 1 ? hits[0] : null;
  };
  for (const f of py) {
    if (!/\.(?:include_router|register_blueprint)\(/.test(f.bare)) continue;
    for (const m of f.bare.matchAll(/\b(\w+)\.(?:include_router|register_blueprint)\(\s*([\w.]+)/g)) {
      const open = f.bare.indexOf("(", m.index);
      const args = f.code.slice(open, f.close[open] || open);
      const r = find(f, m[2]);
      const by = R.get(`${f.file}:${m[1]}`) ?? null;
      const x = { f, at: m.index, router: r, by, expr: m[2], prefix: /\b(?:url_)?prefix\s*=\s*["']([^"']*)["']/.exec(args)?.[1] ?? "", deps: depends(args), plain: !/\bprefix\s*=\s*[^"'\s]/.test(args) };
      if (r) r.mounts.push(x);
      W.mounts.push(x);
    }
  }
  return R;
}
/** All the guards of a router and of where it is mounted, and its whole prefix. */
function routerGuards(r, deep = 0) {
  if (!r || deep > 4) return { prefix: "", deps: [] };
  const m = r.mounts[0];
  const up = m?.by && m.by !== r ? routerGuards(m.by, deep + 1) : { prefix: "", deps: [] };
  return { prefix: `${up.prefix}${m?.prefix ?? ""}${r.prefix}`, deps: [...up.deps, ...(m?.deps ?? []), ...r.deps] };
}

/** What Django, DRF and Flask bring themselves: a base that says nothing of who may do it. */
const FRAMEWORK_BASE = /^(?:object|LoginRequiredMixin|SuccessMessageMixin|(?:Form|ModelForm|Context|SingleObject|MultipleObject|TemplateResponse|Pagination|(?:List|Create|Retrieve|Update|Destroy)Model)Mixin|(?:Template|List|Detail|Create|Update|Delete|Form|Redirect|Method|Generic)?View|(?:Generic|List|Create|Retrieve|Update|Destroy)*APIView|(?:Generic|Model|ReadOnlyModel)?ViewSet|Resource)$/;
/** The bases of a Python view that may hold the check: the project's own that ask something, and those nobody knows. */
function askingBases(W, c, deep = 0) {
  return [...c.bases.replace(/\w+\s*=[^,)]*/g, "").matchAll(/(?<![\w.])(?:\w+\.)*([A-Za-z_]\w*)/g)].map((m) => m[1]).filter((name) => {
    const own = deep < 5 ? (W.classes.get(name) ?? []).filter((x) => x.c !== c) : [];
    if (!own.length) return !FRAMEWORK_BASE.test(name);
    return own.some((x) => /\bdef\s+(?:get_queryset|get_object|get_permissions|dispatch|setup|initial|test_func|filter_queryset|has_\w+|check_\w+)\b|\bpermission_classes\s*=/.test(x.f.code.slice(x.c.from, x.c.to)) || askingBases(W, x.c, deep + 1).length);
  });
}

const VERB = { get: "GET", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE", any: "ANY", route: "ANY" };

function pythonHandlers(W) {
  const R = routersOf(W);
  W.routers = R;
  const wrapped = new Map();
  for (const f of W.files) {
    if (f.lang !== "py" || !/(?:^|\/)urls\.py$/.test(f.file)) continue;
    for (const m of f.bare.matchAll(/\b(\w+)\(\s*(?:\w+\.)?(\w+)(?:\.as_view\(\s*\))?\s*\)/g)) if (/required|permission|auth/i.test(m[1])) wrapped.set(m[2], [...(wrapped.get(m[2]) ?? []), m[1]]);
  }
  W.wrapped = wrapped;
  const resources = new Map();
  for (const f of W.files) if (f.lang === "py") for (const m of f.code.matchAll(/\.(?:add_resource\(\s*(\w+)\s*,\s*["']([^"']*)["']|add_url_rule\(\s*["']([^"']*)["'][^\n]{0,120}?\b(\w+)\.as_view\()/g)) resources.set(m[1] ?? m[4], m[2] ?? m[3]);
  for (const f of W.files) {
    if (f.lang !== "py") continue;
    const django = /\b(?:django|rest_framework|ninja)\b/.test(f.code);
    for (const fn of f.functions) {
      const decos = fn.head.split(/\n(?=[ \t]*@)/).map((x) => x.trim()).filter((x) => x.startsWith("@"));
      const route = decos.map((d) => /^@\s*([\w.]+)\.(route|get|post|put|patch|delete|api_route)\(\s*(?:path\s*=\s*)?["']([^"']*)["']/.exec(d)).find(Boolean);
      const first = /^\s*(?:self\s*,\s*)?request\b/.test(fn.params);
      if (route) {
        const r = R.get(`${f.file}:${route[1]}`);
        const g = routerGuards(r);
        fn.router = r;
        fn.path = `${g.prefix}${route[3]}` || "/";
        fn.verb = VERB[route[2]] === "ANY" ? (/methods\s*=\s*\[([^\]]*)\]/.exec(fn.head)?.[1] ?? "GET").toUpperCase() : VERB[route[2]];
        fn.own = [...decos.filter((d) => !/^@\s*[\w.]+\.(?:route|get|post|put|patch|delete|api_route|websocket)\(/.test(d)), ...depends(fn.head), ...depends(fn.params), ...(/\bauth\s*=\s*(?!None\b)[\w[]/.test(fn.head) ? ["auth"] : [])];
        fn.guards = [...fn.own, ...g.deps];
      } else if (fn.cls && /^(?:get|post|put|patch|delete)$/.test(fn.name) && /\b(?:Resource|MethodView)\b/.test(fn.cls.bases)) {
        // Flask-RESTful and MethodView
        const body = f.code.slice(fn.cls.from, fn.cls.to);
        fn.path = resources.get(fn.cls.name) ?? "?";
        fn.verb = VERB[fn.name];
        fn.own = [...decos, ...askingBases(W, fn.cls), ...(/^[ \t]+(?:method_)?decorators\s*=\s*([[(][^\])]*)/m.exec(body)?.[1] ?? "").split(/[[(,]/).map((x) => x.trim()).filter(Boolean)];
        fn.guards = fn.own;
      } else if (django && first && !/^_/.test(fn.name)) {
        const c = fn.cls;
        if (c && !/^(?:get|post|put|patch|delete|list|retrieve|create|update|destroy|partial_update)$/.test(fn.name) && !/@\s*action\b/.test(fn.head)) continue;
        if (!c && /Middleware|template|Form\b/.test(fn.head)) continue;
        fn.path = "?";
        fn.verb = /require_POST|["']POST["']/.test(fn.head) ? "POST" : c ? VERB[fn.name] ?? "ANY" : "ANY";
        const cls = c ? [...c.bases.split(/[(),]/).map((x) => x.trim()).filter((x) => /Mixin|Required/.test(x)), ...askingBases(W, c), ...(/\bpermission_classes\s*=\s*[[(]([^\])]*)/.exec(f.code.slice(c.from, c.to))?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean)] : [];
        fn.own = [...decos, ...cls, ...(wrapped.get(c?.name ?? fn.name) ?? [])];
        fn.guards = fn.own;
      }
    }
  }
}

/** The blocks of a routes file: [{ from, to, prefix, guards }], inner ones after the outer ones. */
const inside = (blocks, i) => blocks.filter((b) => b.from <= i && i < b.to);
const joined = (...parts) => `/${parts.join("/")}`.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
const quoted = (t) => [...t.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]);

function laravelRoutes(W) {
  for (const f of W.files) {
    if (f.lang !== "php" || !/(?:^|\/)routes\/[\w-]+\.php$/.test(f.file) || !/\bRoute::/.test(f.bare)) continue;
    const known = /\/(?:web|api)\.php$/.test(f.file);
    const guardsIn = (t) => {
      const out = [];
      for (const m of t.matchAll(/(?:->|::|["'])(?:middleware|can|role|permission)["']?\s*(?:\(|=>)\s*(\[[^\]]*\]|[^)\]]*)/g)) {
        const list = [...quoted(m[1]), ...[...m[1].matchAll(/(\w+)::class/g)].map((x) => x[1])];
        out.push(...(/can\s*\(/.test(m[0]) ? list.slice(0, 1).map((x) => `can:${x}`) : list));
      }
      return out;
    };
    const blocks = [];
    const list = [];
    // each statement that starts with Route::, the ones inside groups too
    for (const m of f.bare.matchAll(/\bRoute::/g)) {
      if (/->\s*$|\(\s*$/.test(f.bare.slice(Math.max(0, m.index - 4), m.index)) && !/\{\s*$/.test(f.bare.slice(Math.max(0, m.index - 4), m.index))) continue;
      let end = m.index;
      let group = -1;
      for (const max = Math.min(f.bare.length, end + 60_000); end < max && f.bare[end] !== ";"; end++) {
        if (f.bare[end] === "R" && end > m.index && f.bare.startsWith("Route::", end)) break;
        if (f.bare[end] === "(" && f.close[end] > end) {
          if (/(?:::|->)group\s*$/.test(f.bare.slice(Math.max(0, end - 12), end))) group = end;
          end = f.close[end];
        }
      }
      if (group > 0) {
        const open = f.bare.indexOf("{", group);
        if (open < 0 || open > f.close[group]) continue;
        const chain = f.code.slice(m.index, group) + f.code.slice(group, open);
        const prefix = /(?:prefix["']?\s*(?:\(|=>)\s*)["']([^"']*)["']/.exec(chain)?.[1] ?? "";
        blocks.push({ from: open, to: f.close[open] || open, prefix, guards: guardsIn(chain), controller: /controller\(\s*\\?(?:\w+\\)*(\w+)::class/.exec(chain)?.[1] ?? null });
      } else list.push([m.index, end]);
    }
    for (const [a, b] of list) {
      const t = f.code.slice(a, b);
      const m = /^Route::(?:[\w]+\([^()]*(?:\([^()]*\)[^()]*)*\)->)*?(get|post|put|patch|delete|any|match|resource|apiResource|singleton)\(\s*(?:\[[^\]]*\]\s*,\s*)?["']([^"']*)["']\s*,?\s*/.exec(t);
      if (!m) continue;
      const up = inside(blocks, a);
      const guards = [...up.flatMap((x) => x.guards), ...guardsIn(t)];
      const uri = joined(...up.map((x) => x.prefix), /Route::prefix\(\s*["']([^"']*)/.exec(t)?.[1] ?? "", m[2]);
      const rest = t.slice(m[0].length);
      const c = /^\[?\s*\\?(?:\w+\\)*(\w+)::class\s*(?:,\s*["'](\w+)["'])?/.exec(rest) ?? /^["'](?:[\w\\]*\\)?(\w+)@(\w+)["']/.exec(rest);
      const bareName = /^["'](\w+)["']/.exec(rest);
      const base = { f, at: a, uri, guards, known };
      if (/esource$/.test(m[1])) {
        const only = /->only\(\s*(\[[^\]]*\]|[^)]*)/.exec(rest);
        const not = /->except\(\s*(\[[^\]]*\]|[^)]*)/.exec(rest);
        const all = ["index", "store", "show", "update", "destroy", ...(m[1] === "resource" ? ["create", "edit"] : [])].filter((x) => (!only || quoted(only[1]).includes(x)) && (!not || !quoted(not[1]).includes(x)));
        for (const x of all) W.routes.push({ ...base, controller: c?.[1] ?? null, method: x, verb: { store: "POST", update: "PUT", destroy: "DELETE" }[x] ?? "GET", uri: /^(?:show|update|destroy|edit)$/.test(x) ? `${uri}/{id}` : uri });
      } else if (/^(?:static\s+)?(?:function|fn)\b/.test(rest)) {
        const at = a + m[0].length;
        const open = f.bare.indexOf("(", at);
        const body = /^(?:static\s+)?fn\b/.test(rest) ? f.close[open] + 1 : f.bare.indexOf("{", f.close[open]);
        const to = /^(?:static\s+)?fn\b/.test(rest) ? b - 1 : f.close[body];
        if (open < 0 || !f.close[open] || body < 0 || !(to > body)) continue;
        const r = { ...base, verb: VERB[m[1]] ?? "ANY", controller: null, method: null };
        r.fn = { f, name: "closure", head: "", params: f.code.slice(open + 1, f.close[open]), recv: "", at, from: body + 1, to, cls: null, route: r, path: uri, verb: r.verb, guards: [...guards, ...(known ? [] : ["unknown file"])] };
        f.functions.push(r.fn);
        W.routes.push(r);
      } else W.routes.push({ ...base, verb: VERB[m[1]] ?? "ANY", controller: c?.[1] ?? up.map((x) => x.controller).filter(Boolean).at(-1) ?? null, method: c ? c[2] ?? "__invoke" : bareName?.[1] ?? null });
    }
  }
}

/** What a Laravel controller asks for itself, or the one it extends: in its constructor, in middleware(), above the class. */
function madeGuards(W, f, c, method, deep = 0) {
  const out = [];
  const add = (t) => {
    // `->only(...)`, `->except(...)` and `only: [...]` name the methods it is for
    const only = /(?:->only\(|\bonly\s*:)([^\])]*)/.exec(t)?.[1];
    const not = /(?:->except\(|\bexcept\s*:)([^\])]*)/.exec(t)?.[1];
    if ((only !== undefined && !quoted(only).includes(method)) || (not !== undefined && quoted(not).includes(method))) return;
    const said = t.replace(/(?:->(?:only|except)\(|\b(?:only|except)\s*:)[\s\S]*/, "");
    out.push(...(/\bfunction\b|\bfn\b/.test(said) ? ["own check"] : [...quoted(said), ...[...said.matchAll(/(\w+)::class/g)].map((x) => x[1])]));
  };
  for (const x of f.functions.filter((x) => x.cls === c && (x.name === "__construct" || x.name === "middleware"))) {
    const body = f.code.slice(x.from, x.to);
    if (x.name === "__construct") for (const m of body.matchAll(/->middleware\(([^;]*);/g)) add(m[1]);
    else for (const t of splitTop(/\breturn\s*\[([\s\S]*)\]\s*;/.exec(body)?.[1] ?? "")) add(t);
    if (/authorizeResource/.test(body)) out.push("policy");
  }
  for (const m of c.head.matchAll(/#\[Middleware\(([^\]]*)\)\]/g)) add(m[1]);
  const up = /\bextends\s+(?:\\?\w+\\)*(\w+)/.exec(c.bases)?.[1];
  const from = deep < 4 && up ? (W.classes.get(up) ?? []).filter((x) => x.f.lang === "php" && x.c !== c) : [];
  return from.length === 1 ? [...madeGuards(W, from[0].f, from[0].c, method, deep + 1), ...out] : up && !from.length && !/^(?:Controller|BaseController)$/.test(up) ? [...out, "own base"] : out;
}

function phpHandlers(W) {
  laravelRoutes(W);
  for (const f of W.files) {
    if (f.lang !== "php") continue;
    for (const fn of f.functions) {
      const c = fn.cls;
      if (!c || /^__(?!invoke)/.test(fn.name)) continue;
      const routes = W.routes.filter((r) => r.controller === c.name && r.method === fn.name);
      const made = madeGuards(W, f, c, fn.name);
      for (const r of routes) r.guards = [...r.guards, ...made];
      if (routes.length) {
        const r = routes[0];
        Object.assign(fn, { route: r, path: r.uri, verb: r.verb, guards: [...routes.flatMap((x) => x.guards), ...(r.known ? [] : ["unknown file"])] });
        r.fn = fn;
      } else {
        const m = /#\[Route\(\s*(?:path\s*:\s*)?["']([^"']+)["']/.exec(fn.head);
        if (m) Object.assign(fn, { path: m[1], verb: /methods:\s*\[([^\]]*)/.exec(fn.head)?.[1]?.toUpperCase() ?? "GET", guards: [...`${c.head}${fn.head}`.matchAll(/#\[IsGranted\(\s*["']([^"']*)["']/g)].map((x) => (x[1] === "ROLE_USER" || /^IS_AUTH/.test(x[1]) ? "auth" : `role:${x[1]}`)) });
      }
    }
    // a page of plain PHP: the file is the handler
    if (!f.classes.length && /\$_(?:GET|POST|REQUEST|SESSION)\b|INPUT_(?:GET|POST)|->(?:prepare|query)\(/.test(f.code) && !/(?:^|\/)(?:routes|config|database)\//.test(f.file)) {
      const asks = /\$_(?:GET|POST|REQUEST)\b|INPUT_(?:GET|POST)/.test(f.code) && !/(?:^|\/)(?:views|templates|includes?|lib)\//.test(f.file);
      f.functions.push({ f, name: f.file.slice(f.file.lastIndexOf("/") + 1).replace(/\.\w+$/, ""), head: "", params: "", recv: "", at: 0, from: 0, to: f.bare.length, cls: null, page: true, path: asks && `/${f.file.slice(f.file.lastIndexOf("/") + 1)}`, verb: /\$_POST|INPUT_POST/.test(f.code) ? "POST" : "GET", guards: [...f.code.matchAll(/\b((?:require|check|ensure|must|assert|verify|is)_?\w*(?:login|logged|auth|user|patient|customer|member|session|admin|staff|role)\w*)\s*\(/gi)].map((m) => m[1]) });
    }
  }
}

function rubyHandlers(W) {
  const classes = new Map();
  for (const f of W.files) {
    if (f.lang !== "rb" || !/(?:^|\/)controllers\//.test(f.file)) continue;
    // "module Admin; class UsersController" and "class Admin::UsersController" are the same
    for (const c of f.classes.filter((x) => x.kind === "class")) {
      c.f = f;
      c.full = c.name.includes("::") ? c.name : [...f.classes.filter((x) => x.kind === "module" && x.from <= c.at && c.at < x.to).map((x) => x.name), c.name].join("::");
      c.parent = /<\s*([\w:]+)/.exec(c.bases)?.[1]?.replace(/^::/, "") ?? null;
      const body = f.code.slice(c.from, c.to);
      c.filters = [...body.matchAll(/^[ \t]*(skip_before_action|before_action|prepend_before_action|before_filter)\b\s*\(?([^\n]*(?:,\s*\n[^\n]*){0,4})/gm)].map((m) => ({ skip: m[1].startsWith("skip"), names: [...m[2].replace(/\b(?:only|except|if|unless|raise)\s*:[\s\S]*/, "").matchAll(/:(\w+[?!]?)/g)].map((x) => x[1]), only: list(m[2], "only"), except: list(m[2], "except"), at: c.from + m.index + m[0].search(/\S/), block: /\{|\bdo\b|->/.test(m[2]) }));
      c.checks = /load_and_authorize_resource|authorize_resource|verify_authorized|after_action\s+:verify|include\s+\w*(?:Admin|Authoriz|Pundit|Staff)\w*/.test(body);
      classes.set(c.full, c);
    }
  }
  W.controllers = classes;
  const chain = (c) => {
    const out = [];
    for (let x = c, go = 0; x && go < 8; go++) {
      out.unshift(x);
      const scope = x.full.split("::").slice(0, -1);
      const p = x.parent;
      x = p ? (scope.length && classes.get([...scope, p].join("::"))) || classes.get(p) || null : null;
    }
    return out;
  };
  for (const c of classes.values()) {
    c.chain = chain(c);
    c.rootless = !!c.parent && c.chain.length === 1 && !/^(?:ActionController::|ApplicationController$)/.test(c.parent);
    for (const fn of c.f.functions.filter((x) => x.cls === c)) {
      const list = [];
      for (const x of c.chain) {
        for (const g of x.filters) {
          const here = (!g.only || g.only.includes(fn.name)) && !(g.except ?? []).includes(fn.name);
          if (!here) continue;
          for (const n of g.names) if (g.skip) list.splice(0, list.length, ...list.filter((y) => y !== n));
          else list.push(n);
          if (g.block && !g.skip) list.push("block given");
        }
        if (x.checks) list.push("policy");
      }
      fn.filters = list;
      if (/^[ \t]*(?:private|protected)\s*$/m.test(c.f.bare.slice(c.from, fn.at)) || fn.name.startsWith("_")) continue;
      // a filter that only loads the record is no guard
      Object.assign(fn, { path: c.full.replace(/Controller$/, "").replace(/::/g, "/").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase(), verb: { create: "POST", update: "PATCH", destroy: "DELETE" }[fn.name] ?? "GET", guards: list.filter((n) => !/^(?:set|load|find|fetch|get|build|prepare|init\w*|configure|track|log|store|allow)_/.test(n)) });
    }
  }
}
/** Rails' `only: %i[a b]`, `only: [:a, :b]`, `only: :a`. */
function list(t, key) {
  const m = new RegExp(`\\b${key}:\\s*(?:%[iw]\\[([^\\]]*)\\]|\\[([^\\]]*)\\]|:(\\w+))`).exec(t);
  return m ? (m[1] ?? m[2] ?? m[3]).split(/[\s,:"']+/).filter(Boolean) : null;
}

/** The groups of a Go router: chi's closures, and gin's, echo's and fiber's named groups. */
function goRoutes(W) {
  const word = /(?:\b(\w+)\s*:?=\s*)?\b(\w+)((?:\.With\([^()]*(?:\([^()]*\)[^()]*)*\))*)\.(Route|Group|Use|Get|Post|Put|Patch|Delete|Handle|HandleFunc|Method|GET|POST|PUT|PATCH|DELETE|Any|Mount|PathPrefix)\(/g;
  for (const f of W.files) {
    if (f.lang !== "go" || !/\.(?:Route|Group|Get|Post|GET|POST|HandleFunc|Handle)\(/.test(f.bare)) continue;
    for (const fn of f.functions) {
      const blocks = [{ from: fn.from, to: fn.to, prefix: "", guards: [] }];
      const vars = new Map();
      for (const m of f.bare.slice(fn.from, fn.to).matchAll(word)) {
        const at = fn.from + m.index;
        const open = at + m[0].length - 1;
        if (!f.close[open]) continue;
        const args = splitTop(f.code.slice(open + 1, f.close[open]));
        const [to, on, how, kind] = [m[1], m[2], m[3] ?? "", m[4]];
        const path = /^["`]([^"`]*)["`]$/.exec(args[0] ?? "")?.[1] ?? null;
        const up = vars.get(on);
        const names = (l) => l.map((x) => x.trim()).filter((x) => /^[\w.]+(?:\(|$)/.test(x));
        const mine = () => [...(up ? up.all() : []), ...inside(blocks, at).flatMap((b) => b.guards.filter((g) => g.on === on || b.from !== fn.from || !up).map((g) => g.name)), ...names(splitTop(how.replace(/\.With\(/g, "").replace(/\)$/, "")))];
        const prefix = () => (up ? up.prefix : inside(blocks, at).map((b) => b.prefix).join(""));
        if (kind === "Route" || kind === "Group" || (kind === "PathPrefix" && /^\)\s*\.Subrouter\(/.test(f.bare.slice(f.close[open], f.close[open] + 40)))) {
          const body = f.bare.indexOf("{", open);
          if (/^func\b/.test(args.at(-1) ?? "") && body > 0 && body < f.close[open]) blocks.push({ from: body, to: f.close[body] || body, prefix: path ?? "", guards: [] });
          else if (to) {
            const parent = up;
            const g = { prefix: joined(prefix(), path ?? ""), own: names(args.slice(1)), all: () => [...(parent ? parent.all() : inside(blocks, at).flatMap((b) => b.guards.map((x) => x.name))), ...g.own] };
            vars.set(to, g);
          }
        } else if (kind === "Use") {
          if (up) up.own.push(...names(args));
          else inside(blocks, at).at(-1)?.guards.push(...names(args).map((name) => ({ name, on })));
        } else if (!/^(?:Mount|PathPrefix)$/.test(kind) && path !== null && args.length > 1) {
          const wraps = [];
          let h = args.at(-1).trim();
          for (let go = 0; go < 6; go++) {
            const w = /^([\w.]+)\(\s*([\w.]+(?:\([\s\S]*\))?)\s*\)$/.exec(h);
            if (!w || !/[.(]|^[a-z]/.test(w[2])) break;
            if (!/HandlerFunc$/.test(w[1])) wraps.push(w[1]);
            h = w[2];
          }
          const target = /^(?:([\w.]+)\.)?(\w+)(?:\([^()]*\))?$/.exec(h);
          const verb = /^(GET|POST|PUT|PATCH|DELETE)\s+/.exec(path)?.[1] ?? VERB[kind.toLowerCase()] ?? "ANY";
          if (target) W.routes.push({ f, at, uri: joined(prefix(), path.replace(/^[A-Z]+\s+/, "")), verb, guards: [...mine(), ...names(args.slice(1, -1)), ...wraps], object: target[1] ?? "", method: target[2], known: true, within: fn });
        }
      }
    }
  }
  const go = W.named.get("go");
  if (!go) return;
  for (const r of W.routes) {
    if (r.f.lang !== "go") continue;
    const all = go.get(r.method) ?? [];
    let hits = all;
    if (all.length > 1) {
      const dir = (x) => x.f.file.split("/").slice(0, -1).at(-1) ?? "";
      const last = r.object.split(".").at(-1);
      const set = last && new RegExp(`\\b${last}\\s*(?::?=|:)\\s*&?(?:(\\w+)\\.)?(?:New)?(\\w*)\\s*[({]`).exec(r.f.code);
      hits = all.filter((x) => (set ? (set[1] ? dir(x) === set[1] : dir(x) === dir(r.within)) && (!x.recv || !set[2] || x.recv.toLowerCase() === set[2].toLowerCase() || /^new/i.test(set[0]) || !set[2]) : dir(x) === last || (!last && dir(x) === dir(r.within))));
      if (hits.length > 1 && set?.[2]) hits = hits.filter((x) => x.recv.toLowerCase() === set[2].toLowerCase());
    }
    if (hits.length !== 1) continue;
    r.fn = hits[0];
    r.fn.routes = [...(r.fn.routes ?? []), r];
    Object.assign(r.fn, { path: r.uri, verb: r.verb, guards: [...(r.fn.guards ?? []), ...r.guards] });
  }
}

const ant = (p) => new RegExp(`^${p.replace(/[.+^$|()[\]\\]/g, "\\$&").replace(/\{[^}]*\}/g, "[^/]+").replace(/\/\*\*$/, "\u0001").replace(/\*\*/g, "\u0002").replace(/\*/g, "[^/]*").replace(/\u0001/g, "(?:/.*)?").replace(/\u0002/g, ".*")}$`);
function javaHandlers(W) {
  const rules = [];
  const list = W.files.filter((f) => f.lang === "java" || f.lang === "kt");
  for (const f of list) {
    if (!/SecurityFilterChain|WebSecurityConfigurerAdapter|authorizeHttpRequests|authorizeRequests/.test(f.code)) continue;
    const consts = new Map([...f.code.matchAll(/\b(\w+)\s*=\s*(?:new\s+String\[\]\s*)?(?:\{|arrayOf\()([^}\n;)]*)/g)].map((m) => [m[1], quoted(m[2])]));
    for (const m of f.code.matchAll(/(?:\.|\b)(requestMatchers|antMatchers|mvcMatchers|authorize|anyRequest)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*(?:\.\s*(\w+)\s*\(([^()]*)\))?/g)) {
      const how = m[1] === "authorize" ? m[2].slice(m[2].lastIndexOf(",") + 1).trim() : `${m[3] ?? ""}(${m[4] ?? ""})`;
      const paths = m[1] === "anyRequest" ? ["/**"] : [...quoted(m[2]).filter((x) => x.startsWith("/")), ...(/(?:^|,|\*)\s*([A-Z_]{3,})\s*$/.test(m[2]) ? consts.get(/([A-Z_]{3,})\s*$/.exec(m[2])[1]) ?? [] : [])];
      if (!how || !paths.length) continue;
      const verb = /\b(GET|POST|PUT|PATCH|DELETE)\b/.exec(m[2])?.[1] ?? null;
      rules.push({ f, at: m.index + m[0].search(/\w/), verb, paths, re: paths.map(ant), level: /permitAll|anonymous/i.test(how) ? "none" : /Role|Authority|access/i.test(how) ? "staff" : /authenticated|fullyAuth/i.test(how) ? "signed" : "other" });
    }
  }
  W.security = rules;
  const mapped = (t) => /@(?:Request|Get|Post|Put|Patch|Delete)Mapping(?:\(\s*(?:(?:value|path)\s*=\s*)?[{[]?\s*"([^"]*)")?/.exec(t);
  for (const f of list) {
    for (const fn of f.functions) {
      const c = fn.cls;
      const m = c && mapped(fn.head);
      if (!m || !/@(?:Rest)?Controller\b|@RequestMapping/.test(c.head)) continue;
      const path = joined(mapped(c.head)?.[1] ?? "", m[1] ?? "");
      const verb = /@(Get|Post|Put|Patch|Delete)Mapping/.exec(fn.head)?.[1].toUpperCase() ?? /RequestMethod\.(\w+)/.exec(fn.head)?.[1] ?? "ANY";
      const said = [...`${c.head}\n${fn.head}`.matchAll(/@(PreAuthorize|Secured|RolesAllowed|PostAuthorize|PostFilter)\s*\(((?:[^()]|\([^()]*\)){0,300})\)/g)].map((x) => (/^\s*"?isAuthenticated\(\)"?\s*$/.test(x[2]) ? "auth" : /hasRole|hasAnyRole|hasAuthority|hasAnyAuthority|ROLE_|ADMIN|STAFF/.test(x[2]) && !/#|@\w+\./.test(x[2]) ? (/^[^A-Z]*['"](?:ROLE_)?(?:USER|CUSTOMER|CLIENT|MEMBER)['"][^A-Z]*$/.test(x[2].replace(/has\w+/g, "")) ? "auth" : "role") : "policy"));
      const r = rules.find((x) => (!x.verb || x.verb === verb) && x.re.some((re) => re.test(path)));
      Object.assign(fn, { path, verb, own: said, guards: [...said, ...(r ? [{ staff: "role", signed: "auth", none: "log", other: "policy" }[r.level]] : [])], security: r ?? null });
    }
  }
}

// ------------------------------------------------------------------------------------- a record and whose it is

const HOLE = String.raw`(?:\?|%s|%d|%v|\$\w+|:\w+|@\w+|%\(\w+\)s|#?\{|'|"|\.\s|$)`;
const WHERE_ID = new RegExp(`(?:^|[ (])(?:(\\w+)\\.)?["\`[]?(\\w+)["\`\\]]?\\s*=\\s*${HOLE}`, "gi");
/** A statement of SQL: { verb, key, id, owners }: its first table, whether it asks for one id, and the owner columns it asks for. */
function sqlOf(W, text) {
  const t = text.replace(/\s+/g, " ").slice(0, 6000);
  const m = /\b(select\b.{0,3000}?\bfrom|update|delete from)\s+["`[]?(?:\w+\.)?["`[]?(\w+)["`\]]?(?:\s+(?:as\s+)?(?!(?:where|set|join|left|right|inner|order|group|limit|on)\b)(\w+))?/i.exec(t);
  const w = t.toLowerCase().lastIndexOf(" where ");
  if (!m || w < 0) return null;
  const T = W.T.get(tableKey(m[2]));
  if (!T) return null;
  const where = t.slice(w + 6);
  let id = false;
  const owners = [];
  for (const x of where.matchAll(WHERE_ID)) {
    const c = x[2].toLowerCase();
    if ((c === "id" || tableKey(c.replace(/_?id$/, "")) === T.key) && (!x[1] || x[1].toLowerCase() === (m[3] ?? m[2]).toLowerCase() || x[1].toLowerCase() === m[2].toLowerCase())) id = true;
    else if (OWNER.test(c)) owners.push(c);
  }
  return { verb: m[1].split(" ")[0].toLowerCase(), t: T, id, owners, said: ownersOf(T).some((c) => where.toLowerCase().includes(c)) || /\bexists\s*\(|\bcurrent_setting\b|\b(?:user|owner|account|member)\w*\s*(?:=|in\b)/i.test(where) };
}

/** The text of a statement's strings, with the constants of the file it is put together from. */
function sqlText(W, f, s) {
  if (!f.consts) {
    f.consts = new Map();
    for (const [a, b] of f.strings) {
      if (b - a < 20 || !/\b(?:select|from|where|update)\b/i.test(f.text.slice(a, Math.min(b, a + 3000)))) continue;
      const m = /(\$?\w+)\s*(?::\s*[\w.]+\s*)?:?=\s*(?:[rbf]?["'`]{1,3}|<<\S{1,20}\s*)$/.exec(f.text.slice(Math.max(0, a - 80), a));
      if (m) f.consts.set(m[1], f.text.slice(a, b));
    }
  }
  let lo = 0;
  for (let hi = f.strings.length; lo < hi; ) {
    const mid = (lo + hi) >> 1;
    if (f.strings[mid][0] < s.a) lo = mid + 1;
    else hi = mid;
  }
  const parts = [];
  for (let k = lo; k < f.strings.length && f.strings[k][0] <= s.b; k++) if (f.strings[k][1] <= s.b) parts.push([f.strings[k][0], f.text.slice(...f.strings[k])]);
  if (f.consts.size) for (const m of s.bare.matchAll(/(?<![\w.$])\$?[A-Za-z_]\w*/g)) if (f.consts.has(m[0]) && !new RegExp(`^${m[0].replace("$", "\\$")}\\s*:?=`).test(s.bare)) parts.push([s.a + m.index, f.consts.get(m[0])]);
  return parts.sort((x, y) => x[0] - y[0]).map((x) => x[1]).join(" ");
}

/** What is handed to the query of statement `i`: its own call, and the execute or bind that follows it. */
function handed(list, i) {
  let out = list[i].keyed;
  const name = /^(?:final\s+)?(?:String\s+|var\s+|val\s+)?(\$?\w+)\s*(?::\s*\w+\s*)?:?=(?!=)/.exec(list[i].bare)?.[1];
  const uses = name ? any([name]) : null;
  for (let k = i + 1; k < Math.min(list.length, i + 9); k++) {
    const b = list[k].bare;
    if (uses?.test(b) || /\b(?:execute|bind\w*|set(?:Long|Int|String|Object|Parameter))\s*\(/.test(b)) out += `\n${list[k].keyed}`;
    if (/\b(?:prepare|createQuery|createNativeQuery)\s*\(/.test(b)) break;
  }
  return out;
}

const esc = (t) => t.replace(/[$]/g, "\\$&");
const CAST = String.raw`(?:(?:int|str|intval|uint|int64|strconv\.\w+|UUID\.fromString|Long\.valueOf|Long\.parseLong|Integer\.parseInt)\s*\(\s*|\(\s*(?:int|string)\s*\)\s*)?`;
/** The pattern of an id that came in the address, for this function. */
function idWord(lang, ids) {
  const raw = {
    py: String.raw`(?:self\.)?kwargs(?:\.get\(|\[)\s*["'](?:pk|id|\w+_id)["']|request\.(?:args|GET|POST|form|json|data|values|query_params)(?:\.get\(|\[)\s*["'](?:pk|id|\w+_id)["']`,
    php: String.raw`\$_(?:GET|POST|REQUEST)\[\s*["'](?:id|\w+_id|\w+Id)["']|\$request->(?:id|\w+_id)\b|\$request->(?:input|get|query|route|post|integer)\(\s*["'](?:id|\w+_id)["']|request\(\s*["'](?:id|\w+_id)["']`,
    rb: String.raw`params(?:\[:?["']?(?:\w+_)?id["']?\]|\.(?:require|expect|fetch)\(\s*:(?:\w+_)?id\b)`,
    go: String.raw`c(?:tx)?\.(?:Param|Params|Query|QueryParam)\(\s*"(?:id|\w+_id|\w+I[dD])"|chi\.URLParam\(\s*\w+\s*,\s*"(?:id|\w+I[dD])"|\w+\.PathValue\(\s*"(?:id|\w+I[dD])"`,
  }[lang];
  const all = [...ids.map((x) => `${esc(x)}(?![\\w])(?!\\s*(?:\\.|->|\\[)\\s*["']?\\w*(?:token|slug|uuid|email))`), ...(raw ? [raw] : [])];
  return all.length ? `${CAST}(?<![\\w$])(?:${all.join("|")})` : null;
}

const STORE = /_?(?:service|repository|repo|store|storage|dao|manager|crud|model|queries|svc|gateway|handler)s?(?:_?impl)?$/;
/** The project's own function a call means: the only one of that name, or the one of the class, file or type its left side is named after. */
function defOf(W, lang, name, on, from) {
  const all = (W.named.get(lang)?.get(name) ?? []).filter((g) => g !== from && !g.path);
  if (all.length < 2 || !on || all.length > 60) return all.length === 1 ? all[0] : null;
  const root = (x) => tableKey(snake(x).replace(STORE, ""));
  const want = root(on);
  const hits = want ? all.filter((g) => [g.recv, g.cls?.name, g.f.file.slice(g.f.file.lastIndexOf("/") + 1).replace(/\.\w+$/, "")].some((x) => x && root(x) === want)) : [];
  return hits.length === 1 ? hits[0] : null;
}

/** The model a word of the code stands for, or null. */
const modelOf = (W, lang, name) => {
  const t = W.T.get(tableKey(name));
  return t && t.models.some((m) => m.name === name && (m.f.lang === lang || (lang === "kt" && m.f.lang === "java"))) ? t : null;
};
/** Java's and Kotlin's repositories: which entity a field looks up. */
function repoTypes(W, f) {
  if (f.repos) return f.repos;
  f.repos = new Map();
  for (const m of f.code.matchAll(f.lang === "php" ? /\b(\w+Repository)\s+\$(\w+)/g : f.lang === "kt" ? /\b(\w+)\s*:\s*(\w+(?:Repository|Repo|Dao))\b/g : /\b(\w+(?:Repository|Repo|Dao))\s+(\w+)\b/g)) {
    const [type, name] = f.lang === "kt" ? [m[2], m[1]] : [m[1], m[2]];
    const t = W.T.get(W.repos.get(type) ?? tableKey(type.replace(/(?:Repository|Repo|Dao)$/, "")));
    if (t) f.repos.set(name, t);
  }
  return f.repos;
}

/** What a function looks up by an id from the address, and by nothing else: [{ t, s, write }]. */
function lookups(W, fn, ids) {
  const { f } = fn;
  const lang = f.lang;
  const R = readFunction(W, fn);
  const out = [];
  const x = idWord(lang, ids);
  if (!x) return out;
  const X = new RegExp(x);
  const add = (t, s, write) => t && !out.some((y) => y.s === s) && out.push({ t, s, write });
  for (let i = 0; i < R.list.length; i++) {
    const s = R.list[i];
    if (s.code.length > 6000) continue;
    const sql = f.strings.length && /select|update|delete|where/i.test(s.code) || f.consts?.size ? sqlText(W, f, s) : "";
    if (SQL.test(` ${sql} `)) {
      const q = sqlOf(W, sql);
      // what the row is read into is not what is asked for
      const given = handed(R.list, i).replace(/\.Scan\([\s\S]{0,2000}?\)(?=\s*(?:;|$|\n))/g, " ");
      const pasted = /\$\{?\w+|\{\w+\}|#\{/.test(sql) ? sql : "";
      if (q?.id && !q.said && X.test(`${given} ${pasted}`) && !R.isMe(given) && !ownerIn(q.t, given)) add(q.t, s, q.verb !== "select");
      continue;
    }
    if (!X.test(s.code) || R.isMe(s.keyed)) continue;
    const verb = /\.(?:delete|destroy|update|remove)\w*[!(]|deleteById|::destroy|\.Delete\(/.test(s.code);
    const hit = (re) => new RegExp(re).test(s.code);
    if (lang === "py" || lang === "php" || lang === "rb") {
      for (const name of new Set([...s.bare.matchAll(/(?<![\w$.>])[A-Z]\w+/g)].map((m) => m[0]))) {
        const t = modelOf(W, lang, name);
        if (!t || ownerIn(t, s.code.replace(X, ""))) continue;
        const M = `(?<![\\w.])${name}`;
        const ok = lang === "py"
          ? hit(`${M}(?:\\.(?:objects|query|_default_manager|get|filter)|\\s*[,)])`) && (hit(`\\b(?:pk|id)\\s*=\\s*${x}`) || hit(`${M}\\.id\\s*==\\s*${x}`) || hit(`\\.(?:get|get_or_404|one_or_404)\\(\\s*(?:${name}\\s*,\\s*)?${x}`))
          : lang === "php"
            ? hit(`${M}::(?:[\\s\\S]{0,300}?(?:->|::))?(?:find|findOrFail|findOr|findOrNew|destroy|whereKey|whereId)\\(\\s*${x}`) || hit(`${M}::[\\s\\S]{0,300}?where\\(\\s*["'](?:\\w+\\.)?id["']\\s*,\\s*(?:["']=["']\\s*,\\s*)?${x}`) || hit(`getRepository\\(\\s*${name}::class\\s*\\)->find\\(\\s*${x}`)
            : hit(`${M}(?:\\.\\w+(?:\\([^()]{0,80}\\))?){0,4}\\.(?:find|destroy|delete)\\(?\\s*${x}`) || hit(`${M}(?:\\.\\w+(?:\\([^()]{0,80}\\))?){0,4}\\.(?:find_by!?|where)\\(?\\s*id:\\s*${x}`);
        if (ok) add(t, s, verb);
      }
      const table = lang === "php" && /\bDB::table\(\s*["'](\w+)["']/.exec(s.code);
      const t = table && W.T.get(tableKey(table[1]));
      if (t && !ownerIn(t, s.code.replace(X, "")) && (hit(`where\\(\\s*["'](?:\\w+\\.)?id["']\\s*,\\s*(?:["']=["']\\s*,\\s*)?${x}`) || hit(`->find\\(\\s*${x}`))) add(t, s, verb);
      const repo = lang === "php" && new RegExp(`\\$(?:this->)?(\\w+)->find\\(\\s*${x}`).exec(s.code);
      if (repo) add(repoTypes(W, f).get(repo[1]), s, false);
    } else if (lang === "go") {
      const m = new RegExp(`\\.(?:First|Find|Take|Last|Delete)\\(\\s*&?(?:\\w+\\.)?(\\w+)(?:\\{[^{}]*\\})?\\s*,\\s*(?:"(?:\\w+\\.)?id\\s*=\\s*\\?"\\s*,\\s*)?${x}`).exec(s.code) ?? (hit(`\\.Where\\(\\s*"(?:\\w+\\.)?id\\s*=\\s*\\?"\\s*,\\s*${x}`) ? /\.(?:First|Find|Take|Last|Delete|Updates?|Scan)\(\s*&?(?:\w+\.)?(\w+)/.exec(s.code) ?? /\.Model\(\s*&?(?:\w+\.)?(\w+)/.exec(s.code) : null);
      if (!m) continue;
      const type = modelOf(W, lang, m[1]) ? m[1] : goType(fn, m[1]);
      const t = type && modelOf(W, lang, type);
      if (t && !ownerIn(t, s.code.replace(X, ""))) add(t, s, verb);
    } else {
      const m = new RegExp(`\\b(\\w+)\\.(?:findById|getById|getReferenceById|getOne|findOne|deleteById|findByIdOrNull)\\(\\s*${x}\\s*\\)`).exec(s.code);
      if (m) add(repoTypes(W, f).get(m[1]), s, verb);
      const e = new RegExp(`\\.find\\(\\s*(\\w+)(?:\\.class|::class\\.java)\\s*,\\s*${x}`).exec(s.code);
      if (e) add(modelOf(W, lang, e[1]), s, verb);
    }
  }
  return out;
}
/** The type of a Go variable: "var order models.Order", "order := &Order{}". */
function goType(fn, name) {
  const code = fn.f.code.slice(fn.from, fn.to);
  return new RegExp(`\\bvar\\s+${name}\\s+(?:\\[\\])?\\*?(?:\\w+\\.)?(\\w+)|\\b${name}\\s*:=\\s*(?:&?(?:\\[\\])?(?:\\w+\\.)?(\\w+)\\{|new\\((?:\\w+\\.)?(\\w+)\\))`).exec(code)?.slice(1).find(Boolean) ?? null;
}

/** Marks the columns by which the project asks a table for the signed-in person's own rows. */
function whoseRows(W) {
  const asked = new Map();
  const mine = [];
  for (const f of W.files) {
    const whole = f.functions.filter((x) => !x.page).concat(f.functions.filter((x) => x.page));
    for (const fn of whole) {
      const R = readFunction(W, fn);
      const params = splitTop(fn.params).map((p) => /(\$?\w+)\s*(?::[^=]*)?(?:=.*)?$/.exec(p.replace(/=.*$/, ""))?.[1]).filter(Boolean);
      const byParam = f.lang === "go" ? any(splitTop(fn.params).map((p) => /^(\w+)/.exec(p)?.[1]).filter(Boolean)) : f.lang === "py" ? any(splitTop(fn.params).map((p) => /^\*{0,2}(\w+)/.exec(p)?.[1]).filter(Boolean)) : any(params);
      R.list.forEach((s, i) => {
        if (s.code.length > 6000) return;
        const me = R.isMe(s.keyed);
        if (me) mine.push(s.bare);
        const sql = f.strings.length ? sqlText(W, f, s) : "";
        if (SQL.test(` ${sql} `)) {
          const q = sqlOf(W, sql);
          if (!q?.owners.length || !ownersOf(q.t).some((c) => q.owners.includes(c))) return;
          const given = handed(R.list, i);
          if (R.isMe(given)) q.t.mine.add(q.owners[0]);
          else if (byParam?.test(given)) asked.set(fn.name, [...(asked.get(fn.name) ?? []), [q.t, q.owners[0]]]);
          return;
        }
        const named = new Set();
        for (const m of s.bare.matchAll(/(?<![\w$])[A-Z]\w+/g)) {
          const t = modelOf(W, f.lang, m[0]);
          if (t) named.add(t);
        }
        if (f.lang === "java" || f.lang === "kt" || f.lang === "php") for (const [name, t] of repoTypes(W, f)) if (s.bare.includes(`${name}${f.lang === "php" ? "->" : "."}`)) named.add(t);
        if (f.lang === "go" && /\bWhere\(|\bFind\(|\bFirst\(/.test(s.bare)) for (const m of s.bare.matchAll(/&(\w+)/g)) named.add(modelOf(W, "go", goType(fn, m[1]) ?? ""));
        const table = /\bDB::table\(\s*["'](\w+)["']/.exec(s.code);
        if (table) named.add(W.T.get(tableKey(table[1])));
        for (const t of named) {
          if (!t || !ownerAsked(t, f.lang, s.code) || /^\s*(?:class|from|import)\b/.test(s.bare)) continue;
          if (me) t.mine.add(ownersOf(t)[0]);
          else if (byParam?.test(s.code) && /filter|where|find|select|query|get|exists/i.test(s.bare)) asked.set(fn.name, [...(asked.get(fn.name) ?? []), [t, ownersOf(t)[0]]]);
        }
        // current_user.invoices, $request->user()->bookings(), request.business.clients
        if (me) for (const m of s.bare.matchAll(/(?:\.|->)([a-z]\w+)/g)) {
          const t = W.T.get(tableKey(m[1].replace(/_set$/, "")));
          if (t && ownersOf(t).length && /s$|_set$/.test(m[1])) t.mine.add(ownersOf(t)[0]);
        }
      });
    }
    // serializer.save(owner=self.request.user) in a class says it for the class's model
    for (const c of f.classes) {
      if (f.lang !== "py" || !/\b(?:queryset|model)\s*=/.test(f.bare.slice(c.from, c.to))) continue;
      const m = /\b(?:queryset\s*=\s*(\w+)\.objects|model\s*=\s*(\w+))/.exec(f.code.slice(c.from, c.to));
      const t = m && modelOf(W, "py", m[1] ?? m[2]);
      if (t && /\bsave\(\s*\w+\s*=\s*self\.request\.user|form\.instance\.\w+\s*=\s*self\.request\.user/.test(f.code.slice(c.from, c.to)) && ownersOf(t).length) t.mine.add(ownersOf(t)[0]);
    }
  }
  if (asked.size) for (const b of mine) for (const m of b.matchAll(/\b(\w+)\s*\(/g)) for (const [t, c] of asked.get(m[1]) ?? []) t.mine.add(c);
}

const STAFF_PATH = /(?:^|\/)(?:internal|desk|office|console|ops)(?=\/|$)/i;
const areaOfStaff = (fn) => STAFF_AREA.test(fn.f.file) || STAFF_AREA.test(fn.path ?? "") || STAFF_AREA.test(fn.cls?.full ?? fn.cls?.name ?? "") || STAFF_AREA.test(fn.name) || STAFF_PATH.test(fn.path ?? "") || (fn.routes ?? []).some((r) => STAFF_AREA.test(r.uri));

const NOTHING_YET = /(?:\bis\s+(?:not\s+)?|[!=]==?\s*)(?:None|null|nil|NULL|undefined|false|"")(?!\w)|\bis_authenticated\b|\bisAuthenticated\(\)|\.nil\?|\.blank\?|\.present\?|\bisset\([^()]*\)|\bempty\([^()]*\)/g;
/** Whether anything in the handler, besides the lookup itself, ties the record to the person or asks for a right. */
function checked(W, fn, look, ids) {
  const { f } = fn;
  const R = readFunction(W, fn);
  const record = ASSIGN[f.lang].exec(look.s.code)?.[1];
  const about = any([...(record ? [record] : []), ...ids]);
  if (says(CHECK, look.s.bare) || (fn.own ?? []).some((g) => /own|allow|access|polic/i.test(g))) return true;
  for (const s of R.list) {
    // what the row is read into: row.Scan(&i.ID, &i.UserID)
    if (s === look.s || (f.lang === "go" && /^[^\n]{0,80}\.Scan\(\s*&[\w.&,\s]{0,2000}\)$/.test(s.code))) continue;
    if (R.me.includes(ASSIGN[f.lang].exec(s.code)?.[1]) && !about?.test(s.bare)) continue;
    if (says(CHECK, s.bare) || ownerRead(look.t, f.lang, s.code)) return true;
    // a function of the project's own that is handed the id or the record may be the one that asks
    if (about?.test(s.bare)) for (const m of s.bare.matchAll(/(\w+)\s*\(/g)) for (const g of (W.named.get(f.lang)?.get(m[1]) ?? []).slice(0, 6)) {
      const body = f.lang === g.f.lang && g !== fn ? g.f.code.slice(g.from, Math.min(g.to, g.from + 4000)) : "";
      if (body && (ME[f.lang].test(body) || says(CHECK, body) || ownerRead(look.t, f.lang, body))) return true;
    }
    if (!R.isMe(s.keyed)) continue;
    const left = s.bare.replace(NOTHING_YET, " ");
    if (/[!=]==?|\.equals\(|\bin\b|\bnot_in\b|\.include\?|contains|exists/.test(left.replace(/^[^=!<>]{0,60}=(?!=)/, "")) || (about?.test(s.bare) && /\w\s*\(/.test(left))) return true;
  }
  return false;
}

/** Rails: the whole controller is asked, since a filter can hold the check. */
const railsChecked = (W, c, t) => c.chain.some((x) => {
  const body = x.f.bare.slice(x.from, x.to);
  // include Mine: a concern with a filter of its own
  const concerns = [...body.matchAll(/^[ \t]*include[ \t]+([\w:, ]+)/gm)].flatMap((m) => m[1].split(",")).flatMap((n) => W.classes.get(n.trim().split(":").at(-1)) ?? []).map((y) => y.f.bare.slice(y.c.from, y.c.to));
  if (concerns.some((b) => /before_action/.test(b) && /current_|authorize|policy|forbidden|not_found/i.test(b))) return true;
  return x.checks || /authorize|policy|\bcan\?|cannot\?|\babilit|correct_user|\bown(?:er|s|ed)|forbidden|not_authorized|require_(?:admin|owner|role)/i.test(body) || (x === c && t && [...body.matchAll(/[^\n]*(?:==|!=|\.include\?)[^\n]*/g)].some((m) => /current_|\buser\b|\baccount\b/.test(m[0])));
});

const holeAt = (W, add, id, f, i, o = {}) => {
  const fix = FIXES[id]?.[f.lang] ?? (id.startsWith("fields-") ? FIXES.fields[f.lang] : null);
  add(id, place(f.file, f.text, i, { lang: f.lang, ...(fix ? { fix } : {}), ...o }));
};
const routeOf = (fn) => (fn.path && fn.path !== "?" && !fn.page ? { route: fn.path } : {});

/** A check written above a function of the project's own. */
const ASKED = /Authori[sz]e|Secured|RolesAllowed|PostFilter|PreFilter|IsGranted|permission|_required\b|polic(?:y|ies)/i;

const POOL = /status|state\b|stage|priority|queue|category|archived|resolved|closed/i;
/** Somebody's own, or a free slot, and one row or a count: not a list everybody works from. */
const NOT_POOL = /(?<![a-z])(?:id|pk)\b|_id\b|I[dD]\b|token|slug|uuid|code\b|email|username|date|time|day|slot|start|room/;
const ONE_ROW = /_id\b|\.(?:first|get|exists|count|update|delete|aggregate|one\w*|scalar_one\w*)\(|->(?:first|find|exists|count|update|delete|sum|value|sole)\w*\(|\.(?:first|count|exists\?|update_all|sum)\b/;

/** Whether the page next to `fn` lists the whole table to everybody signed in: then it is theirs together, as in an office. */
function sharedByAll(W, fn, t) {
  const { f } = fn;
  const key = `${t.key}:${fn.cls?.name ?? ""}`;
  f.shared ??= new Map();
  if (f.shared.has(key)) return f.shared.get(key);
  const names = t.models.map((m) => m.name).concat([...repoTypes(W, f)].filter((x) => x[1] === t).map((x) => x[0]));
  const M = any(names)?.source ?? "(?!)";
  const lang = f.lang;
  const all = new RegExp(lang === "py" ? `${M}\\.(?:objects|query)\\.(?:all|order_by|select_related|prefetch_related|values\\w*)\\(|\\bquery\\(\\s*${M}\\s*\\)\\.(?:all|order_by|limit|offset)\\(|\\bselect\\(\\s*${M}\\s*\\)(?!\\s*\\.\\s*(?:where|filter))` : lang === "php" ? `${M}::(?:all|latest|orderBy|paginate|query|with)\\(|${M}->findAll\\(` : lang === "rb" ? `${M}\\.(?:all|order|includes|page|limit|recent)\\b` : lang === "go" ? `(?<!\\?"[^\\n]{0,80})\\bFind\\(\\s*&\\w+\\s*\\)` : `${M}\\.findAll\\(`);
  // Lead.query.filter_by(status="open").all(): the open ones, whoever's they are
  const pool = lang === "py" ? new RegExp(`${M}\\.(?:objects|query)\\.(?:filter|filter_by|exclude)\\(|\\bselect\\(\\s*${M}\\s*\\)\\s*\\.\\s*(?:where|filter)\\(`) : lang === "php" ? new RegExp(`${M}::where\\w*\\(`) : lang === "rb" ? new RegExp(`${M}\\.where\\b`) : null;
  const inPool = (s) => {
    const m = pool?.exec(s.bare);
    const open = m && s.a + m.index + m[0].length - (m[0].endsWith("(") ? 1 : 0);
    if (!m) return false;
    const end = f.bare[open] === "(" && f.close[open] ? f.close[open] : s.b;
    const args = f.code.slice(open, end);
    return POOL.test(args) && !NOT_POOL.test(args) && !ONE_ROW.test(f.code.slice(end, s.b));
  };
  const depth = (i) => i - f.text.lastIndexOf("\n", i - 1);
  const out = f.functions.some((h) => {
    if (h === fn || !h.path || h.cls !== fn.cls || areaOfStaff(h) || asksRole(W, h)) return false;
    const R = readFunction(W, h);
    return R.list.some((s) => {
      const hit = (all.test(s.bare) || inPool(s)) && (lang !== "go" || modelOf(W, "go", goType(h, /\bFind\(\s*&(\w+)/.exec(s.bare)?.[1] ?? "x") ?? "") === t);
      const q = !hit && f.strings.length ? sqlText(W, f, s) : "";
      const list = hit || (/\bselect\b/i.test(q) && !/\bwhere\b/i.test(q) && W.T.get(tableKey(/\bfrom\s+["`]?(\w+)/i.exec(q)?.[1] ?? "")) === t);
      // "only mine" as a choice stands deeper than the list
      return list && !R.said(s.keyed) && !ownerAsked(t, lang, s.code) && !/::(?:query|with)\([^\n]{0,200}?->find/.test(s.bare) && !R.list.some((x) => x !== s && R.isMe(x.keyed) && ownerAsked(t, lang, x.code) && depth(x.a) <= depth(s.a));
    });
  });
  f.shared.set(key, out);
  return out;
}
const asksRole = (W, h) => {
  const L = levels(W, h.f.lang, h.guards ?? []);
  return L.has("staff") || L.has("other") || asksItself(W, h, true);
};

/** Question 1: a record that is found by the id in the address only, by somebody who has an account. */
function records(W, add) {
  for (const fn of W.handlers) {
    if (areaOfStaff(fn)) continue;
    const { f } = fn;
    const lang = f.lang;
    const L = levels(W, lang, fn.guards ?? []);
    if (L.has("staff") || L.has("other")) continue;
    const R = readFunction(W, fn);
    if (!L.has("signed") && !R.me.length && !R.list.some((s) => R.isMe(s.keyed))) continue;
    if (fn.page && !/\b(?:session|login|auth|require\w*|current_?user)\b|\$_SESSION/i.test(f.code)) continue;
    const changes = /DELETE|PUT|PATCH/.test(fn.verb ?? "") || /delete|destroy|remove|cancel|update|edit|approve/i.test(fn.name);
    const sure = (t, write) => t.mine.size && !t.locked && (isPrivate(t) || write);
    if (lang === "php" && splitTop(fn.params).some((q) => /^\w+Request\s/.test(q) && !openRequest(W, q.split(/\s/)[0]))) continue;
    // Laravel and Symfony find the record themselves: function show(Invoice $invoice)
    if (lang === "php" && !fn.page) {
      for (const p of splitTop(fn.params)) {
        const m = /^(?:#\[[^\]]*\]\s*)?(\w+)\s+(\$\w+)$/.exec(p);
        const t = m && modelOf(W, "php", m[1]);
        if (!t || !new RegExp(`\\{${m[2].slice(1)}(?::id)?\\??\\}|\\{id\\}`, "i").test(fn.path) || !sure(t, changes)) continue;
        if (!checked(W, fn, { t, s: { code: "", bare: "" } }, [m[2]]) && !sharedByAll(W, fn, t) && !/scopeBindings/.test(fn.route?.f.code ?? "")) holeAt(W, add, "record-any-user", f, fn.at, routeOf(fn));
      }
    }
    const found = lookups(W, fn, R.ids);
    // one step into the project's own function that is handed the id and not the person
    if (!found.length && R.ids.length + (lang === "go" ? 1 : 0)) {
      const x = idWord(lang, R.ids);
      for (const s of R.list) {
        if (R.isMe(s.keyed) || !x || !new RegExp(x).test(s.code)) continue;
        for (const m of s.bare.matchAll(/(\w+)(?:\.|->|::)?(\w*)\(/g)) {
          const name = m[2] || m[1];
          const args = splitTop(s.code.slice(m.index + m[0].length, (f.close[s.a + m.index + m[0].length - 1] || s.b) - s.a));
          const n = args.findIndex((a) => new RegExp(`^(?:\\w+\\s*[:=](?!=)\\s*)?${x}`).test(a));
          const g = n < 0 ? null : defOf(W, lang, name, m[2] ? m[1] : "", fn);
          if (!g) continue;
          const given = /^(\w+)\s*[:=](?!=)/.exec(args[n])?.[1];
          const params = splitTop(g.params).filter((p) => !/^(?:self|cls|\*)$/.test(p));
          const names = given ? params.filter((p) => new RegExp(`(?:^|\\$)${given}\\b`).test(p)) : params;
          const p = names[given ? 0 : n] && (lang === "py" || lang === "go" || lang === "kt" ? /^(\w+)/ : /(\$?\w+)$/).exec(names[given ? 0 : n])?.[1];
          if (!p || SECRET_ID.test(p) || /uuid/i.test(names[given ? 0 : n])) continue;
          if (ASKED.test(`${g.head}\n${g.cls?.head ?? ""}`)) continue;
          const look = lookups(W, g, [p])[0];
          if (!look || checked(W, g, look, [p]) || readFunction(W, g).list.some((q) => readFunction(W, g).isMe(q.keyed))) continue;
          found.push({ ...look, s });
        }
      }
    }
    for (const look of found) {
      const write = look.write || changes;
      if (!sure(look.t, write) || checked(W, fn, look, R.ids) || sharedByAll(W, fn, look.t)) continue;
      if (lang === "rb" && railsChecked(W, fn.cls, look.t)) continue;
      holeAt(W, add, "record-any-user", f, look.s.a, routeOf(fn));
    }
  }
  // Rails: the record is found in a filter, set_invoice
  for (const c of W.controllers?.values() ?? []) {
    if (STAFF_AREA.test(c.full) || c.rootless) continue;
    for (const fn of c.f.functions.filter((x) => x.cls === c && !x.path && /^(?:set|load|find|get|fetch)_/.test(x.name))) {
      const user = c.f.functions.find((x) => x.cls === c && x.path && x.filters?.includes(fn.name) && x.guards.length && levels(W, "rb", x.guards).has("signed"));
      if (!user || user.guards.some((g) => guardLevel(W, "rb", g) !== "signed" && guardLevel(W, "rb", g) !== "none")) continue;
      for (const look of lookups(W, fn, [])) {
        if (!look.t.mine.size || look.t.locked || !(isPrivate(look.t) || c.f.functions.some((x) => x.cls === c && /^(?:update|destroy)$/.test(x.name))) || railsChecked(W, c, look.t) || sharedByAll(W, fn, look.t)) continue;
        holeAt(W, add, "record-any-user", c.f, look.s.a);
      }
    }
  }
  viewSets(W, add);
}
/** Whether a Laravel form request says yes to everybody. */
const openRequest = (W, name) => {
  const c = W.files.filter((f) => f.lang === "php").flatMap((f) => f.classes.filter((x) => x.name === name).map((x) => [f, x]))[0];
  if (!c) return false;
  const a = /function\s+authorize\(\)[^{]{0,40}\{([^}]{0,400})\}/.exec(c[0].code.slice(c[1].from, c[1].to));
  return !a || /^\s*return\s+true;\s*$/.test(a[1]);
};

/** Django's ready-made views: every row of the model, for whoever is signed in. */
function viewSets(W, add) {
  const conf = W.files.filter((f) => /settings/.test(f.file)).map((f) => f.code).join("\n");
  const said = quoted(/DEFAULT_PERMISSION_CLASSES["']?\s*[:=]\s*[[(]([^\])]{0,600})/.exec(conf)?.[1] ?? "");
  const byDefault = said.length > 0 && said.every((x) => /\.IsAuthenticated$/.test(x));
  const filtered = quoted(/DEFAULT_FILTER_BACKENDS["']?\s*[:=]\s*[[(]([^\])]{0,600})/.exec(conf)?.[1] ?? "").some((x) => !/\.(?:DjangoFilterBackend|SearchFilter|OrderingFilter)$/.test(x));
  for (const f of W.files) {
    if (f.lang !== "py" || STAFF_AREA.test(f.file) || !/\b(?:queryset|model)\s*=/.test(f.bare)) continue;
    for (const c of f.classes) {
      const body = f.code.slice(c.from, c.to);
      const api = /\b(?:ModelViewSet|ReadOnlyModelViewSet|RetrieveAPIView|RetrieveUpdate\w*View|RetrieveDestroy\w*View|DestroyAPIView|UpdateAPIView|ListAPIView|ListCreateAPIView)\b/.test(c.bases);
      const page = /\b(?:DetailView|UpdateView|DeleteView)\b/.test(c.bases);
      if ((!api && !page) || (api && filtered) || STAFF_AREA.test(c.name)) continue;
      const m = /^([ \t]+)(?:queryset\s*=\s*(\w+)\.objects\.(?:all|select_related|prefetch_related|order_by)\(|model\s*=\s*(\w+)\s*$)/m.exec(body);
      const t = m && modelOf(W, "py", m[2] ?? m[3]);
      if (!t || !t.mine.size || t.locked || !(isPrivate(t) || /Update|Delete|Destroy|ModelViewSet/.test(c.bases) && !/ReadOnly/.test(c.bases))) continue;
      const perms = /\bpermission_classes\s*=\s*[[(]([^\])]*)/.exec(body)?.[1];
      const signed = api ? (perms === undefined ? byDefault : /^\s*(?:permissions\.)?IsAuthenticated\s*,?\s*$/.test(perms)) : /LoginRequiredMixin/.test(c.bases) || /login_required/.test(c.head);
      if (!signed || /def\s+(?:get_queryset|get_object|get_permissions|dispatch|test_func|filter_queryset|has_permission|handle_no_permission)\b|filter_backends|pk_url_kwarg|slug_field|lookup_field/.test(body)) continue;
      if (/UserPassesTest|PermissionRequired|(?:Own|Staff|Admin|Role|Tenant)\w*(?:Mixin|Required)/.test(c.bases) || askingBases(W, c).length) continue;
      holeAt(W, add, "record-any-user", f, c.from + m.index + m[1].length);
    }
  }
}

// ------------------------------------------------------------------------------------------- a staff route left out

/** Whether a handler reads or changes what a customer has no business with: many people's data, or a write. */
function worthGuarding(W, fn) {
  if (!fn) return false;
  const body = fn.f.code.slice(fn.from, fn.to);
  return /email|phone|address|csv|export|spreadsheet|revenue|takings|payment|salary|password|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|\.(?:delete|destroy|save|update|create|commit|Delete|Save|Create|Updates?)\w*[!(]/i.test(body);
}
/** Whether the handler asks for itself who it is, or shows only the person's own things. */
function asksItself(W, fn, only = false) {
  const R = readFunction(W, fn);
  const body = fn.f.bare.slice(fn.from, fn.to);
  return /authori[sz]e|permission|polic(?:y|ies)|Gate::|forbid|denied/i.test(body) || [...body.matchAll(/(\w+)\s*\(/g)].some((m) => isStaff(m[1])) || NEEDS_ROLE.test(body) || (!only && R.list.some((s) => R.isMe(s.keyed))) || /\b40[13]\b/.test(body);
}
const segments = (p) => p.split("/").filter((x) => x && !/^(?:api|v\d+|rest|web|app)$/i.test(x));
const under = (p, q) => p.length > q.length && q.every((x, i) => p[i] === x);

/** Whether a name is a page for everybody. The password of the person whose id is in the address is not. */
const harmless = (name, fn) => HARMLESS.test(/[{<:](?:\w+:)?(?:\w*_)?(?:id|pk|user|member|customer|account)\b/i.test(fn?.path ?? "") ? snake(name).replace(/password|reset|verify|register|(?<![a-z])(?:me|new|profile|token)(?![a-z])/g, "") : name);

/** Names one route that has a weaker guard than its neighbours: open, or any account. */
function leftOut(W, add, r, level) {
  const id = level === "none" ? "staff-route-open" : "staff-route-any-user";
  holeAt(W, add, id, r.f, r.at, r.uri ? { route: r.uri } : {});
}
/** "staff", "signed", "none", or null when a guard's name says nothing known. */
const levelOf = (W, lang, guards) => {
  const L = levels(W, lang, guards);
  return L.has("staff") ? "staff" : L.has("other") ? null : L.has("signed") ? "signed" : "none";
};

/** Question 2, where routes are registered in groups: Laravel and Go. */
function groupedRoutes(W, add) {
  const list = W.routes.filter((r) => r.known).map((r) => ({ ...r, r, level: levelOf(W, r.f.lang, r.guards), seg: segments(r.uri) }));
  const staff = list.filter((x) => x.level === "staff");
  for (const x of list) {
    if (x.level === "staff" || x.level === null || !x.method) continue;
    const last = x.seg.filter((s) => !s.startsWith("{") && !s.startsWith(":")).at(-1) ?? "";
    if (harmless(last, { path: x.uri }) && !/csv|export/i.test(last) || (x.method !== "index" && harmless(x.method, { path: x.uri }))) continue;
    const fn = x.r.fn ?? (x.f.lang === "php" ? W.handlers.find((h) => h.route && h.name === x.method && h.cls?.name === x.controller) : null);
    if (!fn || asksItself(W, fn)) continue;
    const near = staff.filter((y) => y.f.lang === x.f.lang);
    // the same first part of the address belongs to staff everywhere else
    const first = x.seg[0];
    const sharing = list.filter((y) => y !== x && y.seg[0] === first);
    const area = near.filter((y) => y.seg[0] === first).length >= 2 && sharing.every((y) => y.level === "staff" || y.level === x.level) && sharing.filter((y) => y.level === "staff").length >= 2 * (sharing.length - sharing.filter((y) => y.level === "staff").length);
    // everything else this controller does is for staff
    const same = list.filter((y) => y !== x && (x.controller ? y.controller === x.controller : x.object && fn.recv && y.object === x.object && y.f === x.f));
    const others = same.filter((y) => y.level === "staff");
    const own = others.length >= 2 && (same.length === others.length || (same.every((y) => y.level === "staff" || (y.level === x.level && y.seg[0] === first)) && others.length >= same.length - others.length));
    const called = STAFF_AREA.test(`${x.controller ?? ""}`) || STAFF_AREA.test(fn.f.file) || STAFF_AREA.test(x.uri);
    if (!(area || own) || !(called || worthGuarding(W, fn))) continue;
    if (own && !area && !called && x.r.verb === "POST" && !/[{:]/.test(x.uri)) continue; // a contact form, an order
    if (own && !area && !called && !/email|phone|csv|export|SELECT[\s\S]{0,400}(?:email|phone)/i.test(fn.f.code.slice(fn.from, fn.to))) continue;
    // a whole group with the weaker guard is named once, where its guard is
    const guard = x.f.lang === "go" && x.level === "signed" && useOf(W, x);
    leftOut(W, add, guard ? { ...x, at: guard } : x, x.level);
  }
}
/** Where the guard of a Go route's own group is written, when the group holds nothing else. */
function useOf(W, x) {
  const { f } = x;
  let open = x.at;
  for (let d = 0; open > 0; open--) {
    if (f.bare[open] === "}" && f.close[open]) open = f.close[open];
    else if (f.bare[open] === "{") if (d++ === 0) break;
  }
  const m = /\.Use\(/.exec(f.bare.slice(open, x.at));
  if (!m) return null;
  const at = open + m.index;
  return /^[\s\S]{0,200}$/.test(f.bare.slice(open, at)) ? f.bare.lastIndexOf("\n", at) + 1 + /^\s*/.exec(f.bare.slice(f.bare.lastIndexOf("\n", at) + 1, at + 1))[0].length : null;
}

/** Question 2 in Python: a router mounted without the dependency its area has, and a view its neighbours outrank. */
function pythonStaff(W, add) {
  // a middleware that looks at the address and the role stands before all of them
  if (W.files.some((f) => f.lang === "py" && /middleware/i.test(f.bare) && f.functions.some((x) => (/\.middleware\(|\.before_request/.test(x.head) || /Middleware/.test(x.cls?.name ?? "") || /[Mm]iddleware/.test(x.name)) && /\bpath\b/.test(f.bare.slice(x.from, x.to)) && isStaff(f.code.slice(x.from, x.to))))) return;
  const whole = (m) => segments(`${m.by ? routerGuards(m.by).prefix : ""}/${m.prefix}/${m.router?.prefix ?? ""}`.replace(/\/+/g, "/"));
  const list = W.mounts.filter((m) => m.router && m.plain).map((m) => ({ m, seg: whole(m), level: levelOf(W, "py", [...m.deps, ...m.router.deps, ...(m.by ? routerGuards(m.by).deps : [])]) }));
  for (const x of list) {
    if (x.level === "staff" || x.level === null || !x.seg.length || HARMLESS.test(x.seg.at(-1))) continue;
    const area = list.filter((y) => y !== x && y.level === "staff" && (under(x.seg, y.seg) || (STAFF_AREA.test(y.seg[0] ?? "") && y.seg[0] === x.seg[0])));
    if (!area.length || list.some((y) => y !== x && y.level !== "staff" && area.some((z) => y.seg.join("/") === z.seg.join("/")))) continue;
    const routes = W.handlers.filter((h) => h.router === x.m.router);
    if (!routes.length || routes.some((h) => levelOf(W, "py", h.own ?? []) === "staff" || levelOf(W, "py", h.own ?? []) === null || asksItself(W, h))) continue;
    if (!STAFF_AREA.test(x.seg.join("/")) && !routes.some((h) => worthGuarding(W, h))) continue;
    leftOut(W, add, { f: x.m.f, at: x.m.at, uri: `/${x.seg.join("/")}` }, x.level === "none" && routes.every((h) => levelOf(W, "py", h.own ?? []) === "signed") ? "signed" : x.level);
  }
  classViews(W, add);
  neighbours(W, add, "py", (h) => (h.router ? `${h.f.file}:${h.router.name}` : h.cls ? null : h.f.file));
}

/** One of Django's class views whose neighbours in the file all ask for staff. */
function classViews(W, add) {
  for (const f of W.files) {
    if (f.lang !== "py" || !/\bdjango\b/.test(f.code)) continue;
    const list = f.classes.filter((c) => /View\b/.test(c.bases) && !/^_|Base|Mixin/.test(c.name)).map((c) => {
      const body = f.code.slice(c.from, c.to);
      const guards = [...c.bases.split(/[(),]/).map((x) => x.trim()).filter((x) => /Mixin|Required|Base/.test(x)), ...c.head.split(/\n(?=[ \t]*@)/).map((x) => x.trim()).filter((x) => /^@/.test(x)), ...(W.wrapped.get(c.name) ?? [])];
      return { c, body, level: /\bdef\s+(?:test_func|dispatch|has_permission)\b/.test(body) ? null : levelOf(W, "py", guards) };
    });
    const left = list.filter((x) => x.level !== "staff");
    const staff = list.length - left.length;
    const area = STAFF_AREA.test(f.file);
    if (left.length !== 1 || staff < (area ? 2 : 4) || left[0].level === null || (!area && /(?:Create|Form)View/.test(left[0].c.bases))) continue;
    const { c, body, level } = left[0];
    if (HARMLESS.test(snake(c.name).replace(/_view$/, "")) || /authori[sz]e|permission|\b40[13]\b|is_staff|is_superuser|\brole\b/i.test(body)) continue;
    const model = modelOf(W, "py", /\bmodel\s*=\s*(\w+)/.exec(body)?.[1] ?? "");
    if ((model && (isPrivate(model) || model.key === "user")) || /export|csv|customer|user|client|patient|payment|order|refund|invoice|report/i.test(c.name) || /(?:Create|Update|Delete)View/.test(c.bases)) leftOut(W, add, { f, at: c.at, uri: null }, level);
  }
}

/** Whether a handler turns away who is not staff in its own code: if not current_user.is_admin: abort(403). */
function staffByItself(h) {
  const body = h.f.bare.slice(h.from, h.to);
  const m = NEEDS_ROLE.exec(body);
  return !!m && DENIES.test(body.slice(m.index, m.index + 300));
}

const hasId = (h) => /[{<:](?:\w+:)?\w*(?:id|pk)\b/i.test(h.path) || (h.path === "?" && splitTop(h.params).some((x) => ID_NAME.test(/^\w+/.exec(x)?.[0] ?? "")));

/** One handler of a file whose neighbours all ask for staff. */
function neighbours(W, add, lang, keyOf) {
  const groups = new Map();
  for (const h of W.handlers) {
    const k = h.f.lang === lang ? keyOf(h) : null;
    if (k) groups.set(k, [...(groups.get(k) ?? []), h]);
  }
  for (const list of groups.values()) {
    const with_ = list.map((h) => ({ h, level: staffByItself(h) ? "staff" : levelOf(W, lang, h.guards ?? []) }));
    const staff = with_.filter((x) => x.level === "staff");
    const left = with_.filter((x) => x.level !== "staff");
    if (left.length !== 1) continue;
    const { h, level } = left[0];
    const area = STAFF_AREA.test(h.f.file) || STAFF_AREA.test(h.path);
    // outside the staff's own folder a page that only takes something in, a contact form or an order, is everybody's
    if (staff.length < (area ? 2 : 4) || (!area && !hasId(h) && !/csv|export|report/i.test(`${h.name}${h.path}`))) continue;
    if (level === null || harmless(h.name, h) || harmless(h.path.split("/").at(-1) ?? "", h) || asksItself(W, h) || !worthGuarding(W, h)) continue;
    leftOut(W, add, { f: h.f, at: h.at, uri: h.path === "?" ? null : h.path }, level);
  }
}

/** Question 2 in Rails: a controller of the staff's folder without the filter the others there have. */
function railsStaff(W, add) {
  const all = [...(W.controllers?.values() ?? [])];
  const routes = W.files.filter((f) => /(?:^|\/)config\/routes(?:\/\w+)?\.rb$/.test(f.file)).map((f) => f.code).join("\n");
  const guard = (c) => {
    const acts = c.f.functions.filter((x) => x.cls === c && x.path);
    return acts.map((x) => ({ fn: x, level: levelOf(W, "rb", x.guards) }));
  };
  const folders = new Map();
  for (const c of all) {
    const ns = c.full.split("::").slice(0, -1).join("::");
    if (ns && STAFF_AREA.test(ns)) folders.set(ns, [...(folders.get(ns) ?? []), c]);
  }
  for (const c of all) {
    if (!STAFF_AREA.test(c.full) || c.rootless) continue;
    const acts = guard(c);
    const left = acts.filter((a) => a.level !== "staff");
    if (left.length !== 1 || acts.length < 3 || left[0].level === null || HARMLESS.test(left[0].fn.name.replace(/^(?:new|index|edit)$/, "")) || asksItself(W, left[0].fn) || !worthGuarding(W, left[0].fn)) continue;
    const f = c.filters.find((g) => (g.only || g.except) && g.names.some((n) => guardLevel(W, "rb", n) === "staff"));
    if (f) leftOut(W, add, { f: c.f, at: f.at, uri: null }, left[0].level);
  }
  for (const [, list] of folders) {
    if (/constraints[ (][^\n]*(?:[Aa]dmin|[Ss]taff|role)|authenticated?\s+:\w+\s*,\s*(?:->|lambda)/.test(routes)) continue;
    const seen = list.map((c) => ({ c, acts: guard(c) })).filter((x) => x.acts.length && !x.c.rootless);
    const staff = seen.filter((x) => x.acts.every((a) => a.level === "staff"));
    for (const x of seen) {
      if (staff.length < 2 || staff.includes(x) || HARMLESS.test(x.c.full.split("::").at(-1).replace(/Controller$/, ""))) continue;
      const open = x.acts.filter((a) => (a.level === "none" || a.level === "signed") && !HARMLESS.test(a.fn.name.replace(/^(?:new|index|edit)$/, "")) && !asksItself(W, a.fn));
      if (!open.length) continue;
      const skip = x.c.filters.find((g) => g.skip && g.names.some((n) => guardLevel(W, "rb", n) === "staff"));
      if (!skip && open.length !== x.acts.length) continue;
      leftOut(W, add, { f: x.c.f, at: skip ? skip.at : x.c.at, uri: null }, open.some((a) => a.level === "none") ? "none" : "signed");
    }
  }
}

/** Question 2 in Spring: a rule for one address where the pages are below it, and a staff method without its @PreAuthorize. */
function springStaff(W, add) {
  const pages = W.handlers.filter((h) => (h.f.lang === "java" || h.f.lang === "kt") && h.path);
  for (const r of W.security) {
    if (r.level !== "staff") continue;
    for (const p of r.paths) {
      if (/\*\*$/.test(p) || /\{/.test(p)) continue;
      const base = p.replace(/\/\*?$/, "");
      if (segments(base).length < 1) continue;
      const open = pages.filter((h) => h.path.startsWith(`${base}/`) && (!r.verb || r.verb === h.verb) && !ant(p).test(h.path) && !(h.own ?? []).length && (STAFF_AREA.test(base) || h.verb === "DELETE") && h.security && h.security.level !== "staff" && !asksItself(W, h));
      if (open.length) leftOut(W, add, { f: r.f, at: r.at, uri: open[0].path }, open[0].security.level);
    }
  }
  for (const lang of ["java", "kt"]) neighbours(W, add, lang, (h) => (h.cls ? `${h.f.file}:${h.cls.name}` : null));
}

// ---------------------------------------------------------------------------------------- a form or a body saved whole

/** Whether the model writes the column itself before a row is saved. */
function setsItself(t, c) {
  const own = new RegExp(`(?:\\bcreating\\(|\\bsaving\\(|\\bdef\\s+save\\()[\\s\\S]{0,400}?(?:->|self\\.)${c}\\s*=(?!=)`);
  return t.models.some((x) => own.test(x.body ?? "") || (/\bbefore_(?:create|validation|save)\b/.test(x.body ?? "") && new RegExp(`\\bself\\.${c}\\s*=(?!=)`).test(x.body)));
}

/** The columns of a table that give a right or money: { role, credit }. `left`: names that are kept out. */
function gifts(W, t, left = []) {
  const out = { role: null, credit: null };
  for (const [c, raw] of t?.cols ?? []) {
    if (left.includes(c) || setsItself(t, c) || /editable\s*=\s*False|READ_ONLY|JsonIgnore|json:"-"|updatable\s*=\s*false|gorm:"(?:[^"]*;)?(?:-|<-:false|->)[";]/.test(raw)) continue;
    if (ROLE.test(c) && !harmlessChoice(W, t, raw)) out.role ??= c;
    else if (CREDIT.test(c) && account(t)) out.credit ??= c;
  }
  return out;
}
/** A person's or a company's account, not an order that happens to have a balance. */
const account = (t) => /^(?:user|customuser|account|member|membership|customer|client|patient|owner|guest|profile|userprofile|organization|company|business|tenant|team|workspace|student|person|appuser|employee|seller|vendor)$/.test(t.key) || [...t.cols.keys()].some((c) => /password|passwd/.test(c));
const STAFF_WORD = /admin|staff|owner|manager|moderator|super|editor|employee|accountant|operator|root/i;
/** A role column whose choices hold no staff: buyer or seller is the visitor's own choice. */
function harmlessChoice(W, t, raw) {
  const m = /choices\s*=\s*([\w.]+|[[(][^\n]*)/.exec(raw);
  if (!m) {
    const own = t.models.map((x) => /\benum[ (]+:?role[s]?\b:?([^\n]{0,300})/.exec(x.body ?? "")?.[1]).find(Boolean);
    if (own) return !STAFF_WORD.test(own);
    const type = [...raw.matchAll(/(?<![\w@.])[A-Z]\w+/g)].map((x) => x[0]).filter((x) => !/^(?:String|Boolean|Column|Mapped|Enum|Optional|Integer|SQLEnum|Set|List|EnumType)$/.test(x)).at(-1);
    if (!type) return false;
    for (const f of W.files) {
      const at = f.code.search(new RegExp(`\\benum\\s+(?:class\\s+)?${type}\\b|\\bclass\\s+${type}\\([^)\\n]*Enum`));
      if (at >= 0) return !STAFF_WORD.test(f.code.slice(at, at + 500).replace(/^[^\n{:]*/, "").split(/\n\s*\n|\}/)[0]);
    }
    return false;
  }
  let words = m[1];
  if (/^\w/.test(words)) {
    const name = words.replace(/\.choices$/, "").split(".").at(-1);
    const body = t.models.map((x) => x.f.code).join("\n");
    words = new RegExp(`\\b${name}\\s*=\\s*[[(]([\\s\\S]{0,600}?)[\\])]\\s*\\n(?!\\s*[\\](,])`).exec(body)?.[1] ?? new RegExp(`class\\s+${name}\\b[^\\n]*\\n((?:[ \\t]+[^\\n]*\\n){1,20})`).exec(body)?.[1] ?? "";
    if (!words) return false;
  }
  return !STAFF_WORD.test(words);
}
const nameGift = (W, add, g, f, i, o) => holeAt(W, add, g.role ? "fields-role" : "fields-credit", f, i, { ...o, note: `${g.role ?? g.credit} is one of the fields` });
const some = (g) => g.role || g.credit;

/** Whether a handler is one a customer reaches: not staff's, and nothing in it asks for a right. */
function forVisitors(W, fn) {
  if (!fn?.path || areaOfStaff(fn)) return false;
  const L = levels(W, fn.f.lang, fn.guards ?? []);
  if (L.has("staff") || L.has("other")) return false;
  const body = fn.f.bare.slice(fn.from, fn.to);
  return !NEEDS_ROLE.test(body.replace(/\b\w*role\w*\s*=\s*(?!=)/gi, "")) && !/authori[sz]e|forbidden|\b403\b|permission(?!_classes)|polic(?:y|ies)|Gate::|abort_(?:unless|if)/i.test(body);
}

/** Question 3 in Python: a ModelForm or a serializer with too many fields, and a body spread over a model. */
/** A type that holds no staff: Literal["buyer", "seller"], or an enum of the project's without them. An enum that is not found is not judged. */
function harmlessType(W, raw) {
  if (/Literal\[/.test(raw)) return !STAFF_WORD.test(raw);
  const name = /^(?:Optional\[)?([A-Z]\w+)/.exec(raw.trim())?.[1];
  if (!name || name === "Optional") return false;
  const s = W.schemas.get(name);
  return !s || !STAFF_WORD.test(s.body);
}

/** What a pydantic class takes in, with what it inherits: { fields: name -> what is written there, body }, or null. */
function schemaOf(W, name, deep = 0) {
  const s = W.schemas.get(name);
  if (!s || deep > 5) return null;
  const up = s.up.map((x) => schemaOf(W, x, deep + 1)).filter(Boolean);
  if (!up.length && !s.up.some((x) => /^(?:BaseModel|SQLModel|Schema|ModelSchema|BaseSchema|CamelModel|Struct)$/.test(x))) return null;
  return { fields: new Map([...up.flatMap((x) => [...x.fields]), ...s.own]), body: [s.body, ...up.map((x) => x.body)].join("\n") };
}

function pythonFields(W, add) {
  const forms = [];
  for (const f of W.files) {
    if (f.lang !== "py") continue;
    for (const c of f.classes) {
      const drf = /Serializer/.test(c.bases);
      if (!drf && !/ModelForm|UserCreationForm|UserChangeForm/.test(c.bases)) continue;
      const body = f.code.slice(c.from, c.to);
      const t = modelOf(W, "py", /\bmodel\s*=\s*(\w+)/.exec(body)?.[1] ?? "") ?? (/\bmodel\s*=\s*(?:User|get_user_model\(\))/.test(body) ? { key: "user", models: [], cols: new Map([["is_staff", ""], ["is_superuser", ""], ["password", ""]]) } : null);
      const m = /^[ \t]*(?:(exclude)\s*=\s*([[(][^\])]*[\])])|fields\s*=\s*(?:(?:forms\.|serializers\.)?ALL_FIELDS|["']__all__["'])|(fields)\s*=\s*([[(][^\])]*[\])]))/m.exec(body);
      if (!t || !m) continue;
      const kept = [...(m[1] ? quoted(m[2]) : []), ...quoted(/\bread_only_fields\s*=\s*([[(][^\])]*)/.exec(body)?.[1] ?? "")];
      if (/\bread_only_fields\s*=\s*(?:[^\s[(]|[[(][^\])]{0,2000}[\])]\s*\+)|\bexclude\s*=\s*[[(][^\])]{0,2000}[\])]\s*\+/.test(body)) continue; // a list put together elsewhere
      for (const x of body.matchAll(/^[ \t]*(\w+)\s*=\s*([\w.]+)\(([^\n]*)/gm)) if (/(?:read_only|disabled)\s*=\s*True/.test(x[3]) || (drf && !/(?:Char|Choice|Boolean|Integer|Slug|PrimaryKeyRelated|SlugRelated)Field$/.test(x[2])) || (/choices\s*=\s*[[(]/.test(x[3]) && !STAFF_WORD.test(x[3]))) kept.push(x[1]);
      const extra = body.search(/\bextra_kwargs\s*=\s*\{/);
      if (extra >= 0) {
        const open = f.code.indexOf("{", c.from + extra);
        const kwargs = f.code.slice(open + 1, f.close[open] || open + 1);
        for (const x of kwargs.matchAll(/["'](\w+)["']\s*:\s*\{([^}]*)\}/g)) if (/read_only["']?\s*[:=]\s*True/.test(x[2])) kept.push(x[1]);
        if (/\bfor\s+\w+\s+in\b/.test(kwargs) && /read_only/.test(kwargs)) kept.push(...quoted(kwargs));
      }
      if (m[3]) {
        if (!drf) continue; // a form that names the role was meant to have it, and its page shows it
        for (const col of t.cols.keys()) if (!quoted(m[4]).includes(col)) kept.push(col);
      }
      const g = gifts(W, t, kept);
      if (!some(g) || new RegExp(`\\bfields\\.pop\\(\\s*\\w+\\s*[,)]|\\bdel\\s+self\\.fields\\[\\s*\\w|\\.disabled\\s*=\\s*True|pop\\(\\s*["'](?:${g.role ?? g.credit})["']|def\\s+(?:get_fields|validate_(?:${g.role ?? g.credit}))\\b|\\[["']${g.role ?? g.credit}["']\\]\\s*=(?!=)|[(,]\\s*${g.role ?? g.credit}\\s*=\\s*["'\\w]`).test(body)) continue;
      forms.push({ f, c, g, drf, at: c.from + m.index + /^\s*/.exec(m[0])[0].length });
    }
  }
  for (const f of W.files) {
    if (f.lang !== "py" || STAFF_AREA.test(f.file)) continue;
    for (const c of f.classes) {
      const body = /\b(?:CreateView|UpdateView)\b/.test(c.bases) ? f.code.slice(c.from, c.to) : "";
      const m = /^[ \t]*fields\s*=\s*["']__all__["']/m.exec(body);
      const t = m && modelOf(W, "py", /\bmodel\s*=\s*(\w+)/.exec(body)?.[1] ?? "");
      if (!t || STAFF_AREA.test(c.name) || /[Ss]taff|[Aa]dmin|UserPassesTest|PermissionRequired|HasRole/.test(`${c.bases}${c.head}`) || /def\s+(?:test_func|dispatch|get_form|get_form_class)\b/.test(body)) continue;
      const g = gifts(W, t);
      if (some(g) && !new RegExp(`\\.${g.role ?? g.credit}\\s*=(?!=)`).test(body)) nameGift(W, add, g, f, c.from + m.index + /^\s*/.exec(m[0])[0].length);
    }
  }
  const conf = W.files.filter((f) => /settings/.test(f.file)).map((f) => f.code).join("\n");
  const byDefault = /DEFAULT_PERMISSION_CLASSES[\s\S]{0,200}?(IsAdminUser|DjangoModelPermissions)/.test(conf) ? "staff" : "none";
  for (const form of forms) {
    const name = form.c.name;
    const used = W.files.some((f) => {
      if (f.lang !== "py" || STAFF_AREA.test(f.file) || /(?:^|\/)admin\.py$/.test(f.file) || !f.bare.includes(name)) return false;
      const call = new RegExp(`(?<![\\w])${name}\\(\\s*(?:[^()]|\\([^()]*\\)){0,300}?(?:request\\.(?:POST|data|FILES)|\\bdata\\s*=)`);
      for (const fn of f.functions) if (fn.path && forVisitors(W, fn) && !(fn.cls && /IsAdminUser|IsStaff/.test(f.code.slice(fn.cls.from, fn.cls.to)))) {
        const text = f.code.slice(fn.from, fn.to);
        if (call.test(text) && !new RegExp(`\\.${form.g.role ?? form.g.credit}\\s*=(?!=)|fields\\.pop|\\b${form.g.role ?? form.g.credit}\\s*=\\s*["'\\w]`).test(text)) return true;
      }
      for (const c of f.classes) {
        const body = f.code.slice(c.from, c.to);
        if (!new RegExp(`\\b(?:form_class|serializer_class)\\s*=\\s*${name}\\b`).test(body) || !/CreateView|UpdateView|FormView|ModelViewSet|CreateAPIView|UpdateAPIView|RetrieveUpdate|ListCreate|CreateModelMixin|UpdateModelMixin/.test(c.bases) || /ReadOnly/.test(c.bases)) continue;
        if (STAFF_AREA.test(c.name) || /def\s+(?:get_permissions|get_serializer_class|test_func|dispatch|get_form)\b|PermissionRequired|UserPassesTest|[Ss]taff|[Aa]dmin|HasRole/.test(`${c.bases}${c.head}${body}`) || new RegExp(`save\\([^)]*\\b${form.g.role ?? form.g.credit}\\s*=`).test(body)) continue;
        const perms = /\bpermission_classes\s*=\s*[[(]([^\])]*)/.exec(body)?.[1];
        if (perms === undefined ? byDefault === "staff" && /APIView|ViewSet/.test(c.bases) : !/^\s*(?:permissions\.)?(?:IsAuthenticated|AllowAny)?\s*,?\s*$/.test(perms)) continue;
        return true;
      }
      return false;
    });
    if (used) nameGift(W, add, form.g, form.f, form.at);
  }
  // for key, value in request.json.items(): setattr(user, key, value), and User(**request.json)
  for (const fn of W.handlers) if (fn.f.lang === "py" && forVisitors(W, fn)) spread(W, add, fn, null);
}

/** A body spread over a model, in a handler or (with `by`: { fn, s, typed }) in the function a handler hands its body to. */
function spread(W, add, fn, by) {
  const text = fn.f.code.slice(fn.from, fn.to);
  const R = readFunction(W, fn);
  const typed = new Map([...fn.params.matchAll(/(\w+)\s*:\s*(?:Annotated\[\s*)?([A-Z]\w+)/g)].map((m) => [m[1], m[2]]));
  for (const [k, v] of by?.typed ?? []) typed.set(k, v);
  if (!by) {
    // users.create(db, body): one step into the project's own function
    for (const s of R.list) for (const m of s.bare.matchAll(/(?:\b(\w+)\.)?\b([a-z_]\w*)\(/g)) {
      const args = splitTop(s.code.slice(m.index + m[0].length, (fn.f.close[s.a + m.index + m[0].length - 1] || s.b) - s.a));
      const n = args.findIndex((x) => schemaOf(W, typed.get(x.replace(/^\w+\s*=\s*/, "")) ?? ""));
      const g = n < 0 ? null : defOf(W, "py", m[2], m[1] ?? "", fn);
      if (!g) continue;
      const names = splitTop(g.params).map((x) => /^\w+/.exec(x)?.[0]).filter((x) => x && !/^(?:self|cls)$/.test(x));
      const given = /^(\w+)\s*=/.exec(args[n])?.[1] ?? names[n];
      if (given) spread(W, add, g, { fn, s, typed: [[given, typed.get(args[n].replace(/^\w+\s*=\s*/, ""))]] });
    }
  }
  if (!/\bsetattr\(|\*\*|\.(?:model_validate|from_orm|sqlmodel_update)\(/.test(text)) return;
  const raw = String.raw`(?:await\s+)?request\.(?:json|get_json\([^)]*\)|form|POST|data|values)(?:\.to_dict\(\)|\.dict\(\))?`;
  const whole = new Set();
  for (const s of R.list) {
    const m = new RegExp(`^(\\w+)\\s*=\\s*(?:dict\\()?${raw}\\)?\\s*(?:or\\s*\\{\\})?$`).exec(s.code.replace(/request\.json\(\)/, "request.json"));
    if (m) whole.add(m[1]);
    const d = /^(\w+)\s*=\s*(\w+)\.(?:dict|model_dump)\(/.exec(s.code);
    if (d && typed.has(d[2])) typed.set(d[1], typed.get(d[2]));
  }
  // which fields come in: all of them, or those of the class the body is read into
  const from = (e) => {
    const x = e.trim();
    if (new RegExp(`^${raw}$`).test(x) || whole.has(x)) return "all";
    const v = /^(\w+)(?:\.(?:dict|model_dump)\([^)]*\))?$/.exec(x)?.[1];
    return v && typed.has(v) ? schemaOf(W, typed.get(v)) : null;
  };
  const target = (e) => {
    const name = /^[A-Z]/.test(e) ? e : R.isMe(e) ? "User" : modelOf(W, "py", typed.get(e) ?? "") ? typed.get(e) : R.list.map((s) => ASSIGN.py.exec(s.code)?.[1] === e ? [...s.bare.matchAll(/(?<![\w.])[A-Z]\w+/g)].map((m) => m[0]).find((n) => modelOf(W, "py", n)) : null).find(Boolean);
    return name ? modelOf(W, "py", name) ?? (R.isMe(e) ? W.T.get("user") : null) : null;
  };
  const around = by ? `${text}\n${by.fn.f.code.slice(by.fn.from, by.fn.to)}` : text;
  const give = (what, t, i, set = []) => {
    if (!what || !t?.models?.length || (what === "all" && /\bvalidate\w*\(|\bset\(\s*\w+\s*\)|\bset\(request\b|\.keys\(\)\s*[-<&]|_schema\b|\bSchema\(/i.test(around))) return;
    // a schema that looks at the role, or that offers no staff to choose from
    const said = (c) => what !== "all" && (new RegExp(`validator\\([^)\\n]*["']${c}["']`).test(what.body) || harmlessType(W, what.fields.get(c) ?? ""));
    const g = gifts(W, t, what === "all" ? set : [...set, ...[...t.cols.keys()].filter((c) => !what.fields.has(c) || said(c))]);
    const c = g.role ?? g.credit;
    if (!c || new RegExp(`\\.pop\\(\\s*["']${c}["']|\\.${c}\\s*=(?!=)|exclude\\s*=\\s*[{[(][^)\\]}]*["']${c}["']|["']${c}["']\\s*:`).test(around)) return;
    nameGift(W, add, g, by ? by.fn.f : fn.f, by ? by.s.a : i, routeOf(by ? by.fn : fn));
  };
  // a loop that writes every field: "if key in ALLOWED" keeps it quiet, "if key in data" does not
  for (const m of text.matchAll(/\bfor\s+(\w+)(?:\s*,\s*\w+)?\s+in\s+([^\n]{1,160}?)(?:\.(?:items|keys)\(\))?\s*:([\s\S]{0,300}?)\bsetattr\(\s*([\w.]+)\s*,\s*\1\s*,/g)) {
    const body = m[3].replace(new RegExp(`\\bin\\s+${/^\w+/.exec(m[2])?.[0] ?? "x"}\\b`), " ");
    if (!/\bin\s+[\w([{"']|allow|continue/i.test(body)) give(from(m[2]), target(m[4]), fn.from + m.index + m[0].lastIndexOf("setattr"));
  }
  for (const m of text.matchAll(/\b([A-Z]\w+)(?:\.objects\.create(?:_user)?)?\(\s*\*\*((?:[^()\n]|\([^()\n]*\)){1,200})\)/g)) {
    const [first, ...rest] = splitTop(m[2]);
    give(from(first), target(m[1]), fn.from + m.index, rest.map((x) => /^\s*(\w+)\s*=/.exec(x)?.[1]));
  }
  for (const m of text.matchAll(/\b([A-Z]\w+)\.(?:objects|query)\.[^\n]{0,120}?\.update\(\s*(?:\*\*\s*)?([^\n]{1,120}?)\s*\)(?=\s*(?:\n|$))/g)) give(from(m[2]), target(m[1]), fn.from + m.index);
  // SQLModel: User.model_validate(body), current_user.sqlmodel_update(data)
  for (const m of text.matchAll(/\b([A-Z]\w+)\.(?:model_validate|from_orm)\(\s*(\w+)\s*[,)]|\b(\w+)\.sqlmodel_update\(\s*(\w+)\s*[,)]/g)) give(from(m[2] ?? m[4]), target(m[1] ?? m[3]), fn.from + m.index);
}

/** Whether a PHP handler sets the field itself, or takes it out of what came. */
const setBefore = (g, text) => new RegExp(`(?:->|["'])${g.role ?? g.credit}["']?\\]?\\s*(?:=(?![=>])|=>)|(?:unset|Arr::except|Arr::forget|collect)\\([^;]{0,300}|->(?:merge|replace|offsetUnset|request->remove)\\(`).test(text);

/** Question 3 in Laravel: $user->update($request->all()) where the role can be filled. */
function phpFields(W, add) {
  for (const fn of W.handlers) {
    const text = fn.page ? fn.f.code : "";
    const m = /\bforeach\s*\(\s*\$_(?:POST|REQUEST)\s+as\s+\$\w+\s*=>/.exec(text);
    const t = m && W.T.get(tableKey(/\bUPDATE\s+[`"]?(\w+)[`"]?\s+SET\s*(?:["']|\$|\{)/i.exec(text)?.[1] ?? ""));
    if (!t || !forVisitors(W, fn) || /in_array|array_(?:intersect|key_exists|flip|filter|diff)|allow|unset\(|continue|isset\(\s*\$(?!_)/i.test(text.slice(m.index))) continue;
    const g = gifts(W, t);
    if (some(g)) nameGift(W, add, g, fn.f, m.index, routeOf(fn));
  }
  for (const fn of W.handlers) {
    if (fn.f.lang !== "php" || fn.page || !fn.route || !forVisitors(W, fn)) continue;
    const text = fn.f.code.slice(fn.from, fn.to);
    if (!/->(?:all|input|post|except|json|toArray)\(|request\(\)/.test(text)) continue;
    const R = readFunction(W, fn);
    const whole = String.raw`(?:\$request|request\(\)|Request|Input)(?:->|::)(?:all\(\)|input\(\)|post\(\)|toArray\(\)|json\(\)->all\(\)|except\(([^;]*?)\))`;
    const names = new Map();
    for (const s of R.list) {
      const m = new RegExp(`^(\\$\\w+)\\s*=\\s*${whole}$`).exec(s.code.trim());
      if (m) names.set(m[1], m[2] ?? "");
    }
    for (const s of R.list) {
      // User::where('id', $id)->update($request->except('_token')) and DB::table('users') know no $fillable
      const q = new RegExp(`(?:(\\w+)::(?:where|whereKey|query|find)\\w*\\(|\\bDB::table\\(\\s*["'](\\w+)["'])[\\s\\S]{0,300}?->(?:update|insert|insertGetId|upsert)\\(\\s*(?:${whole}|(\\$\\w+))\\s*\\)`).exec(s.code);
      if (q && (!q[4] || names.has(q[4]))) {
        const t = q[1] ? modelOf(W, "php", q[1]) : W.T.get(tableKey(q[2]));
        // find() gives the model back, and that one knows its $fillable
        const model = q[1] && /::(?:query\(\)\s*->\s*)?find|->(?:first|find|sole)\w*\(/.test(q[0]);
        const g = gifts(W, t, [...quoted(q[3] ?? names.get(q[4]) ?? ""), ...(model ? [...(t?.guarded ?? []), ...(t?.guarded ? [] : [...(t?.cols.keys() ?? [])].filter((c) => !(t.fillable ?? []).includes(c)))] : [])]);
        if (some(g) && !setBefore(g, text)) nameGift(W, add, g, fn.f, s.a, routeOf(fn));
        continue;
      }
      const m = new RegExp(`(?:(\\w+)::(?:query\\(\\)->)?|((?:\\$request->user\\(\\)|request\\(\\)->user\\(\\)|auth\\(\\)->user\\(\\)|Auth::user\\(\\)|\\$[\\w>-]+))->)(create|update|fill|forceFill|forceCreate|firstOrCreate|updateOrCreate|insert)\\(\\s*(?:${whole}|(\\$\\w+))\\s*\\)`).exec(s.code);
      if (!m || (m[5] && !names.has(m[5]))) continue;
      const kept = quoted(m[4] ?? names.get(m[5]) ?? "");
      const typed = m[2] ? new RegExp(`(\\w+)\\s+\\${m[2].split("->")[0]}\\b`).exec(fn.params)?.[1] : null;
      const made = m[2] ? R.list.map((x) => new RegExp(`^\\${m[2]}\\s*=\\s*(?:new\\s+)?(\\w+)(?:::|\\(|;|$)`).exec(x.code)?.[1]).find((n) => n && n !== "Auth") : null;
      const t = m[1] ? modelOf(W, "php", m[1]) : R.isMe(m[2]) ? W.T.get("user") : typed ? modelOf(W, "php", typed) : made ? modelOf(W, "php", made) : null;
      if (!t?.models.length) continue;
      const force = /^force/.test(m[3]);
      const open = force ? null : t.fillable ?? (t.guarded ? null : []);
      const g = gifts(W, t, [...kept, ...(open ? [...t.cols.keys()].filter((c) => !open.includes(c)) : []), ...(force ? [] : t.guarded ?? [])]);
      if (!some(g) || (t.guarded ?? []).includes("*")) continue;
      if (!setBefore(g, text)) nameGift(W, add, g, fn.f, s.a + (s.code.indexOf(m[0]) > 0 && s.code.includes("\n") ? s.code.indexOf(m[0]) : 0), routeOf(fn));
    }
  }
}

/** Question 3 in Rails: permit! and permit(:role) in a controller that is not the staff's. */
function rubyFields(W, add) {
  for (const c of W.controllers?.values() ?? []) {
    const own = c.f.code.slice(c.from, c.to);
    for (const m of own.matchAll(/\bdevise_parameter_sanitizer\.permit\(\s*:(?:sign_up|account_update)\s*,\s*keys:\s*(?:%i)?\[([^\]]{0,600})\]/g)) {
      const keys = m[1].split(/[\s,:]+/).filter(Boolean);
      const t = W.T.get("user");
      const g = gifts(W, t, t ? [...t.cols.keys()].filter((x) => !keys.includes(x)) : []);
      if (t?.models.length && some(g) && !/\b(?:admin|staff)\w*\?/.test(own)) nameGift(W, add, g, c.f, c.from + m.index);
    }
    if (STAFF_AREA.test(c.full) || c.rootless || railsChecked(W, c, null)) continue;
    const body = c.f.code.slice(c.from, c.to);
    if (!/\bpermit|to_unsafe_h/.test(body) || /\b(?:admin|staff|role)\w*\?/.test(body) || c.f.functions.some((x) => x.cls === c && x.filters?.some((g) => guardLevel(W, "rb", g) === "staff"))) continue;
    for (const m of body.matchAll(/\bparams(?:\.require\(\s*:(\w+)\s*\)|\[:(\w+)\])?\.permit(!|\(((?:[^()]|\([^()]*\)){0,1500})\))|\bparams\.expect\(\s*(\w+):\s*\[([^\]]{0,1500})\]|\bparams(?:\.require\(\s*:(\w+)\s*\)|\[:(\w+)\])\.to_unsafe_h/g)) {
      const about = m[1] ?? m[2] ?? m[5] ?? m[7] ?? m[8] ?? tableKey(c.name.replace(/Controller$/, ""));
      const t = W.T.get(tableKey(about));
      if (!t?.models.length || t.models.every((x) => x.f.lang !== "rb")) continue;
      const allowed = m[3] === "!" || m[0].endsWith("to_unsafe_h") ? null : [...(m[4] ?? m[6]).matchAll(/:(\w+)|%i\[([^\]]*)\]|\b(\w+)(?=\s|$)/g)].flatMap((x) => (x[2] ?? x[1] ?? x[3]).split(/\s+/));
      const g = gifts(W, t, allowed ? [...t.cols.keys()].filter((x) => !allowed.includes(x)) : []);
      const saved = /\.(?:new|create!?|update!?|update_attributes|assign_attributes|build)\b/.test(body);
      if (some(g) && saved && account(t) && !new RegExp(`\\.${g.role ?? g.credit}\\s*=(?!=)|except\\([^)]*${g.role ?? g.credit}`).test(body)) nameGift(W, add, g, c.f, c.from + m.index);
    }
  }
}

/** Question 3 in Spring: the body read straight into the stored entity. */
function javaFields(W, add) {
  for (const fn of W.handlers) {
    const lang = fn.f.lang;
    if ((lang !== "java" && lang !== "kt") || !forVisitors(W, fn)) continue;
    const text = fn.f.code.slice(fn.from, fn.to);
    const repos = repoTypes(W, fn.f);
    const typed = new Map();
    for (const m of `${fn.params}\n${text}`.matchAll(lang === "java" ? /\b([A-Z]\w+)\s+(\w+)\s*(?=[=;,)\n]|$)/g : /\b(\w+)\s*:\s*([A-Z]\w+)/g)) typed.set(lang === "java" ? m[2] : m[1], lang === "java" ? m[1] : m[2]);
    for (const m of text.matchAll(/\b(\w+)\s*=\s*(\w+)\.(?:find|get)\w*\(/g)) if (repos.has(m[2])) typed.set(m[1], repos.get(m[2]).models[0]?.name);
    const entity = (v) => modelOf(W, lang, typed.get(v) ?? "");
    const settable = (t) => {
      const body = t.models.map((x) => `${x.c.head}\n${x.c.bases}\n${x.body}`).join("\n");
      const open = lang === "kt" || /@(?:Data|Setter)\b/.test(body) || t.models.some((x) => x.f.lang === "kt");
      const shut = [...body.matchAll(/@JsonIgnoreProperties\(([^)]{0,400})\)/g)].flatMap((m) => quoted(m[1])).map(snake);
      return gifts(W, t, open ? shut : [...t.cols.keys()].filter((c) => !new RegExp(`\\bset_?${c.replace(/_/g, "_?")}\\s*\\(`, "i").test(body)));
    };
    const give = (t, i) => {
      if (!t) return;
      const g = settable(t);
      const col = g.role ?? g.credit;
      if (some(g) && !new RegExp(`\\bset_?${col.replace(/_/g, "_?")}\\s*\\(|\\.${col.replace(/_/g, "_?")}\\s*=(?!=)|setDisallowedFields|setAllowedFields|\\bwithView\\(|\\.(?:remove|without|retain)\\(`, "i").test(`${text}${/@InitBinder/.test(fn.f.code) ? fn.f.code : ""}`)) nameGift(W, add, g, fn.f, i, routeOf(fn));
    };
    for (const m of text.matchAll(/\breaderForUpdating\(\s*(\w+)\s*\)|\.updateValue\(\s*(\w+)\s*,/g)) give(entity(m[1] ?? m[2]), fn.from + m.index);
    for (const m of text.matchAll(/\bBeanUtils\.copyProperties\(\s*(\w+)\s*,\s*(\w+)\s*\)/g)) if (entity(m[1]) || /^(?:Map|JsonNode|Object)$/.test(typed.get(m[1]) ?? "")) give(entity(m[2]), fn.from + m.index);
    for (const p of splitTop(fn.params)) {
      if (!/@(?:RequestBody|ModelAttribute)\b/.test(p)) continue;
      const v = lang === "java" ? /(\w+)$/.exec(p)?.[1] : /(\w+)\s*:/.exec(p.replace(/@\w+(?:\([^)]*\))?/g, ""))?.[1];
      const save = v && new RegExp(`\\b(\\w+)\\.(?:save|saveAndFlush|persist|merge)\\(\\s*${v}\\s*\\)`).exec(text);
      if (save) give(entity(v), fn.from + save.index);
    }
  }
}

/** Question 3 in Go: the body decoded into the struct that is stored. */
function goFields(W, add) {
  for (const fn of W.handlers) {
    if (fn.f.lang !== "go" || !forVisitors(W, fn)) continue;
    const text = fn.f.code.slice(fn.from, fn.to);
    // var input map[string]any; c.BindJSON(&input); db.Model(&user).Updates(input)
    for (const m of text.matchAll(/\.Model\(\s*&?(?:\w+\.)?(\w+)(?:\{\s*\})?\s*\)([^\n]{0,200}?)\.Updates\(\s*&?(\w+)\s*\)/g)) {
      const name = m[3];
      const t = modelOf(W, "go", m[1]) ?? modelOf(W, "go", goType(fn, m[1]) ?? "");
      if (!t || /\.(?:Select|Omit)\(/.test(m[2]) || !new RegExp(`\\b${name}\\s*(?::?=\\s*(?:make\\(\\s*)?)?(?:map\\[string\\]|gin\\.H\\b|fiber\\.Map\\b|echo\\.Map\\b)`).test(text)) continue;
      if (!new RegExp(`(?:Decode|Bind\\w*|BodyParser|Unmarshal)\\([^\\n]{0,80}?&${name}\\s*\\)`).test(text) || new RegExp(`\\bdelete\\(\\s*${name}\\b|\\b${name}\\[|\\brange\\s+${name}\\b|\\w\\(\\s*${name}\\s*[,)]`).test(text.replace(m[0], ""))) continue;
      const g = gifts(W, t);
      if (some(g)) nameGift(W, add, g, fn.f, fn.from + m.index, routeOf(fn));
    }
    for (const m of text.matchAll(/(?:\.Decode|\.(?:Should)?Bind(?:JSON|Body)?(?:With)?|\.BodyParser|json\.Unmarshal\([^,()]{1,60}(?:\([^()]*\))?,)\s*\(?\s*&?(\w+)\s*\)/g)) {
      const name = goType(fn, m[1]);
      const all = name ? W.structs.get(name) ?? [] : [];
      if (all.length !== 1) continue;
      const s = all[0];
      const t = { key: tableKey(name), cols: s.cols, models: [] };
      const g = gifts(W, t);
      const col = g.role ?? g.credit;
      if (!col) continue;
      const Field = col.split("_").map((x) => x[0].toUpperCase() + x.slice(1)).join("");
      // stored as it is, or its role and balance are handed on
      const after = text.slice(m.index);
      const stored = new RegExp(`\\.(?:Save|Create|Updates?|Insert\\w*|FirstOrCreate|NamedExec|Upsert|Put|Add)\\w*\\((?:[^()]|\\([^()]*\\)){0,200}?&?\\b${m[1]}\\b(?!\\.)|\\b${m[1]}\\.${Field}\\b`, "i").test(after);
      if (!stored || !(s.gorm || account(t)) || new RegExp(`\\b${m[1]}\\.${Field}\\s*=(?!=)|\\.(?:Omit|Select)\\(|\\b${m[1]}\\.${Field}\\s*(?:!=|==)`, "i").test(after)) continue;
      nameGift(W, add, g, fn.f, fn.from + m.index, routeOf(fn));
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ all of it

/** Map(rule -> places). */
export function holes(repo) {
  const { found, add } = collector();
  const W = { repo, files: [], classes: new Map(), structs: new Map(), named: new Map(), levels: new Map(), routes: [], mounts: [], routers: new Map(), repos: new Map(), schemas: new Map(), security: [], controllers: null, handlers: [], T: new Map() };
  for (const p of repo.files.keys()) {
    const lang = langOf(p);
    if (!lang || TOOLING.test(p) || /(?:^|\/)(?:management\/commands|alembic|seeders|factories|dist)\//.test(p)) continue;
    const text = repo.files.get(p) ?? "";
    if (text.length > MAX.file || longest(text) > MAX.line) continue;
    const f = openText(p, text, lang);
    f.classes = classesOf(f);
    f.functions = functionsOf(f);
    for (const fn of f.functions) fn.cls = f.classes.filter((c) => c.kind !== "module" && c.from <= fn.at && fn.at < c.to).at(-1) ?? null;
    W.files.push(f);
  }
  if (!W.files.length) return found;
  for (const f of W.files) {
    const map = W.named.get(f.lang) ?? new Map();
    W.named.set(f.lang, map);
    for (const fn of f.functions) {
      if (!map.has(fn.name)) map.set(fn.name, []);
      map.get(fn.name).push(fn);
    }
    if (f.lang === "java" || f.lang === "kt") for (const m of f.code.matchAll(/\binterface\s+(\w+)[^{\n]{0,200}?Repository\s*<\s*(\w+)/g)) W.repos.set(m[1], tableKey(m[2]));
    for (const c of f.classes) W.classes.set(c.name, [...(W.classes.get(c.name) ?? []), { f, c }]);
    if (f.lang === "py") for (const c of f.classes) if (/\w/.test(c.bases) && !W.schemas.has(c.name)) {
      const body = f.code.slice(c.from, Math.min(c.to, c.from + 20_000));
      W.schemas.set(c.name, { f, body, up: [...c.bases.matchAll(/(?<![\w.=])[A-Z]\w+/g)].map((m) => m[0]), own: new Map([...body.matchAll(/^[ \t]+(\w+)[ \t]*:[ \t]*([^\n]*)/gm)].map((m) => [m[1], m[2]])) });
    }
  }
  const traits = new Map();
  for (const f of W.files) if (f.lang === "php") for (const m of f.bare.matchAll(/^[ \t]*trait[ \t]+(\w+)\s*\{/gm)) traits.set(m[1], [{ f, c: { from: m.index, to: f.close[m.index + m[0].length - 1] || m.index } }]);
  W.traits = (name) => traits.get(name) ?? [];
  W.T = tablesOf(W);
  pythonHandlers(W);
  phpHandlers(W);
  rubyHandlers(W);
  goRoutes(W);
  javaHandlers(W);
  W.handlers = W.files.flatMap((f) => f.functions.filter((x) => x.path));
  whoseRows(W);
  records(W, add);
  groupedRoutes(W, add);
  pythonStaff(W, add);
  railsStaff(W, add);
  springStaff(W, add);
  pythonFields(W, add);
  phpFields(W, add);
  rubyFields(W, add);
  javaFields(W, add);
  goFields(W, add);
  return found;
}

/** The longest line of a text. */
function longest(text) {
  let most = 0;
  for (let a = 0; a < text.length; ) {
    const b = text.indexOf("\n", a);
    most = Math.max(most, (b < 0 ? text.length : b) - a);
    if (b < 0) break;
    a = b + 1;
  }
  return most;
}
