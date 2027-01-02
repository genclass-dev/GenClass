// The holes around money and proof, in every language the command reads: an amount the browser names, a payment message
// nobody checked, a balance two requests can spend at once, a token somebody can work out, and a secret with a spare in
// the settings. logic.mjs (JavaScript) and lang.mjs (the others) have the shapes next to these; this set has the rest.
//
// Invariants:
// - One function at a time (a handler with the functions inside it), and the project's own functions it calls, two steps
//   at most. A value is followed by the names it was given in that function; one that cannot be followed is nothing.
// - Anything that compares, looks up, locks, signs or refuses keeps a rule quiet, wherever it stands in that reach.
// - What the payer is meant to choose (a tip, a donation, a top-up) and what staff type in are not named.
// - Bounded: a file is taken apart only when a word a rule needs is in it, every window has an end, each file once.
// base.mjs holds the rules for these rules.

import { CLIENT, collector, openFile, place, TOOLING } from "./base.mjs";
import { exprEnd } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "amount-visitor": {
    title: "A customer can choose what they pay", score: 82, cwe: ["CWE-472", "CWE-602"],
    why: "The amount that is charged is taken from what the browser sent, and nothing here compares it with a price of your own. Anyone can change it before it is sent and pay one cent for the same thing.",
    fix: "Take the amount out of the request. Look the price up on your server from the id of what is bought (the product, the booking, the invoice) and charge that.",
  },
  "amount-saved-visitor": {
    title: "An order is saved with the amount the browser sent", score: 54, cwe: ["CWE-472", "CWE-602"],
    why: "What is owed is taken from the request as it is, so a customer can write down any total for their own order. Payment pages, invoices and reports then trust that number.",
    fix: "Add the total up on your server from your own prices, save that, and take the field out of the request.",
  },
  "payment-event-unsigned": {
    title: "Anyone can tell your app that something was paid", score: 84, cwe: ["CWE-345", "CWE-347"],
    why: "This address acts on messages from the payment service and never checks that they are from it. A stranger can post a made-up \"paid\" message and get what you sell for nothing.",
    fix: "Check the signature on the raw body before you read the event. Stripe: webhooks.constructEvent (construct_event in Python and Ruby, ConstructEvent in Go) with the signature header and your webhook secret, and answer 400 when it fails.",
  },
  "partner-event-unsigned": {
    title: "A webhook that believes anyone who posts to it", score: 62, cwe: ["CWE-345", "CWE-347"],
    why: "This address changes your data from what is posted to it and never checks who sent it. Anyone who finds the address can post the same kind of message.",
    fix: "Check the sender's signature on the raw body before you act (an HMAC with the shared secret, compared in constant time), and answer 401 when it is missing or wrong.",
  },
  "signature-optional": {
    title: "A webhook checks the signature only when there is one", score: 76, cwe: ["CWE-347", "CWE-345"],
    why: "The check runs only when the signature header is there. A stranger who leaves the header out skips it, and the message is acted on as if it were real.",
    fix: "Refuse the request when the header is missing: if (!signature || !matches(signature, body)) answer 401, before anything else.",
  },
  "balance-race": {
    title: "The same balance can be spent twice at the same moment", score: 62, cwe: ["CWE-362"],
    why: "The code reads what is left, checks it, and writes the new number later. Two requests sent at the same moment both read the old number, so both are accepted: a gift card pays twice, one credit buys many, the last item is sold to two people.",
    fix: "Let the database check and take in one step: UPDATE ... SET balance = balance - ? WHERE id = ? AND balance >= ?, and refuse when no row changed. Or read the row with FOR UPDATE inside a transaction.",
  },
  "token-from-known": {
    title: "A secret link or key can be worked out by a stranger", score: 80, cwe: ["CWE-330", "CWE-640"],
    why: "The token is made only from things others know or can guess, such as an email address, a user number or the time. Someone can ask for a reset for another person, work out the same token and take over the account.",
    fix: "Make the token from the generator meant for secrets: crypto.randomBytes(32).toString(\"hex\") in JavaScript, secrets.token_urlsafe(32) in Python, bin2hex(random_bytes(32)) in PHP, SecureRandom in Ruby and Java, crypto/rand in Go.",
  },
  "code-random-maker": {
    title: "Sign-in codes are made with Math.random", score: 48, cwe: ["CWE-338", "CWE-330"],
    why: "Math.random is not made for secrets. Someone who sees a few of its results can work out the next ones, and with them another person's code.",
    fix: "Use crypto.randomInt(100000, 1000000) for a number code and crypto.randomBytes(32).toString(\"hex\") for a token.",
  },
  "setting-spare": {
    title: "A secret setting has a spare value in the code", score: 62, cwe: ["CWE-798", "CWE-1188"],
    why: "When the setting is missing where the app runs, it starts anyway with the value written here. Everyone who has seen the code knows that value and can sign or open what it protects.",
    fix: "Take the spare out, so the app does not start without the setting. In pydantic write the field without a value (token_secret: str), in Spring ${JWT_SECRET} without the part after the colon, elsewhere stop with an error when it is empty.",
  },
};

// ------------------------------------------------------------------------------------------------ reading a file

const LANGS = { py: "py", php: "php", rb: "rb", go: "go", java: "java", kt: "kt", js: "js", mjs: "js", cjs: "js", ts: "js", mts: "js", cts: "js", jsx: "js", tsx: "js" };
const langOf = (p) => (/\.blade\.php$/i.test(p) ? null : (LANGS[p.slice(p.lastIndexOf(".") + 1).toLowerCase()] ?? null));
const spaces = (t) => t.replace(/[^\n]/g, " ");
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `totalCents`, `TotalCents`, `getTotalCents`, `total-cents`: total_cents. */
const snake = (x) => x.replace(/^\$/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase().replace(/^get_(?=.)/, "");

const TOKENS = {
  py: /#|"""|'''|["']/g,
  rb: /#|^=begin\b|["'`]/gm,
  php: /#(?!\[)|\/\/|\/\*|\?>|["']/g,
  go: /\/\/|\/\*|["'`]/g,
  java: /\/\/|\/\*|"""|["']/g,
  kt: /\/\/|\/\*|"""|["']/g,
};

/** `text` with each of `cuts` ([from, to], in order) blanked. */
function blanked(text, cuts) {
  const out = [];
  let at = 0;
  for (const [a, b] of cuts) {
    out.push(text.slice(at, a), spaces(text.slice(a, b)));
    at = b;
  }
  out.push(text.slice(at));
  return out.join("");
}

/** A file that is not JavaScript, as long as it was: `code` without comments, `bare` without the insides of strings too. */
function strip(text, lang) {
  const re = new RegExp(TOKENS[lang].source, TOKENS[lang].flags);
  const n = text.length;
  const said = []; // comments
  const both = []; // and what is in strings
  let at = 0;
  // the last character that is code
  let last = "";
  const goes = (k) => {
    for (let i = k - 1; i >= at; i--) if (!/\s/.test(text[i])) {
      last = text[i];
      break;
    }
    at = k;
  };
  const gone = (k) => {
    said.push([at, k]);
    both.push([at, k]);
    at = k;
  };
  const html = () => {
    const open = /<\?(?:php\b|=)/gi;
    open.lastIndex = at;
    const m = open.exec(text);
    gone(m ? m.index + m[0].length : n);
  };
  if (lang === "php") html();
  const long = lang === "php" || lang === "rb" ? 4000 : 0;
  while (at < n) {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) break;
    goes(m.index);
    const t = m[0];
    const size = t.length;
    if (t === "?>") html();
    else if (t === "/*" || t === "=begin") {
      const e = text.indexOf(t === "/*" ? "*/" : "\n=end", at + 2);
      gone(e < 0 ? n : e + (t === "/*" ? 2 : 5));
    } else if (t === "#" || t === "//") {
      const e = text.indexOf("\n", at);
      gone(e < 0 ? n : e);
    } else {
      let e = at + size;
      if (size === 3 || t === "`") {
        e = text.indexOf(t, e);
        if (e < 0) e = n;
        // a text by itself at the top, or right after "def f():", is a comment
        if (lang === "py" && (last === "" || last === ":") && /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, at - 80), at))) {
          gone(Math.min(n, e + 3));
          continue;
        }
      } else {
        const max = long ? Math.min(n, at + long) : n;
        while (e < max && text[e] !== t && (long || text[e] !== "\n")) e += text[e] === "\\" ? 2 : 1;
        // an apostrophe in somebody's words opens nothing
        if (e >= n || text[e] !== t || (t === "'" && lang !== "py" && /\w/.test(text[at - 1] ?? ""))) {
          at++;
          continue;
        }
      }
      if (e > at + size) both.push([at + size, Math.min(n, e)]);
      last = t[0];
      at = Math.min(n, e + size);
    }
  }
  return { code: blanked(text, said), bare: blanked(text, both) };
}

/** The bracket that goes with each bracket, both ways. */
function pairs(bare) {
  const to = new Map();
  const open = [];
  for (const m of bare.matchAll(/[()[\]{}]/g)) {
    if ("([{".includes(m[0])) open.push(m);
    else {
      const o = open.at(-1);
      if (!o || "([{".indexOf(o[0]) !== ")]}".indexOf(m[0])) continue;
      open.pop();
      to.set(o.index, m.index);
      to.set(m.index, o.index);
    }
  }
  return to;
}

const NOT_A_FUNCTION = /^(?:if|for|foreach|while|switch|catch|synchronized|when|match|elseif|with|select|return|using|try|do|else|defer|go)$/;
const MAX_UNITS = 6000;

/** The functions of a file: { name, at, head, from, to, params, up }. `at`: where the words before it start. */
function unitsOf(f) {
  return f.lang === "py" || f.lang === "rb" ? byIndent(f) : byBrace(f);
}

function byBrace(f) {
  const { bare, pair } = f;
  const out = [];
  const stack = [];
  for (const m of bare.matchAll(/\{/g)) {
    if (out.length >= MAX_UNITS) break;
    const k = m.index;
    const to = pair.get(k);
    if (to === undefined) continue;
    let e = k;
    const back = () => {
      while (e > 0 && /\s/.test(bare[e - 1])) e--;
    };
    back();
    let arrow = false;
    if (bare.slice(e - 2, e) === "=>") {
      arrow = true;
      e -= 2;
      back();
    }
    if (bare[e - 1] !== ")") {
      // what it gives back stands between: ") error {", "): Promise<X> {", ") throws X {"
      const t = /\)((?:\s*:\s*|\s+|\s*->\s*)[\w.*<>[\]|?&, \\]{1,120})$/.exec(bare.slice(Math.max(0, e - 160), e));
      if (t && !/^\s*(?:else|do|try)\b|\b(?:class|interface|enum|record|object|trait|struct)\b/.test(t[1])) e -= t[1].length;
      else if (!(arrow && /[\w$]/.test(bare[e - 1] ?? ""))) continue;
    }
    let params = "";
    let open = e;
    if (bare[e - 1] === ")") {
      open = pair.get(e - 1);
      if (open === undefined) continue;
      params = f.code.slice(open + 1, e - 1);
      // Go's "(int, error)" and PHP's "use ($x)" stand after the words that go in
      const p = /\)\s*(?:use\s*)?$/.exec(bare.slice(Math.max(0, open - 12), open));
      if (p) {
        const close = open - p[0].length;
        const o = pair.get(close);
        if (o !== undefined) {
          params = f.code.slice(o + 1, close);
          open = o;
        }
      }
    }
    const before = bare.slice(Math.max(0, open - 90), open);
    const name = /([\w$]+)\s*(?:<[^<>()]{0,60}>)?\s*$/.exec(before)?.[1] ?? "";
    if (NOT_A_FUNCTION.test(name) || /\b(?:class|record|enum|interface|object)\s+[\w$]+\s*(?:<[^<>()]{0,60}>)?\s*$/.test(before)) continue;
    let given = name === "function" || name === "async" || name === "func" || name === "fn" ? "" : name;
    if (arrow || !given) given = /([\w$]+)["'`]?\s*(?::[^=;\n]{0,80})?\s*[=:]\s*(?:async\s*)?(?:function\s*|func\s*|fn\s*)?$/.exec(before)?.[1] ?? "";
    while (stack.length && stack.at(-1).to < k) stack.pop();
    // the words above it: annotations, attributes, the call it is given to
    let at = open;
    for (const min = Math.max(0, open - 500); at > min && !/[;{}]/.test(bare[at - 1]); at--) if (bare[at - 1] === "}") break;
    const u = { name: given, at, head: f.code.slice(at, open), from: k, to, params, up: stack.at(-1) ?? null };
    out.push(u);
    stack.push(u);
  }
  return out;
}

function byIndent(f) {
  const { bare, code } = f;
  const def = f.lang === "py" ? /^(?:async\s+)?def\s+(\w+)/ : /^(?:def\s+(?:self\.)?(\w+[?!]?)|(?:get|post|put|patch|delete)\s+["'][^\n]*\bdo\b)/;
  const goes = f.lang === "py" ? /^[)\]}]/ : /^(?:rescue|ensure|else)\b|^[)\]}]/;
  const out = [];
  const stack = [];
  let above = -1;
  for (let a = 0; a < bare.length; ) {
    let b = bare.indexOf("\n", a);
    if (b < 0) b = bare.length;
    let i = a;
    while (i < b && (bare[i] === " " || bare[i] === "\t")) i++;
    if (i < b && !/\s/.test(bare[i])) {
      const line = bare.slice(i, Math.min(b, i + 400));
      const ind = i - a;
      if (!goes.test(line)) while (stack.length && stack.at(-1).ind >= ind) stack.pop().to = a;
      const m = def.exec(line);
      if (m && out.length < MAX_UNITS) {
        const open = bare.indexOf("(", i);
        const close = open >= 0 && open < b ? f.pair.get(open) : undefined;
        const from = f.lang === "py" && close ? close + 1 : close && close < b ? close + 1 : b;
        const u = { name: m[1] ?? "", at: above >= 0 ? above : a, head: code.slice(above >= 0 ? above : a, open >= 0 && open < b ? open : b), from, to: bare.length, params: close ? code.slice(open + 1, close) : "", up: stack.at(-1) ?? null, ind };
        out.push(u);
        stack.push(u);
      }
      if (line[0] === "@") above = above >= 0 ? above : a;
      else if (!/^[)\]}]/.test(line) || ind === 0) above = -1;
    }
    a = b + 1;
  }
  return out;
}

const ROUTES = /\.(?:get|post|put|patch|delete|all|route|use|Get|Post|Put|Patch|Delete|Route|Group|HandleFunc|Handle)\s*(?:<[^>\n]{0,80}>)?\(\s*["'`]\//;
/** The innermost function a place is in, or null. */
function within(f, i) {
  // (they are in the order they open)
  let a = 0;
  let b = f.units.length;
  while (a < b) {
    const mid = (a + b) >> 1;
    if (f.units[mid].from <= i) a = mid + 1;
    else b = mid;
  }
  let u = f.units[a - 1] ?? null;
  while (u && i >= u.to) u = u.up;
  return u;
}
/** The function a place is in, with the ones it stands in, up to one that only holds routes. */
function around(f, i) {
  let u = within(f, i);
  while (u?.up && !(u.up.holds ??= ROUTES.test(f.code.slice(u.up.from, u.up.to)))) u = u.up;
  return u ?? f.page;
}
/** Handlers and functions of their own: what is not inside one of them. */
const tops = (f) => f.units.filter((u) => around(f, u.from) === u && !(u.holds ??= ROUTES.test(f.code.slice(u.from, u.to))));

/** Whether one more function of this file may be looked at closely: each look reads all of the file again. */
function oneMore(f, rule) {
  const left = (f.left ??= {});
  left[rule] ??= Math.max(4, Math.min(80, Math.floor(2_500_000 / (f.text.length + 1))));
  return left[rule]-- > 0;
}

// ------------------------------------------------------------------------------------------------ the project

const PAGE = /\.(?:jsx|tsx)$/i;
const SELF = /^(?:if|for|foreach|while|switch|return|get|set|post|put|delete|json|log|info|error|warn|push|map|filter|find|then|catch|string|int|str|len|print|printf|Printf|Println|Error|Errorf|String|Number|parse|append|join|split|trim|format|require|include|isset|empty|array|count|new|async|await|function|func|def|exec|run|all|query|where|eq|and|or|send|status|update|create|insert|select|from|values|first|save|findOne|execute|next|call|test|render|redirect|Response|Date|now|Math|toString|slice|on|use)$/;

function project(repo) {
  const opened = new Map();
  const paths = [...repo.files.keys()].filter((p) => langOf(p) && !TOOLING.test(p));
  let defs = null;
  const P = {
    repo,
    paths,
    open(p) {
      if (opened.has(p)) return opened.get(p);
      const lang = langOf(p);
      const text = repo.files.get(p) ?? "";
      let f = null;
      if (text.length < 600_000 && !text.split("\n", 3).some((l) => l.length > 20_000)) {
        const g = lang === "js" ? openFile({ files: repo.files }, repo.cache, p) : strip(text, lang);
        f = { file: p, lang, text, code: g.code, bare: g.bare };
        f.pair = pairs(f.bare);
        f.units = unitsOf(f);
        // (a PHP page that reads what was posted is a handler by itself)
        f.page = lang === "php" && /\$_(?:POST|GET|REQUEST)\b|php:\/\/input/.test(f.code) ? { name: "", at: 0, head: "", from: 0, to: f.code.length, params: "", up: null } : null;
      }
      opened.set(p, f);
      return f;
    },
    /** Where a function of this name is written: [[path, where]], at most four. */
    written(name, lang) {
      if (!defs) {
        defs = new Map();
        const re = /\b(?:def|func|function|fun)\s+(?:self\.|\([^()\n]{0,80}\)\s*)?([A-Za-z_]\w*[!?]?)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]{1,80})?=\s*(?:async\s*)?(?:\(|function\b|[\w$]+\s*=>)|^[ \t]+(?:(?:public|private|protected|static|final|async|override|suspend)\s+)*(?:[\w<>[\],.? ]{1,60}\s)?([A-Za-z_]\w*)\s*\([^;\n]{0,300}[{,(]\s*$/gm;
        for (const p of paths) {
          const t = repo.files.get(p) ?? "";
          if (t.length > 600_000) continue;
          for (const m of t.matchAll(re)) {
            const x = m[1] ?? m[2] ?? m[3];
            if (!x || SELF.test(x)) continue;
            const list = defs.get(x) ?? [];
            if (list.length < 6) list.push([p, m.index]);
            defs.set(x, list);
          }
        }
      }
      return (defs.get(name) ?? []).filter(([p]) => langOf(p) === lang).slice(0, 4);
    },
    /** What the functions a text calls do, `deep` steps on: their text without comments, joined. */
    reach(f, text, deep = 1, seen = new Set()) {
      let out = "";
      for (const m of text.matchAll(/(?<![\w$])([A-Za-z_$][\w$]{0,80}[!?]?)\s*(?:<[\w<>[\], ]{1,60}>)?\(|(?:\bbefore_action\s+:|[.(,&]\s*:?|\b)([a-z_$][\w$]{3,})(?=\s*[,)]|\s*$)/gm)) {
        const x = m[1] ?? m[2];
        if (seen.size > 80) break;
        if (seen.has(x) || SELF.test(x)) continue;
        seen.add(x);
        for (const [p, i] of P.written(x, f.lang)) {
          const g = P.open(p);
          if (!g) continue;
          const u = g.units.find((y) => y.at <= i + 40 && i <= y.from && y.name === x) ?? null;
          const t = u ? g.code.slice(u.at, u.to) : g.code.slice(i, i + 1200);
          if (t === text) continue;
          out += `\n${t.slice(0, 8000)}`;
          if (deep > 1) out += P.reach(g, t.slice(0, 8000), deep - 1, seen);
        }
      }
      return out;
    },
  };
  return P;
}

// ------------------------------------------------------------------------------------------------ following a value

const listAt = (f, open) => {
  const end = f.pair.get(open);
  const out = [];
  if (end === undefined) return out;
  for (let a = open + 1; a < end && out.length < 60; ) {
    const b = Math.min(end, exprEnd(f.bare, a, 4000));
    if (b > a) out.push([a, b]);
    a = Math.max(b, a) + 1;
  }
  return out;
};

/** What a name was set to in a function: [{ expr, key? }]. `key`: taken out of an object by that name. */
function setTo(f, u, name) {
  u.sets ??= new Map();
  if (u.sets.has(name)) return u.sets.get(name);
  const out = [];
  if (u.sets.size > 400) return out;
  u.sets.set(name, out);
  const n = esc(name);
  const bare = f.bare.slice(u.from, u.to);
  const value = (i) => f.code.slice(u.from + i, exprEnd(f.bare, u.from + i, 3000));
  for (const m of bare.matchAll(new RegExp(`(?<![\\w$.>\\]])${n}(?:[ \\t]*,[ \\t]*[\\w$]+){0,2}[ \\t]*(?::[ \\t]*[\\w.<>[\\]| ?]{1,60})?[ \\t]*(\\+=|:=|=)(?![=>~])[ \\t\\n]*`, "g"))) {
    if (out.length > 12) break;
    out.push({ expr: value(m.index + m[0].length), plus: m[1] === "+=", at: u.from + m.index });
  }
  if (f.lang === "js") {
    for (const m of bare.matchAll(/\b(?:const|let|var)\s*\{([^{}]{1,600})\}\s*(?::[^=\n]{1,100})?=\s*/g)) {
      for (const part of m[1].split(",")) {
        const p = /^\s*([\w$]+)\s*(?::\s*([\w$]+))?\s*(?:=[^,]*)?$/.exec(part);
        if (p && (p[2] ?? p[1]) === name) out.push({ expr: value(m.index + m[0].length), key: p[1], at: u.from + m.index });
      }
    }
  }
  return out;
}

/** What a loop's name goes over: `for item in items`, `foreach ($items as $item)`, `range items`, `items.each do |item|`. */
function loopOver(f, u, name) {
  const n = esc(name);
  const t = f.code.slice(u.at, u.to);
  const m = new RegExp(`\\bfor\\s+${n}\\s+in\\s+([\\w.$\\[\\]"'()]{1,80})|\\bforeach\\s*\\(\\s*([^()\\n]{1,60}(?:\\([^()\\n]{0,40}\\))?[^()\\n]{0,20})\\s+as\\s+(?:\\$\\w+\\s*=>\\s*)?${n}\\s*\\)|,\\s*${n}\\s*:?=\\s*range\\s+([\\w.]{1,60})|([\\w.\\[\\]:"'@]{1,60})\\.each\\s*(?:do|\\{)\\s*\\|\\s*${n}\\s*\\||\\bfor\\s*\\(\\s*(?:const|let|var|final)?\\s*(?:[\\w<>.]{1,40}\\s+)?${n}\\s*(?::|\\bof\\b|\\bin\\b)\\s*([\\w.()]{1,60}?)\\)\\s*\\{`).exec(t);
  return m ? (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]).trim() : null;
}

const MONEY = /^(?:(?:grand|sub|order|cart|final|unit|item|booking|payment|checkout|new|base|sale|net|gross|calculated|computed|client|total|charge|transaction)_?)*(?:total|amount|price|cost)(?:_?(?:cents?|pence|minor|in_cents|in_pence|due|usd|eur|gbp|cad|inr|paise|to_pay|to_charge|amount|price|cost|paid|minor_units|value|payable))*$/;
const isMoney = (x) => MONEY.test(snake(x));

const WRAP = /^(?:(?:int|float|Decimal|decimal\.Decimal|round|str|abs|Number|parseInt|parseFloat|String|BigInt|Math\.\w+|Number\.\w+|intval|floatval|Integer|Float|BigDecimal|new\s+BigDecimal|BigDecimal\.valueOf|\w+\.valueOf|(?:Long|Integer|Double)\.parse\w+|stripe\.(?:Int64|String|Float64)|int64|uint64|float64|decimal\.\w+|strconv\.\w+|bcmul|sprintf|number_format|[\w.$>:-]*[cC]ents\w*|[\w.$>:-]*[mM]inor\w*)\s*)?\(/;
const TAIL = /(?:\s*(?:\|\||\?\?|\bor\b)\s*(?:0|["']0?["']|null|None|nil|0\.0)|\s*\*\s*100(?:\.0)?|\s*\/\s*100(?:\.0)?|\.(?:toFixed|round|setScale|multiply|Mul|movePointRight|quantize)\([^()]*(?:\([^()]*\))?\)|\.(?:toString|longValue|intValue|doubleValue|longValueExact|intValueExact|IntPart|strip|trim)\(\)|\.to_(?:i|f|d|s|r)|\.(?:round|cents)|!|\s+as\s+\w+)$/;

/** An amount without what only changes how it is written: int(x), x * 100, x.toFixed(2), Number(x) || 0. */
function peel(expr) {
  let e = expr.trim();
  for (let go = 0; go < 12; go++) {
    const was = e;
    e = e.replace(/^await\s+/, "").replace(/^\((?:int|float|double|string|long|Long|BigDecimal)\)\s*/, "").replace(/^100\s*\*\s*/, "").replace(TAIL, "").trim();
    const m = WRAP.exec(e);
    if (m && e.endsWith(")")) {
      let d = 0;
      let end = -1;
      let comma = -1;
      for (let k = m[0].length - 1; k < e.length; k++) {
        if ("([{".includes(e[k])) d++;
        else if (")]}".includes(e[k]) && --d === 0) {
          end = k;
          break;
        } else if (e[k] === "," && d === 1 && comma < 0) comma = k;
      }
      if (end === e.length - 1) e = e.slice(m[0].length, comma > 0 ? comma : end).trim();
    }
    if (e === was) break;
  }
  return e;
}

const READ = String.raw`(?:get|input|post|fetch|query|request|string|integer|float|FormValue|PostFormValue|PostForm|getParameter|getLong|getInt|getDouble|getBigDecimal|pop|Query|Get|dig|valid|param)`;
/** `body.total`, `data["total"]`, `$request->input('total')`, `params[:total]`, `req.getTotal()`: { base, field }. */
function fieldOf(e) {
  if (e.length > 300) return null;
  const m = /^(.+?)\s*(?:\?\.)?\[\s*["'`:]?([\w-]+)["'`]?\s*\]$/s.exec(e) ?? new RegExp(String.raw`^(.*?)(?:\?->|->|\?\.|&\.|\.)${READ}\(\s*["':]([\w.-]+)["']?\s*(?:,[^()]{0,80})?\)$`, "s").exec(e) ?? /^(.+?)(?:\?->|->|\?\.|!\.|&\.|\.)(\w+)(?:\(\))?$/s.exec(e);
  return m ? { base: m[1].trim(), field: m[2].split(".").at(-1) } : null;
}

const REQUEST = {
  js: /^(?:req|request|ctx|c|event|context)(?:\.req|\.request)?(?:\??\.(?:body|query|params|json\(\)|formData\(\)|parseBody\(\)|valid\(\s*["'](?:json|form|query)["']\s*\)))|^(?:read(?:Validated)?Body|getQuery)\s*(?:<[^()]{0,80}>)?\(|^JSON\.parse\(\s*(?:req|request|event|await)\b|^formData$|^searchParams$/,
  py: /^(?:self\.)?(?:request|flask\.request|req)\.(?:form|json|POST|GET|data|args|values|query_params|get_json\(|validated_data|form\(\)|json\(\))|^json\.loads\(\s*(?:self\.)?(?:await\s+)?request\.|^(?:self\.)?(?:form\.cleaned_data|serializer\.validated_data)/,
  php: /^\$_(?:POST|GET|REQUEST)\b|^\$(?:request|req|this->request)$|^\$(?:request|req|this->request)->(?:all|validated?|json|post|query|input|request|only|safe|getParsedBody|getContent|toArray)\b|^request\(\)|^json_decode\(\s*(?:\(string\)\s*)?(?:@?file_get_contents\(\s*["']php:\/\/input|\$request->getContent)|^Validator::make\(\s*\$request|^\$this->(?:validate|input)\b/,
  rb: /^(?:params|request\.params)\b|^\w+_params\b|^JSON\.parse\(\s*request\./,
  go: /^(?:r|req|request|c|ctx)(?:\.Request)?(?:\.(?:Form|PostForm|URL\.Query\(\)|Request\.Form|Body))?$/,
  java: /^(?:request|req|httpRequest|servletRequest)$/,
};
REQUEST.kt = REQUEST.java;

const PASSED = /^(?:data|body|value|input|output|payload|json|form|query|params|order|booking|cart|payment|items?|checkout|details|reservation|purchase)$/i;

/** An expression without a last bracket that nothing in it opened. */
const closed = (e) => (e.endsWith(")") && e.split(")").length > e.split("(").length ? e.slice(0, -1).trim() : e);

/** Whether an expression is the whole of what somebody sent, or a part of it by a plain name. */
function sent(f, u, expr, deep = 0) {
  if (deep > 6) return false;
  let e = expr.trim();
  for (let i = 0; i < 3; i++) e = e.replace(/^\(\s*(?=await\b)|^await\s+/, "").replace(/\.catch\(\s*(?:\(\s*\)|\w+)\s*=>[^()\n]*(?:\([^()\n]*\))?[^()\n]*\)/, "").replace(/\s*(?:\|\||\?\?|\bor\b)\s*(?:\{\s*\}|\[\s*\]|null|None)\s*\)?$/, "").replace(/\s+as\s+[\w.<>[\]{}|: ;,]+\)?$/, "").trim();
  e = closed(e);
  if (REQUEST[f.lang].test(e)) return true;
  // a schema that checked the shape: the amount in it is still theirs
  const parsed = /^(?:await\s+)?[\w$.]*\.(?:parse|safeParse|parseAsync|safeParseAsync|validate|validateSync|validateAsync|load|model_validate|cast)\s*\(\s*/.exec(e);
  if (parsed) return sent(f, u, closed(e.slice(parsed[0].length).replace(/,\s*\{[^{}]*\}\s*\)$/, ")")), deep + 1);
  if (/^\$?[A-Za-z_][\w$]*$/.test(e)) {
    if (given(f, u, e)) return true;
    const list = setTo(f, u, e);
    if (list.length) return list.every((d) => (!d.key || PASSED.test(d.key)) && sent(f, u, d.expr, deep + 1));
    if (f.lang === "go") return decoded(f, u, e);
    const over = loopOver(f, u, e);
    return !!over && over !== e && sent(f, u, over, deep + 1);
  }
  const p = fieldOf(e);
  return !!p && PASSED.test(p.field) && sent(f, u, p.base, deep + 1);
}

/** Go: `var in newOrder` that a call filled from the request. */
const decoded = (f, u, x) => new RegExp(`(?:Decode|Bind\\w*|BodyParser|Read\\w*|read\\w*|decode\\w*|parse\\w*|Parse\\w*|Unmarshal)\\s*(?:\\[[^\\]\\n]{0,40}\\])?\\((?:[^\\n]{0,80}[,\\s])?&${esc(x)}\\b`).test(f.code.slice(u.from, u.to)) && /\*http\.Request|gin\.Context|echo\.Context|fiber\.Ctx/.test(u.params);

/** Whether a function is given this name from outside: a body, a form, an action's own words. */
function given(f, u, x) {
  const n = esc(x);
  const p = u.params;
  if (!p) return false;
  if (f.lang === "java" || f.lang === "kt") return new RegExp(`@(?:RequestBody|ModelAttribute|Valid|Body)\\b[^,]{0,160}\\b${n}\\b`).test(p) && /@(?:Post|Put|Patch|Request|Get)Mapping|@POST|@PUT|@Path/.test(u.head);
  if (f.lang === "py") return /@\s*[\w.]+\.(?:post|put|patch|get|api_route|route)\s*\(/.test(u.head) && new RegExp(`(?:^|,)\\s*${n}\\s*:\\s*(?:Annotated\\[\\s*)?[A-Z]\\w*`).test(p) && !new RegExp(`(?:^|,)\\s*${n}\\s*:\\s*(?:Request|Response|Session|AsyncSession|User|BackgroundTasks|Annotated\\[[^,\\]]*,\\s*Depends|[^,]*Depends)\\b`).test(p);
  if (f.lang === "php") return new RegExp(`\\b(?:Request|\\w+Request)\\s+${n}\\b`).test(p);
  if (f.lang === "js") return new RegExp(`@Body\\(\\s*(?:new\\s+\\w+\\(\\s*\\))?\\s*\\)\\s*${n}\\b`).test(p) || (/["']use server["']/.test(f.text.slice(0, 400)) && /\bexport\b/.test(u.head) && new RegExp(`(?:^|,)\\s*${n}\\s*[:,?]|^\\s*${n}\\s*$`).test(p));
  return false;
}

/** A plain amount a function is given from outside: `@RequestParam long amount`, `amount: int` of a route. */
function givenAmount(f, u, x) {
  if (!isMoney(x) || !u.params) return false;
  const n = esc(x);
  if (f.lang === "java" || f.lang === "kt") return new RegExp(`@RequestParam\\b[^,]{0,120}\\b${n}\\b`).test(u.params);
  if (f.lang === "py") return /@\s*[\w.]+\.(?:post|put|patch|get)\s*\(/.test(u.head) && new RegExp(`(?:^|,)\\s*${n}\\s*:\\s*(?:int|float|Decimal|Annotated\\[\\s*(?:int|float|Decimal)\\s*,\\s*(?:Form|Body|Query))\\b(?![^,]*Depends)`).test(u.params);
  if (f.lang === "js") return new RegExp(`@Body\\(\\s*["'][\\w]+["']\\s*\\)\\s*${n}\\b`).test(u.params) || given(f, u, x) || (/["']use server["']/.test(f.text.slice(0, 400)) && /\bexport\b/.test(u.head) && new RegExp(`\\{[^{}]*\\b${n}\\b[^{}]*\\}`).test(u.params));
  return false;
}

/**
 * Whether an expression is an amount as somebody sent it: { names } with every way it is written in this function, or
 * null. All of what a name was set to has to be theirs: one line that sets it from a price is enough to be quiet.
 */
function theirs(f, u, expr, deep = 0) {
  if (deep > 6 || expr.length > 1200) return null;
  const e = peel(expr);
  if (!e || /^["'`\d]/.test(e)) return null;
  if (/^\$?[A-Za-z_][\w$]*$/.test(e)) {
    if (givenAmount(f, u, e)) return { names: [e] };
    const list = setTo(f, u, e);
    if (!list.length) return null;
    const names = [e];
    let some = false;
    // (where it is taken from the request is the line to change)
    let at = list.length === 1 && !list[0].key ? list[0].at : undefined;
    for (const d of list) {
      if (/^(?:0(?:\.0+)?|None|null|nil|Decimal\(["']?0["']?\))$/.test(d.expr.trim())) continue;
      const t = d.key ? (isMoney(d.key) && sent(f, u, d.expr) ? { names: [d.key] } : null) : theirs(f, u, d.expr, deep + 1);
      if (!t) return null;
      some = true;
      names.push(...t.names);
      at = t.at ?? at;
    }
    return some ? { names, at } : null;
  }
  // a price times how many: the price is theirs
  const parts = split(e, "*");
  if (parts.length > 1) {
    const hits = parts.map((x) => theirs(f, u, x, deep + 1));
    const hit = hits.find(Boolean);
    return hit && parts.every((x, i) => hits[i] || !/price|rate|cost|amount|total/i.test(x)) ? hit : null;
  }
  const sum = /^(?:sum|array_sum)\s*\(\s*\[?([\s\S]*?)\s+for\s+\w+\s+in\s/.exec(e);
  if (sum) return theirs(f, u, sum[1], deep + 1);
  const p = fieldOf(e);
  if (!p || !isMoney(p.field) || !sent(f, u, p.base)) return null;
  return { names: [e, p.field] };
}

/** `a * b` at the top of an expression, in its parts. */
function split(e, by) {
  const out = [];
  let d = 0;
  let from = 0;
  for (let k = 0; k < e.length; k++) {
    if ("([{".includes(e[k])) d++;
    else if (")]}".includes(e[k])) d--;
    else if (d === 0 && e[k] === by && e[k + 1] !== by && e[k - 1] !== by) out.push(e.slice(from, k)), (from = k + 1);
  }
  out.push(e.slice(from));
  return out;
}

/** Whether the function compares the amount with anything that is not a number written there, or hands it to a check. */
function weighed(f, text, names) {
  for (const x of new Set(names)) {
    const n = `(?<![\\w$])${esc(x)}(?![\\w$])`;
    for (const m of text.matchAll(new RegExp(`${n}["'\\])]{0,4}(?:\\??\\.\\w{1,20}(?:\\([^()\\n]{0,10}\\))?){0,2}\\s*(?:===?|!==?|<=?|>=?|<>|\\bnot in\\b|\\bin\\b)\\s*([^\\n&|{;]{1,60})`, "g"))) if (!/^(?:-?[\d_.]+\b|null|None|nil|undefined|["']|(?:[\w$]+(?:\.|::))?(?:MIN|MAX)_)/.test(m[1].trim())) return true;
    if (new RegExp(`[\\w$\\])"']\\s*(?:===?|!==?|<=?|>=?|<>)\\s*(?:\\(?\\w*\\)?\\s*)?${n}`).test(text) && !new RegExp(`(?:^|[^\\w$\\])"'.])[\\d_.]+\\s*(?:<=?|>=?)\\s*${n}`).test(text)) return true;
    if (new RegExp(`(?:valid|check(?!out)|verif|assert|ensure|expect|match|equal|compare|allow|includes|in_array|contains|has|min|max|clamp)\\w*[?!]?\\s*\\([^()\\n]{0,120}${n}`, "i").test(text) && !/^\w+$/.test(x)) return true;
    if (new RegExp(`(?:valid|check(?!out)|verif|assert|ensure|expect|matches|equal|compare|allow|includes|in_array|contains|compareTo|clamp|\\bmin|\\bmax)\\w*[?!]?\\s*\\((?:[^()\\n"']{0,120}[\\s,(])?${n}\\s*[,)]`, "i").test(text)) return true;
    if (new RegExp(`["']${esc(x)}["']\\s*=>\\s*[^\\n]{0,200}(?:\\bin:|Rule::in|exists:)`).test(text)) return true;
  }
  for (const x of names) text = text.split(x).join(" ");
  // (in Java `getTotal()` only reads a field)
  return new RegExp(`expected_?-?(?:total|amount|price|cents)|re_?calc|recompute|(?:calc|compute|fetch|lookup|find${/java|kt/.test(f.lang) ? "" : "|get"})\\w*_?(?:total|price|amount|cost|quote)\\w*\\s*\\(`, "i").test(text);
}

const CHOSEN = /donat|\btips?\b|tip_?amount|gratuity|top_?-?up|\bdeposit|pledge|pay_?-?what|contribut|sponsor|wallet|fund_?rais|gift|custom_?-?amount|buy_?credits|credit_?pack|recharge|refill|payout|withdraw|refund|\bbids?\b|auction|\bside\b|limit_?price|stop_?price|\boffers?\b|negotiat|partial|instal+ment|remaining|outstanding|balance|\bsymbol\b|ticker|expense|salary|budget/i;
const STAFF = /admin|staff|back_?office|superuser|cashier|\bmanager\b|hasRole|hasAuthority|@PreAuthorize|RolesAllowed|employee|\brole\b/i;
/** What a customer owes is typed in by somebody else: the request says whose it is, or it is bought from a supplier. */
const FOR_OTHERS = /(?:body|data|request|req|input|params|payload|dto|form|validated|json|\bin)\w*\)?(?:(?:\.|->)(?:get|input|post|integer|string)\(\s*["']|\.(?:get)?|->|\[["':]\s*)(?:customer|client|patient|buyer)_?id\b|\{[^{}]{0,200}\b(?:customer|client|patient|buyer)Id\b[^{}]{0,200}\}\s*=\s*(?:await\s+)?req|supplier|vendor|purchase_?order/i;
/** The one who sets the amount is the one who is paid: a link or a bill made for somebody else. */
const BILLS = /\b(?:paymentLinks|payment_links|PaymentLink|invoiceItems|invoice_items|InvoiceItem)\s*(?:\(\)\s*)?(?:\.|->|::)\s*create/;
/** A step in front of the handler that works on the price: `validateCartPrices`, `checkTotal`, `priceCart`. */
const PRICED = /(?:check(?!out)|valid|verif|match|enforce|comput|calc|attach|load|apply|resolve)\w{0,20}(?:price|total|amount|cart)|(?:price|total|amount|cart)\w{0,20}(?:check(?!out)|valid|guard|match)/i;
/** A project that takes donations and sells nothing: the amount is the payer's own, whatever the file is called. */
const givesAway = (P) => (P.gives ??= P.paths.some((p) => /donat|charit|fund_?-?rais|crowd_?-?fund|pledge/i.test(p)) && !P.paths.some((p) => /cart|product|shop|booking|orders?\b/i.test(p)));
const forStaff = (f, u) => STAFF.test(f.file) || STAFF.test(f.code.slice(u.at, u.to)) || (f.staff ??= /(?:before_action|before_filter|->middleware\(|use\()[^\n]{0,120}(?:admin|staff|manager)|@PreAuthorize|hasRole/i.test(f.code));

// ------------------------------------------------------------------------------------------------ what is charged

const SERVICE = /stripe|paypal|razorpay|mollie|square(?:up)?|paystack|flutterwave|braintree|mercado_?pago|adyen|checkout\.com|lemon_?squeezy/i;
const CREATES = /(?:PaymentIntents?|payment_?intents?|Charges?|charges?|PaymentLinks?|Sessions?|sessions?|Orders?|orders?|payments?|Payments?|Transactions?|transactions?|preferences?|Checkout|checkout|InvoiceItems?|invoice_?items?|_client|client)\s{0,40}(?:\(\)\s{0,40})?(?:\.|->|::)\s{0,40}(?:create\w*|New|sale|initiali[sz]e\w*|build)\s*[({]|api\.(?:stripe|paystack|razorpay|mollie|flutterwave|mercadopago|sandbox\.paypal|paypal)\b|PaymentIntentParams|SessionCreateParams|PaymentIntentCreateParams/i;
const CHARGED = /(?<![\w$>.])["'`]?(unit_?[aA]mount(?:_decimal)?|UnitAmount|amount|Amount|value|transaction_amount|unit_price)["'`]?\s*(?:=>|:(?![:=])|=(?![=>~]))\s*|\.\s*set(?:Unit)?Amount\s*\(\s*/g;
const OWED = "(?:orders?|bookings?|reservations?|purchases?|rentals?|appointments?|tickets?_?orders?)";

function amounts(add, P, f) {
  const { code, bare, lang } = f;
  const done = new Set();
  const tired = (u) => done.has(u) || (u.asked ?? 0) >= (u.to - u.from > 50_000 ? 2 : 20);
  const say = (id, u, i, hit) => {
    if (tired(u)) return;
    u.asked = (u.asked ?? 0) + 1;
    const text = code.slice(u.at, u.to);
    if (!oneMore(f, "amounts") || CHOSEN.test(text) || CHOSEN.test(f.file) || forStaff(f, u) || weighed(f, text, hit.names)) return;
    // (an order that a shop sends over is the webhook rules' matter)
    if (HOOK.test(`${u.name} ${u.head.slice(-300)}`)) return;
    if (givesAway(P) || BILLS.test(text) || (id === "amount-saved-visitor" && FOR_OTHERS.test(text))) return;
    done.add(u);
    // a function that is handed the whole request, or a step in front of this one, may be what compares it
    const fields = hit.names.map((x) => fieldOf(x)?.field ?? x).filter((x) => /^\$?\w+$/.test(x));
    if (weighed(f, P.reach(f, text, 1), fields) || PRICED.test(routeLines(P, f, u))) return;
    // (in JavaScript the line of the charge, the one logic.mjs names: one hole is said once)
    add(id, place(f.file, f.text, f.lang === "js" ? i : (hit.at ?? i)));
  };
  const at = (i) => around(f, i);
  owed(f, at, (u, i, hit) => {
    if (tired(u)) return;
    const after = code.slice(i, u.to);
    say(/checkout|stripe|paypal|payment|charge|pay_?url|client_?secret|razorpay|mollie/i.test(after) ? "amount-visitor" : "amount-saved-visitor", u, i, hit);
  });
  if (SERVICE.test(f.text)) {
    for (const m of code.matchAll(CHARGED)) {
      const from = m.index + m[0].length;
      const u = at(m.index);
      if (!u || done.has(u) || (bare[m.index] === " " && !/["'`]/.test(m[0]) && /\w/.test(code[m.index]))) continue;
      u.pays ??= SERVICE.test(f.code) && CREATES.test(code.slice(u.from, u.to));
      if (!u.pays) continue;
      const hit = theirs(f, u, code.slice(from, exprEnd(bare, from, 1500)));
      if (hit) say("amount-visitor", u, m.index, hit);
    }
  }
  // paymentIntents.create({ amount, currency }): the key is the name
  if (lang === "js" && SERVICE.test(f.text)) for (const m of code.matchAll(/\.\s*create\w*\s*\(\s*\{([^{}]{0,400})/g)) {
    const k = /(?:^|,)\s*(amount|unit_amount)\s*(?=,|$)/.exec(m[1]);
    const u = k ? at(m.index) : null;
    if (!u || done.has(u) || !CREATES.test(code.slice(Math.max(0, m.index - 80), m.index + m[0].length))) continue;
    const hit = theirs(f, u, k[1]);
    if (hit) say("amount-visitor", u, m.index + m[0].length - m[1].length + k.index + k[0].indexOf(k[1]), hit);
  }
  // handed to a function of the app's own that asks for the payment: payments.checkout(booking, in.Total)
  for (const m of bare.matchAll(/(?<![\w$])([\w$]*(?:[cC]heckout|[cC]harge|[pP]ayment|[pP]ay|[iI]ntent|[oO]rder|[sS]ession|[tT]ransaction)[\w$]*)\s*\(/g)) {
    const u = at(m.index);
    if (!u || done.has(u) || /\b(?:function|def|func|fun)\s+(?:\([^)\n]*\)\s*)?$/.test(bare.slice(Math.max(0, m.index - 80), m.index)) || m.index < u.from) continue;
    for (const [a, b] of listAt(f, m.index + m[0].length - 1)) {
      const arg = code.slice(a, b).replace(/^\s*\w+\s*[=:]\s*/, "");
      const hit = arg.length < 200 ? theirs(f, u, arg) : null;
      if (!hit) continue;
      const to = P.reach(f, `${m[1]}(`, 1);
      if ((SERVICE.test(to) || (CREATES.test(to) && P.written(m[1], lang).some(([p]) => SERVICE.test(P.repo.files.get(p) ?? "")))) && !/expected|SELECT\b|find|query|calc/i.test(to)) say("amount-visitor", u, a + code.slice(a, b).search(/\S/), hit);
      break;
    }
  }
}

/** An amount written down as what somebody owes. */
function owed(f, at, hitAt) {
  const { code, bare, lang } = f;
  let left = 400;
  // INSERT INTO orders (..., total) VALUES (...), with the amount among what is bound to it
  for (const m of code.matchAll(new RegExp(`INSERT\\s+INTO\\s+["\`]?(?:\\w+\\.)?\\w*${OWED}\\w*["\`]?\\s*\\(([^()]{1,800})\\)`, "gi"))) {
    if (left-- < 0) break;
    if (!m[1].split(",").some((x) => isMoney(x.trim().replace(/["`]/g, "")))) continue;
    const u = at(m.index);
    if (!u) continue;
    const near = bare.slice(m.index, Math.min(u.to, m.index + 2500));
    for (const x of near.matchAll(/(?<![\w$.>])(?:int|float|Number|\(int\)|\(float\))?\s*\(?(\$?[A-Za-z_][\w$]*(?:(?:\?\.|\.|->)\w+(?:\(\))?|\[["']\s*["']\])*)/g)) {
      const i = m.index + x.index + x[0].length - x[1].length;
      const e = code.slice(i, i + x[1].length);
      const hit = isMoney(/(\w+)(?:\(\))?["'\]]*$/.exec(e)?.[1] ?? "") ? theirs(f, u, e) : null;
      if (hit) {
        hitAt(u, i, hit);
        break;
      }
    }
  }
  if (lang === "js") return; // (logic.mjs reads what its libraries save)
  const KEY = /(?<![\w$>.])["':]?([A-Za-z_]\w*)["']?\s*(?:=>|:(?![:=])|=(?![=>~]))\s*/g;
  // Order.objects.create(total=...), bookings()->create(['total' => ...]), Order.create!(total: ...), Order(total=...)
  for (const m of bare.matchAll(new RegExp(`\\b\\w*${OWED}\\w*(?:\\(\\))?\\s*(?:(?:\\.|->|::)\\s*(?:objects\\s*\\.\\s*)?(?:query\\(\\)\\s*->\\s*)?(?:create|create!|new|build|insert|insertGetId|forceCreate)\\s*)?\\(`, "gi"))) {
    const u = at(m.index);
    const open = m.index + m[0].length - 1;
    const end = f.pair.get(open);
    if (!u || end === undefined || end - open > 4000 || m.index < u.from) continue;
    if (!/create|new|build|insert/i.test(m[0]) && !(lang === "py" && /^[A-Z]/.test(m[0]))) continue;
    for (const k of code.slice(open + 1, end).matchAll(KEY)) {
      if (!isMoney(k[1])) continue;
      const i = open + 1 + k.index;
      const from = i + k[0].length;
      const hit = theirs(f, u, code.slice(from, exprEnd(bare, from, 800)));
      if (hit) hitAt(u, i, hit);
    }
  }
  // $order->total = $request->total; order.setTotal(req.getTotal()); order.total = data["total"]
  for (const m of bare.matchAll(new RegExp(`(?<![\\w.>])\\$?\\w*${OWED}(?:\\.|->)(?:(\\w+)\\s*=(?![=>~])|set([A-Z]\\w*)\\s*\\()\\s*`, "gi"))) {
    if (!isMoney(m[1] ?? m[2])) continue;
    const u = at(m.index);
    const from = m.index + m[0].length;
    const hit = u ? theirs(f, u, code.slice(from, exprEnd(bare, from, 800))) : null;
    if (hit) hitAt(u, m.index, hit);
  }
}

// ------------------------------------------------------------------------------------------------ what is believed

const EVENT = /["'`](?:checkout\.session\.(?:completed|async_payment_succeeded)|payment_intent\.succeeded|invoice\.(?:paid|payment_succeeded)|charge\.(?:succeeded|refunded|captured|success)|customer\.subscription\.(?:created|updated|deleted)|PAYMENT\.(?:CAPTURE|SALE)\.[A-Z]+|CHECKOUT\.ORDER\.[A-Z]+|BILLING\.SUBSCRIPTION\.[A-Z]+|payment\.captured|order\.paid|subscription\.(?:charged|activated|cancelled)|order_created|subscription_created|transaction\.completed|charge:confirmed)["'`]|payment_status["'\]]*\s*={2,3}\s*["']Completed|EventType(?:CheckoutSessionCompleted|PaymentIntentSucceeded|InvoicePaid|InvoicePaymentSucceeded|ChargeSucceeded|CustomerSubscription\w+)/;
/** Any sign that who sent it is asked. */
const CHECKS = /construct_?event|verify|verif(?:y|ied|ication)|signature|\bhmac|_hmac|hash_equals|compare_digest|secure_?compare|timing_?safe|constant_?time|svix|webhook_?-?secret|signing_?secret|whsec|x-hub|sha256=|ParseEvent|parseEvent|fromRequest/i;
/** A word of their own in the address or a header, or the payment asked again from the service by its number. */
const KNOWS = /current_?user|\breq(?:uest)?\??\.user\b|->user\(\)|\bAuth::|AuthenticationPrincipal|getServerSession|\bsession\??\.user|IsAuthenticated|middleware\(\s*\[?\s*["'][^"'\n]*(?:hook|stripe|paypal)|authorization|bearer|\bsecret|_secret|[a-z]Secret|\btoken\b|_token|[a-z]Token|api_?key|allow_?list|white_?list|allowed_?ips?|remote_?addr|basic_?auth|login_required|require_?(?:auth|user|login|admin|session)|\b(?:is_?)?authenticated?\b|(?:check|verify|valid\w*|auth\w*|require|guard|allow|trust\w*|ensure|assert|from)\w*\s*\([^)\n]*(?:\breq\b|request|headers?\b)/i;
/** The payment is asked again from the service by its number: what was posted is not believed. */
const ASKED = /(?:\.|->|::)retrieve\w*[\s(]|(?:payments?|orders?)\s*(?:\(\))?\s*(?:\.|->)\s*(?:get|fetch)\s*\(|https?:\/\/[\w.-]*(?:paypal|mercadopago|mollie|paystack|razorpay|flutterwave|paddle)\.\w+/i;
/** A step in front of the function that asks who sent it. */
const ASKS = /auth|verif|\bsign(?!_?(?:in|up|out))|signature|hmac|guard|protect|secret|token/i;
/** A place where people set up where messages go out to, which is not one that takes them in. */
const OUTGOING = /\bweb_?hooks?(?:_?(?:Endpoint|Subscription|Config|Target)\w*)?\s*(?:(?:\.|->|::)\s*(?:objects\.)?(?:create|insert|new|build|save)\w*\s*)?\(\s*(?:data\s*[:=]\s*)?[{[]?[^;\n]{0,20}(?:\n[^;\n]{0,80}){0,4}?\b(?:url|target_?url|endpoint)\b/i;
/** Code that stands in front of every request of an app, by its class. */
const IN_FRONT = /OncePerRequestFilter|HandlerInterceptor|implements\s+Filter\b|MiddlewareMixin|BaseHTTPMiddleware|implements\s+NestMiddleware|def\s+__call__\(\s*self,\s*request/;
const NOT_THAT = /stripe_?secret_?key|STRIPE_SECRET\w*|secret_?key|client_?secret|stripe_?api_?key|api_?key\s*=|stripe\.key|authenticity_token|csrf\w{0,20}token|verify_authenticity_token|payment_?method|csrf_exempt|author(?!iz)/gi;
const WRITES = /\.(?:update\w*|save\w*|create\w*|insert\w*|upsert\w*|delete\w*|set|push|add|increment|decrement|destroy|commit|execute\w*|exec\w*|Exec\w*|Save|Create|Update\w*|put|delay|perform_later|dispatch|enqueue|send\w*|run)[!?]?\s*\(|->(?:update\w*|save|create|insert|delete|increment|execute|query|dispatch|set\w*)\s*\(|\bUPDATE\s|\bINSERT\s|::dispatch|jdbc|\bmysqli_query/;
const BODY = {
  js: /(?:\bawait\s+)?(?:req|request|ctx|c\.req|event|context)(?:\.request)?\??\.(?:json\s*\(|body\b|text\s*\(|rawBody\b)|\breadBody\s*(?:<[^()\n]{0,80}>)?\(|\breadRawBody\s*\(/,
  py: /json\.loads\s*\(\s*(?:await\s+)?(?:self\.)?request\.\w+|(?:await\s+)?(?:self\.)?request\.(?:get_json\s*\(|json\b|data\b|body\b)/,
  php: /json_decode\s*\(|file_get_contents\s*\(\s*["']php:\/\/input|\$request->(?:all|input|json|getContent|getParsedBody|getBody|toArray|get)\s*\(|\$_POST\b/,
  rb: /JSON\.parse\s*\(?\s*request\.|request\.(?:body|raw_post)\b|(?<![\w.:])params\b/,
  go: /json\.(?:NewDecoder|Unmarshal)\s*\(|\.(?:BindJSON|ShouldBind\w*|BodyParser|Bind)\s*\(|io(?:util)?\.ReadAll\s*\(/,
  java: /\.(?:readValue|readTree|fromJson|getString|get|path|getType|type)\s*\(/,
};
BODY.kt = BODY.java;
/** The line that turns the bytes into an event, where the reading of them is another one. */
const PARSED = { go: /json\.(?:NewDecoder|Unmarshal)\s*\(/, js: /JSON\.parse\s*\(/, py: /json\.loads\s*\(/, php: /json_decode\s*\(/ };
const HOOK = /web_?-?hooks?|(?:^|[/_"'`-])hooks?(?:[/_"'`-]|$)|\bipn\b|[a-z]Webhook|Webhook/i;
const WEB_ROUTE = /(?:^|\/)app\/(?:.+\/)?route\.[cm]?[jt]sx?$|(?:^|\/)pages\/api\/.+\.[cm]?[jt]sx?$|(?:^|\/)routes\/(?:.+\/)?\+server\.[cm]?[jt]s$|(?:^|\/)server\/(?:api|routes)\/.+\.[cm]?[jt]s$/;

/** Whether a function answers a request of its own: it is given one, or stands where one is. */
function answers(f, u) {
  const { lang } = f;
  if (lang === "js") return /\b(?:req|request|event|ctx|c|context)\b|@Body\(/.test(u.params);
  if (lang === "py") return /\brequest\b|: *Request\b/.test(u.params) || /@\s*[\w.]+\.(?:post|route|api_route)\s*\(/.test(u.head) || /def\s+post\b/.test(u.head);
  if (lang === "php") return /\bRequest\s+\$|\$request\b/.test(u.params) || /\$_POST|php:\/\/input/.test(f.code.slice(u.from, u.to));
  if (lang === "rb") return /controllers\//.test(f.file) || /^\s*post\s/.test(u.head);
  if (lang === "go") return /\*http\.Request|gin\.Context|echo\.Context|fiber\.Ctx/.test(u.params);
  return /@PostMapping|@RequestMapping|@POST\b|@Post\b/.test(u.head) && /@RequestBody|String|Map/.test(u.params);
}

/** The lines of the project that give this function to an address: `post("/hooks", verifyHook, receive)`. */
function routeLines(P, f, u) {
  if (!u.name || u.name.length < 3) return "";
  const verb = /^(?:GET|POST|PUT|PATCH|DELETE|handler)$/.test(u.name);
  const key = `${f.lang} ${u.name} ${verb ? f.file : ""}`;
  P.lines ??= new Map();
  if (P.lines.has(key)) return P.lines.get(key);
  let out = "";
  const re = new RegExp(`^[^\\n]{0,200}(?<![\\w$])${esc(u.name)}(?![\\w$])[^\\n]{0,200}$`, "gm");
  for (const p of P.paths) {
    if ((langOf(p) !== f.lang && !/\.rb$/.test(p)) || (verb && p !== f.file)) continue;
    const t = P.repo.files.get(p) ?? "";
    if (!t.includes(u.name) || t.length > 600_000) continue;
    for (const m of t.matchAll(re)) if (/["'`][^"'`\n]*\/|route|path\(|post|handle/i.test(m[0]) && out.length < 4000) out += `\n${m[0]}${above(t, m.index)}`;
  }
  P.lines.set(key, out);
  return out;
}

/** The lines a line stands in by its indent (`Route::middleware(...)->group(`), with what is asked first beside it. */
function above(text, i) {
  let ind = /^[ \t]*/.exec(text.slice(i, i + 200))[0].length;
  if (!ind) return "";
  let out = "";
  for (const line of text.slice(Math.max(0, i - 3000), i).split("\n").slice(1).reverse()) {
    if (!line.trim()) continue;
    const at = /^[ \t]*/.exec(line)[0].length;
    if (at < ind) {
      ind = at;
      if (/group|middleware|scope|namespace|\brout(?:e|er)\b|\bif\b|\bclass\b|else|unless|case|when|object/i.test(line)) out += `\n${line.slice(0, 200)}`;
    }
    else if (at === ind && /\.[uU]se\(/.test(line)) out += `\n${line.slice(0, 200)}`;
    if (!ind) break;
  }
  return out;
}

/** Whether the file is hung in the app behind a check: `app.use("/hooks", verifySignature, hooksRouter)`. */
function mounted(P, f) {
  if (f.behind !== undefined) return f.behind;
  const parts = f.file.replace(/\.\w+$/, "").split("/");
  const base = /^(?:index|__init__|routes?|router)$/.test(parts.at(-1)) ? (parts.at(-2) ?? "") : parts.at(-1);
  f.behind = false;
  if (base.length < 3 || (f.lang !== "js" && f.lang !== "py")) return false;
  const from = new RegExp(`^[^\\n]{0,200}(?:["'./]${esc(base)}(?:\\.\\w+|/(?:index|routes?|router))?["']|\\bimport\\b[^\\n]{0,100}\\b${esc(base)}\\b|\\.${esc(base)}\\s+import\\b)[^\\n]{0,200}`, "gm");
  for (const p of P.paths) {
    const t = P.repo.files.get(p) ?? "";
    if (p === f.file || langOf(p) !== f.lang || t.length > 600_000 || !t.includes(base) || !/\.use\(|include_router\(|\.register\(/.test(t)) continue;
    const names = new Set();
    for (const m of t.matchAll(from)) if (/\bimport\b|\brequire\(/.test(m[0])) for (const x of m[0].match(/[A-Za-z_$][\w$]{2,}/g) ?? []) if (!/^(?:import|from|const|let|var|require|default|router|routes?|app|src|index)$/.test(x)) names.add(x);
    for (const m of t.matchAll(/(?:\.use|include_router|\.register)\(([^;]{0,300}?)\)\s*(?:;|\n|$)/g)) {
      const words = m[1].match(/[A-Za-z_$][\w$]{2,}/g) ?? [];
      if (words.some((x) => names.has(x)) && ASKS.test(words.filter((x) => !names.has(x)).join(" "))) return (f.behind = true);
    }
  }
  return false;
}

/** Whether the class this one is made from asks who sent it: `class CourierController < Webhooks::BaseController`. */
function parentAsks(P, f, u) {
  const all = [...f.code.slice(0, u.at + 1).matchAll(/\bclass\s+[\w:\\]{1,80}\s*(?:<\s*|\(\s*|\bextends\s+)([\w:.\\]{3,100})/g)];
  const name = all.at(-1)?.[1].split(/::|\.|\\/).at(-1);
  if (!name || name.length < 4) return false;
  const re = new RegExp(`\\bclass\\s+(?:\\w+::){0,4}${esc(name)}\\b`);
  return P.paths.some((p) => {
    const t = P.repo.files.get(p) ?? "";
    return langOf(p) === f.lang && t.includes(name) && t.length < 600_000 && re.test(t) && CHECKS.test(t.replace(NOT_THAT, " "));
  });
}

/** Whether the file or the class asks before this function runs. A check that leaves this one out does not count. */
function askedFirst(f, u, own) {
  const { code } = f;
  if (/@UseGuards|dependencies\s*=/.test(own) && ASKS.test(/(?:@UseGuards|dependencies\s*=)[^\n]{0,160}/.exec(own)[0].replace(NOT_THAT, " ").slice(10))) return true;
  for (const m of code.matchAll(/(?<!skip_)\b(?:before_action|before_filter)\b([^\n]{0,200})|->middleware\(([^;\n]{0,200})|\.use\(([^\n]{0,160})|\b(?:APIRouter|FastAPI)\([^\n]{0,200}\bdependencies\s*=([^\n]{0,160})|\bdecorators\s*=([^\n]{0,160})|@UseGuards\(([^\n]{0,160})(?=\n(?:[ \t]*@\w[^\n]{0,200}\n){0,4}[ \t]*(?:export\s|abstract\s|class\s))/g)) {
    const t = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "").replace(NOT_THAT, " ");
    if (!/auth|verif|sign(?!_?(?:in|up|out))|hook|guard|token/i.test(t)) continue;
    // before_action :authenticate_user!, except: [:webhook]; $this->middleware("auth")->only("index")
    const which = /\b(only|except)\b["']?\s*(?::|=>|\()\s*([^\n]*)/.exec(t);
    if (which && u.name && new RegExp(`\\b${esc(u.name)}\\b`).test(which[2]) !== (which[1] === "only")) continue;
    // router.use("/admin", requireAdmin) is another address
    if (m[3] !== undefined && /^\s*["'`]\/[^"'`]+["'`]/.test(m[3]) && !/^\s*["'`][^"'`]*hook/i.test(m[3])) continue;
    return true;
  }
  return false;
}

/** A file without what its other functions do and without what it imports: checks in front of all of it stand there. */
function beside(f, u, short = true) {
  const cuts = [];
  for (const x of tops(f)) if (x !== u && x.from >= (cuts.at(-1)?.[1] ?? 0)) cuts.push([x.from, x.to]);
  const rest = blanked(f.code, cuts);
  if (!short) return rest;
  return rest.replace(/^[ \t]*(?:import|from|use|require(?:_relative|_once)?|const [^\n=]{1,200}= require)\b[^\n]*/gm, " ").replace(/\bimport\s*\{[^{}]{0,2000}\}\s*from[^\n]*/g, " ").replace(/\b(?:export\s+)?(?:const|function|let|def|func|private|public|protected)\s+[^\n]*/g, " ");
}

function hooks(add, P, f) {
  const { code, bare, lang } = f;
  if (/(?:^|\/)supabase\/functions\//.test(f.file)) return; // (infra.mjs)
  // a script of its own (webhook.php): the whole file is the handler
  const list = tops(f).map((u) => ({ ...u, unit: u }));
  if (lang === "php" && /php:\/\/input|\$_POST/.test(code) && !list.some((u) => /php:\/\/input|\$_POST/.test(code.slice(u.from, u.to)))) list.push({ name: "", at: 0, from: 0, to: code.length, head: "", params: "$request", unit: null });
  for (const u of list) {
    const own = code.slice(u.at, u.to);
    const body = BODY[lang].exec(code.slice(u.from, u.to));
    if ((!body && !/@RequestBody|@Body\(/.test(u.params)) || !answers(f, u)) continue;
    optional(add, f, u, own);
    const paid = EVENT.test(own);
    const hook = HOOK.test(f.file.split("/").slice(-3).join("/")) || HOOK.test(u.name) || HOOK.test(u.head.slice(-300));
    if (!paid && !hook && !/webhook|hook/i.test(f.text)) continue;
    if (CHECKS.test(own.replace(NOT_THAT, " ")) || !oneMore(f, "hooks") || CHECKS.test(beside(f, u.unit).replace(NOT_THAT, " "))) continue;
    const reach = P.reach(f, own, 2);
    const payment = paid || EVENT.test(reach);
    const lines = routeLines(P, f, u);
    if (!payment && !hook && !HOOK.test(lines)) continue;
    if (CHECKS.test(reach.replace(NOT_THAT, " ")) || CHECKS.test(`${lines}\n${P.reach(f, lines, 1)}`.replace(NOT_THAT, " ")) || KNOWS.test(`${own}\n${lines}`.replace(NOT_THAT, " ")) || ASKED.test(`${own}\n${reach}`)) continue;
    // whoever answers for the whole file may ask first: a class made for it, a check in front of every route
    if (/extends\s+\w*(?:Cashier|Webhook)\w*Controller|<\s*\w*Webhook\w*Controller/.test(code)) continue;
    if (askedFirst(f, u, own) || mounted(P, f) || parentAsks(P, f, u)) continue;
    P.front ??= P.paths.some((p) => /\.(?:java|kt|py|ts|js)$/.test(p) && IN_FRONT.test(P.repo.files.get(p) ?? "") && /hook|stripe|paypal/i.test(P.repo.files.get(p)) && /signature|hmac|construct_?event|compare_digest|timing_?safe/i.test(P.repo.files.get(p)));
    if (P.front || (!paid && OUTGOING.test(own))) continue;
    if (!WRITES.test(own) && !WRITES.test(reach)) continue;
    if (!payment && lang === "js" && WEB_ROUTE.test(f.file)) continue; // (web.mjs)
    if (!payment && !/webhook/i.test(`${f.file} ${u.name} ${u.head} ${lines}`)) continue;
    const read = PARSED[lang]?.exec(code.slice(u.from, u.to)) ?? body;
    let i = read ? u.from + read.index : u.at + own.search(/\S/);
    if (lang === "js" && WEB_ROUTE.test(f.file)) i = Math.max(0, bare.search(/\bexport\s+(?:default|async\s+function|function|const)\b/));
    if (code[i] === " " || code[i] === "\n") i += code.slice(i).search(/\S/);
    add(payment ? "payment-event-unsigned" : "partner-event-unsigned", place(f.file, f.text, i));
  }
}

const HEADER = {
  js: /(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]{1,60})?=\s*[^;\n]{0,80}(?:headers?\b|\.get\(|getHeader|header\()[^;\n]{0,80}["'`]?[\w-]*(?:signature|hmac|sig|svix)[\w-]*/gi,
  py: /^[ \t]*(\w+)\s*(?::[^=\n]{1,40})?=\s*[^\n]{0,80}(?:headers|META)\b[^\n]{0,60}(?:signature|hmac|sig\b)/gim,
  php: /(\$\w+)\s*=\s*[^;\n]{0,80}(?:header\(|\$_SERVER|headers->get)[^;\n]{0,60}(?:signature|hmac|sig\b)/gi,
  rb: /^[ \t]*(\w+)\s*=\s*[^\n]{0,60}(?:headers|env)\b[^\n]{0,60}(?:signature|hmac|sig\b)/gim,
  go: /(?<!\w)(\w{1,60})\s*:=\s*[^\n]{0,40}(?:Header\.Get|GetHeader|\.Get)\([^\n]{0,60}(?:signature|hmac|sig\b)/gi,
  java: /(?:String|val|var)\??\s+(\w+)\s*(?::\s*String\??)?\s*=\s*[^;\n]{0,60}getHeader\([^;\n]{0,60}(?:signature|hmac|sig\b)/gi,
};
HEADER.kt = HEADER.java;
const REFUSES = /\b40[0137]\b|unauthori[sz]ed|forbidden|bad_?request|\bthrow\b|\braise\b|\babort\b|\bhalt\b|\bdie\b|\bexit\b|reject|invalid|createError/i;

/** `if (signature && signature !== sign(body)) return 401`: a stranger leaves the header out. */
function optional(add, f, u, own) {
  const { lang } = f;
  const names = [...own.matchAll(HEADER[lang])].map((m) => m[1]);
  if (lang === "java" || lang === "kt") for (const m of u.params.matchAll(/@RequestHeader\([^()]*(?:signature|hmac)[^()]*required\s*=\s*false[^()]*\)\s*(?:final\s+)?(?:String\s+)?(\w+)/gi)) names.push(m[1]);
  if (lang === "py") for (const m of u.params.matchAll(/(\w*(?:signature|hmac)\w*)\s*:[^,=]{1,80}=\s*(?:Header\(\s*(?:default\s*=\s*)?)?None/gi)) names.push(m[1]);
  for (const x of new Set(names)) {
    const n = esc(x);
    const there = `(?:${n}(?:\\s*(?:!==?|is not|\\bne\\b)\\s*(?:null|undefined|None|nil|""|''))?|!!${n}|Boolean\\(${n}\\)|isset\\(${n}\\)|!\\s*empty\\(${n}\\)|${n}\\.present\\?|!${n}\\.(?:isEmpty|isBlank)\\(\\)|(?:null|nil)\\s*!==?\\s*${n}|StringUtils\\.(?:hasText|isNotBlank)\\(${n}\\))`;
    // refused somewhere when it is missing
    if (new RegExp(`!\\s*${n}\\b(?!\\s*\\.(?:isEmpty|isBlank|equals))|\\bnot\\s+${n}\\b|\\bunless\\s+${n}\\b|${n}\\s*(?:===?|\\bis\\b|\\beq\\b)\\s*(?:null|undefined|None|nil|""|'')|(?<!!\\s*)(?:empty|is_null)\\(${n}\\)|!\\s*isset\\(${n}\\)|${n}\\.(?:blank|nil|empty)\\?|(?<!!)${n}\\.(?:isEmpty|isBlank)\\(\\)|(?:null|nil)\\s*===?\\s*${n}|typeof\\s+${n}|len\\(${n}\\)|isBlank\\(${n}\\)`).test(own)) continue;
    const both = new RegExp(`\\bif\\s*\\(?\\s*${there}\\s*(?:&&|\\band\\b)\\s*([^\\n]{0,240})`).exec(own);
    const alone = new RegExp(`\\bif\\s*\\(?\\s*${there}\\s{0,20}\\)?\\s{0,20}(?:\\{|:|\\n|then\\b)`).exec(own);
    if (both) {
      // the refusal is behind both: what is not signed goes on
      const rest = `${both[1]}\n${own.slice(both.index + both[0].length, both.index + both[0].length + 200)}`;
      const [held, then] = blockAt(f, u, own, own.indexOf("{", both.index) + 1, both);
      if (/construct_?event|verif/i.test(held) && believes(f, then)) {
        add("signature-optional", place(f.file, f.text, u.at + both.index));
        return;
      }
      if (!/!==?|(?:^|[\s(])!\s*[\w$(]|\bnot\b|<>|===?\s*false/i.test(both[1]) || !REFUSES.test(rest.slice(0, both[1].length + 200))) continue;
      add("signature-optional", place(f.file, f.text, u.at + both.index));
      return;
    }
    if (!alone) continue;
    const from = alone.index + alone[0].length;
    const [inside, after] = blockAt(f, u, own, from, alone);
    if (/construct_?event|verif/i.test(inside) && believes(f, after)) {
      add("signature-optional", place(f.file, f.text, u.at + alone.index));
      return;
    }
    if (!inside || !CHECKS.test(inside.replace(new RegExp(n, "g"), " ")) || !REFUSES.test(inside) || WRITES.test(inside.replace(/\.update\([^()\n]*\)|\.digest\([^()\n]*\)/g, ""))) continue;
    if (/^\s*(?:\}\s*)?(?:else|elif|elsif)\b/.test(after) || !WRITES.test(after)) continue;
    add("signature-optional", place(f.file, f.text, u.at + alone.index));
    return;
  }
}

/** `else { event = JSON.parse(body) }`: what has no signature is read all the same. */
function believes(f, after) {
  const m = /^\s*(?:\}\s*)?else\s*(?:\{|:)?([\s\S]{0,400})/.exec(after);
  if (!m) return false;
  const inside = /[^\n]*\n?[^\n]*\n?[^\n]*/.exec(m[1].trimStart())[0].split(/\n\s*\}/)[0];
  return /JSON\.parse|json\.loads|construct_from|\.json\(\)|req\w*\.body|json_decode|Unmarshal|readTree/.test(inside) && !REFUSES.test(inside) && !/NODE_ENV|develop|\bdev\b|\btest\b|local|DEBUG/i.test(inside) && WRITES.test(after);
}

/** The lines an `if` holds, and what comes after them. */
function blockAt(f, u, own, from, m) {
  const brace = own.lastIndexOf("{", from);
  if (f.lang !== "py" && f.lang !== "rb") {
    const end = brace >= m.index ? f.pair.get(u.at + brace) : undefined;
    return end === undefined ? ["", ""] : [own.slice(brace + 1, end - u.at), own.slice(end - u.at + 1)];
  }
  const a = own.lastIndexOf("\n", m.index) + 1;
  const ind = /^[ \t]*/.exec(own.slice(a))[0].length;
  let k = own.indexOf("\n", m.index + 1) + 1;
  while (k > 0 && k < own.length) {
    let e = own.indexOf("\n", k);
    if (e < 0) e = own.length;
    const line = own.slice(k, e);
    if (line.trim() && /^[ \t]*/.exec(line)[0].length <= ind) break;
    k = e + 1;
  }
  return [own.slice(m.index, k), own.slice(k).replace(/^\s*end\b/, "")];
}

// ------------------------------------------------------------------------------------------------ what is spent twice

/** Something there is only so much of. */
const POOL = /(?:^|_)(?:balance|credits?|stock|inventory|points|seats|spots|coins|remaining|available|uses_left|tickets_left|quota_left|units_left|in_stock)(?:_|$)/;
const NOT_POOL = /credit_?card|_(?:id|at|on|by|url|type|status|name|limit)$|^is_|^has_|account_balance_type|score/;
const isPool = (x) => {
  const s = snake(x).replace(/^set_/, "");
  return POOL.test(s) && !NOT_POOL.test(s);
};
const LOCKS = /for\s*\(\s*["'`][\w ]*update|FOR\s+(?:NO\s+KEY\s+)?UPDATE|for_?update|lock_?for|shared_?lock|with_?lock|\block!|\.lock\b|\block\s*[(:=]|\.R?Lock\(|Lock_?Mode|PESSIMISTIC|@Lock\b|@Version\b|optimistic|serializable|isolation|advisory|mutex|semaphore|synchronized|redlock|run_?transaction|clause\.Locking|\bversion\b|UPDLOCK|IMMEDIATE|EXCLUSIVE|ConditionExpression|transact_write|\bqueue\b/i;
/** What a screen keeps for itself, or a game on somebody's own machine: nothing two people share. */
const ON_SCREEN = /(?:from|require\()\s*["'](?:zustand|jotai|recoil|mobx|pinia|vuex|vue|react-native|@reduxjs\/toolkit|svelte\/store|react)(?:\/[\w-]+)?["']|^\s*import\s+(?:androidx?\.|javafx\.|pygame|tkinter|curses|textual)/m;
/** Goods are counted by quantity; what is in a basket is too, and that is nobody else's. */
const GOODS = /(?:product|variant|inventory|stock|sku|ticket_?type)\w{0,20}(?:\??\.|->|\[["':])(?:get)?(?:quantity|qty)\b/i;
const SAVES = /\.(?:save\w*|commit|update\w*|persist|merge|flush|put|Save|Updates?|set|patch|findOneAndUpdate|findByIdAndUpdate)[!]?\s*\(|->(?:save|update|flush|persist)\s*\(|\bUPDATE\s/;

function spends(add, P, f) {
  const { code, lang } = f;
  const byStaff = () => (f.byStaff ??= forStaff(f, { at: 0, to: 0 }));
  for (const u of f.page ? [...tops(f), f.page] : tops(f)) {
    const own = u === f.page ? beside(f, null, false) : code.slice(u.at, u.to);
    if (own.length > 40_000 || (f.screen ??= ON_SCREEN.test(f.text) && !/["']use server["']/.test(f.text))) continue;
    const hit = lang === "js" && PAGE.test(f.file) && !/["']use server["']/.test(f.text) ? null : spent(f, u, own);
    if (!hit) {
      const twice = lang === "js" && PAGE.test(f.file) && !/["']use server["']/.test(f.text) ? null : usedTwice(own, u.at);
      if (twice && !LOCKS.test(own) && !byStaff() && oneMore(f, "spends") && !LOCKS.test(P.reach(f, own, 1)) && (lang !== "js" || /\bawait\b|\.then\s*\(/.test(code.slice(u.from, twice.at)))) add("balance-race", place(f.file, f.text, twice.at));
      continue;
    }
    // (how it is locked may stand after the function: `$transaction(async (tx) => {...}, { isolationLevel })`)
    if (LOCKS.test(own) || LOCKS.test(code.slice(u.to, u.to + 200).split(/;|\n\s*\n/)[0]) || byStaff() || !oneMore(f, "spends")) continue;
    const col = esc(hit.col);
    // the database checks it in the same step
    if (new RegExp(`${col}["'\`]?\\s*(?::\\s*\\{\\s*\\$?gte?\\b|__gte?\\b|["'\`]?\\s*,\\s*["'\`]>=?|\\s*>=?\\s*(?:\\$\\d|\\?|:\\w|%s|%\\(|@|\\$\\{))|\\bgte?\\(\\s*[\\w.]*${col}\\b|\\b(?:where|filter|and_)\\([^;{}]{0,300}\\.${col}\\s*>=?|\\bWHERE\\b(?!\\s*[:(])[^"'\`;]{0,300}\\b${col}\\b|\\bwhere\\s*:\\s*\\{[^{}]{0,300}\\b${col}\\b|\\b(?:eq|where)\\w*\\(\\s*[\\w."']*${col}\\b`, "i").test(own)) continue;
    const reach = P.reach(f, own, 1);
    if (LOCKS.test(reach) || new RegExp(`\\bWHERE\\b[^"'\`;]{0,300}\\b${col}\\b\\s*>`, "i").test(reach)) continue;
    // in JavaScript nothing comes between two lines that do not wait
    if (lang === "js" && !/\bawait\b|\.then\s*\(/.test(code.slice(u.from, hit.at))) continue;
    if ((hit.atomic && guardedInSchema(P, hit.col)) || versioned(P, hit.col)) continue;
    // taken off first, looked at next: `if (after.balance < 0) throw` undoes it
    if (hit.atomic && new RegExp(`${col}["'\\]]{0,2}(?:\\(\\))?!?\\s*<\\s*0[^\\n]{0,80}(?:\\n[^\\n]{0,120}){0,2}?(?:throw|raise|rollback|abort)`, "i").test(code.slice(hit.at, u.to))) continue;
    add("balance-race", place(f.file, f.text, hit.at));
  }
}

/** Something that is good for one time, or for so many. */
const ONCE = /^(?:is_)?(?:used|redeemed|claimed)(?:_at|_by(?:_id)?|_on)?$|^(?:times_used|used_?count|uses|use_count|usage_count|redemptions?(?:_count)?|redeemed_count|claims_count|current_uses)$/;
const PRIZE = /coupon|voucher|promo|gift|reward|bonus|referral|discount|redeem|loyalty/i;
const PASSING = /token|reset|\botp|verif|magic|nonce|refresh|session|login|\binvit/i;

/** A coupon that is read, found unused, and marked as used in another step: { col, at }, or null. */
function usedTwice(own, off) {
  if (!PRIZE.test(own) || /P2002|(?<!find)unique|duplicate|on_?conflict|IntegrityError|UniqueViolation|already_?exists/i.test(own)) return null;
  // coupon.used = true, setUsed(true), used: true, 'used_at' => now(), SET used = 1, increment('uses')
  for (const m of own.matchAll(/(?:([\w$]{1,60})(?:\.|->)(\w{1,60})\s*(?:\+?=(?!=)|\+\+)|([\w$]{1,60})\.set([A-Z]\w{1,60})\s*\(|(?<![\w$.>])["']?(\w{1,60})["']?\s*(?:=>|:(?![:=])|=(?![=>~]))|(?:->|\.)increment!?\s*\(\s*["':](\w{1,60}))\s*/g)) {
    const col = m[2] ?? m[4] ?? m[5] ?? m[6];
    if (!ONCE.test(snake(col))) continue;
    const value = own.slice(m.index + m[0].length, m.index + m[0].length + 80);
    if (/^(?:false|null|None|nil|0\b|undefined|z\.|str|int|bool|\{\s*(?:type|gt|lt|equals)\b)/i.test(value)) continue;
    const holder = m[1] ?? m[3];
    if (holder && (PASSING.test(holder) || /^(?:where|filter|this|self)$/.test(holder))) continue;
    // the statement it stands in: whether it asks again as it writes
    const from = Math.max(own.lastIndexOf(";", m.index), own.lastIndexOf("\n\n", m.index), m.index - 500, 0);
    const start = holder ? m.index : from + Math.max(0, own.slice(from, m.index).search(/[\w$.\->()\s]{0,200}?(?:\bupdate|\bUPDATE\b|findOneAndUpdate|findByIdAndUpdate|increment|->update|\.filter\()/));
    let end = own.indexOf(";", m.index);
    const gap = own.indexOf("\n\n", m.index);
    if (gap >= 0 && (end < 0 || gap < end)) end = gap;
    if (end < 0 || end > m.index + 600) end = Math.min(own.length, m.index + 600);
    const words = own.slice(start, end);
    if (!holder && !/update|increment/i.test(words)) continue;
    if (!holder && PASSING.test(words)) continue;
    if (holder && !SAVES.test(own.slice(m.index)) && !/@Transactional/.test(own)) continue;
    const x = "(?:" + esc(col) + "|" + esc(snake(col)) + "|" + esc(snake(col).replace(/_(\w)/g, (_, c) => c.toUpperCase())) + ")";
    const rest = words.slice(0, m.index - start) + " " + words.slice(m.index - start + m[0].length);
    // (the old number plus one is what it is set to, not a question)
    if (!holder && new RegExp("\\b" + x + "\\b", "i").test(rest.replace(new RegExp("(?:[\\w$]+(?:\\.|->)|\\b)" + x + "\\s*\\+\\s*\\d+", "gi"), " ").replace(new RegExp("F\\(\\s*[\"']" + x + "[\"']\\s*\\)", "g"), " "))) continue;
    const before = own.slice(0, start);
    const asked = new RegExp("\\bif\\b[^\\n]{0,160}\\b(?:is_?|get)?" + x + "\\b|\\bunless\\b[^\\n]{0,160}\\b" + x + "\\b|\\b" + x + "[\"'`]?\\s*(?:=>|:|=|,|IS)\\s*(?:false|null|None|nil|0\\b)[\\s\\S]{0,400}\\b(?:if|unless)\\b", "i").test(before);
    if (asked) return { col, at: off + m.index };
  }
  return null;
}

const guardedInSchema = (P, col) => {
  const c = esc(snake(col));
  const re = new RegExp(`CHECK\\s*\\([^)]{0,80}\\b${c}\\b\\s*>|\\b${c}\\s*=\\s*models\\.Positive|check_?constraint[^\\n]{0,160}\\b${c}(?:\\b|__gte)|\\bcheck\\([^\\n]{0,120}\\b${c}\\b[^\\n]{0,20}>|unsigned\\w*\\(\\s*["']${c}["']|\\b${c}\\b[^,\\n]{0,60}\\bUNSIGNED\\b|\\b${c}\\b[^,\\n]{0,120}CHECK\\s*\\(`, "i");
  for (const m of [P.repo.files, P.repo.conf]) for (const [, t] of m) if (t.length < 600_000 && re.test(t)) return true;
  return false;
};

/** Whether the model that holds it counts its changes, so that the second of two writes fails. */
const versioned = (P, col) => {
  P.versioned ??= P.paths.filter((p) => /@Version\b|lock_version|version_id_col|optimisticConcurrency|VersionField|OptimisticLock/.test(P.repo.files.get(p) ?? ""));
  const re = new RegExp(`(?<![A-Za-z])(?:${esc(col)}|${esc(snake(col))})(?![A-Za-z])`);
  return P.versioned.some((p) => re.test(P.repo.files.get(p)));
};

/** A pool that is read, checked and written back: { col, at, atomic }, or null. */
function spent(f, u, own) {
  const { bare } = f;
  const text = own;
  const off = u.at;
  const b = bare.slice(u.at, u.to);
  const checked = (col, i) => {
    const c = `(?<![\\w])(?:get)?${esc(col)}`;
    const t = text.slice(0, i);
    return new RegExp(`${c}["'\\]]{0,2}(?:\\(\\))?!?\\s*(?:\\?\\?\\s*0\\s*\\)?\\s*|\\|\\|\\s*0\\s*\\)?\\s*)?(?:<|>|===?|!==?|\\.compareTo|\\.lt\\(|\\.isLess)(?!\\w*>)|(?:<|>)=?\\s*[\\w$.>\\[\\]"'()-]{0,60}${c}|(?:<|>)=?\\s*[\\w$]+(?:\\.|->|\\?\\.)${c}|\\bmin\\([^\\n]{0,120}${c}|(?:!|\\bnot\\s+|\\bunless\\s+)[\\w$.>\\["']{1,40}${c}|${c}\\.(?:zero|positive|blank)\\?`, "i").test(t);
  };
  // "tag.stock - n", "$card->balance - $n", "card['balance'] - n", "card.getBalance().subtract(n)", "x.credits -= 1"
  for (const m of text.matchAll(/(?:\??\.|->|\[["':])((?:get)?[A-Za-z_]\w*)["']?\]?(?:\(\))?!?\s*(?:-(?![>-])(=?)|\.(?:subtract|minus|Sub)\s*\()/g)) {
    const col = m[1].replace(/^get(?=[A-Z])/, "");
    const holder = /(?:([\w$]+)(?:\(\))?|@)$/.exec(text.slice(Math.max(0, m.index - 60), m.index));
    const goods = /^(?:quantity|qty)$/i.test(col) && GOODS.test(`${holder?.[1] ?? ""}.${col}`);
    if (!(isPool(col) || goods) || b[m.index + m[0].length - 1] === " " && !/\s/.test(text[m.index + m[0].length - 1])) continue;
    if (!checked(col, m.index)) continue;
    const rest = text.slice(m.index + m[0].length);
    // an object that keeps its own number (a class for a lesson, a stream that counts down) shares it only once it is saved
    if (/^(?:self|this|\$this)$/.test(holder?.[1] ?? "") && !/\b(?:self|this)(?:\.|->)save\w*\(|\bsave!|\.commit\(|\.persist\(|repositor|prisma|\bdb\b|\bUPDATE\s/i.test(rest)) continue;
    if (/^(?:remaining|available|points)$/i.test(col) && /rate_?limit|throttl|\b429\b|chunk|\bbytes\b/i.test(text)) continue;
    if (m[2]) {
      if (SAVES.test(rest)) return { col, at: off + m.index };
      continue;
    }
    // what it is written to: the column itself, or a name that is
    const line = text.slice(Math.max(0, m.index - 200), m.index);
    const set = /(?:["':]?([A-Za-z_]\w*)["']?\]?\s*(?:=>|:(?!:)|=(?!=))|\bset([A-Z]\w*)\s*\()\s*(?:\(|(?:Math\.max|max|round|int|Decimal)\(\s*(?:0\s*,\s*)?)?[^\n;,={}]{0,60}$/.exec(line);
    if (!set) continue;
    const to = set[1] ?? set[2];
    const key = snake(to).replace(/^set_/, "");
    if (key === snake(col)) {
      if (SAVES.test(rest) || SAVES.test(line) || /\bset\s*\(|update/i.test(line)) return { col, at: off + m.index };
    } else {
      const n = esc(to);
      const c = `(?:${esc(col)}|${esc(snake(col))})`;
      const w = new RegExp(`\\bSET\\s[^;"'\`]{0,200}\\b${c}["\`]?\\s*=\\s*(?:\\$\\d|\\?|:\\w+|%s|%\\(\\w+\\)s|@\\w+)[\\s\\S]{0,400}?(?<!\\w)\\$?${n}\\b|["']?${c}["']?\\s*(?:=>|:|=)\\s*\\$?${n}\\b|\\b(?:set|update|save)_?\\w*(?:balance|credits?|stock|points)\\w*\\([^()\\n]{0,120}(?<!\\w)\\$?${n}\\b`, "i").exec(rest);
      if (w) return { col, at: off + m.index + m[0].length + w.index };
    }
  }
  // a Rails model reads its own columns by their plain name: update(points: points - cost)
  if (f.lang === "rb") for (const m of text.matchAll(/\bupdate(?:!|_columns?|_attributes?!?)?[ (]\s*(\w{1,40}):\s*(?:self\.)?\1\s*-/g)) if (isPool(m[1]) && checked(m[1], m.index)) return { col: m[1], at: off + m.index };
  // read with SELECT, checked, and set with UPDATE to a number that was worked out or to nothing
  for (const m of text.matchAll(/\bUPDATE\s+["`]?([\w.]+)["`]?\s+SET\s+([^;"'`]{1,300}?)(?:\bWHERE\b([^;"'`]{0,300})|["'`])/gi)) {
    for (const s of m[2].split(",")) {
      const k = /^\s*["`]?(\w+)["`]?\s*=\s*([\s\S]+?)\s*$/.exec(s);
      if (!k || !isPool(k[1]) || new RegExp(`\\b${esc(k[1])}\\b`, "i").test(m[3] ?? "")) continue;
      const before = text.slice(0, m.index);
      const read = new RegExp(`\\bSELECT\\b[^;"'\`]{0,300}\\b${esc(k[1])}\\b[^;"'\`]{0,200}\\bFROM\\s+["\`]?${esc(m[1])}\\b`, "i").exec(before);
      const down = new RegExp(`\\b${esc(k[1])}\\s*-\\s*\\S`, "i").test(k[2]);
      if (down ? checked(k[1], m.index) || (read && /\bif\b/.test(before.slice(read.index))) : read && /\bif\b/.test(before.slice(read.index)) && (/^0(?:\.0+)?$/.test(k[2]) || (/^(?:\$\d|\?|:\w+|%s|%\(\w+\)s|@\w+)$/.test(k[2]) && (/\s-\s|\.subtract\(/.test(before.slice(read.index)) || new RegExp(`\\b${esc(k[1])}\\w*\\s*-\\s*[\\w$]`, "i").test(text.slice(m.index + m[0].length, m.index + m[0].length + 200)))))) return { col: k[1], at: off + m.index, atomic: down };
    }
  }
  // taken off in one step, but whether there is enough was asked before
  for (const m of text.matchAll(/(?:->|\.)decrement[!]?\s*\(\s*["':](\w+)|(?<!\w)(\w{1,60})["']?\s*:\s*\{\s*decrement\s*:|\$inc["']?\s*:\s*\{\s*["']?(\w+)["']?\s*:\s*-|(?<!\w)(\w{1,60})\s*=\s*F\(\s*["']\w+["']\s*\)\s*-/g)) {
    const col = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (isPool(col) && checked(col, m.index)) return { col, at: off + m.index, atomic: true };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ what can be guessed

const HASHES = {
  js: /createHash\s*\(\s*["'`]\w+["'`]\s*\)\s*\.\s*update\s*\(|(?<![\w$.])(?:md5|sha1|sha256|btoa|hash)\s*\(|CryptoJS\.(?:MD5|SHA1|SHA256)\s*\(|Buffer\.from\s*\((?=[^()\n]{0,200}(?:\([^()\n]*\))?[^()\n]{0,60}\)\s*\.toString\(\s*["'`](?:base64|hex))/g,
  py: /hashlib\.(?:md5|sha1|sha256|sha512|new)\s*\(|base64\.(?:urlsafe_)?b64encode\s*\(/g,
  php: /(?<![\w>:$])(?:md5|sha1|crc32|base64_encode|hash)\s*\(/g,
  rb: /Digest::\w+\.hexdigest[ (]|Base64\.(?:urlsafe_|strict_)?encode64[ (]/g,
  go: /\b(?:md5|sha1|sha256|sha512)\.Sum\w*\s*\(|base64\.\w+\.EncodeToString\s*\(/g,
  java: /DigestUtils\.\w+\s*\(|encodeToString\s*\(|nameUUIDFromBytes\s*\(|Hashing\.\w+\(\)\.hash\w+\s*\(|\.digest\s*\(/g,
};
HASHES.kt = HASHES.java;
const CLOCK = {
  js: /(?<![\w$.])Date\.now\(\)\s*\.toString\(|String\(\s*Date\.now\(\)|`\$\{Date\.now\(\)\}/g,
  py: /\bstr\(\s*(?:int\(\s*)?time\.time\(\)/g,
  php: /(?<![\w>:$])uniqid\s*\(\s*\)|(?<![\w>:$])(?:micro)?time\(\)\s*(?=[;,)])/g,
  rb: /Time\.now\.to_[if](?:\.to_s)?/g,
  go: /strconv\.\w+\(\s*time\.Now\(\)\.Unix|fmt\.Sprint\w*\([^()\n]{0,40}time\.Now\(\)\.Unix/g,
  java: /String\.valueOf\(\s*System\.(?:currentTimeMillis|nanoTime)\(\)|Long\.to\w+\(\s*System\.(?:currentTimeMillis|nanoTime)\(\)/g,
};
CLOCK.kt = CLOCK.java;
const TOKENISH = /(?:^|_)(?:token|reset(?:_?(?:key|code|link|hash))?|invite(?:_?(?:key|code|link))?|invitation|session(?:_?(?:id|key))?|sid|magic(?:_?link)?|activation(?:_?(?:key|code))?|verification(?:_?(?:key|code))?|confirm(?:ation)?_?(?:key|code)|api_?key|secret|access_?(?:key|code)|login_?(?:key|code))$/;
const NOT_TOKENISH = /cache|etag|checksum|finger|idempot|avatar|gravatar|csrf|track|dedup|visitor|anon|analytic|sign|unsub|page|next|cursor|device|expir|issued|created|last|start|_at$/;
const PURPOSE = /reset|forgot|invit|sign_?in|log_?in|session|password|magic|verif|activat|api_?key|auth|cookie|share/i;
/** What others know of somebody, or can count to. */
const KNOWN = /^(?:exp|iat|role|expires(?:_at|_in)?|e_?mail(?:_?address)?|id|uid|user_?id|\w+_id|pk|user_?name|username|name|login|phone|mobile|created_?at|updated_?at|time|now|timestamp|date|date_now|ts|micro_?time|millis|to_i|to_f|unix|unix_?nano|unix_?milli|current_?time_?millis|nano_?time|get_?time|uniqid|value_?of|first_?name|last_?name|full_?name|day|epoch_?second|to_?epoch_?milli|iso_?format|to_?iso_?string)$/;
const PLAIN_CALL = /^(?:encode|getbytes|bytes|byte|tostring|to_s|str|string|strval|format|concat|join|valueof|utf_8|standardcharsets|hexdigest|digest|update|b|f|r|int|lower|tolowercase|to_lower_case|downcase|strtolower|tolower|trim|strip|sprintf|fmt|time|date|system|instant|localdatetime|datetime|math|floor|math_floor|json|stringify|dumps|json_encode|buffer|from|new|get|sprint|email|implode|strings|charsets|getinstance|messagedigest|to_byte_array|tobytearray|rfc3339|utc|integer|long|true|false)$/;

/** Whether everything in an expression is known to others, or is the time. */
function known(f, u, expr, deep = 0) {
  if (deep > 3 || expr.length > 400) return false;
  let some = false;
  // texts written there say nothing, what is pasted into them does
  let e = "";
  const t = expr.replace(/\bb?f(["'])((?:(?!\1).){0,200})\1|`([^`]{0,300})`|"((?:[^"\\\n]|\\.){0,300})"/g, (x, q, a, tpl, dbl) => {
    const s = a ?? tpl ?? dbl ?? "";
    const re = tpl !== undefined ? /\$\{([^{}]*)\}/g : a !== undefined ? /\{([^{}:!]*)[^{}]*\}/g : f.lang === "rb" ? /#\{([^{}]*)\}/g : /\{?(\$\w+(?:->\w+|\[["']?\w+["']?\])*)\}?/g;
    if (tpl !== undefined || a !== undefined || f.lang === "rb" || f.lang === "php") for (const m of s.matchAll(re)) e += ` ${m[1]} `;
    return " ";
  }).replace(/(?<!\[)'(?:[^'\\\n]|\\.){0,300}'(?!\])/g, " ").replace(/([{,]\s{0,20})[\w$]{1,60}\s{0,5}:(?!:)/g, "$1 ");
  e = `${t} ${e}`;
  for (const m of e.matchAll(/\$?[A-Za-z_][\w$]*(?:(?:\?\.|\.|->|\?->|::)[A-Za-z_]\w*(?:\(\))?|\[["':]?\w+["']?\]|\(\))*/g)) {
    const path = m[0];
    const segs = path.replace(/\(\)/g, "").split(/\?\.|\.|->|\?->|::|\[["':]?|["']?\]/).filter(Boolean).map(snake);
    if (/secret|salt|pepper|\benv\b|rand|uuid|nonce|token|passw|hash|config|setting|key/i.test(segs.join("."))) return false;
    // from the end: what it is, past what only writes it down
    while (segs.length > 1 && PLAIN_CALL.test(segs.at(-1)) && !KNOWN.test(segs.at(-1))) segs.pop();
    const last = segs.at(-1);
    if (segs.length > 1 ? KNOWN.test(last) : /^(?:time|microtime|uniqid)$/.test(last) && /\(/.test(path + e.slice(m.index + path.length, m.index + path.length + 1))) some = true;
    else if (segs.length === 1) {
      const list = PLAIN_CALL.test(last) ? [] : setTo(f, u, path);
      if (list.length) {
        if (!list.every((d) => !d.key && known(f, u, d.expr, deep + 1))) return false;
        some = true;
      } else if (KNOWN.test(last)) some = true;
      else if (!PLAIN_CALL.test(last)) return false;
    } else if (!segs.every((s) => PLAIN_CALL.test(s))) return false;
  }
  return some;
}

/** The name a value is given at `i`: `token =`, `"token":`, `'reset_token' =>`, or the function that gives it back. */
function namedAt(f, u, i) {
  const line = f.code.slice(Math.max(u.from, f.code.lastIndexOf("\n", i) - 120, i - 260), i);
  const all = [...line.matchAll(/([A-Za-z_][\w$]*)["'\]]*\s*(?::[ \t]*\w+[ \t]*)?(?::=|=>|=(?!=)|:(?!:))\s*[^;=\n]{0,140}$/g)];
  if (all.length) return all.at(-1)[1];
  return /\breturn\b[^;\n]{0,140}$/.test(line) ? u.name : "";
}

function guesses(add, f) {
  const { code, bare, lang } = f;
  if (lang === "js" && CLIENT.test(f.text)) return;
  const seen = (re, fn) => {
    let left = 400;
    for (const m of code.matchAll(re)) {
      if (!left--) return;
      if (/\w/.test(code[m.index]) && bare[m.index] === " ") continue;
      const u = around(f, m.index);
      if (u) fn(m, u);
    }
  };
  const isToken = (u, name) => {
    const s = snake(name).replace(/^(?:generate|create|make|new|build|gen|issue)_/, "");
    if (!TOKENISH.test(s) || NOT_TOKENISH.test(s)) return false;
    // (a database's own session says nothing about signing in)
    const all = `${s} ${u.name} ${f.file} ${(u.words ??= code.slice(u.at, u.to).replace(/\bdb\.session\b|\bsession\.(?:add|commit|query|execute|flush|get|refresh|delete|scalar\w*)\b|\b(?:Async)?Session(?:Local)?\b/g, " "))}`;
    // the number of a chat, a run or a booking lets nobody in
    if (/(?:^|_)(?:session(?:_?(?:id|key))?|sid)$/.test(s) && (!/log_?in|sign_?in|password|set_?cookie|authenticat/i.test(all) || /\bchat|conversation|train|workout|game|track|analytic/i.test(all))) return false;
    if (/^confirm/.test(s) && (/book|order|reserv|appoint|payment/i.test(all) || !/e_?mail|account|sign_?up|regist/i.test(all))) return false;
    return PURPOSE.test(all);
  };
  /** Sealed or signed before it goes out: what is in it may be known. */
  const sealed = (u) => (u.sealed ??= /hmac|\bsign\w*\((?<!sign_?(?:in|up|out)\w*\()|createSign|encrypt|cipher|\bjw[ste]\b|\bseal/i.test(code.slice(u.from, u.to)));
  seen(HASHES[lang], (m, u) => {
    const open = m.index + m[0].length - 1;
    const end = f.pair.get(open) ?? code.indexOf("\n", open);
    if (end < 0 || end - open > 500) return;
    let arg = code.slice(open + 1, end);
    if (/(?<![\w$.])hash\s*\($/.test(m[0])) arg = lang === "php" ? arg.replace(/^\s*["'][\w-]+["']\s*,/, "") : arg;
    if (lang === "py") arg = arg.replace(/^\s*["'](?:md5|sha\d+)["']\s*,/, "");
    const name = namedAt(f, u, m.index);
    if (!name || !isToken(u, name) || sealed(u) || !known(f, u, arg)) return;
    add("token-from-known", place(f.file, f.text, m.index));
  });
  seen(CLOCK[lang], (m, u) => {
    const name = namedAt(f, u, m.index);
    const line = code.slice(m.index, exprEnd(bare, m.index, 300));
    // (`reset` by itself is when a limit starts over)
    if (name && !/^(?:reset|invitation|session|secret)$/.test(snake(name)) && isToken(u, name) && !/rand|uuid|secret|nonce|bytes|hash|hmac/i.test(line)) add("token-from-known", place(f.file, f.text, m.index));
  });
  if (lang === "js") seen(/\bMath\.random\s*\(\s*\)/g, (m, u) => {
    const a = code.lastIndexOf("\n", m.index) + 1;
    const line = code.slice(Math.max(a, m.index - 300), m.index);
    const inner = within(f, m.index);
    const named = /([\w$]+)\s*(?::\s*string\s*)?(?:\+?=(?!=)|:)\s*[^;=\n]{0,200}$/.exec(line)?.[1] ?? "";
    const MAKER = /^(?:generate|create|make|gen|new|random|get|build)_?\w*?(?:token|otp|pass_?code|password|secret|api_?key|session_?id|(?:reset|verification|verify|login|auth|access|invite|security|two_?factor|mfa|sms|email)_?code)$/;
    const text = `${u.name} ${inner.name} ${f.file} ${code.slice(u.at, u.to)}`;
    const isCode = /^(?:otp|pin|code|otp_?code|pass_?code|(?:reset|verification|verify|login|auth|access|invite|security|sms|email)_?code)$/.test(snake(named)) && /verif|\botp\b|reset|log_?in|sign_?in|2fa|two_?factor|password/i.test(text) && !/coupon|order_?(?:code|number|id)|room|promo|voucher|status|color/i.test(`${named} ${inner.name}`);
    const maker = [inner.name, u.name].some((x) => MAKER.test(snake(x)) && !/mock|fake|sample|demo/i.test(x));
    // (web.mjs names `token = ... Math.random()` on one line)
    if (/(?:token|secret|password|otp|api_?key|reset_?code|verification_?code|invite_?code)\w*\s*[:=]\s*[^;\n]*$/i.test(line)) return;
    if ((maker || isCode || (TOKENISH.test(snake(named)) && isToken(u, named) && (!/session|sid$/.test(snake(named)) || (/log_?in|sign_?in|password|set_?cookie/i.test(text) && !/track|analytic|visitor|anon|temp|guest|chat|demo|stor(?:age|e)/i.test(text))))) && !/setTimeout|delay|jitter|sleep/i.test(line)) add("code-random-maker", place(f.file, f.text, m.index));
  });
}

// ------------------------------------------------------------------------------------------------ settings with a spare

/** Settings the app signs, seals or lets people in with. */
const SECRET = /(?:^|_)(?:jwt|session|cookie|auth|token|signing|sign|csrf|hmac|webhook|cron|app|internal|access|refresh|master|encryption|encrypt|nextauth|secret|hash|link|portal|api|admin|state|oauth_state|crypto|cipher|django|flask|rails)_?(?:\w+_)?(?:secret(?:_?key(?:_?base)?)?|signing_?key|encryption_?key|private_?key|sign_?key|password|passphrase|pepper|hmac_?key)$|^(?:secret(?:_?key(?:_?base)?)?|encryption_?key|signing_?key|jwt_?key|hmac_?key|auth_?key|token_?key|jwt_?secret\w*|crypt_?key|cookie_?key|session_?key|fernet_?key)$/;
const NOT_SECRET = /public|_url$|_id$|header|_name$|expir|_ttl|algorithm|issuer|path|file|client_secret|minutes|hours|days|length|cookie_name|prefix|reset_password|_field/;
const DEV_FILE = /(?:^|[/_.-])(?:local|dev|develop(?:ment)?|test(?:ing|s)?|ci|example|sample|demo|mock)(?:[/_.-]|$)/i;
const LIVE = /^(?:sk_live_|rk_live_|whsec_|sk-|AKIA|SG\.|xox[bp]-|ghp_|EAA)/;
const STR = `(["'\`])([^"'\`\\n]{3,200})`;

const SPARES = {
  js: [
    // env("JWT_SECRET", "x"), config.get<string>("JWT_SECRET", "x"), getEnv("JWT_SECRET") || "x", str({ default: "x" })
    new RegExp(String.raw`(?:\b(?:get|read|opt(?:ional)?|load|fetch)?_?[eE]nv\w*|\b\w*[cC]onfig\w*\.get(?:OrThrow)?)\s*(?:<\w+>)?\(\s*["'\`]([\w.]+)["'\`]\s*(?:,\s*|\)\s*(?:\|\||\?\?)\s*)${STR}\2`, "g"),
    new RegExp(String.raw`(?<![\w$])([A-Z][A-Z0-9_]{3,40})\s*:\s*(?:envalid\.)?str\(\s*\{[^{}]{0,120}?\bdefault\s*:\s*${STR}\2`, "g"),
    new RegExp(String.raw`(?<![\w$])(\w{4,40})\s*:\s*z\s*\.\s*string\(\)[^\n;]{0,120}?\.default\(\s*${STR}\2`, "g"),
  ],
  py: [
    new RegExp(String.raw`(?:environ\.get|getenv|\bconfig|\benv(?:\.str)?|\bget_?env\w*|\bget_secret|environ\.setdefault)\s*\(\s*["']([\w.]+)["']\s*,\s*(?:cast\s*=\s*\w+\s*,\s*)?(?:default\s*=\s*)?${STR}\2`, "g"),
    new RegExp(String.raw`(?:environ\.get|getenv)\s*\(\s*["']([\w.]+)["']\s*\)\s*or\s*${STR}\2`, "g"),
  ],
  php: [new RegExp(String.raw`(?<![\w>])(?:env|getenv|config)\s*\(\s*["']([\w.]+)["']\s*(?:,\s*|\)\s*(?:\?:|\?\?|\|\|)\s*)${STR}\2`, "g"), new RegExp(String.raw`\$_(?:ENV|SERVER)\s*\[\s*["'](\w+)["']\s*\]\s*(?:\?\?|\?:)\s*${STR}\2`, "g")],
  rb: [
    new RegExp(String.raw`ENV\.fetch\s*\(\s*["'](\w+)["']\s*(?:,\s*|\)\s*\{\s*)${STR}\2`, "g"),
    new RegExp(String.raw`ENV\s*\[\s*["'](\w+)["']\s*\](?:\.presence)?\s*(?:\|\||or)\s*${STR}\2`, "g"),
  ],
  go: [
    // getenv("JWT_SECRET", "x"), envOr("JWT_SECRET", "x"), viper.SetDefault("jwt.secret", "x"), JWTSecret string `env:"JWT_SECRET" envDefault:"x"`
    new RegExp(String.raw`\b(?:\w*[eE]nv\w*|\w*\.?[gG]et\w*(?:Default|Or)\w*|viper\.SetDefault)\s*\(\s*["'\`]([\w.]+)["'\`]\s*,\s*${STR}\2`, "g"),
    /\benv:"(\w+)[^"\n]{0,40}"\s+(?:envDefault|default):(")([^"\n]{3,200})/g,
  ],
  java: [
    new RegExp(String.raw`getOrDefault\s*\(\s*["']([\w.]+)["']\s*,\s*${STR}\2`, "g"),
    new RegExp(String.raw`getenv\s*\(\s*["'](\w+)["']\s*\)\s*(?:\)\s*\.\s*orElse\s*\(|\?:)\s*${STR}\2`, "g"),
    new RegExp(String.raw`getProperty\s*\(\s*["']([\w.]+)["']\s*,\s*${STR}\2`, "g"),
    /@Value\s*\(\s*(?:value\s*=\s*)?"\\?\$\{([\w.-]+)(:)([^}"\n]{3,200})\}/g,
  ],
};
SPARES.kt = SPARES.java;

/** Whether a line only counts while the app is being made: `if DEBUG:`, `class DevelopmentConfig`, `isProd ? a : b`. */
function forDev(text, i) {
  const a = text.lastIndexOf("\n", i) + 1;
  const line = text.slice(a, Math.min(text.length, a + 400)).split("\n", 1)[0];
  if (/prod\w*["')\s]*\?[^\n]*:|\b(?:is_?dev\w*|DEBUG|develop\w*)["')\s]*(?:\?|&&|\bif\b)|\bif\s+(?:settings\.)?(?:DEBUG|is_?dev\w*)\b/i.test(line)) return true;
  return above(text, a).split("\n").some((l) => /^\s*(?:\}\s*)?(?:if|else if|elif|elsif|unless|class|case|when|object)\b/.test(l) && /(?<!\bnot\s)(?<!!\s?)(?:\bDEBUG\b|\bis_?dev|[dD]evelop|\b[dD]ev(?![a-z])|Dev(?:Config|Settings)|Test(?:ing)?(?:Config|Settings)?\b|\btest(?:ing)?\b|\bLocal|\blocal\b)|(?:!=+|\bnot\b|!\s*|<>)\s*["'(\w.]{0,30}prod/i.test(l));
}

/** The most of these places that are looked into in one file: no settings file has more. */
const MAX_SPARES = 60;

function settings(add, P) {
  const { files, conf } = P.repo;
  const asked = new Map();
  let last = "";
  let many = 0;
  const put = (file, text, i, name, value, where) => {
    many = file === last ? many + 1 : 0;
    last = file;
    if (many > MAX_SPARES) return;
    const s = snake(name.replaceAll(".", "_"));
    const live = LIVE.test(value);
    if (!live && (!SECRET.test(s) || NOT_SECRET.test(s))) return;
    if (/^(?:https?:|\/|\.\/|arn:|<|\$\{|%|\{\{)/.test(value) || /^\s*$/.test(value) || /\.(?:pem|key|json|txt|ya?ml)$/.test(value) || /publishable|^pk_/i.test(`${s} ${value}`)) return;
    // where to find it, or what to say when it is not there
    if (/^(?:#\{|classpath:|file:|vault:|ENC\(|op:\/\/)/.test(value) || (/\s/.test(value) && /\b(?:missing|required|must|before|not (?:set|found|defined|configured))\b/i.test(value))) return;
    if (forDev(text, i) || atHome(name, value, file)) return;
    // the name of another setting, a header or a column
    if (!live && (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value) || value === name || /^x-/i.test(value))) return;
    if (/\b(?:NODE_ENV|APP_ENV|RAILS_ENV|GO_ENV|ENVIRONMENT|environment|is_?prod\w*|production|IS_PROD|profile)\b/i.test(where) && /\bthrow\b|\braise\b|exit\b|panic|abort|log\.Fatal|\brequire\(|\bcheck\(|Error\(|Exception/.test(where)) return;
    const k = `${name}\n${value}`;
    if (!asked.has(k)) asked.set(k, refused(value, name));
    if (asked.get(k)) return;
    add("setting-spare", hide(place(file, text, i), value));
  };
  /** Whether the settings for production ask for it without a spare: settings/production.py, application-prod.yml. */
  const atHome = (name, value, file) => {
    const x = name.split(".").at(-1);
    for (const m of [files, conf]) for (const [p, t] of m) if (p !== file && /(?:^|[/_.-])prod(?:uction)?(?:[/_.-]|$)/i.test(p) && !/compose|\.github|docker|(?:^|\/)\.env/i.test(p) && t.includes(x) && !t.includes(value)) return true;
    return false;
  };
  /** Whether the app looks for this very value, or for a short one, and stops. */
  const refused = (value, name) => {
    let n = 0;
    for (const [, t] of files) {
      if (!t.includes(value)) continue;
      for (let i = t.indexOf(value); i >= 0 && n < 50; i = t.indexOf(value, i + value.length)) {
        const line = t.slice(t.lastIndexOf("\n", i) + 1, i);
        if (/[=!]=|\bin\b|\bif\b|equals|includes|startsWith|unless|contains/i.test(line) && !/=\s*["'`]$/.test(line.replace(/[=!]==?/g, ""))) return true;
        n++;
      }
    }
    const x = esc(name.split(".").at(-1));
    return P.paths.some((p) => {
      const t = files.get(p) ?? "";
      return t.includes(name.split(".").at(-1)) && t.length < 600_000 && new RegExp(`(?:\\bif\\b|\\bunless\\b|\\bassert\\b|validator\\()[^\\n]{0,80}\\b${x}\\b[^\\n]{0,120}(?:==|\\)\\s*<|\\bin\\b|len|startswith|\\.length|startsWith|["'])[^\\n]{0,120}(?:\\n[^\\n]{0,200}){0,3}(?:raise|throw|exit|panic|abort|Fatal)`, "i").test(t);
    });
  };
  for (const p of P.paths) {
    const text = files.get(p) ?? "";
    if (DEV_FILE.test(p) || !/secret|_key|Key|password|passphrase|pepper/i.test(text) || !/env|config|getProperty|@Value|Settings|viper|default/i.test(text)) continue;
    // (most files that say "secret" have no such line: they are not taken apart)
    const lang = langOf(p);
    if (!SPARES[lang].some((re) => text.search(re) >= 0) && !(lang === "py" && /\bBaseSettings\b/.test(text)) && !(lang === "go" && /==\s*(?:""|0)\s*\{/.test(text))) continue;
    const f = P.open(p);
    if (!f) continue;
    for (const re of SPARES[lang]) for (const m of f.code.matchAll(re)) if (!/^[\w.]*(?:must|require|or_?throw|assert|set_?env|bind_?env)\w*\s*[<(]/i.test(m[0]) && !(f.bare[m.index] === " " && /\w/.test(f.code[m.index]) && f.lang !== "go")) put(p, text, m.index + m[0].search(/\S/), m[1], m[3], f.code);
    // class Settings(BaseSettings): token_secret: str = "...", or Field(default="...")
    if (f.lang === "py" && /\bBaseSettings\b/.test(text)) {
      for (const c of f.bare.matchAll(/^class\s+\w+\s*\([^()\n]*(?:BaseSettings|Settings)\s*\)\s*:[^\n]*$/gm)) {
        let end = f.bare.slice(c.index + c[0].length).search(/\n(?=[^\s#)])/);
        end = end < 0 ? f.bare.length : c.index + c[0].length + end;
        for (const m of f.code.slice(c.index, end).matchAll(/^[ \t]+(\w{4,40})[ \t]*:[ \t]*(?:str|SecretStr|Optional\[str\]|str[ \t]*\|[ \t]*None)[ \t]*=[ \t]*(?:SecretStr\(\s*)?(?:Field\(\s*(?:default\s*=\s*)?)?(["'])([^"'\n]{3,200})\2/gm)) put(p, text, c.index + m.index + m[0].search(/\S/), m[1], m[3], f.code);
      }
    }
    // if secret == "" { secret = "dev-secret" }
    if (f.lang === "go") for (const m of f.code.matchAll(/\bif\s+(?:len\()?(\w+)\)?\s*==\s*(?:""|0)\s*\{\s*(\w+)\s*=\s*(?:\[\]byte\(\s*)?["`]([^"`\n]{3,200})["`]/g)) if (m[1] === m[2]) put(p, text, m.index + m[0].lastIndexOf(m[2]), m[1], m[3], f.code);
  }
  // application.yml: secret: ${JWT_SECRET:change-me}
  for (const [p, text] of conf) {
    if (!/(?:^|\/)(?:application|bootstrap)(?:-(\w+))?\.ya?ml$/.test(p) || DEV_FILE.test(p) || text.length > 300_000) continue;
    for (const m of text.matchAll(/^[ \t]*([\w.-]+)[ \t]*:[ \t]*["']?\$\{([\w.-]+):([^}\n"']{3,200})\}/gm)) if (!/^[ \t]*#/.test(m[0])) put(p, text, m.index + m[0].search(/\S/), SECRET.test(snake(m[2].replaceAll(".", "_"))) ? m[2] : `${m[2].replace(/[^A-Za-z0-9]+/g, "_")}_${m[1]}`, m[3], "");
  }
}

/** The place without the value itself: a report may be shown to others. */
const hide = (p, value) => ({ ...p, text: p.text.split(value).join("[redacted]") });

// ------------------------------------------------------------------------------------------------ all of it

const WORDS = {
  amounts: /amount|price|total|cost/i,
  buys: /stripe|paypal|razorpay|mollie|square|paystack|flutterwave|braintree|mercado|adyen|checkout|payment|order|booking|reservation|purchase|rental|appointment/i,
  pool: /balance|credits?|stock|inventory|points|seats|spots|coins|remaining|available|_left|quantity|qty/i,
  hooks: /webhook|hook|payment_status|checkout\.session|payment_intent|invoice\.pa|charge\.|PAYMENT\.|order_created|payment\.captured|\bipn\b/i,
  made: /token|reset|invite|session|otp|code|api_?key|secret/i,
  makes: /md5|sha1|sha256|sha512|hash|Digest|base64|btoa|Math\.random|Date\.now|time\(\)|uniqid|nameUUID|Time\.now|currentTimeMillis|nanoTime|UnixNano|encodeToString/i,
};

/** Every hole of these kinds in the source files: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const P = project(repo);
  for (const p of P.paths) {
    const text = repo.files.get(p) ?? "";
    const buys = WORDS.amounts.test(text) && WORDS.buys.test(text);
    const hook = WORDS.hooks.test(text) || /hook|\bipn\b/i.test(p);
    const pool = (WORDS.pool.test(text) && /-=|\s-\s|decrement|subtract|\bUPDATE\b|\$inc|\.minus\(/i.test(text)) || (PRIZE.test(text) && /used|uses|redeemed|claimed|usage_count|redemptions/i.test(text));
    const makes = WORDS.made.test(text) && WORDS.makes.test(text);
    if (!buys && !hook && !pool && !makes) continue;
    if (langOf(p) === "js" && CLIENT.test(text)) continue;
    const f = P.open(p);
    if (!f) continue;
    if (buys && !(PAGE.test(p) && !/["']use server["']/.test(text))) amounts(add, P, f);
    if (hook) hooks(add, P, f);
    if (pool) spends(add, P, f);
    if (makes) guesses(add, f);
  }
  settings(add, P);
  return found;
}
