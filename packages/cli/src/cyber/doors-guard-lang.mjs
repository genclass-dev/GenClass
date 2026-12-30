// For the ways in (doors.mjs): what a check in front of a route does to a stranger, in Python and Go. Followed the same
// way and with the same three answers as in JavaScript (doors-guard.mjs).

import {
  ABOUT, ANY, asksMay, CHECKS_WHO, either, equals, ERR, examples, fitsOn, Flow, following, FREE, graver, HIS_WORD,
  joins, leastOf, Lost, NEXT, NO_GUARD, NO_ONE, NO_SEARCH, NONE, NOTHING, personal, plainRe, plus, REQ, RES, SAYS_ID,
  SIGN_IN_WORDS, THING, truth, val, WAY, ws,
} from "./doors-guard.mjs";
import { argsIn, asShown, blockEnd, DEPENDS, fileOf, GUARD, importsIn, IN_SESSION, lookup, member, ONLY_NOTES, segOf, shown, turnsAway, unit } from "./doors-words.mjs";

// ------------------------------------------------------------------------------------------------ a stranger at a guard, in Python and Go

/**
 * A middleware, a dependency or a decorator in Python or Go is followed the same way, with the values of above and less
 * knowledge: a condition is yes, no or not known, and where it is not known both ways are gone. A text this reader does
 * not know is left to its words (Lost). More values: `own` (a function: `fn`, or a literal), `kind` (a class), `inst`,
 * `dict`, `tuple`, `conf` (a setting), `lib` (a library's, by its name), `scheme` (FastAPI's reader of a header).
 * What holds on one way on is { vars, props, on, cut }: `on` says whether the request was passed on (null: on one of two
 * ways), `cut` whether gin was told to go no further. For a handler (`handlerAsks`) also `no`: the answer that turned the
 * request away ({ code, who, maybe, sent }), `who`: this way was taken because nobody is signed in, `maybe`: it may have
 * been, `known`: whoever is not known was turned away before it, `sent`: a password or a code the visitor sent was tried.
 */
// (written out: this file may load before doors-guard.mjs, which needs it too)
const NIL = { k: "val", v: null, way: false };
/** `request.user` of a stranger in Django and flask-login: somebody without a name, and true like any other object. */
const USER = { k: "blank", there: true };
/**
 * What a visitor wrote into a header or a cookie, whatever it is, for the second time a guard is followed (`c.made`):
 * it is there, it is not the app's own key, and nobody is found for it. Whoever comes through with it comes in with
 * anything. `bad`: a token whose signature was looked at. `says`: it only tells who somebody is (`x-user-id`), and the
 * id of somebody else does as well.
 */
const made = (name, bad = false) => ({ k: "free", made: true, there: true, name: String(name ?? ""), bad, says: !bad && SAYS_ID.test(name ?? "") });
/** What a header or a cookie of that name holds the second time. */
const sentAs = (name, c) => told(made(name), c);
const told = (v, c) => ((c.word ||= !!v.says), v);
/** What is said of a guard that asks for a key or a session's cookie, and takes any. */
const onlyThere = (c) => (c.word ? HIS_WORD : "it only looks whether a cookie or token is there");
/** A header whose value only the right person knows; and what a scheme is called, which everybody does. */
const isKey = (name) => /key|tok|secret|pass|auth|sign|sess|sid|jwt|cred/i.test(name ?? "") && !/(?:user|roles?|e?mail|groups?|name)$/i.test(name);
const SCHEME = /^(?:bearer|basic|token|api-?key|jwt|digest)\s*$/i;
/** What the app keeps for something the visitor may write (`SECRETS[x_shop]`): it is there, and it is the app's own. */
const KEPT = { k: "free", made: true, there: true, name: "", bad: false, kept: true };
/** Whether everybody can write what stands there: a role, a shop, a region (`X-Role`), and no key and no code (`X-Access-Code`). */
const openly = (v) => !!v.name && v.name !== "number" && !isKey(v.name) && !/hmac|hash|digest|(?:^|[-_])sig(?:$|[-_])|pin$|otp$|nonce|cert/i.test(v.name) && (!/code$/i.test(v.name) || /(?:country|region|lang\w{0,6}|currency|zip|post\w{0,4}|area|status|error|locale|shop|store)[-_]?code$/i.test(v.name));
/** Whether a text names something only the app knows: `settings.API_KEY`, and not `TOKEN_PREFIX`, `KEY_HEADER` or `APP_NAME`. */
const saysSecret = (text) => /key|secret|tok|passw|cred|hash|hmac|signature|digest/i.test(text) && !/prefix|scheme|type|kind|start|begin|lead|header|(?<!pass)word|(?<!user)name|realm/i.test(text);
/**
 * What a visitor wrote, held against something else: a word of the code's own they can write too, unless it is a key.
 * `text`: how the other side is written.
 */
function madeIs(v, other, text = "") {
  if (v.made && other.made) {
    // (`SECRETS[x_shop] != x_api_key`: what the app keeps for that shop, against a key. `OWNERS[x_shop] != x_user`: against a word)
    const sent = v.kept ? other : v;
    return !!v.kept !== !!other.kept && isKey(sent.name) ? { ...val(false), held: sent } : FREE;
  }
  const [mine, o] = v.made ? [v, other] : [other, v];
  const known = o.k === "val" && (typeof o.v === "number" || (typeof o.v === "string" && o.v !== ""));
  if (known && (SCHEME.test(o.v) || !isKey(mine.name))) return FREE;
  // (`x_role != settings.STAFF_ROLE`: everybody can say who they are)
  if (o.k === "conf" && (mine.kept || openly(mine)) && !saysSecret(`${text} ${o.said ?? ""}`)) return FREE;
  // (`held`: in `filter(User.token == token)` the comparison is what is looked for)
  return { ...val(false), held: mine };
}
/**
 * What `hmac.new(KEY, what, sha256)` makes: it is always there, and only who has the key can write it. That counts where
 * it is held against what was sent, a signature. Anywhere else it is as good as what it was made of (`mac`): a look-up
 * by the HMAC of an API key is one by that key, and a look-up by the HMAC of an e-mail finds whoever is named.
 */
const digestOf = (mac) => ({ k: "conf", name: "hmac", said: "hmac", there: true, mac });
/** The digest of `what`; one made with a key that was sent, anybody can write. */
const digestMade = (key, what, s, c) => (key.k === "free" && !key.kept ? key : digestOf((c.made && what.map((v) => madeIn(v, s, c)).find(Boolean)) || byWords("hmac.new", what, c)));
/** What stands for such a digest beside `other`, or as something that a call is given (no `other`). */
const madeFrom = (v, other = null) => (!v.mac || (other && ((other.made && !other.kept) || other.sent || /^(?:none|free)$/.test(other.k) || (other.k === "val" && !other.v))) ? v : v.mac);
/** A field of what was sent goes by its own name: `json.loads(cookie)["uid"]` is no key, whatever the cookie is called. */
const pieceOf = (v, key) => (key?.k === "val" && typeof key.v === "string" && !v.bad ? { ...v, name: key.v, says: A_NAME(key.v) } : v);
/** `claims["sub"]`, `row.user_id`: what was sent, or what was found with it, says who it is. */
const A_NAME = (name) => SAYS_ID.test(name) || /^_?(?:id|ID|sub)$/.test(name);
/**
 * What was sent holds something: `h.startswith("Bearer ")` is how everybody writes it, `h.endswith(os.environ["API_KEY"])`
 * only who has the key. `text`: how the other thing is written; a setting whose name says nothing of a key is no check.
 */
function heldTo(other, text, c) {
  if (!other || (other.made && !other.kept) || other.k === "free" || other.k === "way" || other.way) return FREE;
  if (other.k === "list") return other.items.length && !other.open && other.items.every((i) => truth(heldTo(i, text, c)) === false) ? val(false) : FREE;
  if (other.k === "none") return FREE;
  // (`API_KEY = "c9f1d0a87be2"` in the code is a key all the same, `TOKEN_START = "pear_"` is none)
  if (other.k === "val") return typeof other.v === "string" && other.v.length >= 12 && !/[-_.:=\s]$/.test(other.v) && saysSecret(text.replace(/(["'`])[^"'`\n]{0,400}\1/g, "")) ? val(false) : FREE;
  if (saysSecret(`${text} ${other.said ?? ""}`.replace(/["'`](?:bearer|basic|token|api-?key|jwt|digest)\s*["'`]/gi, ""))) return val(false);
  if (!other.made) c.handed ??= `what was sent is held against ${shortOf(text)}, which may be no secret`;
  return FREE;
}
/** What something is held against, for the reason. The name of a setting stays (`os.environ["APP_NAME"]`), any other text goes: it may be a key (`os.environ.get("APP_NAME", "c9f1...")`). */
const shortOf = (text) => {
  let first = true;
  const plain = text.trim().replace(/\s+/g, " ").slice(0, 600).replace(/(["'`])((?:(?!\1)[^\\]|\\.){0,600})(?:\1|$)/g, (all, q, inside, at, whole) => {
    const name = first && /^[A-Za-z][A-Za-z_]{0,40}$/.test(inside) && all.length > inside.length + 1 && /(?:environ|getenv|env|settings|config|conf)(?:\s*\.\s*get)?\s*[[(]\s*$/i.test(whole.slice(0, at));
    first = false;
    return name ? all : `${q}...${q}`;
  });
  return plain.length > 60 ? `${plain.slice(0, 60)}...` : plain;
};
const copied = (s) => ({ ...s, vars: new Map(s.vars), props: new Map(s.props) });
/** Two ways on that meet again. */
function met(a, b) {
  if (!a || !b) return a ?? b;
  const out = { ...a, on: a.on === b.on ? a.on : null, cut: a.cut && b.cut, jump: a.jump === b.jump ? a.jump : undefined, who: a.who && b.who, maybe: a.maybe && b.maybe, known: a.known && b.known, sent: a.sent || b.sent, wrote: a.wrote && b.wrote, no: a.no && b.no ? a.no : undefined };
  for (const k of ["vars", "props"]) {
    out[k] = new Map(a[k]);
    for (const [name, v] of b[k]) out[k].set(name, a[k].has(name) ? either(a[k].get(name), v, "any") : v);
  }
  return out;
}

const PY_HEAD = /^(?:async\s+)?(if|elif|else|for|while|try|except|finally|with|def|class|match|case)\b/;
/** The statements of a Python block: { kind, from, to, body }; a head is `from` its word `to` its colon. */
function pyBlock(u, from, to) {
  const b = u.bare;
  const lines = [];
  let barred = false;
  for (let i = from; i < to; ) {
    let k = i;
    while (k < to && (b[k] === " " || b[k] === "\t")) k++;
    let e = k;
    for (; e < to && b[e] !== "\n"; e++) if (OPENS.test(b[e]) && u.pair[e] > 0) e = u.pair[e];
      else if (b[e] === "\\") e++;
    i = e + 1;
    if (!b.slice(k, e).trim()) continue;
    // `@wraps(view)` over a function inside: only its name is kept. A check put there is read by its words (`barred`).
    if (b[k] === "@") {
      barred ||= GUARD.test(b.slice(k, Math.min(e, to)).replace(/\([^]*$/, ""));
      continue;
    }
    lines.push({ deep: k - (b.lastIndexOf("\n", k - 1) + 1), from: k, to: Math.min(e, to), barred });
    barred = false;
    if (lines.length > 400) throw new Lost();
  }
  let n = 0;
  const block = (deep) => {
    const out = [];
    while (n < lines.length && lines[n].deep >= deep) {
      const l = lines[n++];
      const head = PY_HEAD.exec(b.slice(l.from, l.from + 30));
      let colon = l.from;
      while (head && colon < l.to && b[colon] !== ":") colon = OPENS.test(b[colon]) && u.pair[colon] > 0 ? u.pair[colon] + 1 : colon + 1;
      // (`match = re.match(...)`, `case = find(id)`: a name like any other)
      const soft = /^(?:match|case)$/.test(head?.[1] ?? "") && (colon >= l.to || /^\s*(?:=(?!=)|[.,:])/.test(b.slice(l.from + head[0].length, l.to)) || (head[1] === "match" && !(ws(u, colon + 1) >= l.to && lines[n]?.deep > l.deep && /^case\b/.test(b.slice(lines[n].from, lines[n].from + 5)))));
      if (!head || soft) {
        out.push({ kind: "line", from: l.from, to: l.to });
        continue;
      }
      const rest = ws(u, colon + 1);
      const body = rest < l.to ? [{ kind: "line", from: rest, to: l.to }] : n < lines.length && lines[n].deep > l.deep ? block(lines[n].deep) : [];
      out.push({ kind: head[1], at: l.from, from: l.from + head[0].length, to: colon, body, end: lines[n - 1].to, barred: l.barred });
    }
    return out;
  };
  return lines.length ? block(lines[0].deep) : [];
}

export const OPENS = /[([{]/;

/** The first `ch` between two places, outside brackets, or -1. */
export function outside(u, from, to, ch) {
  for (let k = from; k < to; k++) {
    if (u.bare[k] === ch) return k;
    if (OPENS.test(u.bare[k]) && u.pair[k] > 0) k = u.pair[k];
  }
  return -1;
}

/** The statements of a Go block. */
function goBlock(u, from, to) {
  const b = u.bare;
  const out = [];
  const inside = (open) => {
    if (open < 0 || u.pair[open] < 0) throw new Lost();
    return goBlock(u, open + 1, u.pair[open]);
  };
  for (let i = from; i < to; ) {
    if (/[\s;]/.test(b[i])) {
      i++;
      continue;
    }
    if (out.length > 400) throw new Lost();
    if (b[i] === "{") {
      out.push(...inside(i));
      i = u.pair[i] + 1;
      continue;
    }
    const word = /^(?:if|for|switch|select|go|defer)\b/.exec(b.slice(i, i + 10))?.[0];
    if (word === "if" || word === "for" || word === "switch") {
      const open = outside(u, i, to, "{");
      if (open < 0 || u.pair[open] < 0) throw new Lost();
      out.push({ kind: word, from: i + word.length, to: open, body: word === "switch" ? goCases(u, open + 1, u.pair[open]) : inside(open) });
      i = u.pair[open] + 1;
      for (let e; word === "if" && (e = /^\s*else\b\s*(if\b)?/.exec(b.slice(i, i + 60))); ) {
        const o = outside(u, i, to, "{");
        out.push({ kind: e[1] ? "elif" : "else", from: i + e[0].length, to: o, body: inside(o) });
        i = u.pair[o] + 1;
        if (!e[1]) break;
      }
      continue;
    }
    if (word === "select") {
      const open = ws(u, i + word.length);
      if (b[open] !== "{" || u.pair[open] < 0) throw new Lost();
      out.push({ kind: word, from: i, to: open, body: goCases(u, open + 1, u.pair[open]) });
      i = u.pair[open] + 1;
      continue;
    }
    let e = i;
    for (; e < to && b[e] !== ";"; e++) {
      if (OPENS.test(b[e]) && u.pair[e] > 0) e = u.pair[e];
      else if (b[e] === "\n" && !/(?:[,.=+\-*/&|<>!:(]|\breturn)\s*$/.test(b.slice(Math.max(i, e - 12), e).replace(/(?:\+\+|--)\s*$/, "x").replace(/\breturn\s*$/, ""))) break;
    }
    if (!word) out.push({ kind: "line", from: i, to: Math.min(e, to) });
    i = e + 1;
  }
  return out;
}

/** `case a, b: ...` of a Go switch or select: [{ tests: [from, to] | null, body }]. */
function goCases(u, from, to) {
  const heads = [];
  for (let k = from; k < to; k++) {
    if (OPENS.test(u.bare[k]) && u.pair[k] > 0) k = u.pair[k];
    else if (/^(?:case|default)\b/.test(u.bare.slice(k, k + 8)) && /\s/.test(u.bare[k - 1] ?? " ")) {
      let colon = outside(u, k, to, ":");
      // (`case one := <-found:`)
      while (colon >= 0 && u.bare[colon + 1] === "=") colon = outside(u, colon + 2, to, ":");
      if (colon < 0) break;
      heads.push({ at: k, tests: u.bare[k] === "c" ? [k + 4, colon] : null, body: colon + 1 });
      k = colon;
    }
  }
  return heads.map((h, i) => ({ tests: h.tests, body: goBlock(u, h.body, heads[i + 1]?.at ?? to) }));
}

/** What is written in the block of an `if`, an `else` or a `case`. */
const textIn = (u, n) => (n.body.length ? u.code.slice(n.body[0].from, Math.min(n.body.at(-1).end ?? n.body.at(-1).to, n.body[0].from + 4000)) : "");

/** Follows statements. What ends goes to `ends` ({ type: "ret" | "throw" | "fall", v, s }); gives what goes on, or null. */
function goes(list, u, s, c, ends) {
  for (let i = 0; i < list.length && s && !s.jump; i++) {
    const n = list[i];
    if (c.steps++ > 5000) throw new Lost();
    if (n.kind === "if") {
      const chain = [n];
      while (/^el/.test(list[i + 1]?.kind ?? "")) chain.push(list[++i]);
      s = chosen(chain, 0, u, s, c, ends);
    } else if (n.kind === "try") {
      const more = [];
      while (/^(?:except|else|finally)$/.test(list[i + 1]?.kind ?? "")) more.push(list[++i]);
      s = tried(n, more, u, s, c, ends);
    } else if (n.kind === "for" || n.kind === "while") s = rounds(n, u, s, c, ends);
    else if (n.kind === "switch") s = sorted(n, u, s, c, ends);
    else if (n.kind === "match" || n.kind === "select") s = oneOfWays(n, u, s, c, ends);
    else if (n.kind === "with") {
      s = expr(u, n.from, n.to, s, c, ends);
      for (const m of u.bare.slice(n.from, n.to).matchAll(/\bas\s+(\w+)/g)) s?.vars.set(m[1], ANY);
      // (`with suppress(KeyError): me = USERS[token]`: what comes after it is done all the same)
      const hushed = /^\s*(?:contextlib\.)?suppress\s*\(([^()]{0,200})\)\s*$/.exec(u.bare.slice(n.from, n.to))?.[1];
      if (s && hushed !== undefined) {
        const [mine, before] = [[], copied(s)];
        s = goes(n.body, u, s, c, mine);
        for (const e of mine) if (e.type === "throw" && catches(hushed, e)) s = met(s, copied(before));
          else ends.push(e);
      } else if (s) s = goes(n.body, u, s, c, ends);
    } else if (n.kind === "def" || n.kind === "class") {
      const name = /^\s*(\w+)\s*/.exec(u.bare.slice(n.from, n.from + 200));
      const open = n.from + (name?.[0].length ?? 0);
      if (name && n.kind === "def") s.vars.set(name[1], { k: "own", u, name: name[1], fn: segOf(u, n.at, n.end, { name: name[1] }), params: u.bare[open] === "(" ? argsIn(u, open) : [], body: n.body, vars: s.vars, lost: n.barred });
    } else if (n.kind === "line") {
      // (`flash("Please sign in")`, and then the answer)
      const next = u.bare.slice(n.from, n.from + 20);
      if (!/^(?:flash|messages|print|log\w*)\b/.test(next)) for (const k of ["who", "maybe"]) if (s[k] === "after") s[k] = /^(?:return|raise|panic)\b/.test(next) || undefined;
      const was = s.no;
      s = line(n, u, s, c, ends);
      // Go: `s.need(w, r)`, which answers 401, and the handler does not look at what it gave
      if (c.go && s?.no && s.no !== was && s.followed && list[i + 1] && !/^return\b/.test(u.bare.slice(list[i + 1].from, list[i + 1].from + 7)) && outside(u, n.from, n.to, "=") < 0) s.no = undefined;
    } else throw new Lost();
    // (an answer of 401 with no `return` behind it: the rest is done all the same)
    if (c.go && n.kind === "if" && s?.no && list[i + 1] && !/^return\b/.test(u.bare.slice(list[i + 1].from, list[i + 1].from + 7))) s.no = undefined;
  }
  return s;
}

/** The answer that turns a request away, with why it was given; one that only sends people elsewhere counts for nobody signed in. */
const refused = (s, code) => (!code || (code < 400 && s.who !== true && s.maybe !== true) ? undefined : { code, who: s.who === true, maybe: s.maybe === true, sent: !!s.sent });
/** The status in the name or the text of an answer. */
const codeIn = (t) => +(/\b(40[13])\b/.exec(t)?.[1] ?? (/[Uu]nauth|[Nn]ot_?Auth|AuthenticationFailed|LoginRequired|UNAUTH/.test(t) ? 401 : /Forbidden|PermissionDenied|FORBIDDEN|AccessDenied/.test(t) ? 403 : /[Rr]edirect/.test(t) ? 302 : /\b([45]\d\d)\b/.exec(t)?.[1] ?? (/404|NotFound/.test(t) ? 404 : 0)));

/** Evaluates for what it does; a check that fails there ends this way. */
function expr(u, from, to, s, c, ends, use = null) {
  try {
    const v = say(u, from, to, s, c);
    use?.(v);
    return s;
  } catch (e) {
    if (!(e instanceof Flow)) throw e;
    ends.push({ type: "throw", http: e.sent, no: e.no, s });
    return null;
  }
}

/** `if` with its `elif`s and its `else`. */
function chosen(chain, k, u, s, c, ends) {
  const n = chain[k];
  if (!n) return s;
  if (n.kind === "else") return goes(n.body, u, s, c, ends);
  // Go: `if user, ok := f(); ok {`
  const semi = c.go ? outside(u, n.from, n.to, ";") : -1;
  if (semi >= 0) s = line({ from: ws(u, n.from), to: semi }, u, s, c, ends);
  let v = null;
  if (s) s = expr(u, semi >= 0 ? semi + 1 : n.from, n.to, s, c, ends, (got) => (v = got));
  if (!s) return null;
  const [t, was, maybe] = [truth(v), s.who, s.maybe];
  if (t !== null && isNobody(v)) s.who = true;
  const out = parted(v, () => u.code.slice(semi >= 0 ? semi + 1 : n.from, n.to), s, c, (own) => goes(n.body, u, own, c, ends), (own) => chosen(chain, k + 1, u, own, c, ends), ends, [textIn(u, n), chain.slice(k + 1).map((m) => textIn(u, m)).join("\n")]);
  // (`if user: return page()`: what comes after it is for nobody)
  const left = !chain[k + 1] && /^(?:return|raise|panic)\b/.test(u.bare.slice(n.body.at(-1)?.from ?? 0, (n.body.at(-1)?.from ?? 0) + 8));
  if (out) Object.assign(out, { who: was || (s.who && t === false && left ? "after" : was), maybe: maybe || (v.about && left ? "after" : maybe) });
  return out;
}
/** Whether a value is what it is because nobody is signed in. */
const isNobody = (v) => (NO_ONE(v) && !v.there) || !!v.who;

/**
 * One of two ways, or both (Python and Go). `bodies`: what is written on either side. A setting is read as one nobody
 * made, and a refusal that has nothing to do with who is asking (a block list, a limit) is no sign-in.
 */
function parted(v, text, s, c, yes, no, ends, bodies = ["", ""]) {
  const t = truth(v);
  if (t !== null) return t ? yes(s) : no(s);
  const other = copied(s);
  const from = ends.length;
  if (c.handler && v.about) s.maybe = other.maybe = true;
  if (c.handler && v.sent) s.sent = other.sent = true;
  c.forks = (c.forks ?? 0) + 1;
  if (c.forks > 60) throw new Lost();
  const said = () => asShown(text());
  if (v.k === "way" || v.way) c.unread ??= said();
  else if (v.k === "free") c.chosen = true;
  else if (c.passes && c.running === 1 && (v.k === "conf" || (v.k === "any" && !v.about))) {
    const known = c.asked;
    const side = (run, state, body) => {
      const from = ends.length;
      c.asked = false;
      const last = run(state);
      const mine = ends.splice(from);
      const out = { last, mine, about: known || c.asked || SIGN_IN_WORDS.test(body), stops: !last && mine.every((e) => c.passes(e) === "stop"), on: !last && mine.length > 0 && mine.every((e) => c.passes(e) === "on") };
      c.asked ||= known;
      return out;
    };
    const keep = (...list) => {
      ends.push(...list.flatMap((r) => r.mine));
      return list.length > 1 ? met(list[0].last, list[1].last) : list[0].last;
    };
    const [a, b] = [side(yes, s, bodies[0]), side(no, other, bodies[1])];
    const [unset, set] = v.unset ? [a, b] : [b, a];
    if (v.k === "conf") {
      // (as in `fork`: a setting is read as one that nobody made)
      if (unset.stops && !unset.about && !set.stops) return keep(set);
      if (set.stops && !unset.stops && !set.about) return keep(unset);
      if (set.on && !unset.on) return keep(unset);
      if ((set.stops && !unset.stops) || (unset.on && !set.on)) c.unread ??= said();
    } else if (a.stops !== b.stops && !(a.stops ? a : b).about) return keep(a.stops ? b : a);
    c.hazy = true;
    return keep(a, b);
  } else c.hazy = true;
  const a = yes(s);
  const mid = ends.length;
  const b = no(other);
  if (c.handler) {
    const [mine, theirs] = [ends.slice(from, mid), ends.slice(mid)];
    const shut = (last, list) => !last && list.length > 0 && list.every((e) => answerOf(e) === "no");
    // (whoever is not known is turned away on one side: the other is for somebody)
    if (v.about && shut(a, mine) !== shut(b, theirs)) for (const own of shut(a, mine) ? [b, ...theirs.map((e) => e.s)] : [a, ...mine.map((e) => e.s)]) if (own) own.known = true;
    // (turned away, and it is not known what for)
    if (v.k === "any" && !v.about && !v.sent && [...mine, ...theirs].some((e) => answerOf(e) === "other")) c.unsure ??= said();
  }
  return met(a, b);
}
/** What a handler's end says to a stranger: "no" (who are you?), "other" (401 or 403 for something else), "error", or "on". */
function answerOf(e) {
  const no = e.no ?? e.s?.no;
  // (Go: `studio, ok := h.studio(c)`, which answers by itself, and `if !ok { return }`)
  if (!no) return e.type === "throw" || (e.s?.wrote === false && e.type === "ret" && e.v === NIL) ? "error" : "on";
  // (`if err != nil { c.JSON(200, guest) }`: a guest is answered, not turned away)
  if (no.code >= 200 && no.code < 300) return "on";
  return no.who || (no.maybe && /^(?:401|403|302|303|307)$/.test(no.code)) ? (no.code < 404 ? "no" : "error") : no.code === 401 || no.code === 403 ? "other" : no.code >= 400 ? "error" : "on";
}

/**
 * What a call throws for something made up, and nobody has caught it yet: `raised` says which kind, for the `except` that
 * is meant for it. A KeyError is one of a map, "other" one of a library that looked for a token or checked it, "signature"
 * one of `CHECKS_SIGNED`, which is no ValueError.
 */
const turnsDown = (raised) => Object.assign(new Flow("throw"), { no: { code: 401, who: true, raised } });
/** Errors that are no answer to a made-up token: it is not too old, it is none (`except jwt.ExpiredSignatureError:`). */
const OTHER_ERRORS = /^(?:\w{0,60}Expired\w{0,60}|HTTPException|KeyError|IndexError|AttributeError|TypeError|\w{0,60}Timeout|Connect\w{0,60})$/;
/** Whether an `except` (or a `suppress`) takes what was thrown. */
function catches(text, e) {
  const raised = e.no?.raised;
  if (raised === "key") return /^\s*$|\b(?:KeyError|LookupError|(?:Base)?Exception)\b/.test(text);
  if (raised) return ((names) => !names || names.some((n) => !OTHER_ERRORS.test(n) && !(raised === "signature" && /^(?:Value|JSONDecode)Error$/.test(n))))(text.slice(0, 400).replace(/\bas\s+\w+\s*$/, "").match(/\w+(?![\w.])/g));
  return (e.http ? /^\s*$|\b(?:Base)?Exception\b|HTTPException|\bas\s*$/ : /^(?![^,()]*HTTPException\b[^,()]*$)/).test(text);
}

function tried(n, more, u, s, c, ends) {
  const mine = [];
  const before = copied(s);
  const tries = c.tries;
  s = goes(n.body, u, s, c, mine);
  for (const m of more) if (s && m.kind === "else") s = goes(m.body, u, s, c, mine);
  let out = s;
  const caught = new Set();
  for (const e of mine) {
    const by = e.type === "throw" ? more.find((m) => m.kind === "except" && catches(u.bare.slice(m.from, m.to), e)) : null;
    if (!by) ends.push(e);
    else if (!caught.has(by)) {
      caught.add(by);
      const at = { ...copied(before), props: new Map((e.s ?? before).props), on: (e.s ?? before).on, who: e.no?.who || before.who };
      const as = /\bas\s+(\w+)\s*$/.exec(u.bare.slice(by.from, by.to))?.[1];
      if (as) at.vars.set(as, ERR);
      out = met(out, goes(by.body, u, at, c, ends));
    }
  }
  // (`try: account = sign_in(email, password)`, and a wrong one ends in `except WrongPassword:`)
  if (c.tries !== tries) for (const m of more) if (m.kind === "except" && !caught.has(m)) out = met(out, goes(m.body, u, { ...copied(before), sent: true }, c, ends));
  for (const m of more) if (out && m.kind === "finally") out = goes(m.body, u, out, c, ends);
  return out;
}

function rounds(n, u, s, c, ends) {
  const head = u.bare.slice(n.from, n.to);
  const m = c.go ? /^\s*(\w+)?\s*(?:,\s*(\w+)\s*)?:?=\s*range\b/.exec(head) : n.kind === "for" ? /^\s*(\w+)\s*()in\b/.exec(head) : null;
  let of = ANY;
  if (m) s = expr(u, n.from + m[0].length, n.to, s, c, ends, (v) => (of = v));
  if (!s) return null;
  const name = m ? (c.go ? m[2] : m[1]) : null;
  const items = of.k === "list" ? of.items.slice(0, 80) : of.k === "dict" && of.pairs && !c.go ? of.pairs.map(([key]) => key) : [];
  const turn = (own, item) => {
    if (name) own.vars.set(name, item);
    return goes(n.body, u, own, c, ends);
  };
  for (const item of items) {
    s = turn(s, item);
    const jump = s?.jump;
    if (s) s.jump = undefined;
    if (!s || jump === "break") return s;
  }
  if (of.k === "list" && !of.open) return s;
  // (a list that was not read: one more turn, or none)
  const other = copied(s);
  const one = turn(s, ANY);
  if (one) one.jump = undefined;
  return met(one, other);
}

function sorted(n, u, s, c, ends) {
  const semi = outside(u, n.from, n.to, ";");
  if (semi >= 0) s = line({ from: ws(u, n.from), to: semi }, u, s, c, ends);
  const from = semi >= 0 ? semi + 1 : n.from;
  let on = null;
  if (s && u.bare.slice(from, n.to).trim()) s = expr(u, from, n.to, s, c, ends, (v) => (on = v));
  const cases = [...n.body.filter((x) => x.tests), ...n.body.filter((x) => !x.tests)];
  const one = (k, own) => {
    if (!own || !cases[k]) return own;
    if (!cases[k].tests) return goes(cases[k].body, u, own, c, ends);
    let v = val(false);
    const tests = splitAt(u, ...cases[k].tests);
    for (const [a, b] of tests) {
      const t = say(u, a, b, own, c);
      const is = on ? equals(on, t) : t;
      v = a === tests[0][0] ? is : oneOf(v, is);
    }
    const was = own.who;
    if (truth(v) !== null && isNobody(v)) own.who = true;
    const after = parted(v, () => u.code.slice(from, n.to), own, c, (x) => goes(cases[k].body, u, x, c, ends), (x) => one(k + 1, x), ends, [textIn(u, cases[k]), ""]);
    return after && Object.assign(after, { who: was });
  };
  const out = one(0, s);
  if (out?.jump === "break") out.jump = undefined;
  return out;
}

/** Python's `match`, and Go's `select`, of which one way happens and nobody knows which. */
function oneOfWays(n, u, s, c, ends) {
  const py = n.kind === "match";
  const cases = py ? n.body.filter((x) => x.kind === "case") : n.body;
  let on = null;
  if (py) s = expr(u, n.from, n.to, s, c, ends, (v) => (on = v));
  const one = (k, own) => {
    if (!own || !cases[k]) return own;
    if (!py) for (const m of cases[k].tests ? u.bare.slice(...cases[k].tests).matchAll(/(\w+)(?=\s*(?:,\s*\w+\s*)?:=)|(?<=,\s{0,20})(\w+)(?=\s*:=)/g) : []) own.vars.set(m[1] ?? m[2], ANY);
    const v = py ? fitsCase(on, cases[k], u, own, c) : k === cases.length - 1 ? val(true) : ANY;
    return parted(v, () => u.code.slice(n.from, n.to), own, c, (x) => goes(cases[k].body, u, x, c, ends), (x) => one(k + 1, x), ends, [textIn(u, cases[k]), cases.slice(k + 1).map((m) => textIn(u, m)).join("\n")]);
  };
  const out = one(0, s);
  if (!py && out?.jump === "break") out.jump = undefined;
  return out;
}
/** Whether something is what a `case` of Python asks for; the names in it are set. */
function fitsCase(on, n, u, s, c) {
  const iff = topWords(u, n.from, n.to).find((w) => w.word === "if");
  const to = iff?.at ?? n.to;
  const text = u.bare.slice(n.from, to).trim();
  let v;
  if (/^[a-z_]\w*$/.test(text)) {
    s.vars.set(text, on);
    v = val(true);
  } else {
    const parts = [];
    for (let i = n.from; i < to; ) {
      const bar = outside(u, i, to, "|");
      parts.push([ws(u, i), bar < 0 ? to : bar]);
      i = bar < 0 ? to : bar + 1;
    }
    const plain = parts.every(([a, z]) => /^(?:["']|\d|None\b|True\b|False\b|[A-Za-z_]\w*\.[\w.]+\s*$)/.test(u.bare.slice(a, z)));
    if (plain) v = parts.map(([a, z]) => [say(u, a, z, s, c), u.code.slice(a, z)]).map(([w, said]) => (on.made && !NO_ONE(w) && w.v !== null ? madeIs(on, w, said) : equals(on, w))).reduce((a, b) => oneOf(a, b));
    else {
      for (const m of u.bare.slice(n.from, to).matchAll(/(?<![\w.])[a-z_]\w*(?!\w|\s{0,20}[(.=])/g)) s.vars.set(m[0], on.made ? on : ANY);
      v = on.made ? FREE : NO_ONE(on) ? val(false) : on.k === "way" || on.way ? WAY : on.k === "free" ? on : ANY;
    }
  }
  if (!iff || truth(v) === false) return v;
  const also = say(u, iff.at + 2, n.to, s, c);
  return truth(v) || truth(also) === false ? also : v;
}

const oneOf = (a, b) => (truth(a) === true || truth(b) === true ? (truth(a) ? a : b) : truth(a) === false ? b : truth(b) === false ? a : graver(a.way ? WAY : a, b.way ? WAY : b));

/** What stands between commas outside brackets: [[from, to]]. */
function splitAt(u, from, to) {
  const out = [];
  for (let i = from; i < to; ) {
    const k = outside(u, i, to, ",");
    const e = k < 0 ? to : k;
    if (u.bare.slice(i, e).trim()) out.push([ws(u, i), e]);
    i = e + 1;
  }
  return out;
}

/** One statement of one line. */
function line({ from, to, gives }, u, s, c, ends) {
  const b = u.bare;
  const text = b.slice(from, Math.min(to, from + 400));
  const word = gives ? "return" : /^(?:return|yield|raise|pass|break|continue|global|nonlocal|import|from|del|assert|panic|var|const|type|fallthrough|goto)\b(?!\s*(?:,\s*\w+\s*)?:?=)/.exec(text)?.[0];
  if (word === "return" || word === "yield") {
    const parts = gives ? [[from, to]] : splitAt(u, from + word.length, to);
    let v = NIL;
    const got = [];
    for (const [a, z] of parts) if (!(s = expr(u, a, z, s, c, ends, (x) => got.push(x)))) return null;
    if (got.length) v = got.length > 1 ? { k: "tuple", items: got } : got[0];
    // (`if not token: return None`: nobody, and not nothing)
    const nobody = (x) => (s.who === true && (x.k === "err" || (x.k === "val" && !x.v)) ? { ...x, who: true } : x);
    if (got.length) v = v.k === "tuple" ? { ...v, items: v.items.map(nobody) } : nobody(v);
    const code = v.no ?? (v.k === "tuple" ? (v.items.slice(1).find((i) => i.k === "val" && i.v >= 200 && i.v < 600)?.v ?? v.items[0].no) : undefined);
    ends.push({ type: "ret", v, s, no: code >= 300 ? refused(s, code) : s.no });
    return null;
  }
  if (word === "raise" || word === "panic") {
    const code = codeIn(u.code.slice(from, Math.min(to, from + 400)));
    // (what was raised is a name: `raise credentials_exception`)
    const name = code ? null : /^\w+\s+(\w+)\s*$/.exec(text)?.[1];
    const made = name ? nameOf(u, name, s, c) : null;
    ends.push({ type: "throw", http: !!made?.no || /HTTP|Http|Abort|abort|Unauthor|Forbidden|NotAuth|PermissionDenied/.test(text), no: refused(s, code ?? made?.no), s });
    return null;
  }
  if (word === "break" || word === "continue") return { ...s, jump: word };
  if (word && word !== "var") return s;
  if (c.go && /(?:\+\+|--)\s*$/.test(text)) return s;
  const start = word === "var" ? from + 3 : from;
  // where it is set: a "=" that is no comparison
  let eq = -1;
  for (let k = start; k < to; k++) {
    if (OPENS.test(b[k]) && u.pair[k] > 0) k = u.pair[k];
    else if (b[k] === "=") {
      if (b[k + 1] !== "=" && !/[=!<>]/.test(b[k - 1])) eq = k;
      if (eq >= 0) break;
      k++;
    }
  }
  if (eq < 0) {
    if (word === "var") {
      const m = /^\s*(\w+)\s+(\S+)/.exec(b.slice(start, to));
      if (m) s.vars.set(m[1], m[2] === "bool" ? val(false) : m[2] === "string" ? val("") : /^(?:\w+\.)?[A-Z]|^struct\b/.test(m[2]) ? ANY : NIL);
      return s;
    }
    return expr(u, from, to, s, c, ends);
  }
  const grows = /[+\-*/%&|^]/.test(b[eq - 1]);
  const targets = splitAt(u, start, /[:+\-*/%&|^]/.test(b[eq - 1]) ? eq - 1 : eq).map(([a, z]) => b.slice(a, z).trim() === "" ? "" : u.code.slice(a, z).trim());
  let v = ANY;
  const values = splitAt(u, eq + 1, to);
  if (values.length === targets.length && targets.length > 1) {
    v = { k: "tuple", items: [] };
    for (const [a, z] of values) if (!(s = expr(u, a, z, s, c, ends, (x) => v.items.push(x)))) return null;
  } else {
    c.two = targets.length > 1;
    s = expr(u, eq + 1, to, s, c, ends, (x) => (v = x));
    c.two = false;
    if (!s) return null;
  }
  targets.forEach((t, k) => {
    const name = t.replace(/^(\w[\w.]*)\s*:[^\n]*$/, "$1").replace(/^(\w+)\s+[\w.*[\]]+$/, "$1");
    const one = grows ? ANY : v.k === "tuple" ? (v.items[k] ?? ANY) : k === 0 ? v : alsoGiven(name, v);
    if (/^\w+$/.test(name)) s.vars.set(name, c.go && targets.length === 1 && /^err/i.test(name) ? (NO_ONE(one) && one.k !== "val" ? { ...ERR, who: true } : one.k === "err" || one.k === "free" || one.about ? one : NIL) : one);
    else s.props.set(plainName(name), one);
  });
  return s;
}

const plainName = (t) => t.replace(/\s+/g, "").replace(/'/g, '"');
/** The second thing a Go function gives: an error, or whether there was one. */
const alsoGiven = (name, v) => (v.made ? (/^_?err/i.test(name) ? (v.bad ? ERR : NIL) : /^(?:ok|found|has|had|exists|present|valid)/i.test(name) ? val(true) : v) : v.k === "free" ? v : /^_?err/i.test(name) ? (NO_ONE(v) && !v.known ? { ...ERR, who: true } : v.about ? ABOUT : NIL) : v.found !== undefined ? val(v.found, v.way) : NO_ONE(v) ? { ...val(false), who: true } : v.k === "way" || v.way ? WAY : v.about ? ABOUT : ANY);

/** Where the next word stands; in Python also behind a "\\" at the end of a line. */
function past(u, i) {
  i = ws(u, i);
  while (u.bare[i] === "\\" && /[\r\n]/.test(u.bare[i + 1] ?? "")) i = ws(u, i + 1);
  return i;
}

/** The value of an expression. */
export function say(u, from, to, s, c) {
  if (c.steps++ > 5000 || c.deep > 60) throw new Lost();
  c.deep++;
  try {
    from = past(u, from);
    if (from >= to) return NIL;
    if (!c.go) {
      const words = topWords(u, from, to);
      const loop = words.find((w) => w.word === "for");
      if (loop) return each(u, from, to, loop, words, s, c);
      if (/^lambda\b/.test(u.bare.slice(from, from + 7))) {
        const colon = outside(u, from, to, ":");
        return colon < 0 ? ANY : { k: "own", u, name: null, fn: segOf(u, from, to), params: splitAt(u, from + 6, colon), body: [{ kind: "line", from: ws(u, colon + 1), to, gives: true }], vars: s.vars };
      }
      const cond = words.find((w) => w.word === "if");
      const other = cond && words.find((w) => w.word === "else" && w.at > cond.at);
      if (other) {
        const t = say(u, cond.at + 2, other.at, s, c);
        if (truth(t) !== null) {
          const v = truth(t) ? say(u, from, cond.at, s, c) : say(u, other.at + 4, to, s, c);
          return isNobody(t) && v.k === "val" && !v.v ? { ...v, who: true } : v;
        }
        return either(say(u, from, cond.at, s, c), say(u, other.at + 4, to, s, c), t.k === "way" || t.way ? "way" : "any");
      }
    }
    const p = { u, i: from, end: to, s, c };
    const v = orOf(p);
    return past(u, p.i) >= to ? v : ANY;
  } finally {
    c.deep--;
  }
}

/** `if`, `else` and `for` of a Python expression, outside brackets. */
function topWords(u, from, to) {
  const out = [];
  if (!/\b(?:if|for)\b/.test(u.bare.slice(from, to))) return out;
  for (let k = from; k < to; k++) {
    if (OPENS.test(u.bare[k]) && u.pair[k] > 0) k = u.pair[k];
    else if (/[ief]/.test(u.bare[k]) && !/\w/.test(u.bare[k - 1] ?? " ")) {
      const m = /^(?:if|else|for)\b/.exec(u.bare.slice(k, k + 5));
      if (m) out.push({ word: m[0], at: k });
    }
  }
  return out;
}

/** `path.startswith(p) for p in PUBLIC`: what each gives. */
function each(u, from, to, loop, words, s, c) {
  const m = /^for\s+(\w+)\s+in\b/.exec(u.bare.slice(loop.at, Math.min(to, loop.at + 120)));
  if (!m) return { k: "list", items: [], open: true };
  const iff = words.find((w) => w.word === "if" && w.at > loop.at);
  const of = say(u, loop.at + m[0].length, iff?.at ?? to, s, c);
  const list = of.k === "list" ? of : { items: [ANY], open: true };
  const items = [];
  let open = !!list.open;
  for (const item of list.items.slice(0, 80)) {
    const own = { ...s, vars: new Map(s.vars).set(m[1], item) };
    const t = iff ? truth(say(u, iff.at + 2, to, own, c)) : true;
    if (t === null) open = true;
    else if (t) items.push(say(u, from, loop.at, own, c));
  }
  return { k: "list", items, open };
}

const eat = (p, re) => {
  p.i = past(p.u, p.i);
  re.lastIndex = p.i;
  const m = p.i < p.end ? re.exec(p.u.bare) : null;
  if (!m || p.i + m[0].length > p.end) return null;
  p.i += m[0].length;
  return m[0];
};
/** Reads on without doing anything of it. */
const unseen = (p, read) => {
  p.c.idle = (p.c.idle ?? 0) + 1;
  try {
    read(p);
  } finally {
    p.c.idle--;
  }
};
function orOf(p) {
  let a = andOf(p);
  while (eat(p, p.c.go ? /\|\|/y : /or\b/y)) {
    if (truth(a) === true) unseen(p, andOf);
    // (`request.get_json() or {}`; `if not shop or not key:` is true for whoever sends no key)
    else {
      const b = andOf(p);
      a = truth(a) === false ? b : p.c.handler && a.k === "free" && !b.sent && !b.who ? a : oneOf(a, b);
    }
  }
  return a;
}

function andOf(p) {
  let a = notOf(p);
  while (eat(p, p.c.go ? /&&/y : /and\b/y)) {
    if (truth(a) === false) {
      unseen(p, notOf);
      continue;
    }
    const b = notOf(p);
    a = truth(a) ? b : truth(b) === false ? b : truth(b) ? a : graver(a.way ? WAY : a, b.way ? WAY : b);
  }
  return a;
}

function notOf(p) {
  if (!eat(p, p.c.go ? /!(?!=)/y : /not\b/y)) return comparedOf(p);
  const v = p.c.go ? sumOf(p) : notOf(p);
  const t = truth(v);
  return t === null ? (v.k === "conf" ? { ...v, unset: !v.unset } : v) : { ...val(!t, v.way), who: isNobody(v) };
}

function comparedOf(p) {
  const at = p.i;
  let a = sumOf(p);
  const left = [at, p.i];
  for (let op; (op = eat(p, p.c.go ? /[=!<>]=|[<>](?![<>=])/y : /not\s+in\b|in\b|is\s+not\b|is\b|[=!<>]=|[<>](?![<>=])/y)); ) {
    const from = p.i;
    let b = sumOf(p);
    const right = [from, p.i];
    [a, b] = [madeFrom(a, b), madeFrom(b, a)];
    // (Go has no nobody: a header that is not there is "")
    const bare = (v, w) => (p.c.go && v.k === "none" && w.k === "val" && !w.v ? w : v);
    // (`row.owner != request.user`: a guest is a user too, and owns nothing)
    const guest = (v, w) => isNobody(v) || (NO_ONE(v) && !(w.k === "val" && w.v === null));
    const who = guest(a, b) || guest(b, a);
    [a, b] = [bare(a, b), bare(b, a)];
    if (/in$/.test(op)) {
      // (`os.environ["API_KEY"] in authorization`)
      const v = b.made ? heldTo(a, p.u.code.slice(...left), p.c) : listHolds(b, a, p.c, p.u.code.slice(...right));
      // `"user_id" not in session`
      const asks = b.k === "bag" && truth(v) === false && !(a.k === "val" && (new RegExp(`^(?:${IN_SESSION})$`).test(String(a.v)) || (b.name === "session" && !somebody(String(a.v)))));
      if (asks) p.c.asked = true;
      a = truth(v) === null ? v : { ...val(!!truth(v) !== /^not/.test(op), v.way), who: who || asks };
    } else if (a.made || b.made) {
      const v = /^(?:[=!]=|is.*)$/.test(op) ? madeIs(a, b, p.u.code.slice(...(a.made ? right : left))) : FREE;
      a = truth(v) === null || !/^(?:!=|is\s+not)$/.test(op) ? v : val(true);
    } else if (p.c.handler && (a.k === "free" || b.k === "free") && !NO_ONE(a) && !NO_ONE(b)) a = a.sent || b.sent ? SENT : FREE;
    // (`len(token) < 20`: anybody can write twenty letters)
    else if (/^[<>]=?$/.test(op) && ((a.k === "free" && /^(?:val|conf|free)$/.test(b.k)) || (b.k === "free" && /^(?:val|conf)$/.test(a.k)))) a = FREE;
    else {
      const v = joins(op === "is" ? "==" : /^is/.test(op) ? "!=" : op, a, b, p.c);
      a = v.k === "val" && who ? { ...v, nobody: !v.v && (NO_ONE(a) || NO_ONE(b)), who } : v;
    }
  }
  return a;
}

/** Whether something is in a list, a text or a session. `text`: how the list is written. */
function listHolds(of, v, c, text = "") {
  if (of.made) return FREE;
  if (of.k === "dict" && of.pairs) return listHolds({ k: "list", items: of.pairs.map(([key]) => key), open: of.open }, v, c, text);
  if (v.made && of.k === "val") return madeIs(v, of);
  if (v.made && of.k !== "bag") {
    if (of.k === "list" && of.items.some((i) => truth(madeIs(v, i, text)) === null)) return FREE;
    // (`x_role not in settings.ROLES`, `slices.Contains(cfg.Roles, role)`: everybody can write a role that is in it)
    return (v.kept || openly(v)) && !NO_ONE(of) && (of.k !== "list" || of.open) && !saysSecret(`${text} ${of.said ?? ""}`) ? FREE : val(false);
  }
  const free = v.k === "way" || v.way ? WAY : ANY;
  if (of.k === "dict") return free;
  if (of.k === "list") {
    const all = of.items.map((i) => truth(equals(i, v)));
    return all.includes(true) ? val(true, true) : of.open || all.includes(null) ? (NO_ONE(v) ? val(false) : free) : val(false, true);
  }
  if (of.k === "bag") return ((d) => (d?.made ? val(true) : d && truth(d) === false ? val(false) : FREE))(v.k === "val" ? drawn(of, String(v.v), c) : null);
  if (of.k === "val" && typeof of.v === "string") return v.k === "val" ? val(of.v.includes(String(v.v)), true) : NO_ONE(v) ? val(false) : free;
  // (`digest not in x_signature.split(",")`)
  if (of.k === "free" && v.mac) (c.asked = c.keyed = true), c.unfit++;
  if (NO_ONE(of) || NO_ONE(v) || (of.k === "free" && v.mac)) return val(false);
  return of.way || of.k === "way" ? WAY : free;
}

function sumOf(p) {
  let a = unaryOf(p);
  for (let op; (op = eat(p, /<<|>>|\*\*|\/\/|[+\-*/%^]|&\^|&(?!&)|\|(?!\|)/y)); ) {
    const b = unaryOf(p);
    if (op === "|" && !p.c.go) a = a.k === "list" && b.k === "list" ? { k: "list", items: [...a.items, ...b.items], open: a.open || b.open } : ANY;
    else if (op === "+" && a.k === "list" && b.k === "list") a = { k: "list", items: [...a.items, ...b.items], open: a.open || b.open };
    else a = a.k === "conf" || b.k === "conf" ? [a, b].find((v) => v.mac) ?? { k: "conf" } : a.made || b.made ? (a.made && !(a.says && b.made) ? a : b) : op === "+" ? plus(a, b) : a.k === "way" || b.k === "way" ? WAY : ANY;
  }
  return a;
}

function unaryOf(p) {
  if (eat(p, p.c.go ? /[&*^]|<-|-/y : /await\b|\*\*?|-/y)) return unaryOf(p);
  // (`~User.closed`)
  if (!p.c.go && eat(p, /~/y)) return unaryOf(p), ANY;
  if (p.c.go && eat(p, /!(?!=)/y)) {
    const v = unaryOf(p);
    return truth(v) === null ? v : { ...val(!truth(v), v.way), who: isNobody(v) };
  }
  return linkedOf(p, plainOf(p));
}

/** What comes first in an expression: a text, a number, a list, a name. */
function plainOf(p) {
  const { u, c, s } = p;
  const b = u.bare;
  p.i = past(u, p.i);
  if (p.i >= p.end) throw new Lost();
  if (!c.go && eat(p, /\.\.\./y)) return ANY;
  const str = /[rbfuRBFU]{0,2}("""|'''|["'`])/y;
  str.lastIndex = p.i;
  const q = str.exec(b);
  if (q && (q[1] !== "`" || c.go)) {
    let text = "";
    let made = null;
    for (let m = q; m; ) {
      const from = p.i + m[0].length;
      const end = b.indexOf(m[1], from);
      if (end < 0 || end >= p.end) throw new Lost();
      const t = u.code.slice(from, end);
      if (/f/i.test(m[0]) && /\{/.test(t)) made = filled(t, made, p);
      text += t;
      p.i = end + m[1].length;
      if (c.go) break;
      const k = ws(u, p.i);
      str.lastIndex = k;
      m = k < p.end ? str.exec(b) : null;
      if (m) p.i = k;
    }
    return made ?? val(text.replace(/\\(["'\\/.])/g, "$1"));
  }
  const num = eat(p, /\d[\w.]*/y);
  if (num) return val(Number(num));
  const at = p.i;
  if (OPENS.test(b[at])) {
    const close = u.pair[at];
    if (close < 0 || close >= p.end) throw new Lost();
    p.i = close + 1;
    if (c.go && b[at] === "[") {
      // []string{"/login"}
      const type = /^(?:\w|\.|\*|\[\])+/.exec(b.slice(p.i, p.i + 80))?.[0] ?? "";
      const open = p.i + type.length;
      // ([]byte(sent))
      if (b[open] === "(" && u.pair[open] > 0) {
        p.i = u.pair[open] + 1;
        return say(u, open + 1, u.pair[open], s, c);
      }
      if (b[open] !== "{" || u.pair[open] < 0) return ANY;
      p.i = u.pair[open] + 1;
      return all(u, open, s, c);
    }
    if (b[at] === "(") {
      const parts = argsIn(u, at);
      return parts.length === 1 && !/,\s*$/.test(b.slice(at + 1, close)) ? say(u, ...parts[0], s, c) : all(u, at, s, c);
    }
    if (b[at] === "{" && !c.go && (at + 1 >= close || outside(u, at + 1, close, ":") >= 0)) return pairsAt(u, at);
    if (b[at] === "{" && c.go) return THING;
    const parts = argsIn(u, at);
    if (parts.length === 1) {
      const v = say(u, ...parts[0], s, c);
      return topWords(u, ...parts[0]).some((w) => w.word === "for") ? v : { k: "list", items: [v], open: false };
    }
    return all(u, at, s, c);
  }
  const name = eat(p, /[A-Za-z_]\w*/y);
  if (!name) throw new Lost();
  if (c.go && name === "map" && b[p.i] === "[") {
    const open = b.indexOf("{", p.i);
    if (open < 0 || open >= p.end || u.pair[open] < 0) return ANY;
    p.i = u.pair[open] + 1;
    return pairsAt(u, open);
  }
  if (c.go && name === "func") {
    const open = ws(u, p.i);
    const body = b.indexOf("{", u.pair[open] ?? open);
    if (b[open] !== "(" || body < 0 || u.pair[body] < 0) throw new Lost();
    p.i = u.pair[body] + 1;
    return { k: "own", u, name: null, fn: segOf(u, at, p.i), params: argsIn(u, open), body: goBlock(u, body + 1, u.pair[body]), vars: s.vars };
  }
  // (`&desk{}`: a type of the project's own may begin with a small letter. The block of an `if` is behind `p.end`)
  if (c.go && b[p.i] === "{" && u.pair[p.i] > 0 && u.pair[p.i] < p.end && (/^[A-Z]/.test(name) || (goAll(c.x), c.x.goTypes.has(name)))) {
    p.i = u.pair[p.i] + 1;
    return { ...THING, type: name };
  }
  return nameOrCall(p, name);
}

const all = (u, open, s, c) => {
  const items = argsIn(u, open).slice(0, 200).map(([a, z]) => (/^\s*\*/.test(u.bare.slice(a, z)) ? null : say(u, a, z, s, c)));
  return { k: "list", items: items.filter(Boolean), open: items.includes(null) || argsIn(u, open).length > 200 };
};
const pairsAt = (u, open) => ({
  k: "dict",
  pairs: argsIn(u, open).slice(0, 200).map(([a, z]) => {
    const colon = outside(u, a, z, ":");
    const key = /^\s*["'`]([^"'`\n]*)["'`]\s*$/.exec(u.code.slice(a, colon < 0 ? a : colon))?.[1];
    return [key === undefined ? ANY : val(key), colon < 0 ? null : [u, colon + 1, z]];
  }),
  open: false,
});
/** f"Bearer {settings.token}" */
function filled(t, made, p) {
  let out = made ?? val("");
  // (`f"user:{user_id}"`, and not `f"auth:{user_id}:{token}"`)
  let his = made?.made ? made : null;
  for (const m of t.matchAll(/([^{}]*)(?:\{([\w.]{1,80})([^{}]*)\})?/g)) {
    if (m[1]) out = plus(out, val(m[1]));
    if (!m[2]) continue;
    const [first, ...rest] = m[2].split(".");
    let v = nameOf(p.u, first, p.s, p.c);
    for (const name of rest) v = partOf(v, name, p.s, p.c);
    // (`f"sha256={hmac.new(KEY, body, sha256).hexdigest()}"`)
    if (v.k === "lib" && /^hmac\.(?:new|digest)$/.test(v.name)) {
      const [key, ...what] = m[3].split(",").map((a) => /[A-Za-z_]\w*/.exec(a)?.[0]).filter(Boolean).map((name) => nameOf(p.u, name, p.s, p.c));
      v = digestMade(key ?? ANY, what, p.s, p.c);
    }
    if (v.made) his = his && !his.says ? his : v;
    else out = v.k === "conf" || out.k === "conf" ? [v, out].find((o) => o.mac) ?? { k: "conf" } : plus(out, v);
  }
  return his ?? out;
}

/** A name, and what is asked of it: `.path`, `(...)`, `["x"]`. */
function nameOrCall(p, name) {
  const { u, s, c } = p;
  if (u.bare[p.i] === "(") return done(p, name, null);
  p.path = name;
  return nameOf(u, name, s, c);
}

function linkedOf(p, v) {
  const { u, s, c } = p;
  const b = u.bare;
  for (;;) {
    const k = past(u, p.i);
    if (k >= p.end) return v;
    // (a line of Python ends where it ends)
    if (b[k] === ".") {
      p.i = k + 1;
      if (c.go && b[p.i] === "(") {
        // (`r.Context().Value(userKey).(string)`, and no `, ok`: nobody there ends in a panic)
        if (c.handler && v.k === "none" && !c.two) throw Object.assign(new Flow("throw"), { no: { code: 401, who: true } });
        p.i = u.pair[p.i] + 1;
        p.path = null;
        continue;
      }
      const name = eat(p, /[A-Za-z_]\w*/y);
      if (!name) throw new Lost();
      if (b[p.i] === "(") {
        const path = p.path;
        p.path = p.part = null;
        v = done(p, name, v, path);
        continue;
      }
      // (`shops[0].carts[token]`: what it is called is known, what it is one of is not)
      p.part = p.path ? null : name;
      p.path = p.path ? `${p.path}.${name}` : null;
      v = (p.path && s.props.get(p.path)) ?? partOf(v, name, s, c);
      if (c.go && b[p.i] === "{" && /^[A-Z]/.test(name) && u.pair[p.i] > 0 && u.pair[p.i] < p.end) {
        p.i = u.pair[p.i] + 1;
        v = /Response|Error/.test(name) ? ANY : { ...THING, type: name };
      }
    } else if (b[k] === "[" && u.pair[k] > 0) {
      const close = u.pair[k];
      const path = p.path;
      const part = p.part ? `.${p.part}` : null;
      p.part = null;
      const key = `${path}${plainName(u.code.slice(k, close + 1))}`;
      p.i = close + 1;
      if (p.path && s.props.has(key)) {
        v = s.props.get(key);
        continue;
      }
      p.path = null;
      const colon = outside(u, k + 1, close, ":");
      if (colon >= 0) {
        const n = (a, z) => (u.bare.slice(a, z).trim() ? say(u, a, z, s, c) : null);
        // (`token[::-1]`: with a step)
        const step = c.go ? -1 : outside(u, colon + 1, close, ":");
        const [a, z] = [n(k + 1, colon), n(colon + 1, step < 0 ? close : step)];
        v = v.k === "val" && step < 0 && typeof v.v === "string" && [a, z].every((x) => x === null || (x.k === "val" && typeof x.v === "number")) ? val(v.v.slice(a?.v ?? 0, z?.v), v.way) : NO_ONE(v) || v.made || v.k === "conf" || (v.k === "free" && !c.go && !c.handler) ? v : v.way || v.k === "way" ? WAY : ANY;
      } else v = drawnBy(v, say(u, k + 1, close, s, c), s, c, path ?? part);
    } else if (b[k] === "(" && u.pair[k] > 0) {
      p.i = k;
      p.part = null;
      v = done(p, null, v);
    } else return v;
  }
}

/** A map that counts, or a database that has a table for every name, by what it is called: `hits`, `login_attempts`, `requests_per_key`. */
const COUNTS = /(?:^|[._])(?:(?:locks?|carts?|baskets?|queues?|hits?|counts?|counters?|attempts?|tries|seen|buckets?|limits?|rates?|usage|quotas?|stats|failures?|requests|calls|windows?|last\w{0,20}|timestamps?)(?:_(?:by|per|for|of)_\w{1,40})?|db|database|client|mongo)$/i;
/**
 * `USERS[token]` in Python, with a token nobody was given: a KeyError, and nothing after it is done. Not where the
 * visitor can know what stands there (`LEVELS[role]`, `ROWS[int(n)]`): that gives what the app keeps for it. And not in a
 * map that has something for everybody, or one that nobody saw made (`self.carts[token]`, `app.state.locks[token]`).
 */
function madeKey(of, key, c, path) {
  if (c.go) return openly(key) && !NO_ONE(of) ? KEPT : NONE;
  if (/^(?:bag|store|req|url|asgi|blank|way|inst)$/.test(of.k) || NO_ONE(of) || of.way) return NONE;
  if (/(?:^|\.)(?:defaultdict|Counter)$/.test(of.lib ?? of.name ?? "")) return NONE;
  if (/^(?:val|free)$/.test(of.k)) return made("");
  if (/^(?:list|tuple)$/.test(of.k) || key.kept || !isMine(key) || (of.k === "dict" && of.pairs && truth(listHolds(of, key, c)) !== false)) return KEPT;
  const name = path ?? of.name ?? "";
  if (of.k !== "dict" && COUNTS.test(name.slice(-80))) return NONE;
  // (a field: what it is stands where it is set, `app.state.users = json.load(f)`, and says nothing when that was not found)
  const kept = of.k === "any" && !of.lib && name.includes(".") ? fieldSet(c.x, name.slice(name.lastIndexOf(".") + 1)) : null;
  if (kept?.some((v) => /^(?:\w{1,40}\.)?(?:defaultdict|Counter)\b/.test(v))) return NONE;
  if (kept && !kept.length) {
    c.handed ??= `what was sent is looked up in ${shortOf(name.replace(/^\./, ""))}, and what that gives for an unknown one was not seen`;
    return NONE;
  }
  throw turnsDown("key");
}

/** What the project's Python sets a field of that name to, wherever it does: `app.state.users = {...}`, `self.users = load()`. */
const fieldSet = (x, name) => once((x.fieldSet ??= new Map()), name, () => {
  if (!/^\w{1,60}$/.test(name)) return [];
  const re = new RegExp(`\\.${name}[ \\t]*(?::[^=\\n]{1,80})?=(?!=)[ \\t]*([^\\s][^\\n]{0,60})`, "g");
  return [...x.repo.files].flatMap(([p, text]) => (p.endsWith(".py") && text.includes(`.${name}`) ? [...text.matchAll(re)].slice(0, 20).map((m) => m[1]) : []));
});
/** `x["key"]` */
function drawnBy(of, key, s, c, path = null) {
  key = madeFrom(key);
  if (of.made) return told(pieceOf(of, key), c);
  if (key.made) return madeKey(of, key, c, path);
  // (`CLIENTS[x_api_key]` in Python, for who sends none: a KeyError, too)
  if (!c.go && NO_ONE(key) && /^(?:any|dict)$/.test(of.k)) {
    madeKey(of, made("token"), c, path);
    return NONE;
  }
  if (of.k === "asgi") return key.v === "path" ? seenWay(c, c.full) : key.v === "method" ? seenWay(c, c.method) : key.v === "type" ? val("http") : ANY;
  if (of.k === "bag") {
    const v = drawn(of, key.k === "val" ? String(key.v) : null, c);
    // (Python: `session["user_id"]` of a stranger is a KeyError, and nothing after it is done)
    if (c.handler && v.k === "none" && !c.go) throw Object.assign(new Flow("throw"), { no: { code: 401, who: true } });
    return v;
  }
  if (of.k === "free" && c.handler) return key.k === "val" && KNOWN.test(String(key.v)) ? SENT : of;
  // (`x_signature.split("=")[1]`)
  if (of.k === "free" && !c.go && key.k === "val" && typeof key.v === "number") return of;
  if (of.k === "dict") {
    if (!of.pairs || key.k !== "val") return key.k === "way" ? WAY : NO_ONE(key) ? NONE : ANY;
    const hit = of.pairs.find(([k]) => k.k === "val" && k.v === key.v);
    if (hit) return { ...(hit[1] ? say(...hit[1], s, c) : THING), way: true, found: true };
    return of.pairs.some(([k]) => k.k !== "val") ? (key.way ? WAY : ANY) : { k: "val", v: false, way: true, found: false };
  }
  if (of.k === "list") return key.k === "val" && typeof key.v === "number" ? (of.items.at(key.v) ?? ANY) : ANY;
  if (of.k === "tuple") return of.items[key.v] ?? ANY;
  // (`people[r.Header.Get("X-Api-Key")]`: nobody has no entry)
  if (NO_ONE(of) || (NO_ONE(key) && of.k === "any")) return NONE;
  if (of.k === "val" && typeof of.v === "string" && key.k === "val") return of.v.at(key.v) === undefined ? NIL : val(of.v.at(key.v), of.way);
  if (of.k === "conf") return { ...of, said: key.k === "val" ? String(key.v) : of.said };
  // (`WANT = os.environ["API_KEY"]`: what it is called there)
  return of.about ? of : of.way || of.k === "way" || key.way ? WAY : of.k === "lib" && key.k === "val" ? { ...ANY, said: String(key.v) } : ANY;
}

/** What only the right person knows: a password, a code, the token of a link. */
const SENT = { k: "free", sent: true };
const KNOWN = /passw|passcode|passphrase|^(?:pass|pwd|pin|otp|totp|code|secret|signature)$|token$|_(?:pin|code|otp)$|[a-z](?:Pin|Code|Otp|OTP)$/i;
/** A name for somebody, as a session or a request keeps them: `g.person`, `c.Get("member")`. */
const somebody = (n) => personal(n) || /person|owner|staff|^(?:me|who|logged\w*|[a-z]{0,2}id)$/i.test(n);
/** What a stranger has under a name: nothing that says who they are. */
function drawn(bag, name, c) {
  // (what the server writes there itself is no header: `REMOTE_USER`)
  if (c.made && bag.sent && !/^(?:REMOTE|SSL|SERVER)_/.test(name ?? "")) return sentAs(name, c);
  if (c.made && bag.name === "free" && SAYS_ID.test(name ?? "")) return sentAs(name, c);
  if (bag.name === "free") return KNOWN.test(name ?? "") ? SENT : FREE;
  if (c.handler && /session|cookies/.test(bag.name) && new RegExp(`^(?:${IN_SESSION})$`).test(name ?? "")) return FREE;
  c.seen ||= name !== null && somebody(name);
  // (`session.get("over18")`: not there, and that says nothing of who it is)
  return bag.name === "cookies" || name === null || somebody(name) || (bag.sent && /api-?_?key|token|authoriz|signature/i.test(name) && !/csrf|xsrf/i.test(name)) ? NONE : bag.name === "session" ? NIL : FREE;
}

const SETTINGS = /^(?:settings|config|cfg|conf|env|environ|app_settings|Config|Settings|AppConfig|options|opts)$/;
/** What a name stands for. */
function nameOf(u, name, s, c) {
  if (s.vars.has(name)) return s.vars.get(name);
  if (/^(?:None|nil)$/.test(name)) return NIL;
  if (/^(?:True|true)$/.test(name)) return val(true);
  if (/^(?:False|false)$/.test(name)) return val(false);
  const key = `${u.file}#${name}`;
  c.names ??= new Map();
  if (c.names.has(key)) return c.names.get(key);
  c.names.set(key, ANY);
  const v = standsFor(u, name, c);
  c.names.set(key, v);
  return v;
}

/** The packages a Go file imports, by the name they have in it: the last folder of one of this repository, or "" for a library. */
function goBrings(x, u) {
  if (u.brings) return u.brings;
  const out = (u.brings = new Map());
  const head = u.code.slice(0, 60_000);
  const block = /^import\s*\(([^()]{0,50000})\)/m.exec(head)?.[1] ?? [...head.matchAll(/^import\s+([^\n(]{1,300})$/gm)].map((m) => m[1]).join("\n");
  for (const m of block.matchAll(/(?:^|[;\n])[ \t]*(\w+[ \t]+)?["`]([^"`\n]{1,200})["`]/g)) {
    const parts = m[2].split("/").filter((s) => !/^v\d+$/.test(s));
    const dir = parts.slice(-2).join("/");
    const own = parts.length > 1 && (x.gos ?? []).some((p) => p.includes(`${parts.at(-1)}/`) && (`/${p}`.includes(`/${dir}/`) || p.startsWith(`${parts.at(-1)}/`)));
    out.set(m[1]?.trim() ?? parts.at(-1).replace(/^go-|\.v\d+$/g, ""), own ? parts.at(-1) : "");
  }
  return out;
}

/** The functions of the Go files: Map(name -> [{ u, name, at, from, to, params, of (the type it belongs to), dir, gives }]). */
export function goAll(x) {
  if (x.goAll) return x.goAll;
  x.goAll = new Map();
  x.goTypes = new Map();
  for (const p of x.gos ?? []) {
    const u = unit(x, p);
    const dir = p.replace(/\/?[^/]*$/, "");
    for (const m of u.bare.matchAll(/^func\s+(?:\(\s*(?:\w+\s+)?\*?(\w+)[^()\n]{0,60}\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]\n]{0,120}\]\s*)?\(/gm)) {
      const open = m.index + m[0].length - 1;
      const close = u.pair[open];
      const body = close < 0 ? -1 : u.bare.indexOf("{", close);
      if (body < 0 || u.pair[body] < 0) continue;
      if (!x.goAll.has(m[2])) x.goAll.set(m[2], []);
      x.goAll.get(m[2]).push({ u, name: m[2], at: m.index, from: open, to: u.pair[body] + 1, params: u.code.slice(open + 1, close), of: m[1], dir, gives: /^[\s(*]*(?:\w+\.)?([A-Z]\w*)/.exec(u.bare.slice(close + 1, body))?.[1] });
    }
    for (const m of u.bare.matchAll(/^type\s+(\w+)\s+struct\s*\{([^{}]{0,4000})/gm)) x.goTypes.set(m[1], m[2]);
  }
  return x.goAll;
}
/** What a field of a Go type is, by the name of its type. */
const goField = (x, type, name) => (goAll(x), new RegExp(`(?:^|\\n)[ \\t]*(?:\\w+\\s*,\\s*){0,6}${name}(?:\\s*,\\s*\\w+){0,6}[ \\t]+\\*?(?:\\w+\\.)?(\\w+)`).exec(x.goTypes.get(type) ?? "")?.[1]);
/** A Go function by its name: of this package, of another one (`pkg`), or of a type (`type`, or any with `method` when there is one only). */
export function goFn(x, u, name, { type, pkg, method } = {}) {
  const all = goAll(x).get(name) ?? [];
  const dir = u?.file.replace(/\/?[^/]*$/, "");
  if (pkg) {
    // (`import store "example.com/shop/db"`)
    const as = goBrings(x, u).get(pkg) || pkg;
    const free = all.filter((f) => !f.of);
    return free.find((f) => f.dir.split("/").at(-1) === as || f.u.code.startsWith(`package ${as}\n`)) ?? (free.length === 1 && free[0].dir !== dir ? free[0] : null);
  }
  if (type && all.some((f) => f.of === type)) return all.find((f) => f.of === type && f.dir === dir) ?? all.find((f) => f.of === type);
  if (!method) return all.find((f) => !f.of && f.dir === dir) ?? null;
  const some = all.filter((f) => f.of);
  return some.length === 1 ? some[0] : null;
}
/** The function a path stands for at a place in a Go file: `list`, `h.Login` after `h := handlers.New(db)`, `s.auth.Need`. */
export function goFind(x, u, path, at) {
  const parts = path.split(".");
  const last = parts.pop();
  if (!parts.length) return goFn(x, u, last);
  if (parts.length === 1 && goBrings(x, u).has(parts[0])) return goBrings(x, u).get(parts[0]) ? goFn(x, u, last, { pkg: parts[0] }) : null;
  const text = u.bare.slice(Math.max(0, u.bare.lastIndexOf("\nfunc ", at), at - 20_000), at);
  const set = [...text.matchAll(new RegExp(`\\b${parts[0]}(?:\\s*,\\s*\\w+)?\\s*:?=\\s*&?(?:(\\w+)\\.)?(\\w+)\\s*([({])`, "g"))].at(-1);
  let type = !set ? new RegExp(`[(,]\\s*${parts[0]}\\s+\\*?(?:\\w+\\.)?(\\w+)`).exec(text)?.[1] : set[3] === "{" ? set[2] : goFn(x, u, set[2], { pkg: set[1] })?.gives;
  for (const p of parts.slice(1)) type = type && goField(x, type, p);
  return goFn(x, u, last, { type, method: true });
}

function standsFor(u, name, c) {
  const i = c.go ? null : importsIn(u).get(name);
  if (i && /^(?:flask|quart|flask_login|flask_session)$/.test(i.spec)) {
    if (i.name === "request") return REQ;
    if (i.name === "session") return { k: "bag", name: "session" };
    if (i.name === "g") return { k: "store" };
    if (i.name === "current_user") return USER;
    if (i.name === "current_app") return { k: "conf" };
  }
  const fn = c.go ? goFn(c.x, u, name) : lookup(c.x, u, name);
  if (fn) {
    const text = fn.u.bare.slice(fn.from, fn.from + 300);
    if (c.go || /^\s*(?:async\s+)?def\b/.test(text)) return ownOr(fn, c);
    if (/^\s*class\b/.test(text)) return { k: "kind", fn, name };
    // Staff = Annotated[User, Depends(current_staff)]
    return { k: "alias", fn, name };
  }
  const got = setTo(c.x, u, name, c);
  if (got) {
    const v = say(got.u, got.from, got.to, { vars: new Map(), props: new Map(), on: false }, c);
    return v.k === "any" && SETTINGS.test(name) ? { k: "conf" } : v;
  }
  if (SETTINGS.test(name) || (i && SETTINGS.test(i.name))) return { k: "conf", django: i?.spec === "django.conf" };
  if (c.go && /^(?:Err|err)[A-Z]/.test(name)) return ERR;
  // (what a Go file does not import is a value, the receiver of a method: `s.person(r)`; so is a package of this project)
  if (c.go && u.code !== undefined && goBrings(c.x, u).get(name) !== "") return goBrings(c.x, u).has(name) ? { k: "any", pkg: name } : ANY;
  if (i?.name === "SAFE_METHODS") return READS;
  // (`from . import keys`: a file of the project)
  const file = i && !c.go ? (i.name === "*" ? fileOf(c.x, u, i.spec) : fileOf(c.x, u, `${i.spec}${/\.$/.test(i.spec) ? "" : "."}${i.name}`)) : null;
  return { k: "lib", name: i ? (i.name === "*" ? i.spec : `${i.spec}.${i.name}`) : name, ...(file ? { file } : null) };
}

/** What an object of the project makes for itself and keeps under a name (`self.auth = Auth()`, `self.people = {}`), or null: it was given, or it cannot be told. */
function keptIn(cls, name, c) {
  const { u } = cls;
  const at = once((c.x.kept ??= new Map()), `${u.file}#${cls.from}.${name}`, () => {
    const m = new RegExp(`\\n[ \\t]+self\\.${name}[ \\t]*(?::[^=\\n]{1,80})?=(?!=)[ \\t]*(?=\\{|[\\w.]{1,60}\\()`).exec(u.bare.slice(cls.from, cls.to));
    if (!m) return null;
    const from = cls.from + m.index + m[0].length;
    const open = u.bare[from] === "{" ? from : u.bare.indexOf("(", from);
    return u.pair[open] < 0 || !/^[ \t]*(?:\n|$)/.test(u.bare.slice(u.pair[open] + 1, u.pair[open] + 40)) ? null : [from, u.pair[open] + 1];
  });
  if (!at) return null;
  const v = say(u, ...at, { vars: new Map(), props: new Map(), on: false }, c);
  return v.k === "inst" || v.k === "dict" || v.lib ? v : null;
}

/** What another package of a Go project sets a name to (`const TokenLead = "pear_"`), or null. */
function goSet(x, u, pkg, name, c) {
  const as = (u && goBrings(x, u).get(pkg)) || pkg;
  return once((x.goSets ??= new Map()), `${as}.${name}`, () => {
    const file = (x.gos ?? []).find((p) => p.split("/").at(-2) === as);
    const got = file ? setTo(x, unit(x, file), name, { go: true }) : null;
    return got ? say(got.u, got.from, got.to, { vars: new Map(), props: new Map(), on: false }, c) : null;
  });
}

/** What a map holds for a key, made the first time. */
export const once = (map, key, make) => (map.has(key) ? map.get(key) : map.set(key, make()).get(key));
/** Where a file (or, in Go, the package) sets a name for good: { u, from, to }. */
export function setTo(x, u, name, c, deep = 0) {
  const re = new RegExp(`^(?:var[ \\t]+|const[ \\t]+|[ \\t]+(?=${name}[ \\t]+=[ \\t]*["'\`]))?${name}(?:[ \\t]*:[^=\\n]{1,80}|[ \\t]+[\\w.\\[\\]*]{1,40})?[ \\t]*=(?!=)[ \\t]*`, "m");
  const here = (w) => once((w.sets ??= new Map()), name, () => {
    const m = re.exec(w.bare);
    if (!m) return null;
    const from = m.index + m[0].length;
    let to = from;
    while (to < w.bare.length && w.bare[to] !== "\n") to = OPENS.test(w.bare[to]) && w.pair[to] > 0 ? w.pair[to] + 1 : to + 1;
    return { u: w, from, to };
  });
  const own = here(u);
  if (own) return own;
  if (c.go) return goBrings(x, u).has(name) ? null : once((u.others ??= new Map()), name, () => {
    const dir = u.file.replace(/[^/]*$/, "");
    for (const p of x.gos ?? []) if (p !== u.file && p.startsWith(dir) && !p.slice(dir.length).includes("/") && new RegExp(`\\b${name}\\b`).test(x.repo.files.get(p))) {
      const got = here(unit(x, p));
      if (got) return got;
    }
    return null;
  });
  const i = importsIn(u).get(name);
  const file = i && deep < 4 ? fileOf(x, u, i.spec) : null;
  return file && i.name !== "*" ? setTo(x, unit(x, file), i.name, c, deep + 1) : null;
}

/** A function of the project's own, ready to be followed. */
export function ownFn(fn) {
  fn.tale ??= (() => {
    const { u } = fn;
    const go = /\.go$/.test(u.file);
    const open = go ? fn.from : u.bare.indexOf("(", fn.at + 3);
    const close = u.pair[open];
    if (close < 0 || fn.to - fn.from > 20_000) return null;
    const body = go ? u.bare.indexOf("{", close) : outside(u, close + 1, fn.to, ":");
    const params = argsIn(u, open);
    const own = go ? /^func\s*\(\s*(\w+)\s+\*?(\w+)/.exec(u.bare.slice(fn.at, fn.at + 200)) : null;
    return body < 0 ? null : { params, body: go ? goBlock(u, body + 1, u.pair[body]) : pyBlock(u, body + 1, fn.to), takes: go, vars: own ? new Map([[own[1], { k: "any", type: own[2] }]]) : null };
  })();
  return fn.tale ? { k: "own", u: fn.u, name: fn.name, fn, ...fn.tale } : { k: "lib", name: fn.name };
}

/**
 * The same for the second time a guard is followed: one that cannot be taken apart (`barred`, a text this reader does
 * not know) is told of only where it is called, so that what it is given is known.
 */
function ownOr(fn, c) {
  try {
    return ownFn(fn);
  } catch (e) {
    if (!c.made || !(e instanceof Lost)) throw e;
    return { k: "own", u: fn.u, name: fn.name, fn, params: [], body: [], lost: true };
  }
}

/** `v.name` */
function partOf(v, name, s, c) {
  if (v.k === "req") {
    if (/^(?:path|path_info|full_path|RequestURI)$/.test(name)) return seenWay(c, c.full);
    if (/^(?:method|Method)$/.test(name)) return seenWay(c, c.method);
    if (/^(?:url|URL|base_url)$/.test(name)) return { k: "url" };
    if (/^(?:headers|Header|META)$/.test(name)) return { k: "bag", name: "headers", sent: true };
    if (/^(?:cookies|COOKIES|session)$/.test(name)) return { k: "bag", name: name.toLowerCase(), sent: name !== "session" };
    if (/^(?:state|scope|ctx)$/.test(name)) return { k: "store" };
    if (name === "user") {
      c.seen = true;
      return USER;
    }
    if (name === "Request") return v;
    if (name === "endpoint" || name === "url_rule") return c.endpoint ? seenWay(c, c.endpoint) : WAY;
    if (name === "blueprint") return c.endpoint ? seenWay(c, c.endpoint.includes(".") ? c.endpoint.split(".")[0] : null) : WAY;
    if (/^(?:args|form|json|data|values|query_params|GET|POST|body|Body|Form|PostForm)$/.test(name)) return { k: "bag", name: "free" };
    return personal(name) ? NONE : ANY;
  }
  if (v.made) return v.bad && name === "Valid" ? val(false) : c.go && v.kept && /^Err(?:or)?$/.test(name) ? NIL : A_NAME(name) ? told(pieceOf(v, val(name)), c) : v;
  if (v.k === "url") return /^(?:path|Path|RawPath)$/.test(name) ? seenWay(c, c.full) : ANY;
  if (v.k === "store") return somebody(name) ? drawn(v, name, c) : ANY;
  if (v.k === "blank") c.seen = true;
  if (v.k === "blank") return /^is_/.test(name) ? GUEST(name) : NONE;
  if (v.k === "bag") return name === "Values" ? v : /session|cookies/.test(v.name) ? drawn(v, name, c) : c.handler && v.name === "free" ? drawn(v, name, c) : ANY;
  if (NO_ONE(v)) return NONE;
  if (v.k === "inst" || v.k === "kind") {
    if (v.handler && name === "request") return REQ;
    const fn = v.fn;
    const field = once((c.x.fields ??= new Map()), `${fn.u.file}#${fn.from}.${name}`, () => {
      const inside = fn.u.bare.slice(fn.from, fn.to);
      // (as deep as the first line of the class: a name set in one of its functions is no field)
      const m = new RegExp(`\\n${/\n([ \t]+)\S/.exec(inside)?.[1] ?? "[ \\t]+"}${name}[ \\t]*(?::[^=\\n]{1,80})?=(?!=)[ \\t]*`).exec(inside);
      if (!m) return null;
      const from = fn.from + m.index + m[0].length;
      let to = from;
      while (to < fn.to && fn.u.bare[to] !== "\n") to = OPENS.test(fn.u.bare[to]) && fn.u.pair[to] > 0 ? fn.u.pair[to] + 1 : to + 1;
      return [from, to];
    });
    if (field) return say(fn.u, ...field, { vars: new Map(), props: new Map(), on: false }, c);
    return s.props.get(`self.${name}`) ?? (/settings|config/i.test(v.name ?? "") ? { k: "conf" } : ((c.made && keptIn(fn, name, c)) || ANY));
  }
  if (v.k === "lib") {
    const file = c.go ? null : (v.file ?? c.x.py.get(v.name.replace(/\./g, "/")));
    if (file) {
      const got = nameOf(unit(c.x, file), name, { vars: new Map(), props: new Map() }, c);
      if (got.k !== "lib") return got;
    }
    if (c.go && /^Err[A-Z]/.test(name)) return { ...ERR, no: codeIn(name) };
    const code = /^Status([A-Z]\w+)$/.exec(name)?.[1] ?? /^HTTP_(\d{3})/.exec(name)?.[1] ?? (/HTTPStatus$/.test(v.name) ? name : null);
    if (name === "SAFE_METHODS") return READS;
    if (c.go && /^Method[A-Z]/.test(name)) return val(name.slice(6).toUpperCase());
    if (code) return val(+code || STATUS[code.replace(/_/g, "").toLowerCase()] || 500);
    return { k: "lib", name: `${v.name}.${name}` };
  }
  if (v.k === "free" && c.handler) return KNOWN.test(name) ? SENT : v;
  // (`current_app.view_functions[...]`: what is marked on it hangs on the address)
  if (v.k === "conf" && name === "view_functions") return WAY;
  if (v.django) return c.x.settings?.length ? once((c.x.setTo ??= new Map()), name, () => {
    // (`settings.OPEN_PATHS`: what settings.py says, where it says it once. DEBUG is another thing on the server)
    const all = /^(?:DEBUG|TESTING)$/.test(name) ? [] : c.x.settings.map((u) => setTo(c.x, u, name, {})).filter(Boolean);
    const got = all.length === 1 ? say(all[0].u, all[0].from, all[0].to, starts(), c) : !all.length && name === "LOGIN_URL" ? val("/accounts/login/") : ANY;
    return /^(?:val|list|tuple)$/.test(got.k) ? got : { k: "conf" };
  }) : { k: "conf" };
  if (v.k === "conf") return { ...v, said: name };
  if (v.k === "way" || v.about) return v;
  if (v.type) return { k: "any", type: goField(c.x, v.type, name) };
  // (`conf.TokenLead`, in another package of the project)
  if (c.go && v.pkg) {
    const got = goSet(c.x, c.here, v.pkg, name, c);
    if (got) return got.k === "conf" || got.k === "val" ? { ...got, said: got.said || name } : got;
  }
  return v.way ? WAY : ANY;
}
const READS = { k: "list", items: ["GET", "HEAD", "OPTIONS"].map((m) => ({ k: "val", v: m, way: false })), open: false };
const STATUS = { ok: 200, created: 201, accepted: 202, nocontent: 204, movedpermanently: 301, found: 302, seeother: 303, temporaryredirect: 307, badrequest: 400, unauthorized: 401, paymentrequired: 402, forbidden: 403, notfound: 404, methodnotallowed: 405, conflict: 409, gone: 410, unprocessableentity: 422, toomanyrequests: 429 };

/** `user.is_authenticated`, `user.is_anonymous` of nobody. */
const GUEST = (name) => ({ ...val(name === "is_anonymous"), who: true });

const seenWay = (c, v) => {
  c.read = true;
  return val(v, true);
};

/** Whether an `async` function of the project's own is called with no `await`: then nothing of it is done, and what it gives is always true. */
function notWaited(u, open, name, of, s, c) {
  if (!name || !/^[ \t]*(?:\w+[ \t]*=[ \t]*|(?:if|elif|while|assert)[ \t]+(?:not[ \t]+)?)?[\w.]+$/.test(u.bare.slice(Math.max(u.bare.lastIndexOf("\n", open) + 1, open - 200), open))) return false;
  const f = of === null ? nameOf(u, name, s, c) : of.k === "inst" ? { k: "own", fn: inClass(of.fn, name) } : of.k === "lib" ? partOf(of, name, s, c) : ANY;
  return f.k === "own" && !!f.fn && f.fn.at !== undefined && /^async\b/.test((f.u ?? f.fn.u).bare.slice(f.fn.at, f.fn.at + 6));
}
/** `jwt.decode(token, options={"verify_signature": False})`: whoever wrote it, it is read. */
const unsigned = (name, keyworded, s, c) => /unverified/i.test(name) || keyworded.get("verify")?.v === false || ((o) => o?.k === "dict" && !!o.pairs && drawnBy(o, val("verify_signature"), s, c).found === true && drawnBy(o, val("verify_signature"), s, c).v === false)(keyworded.get("options"));

/** A call: `name(...)`, `of.name(...)`, or of a value. */
function done(p, name, of, path = null) {
  const { u, s, c } = p;
  const open = p.i;
  const close = u.pair[open];
  if (close < 0 || close >= p.end) throw new Lost();
  p.i = close + 1;
  if (c.idle) return ANY;
  const args = [];
  const keyworded = new Map();
  for (const [a, z] of argsIn(u, open)) {
    const kw = c.go ? null : /^\s*(\w+)\s*=(?!=)/.exec(u.bare.slice(a, Math.min(z, a + 80)));
    if (kw) keyworded.set(kw[1], say(u, a + kw[0].length, z, s, c));
    else if (/^\s*\*/.test(u.bare.slice(a, z)) || (c.go && /\.\.\.\s*$/.test(u.bare.slice(a, z)))) args.push(ANY);
    else args.push(say(u, a, z, s, c));
  }
  let every = [...args, ...keyworded.values()];
  if (!c.go && notWaited(u, open, name, of, s, c)) return THING;
  const f = name === null ? of : of === null ? nameOf(u, name, s, c) : null;
  s.followed = false;
  c.here = u;
  // (`partial(need, "editor")`: the same function, and what it is handed is known)
  if (!c.go && name === "partial" && args[0]?.k === "own") return { ...args[0], vars: new Map([...(args[0].vars ?? []), ...args[0].params.slice(0, args.length - 1).map(([a, z], i) => [/^\s*(\w+)/.exec(args[0].u.bare.slice(a, z))?.[1], args[i + 1]]), ...keyworded]) };
  const lib = f?.k === "lib" ? f.name : [of?.k === "lib" ? of.name : (of?.lib ?? path), name].filter(Boolean).join(".");
  if (!c.go && /^hmac\.(?:new|digest)$/.test(lib)) {
    const key = args[0] ?? keyworded.get("key") ?? ANY;
    return digestMade(key, every.filter((v) => v !== key), s, c);
  }
  if (!c.go && /b64encode$/.test(name ?? "") && args[0]?.k === "conf") return args[0];
  // (`"sha256={}".format(digest)`, `"".join(["sha256=", digest])`)
  const written = !c.go && /^(?:format|join)$/.test(name ?? "") && of?.k === "val" ? every.flatMap((v) => v.items ?? [v]).find((v) => v.mac) : null;
  if (written) return written;
  if (every.some((v) => v.mac)) {
    if (!/^(?:str|bytes)$/.test(name) && f?.k !== "own" && f?.k !== "kind" && !(of && ownOf(of, name, path, s, c))) {
      const other = (v) => (SAME_KEY.test(name) ? (args.find((o) => o !== v) ?? ANY) : null);
      for (const [i, v] of args.entries()) args[i] = madeFrom(v, other(v));
      for (const [k, v] of keyworded) keyworded.set(k, madeFrom(v));
      every = [...args, ...keyworded.values()];
    }
  }
  // (`VerifyKey(bytes.fromhex(sent))`: whoever sends the key can sign with it)
  if (!c.go && /(?:^|\.)(?:VerifyKey|from_public_bytes)$/.test(lib) && args[0]?.made && !args[0].kept && !args[0].found) return args[0];
  // (`needs`: in what a handler depends on it raises as well, and what that gives back then is known)
  if (!c.go && (!c.handler || c.needs) && CHECKS_SIGNED.test(lib)) throw (c.asked = true), turnsDown("signature");
  const sums = !!c.made && !c.go && counted(of, name ?? "", path, every);
  const tally = (v) => (sums === !!v.counts ? v : { ...v, counts: sums });
  // (`keys.need(token)` with a keys.py beside it, `store.find(token)`: read like any other function of the project)
  // (Django: `Token.objects.get(key=None)` finds none either, and raises)
  if (!c.go && !c.made && RAISES.test(name ?? "") && [...keyworded.values()].some(NO_ONE) && ONE_OF.test(u.bare.slice(Math.max(0, open - 200), open))) throw turnsDown("other");
  const sent = !c.made ? null : of?.made ? of : every.map((v) => madeIn(v, s, c) ?? (!c.go && ASKS_FOR.test(name ?? "") ? (v.held ?? v.sought) : null)).find(Boolean);
  if (sent && !(f?.k === "own") && !(of && !of.made && ownOf(of, name, path, s, c))) {
    const got = madeOut(name ?? "", of, sent, every, {
      open: unsigned(name ?? "", keyworded, s, c),
      his: ((all) => all.length > 0 && all.every((v) => v.says))((of?.sought ? [of.sought] : []).concat(every.flatMap((v) => allMade(v, s, c)))),
      raises: /(?:^|\.)auth$/.test(path ?? "") || keyworded.has("AccessToken"),
      lib,
      text: (i) => ((at) => (at ? u.code.slice(...at) : ""))(argsIn(u, open)[i]),
      before: () => u.bare.slice(Math.max(0, open - 200), open),
      here: u,
    }, c);
    // (`json.Unmarshal(raw, &claims)`, `jwt.ParseWithClaims(raw, claims, key)`: read into it)
    if (got && c.go && /^(?:Unmarshal|Decode|Parse\w*)$/.test(name ?? "")) for (const [a, z] of argsIn(u, open).slice(1, 2)) ((to) => to && s.vars.set(to, got))(/^\s*&?(\w+)\s*$/.exec(u.bare.slice(a, z))?.[1]);
    if (got) return tally(got);
  }
  const ran_ = f ? ran(f, args, keyworded, s, c, name) : memberCall(of, name, args, keyworded, every, s, c, path);
  if (s.followed) return ran_;
  const out = tally(ran_);
  // (`cur.execute("select ... where email = %s", (email,))`, and then `cur.fetchone()`)
  if (c.handler && /^execute$/.test(name ?? "") && /^\w+$/.test(path ?? "") && (out.k === "free" || out.sent)) s.vars.set(path, out);
  // what is answered, and with which status
  const status = (keyworded.get("status_code") ?? keyworded.get("status") ?? args.find((v) => v.k === "val" && v.v >= 200 && v.v < 600 && Number.isInteger(v.v)))?.v;
  if (!c.go) {
    const code = status >= 200 ? status : codeIn(name ?? "");
    return code && !/^(?:get|range|int|len|str|max|min|round)$/.test(name ?? "") ? { ...out, no: code } : out;
  }
  // (`c.ShouldBindJSON(&in)`: what the visitor sent; `db.First(&row)`: what was found)
  if (c.handler) for (const [a, z] of argsIn(u, open)) {
    const to = /^\s*&(\w+)\s*$/.exec(u.bare.slice(a, z))?.[1];
    if (to) s.vars.set(to, /Bind|Decode|Unmarshal|Pars|Read/.test(name ?? "") ? FREE : ANY);
  }
  if (of?.k === "req" || of?.k === "res" || every.some((v) => v.k === "res" || v.k === "req")) {
    if (of?.k === "res" || every.some((v) => v.k === "res") || /^(?:JSON|String|Status|SendStatus|SendString|Send|Redirect|HTML|Render|NoContent|Data|File|Blob|XML|IndentedJSON|Stream|Abort\w+|Attachment)$/.test(name ?? "")) s.wrote = true;
    const code = status ?? (codeIn(u.code.slice(open, close)) || codeIn(name ?? ""));
    if (code) s.no = refused(s, code);
  }
  return out;
}

/** What a visitor wrote, in a value or in a list or a map of them. */
const madeIn = (v, s, c) => (v.made ? v : v.k === "list" || v.k === "tuple" ? v.items.map((i) => madeFrom(i)).find((i) => i.made) : v.k === "dict" && v.pairs ? v.pairs.slice(0, 20).map(([, at]) => at && madeFrom(say(...at, s, c))).find((i) => i?.made) : undefined);
/** All of them, with what a question to a database looks for: `User.id == x_user_id`, `(uid, token)`. */
const allMade = (v, s, c) => (v.held || v.sought ? [v.held ?? v.sought] : v.made ? [v] : v.k === "list" || v.k === "tuple" ? v.items.map((i) => madeFrom(i)).filter((i) => i.made) : v.k === "dict" && v.pairs ? v.pairs.slice(0, 20).map(([, at]) => at && madeFrom(say(...at, s, c))).filter((i) => i?.made) : []);
/** Whether `of.name(...)` is a function of the project's own, which can be followed. */
function ownOf(of, name, path, s, c) {
  if (c.go) return /^(?:any|thing)$/.test(of.k) && !!(of.pkg || of.type) && c.running < 4 && !!goFn(c.x, c.here, name, { type: of.type, pkg: of.pkg, method: !of.pkg });
  if (of.k === "lib") return partOf(of, name, s, c).k === "own";
  return !!ownMethod(of, name, path, c);
}
/** The function of a class of the project's own behind `of.name(...)`, or null. */
const ownMethod = (of, name, path, c) => ((cls) => (cls ? once((c.x.methodOf ??= new Map()), `${cls.u.file}#${cls.from}.${name}`, () => inLine(c.x, cls, name)) : null))(of.k === "inst" || of.k === "kind" ? of.fn : path === "self" ? c.self : null);

/** What raises by itself when a signature is wrong or not there: Stripe's `construct_event`, PyNaCl's `VerifyKey(key).verify`, Svix's `Webhook(secret).verify`, LINE's `parser.parse(body, signature)`. */
const CHECKS_SIGNED = /^(?:stripe\.(?:[\w.]{1,90}\.)?construct_event|(?:nacl|cryptography|svix|standardwebhooks)\.[\w.]{1,90}\.verify|linebot\.[\w.]{1,90}\.(?:parse|handle))$/;
/** Libraries that check a signature before they read, and raise when it is not theirs: `signer.loads(sid)`, `Fernet(key).decrypt(token)`. */
const SIGNED = /itsdangerous|django\.core\.signing|(?<!de)sign(?:er|ing)|fernet|secretbox|aesgcm|aesccm|chacha20poly/i;
/** Libraries that only read a text into values: what the visitor wrote comes out of it again. */
const READS_ONLY = /json(?!_?web)|pickle|yaml|toml|marshal|msgpack|cbor|bson|plist|dill|base64|binascii|codecs|quopri|(?:^|\.)ast\./i;
/** `log.info(token)`, `SEEN.add(token)`, `set_tag("t", token)`: written down, and nobody is turned away by it. `log_in(token)` and `set_current_user(token)` may do more than that. */
const WRITES = /^(?:print\w*|(?:log|debug|info|warn|warning|error|trace|exception|critical|fatal)(?:f|w|ln|s)?|append|add|set|update)$/;
function writesDown(name, path) {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase().split("_").filter(Boolean);
  if (words.length === 1 && words[0] === "bind") return /log/i.test(path ?? "");
  const more = /^(?:append|add|set|update)$/.test(words[0]) ? /^(?:token|jwt|key|cred\w*|current)$/ : /^(?:$)/;
  return WRITES.test(words[0] ?? "") && !words.slice(1).some((w) => more.test(w) || /^(?:in|on|if|or|unless|users?|person|people|member|account|identity|principal|subject|actor|owner|who|me|auth\w*|sessions?|login|customer|admin|roles?|claims?)$/.test(w));
}

/** What is found by an id somebody sent: a row of the app's own, and they chose whose. */
const FOUND = { ...KEPT, says: true, found: true };

/**
 * What a call gives for what a visitor wrote into a header; undefined where the call is read like any other. `call`:
 * { open (it is read, whoever wrote it), his (it is given nothing but what says who somebody is), raises (the library of `auth.get_user`), lib (where the function is from), text (how an argument is written), before (what is written before the call), here (the file) }.
 */
function madeOut(name, of, sent, every, call, c) {
  const v = every.includes(sent) || of?.made ? sent : made("");
  if (call.open) return made("");
  // (`strings.HasPrefix(h, "Bearer ")`: the visitor writes it so)
  if (of?.made && /^(?:startswith|endswith)$/.test(name)) return heldTo(every[0], call.text(0), c);
  if (/^(?:HasPrefix|HasSuffix|CutPrefix|CutSuffix|Contains)$/.test(name)) {
    if (every[0]?.made && every.length > 1) return ((got) => (truth(got) === false ? val(false) : /^Cut/.test(name) ? v : got))(heldTo(every[1], call.text(1), c));
    // (`slices.Contains(keys, token)`, `keys.Contains(token)`: looked for in something of the app's own)
    const all = every.length > 1 ? every[0] : of;
    const text = every.length > 1 ? call.text(0) : (call.lib ?? "");
    if (/prefix|scheme|types?\b|kinds?\b/i.test(text)) return FREE;
    return listHolds(all ?? ANY, v, c, text);
  }
  if (/^(?:EqualFold|len|match|fullmatch|search|MatchString)$/.test(name)) return name === "EqualFold" ? madeIs(...every) : FREE;
  if (!c.go && !of?.made && /^(?:loads|decrypt)$/.test(name) && (SIGNED.test(call.lib) || (name === "loads" && !READS_ONLY.test(call.lib) && !of?.lib && ![...importsIn(call.here).values()].some((i) => i.name === "*" && i.spec === of?.name) && /\b(?:itsdangerous|BadSignature|SignatureExpired|BadTimeSignature)\b/.test(call.here.code)))) throw turnsDown("other");
  if (!c.go && !of?.made && READS_ONLY.test(call.lib) && /^(?:loads?|\w*decode\w*|unpackb?|safe_load|literal_eval|a2b_\w+)$/.test(name)) return v;
  // (`.filter(User.id == x_user_id).filter(User.token == token)`: found by the first, and not by the second)
  const asks = of?.made && of.found && !call.his ? every.find((one) => one.held || one.sought) : null;
  if (asks) return { ...NONE, sought: asks.held ?? asks.sought };
  if (c.go && of?.made && of.found && /^(?:Scan|StructScan|Decode|Err)$/.test(name)) return NIL;
  if (of?.made) return /^(?:get|pop)$/.test(name) ? pieceOf(v, every[0]) : v;
  // (`LEVELS.get(x_role)`, like `LEVELS[x_role]`)
  if (!c.go && name === "get" && of?.k === "dict" && every[0] === sent && (sent.kept || !isMine(sent))) return KEPT;
  // (`ROWS[int(n)]`: a number anybody can try)
  if (/^(?:int|float|Atoi|Parse(?:Int|Uint|Float))$/.test(name)) return { ...v, name: "number" };
  if (/^(?:lower|upper|strip|str|string|byte|bool|UUID|ObjectId|list|Sprint\w*|Trim\w*|To[A-Z]\w*|Fields|Split\w*|Cut\w*|ParseBool|Unmarshal|\w*b64decode|b64_?decode|fromhex|unhexlify|DecodeString|(?:Path|Query)?[uU]nescape|unquote\w*)$/.test(name)) return v;
  // (`USERS[sha256(token).hexdigest()]`: made up as much as before, and no word the visitor could write)
  if (/^(?:sha\d\w*|md5|blake2\w|Sum(?:\d\w*|MD5)?|EncodeToString)$/.test(name)) return { ...made("hashed token"), ...(sent.kept ? { kept: true } : null) };
  // (`uuid.Parse(token)`: of the right form, which anybody can write)
  if (c.go && /^(?:uuid|ulid|xid|ksuid|url|time|mail|netip)\.\w*(?:Parse|From|Valid)\w*$/.test(call.lib)) return v;
  if (c.go && /^Parse(?:WithClaims)?$/.test(name)) return made("", true);
  if (/^(?:getattr|hasattr|isinstance|Join|slices|WithValue|Set|Locals)$/.test(name) || (c.go && /^(?:errors|fmt)\.(?:New|Errorf|Wrap\w*)$/.test(call.lib))) return undefined;
  // (`session.get(User, x_user_id)`: whoever sends the id of somebody finds them)
  if (call.his && !NO_SEARCH.test(name)) return FOUND;
  // (a check that throws throws, and a look-up finds nobody)
  // (SendGrid's `verify_signature(...)` says yes or no)
  if (!c.go && /^verify_?signature$/i.test(name)) return val(false);
  // (`raises`: Supabase's and Cognito's `get_user`)
  if (!c.go && ((/^(?:decode|verify|unsign|validate|authenticate|check|introspect)/i.test(name) && !/rate|limit|quota|throttl/i.test(name)) || (call.raises && name === "get_user"))) throw turnsDown("other");
  // (`Token.objects.get(key=token)`: there is none, and Django raises)
  if (!c.go && isMine(sent) && (/^get_(?:object|one)_or_404$/.test(name) || (RAISES.test(name) && ONE_OF.test(call.before())))) throw turnsDown("other");
  // (`query(User).filter(User.token == token)`: nobody, and it is still a question that `.one()` may be asked of)
  if (every.some((one) => one.held || one.sought)) return { ...NONE, sought: sent };
  if (!writesDown(name, call.lib)) c.handed ??= name ? GIVEN(name) : null;
  return !c.go && ASKS_FOR.test(name) ? { ...NONE, sought: sent } : NONE;
}
/** Django's `Token.objects.get(key=token)`: one of them, or it raises. */
const RAISES = /^a?get$/;
const ONE_OF = /\.objects\.(?:\w{1,40}\([^()]{0,80}\)\s*\.\s*){0,3}a?get$/;
/** The parts of a question to a database, and what raises where nothing is found. */
const ASKS_FOR = /^(?:filter|filter_by|where|select|exec|execute|scalars?|options|limit|order_by|join|unique)$/;
const NEEDS_ONE = /^(?:one|scalar_one|(?:first|one|get)_or_404)$/;
/**
 * Whether a question to a database has one answer whatever it finds: `select(func.count()).where(Hit.token == token)`
 * gives 0 for a token nobody has, and its `.one()` raises for nobody. One that groups has a row for each it finds.
 */
function counted(of, name, path, every) {
  if (name === "group_by") return false;
  if (name === "exists" || (/(?:^|\.)func$/.test(path ?? "") && /^(?:count|sum|total|min|max|avg|array_agg|string_agg|group_concat|json\w{0,10}_agg|bool_(?:or|and)|every|stddev\w{0,5}|variance)$/.test(name))) return true;
  if (/^(?:select|query|with_entities|with_only_columns)$/.test(name)) return every.length > 0 && every.every((v) => v.counts);
  if (/^(?:text|exec|execute|scalars?)$/.test(name) && every.some((v) => v.k === "val" && typeof v.v === "string" && /^\s{0,200}select\s{1,200}(?:(?:coalesce|round)\s{0,20}\(\s{0,20})?(?:count|sum|min|max|avg|exists)\s{0,20}\(/i.test(v.v.slice(0, 1000)) && !/\bgroup\s{1,20}by\b/i.test(v.v.slice(0, 5000)))) return true;
  return !!of?.counts || (/^(?:exec|execute|scalars?|coalesce|round|cast)$/.test(name) && every.some((v) => v.counts));
}
/** Whether it is a key or a token, which nobody can make up: not `uid`, not `x_role`. */
const isMine = (v) => !v.name || isKey(v.name);

const SIGNS_IN = /authenticate|log_?in|sign_?in|passw|credential|verify_?(?:user|code|otp)/i;
/** The verdict of a call on what is known by its name only. */
function byWords(name, every, c) {
  const last = name.split(".").at(-1);
  const nobody = every.some((v) => NO_ONE(v) || ((v.k === "bag" || v.k === "req" || v.k === "store") && personal(name)));
  if (nobody) c.asked = true;
  // (Flask-JWT-Extended reads the request by itself)
  const reads = last === "verify_jwt_in_request" && !every.length;
  if (reads) c.asked = c.sure = true;
  if (reads || (nobody && /^(?:decode\w*|loads|verify_(?:id_token|oauth2_token|firebase_token|session_cookie)|Must[A-Z]\w*)$/.test(last) && !/base64|json/i.test(name))) throw Object.assign(new Flow("throw"), { sent: reads, no: { code: 401, who: true } });
  // (`authenticate(username=..., password=...)`: what was sent is tried, and nobody has to be known for it)
  const sent = c.handler ? every.flatMap((v) => (v.k === "tuple" || v.k === "list" ? v.items : [v])).filter((v) => v.k === "free" || v.sent || (v.k === "bag" && v.name === "free")) : [];
  const looksUp = !every.some(NO_ONE) && !CHECKS_WHO.test(last) && !/current|session|auth/i.test(last);
  if (sent.length && (!nobody || looksUp || SIGNS_IN.test(name) || (sent.some((v) => v.sent) && !every.some(NO_ONE)))) {
    if (!sent.some((v) => v.sent) && !SIGNS_IN.test(name)) return FREE;
    c.tries = (c.tries ?? 0) + 1;
    return SENT;
  }
  if (nobody && CHECKS_WHO.test(last) && personal(name)) {
    const v = { k: "asks" };
    c.pending.push(v);
    return v;
  }
  if (nobody) return NONE;
  return every.some((v) => v.k === "way" || v.way) ? WAY : every.some((v) => v.k === "req" || v.k === "bag" || (v.k === "store" && !c.handler) || v.about) || (!every.length && personal(name)) || asksMay(name, every) ? ABOUT : ANY;
}

/** A function is called. */
function ran(f, args, keyworded, s, c, name) {
  const every = [...args, ...keyworded.values()];
  if (f.k === "next") {
    if (!s.cut) s.on = true;
    return { k: "thing", passed: true };
  }
  if (f.k === "own") return tale(f, args, keyworded, s, c);
  if (f.k === "kind") return { k: "inst", fn: f.fn, name: f.name, args, keyworded };
  if (f.k !== "lib") return NO_ONE(f) ? NONE : byWords(name ?? "", every, c);
  return libraryCall(f.name, args, keyworded, every, s, c);
}

const SAME_KEY = /^(?:compare_digest|ConstantTimeCompare|checkpw|CompareHashAndPassword|safe_str_cmp|constant_time_compare)$/;
function libraryCall(path, args, keyworded, every, s, c) {
  const last = path.split(".").at(-1);
  const [a, b] = args;
  // `store.Get(r, "session")`: a session with nobody in it
  if (c.go && last === "Get" && (a?.k === "req" || (b?.k === "req" && /session/i.test(path)))) return { k: "bag", name: "session", known: true };
  const fn = every.find((v) => v.k === "own" || v.k === "next");
  if (/^(?:HandlerFunc|MiddlewareFunc)$/.test(last) && fn) return fn;
  if (last === "wraps") return { k: "lib", name: "same" };
  if (/^(?:Request|HTTPConnection)$/.test(last) && a?.k === "asgi") return REQ;
  if (last === "same" || last === "async_to_sync" || last === "sync_to_async") return a ?? ANY;
  if (c.handler && a && every.every((v) => !NO_ONE(v)) && SAME_KEY.test(last)) return SENT;
  if (SAME_KEY.test(last)) {
    c.asked = true;
    return { ...(last === "CompareHashAndPassword" ? ERR : val(last === "ConstantTimeCompare" ? 0 : false)), who: every.some(NO_ONE) };
  }
  if (last === "abort" || /^(?:Abort|HTTPAbort)$/.test(last)) throw Object.assign(new Flow("throw", NONE, true), { no: refused(s, a?.k === "val" ? a.v : a?.no) });
  if (/^(?:len|str|bool|any|all|list|set|tuple|frozenset|isinstance|getattr|hasattr|sorted|iter|next|int|string)$/.test(path)) return builtin(path, args, s, c);
  if (/^re\.|^regexp\./.test(path) || path === "path.Match" || path === "filepath.Match") return patterns(last, args);
  if (/^(?:strings|slices|bytes|path)\./.test(path)) {
    if (path === "slices.Contains") return listHolds(a ?? ANY, b ?? ANY, c);
    if (last === "Join") return args.some((v) => v.way || v.k === "way") ? WAY : ANY;
    return wordly(a ?? ANY, last, args.slice(1));
  }
  if (/^errors\.(?:Is|As)$/.test(path) && isNobody(a ?? ANY)) return { ...val(true), who: true };
  if (/^(?:errors|fmt)\.(?:New|Errorf|Wrap\w*)$/.test(path) || /^(?:NewHTTPError|NewError)$/.test(last)) return a?.k === "val" && a.v >= 300 ? { ...ERR, no: a.v } : ERR;
  if (/^(?:OAuth2\w*|HTTPBearer|HTTPBasic|HTTPDigest|APIKey(?:Header|Query|Cookie)|OpenIdConnect)$/.test(last)) return { k: "scheme", name: last };
  if (/(?:^|\.)(?:sessions?\.Default|get_session|GetSession)$/.test(path) && every.some((v) => v.k === "req")) return { k: "bag", name: "session" };
  if (/^(?:getenv|Getenv|LookupEnv)$/.test(last)) return { k: "conf", said: a?.k === "val" ? String(a.v) : "" };
  const v = byWords(path, every, c);
  return v.k === "any" ? { ...v, lib: path, keyworded } : v;
}

function builtin(name, args, s, c) {
  const [a, b, d] = args;
  if (name === "getattr" || name === "hasattr") {
    const v = b?.k === "val" ? (s.props.get(`${a?.at ?? ""}.${b.v}`) ?? partOf(a, String(b.v), s, c)) : ANY;
    return name === "hasattr" ? (NO_ONE(v) ? val(false) : ANY) : v.k === "none" && d ? (d.k === "val" && d.v === null ? NONE : d) : v;
  }
  if (!a) return name === "set" || name === "list" || name === "tuple" ? { k: "list", items: [], open: false } : ANY;
  if (name === "any" || name === "all") {
    const all = a.k === "list" ? a.items.map(truth) : [];
    if (a.k !== "list") return ANY;
    const way = a.items.some((v) => v.k === "way" || v.way) || a.items.length === 0;
    if (all.includes(name === "any")) return val(name === "any", true);
    return a.open || all.includes(null) ? (way ? WAY : graver(...a.items)) : val(name !== "any", true);
  }
  if (name === "isinstance") return NO_ONE(a) ? val(false) : ANY;
  if (name === "bool") return truth(a) === null ? a : val(truth(a), a.way);
  if (name === "len") return a.k === "list" && !a.open ? val(a.items.length) : a.k === "val" && typeof a.v === "string" ? val(a.v.length, a.way) : NO_ONE(a) ? val(0) : ANY;
  if (name === "next" || name === "iter") return a.k === "list" ? (a.items[0] ?? (a.open ? ANY : (b ?? NONE))) : ANY;
  return a;
}

function patterns(last, args) {
  if (/^(?:compile|Compile|MustCompile)$/.test(last)) return { k: "re", source: args[0]?.k === "val" ? args[0].v : null };
  const whole = /^(?:match|fullmatch)$/.test(last);
  const [pattern, text] = args;
  return matched(pattern?.k === "re" ? pattern.source : pattern?.k === "val" ? pattern.v : null, whole, last === "fullmatch", text ?? ANY);
}

function matched(source, start, end, text) {
  const re = typeof source === "string" ? plainRe(`${start ? "^" : ""}(?:${source.replace(/^\(\?i\)/, "")})${end ? "$" : ""}`, /^\(\?i\)/.test(source) ? "i" : "") : null;
  if (NO_ONE(text)) return NONE;
  if (text.k !== "val" || typeof text.v !== "string") return text.k === "way" ? WAY : ANY;
  const hit = fitsOn(re, text.v);
  return hit !== null ? val(hit, true) : text.way ? WAY : ANY;
}

/** What a text is asked: `path.startswith(("/login", "/public"))`, `strings.HasPrefix(path, "/api")`. */
function wordly(v, name, args) {
  const [a] = args;
  if (NO_ONE(v)) return /^(?:startswith|endswith|HasPrefix|HasSuffix|Contains|EqualFold)$/.test(name) ? { ...val(false), nobody: true } : NONE;
  if (v.k === "conf") return v;
  if (v.k !== "val" || typeof v.v !== "string") return v.k === "way" || a?.way ? WAY : v.k === "free" ? v : ANY;
  const list = !a ? [] : a.k === "list" ? a.items : [a];
  const test = (is) => {
    const each = list.map((x) => (x.k === "val" ? is(String(x.v)) : null));
    return each.includes(true) ? val(true, true) : each.includes(null) || a?.open ? (v.way ? WAY : ANY) : val(false, true);
  };
  const one = a?.k === "val" ? String(a.v) : null;
  if (/^(?:startswith|HasPrefix)$/.test(name)) return test((x) => v.v.startsWith(x));
  if (/^(?:endswith|HasSuffix)$/.test(name)) return test((x) => v.v.endsWith(x));
  if (/^(?:Contains|includes|count)$/.test(name)) return test((x) => v.v.includes(x));
  if (name === "EqualFold") return test((x) => v.v.toLowerCase() === x.toLowerCase());
  if (/^(?:lower|ToLower|casefold)$/.test(name)) return val(v.v.toLowerCase(), v.way);
  if (/^(?:upper|ToUpper)$/.test(name)) return val(v.v.toUpperCase(), v.way);
  if (/^(?:rstrip|TrimRight|TrimSuffix|removesuffix)$/.test(name)) return one !== null ? val(v.v.endsWith(one) ? v.v.slice(0, v.v.length - one.length) : v.v, v.way) : v;
  if (/^(?:removeprefix|TrimPrefix)$/.test(name)) return one !== null ? val(v.v.startsWith(one) ? v.v.slice(one.length) : v.v, v.way) : v;
  if (/^(?:lstrip|TrimLeft)$/.test(name)) return one !== null && one.length === 1 ? val(v.v.replace(new RegExp(`^[${one.replace(/[\]\\^-]/g, "\\$&")}]+`), ""), v.way) : v;
  if (/^(?:strip|Trim)$/.test(name) && one !== null && one.length === 1) {
    let [i, j] = [0, v.v.length];
    while (i < j && v.v[i] === one) i++;
    while (j > i && v.v[j - 1] === one) j--;
    return val(v.v.slice(i, j), v.way);
  }
  if (/^(?:strip|TrimSpace|Clean|String|format|decode|encode)$/.test(name)) return v;
  if (/^(?:split|Split)$/.test(name) && one) return { k: "list", items: v.v.split(one).map((t) => val(t, v.way)), open: false };
  return v.way ? WAY : ANY;
}

/** `of.name(...)` */
function memberCall(of, name, args, keyworded, every, s, c, path) {
  if (of.k === "lib") {
    const f = partOf(of, name, s, c);
    return f.k === "lib" ? libraryCall(f.name, args, keyworded, every, s, c) : ran(f, args, keyworded, s, c, name);
  }
  const [a, b] = args;
  if (of.k === "next") return ran(of, args, keyworded, s, c, name);
  if (path === "self" && /^(?:app|get_response)$/.test(name)) return ran(NEXT, args, keyworded, s, c, name);
  if (of.k === "req") {
    if (name === "Next") return ran(NEXT, args, keyworded, s, c, name);
    if (/^Abort/.test(name)) {
      s.cut = true;
      return ANY;
    }
    if (name === "Request" || name === "Clone" || name === "WithContext") return of;
    if (/^(?:Path|FullPath|OriginalURL|get_full_path|build_absolute_uri)$/.test(name)) return seenWay(c, c.full);
    if (name === "Method") return seenWay(c, c.method);
    if (name === "Context" || name === "Locals" || name === "UserContext") return a?.k === "val" ? drawn({ name: "headers" }, String(a.v), c) : { k: "store" };
    if (/^(?:Cookies?|get_signed_cookie|BasicAuth|MustGet)$/.test(name)) {
      c.asked = true;
      return c.made && /^(?:Cookies?|BasicAuth)$/.test(name) ? sentAs(a?.k === "val" ? a.v : "auth", c) : NONE;
    }
    // (fiber's `c.Get` reads a header; gin's and echo's what a middleware has put there)
    if (/^(?:GetHeader|Get|get|GetReqHeaders|GetString|GetUint|GetInt|GetBool)$/.test(name)) return got(drawn({ name: "headers", sent: name === "GetHeader" || (name === "Get" && /gofiber\/fiber/.test(c.here.code)) }, a?.k === "val" ? String(a.v) : null, c), b, c);
    if (/^(?:Set|SetCookie|Header|JSON|String|Status|SendStatus|Redirect|HTML|Render|NoContent|Data)$/.test(name)) return ANY;
    if (/^(?:Param|Params|Query|QueryParam|DefaultQuery|PostForm|FormValue|PathValue)$/.test(name)) return c.made && SAYS_ID.test(a?.v ?? "") ? sentAs(a.v, c) : KNOWN.test(a?.v ?? "") ? SENT : FREE;
    if (c.handler && /^(?:get_json|json|form|body|get_data|Body|(?:Should)?Bind\w*|BodyParser)$/.test(name)) return FREE;
    if (c.handler && name === "Cookie" && a?.k !== "val") return ANY;
    if (/^is_authenticated|^user_is/.test(name)) return val(false);
    return byWords(name, every, c);
  }
  if (of.k === "store") return /^(?:Value|get|Get|pop)$/.test(name) ? (a?.k === "val" ? got(drawn({ name: "headers" }, String(a.v), c), b, c) : c.handler ? ABOUT : NONE) : ANY;
  if (of.k === "bag") return /^(?:get|Get|GetString|GetInt|getlist|pop|Values)$/.test(name) ? got(drawn(of, a?.k === "val" ? String(a.v) : null, c), b, c) : ANY;
  if (of.k === "dict") return name === "get" ? drawnBy(of, a ?? ANY, s, c) : ANY;
  if (of.k === "list") return name === "Contains" || name === "__contains__" ? listHolds(of, a ?? ANY, c) : ANY;
  if (of.k === "re") return matched(of.source, /^(?:match|fullmatch)$/.test(name), name === "fullmatch", a ?? ANY);
  if (of.k === "blank") return /^is_|^has_/.test(name) ? GUEST(name) : NONE;
  if (of.sought && !of.counts && NEEDS_ONE.test(name) && isMine(of.sought)) throw turnsDown("other");
  if (NO_ONE(of)) return of.sought ? of : wordly(of, name, args);
  if (of.k === "inst" || of.k === "kind" || path === "self") {
    const fn = ownMethod(of, name, path, c);
    if (fn) {
      // (a `@staticmethod` is not handed the object, and `Desk.check(desk, token)` names it)
      const over = marksOver(fn.u, fn.at);
      const method = !/@staticmethod\b/.test(over) && (of.k !== "kind" || /@classmethod\b/.test(over));
      return tale({ ...ownOr(fn, c), method, me: c.made && of.k === "inst" ? of : null }, args, keyworded, s, c);
    }
  }
  // `store.Get(r, "session")`: a session with nobody in it
  if (c.go && name === "Get" && a?.k === "req") return { k: "bag", name: "session", known: true };
  // `sessions.GetString(r.Context(), "user_id")`, `sessions.Exists(r.Context(), "user_id")`
  if (c.go && a?.k === "store" && b?.k === "val" && /session/i.test(path ?? "")) {
    const v = /^(?:Get|Pop|Exists)/.test(name) ? drawn({ name: "session" }, String(b.v), c) : ANY;
    return name === "Exists" && v.k === "none" ? { ...val(false), who: true } : v;
  }
  if (c.go && /^[A-Za-z]/.test(name)) {
    const fn = of.k === "any" || of.k === "thing" ? goFn(c.x, c.here, name, { type: of.type, pkg: of.pkg, method: !of.pkg }) : null;
    if (fn && c.running < 4) return tale(ownOr(fn, c), args, keyworded, s, c);
  }
  if (c.handler && every.some((v) => v.sent)) return SENT;
  if (c.handler && of.k === "free" && a?.k === "val" && /^(?:get|Get|pop)$/.test(name)) return KNOWN.test(String(a.v)) ? SENT : FREE;
  if ((of.k === "val" && typeof of.v === "string") || of.k === "conf" || of.k === "way" || of.k === "free") return wordly(of, name, args);
  const v = byWords(name, every, c);
  return of.about && v.k === "any" ? of : v;
}

/** The decorators over a function of Python, with the comments and the empty lines between them. */
function marksOver(u, at) {
  let from = u.bare.lastIndexOf("\n", at - 1) + 1;
  for (let n = 0, open = false; from > 0 && n < 30; n++) {
    const up = u.bare.lastIndexOf("\n", from - 2) + 1;
    const text = u.bare.slice(up, from).trim();
    // (`@cached(` over three lines: read from its last one up)
    if (/^\)/.test(text)) open = true;
    if (/^@/.test(text)) open = false;
    else if (text && !open) break;
    from = up;
  }
  return u.bare.slice(from, at);
}

const got = (v, other, c) => {
  if (v.k === "none") c.asked = true;
  return v.k === "none" && other && !(other.k === "val" && !other.v) ? other : v;
};
/** The function a class gives under a name, in this class or in the one above it. */
export const inClass = (cls, name) => once((cls.u.inClass ??= new Map()), `${cls.from}.${name}`, () => classPart(cls, name));
function classPart(cls, name) {
  const m = new RegExp(`\\n([ \\t]+)(?:async[ \\t]+)?def[ \\t]+${name}[ \\t]*\\(`).exec(cls.u.bare.slice(cls.from, cls.to));
  if (!m) return null;
  const from = cls.from + m.index + 1;
  const open = from + m[0].length - 2;
  return { u: cls.u, name, at: from + m[1].length, from, to: blockEnd(cls.u.bare, cls.u.pair[open] > 0 ? cls.u.pair[open] : open, m[1].length), params: "" };
}

/** Goes through a function of the project's own and gives what it gives. */
export function tale(f, args, keyworded, s, c) {
  if (f.k !== "own") return ANY;
  if (c.running > 8) return byWords(f.name ?? "", [...args, ...keyworded.values()], c);
  const names = f.params.map(([a, z]) => /^\s*\*{0,2}(\w+)/.exec(f.u.bare.slice(a, z))?.[1] ?? "");
  const me = !c.go && (f.method ?? (names[0] === "self" || names[0] === "cls")) ? names.shift() : null;
  const vars = new Map(f.vars ?? []);
  if (me && f.me) vars.set(me, f.me);
  names.forEach((n, i) => {
    const range = f.params[f.params.length - names.length + i];
    const eq = c.go ? -1 : outside(f.u, ...range, "=");
    vars.set(n, args[i] ?? keyworded.get(n) ?? (eq >= 0 ? say(f.u, eq + 1, range[1], { vars: new Map(), props: new Map() }, c) : ANY));
  });
  const given = c.made && [...args, ...keyworded.values()].some((v) => madeIn(v, s, c));
  let out;
  try {
    out = followsOut(f, vars, s, c);
  } catch (e) {
    if (e instanceof Flow || !given) throw e;
    return unfollowed(f, c, e);
  }
  if (given) c.last = f.name || "a function";
  const { ends, on } = out;
  const back = ends.filter((e) => e.type !== "throw");
  s.followed = true;
  if (!back.length) throw Object.assign(new Flow("throw", NONE, ends.some((e) => e.http)), { no: ends.find((e) => e.no)?.no });
  if (c.go && c.handler) s.no = back.every((e) => e.no ?? e.s.no) ? (back[0].no ?? back[0].s.no) : undefined;
  if (c.go) s.wrote ||= back.every((e) => e.s.wrote);
  // (what a password check of the project's own gives hangs on what was sent)
  const all = back.map((e) => (c.handler && !s.sent && e.s.sent && back.length > 1 ? (e.v.k === "tuple" ? { k: "tuple", items: e.v.items.map(() => SENT) } : SENT) : e.v));
  for (const e of back) for (const [k, v] of e.s.props) s.props.set(k, s.props.has(k) && back.length > 1 ? either(s.props.get(k), v, "any") : v);
  s.on = on;
  s.cut ||= back.every((e) => e.s.cut);
  const one = (list) => list.reduce((a, b) => (a === b ? a : { ...either(a, b, a.k === "way" || b.k === "way" || c.unread ? "way" : "any"), ...(a.nobody && b.nobody ? { nobody: true } : null) }));
  if (!all.every((v) => v.k === "tuple")) return one(all);
  return { k: "tuple", items: all[0].items.map((_, i) => one(all.map((v) => v.items[i] ?? ANY))) };
}

/**
 * What a function of the project's own gives for something made up where it could not be followed to its end. As with a
 * library's, nobody is found by it, and `handed` says that it was not read; one that is named after a check and turns
 * somebody away is one. Where there are no steps left the rest cannot be followed either, and `lost` keeps its name.
 */
function unfollowed(f, c, e) {
  const text = f.fn ? f.u.code.slice(f.fn.from, f.fn.to) : "";
  const checks = !c.go && CHECKS_WHO.test(f.name ?? "") && /\braise\b|\babort\s*\(/.test(text);
  if (!checks) c.lost ??= f.name || "a function";
  if (!(e instanceof Lost) || c.steps > 5000 || c.forks > 60) throw e;
  if (checks) throw turnsDown("other");
  // (Go: `return t, nil` and nothing else, however long it is)
  const gives = c.go ? [...text.matchAll(/\breturn\b([^\n]{0,300})/g)] : [];
  if (gives.length && gives.every((m) => /(?:^|,)\s*nil\s*$/.test(m[1]))) return made("");
  c.handed ??= GIVEN(f.name || "a function");
  return NONE;
}
const GIVEN = (name) => `${name}() is given what was sent`;
/** The same for a guard that could not be followed to its end, or null: it was not lost in a function that was given something made up, nor were its steps used up there. */
const lostIn = (c) => ((name) => (name ? GIVEN(name) : null))(c.lost ?? (c.steps > 5000 || c.forks > 60 ? c.last : null));

/** The ends of a function: [{ type, v, s }]. */
function followsOut(f, vars, s, c) {
  if (f.lost) throw new Lost();
  const ends = [];
  c.running++;
  try {
    const last = goes(f.body, f.u, { vars, props: s.props === undefined ? new Map() : new Map(s.props), on: s.on ?? false, cut: s.cut ?? false, who: s.who, maybe: s.maybe, sent: s.sent, wrote: s.wrote ?? false, no: s.no }, c, ends);
    if (last) ends.push({ type: "fall", v: NIL, s: last });
  } finally {
    c.running--;
  }
  const on = new Set(ends.filter((e) => e.type !== "throw").map((e) => e.s.on));
  return { ends, on: on.size === 1 ? [...on][0] : null };
}

/** What FastAPI hands to a function: its own dependencies, the request, a header. */
function handedTo(f, c) {
  const vars = new Map();
  for (const range of f.params) {
    const name = /^\s*\*{0,2}(\w+)/.exec(f.u.bare.slice(...range))?.[1];
    if (name && name !== "self" && !f.vars?.has(name)) vars.set(name, oneParam(f.u, range, name, c));
  }
  for (const [k, v] of f.vars ?? []) vars.set(k, v);
  return vars;
}

function oneParam(u, range, name, c) {
  const text = u.bare.slice(...range);
  const dep = needsIn(u, ...range, c)[0];
  if (dep) return answered(dep, c);
  if (/\b(?:Header|Cookie)\s*\(/.test(text)) return c.made ? sentAs(name, c) : /Cookie/.test(text) || personal(name) ? NONE : FREE;
  if (/:\s*(?:\w+\.)?(?:Request|HTTPConnection|WebSocket)\b/.test(text)) return REQ;
  return /^(?:request|req)$/.test(name) ? REQ : c.made && SAYS_ID.test(name) ? sentAs(name, c) : c.handler ? (KNOWN.test(name) ? SENT : FREE) : ANY;
}

/** FastAPI: `me: CurrentUser`, `user: UserDep`, a name for a dependency kept where it was not read. */
const USER_TYPE = /^(?:\w{0,20}(?:Current|Authed|Active|LoggedIn|Admin)\w{0,20}User\w{0,10}|\w{0,20}User(?:Dep|Dependency))$/;
/** `Depends(x)`, `Security(x)` and the names that stand for one, between two places: [{ name, v }]. */
function needsIn(u, from, to, c) {
  const out = [];
  const none = () => ({ vars: new Map(), props: new Map(), on: false });
  const text = u.bare.slice(from, to);
  for (const m of text.matchAll(/\b(?:Depends|Security)\s*\(/g)) {
    const open = from + m.index + m[0].length - 1;
    const arg = argsIn(u, open)[0];
    // (`caller: Caller = Depends()`: the type is what is asked for)
    const type = arg ? null : /(?::|\bAnnotated\[)\s*(?:\w+\.)?([A-Z]\w*)\s*[=,]\s*(?:\w+\.)?$/.exec(text.slice(Math.max(0, m.index - 80), m.index))?.[1];
    const kind = type ? nameOf(u, type, none(), c) : null;
    if (kind?.k === "kind" && inLine(c.x, kind.fn, "__init__")) out.push({ name: type, v: kind, text: "" });
    else if (arg) out.push({ name: /^\s*([\w.]+)/.exec(u.code.slice(...arg))?.[1].split(".").at(-1) ?? "a check", v: say(u, ...arg, none(), c), text: u.code.slice(...arg) });
  }
  // (`user: Member`, and `dependencies=MEMBERS`: what the name stands for)
  for (const m of text.matchAll(/(?::|\bdependencies\s*=)\s*(?:\w+\.)?([A-Z]\w*)\s*(?=$|=|,|\))/g)) {
    const v = nameOf(u, m[1], none(), c);
    const as = v.k === "alias" ? v.fn : setTo(c.x, u, m[1], c);
    if (as && /\b(?:Depends|Security)\s*\(/.test(as.u.bare.slice(as.from, as.to))) out.push(...needsIn(as.u, as.from, as.to, c));
    else if (v.k === "lib" && USER_TYPE.test(m[1])) out.push({ name: m[1], v, text: "", typed: true });
  }
  return out;
}

/** What stands in the brackets of a Python class: the classes it is made from. */
export const basesOf = (c) => /^\s*class\s+\w+\s*\(([^)]*)\)/.exec(c.u.bare.slice(c.from, c.from + 600))?.[1] ?? "";
/** A Python class and the ones it is made from, in the order Python asks them. */
export function classLine(x, view, out = []) {
  if (out.length > 12 || out.some((c) => c.u === view.u && c.from === view.from)) return out;
  out.push(view);
  for (const m of basesOf(view).matchAll(/([A-Z]\w*)\s*(?=,|$)/g)) {
    const up = lookup(x, view.u, m[1]);
    if (up && /\.py$/.test(up.u.file)) classLine(x, up, out);
  }
  return out;
}
/** A function of a Python class or of the ones it is made from. */
const inLine = (x, cls, name) => classLine(x, cls).map((c) => inClass(c, name)).find(Boolean) ?? null;
/** The function that is run for a dependency: itself, the `__call__` of an object, the `__init__` of a class. Null: there is none. */
function runsFor(v, s, c) {
  if (v.k === "own") return v;
  const fn = inLine(c.x, v.fn, v.k === "kind" ? "__init__" : "__call__");
  const f = fn ? ownFn(fn) : null;
  if (f?.k !== "own") return null;
  const vars = new Map([["self", { k: "inst", fn: v.fn, name: v.name }]]);
  const init = v.k === "inst" ? inLine(c.x, v.fn, "__init__") : null;
  if (init) tale({ ...ownFn(init), method: true, vars }, v.args ?? [], v.keyworded ?? new Map(), s, c);
  return { ...f, vars };
}
/** What a dependency gives a stranger; throws where it turns them away. */
function answered(dep, c) {
  const { v } = dep;
  if (v.k === "scheme" || v.k === "none") return c.made && v.k === "scheme" ? made("authorization") : NONE;
  if (/^(?:own|inst|kind)$/.test(v.k)) {
    const f = c.running > 8 ? null : runsFor(v, {}, c);
    if (!f) return v.k === "own" ? NONE : ANY;
    c.needs = (c.needs ?? 0) + 1;
    const { ends } = (() => {
      try {
        return followsOut(f, handedTo(f, c), {}, c);
      } finally {
        c.needs--;
      }
    })();
    const back = ends.filter((e) => e.type !== "throw");
    if (!back.length) throw new Flow("throw", NONE, true);
    c.mixed ||= back.length < ends.length;
    return back.map((e) => e.v).reduce((a, b) => either(a, b, "any"));
  }
  return guestsIn(dep.text) ? NONE : ANY;
}

const guestsIn = (text) => /\b(?:optional\s*=\s*True|auto_error\s*=\s*False)\b/.test(text);

/**
 * Everything a guard in Python or Go is, by what stands there: { as, name, what }, or null when its words must say it.
 * One that turns away who sends nothing is followed once more with a header or a cookie that says anything at all: a
 * guard that lets this in only asks that it is there.
 */
function wordsOut(x, u, d, name, role, run, evidence) {
  const c = following(x, { go: /\.go$/.test(u.file), way: d.way, full: "/", method: d.method, endpoint: d.endpoint ?? null });
  c.passes = (e) => passesFor(role(c), e);
  const all = [];
  const once = (method, full, made) => {
    Object.assign(c, { full, path: full, method, made, handed: null, word: false, lost: null, last: null, steps: 0, deep: 0, running: 0, forks: 0, asked: false, unread: null, pending: [], mixed: false, chosen: false, hazy: false, sure: false, seen: false, names: undefined, idle: 0 });
    let ends;
    try {
      ends = run(c);
    } catch (e) {
      if (e instanceof Flow) ends = [{ type: "throw", s: {} }];
      else if (e instanceof Lost || e instanceof RangeError) return null;
      else throw e;
    }
    if (!ends) return null;
    const how = ends.map((e) => (c.pending.some((v) => !v.tested) ? "stop" : passesFor(role(c), e)));
    const on = how.some((h) => h !== "stop");
    // (where it hangs on what the visitor sends, a stranger sends what lets them on)
    return { ends, on, stops: (how.includes("stop") || how.includes("both") || c.mixed) && !(on && c.chosen && !c.hazy && !c.unread) };
  };
  for (const method of d.method ? [d.method] : ["GET", "POST", "DELETE"]) for (const full of examples(d.address ?? d.way)) {
    const got = once(method, full, false);
    if (!got) return null;
    const { ends, on, stops } = got;
    const { unread, read } = c;
    if (!evidence(c) && !c.sure && !((c.seen || c.asked) && ends.some((e) => (e.no ?? e.s?.no)?.who))) all.push({ as: "nothing", past: on && !stops });
    else {
      const v = { name, as: !on || (stops && !unread) ? "asks" : stops ? "unread" : "lets", what: unread, past: on && !stops };
      const again = v.as === "asks" ? once(method, full, true) : null;
      const unknown = again ? c.handed : lostIn(c);
      all.push(again ? (!again.on || again.stops ? v : unknown ? { name, as: "unread", what: unknown } : { name, as: "lets", past: true, why: onlyThere(c) }) : v.as === "asks" && unknown ? { name, as: "unread", what: unknown } : v);
    }
    if (!read) break;
  }
  return { ...leastOf(all), past: all.every((v) => v.past) };
}

function passesFor(role, e) {
  if (e.type === "throw") return "stop";
  if (role === "before") return e.type === "fall" || truth(e.v) === false ? "on" : "stop";
  if (role === "need") return "on";
  if (role === "gin") return e.s.on === true || !e.s.cut ? "on" : "stop";
  return e.s.on === null ? "both" : e.s.on ? "on" : "stop";
}

/** What a guard says of itself: its words, as `turnsAway` reads them. */
function wordsFor(x, fn) {
  let s = null;
  return (c) => {
    s ??= shown(x, [segOf(fn.u, fn.from, fn.to, { params: fn.params ?? "" })], 2);
    const text = fn.u.code.slice(fn.from, fn.to);
    // (sent to "/login": somebody is asked who they are)
    return !!turnsAway(s, text) || ((s.refuses || /Redirect\w*\s*\(/.test(text)) && (c.asked || c.seen)) || /[rR]edirect\w*\s*\([^;\n]{0,80}["'][^"'\s]{0,60}\/(?:log|sign)[-_]?in\b/.test(text);
  };
}

export const starts = () => ({ vars: new Map(), props: new Map(), on: false, cut: false });

/** A Go middleware by the function that makes it, or null: not one, or one this reader does not know. `given`: the texts it is made with. */
export function goGuard(x, fn, d, given = []) {
  const HANDLER = /\b(?:http\.Handler(?:Func)?|(?:echo|fasthttp)\.\w*Handler\w*|func\s*\([^()]*(?:Request|Context|Ctx)[^()]*\))/;
  const CONTEXT = /\*?\b(?:gin|echo|fiber)\.(?:Context|Ctx)\b/;
  const run = (c) => {
    let f = ownFn(fn);
    let wraps = false;
    for (let n = 0; n < 4 && f?.k === "own"; n++) {
      const types = f.params.map(([a, z]) => f.u.code.slice(a, z));
      const s = starts();
      if (types.some((t) => (/\*http\.Request\b/.test(t) || CONTEXT.test(t)) && !/\bfunc\s*\(/.test(t))) {
        c.role = types.some((t) => /gin\.Context/.test(t)) ? "gin" : "next";
        if (c.role === "next" && !wraps && !/fiber\.Ctx/.test(types.join())) return null;
        const vars = new Map(f.vars ?? []);
        for (const t of types) vars.set(/^\s*(\w+)/.exec(t)?.[1] ?? "", /Request\b|Context|Ctx/.test(t) ? REQ : RES);
        return followsOut(f, vars, s, c).ends;
      }
      // (`a, b string`: a name with no type of its own)
      const args = types.map((t, i) => (HANDLER.test(t) || /^\s*(?:next|handler|h)\b/.test(t) ? NEXT : !n && given[i] !== undefined ? val(given[i]) : /secret|jwt|key|token|cfg|config|store/i.test(t) ? { k: "conf" } : ANY));
      wraps ||= args.includes(NEXT);
      f = tale(f, args, new Map(), s, c);
    }
    return null;
  };
  return wordsOut(x, fn.u, d, fn.name, (c) => c.role, run, wordsFor(x, fn));
}

/** Whether the function at `from` (`Skipper: func(c echo.Context) bool { ... }`) leaves this address alone: true, false, or null (not read). */
export function goSpares(x, u, from, to, d) {
  const c = following(x, { go: true, way: d.way, method: d.method ?? "GET" });
  c.full = c.path = examples(d.address ?? d.way)[0];
  const comma = outside(u, from, to, ",");
  const close = outside(u, from, to, "}");
  try {
    const f = say(u, from, comma > 0 ? comma : close > 0 ? close : to, starts(), c);
    return f.k === "own" ? truth(tale(f, f.params.map(() => REQ), new Map(), starts(), c)) ?? null : null;
  } catch (e) {
    if (e instanceof Flow || e instanceof Lost || e instanceof RangeError) return null;
    throw e;
  }
}

/** A Python guard written as a function or a class: `role` says what it stands for. */
export function pyGuard(x, g, d) {
  const { fn, role } = g;
  // (`@bp.before_request` over `@login_required`: what stands around the function is asked first)
  for (const [from, to] of g.marks ?? []) if (pyDecorator(x, { u: fn.u, from, to }, d)?.as === "asks") return { as: "asks", name: fn.name };
  const cls = /^\s*class\b/.test(fn.u.bare.slice(fn.from, fn.from + 60));
  // (a Django class may have `__call__`, which only hands on, and ask in `process_view`)
  const parts = cls ? ["dispatch", "__call__", "process_request", "process_view", "before_request"].map((n) => inClass(fn, n)).filter(Boolean) : [fn];
  const part = parts.find((p) => parts.length > 1 && turnsAway(shown(x, [segOf(p.u, p.from, p.to, { params: p.params ?? "" })], 1), p.u.code.slice(p.from, p.to))) ?? parts[0];
  if (!part) return null;
  const as = /^process_|^before_/.test(part.name) ? "before" : role;
  const run = (c) => {
    const s = starts();
    c.self = cls ? fn : null;
    const self = { k: "inst", fn, name: fn.name };
    if (cls) {
      const init = inClass(fn, "__init__");
      if (init) tale({ ...ownFn(init), method: true, vars: new Map([["self", self]]) }, g.args?.args(c) ?? [], g.args?.named(c) ?? new Map(), s, c);
    }
    let f = fn.lambda ? say(fn.u, fn.from, fn.to, s, c) : ownFn(part);
    if (f.k !== "own") return null;
    let vars = new Map([["self", self]]);
    const bind = () => {
      const names = f.params.map(([a, z]) => /^\s*\*{0,2}(\w+)/.exec(f.u.bare.slice(a, z))?.[1] ?? "").filter((n) => n !== "self");
      if (names[0] === "scope") vars.set("scope", { k: "asgi" }).set("receive", ANY).set("send", ANY);
      else names.forEach((n, i) => vars.set(n, i === 0 && as !== "before" ? REQ : /^(?:call_next|next|handler|get_response)$/.test(n) ? NEXT : n === "request" ? REQ : n === "view_func" ? WAY : ANY));
      return names;
    };
    const names = bind();
    // Django: `def middleware(get_response): def inner(request): ...; return inner`
    if (!cls && names[0] === "get_response") {
      f = tale(f, [NEXT], new Map(), s, c);
      if (f.k !== "own") return null;
      vars = new Map(f.vars ?? []);
      bind();
    }
    return followsOut(f, vars, s, c).ends;
  };
  return wordsOut(x, fn.u, d, fn.name, () => as, run, wordsFor(x, part));
}

/** One decorator of a Python function: what stands behind its "@". */
export function pyDecorator(x, g, d) {
  const { u, from, to } = g;
  const path = (/^\s*([\w.]+)/.exec(u.code.slice(from, to))?.[1] ?? "").split(".");
  const name = path.at(-1);
  const fn = path.length > 1 ? member(x, u, path.at(-2), name) : lookup(x, u, name);
  if (!fn && /^(?:user_passes_test|permission_required|(?:superuser|group|staff(?:_member)?|roles?|scopes?|member|owner)_required)$/.test(name)) {
    // Django: the test is asked of an AnonymousUser, and a guest it says yes to gets in
    const by = name === "user_passes_test" ? argsIn(u, u.bare.indexOf("(", from))[0] : null;
    const run = (c) => {
      const s = starts();
      c.asked = true;
      const got = tale(say(u, ...by, s, c), [USER], new Map(), s, c);
      const yes = truth(got);
      // (`lambda u: u.is_staff or settings.OPEN`: something else may let a guest in)
      if (yes === null && !got.about) c.unread = asShown(u.code.slice(...by));
      return [...(yes === false ? [] : [{ type: "ret", v: NONE, s: { ...s, on: true } }]), ...(yes ? [] : [{ type: "throw", s }])];
    };
    return (by && wordsOut(x, u, d, name, () => "next", run, () => true)) ?? { as: "asks", name };
  }
  if (!fn) return !GUARD.test(name) || ONLY_NOTES.test(name) || NO_GUARD.test(name) ? NOTHING : { as: guestsIn(u.code.slice(from, to)) ? "lets" : "asks", name };
  const run = (c) => {
    const s = starts();
    const made = say(u, from, to, s, c);
    if (made.k !== "own") return null;
    const f = tale(made, [NEXT], new Map(), s, c);
    if (f.k !== "own") return f.k === "next" ? [{ type: "ret", v: NONE, s: { ...s, on: true } }] : null;
    const vars = new Map(f.vars ?? []);
    f.params.forEach(([a, z], i) => {
      const n = /^\s*(\*{0,2})(\w+)/.exec(f.u.bare.slice(a, z));
      if (n) vars.set(n[2], !n[1] && (/^(?:request|req)$/.test(n[2]) || (i === 0 && /django/.test(f.u.code.slice(0, 3000)))) ? REQ : ANY);
    });
    return followsOut(f, vars, s, c).ends;
  };
  const v = wordsOut(x, u, d, name, () => "next", run, wordsFor(x, fn));
  if (v || !/^\s*(?:async\s+)?def\b/.test(fn.u.bare.slice(fn.from, fn.from + 40))) return v && { ...v, fn };
  // one that could not be followed: by its words, and never as a sign-in when it looks at the address or the method
  const text = fn.u.code.slice(fn.from, fn.to);
  if (!turnsAway(shown(x, [fn], 1), text)) return null;
  const what = /\brequest\.(?:path|full_path|endpoint|blueprint|method|url)\b/.exec(text)?.[0];
  return { as: what ? "unread" : "asks", name, what, fn };
}

/** What a Python function asks for in its own signature: a verdict for each `Depends(...)`. */
export function pyNeeds(x, u, from, to, d) {
  const probe = following(x, { way: d.way, full: d.way, method: d.method ?? "GET" });
  let list = [];
  try {
    list = needsIn(u, from, to, probe);
  } catch (e) {
    if (!(e instanceof Lost) && !(e instanceof Flow) && !(e instanceof RangeError)) throw e;
    return null;
  }
  return list.map((dep) => {
    const { name, v } = dep;
    const givesPerson = (dep.typed || DEPENDS.test(`Depends(${name}`)) && !ONLY_NOTES.test(name);
    if (v.k === "scheme") return { as: "lets", name };
    if (/^(?:own|inst|kind)$/.test(v.k)) {
      const got = wordsOut(x, u, d, name, () => "need", (c) => {
        const at = needsIn(u, from, to, c).find((o) => o.name === name);
        const s = starts();
        const f = at && runsFor(at.v, s, c);
        return f ? followsOut(f, handedTo(f, c), s, c).ends : null;
      }, wordsFor(x, v.fn));
      // (`Depends(Page)`, a class that is only filled in)
      if (!got && v.k === "kind") return { as: "nothing", name };
      return { ...(got ?? { as: givesPerson ? "asks" : "nothing", name }), fn: v.k === "own" ? v.fn : null };
    }
    if (guestsIn(dep.text) || (v.keyworded && [...v.keyworded].some(([k, on]) => k === "optional" && on.v === true))) return { as: "lets", name };
    return { as: givesPerson ? "asks" : "nothing", name };
  });
}

/**
 * Whether a permission of the project's own (`has_permission`, `test_func`) says yes to a guest: true, false, or null (not
 * read). One that says yes to a header with anything at all in it says so to a guest too, and `d.lets` keeps why.
 */
export function pyAllows(x, cls, fn, d) {
  const first = allowsOnce(x, cls, fn, d, false);
  return first === true || allowsOnce(x, cls, fn, d, true) !== true ? first : true;
}

function allowsOnce(x, cls, fn, d, made) {
  const c = following(x, { way: d.way, method: d.method ?? "GET", self: cls, made });
  c.full = c.path = examples(d.address ?? d.way)[0];
  const f = ownFn(fn);
  if (f.k !== "own") return null;
  const vars = new Map([["self", { k: "inst", fn: cls, name: cls.name, handler: true }]]);
  for (const [a, z] of f.params) if (/^\s*request\b/.test(f.u.bare.slice(a, z))) vars.set("request", REQ);
  try {
    const all = followsOut(f, vars, starts(), c).ends.map((e) => (e.type === "throw" ? false : truth(e.v)));
    if (made && all.length && !c.handed && all.every((t) => t === true)) d.lets = onlyThere(c);
    return all.every((t) => t === false) ? false : all.every((t) => t === true) && !(made && c.handed) ? true : null;
  } catch (e) {
    if (e instanceof Flow) return false;
    if (e instanceof Lost || e instanceof RangeError) return null;
    throw e;
  }
}

/**
 * What a handler itself does with a stranger: "asks" (every way through it that is no mistake ends in being turned away
 * for who they are), "sent" (it tries a password or a code they send, and says 401 or 403 to a wrong one), "unread" (it
 * says so for something that could not be read), "on" (they get an answer), or null: not followed.
 */
export function handlerAsks(x, f, d, made = false) {
  if (f?.k !== "own") return null;
  const go = /\.go$/.test(f.u.file);
  const c = following(x, { go, handler: true, made, way: d.way, method: d.method ?? "GET", endpoint: d.endpoint ?? null });
  c.full = c.path = examples(d.address ?? d.way)[0];
  let ends;
  try {
    const vars = go ? new Map(f.vars ?? []) : handedTo(f, c);
    if (go) for (const [a, z] of f.params) {
      const [, name, type] = /^\s*(\w+)\s+([^]*)/.exec(f.u.code.slice(a, z)) ?? [];
      if (name) vars.set(name, /Request\b|Context\b|Ctx\b/.test(type) ? REQ : /Writer/.test(type) ? RES : FREE);
    }
    c.self = f.vars?.get("self")?.fn ?? null;
    ends = followsOut(f, vars, starts(), c).ends;
  } catch (e) {
    if (e instanceof Flow) ends = [{ type: "throw", no: e.no, s: {} }];
    else if (e instanceof Lost || e instanceof RangeError) return made && lostIn(c) ? { as: "unread", what: lostIn(c) } : null;
    else throw e;
  }
  const all = ends.map((e) => ({ e, as: answerOf(e) }));
  const on = all.filter((a) => a.as === "on");
  if (made) return on.length && (on.length === all.length || (c.chosen && !c.hazy && !c.unsure)) ? (c.handed ? { as: "unread", what: c.handed } : { as: "on", why: onlyThere(c) }) : null;
  const no = all.some((a) => a.as === "no");
  const other = all.filter((a) => a.as === "other");
  if (no && !other.length && on.every((a) => a.e.s.known)) return handlerAsks(x, f, d, true) ?? { as: "asks" };
  if (other.some((a) => (a.e.no ?? a.e.s.no).sent) && on.length) return { as: "sent" };
  if (c.unsure || (no && c.pending.length)) return { as: "unread", what: c.unsure };
  return { as: "on", asked: c.asked || c.seen || no };
}

/** Remembers a verdict for one way in: its address, its method and its name are what a guard may ask about. */
export function remembered(x, key, d, read) {
  const memo = (x.verdicts ??= new Map());
  const mine = `${key} ${d.method} ${d.way} ${d.endpoint ?? ""}`;
  if (!memo.has(mine)) memo.set(mine, read());
  return memo.get(mine);
}
