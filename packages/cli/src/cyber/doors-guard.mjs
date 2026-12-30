// For the ways in (doors.mjs): what a check in front of a route does to a stranger, in JavaScript and TypeScript. The
// guard is followed step by step as the request of somebody with no cookie, no token and no session, for one address and
// one method. The answer is "asks", "lets" or "unread", with what it hangs on. Nothing of the project is run, and steps,
// depth and length are bounded. The same for Python and Go: doors-guard-lang.mjs; Java and Kotlin: doors-jvm.mjs.

import {
  ARROW,
  argsIn, bodyAfter, called, CAPTCHA, CHECKS, covers, enclosing, endOf, exported, fileOf, givesItsCheck, GUARD, importsIn, inFront,
  JS, LETS, LIMIT, lookup, matcherRe, member, methodOf, ofPackage, ONLY_NOTES, REFUSES, saysSigned, segOf, shown, shownAt, signsInFront,
  turnsAway, typesAt, unit,
} from "./doors-words.mjs";

// ------------------------------------------------------------------------------------------------ a stranger at a guard

/**
 * A guard in JavaScript is followed step by step, the way somebody who is not signed in goes through it, to one address
 * with one method: no header, cookie or session says who they are, and what looks a token up finds nobody. Nothing is run:
 * the text is read, and what cannot be read is said to be unknown.
 *
 * A value is { k, ... }: `val` known (`v`; `way`: made from the address or the method), `none` nobody or nothing, `blank`
 * a session with nobody in it, `failed` a promise that fails, `asks` a check by its name (it throws, or gives nobody),
 * `err` an error, `thing` something that is there; not known: `who` (hangs on who asks), `free` (the visitor chooses it),
 * `way` (hangs on the address), `any`. The project's own: `fn`, `cls`, `inst`, `map`, `list` (`open`: more in it than was
 * read), `re`, `mod` (a file). `ext`: a library's, by its name and the calls made on it. `req`, `bag` (headers, a query),
 * `res`, `url`, `next`, `settle`: what a guard is handed.
 */
export const val = (v, way = false) => ({ k: "val", v, way });
export const [NONE, BLANK, FAILED, THING, ERR, SOMEBODY, FREE, WAY, ANY, RES, NEXT] = ["none", "blank", "failed", "thing", "err", "who", "free", "way", "any", "res", "next"].map((k) => ({ k }));
/** A session that is there for everybody, with nobody in it; and a library's whole answer, `{ data, error }`, for nobody. */
const EMPTY = { k: "blank", there: true };
const MAYBE = { k: "blank", answer: true, data: EMPTY, error: { k: "err", nobody: true } };
const told = (data, error) => ({ k: "blank", there: true, answer: true, data, error });
const OF_NOBODY = MAYBE.error;
/** What the second stranger sends under every name: they made it up, so it is there, and no look-up knows it. */
const MADE = { k: "free", made: true };
/** What only the right person knows, sent by the visitor (a password, a code, a link's token), and what hangs on it. */
const [SENT, BY_SENT] = [{ k: "free", sent: true }, { k: "any", sent: true }];
const KNOWN_TO_ONE = /^(?:(?:current|old|user)?_?(?:password|passwd|passcode|passphrase)|pass|pwd|pin|otp|totp|code|secret|(?:\w+_)?token|\w+Token|\w*(?:Pin|Code))$/i;
/** What a database's query gives for nobody: a result with no rows, by any of the shapes drivers have. */
const NO_ROWS = { k: "list", items: [], open: false, empty: true };
const QUERIES = /^(?:query|execute|all|unsafe|\$?queryRaw\w*|raw|run|values|findMany|getMany)$/;
/** What a query is put together with: nobody in it, and it gives no rows. */
const BUILDS = /^(?:where|andWhere|orWhere|whereIn|having|select|eq|in|match|contains|filter|(?:inner|left)?[jJ]oin|orderBy|limit|from|find|aggregate|bind)$/;
export const REQ = { k: "req", p: "" };
/** How a step ends: "on" (the request goes on), "throw", "halt" (answered, or never answered), "ret", "loop". */
export class Flow {
  constructor(type, v = NONE, sent = false, more = null) {
    Object.assign(this, { type, v, sent }, more);
  }
}

/** What a promise that fails throws, where it is waited for. */
const failing = ({ last }) => new Flow("throw", last?.v ?? ERR, false, last && { why: last.why, said: last.said, out: last.out });

/** More steps than a guard has, or a text this reader does not know. */
export class Lost extends Error {}

/** Words for what says who somebody is, in the name of a header, a cookie, a property or a function; and what only looks like it. */
const PERSONAL = /user|auth(?!or(?!i[sz]))|session|token|jwt|account|member|identity|principal|admin|role|claim|viewer|bearer|api[-_]?key|secret|credential|passport|customer|sign(?:ed)?[-_]?in|log(?:ged)?[-_]?in|permission|\buid\b|\bsid\b|x-key|password/i;
const IMPERSONAL = /csrf|xsrf|captcha|user-?agent|request-?id|author(?:s|Id|Name)?$/i;
// (`useRuntimeConfig` has no "user" in it)
export const personal = (n) => PERSONAL.test(n.replace(/\buse(?=[A-Z])/g, "")) && !IMPERSONAL.test(n);
/** What somebody may do, asked with no more than the name of it: `has_role("admin")`, `can("delete")`, `checkAccess()`. */
const MAY_DO = /(?:^|[._a-z])(?:[Rr]oles?|[Pp]ermissions?|[Pp]ermitted|[Aa]ccess|[Aa]llowed|[Gg]ranted|[Ee]ntitled|[Pp]rivileges?|[Aa]bility)(?![a-z])|(?:^|[._])(?:[Cc]an|[Cc]annot|[Mm]ay)(?![a-z])/;
export const asksMay = (name, args) => MAY_DO.test(name) && !IMPERSONAL.test(name) && args.every((v) => v.k === "val" && !v.way);
/** Checks of a library that throw, or fail their promise, when there is no token. */
const VERIFIES = /^(?:jwtVerify|verifyIdToken|verifySessionCookie|verifyAccessToken|jwtDecrypt|compactVerify)$/;
export const CHECKS_WHO = /^_?(?:require|ensure|assert|must|verify|protect|authenticate|authori[sz]e|guard|check|validate|enforce|introspect|invariant)/i;
/** What gives the visitor's session or user, or nobody. */
const READS_WHO = /^(?:auth|getServerSession|getServerAuthSession|unstable_getServerSession|getSession\w*|getAuth\w*|getToken|currentUser|getUser\w*|getCurrent\w+|validateRequest|getIronSession|readSession|loadSession|getClaims|serverSupabase(?:User|Session)|safeGetSession|validateSession\w*)$/;
const REFUSED_WORDS = /expired|invalid|missing|unauthori|denied|forbidden|isNot[A-Z]|notAuth/i;
const BANNED_WORDS = /ban(?:ned|s)?(?![a-z])|block|black|suspend|revok|deny_?list|lockout/i;
export const PASSES = /^(?:next|done|cb|callback|proceed|resolve|nextFn|nxt)$/;
export const HOOKS = /^(?:preHandler|onRequest|preValidation|preParsing|beforeHandle|middlewares?|before|use|guards?)$/;

/** Whether a value is true for a stranger: true, false, or null when that is not known. */
export function truth(v) {
  if (v.k === "val") return !!v.v;
  if (v.k === "asks") v.tested = true;
  if (v.of?.k === "asks") v.of.tested = true;
  if (v.far) v.far.tested = true;
  // (`if (!session)`, where a session is there for everybody and only its user is not)
  if (v.there || v.made) return true;
  if (v.k === "none" || v.k === "blank" || v.k === "failed" || v.k === "asks") return false;
  if (v.k === "who" || v.k === "free" || v.k === "way" || v.k === "any" || v.k === "conf" || (v.k === "ext" && v.calls?.length)) return null;
  return true;
}

/** Not known, and it has to do with who is asking. */
export const ABOUT = { k: "any", about: true };
const SURE = ["way", "who", "any", "free"];
/** Of two things not known, the one that decides what may be said. */
export const graver = (...list) => ({ k: SURE.find((k) => list.some((v) => v.k === k)) ?? "any", ...(list.some((v) => v.about) ? { about: true } : null), ...(list.some((v) => v.sent) ? { sent: true } : null) });
const HOLDS = (v) => v.k === "map" || !!v.two;
const same = (a, b) => a === b || (a.k === "val" && b.k === "val" && a.v === b.v);
// (`{ ok: false }` in two places, or `{ ok: false }` and `{ ok: true }`: what is in them is looked at when it is asked for)
export const either = (a, b, kind) => (same(a, b) ? a : truth(a) === false && truth(b) === false ? NONE : truth(a) && truth(b) ? (HOLDS(a) && HOLDS(b) ? { ...THING, two: [a, b], kind } : THING) : { k: kind, ...(a.about || b.about ? { about: true } : null), ...(a.sent || b.sent ? { sent: true } : null) });

/** The longest address a project's own pattern is tried on, and the most ways of trying it that are allowed. */
const LONGEST = 200;
const MOST_TRIES = 1e7;
/**
 * In how many ways a regular expression can be tried on one address, at most: what stands in a row multiplies, what
 * stands beside a "|" adds up, and a loop around something that can be read in more than one way has no end.
 */
function triesOf(source) {
  let i = 0;
  const branch = (deep) => {
    let sum = 0;
    let row = 1;
    while (i < source.length && source[i] !== ")") {
      if (source[i] === "|") {
        sum += row;
        row = 1;
        i++;
        continue;
      }
      const from = i;
      let own = 1;
      if (source[i] === "(") {
        i++;
        i += /^\?(?:[:=!]|<[=!]|<\w{1,40}>)/.exec(source.slice(i, i + 50))?.[0].length ?? 0;
        own = deep > 20 ? Infinity : branch(deep + 1);
        i++;
      } else if (source[i] === "[") {
        for (i++; i < source.length && source[i] !== "]"; i++) if (source[i] === "\\") i++;
        i++;
      } else i += source[i] === "\\" ? 2 : 1;
      const atom = source.slice(from, i);
      const q = /^(?:([*+?])|\{(\d{1,4})(,(\d{0,4}))?\})\??/.exec(source.slice(i, i + 14));
      if (q) {
        i += q[0].length;
        const most = q[1] === "?" ? 1 : q[1] || (q[3] && !q[4]) ? LONGEST : Math.min(LONGEST, +(q[4] ?? q[2]));
        // (`[^/]+/`: a part of an address, which ends in one place only)
        const part = /^(?:\[\^\\?\/\]|\\[wd]|\[(?:\\[wd]|[\w-])+\])$/.test(atom) && /^\)*(?:\\?\/|\$|$)/.test(source.slice(i, i + 40));
        if (q[1] === "?") own += 1;
        else if (q[2] && !q[3]) own **= most;
        else own = own > 1 ? (most <= 3 ? (own + 1) ** most : Infinity) : part ? 1 : most;
      }
      row *= own;
    }
    return sum + row;
  };
  const all = branch(0);
  return i < source.length ? Infinity : /^\(?(?:\?:)?\^/.test(source) ? all : all * LONGEST;
}

/** A regular expression of the project's that cannot run for ever on a short address, or null. */
export function plainRe(source, flags = "") {
  if (source.length > 1000 || /\\[1-9k]|\(\?<[=!]/.test(source) || triesOf(source) > MOST_TRIES) return null;
  try {
    return new RegExp(source, flags.replace(/[^imsu]/g, ""));
  } catch {
    return null;
  }
}

/** Whether a pattern fits: true, false, or null when it could not be read or the text is no address. */
export const fitsOn = (re, text) => (re && text.length <= LONGEST ? re.test(text) : null);

export const ws = (u, i) => {
  while (i < u.bare.length && /\s/.test(u.bare[i])) i++;
  return i;
};

/** The function written at `i`: { k: "fn", u, params: [[from, to]], from, to, block, later }, or null. `to` is its end. */
function fnAt(u, i, end, env) {
  const b = u.bare;
  const head = /^(async\b\s*)?(function\b\s*\*?\s*[\w$]*\s*)?(?:<[^()]{0,120}>\s*)?/.exec(b.slice(i, i + 260));
  const open = i + head[0].length;
  const made = (params, from, block) => ({ k: "fn", u, params, from, to: block ? u.pair[from] + 1 : Math.min(endOf(u, from), end), block, later: !!head[1], env, name: /function\b\s*\*?\s*([\w$]+)/.exec(head[2] ?? "")?.[1] });
  if (b[open] !== "(") {
    const one = head[2] ? null : /^([A-Za-z_$][\w$]*)\s*=>\s*/.exec(b.slice(open, open + 120));
    if (!one) return null;
    const from = open + one[0].length;
    return made([[open, open + one[1].length]], from, b[from] === "{" && u.pair[from] > 0);
  }
  const close = u.pair[open];
  if (close < 0) return null;
  const arrow = head[2] ? null : ARROW.exec(b.slice(close + 1, close + 330));
  if (arrow) {
    const from = close + 1 + arrow[0].length;
    return made(argsIn(u, open), from, b[from] === "{" && u.pair[from] > 0);
  }
  const body = head[2] || (env?.method ?? false) ? bodyAfter(u, close) : -1;
  return body > 0 && u.pair[body] > 0 ? made(argsIn(u, open), body, true) : null;
}

/** The same for a method: `canActivate(context) { ... }`, `use = async (req, res, next) => { ... }`; `from` is its bracket or name. */
function methodFn(u, got, env) {
  let i = got.from;
  if (u.bare[i] !== "(") i += /^[\w$]+\s*[:=]\s*/.exec(u.bare.slice(i, i + 120))?.[0].length ?? 0;
  const f = fnAt(u, i, got.to, { method: true });
  if (!f) return null;
  f.env = env;
  f.later ||= /\basync\s*[\w$]*\s*$|\basync\b[^\n;{}]{0,40}$/.test(u.bare.slice(Math.max(0, i - 60), i));
  f.name = got.name;
  return f;
}

/** Where the statement at `i` ends. */
function after(u, i, end, deep = 0) {
  const b = u.bare;
  if (i >= end || deep > 200) return end;
  const past = (open) => (open >= 0 && u.pair[open] > 0 ? u.pair[open] + 1 : end);
  if (b[i] === "{") return past(i);
  const word = /^(?:async\s+function|[a-z]+)\b/.exec(b.slice(i, i + 40))?.[0] ?? "";
  const body = () => ws(u, past(b.indexOf("(", i)));
  if (word === "if") {
    const k = after(u, body(), end, deep + 1);
    const e = ws(u, k);
    return /^else\b/.test(b.slice(e, e + 5)) ? after(u, ws(u, e + 4), end, deep + 1) : k;
  }
  if (word === "for" || word === "while" || word === "switch") return after(u, body(), end, deep + 1);
  if (word === "do") return past(b.indexOf("(", after(u, ws(u, i + 2), end, deep + 1)));
  if (word === "try") {
    let k = past(b.indexOf("{", i));
    for (let e = ws(u, k); /^(?:catch|finally)\b/.test(b.slice(e, e + 8)); e = ws(u, k)) k = past(b.indexOf("{", e));
    return k;
  }
  // (`if (done) return` with nothing on its line and no ";": what is on the next line is no part of it)
  if (/^(?:return|break|continue)[^\S\n]*(?:\n|$)/.test(b.slice(i, i + 60))) return i + word.length;
  if (/function$/.test(word) || word === "class") return past(b.indexOf("{", word === "class" ? i : (u.pair[b.indexOf("(", i)] ?? i)));
  let e = endOf(u, i);
  while (b[e] === "," && e < end) e = endOf(u, e + 1);
  return Math.min(end, b[e] === ";" ? e + 1 : e);
}

/** One guard being followed: what was set on the way, what was asked, how it could end. */
export const following = (x, o) => ({ x, nobodies: 0, unfit: 0, unfits: new Set(), decides: false, steps: 0, deep: 0, running: 0, trail: [], props: new Map(), side: [], pending: [], far: [], sent: false, split: false, inside: false, out: {}, turned: null, noOne: 0, asked: false, read: false, unread: null, says: null, way: "/", path: "/", full: "/", method: "GET", meta: null, config: null, ...o });
const tick = (c) => {
  if (++c.steps > 12_000 || c.deep > 140) throw new Lost();
};
function put(c, map, key, v) {
  c.trail.push([map, key, map.has(key), map.get(key)]);
  map.set(key, v);
}

function undo(c, mark) {
  while (c.trail.length > mark) {
    const [map, key, had, old] = c.trail.pop();
    if (had) map.set(key, old);
    else map.delete(key);
  }
}

const scope = (up, u = up.u, more = {}) => ({ up, u, vars: new Map(), role: up?.role ?? null, self: up?.self ?? null, ...more });
/** A file's own names, with none of a function's. */
export const fresh = (u) => ({ u, vars: new Map(), up: null, role: null, self: null });
/** Reads something in the code; `failed` says what it is when that is too long, not known here, or ends the request. */
export function reading(run, failed) {
  try {
    return run();
  } catch (e) {
    if (!(e instanceof Lost) && !(e instanceof Flow) && !(e instanceof RangeError)) throw e;
    return failed(e);
  }
}

export const SIGN_IN_WORDS = /\b401\b|[Uu]nauth|UNAUTH|[Ll]og-?_?[Ii]n|[Ss]ign-?_?[Ii]n|LOGIN|SIGN_?IN|[Ss]ession/;
/** Whether what is not known came from asking who it is: a call that was given the request, nobody, or nothing at all. */
const aboutWho = (v, c) => !!v.about || (v.k === "ext" && c.inside ? !!v.calls?.some((call) => call.args.some((a) => a.k === "req") || asksMay(v.path, call.args)) : v.k === "ext" && (!v.calls?.at(-1)?.args.length || personal(v.path) || asksMay(v.path, v.calls.at(-1).args) || v.calls.some((call) => call.args.some((a) => a.k === "req" || a.k === "bag" || amongGiven(a, IS_NOBODY, c)))));

/**
 * A test that could not be decided. Who asks: a stranger is on the side that turns people away. The visitor's own choice:
 * they are on the side that lets them on. The address: both sides are followed, and it is said that it could not be read.
 */
function fork(c, v, env, a, b) {
  const kind = v.k === "conf" || v.k === "ext" ? "any" : v.k;
  c.forked = true;
  const known = c.asked;
  const one = ([run, text]) => {
    const mark = c.trail.length;
    const { sent, out: answers } = c;
    let end;
    if (!c.inside) c.asked = false;
    try {
      end = run();
    } catch (e) {
      if (!(e instanceof Flow)) throw e;
      end = e;
    }
    const set = c.trail.slice(mark).map(([map, key]) => [map, key, map.get(key)]);
    // `about`: the answer has to do with who is asking, and not with a limit, a block list or a setting that is missing
    const out = { end, set, sent: c.sent, out: c.out, how: ending(c, end, env), about: (!c.inside && (known || c.asked)) || SIGN_IN_WORDS.test(text) };
    c.asked ||= known;
    if (out.how === "stop" && !(end.type === "throw" || REFUSES.test(text))) out.how = "soft";
    if (end instanceof Flow) end.out ??= c.out;
    if (c.inside && (end instanceof Flow || c.out.answered !== answers.answered)) out.no = endsLike(c, end instanceof Flow ? end : new Flow("ret"), c.out) === "asks" || (!!v.sent && end?.type === "throw");
    if (out.no) out.how = "stop";
    undo(c, mark);
    c.sent = sent;
    c.out = answers;
    return out;
  };
  const sides = [one(a), one(b)];
  // (what is found by a code that was sent, and the work is not done where it is not there)
  if (v.sent && v.k === "any" && !sides.every((s) => s.out.done)) c.tried = true;
  const order = kind === "free" ? ["on", "yes", "fall", "no", "soft", "stop"] : kind === "who" ? ["stop", "soft", "no", "fall", "yes", "on"] : ["stop", "no", "fall", "yes", "soft", "on"];
  const [ra, rb] = sides.map((s) => order.indexOf(s.how));
  const redo = (s) => {
    for (const [map, key, value] of s.set) put(c, map, key, value);
    c.sent = s.sent;
    c.out = s.out;
    return s.end;
  };
  const end = (r) => {
    if (r instanceof Flow && r.type !== "ret" && r.type !== "loop") throw r;
    return r;
  };
  const shuts = (s) => s.how === "stop" || s.how === "soft";
  const both = (kept, on) => {
    c.split = true;
    c.unread ??= v.name || "a setting";
    c.side.push(kept.end);
    return end(redo(on));
  };
  const about = aboutWho(v, c) && (!c.inside || sides.some((s) => s.no));
  if (about && c.inside) c.asked = true;
  if (c.inside && /^(?:any|free)$/.test(kind) && !about && v.k !== "conf") {
    // in a handler the visitor picks what they send, and a record that is there: only a password or a code is not theirs to pick
    const [no, on] = [sides.find((s) => s.no), sides.find((s) => !s.no)];
    if (no && on) {
      c.shut = true;
      if (v.word && kind === "free") c.keyed = true;
      if (v.sent && no.end instanceof Flow) no.out = no.end.out = { ...no.out, guess: true };
      else if (kind !== "free") c.doubt ??= v.name ?? "";
      // (`if (!allowed(req)) { send(res, 401); }` and on it goes: whether work follows is seen on the side that is turned away)
      return end(redo(v.sent || (kind !== "free" && !(no.end instanceof Flow)) ? no : on));
    }
    const [stays, leaves] = sides[0].end instanceof Flow ? [sides[1], sides[0]] : sides;
    if (leaves.end instanceof Flow && !(stays.end instanceof Flow)) {
      // (`if (!item) return { error: "No such item" }` gives nobody anything, and is no end of its own)
      const nothing = env.role === "inside" && ((kind === "free" && !leaves.out.done && !(leaves.end.v.k === "thing" && !(leaves.end.v.status >= 300))) || leaves.out.answered || endsLike(c, { ...leaves.end, why: "nobody" }, leaves.out) === "asks");
      if (leaves.end.type === "ret" && !nothing) c.side.push(Object.assign(leaves.end, { guess: !!v.sent }));
      return end(redo(stays));
    }
  } else if (v.k === "conf") {
    // a setting is read as one that nobody made: `if (process.env.SKIP_SIGN_IN === "yes") return next()` does not skip,
    // `if (process.env.ASK_SIGN_IN !== "yes") return next()` does, and that is said
    const [unset, set] = v.unset ? sides : [sides[1], sides[0]];
    if (shuts(unset) && !unset.about && !shuts(set)) return end(redo(set));
    if (shuts(set) && !shuts(unset)) return set.about ? (set.end instanceof Flow ? both(set, unset) : end(redo(unset))) : end(redo(unset));
    if (unset.how === "on" && set.how !== "on") return both(unset, set);
  } else if (kind === "any" && !about) {
    // `if (await isBlocked(req.ip)) return res.status(403).end()`: turned away, and not for want of a sign-in
    const [x, y] = sides;
    if (shuts(x) !== shuts(y) && !(shuts(x) ? x : y).about) return end(redo(shuts(x) ? y : x));
  }
  if (kind !== "way" && ra !== rb && !(c.inside && !about && kind === "any")) {
    const s = sides[ra < rb ? 0 : 1];
    if (c.inside && s.end instanceof Flow) s.end.why ??= "nobody";
    return end(redo(s));
  }
  if (kind === "way") c.split = true;
  const flows = sides.filter((s) => s.end instanceof Flow);
  if (flows.length) {
    // (what is left goes on, the other is kept as one of the ways it can end)
    c.side.push(flows[0].end);
    return end(redo(sides.find((s) => s !== flows[0])));
  }
  const had = new Map(sides[0].set.map(([map, key, value]) => [`${key}`, [map, key, value]]));
  for (const [map, key, value] of sides[1].set) {
    const other = had.get(`${key}`);
    had.set(`${key}`, [map, key, either(value, other ? other[2] : map.get(key) ?? NONE, kind)]);
  }
  for (const [map, key, value] of had.values()) put(c, map, key, sides[1].set.some((s) => s[1] === key) ? value : either(value, map.get(key) ?? NONE, kind));
  const [x, y] = sides.map((s) => s.end);
  const got = x && y ? either(x, y, kind) : (x ?? y);
  return v.sent && got && truth(got) === null ? BY_SENT : got;
}

/** Runs one side of a decision that was made because nobody was there (`by`): what ends in it says so. */
function within(c, by, run) {
  if (!by || !c.inside) return run();
  const { turned } = c;
  c.turned = by;
  try {
    const flow = run();
    if (flow instanceof Flow) flow.why ??= by;
    return flow;
  } catch (e) {
    if (e instanceof Flow) e.why ??= by;
    throw e;
  } finally {
    c.turned = turned;
  }
}

const TO_SIGN_IN = /log-?_?in|sign-?_?in|\bauth/i;
const REFUSED = (status) => status === 401 || status === 403;
/**
 * What the end of a handler is for a stranger: "asks" (turned away), "less" (an answer without the rest of it), "on".
 * `out`: what was answered by then: { status, answered, after (more was done after a refusal), skipped, guess }.
 */
function endsLike(c, e, out) {
  const a = out.answered;
  const why = a?.why ?? e.why;
  // (`return { statusCode: 401, body }`, where the answer is an object)
  const { status = out.status ?? (!a && e.v.k === "map" ? statusIn("", [e.v], c) : undefined), to, body = a ? undefined : e.v } = a ?? e.v;
  if (out.after) return "on";
  if (REFUSED(status) || why === "thrown") return "asks";
  if (to !== undefined) return why || (out.skipped && TO_SIGN_IN.test(to)) ? "asks" : "on";
  if (!a && e.type !== "ret") return why || (!status && c.asked) || (c.keyed && status >= 400) ? "asks" : "on";
  if (body?.k === "map" && (why || out.skipped)) {
    const [names, says] = [keysOf(body, c) ?? [], (n) => safely(() => inObject(body, n, c))];
    if (names.some((n) => /^(?:errors?|error_?message|serverError|redirect|notFound)$/i.test(n) && (why || says(n).k === "val")) || ["ok", "success"].some((n) => same(says(n), val(false)))) return "asks";
  }
  // (`if (key !== process.env.KEY) return 404`)
  if (!why) return c.keyed && status >= 400 ? "asks" : "on";
  return status >= 400 || (!a && (c.inside === "action" || c.inside === "answers") && truth(e.v) === false) ? "asks" : "less";
}

/** What an end means for the one who asks: "on", "stop", or in a function that only gives a value "yes" and "no". */
function ending(c, end, env) {
  if (!(end instanceof Flow)) return end && truth(end) !== null ? (truth(end) ? "yes" : "no") : "fall";
  if (end.type === "on") return "on";
  if (end.type === "throw" || end.type === "halt") return "stop";
  if (end.type === "loop") return "fall";
  const t = truth(end.v);
  if (env.role === "next") return c.gate && end.v.pass ? "on" : "stop";
  if (env.role === "hook" && c.gate) return end.v.k === "none" || end.v.pass || (end.v.k === "val" && (end.v.v === true || end.v.v === null)) ? "on" : end.v.k === "any" || end.v.k === "way" ? "fall" : "stop";
  if (env.role === "hook") return (end.v.k === "none" && !end.sent) || end.v.pass ? "on" : "stop";
  if (env.role === "nest") return t === null ? "fall" : t ? "on" : "stop";
  return t === null ? "fall" : t ? "yes" : "no";
}

/** The statements from `i` to `end`: null when they are gone through to the end, or the Flow they end with. */
function steps(u, i, end, env, c) {
  if (/\bfunction\b/.test(u.bare.slice(i, Math.min(end, i + 20_000)))) for (let k = ws(u, i), n = 0; k < end && n < 400; n++) {
    const fn = /^(?:async\s+)?function\b/.test(u.bare.slice(k, k + 24)) ? fnAt(u, k, end, env) : null;
    if (fn?.name) env.vars.set(fn.name, fn);
    k = ws(u, Math.max(k + 1, after(u, k, end)));
  }
  for (let k = ws(u, i); k < end; ) {
    tick(c);
    const to = Math.max(k + 1, after(u, k, end));
    const flow = step(u, k, to, env, c);
    if (flow) return flow;
    k = ws(u, to);
    while (u.bare[k] === ";") k = ws(u, k + 1);
  }
  return null;
}

/** A statement that is the body of another: a block has names of its own. */
const branch = (u, i, end, env, c) => (i < 0 ? null : u.bare[i] === "{" ? steps(u, i + 1, u.pair[i], scope(env), c) : step(u, i, end, env, c));

function step(u, i, end, env, c) {
  c.deep++;
  if (c.goal && u === c.goal.u && i >= c.goal.from && end <= c.goal.to) c.reached = true;
  try {
    return stepIn(u, i, end, env, c);
  } catch (e) {
    if (e instanceof Flow) return e;
    throw e;
  } finally {
    c.deep--;
  }
}

function stepIn(u, i, end, env, c) {
  tick(c);
  const b = u.bare;
  if (b[i] === "{") return steps(u, i + 1, u.pair[i] > 0 ? u.pair[i] : end, scope(env), c);
  const word = /^[a-z]+\b/.exec(b.slice(i, i + 12))?.[0] ?? "";
  const open = b.indexOf("(", i);
  const close = open >= 0 && open < end ? u.pair[open] : -1;
  if (word === "if" && close > 0) {
    const a = ws(u, close + 1);
    const aEnd = after(u, a, end);
    const e = ws(u, aEnd);
    const other = e < end && /^else\b/.test(b.slice(e, e + 5)) ? ws(u, e + 4) : -1;
    const { noOne, unfit } = c;
    const v = condition(c, () => ev(u, open + 1, close, env, c));
    const t = truth(v);
    if (t !== null) {
      // (`const good = opens(id, sig); if (!good) return <p>This link does not work</p>`)
      const by = (c.noOne > noOne || c.unfit > unfit || (c.unfits.size > 0 && (b.slice(open + 1, close).match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? []).some((n) => c.unfits.has(`${u.file} ${n}`)))) && "nobody";
      if (by && !t && /\b(?:return|throw|redirect)\b/.test(b.slice(a, aEnd))) c.out = { ...c.out, skipped: true };
      return within(c, by, () => (t ? branch(u, a, aEnd, env, c) : branch(u, other, end, env, c)));
    }
    return fork(c, v, env, [() => branch(u, a, aEnd, env, c), textOf(u, a, aEnd, c)], [() => branch(u, other, end, env, c), other < 0 ? "" : textOf(u, other, end, c)]);
  }
  if (word === "return") {
    const v = ev(u, i + 6, end, env, c);
    // (one that is not `async` gives back the promise that failed: `verify(token).catch(...)` is for the one who called)
    return v.k === "failed" && !env.plain ? failing(v) : new Flow("ret", v, c.sent);
  }
  if (word === "throw") {
    const v = c.inside ? ev(u, i + 5, end, env, c) : ERR;
    return new Flow("throw", v.k === "err" || v.k === "thing" ? v : ERR, false, { said: true });
  }
  if (word === "break" || word === "continue") return new Flow("loop", val(word));
  if (/^(?:const|let|var)$/.test(word)) {
    for (let k = i + word.length; k < end; ) {
      const to = Math.min(endOf(u, k), end);
      const from = ws(u, k);
      const left = b[from] === "{" || b[from] === "[" ? u.pair[from] + 1 : from;
      const eq = /=(?![=>])/.exec(b.slice(left, to));
      const { unfit } = c;
      const v = eq ? ev(u, left + eq.index + 1, to, env, c) : NONE;
      if (c.unfit > unfit) for (const n of b.slice(from, left + eq.index).match(/[A-Za-z_$][\w$]*/g) ?? []) c.unfits.add(`${u.file} ${n}`);
      bind(u, from, eq ? left + eq.index : to, v, env, c);
      k = b[to] === "," ? to + 1 : end;
    }
    return null;
  }
  if (word === "try") return tries(u, i, env, c);
  if (word === "for" && close > 0) return loop(u, open, close, end, env, c);
  if (word === "while" && close > 0) return truth(condition(c, () => ev(u, open + 1, close, env, c))) === false ? null : quietly(branch(u, ws(u, close + 1), end, env, c));
  if (word === "do") return quietly(branch(u, ws(u, i + 2), end, env, c));
  if (word === "switch" && close > 0) return condition(c, () => switches(u, open, close, env, c));
  if (word === "function" || word === "class" || word === "async" || word === "import" || word === "export") {
    const fn = word === "async" ? fnAt(u, i, end, env) : null;
    if (word !== "async" || fn?.name) return null;
  }
  ev(u, i, end, env, c);
  return null;
}

const quietly = (flow) => (flow?.type === "loop" ? null : flow);
/** The text of a branch, with that of the project's functions it calls: an answer of 401 may be made there. */
const textOf = (u, from, to, c) => `${u.code.slice(from, to)}\n${called(c.x, u, from, to).slice(0, 8).map((fn) => fn.u.code.slice(fn.from, Math.min(fn.to, fn.from + 3000))).join("\n")}`;

function tries(u, i, env, c) {
  const b = u.bare;
  const open = b.indexOf("{", i);
  const close = u.pair[open];
  if (close < 0) throw new Lost();
  const before = c.pending.length;
  const side = c.side;
  c.side = [];
  let flow = steps(u, open + 1, close, scope(env), c);
  const inner = c.side;
  c.side = side;
  const unsure = c.pending.slice(before).some((v) => !v.tested);
  c.pending.length = Math.min(c.pending.length, before);
  let k = ws(u, close + 1);
  let caught = null;
  if (/^catch\b/.test(b.slice(k, k + 6))) {
    const body = b.indexOf("{", k);
    const paren = b.slice(k, body).indexOf("(");
    caught = (f) => {
      const own = scope(env);
      if (paren >= 0) bind(u, k + paren + 1, u.pair[k + paren], f?.v.k === "err" ? f.v : ERR, own, c);
      return within(c, f?.why || !f?.said ? "thrown" : null, () => steps(u, body + 1, u.pair[body], own, c));
    };
  }
  const rest = caught ? ws(u, u.pair[b.indexOf("{", k)] + 1) : k;
  // a check by its name that nobody looked at the answer of: it throws
  if (caught && (flow?.type === "throw" || (unsure && flow?.type !== "halt"))) flow = caught(flow);
  else if (unsure && !caught) flow = new Flow("throw", ERR);
  for (const f of inner) {
    if (f.type === "throw" && caught) {
      const mark = c.trail.length;
      const { out } = c;
      const other = caught(f);
      undo(c, mark);
      c.out = out;
      if (other) c.side.push(other);
    } else c.side.push(f);
  }
  if (/^finally\b/.test(b.slice(rest, rest + 8))) {
    const at = b.indexOf("{", rest);
    flow = steps(u, at + 1, u.pair[at], scope(env), c) ?? flow;
  }
  return flow;
}

function loop(u, open, close, end, env, c) {
  const b = u.bare;
  const body = ws(u, close + 1);
  const head = b.slice(open + 1, close);
  const each = /^\s*(?:const|let|var)\s+/.exec(head);
  const of = each ? /\s(of|in)\s/.exec(head) : null;
  const run = (own) => branch(u, body, end, own, c);
  if (of) {
    const list = ev(u, open + 1 + of.index + of[0].length, close, env, c);
    const names = [open + 1 + each[0].length, open + 1 + of.index];
    const items = of[1] === "in" && list.k === "map" ? (keysOf(list, c)?.map((n) => val(n)) ?? null) : list.k === "list" ? list.items : null;
    const more = !items || list.open;
    for (const item of [...(items ?? []).slice(0, 300), ...(more ? [list.k === "conf" || list.k === "ext" || list.k === "list" ? WAY : list.k === "none" ? NONE : list] : [])]) {
      const own = scope(env);
      bind(u, ...names, item, own, c);
      const flow = run(own);
      if (flow && flow.type !== "loop") return flow;
      if (flow?.v.v === "break") return null;
    }
    return null;
  }
  const own = scope(env);
  const cuts = [];
  for (let k = open + 1; k < close; k++) {
    if (b[k] === ";") cuts.push(k);
    else if (/[([{]/.test(b[k]) && u.pair[k] > 0) k = u.pair[k];
  }
  if (cuts.length !== 2) return null;
  step(u, ws(u, open + 1), cuts[0], own, c);
  for (let n = 0; n < 300; n++) {
    const t = b.slice(cuts[0] + 1, cuts[1]).trim() ? truth(ev(u, cuts[0] + 1, cuts[1], own, c)) : null;
    if (t === false) return null;
    const flow = run(own);
    if (flow && flow.type !== "loop") return flow;
    if (flow?.v.v === "break" || t === null) return null;
    ev(u, cuts[1] + 1, close, own, c);
  }
  return null;
}

function switches(u, open, close, env, c) {
  const what = ev(u, open + 1, close, env, c);
  const from = u.bare.indexOf("{", close);
  const to = u.pair[from];
  if (from < 0 || to < 0) return null;
  const cases = [];
  for (let k = from + 1; k < to; k++) {
    if (/[([{]/.test(u.bare[k]) && u.pair[k] > 0) k = u.pair[k];
    else if (/^(?:case|default)\b/.test(u.bare.slice(k, k + 8)) && !/[\w$.]/.test(u.bare[k - 1])) {
      let colon = k;
      while (colon < to && u.bare[colon] !== ":") colon = /[([{]/.test(u.bare[colon]) && u.pair[colon] > 0 ? u.pair[colon] + 1 : colon + 1;
      cases.push({ test: u.bare[k] === "c" ? [k + 4, colon] : null, at: colon + 1 });
      k = colon;
    }
  }
  const own = scope(env);
  // (the words `case` and `default` between the statements are passed over: a label is no statement)
  let start = -1;
  for (const [n, one] of cases.entries()) {
    if (!one.test) continue;
    const t = truth(equals(what, ev(u, ...one.test, own, c)));
    if (t) {
      start = n;
      break;
    }
  }
  if (start < 0) start = cases.findIndex((one) => !one.test);
  for (let n = start; n >= 0 && n < cases.length; n++) {
    const stop = n + 1 < cases.length ? u.bare.lastIndexOf(cases[n + 1].test ? "case" : "default", cases[n + 1].at) : to;
    const flow = steps(u, cases[n].at, stop, own, c);
    if (flow) return quietly(flow);
  }
  return null;
}

/** Gives a name, `{ a, b: c }` or `[a, b]` its value. */
function bind(u, from, to, v, env, c) {
  const b = u.bare;
  let i = ws(u, from);
  // (Nest's marks in front of a name: `@Body() body`)
  for (let m; (m = /^@\w+\s*(\()?/.exec(b.slice(i, i + 80))); ) i = ws(u, m[1] && u.pair[i + m[0].length - 1] > 0 ? u.pair[i + m[0].length - 1] + 1 : i + m[0].length);
  tick(c);
  // (`({ strict = true } = {}) => ...`, called with nothing)
  const spare = v.k === "none" && /[[{]/.test(b[i]) && u.pair[i] > 0 ? /^\s*(?::[^=]{0,300})?=(?![=>])/.exec(b.slice(u.pair[i] + 1, to)) : null;
  if (spare) v = ev(u, u.pair[i] + 1 + spare[0].length, to, env, c);
  if (b[i] === "{") {
    for (const [a, z] of argsIn(u, i)) {
      const m = /^\s*(\.\.\.)?\s*(?:["']?)([\w$-]+)(?:["']?)\s*(:)?/.exec(u.code.slice(a, z));
      if (!m) continue;
      if (m[1]) env.vars.set(m[2], ANY);
      else {
        const eq = m[3] ? -1 : b.slice(a, z).indexOf("=");
        let got = prop(v, m[2], c);
        if (got.k === "none" && eq >= 0) got = ev(u, a + eq + 1, z, env, c);
        if (m[3]) bind(u, a + m[0].length, z, got, env, c);
        else put(c, env.vars, m[2], withName(got, m[2]));
      }
    }
    return;
  }
  if (b[i] === "[") {
    // (`const [rows] = await pool.execute(...)`, and `const [user] = await sql(...)`)
    const rows = (a, z) => v.empty && !v.flat && /(?:rows|results?|\w{3}s)\s*$/i.test(b.slice(a, z));
    argsIn(u, i).forEach(([a, z], n) => bind(u, a, z, rows(a, z) || v.sent ? v : v.k === "list" && v.items[n] ? v.items[n] : v.k === "list" && !v.open ? NONE : v.k === "none" || v.k === "blank" ? NONE : v.made || v.found ? v : { k: SURE.includes(v.k) ? v.k : "any" }, env, c));
    return;
  }
  const m = /^(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(b.slice(i, to));
  if (!m) return;
  const eq = /=(?![=>])/.exec(b.slice(i, to));
  put(c, env.vars, m[1], v.k === "none" && eq ? ev(u, i + eq.index + 1, to, env, c) : withName(v, m[1]));
}

/** A value that has no name of its own yet takes the one it is kept under. */
const withName = (v, name) => ((v.k === "fn" || v.k === "ext") && !v.as ? { ...v, as: name } : v);

/** The value of the expression from `from` to `to`. */
export function ev(u, from, to, env, c) {
  const p = { u, i: from, end: to, env, c, dry: 0, ref: null };
  c.deep++;
  tick(c);
  let v = NONE;
  try {
    for (;;) {
      p.i = ws(u, p.i);
      if (p.i >= p.end || u.bare[p.i] === ";") return v;
      v = assign(p);
      p.i = ws(u, p.i);
      if (u.bare[p.i] !== "," || p.i >= p.end) return v;
      p.i++;
    }
  } finally {
    c.deep--;
  }
}

const OPS = { "??": 1, "||": 2, "&&": 3, "|": 4, "^": 5, "&": 6, "==": 7, "!=": 7, "===": 7, "!==": 7, "<": 8, ">": 8, "<=": 8, ">=": 8, in: 8, instanceof: 8, as: 8, satisfies: 8, "<<": 9, ">>": 9, ">>>": 9, "+": 10, "-": 10, "*": 11, "/": 11, "%": 11, "**": 12 };
const OP = /\?\?(?!=)|\|\|(?!=)|&&(?!=)|===|!==|==|!=|<<(?!=)|>>>?(?!=)|<=|>=|\*\*(?!=)|(?:in|instanceof|as|satisfies)(?![\w$])|[<>+\-*/%|^&](?!=)/y;
const SETS = /=(?![=>])|\?\?=|\|\|=|&&=|[+\-*/%|&^]=/y;
const look = (re, p) => {
  re.lastIndex = p.i;
  const m = re.exec(p.u.bare);
  return m && m.index + m[0].length <= p.end ? m : null;
};

function assign(p) {
  tick(p.c);
  p.i = ws(p.u, p.i);
  const b = p.u.bare;
  // (`app.post("/x", ...[mustBeIn], fn)`)
  if (b.startsWith("...", p.i)) p.i += 3;
  if (/[(<A-Za-z_$]/.test(b[p.i] ?? "")) {
    const fn = fnAt(p.u, p.i, p.end, p.env);
    if (fn) {
      p.i = fn.to;
      // (`function () { ... }()`, `(function () { ... }).bind(this)`: what is made of it goes on)
      return /^\s*[.(]/.test(b.slice(p.i, p.i + 20)) && fn.block ? postfix(p, fn) : fn;
    }
  }
  p.ref = null;
  const v = ternary(p);
  const ref = p.ref;
  p.i = ws(p.u, p.i);
  const m = look(SETS, p);
  if (!m) return v;
  p.i += m[0].length;
  const right = assign(p);
  if (!p.dry && ref) store(p, ref, m[0], v, right);
  return m[0] === "=" ? right : ANY;
}

function store(p, ref, op, old, v) {
  const { c } = p;
  if (op === "??=" || op === "||=") v = truth(old) ? old : v;
  else if (op === "&&=") v = truth(old) === false ? old : v;
  else if (op !== "=") v = joins(op.slice(0, -1), old, v, c);
  if (ref.name) {
    let e = p.env;
    while (e && !e.vars?.has(ref.name)) e = e.up;
    if (e) put(c, e.vars, ref.name, v);
  } else if (ref.of.k === "req" || ref.of.k === "blank" || ref.of.k === "res") {
    // (written down, and nothing is sent by it: what is given back, or whether `next` is called, decides)
    if (/^status(?:Code)?$/.test(ref.prop) && v.k === "val") c.out = { ...c.out, status: v.v };
    // (`res.locals = { cook }`: each of its names)
    if (/^(?:locals|state|context|ctx)$/.test(ref.prop) && v.k === "map") for (const n of keysOf(v, c) ?? []) put(c, c.props, `${ref.prop}.${n}`, inObject(v, n, c));
    put(c, c.props, `${ref.of.p ?? ""}.${ref.prop}`, v);
  }
}

const deadly = (p, f) => {
  p.dry++;
  try {
    return f(p);
  } finally {
    p.dry--;
  }
};
/** The value of a condition; noted when it hangs on who is asking (`looksOnly`). */
function condition(c, test) {
  const had = c.nobodies;
  const v = test();
  if (c.nobodies > had) c.decides = true;
  return v;
}

function ternary(p) {
  const { nobodies: had, noOne: none } = p.c;
  const v = binary(p, 0);
  p.i = ws(p.u, p.i);
  if (p.u.bare[p.i] !== "?" || p.i >= p.end || /[.?]/.test(p.u.bare[p.i + 1] ?? "")) return v;
  if (p.c.nobodies > had) p.c.decides = true;
  p.i++;
  const a = p.i;
  deadly(p, assign);
  p.i = ws(p.u, p.i);
  if (p.u.bare[p.i] !== ":") return ANY;
  const colon = p.i++;
  const b = p.i;
  deadly(p, assign);
  const end = p.i;
  p.ref = null;
  if (p.dry) return ANY;
  const { u, env, c } = p;
  const t = truth(v);
  if (t !== null) return within(c, p.c.noOne > none && "nobody", () => (t ? ev(u, a, colon, env, c) : ev(u, b, end, env, c)));
  return fork(c, v, env, [() => ev(u, a, colon, env, c), textOf(u, a, colon, c)], [() => ev(u, b, end, env, c), textOf(u, b, end, c)]);
}

const TYPE = /(?:const\b|(?:keyof\s+|typeof\s+|readonly\s+)?[A-Za-z_$][\w$.]*(?:<[^<>()\n]{0,160}(?:<[^<>()\n]{0,80}>[^<>()\n]{0,40})?>)?|"[^"\n]*"|'[^'\n]*')(?:\[[^\]\n]{0,40}\])*(?:\s*[|&]\s*(?:[A-Za-z_$][\w$.]*(?:<[^<>()\n]{0,120}>)?|"[^"\n]*"|'[^'\n]*')(?:\[\])*)*/y;
function binary(p, min) {
  let left = unary(p);
  for (;;) {
    tick(p.c);
    p.i = ws(p.u, p.i);
    const op = look(OP, p)?.[0];
    if (!op || OPS[op] <= min) return left;
    p.i += op.length;
    if (op === "as" || op === "satisfies") {
      for (let more = true; more; ) {
        p.i = ws(p.u, p.i);
        const type = look(TYPE, p);
        if (type) p.i += type[0].length;
        else if (/[{([]/.test(p.u.bare[p.i]) && p.u.pair[p.i] > 0) p.i = p.u.pair[p.i] + 1;
        // (`as { id: number }[] | null`)
        const on = /^(?:\[\])*\s*([|&](?![|&]))?/.exec(p.u.bare.slice(p.i, p.i + 80));
        p.i += on[0].length;
        more = !!on[1];
      }
      continue;
    }
    if (op === "&&" || op === "||" || op === "??") {
      const t = p.dry ? null : op === "??" ? (left.k === "none" || left.k === "blank" ? false : left.k === "val" ? left.v !== null && left.v !== undefined : truth(left) === null ? null : true) : truth(left);
      const skip = !p.dry && t !== null && (op === "&&" ? !t : t);
      // (`name || "a guest"` is a text and no decision)
      if (!p.dry && op !== "??" && (NO_ONE(left) || (left.k === "val" && left.v === null)) && !(op === "||" && /^\s*["'`]/.test(p.u.bare.slice(p.i, p.i + 20)))) p.c.decides = true;
      if (skip) deadly(p, (q) => binary(q, OPS[op]));
      else if (p.dry || t !== null) {
        const none = !p.dry && (NO_ONE(left) || (p.c.asked && nil(left)));
        left = within(p.c, NO_ONE(left) && "nobody", () => binary(p, OPS[op]));
        // (`header ?? ""`: a look-up of nothing finds nobody)
        if (none && left.k === "val" && left.v === "") left = { ...left, lost: true };
      }
      else left = unsure(p, op, left);
      p.ref = null;
      continue;
    }
    const right = binary(p, OPS[op]);
    p.ref = null;
    if (!p.dry) left = joins(op, left, right, p.c);
  }
}

/** `a && b` where `a` is not known: `b` may still settle it, and may be the step that lets on or turns away. */
function unsure(p, op, left) {
  const from = p.i;
  deadly(p, (q) => binary(q, OPS[op]));
  const { u, env, c, i: to } = p;
  const text = textOf(u, from, to, c);
  if (/\bnext\s*\(|\bdone\s*\(|\bthrow|\.(?:json|send|end|redirect|sendStatus)\s*\(/.test(text)) return fork(c, left, env, ...(op === "&&" ? [[() => ev(u, from, to, env, c), text], [() => val(false), ""]] : [[() => THING, ""], [() => ev(u, from, to, env, c), text]]));
  let right;
  try {
    right = ev(u, from, to, env, c);
  } catch (e) {
    if (!(e instanceof Flow)) throw e;
    right = SOMEBODY;
  }
  const t = truth(right);
  if (op === "&&" && t === false) return val(false);
  if (op === "||" && t === true) return val(true);
  if (left.k === "conf" && t !== null) return left;

  const kind = left.k === "conf" || left.k === "ext" ? ANY : left;
  return t === null ? graver(kind, right.k === "conf" || right.k === "ext" ? ANY : right) : graver(kind);
}

export const plus = (a, b) => (a.k === "val" && b.k === "val" ? val(a.v + b.v, a.way || b.way) : a.way || b.way || a.k === "way" || b.k === "way" ? WAY : a.k === "none" || b.k === "none" ? NONE : (a.made && b.k !== "conf") || (b.made && a.k !== "conf") ? MADE : ANY);
/** What the visitor cannot know: a setting of the app that is not its address, and what is signed with one. */
const OWN_SECRET = (v) => (v.k === "conf" && !OPEN_SETTING(v)) || (v.k === "ext" && /hmac/i.test(v.path));
const OPEN_SETTING = (v) => v.k === "conf" && /PUBLIC|ORIGIN|HOST|DOMAIN|SITE|UR[IL]S?$/i.test(v.name ?? "");
const nil = (v) => v.k === "none" || (v.k === "val" && (v.v === null || v.v === undefined));
export function equals(a, b) {
  if (a.k === "asks") a.tested = true;
  if (b.k === "asks") b.tested = true;
  if ((a.there && nil(b)) || (b.there && nil(a))) return val(false);
  if (a.k === "val" && b.k === "val") return val(a.v === b.v || (nil(a) && nil(b)));
  if (nil(a) && nil(b)) return val(true);
  // (`user.token === req.get("x-token")`: they know the id that finds the row, and not the token that is in it)
  if ((a.his && b.made) || (b.his && a.made)) return a.says || b.says ? FREE : val(false);
  // (what is made up is not what the app holds, and is any word that is written in the code)
  if ((a.made || b.made) && !nil(a) && !nil(b)) return a.way || b.way || a.k === "way" || b.k === "way" ? WAY : /^(?:val|free)$/.test(a.k) && /^(?:val|free)$/.test(b.k) ? FREE : val(false);
  if ((a.sent && !nil(b)) || (b.sent && !nil(a))) return /^(?:val|free)$/.test(a.sent ? b.k : a.k) ? FREE : BY_SENT;
  // nobody is not somebody, and a stranger does not know the app's own secret
  const nobody = (v) => nil(v) || v.k === "blank" || v.k === "asks" || v.k === "failed" || !!v.lost;
  // (what a look-up gives, held against nothing, may be nothing; a setting is nothing while nobody has set it)
  const written = (v) => v.k === "val" && nil(v);
  const open = written(a) ? b : written(b) ? a : null;
  if (open?.k === "conf") return { ...open, unset: true };
  if (open?.k === "any" || (open?.k === "ext" && open.calls?.length)) return open.about ? ABOUT : open.sent ? BY_SENT : ANY;
  if (nobody(a) || nobody(b)) return nil(a) || nil(b) ? val((nobody(a) && nobody(b)) || false) : val(false);
  // (a header anybody can write is no secret: `req.headers.origin === process.env.SITE`)
  if ((a.k === "free" && OWN_SECRET(b)) || (OWN_SECRET(a) && b.k === "free")) return a.forged || b.forged ? ANY : val(false);
  if ((a.k === "free" && OPEN_SETTING(b)) || (OPEN_SETTING(a) && b.k === "free")) return FREE;
  if (a.k === "way" || b.k === "way" || a.way || b.way) return WAY;
  if (a.k === "err" || b.k === "err") return ANY;
  // `process.env.SKIP === "yes"`: not so while nobody has set it
  const conf = [a, b].find((v) => v.k === "conf");
  if (conf && (a.k === "val" || b.k === "val")) return { k: "conf", name: conf.name, unset: false };
  return graver(a, b);
}

export function joins(op, a, b, c) {
  // (held against what only the app knows: a check, whoever is asked)
  if (/^(?:[!=]==?|\^)$/.test(op) && [[a, b], [b, a]].some(([v, own]) => OWN_SECRET(own) && !own.forged && !v.forged && (v.k === "none" || v.k === "free" || v.k === "blank"))) (c.asked = c.keyed = true), c.unfit++;
  if (/^[!=]=/.test(op) && ((a.word && b.k === "val" && b.v) || (b.word && a.k === "val" && a.v))) c.wrote = true;
  if (a.made || b.made) if (/^[<>]=?$/.test(op)) return FREE;
  else if (/^[-*/%]$/.test(op)) return MADE;
  if ((a.sent || b.sent) && !/^[!=]==?$/.test(op)) return /^[<>]/.test(op) ? FREE : BY_SENT;
  // (`user === undefined`, where nobody is `null`)
  const nul = (v) => v.nul || (v.k === "val" && v.v === null);
  if (op.length === 3 && ((a.undef && nul(b)) || (b.undef && nul(a)))) return val(op === "!==");
  if (op === "===" || op === "==") return equals(a, b);
  // (`diff |= a[i] ^ b[i]`: the bytes of two keys, one by one)
  const alike = op === "^" && (a.k !== "val" || b.k !== "val") ? equals(a, b) : null;
  if (alike) return alike.k === "val" ? val(alike.v ? 0 : 1) : alike;
  if (op === "!==" || op === "!=") {
    const v = equals(a, b);
    return v.k === "val" ? val(!v.v) : v.k === "conf" ? { ...v, unset: !v.unset } : v;
  }
  if (op === "+") return plus(a, b);
  if (op === "instanceof") return NO_ONE(a) || a.k === "val" ? val(false) : a.k === "thing" && b.name === "Response" ? val(true) : ANY;
  if (op === "in" && b.k === "bag" && a.k === "val") return isIn(b, String(a.v), c);
  if (op === "in") return b.k === "map" && a.k === "val" ? inside(b, a, c) : a.way ? WAY : ANY;
  if (a.k === "val" && b.k === "val") {
    const x = a.v;
    const y = b.v;
    const r = { "<": () => x < y, ">": () => x > y, "<=": () => x <= y, ">=": () => x >= y, "-": () => x - y, "*": () => x * y, "/": () => x / y, "%": () => x % y, "|": () => x | y, "^": () => x ^ y }[op];
    if (r) return val(r(), a.way || b.way);
  }
  // (`if (secret.length < 32) return null`: a setting is as long as the app asks for)
  if (/^[<>]=?$/.test(op) && ((a.long && b.k === "val") || (b.long && a.k === "val"))) return val(a.long ? op[0] === ">" : op[0] === "<");
  // (nothing is not more than anything: `payload.exp > now`, `roles.length > 0`)
  if (/^[<>]=?$/.test(op) && (a.k === "none" || b.k === "none")) return val(false);
  return a.k === "way" || b.k === "way" || a.way || b.way ? WAY : a.k === "who" || b.k === "who" ? SOMEBODY : ANY;
}

/** Whether an object written in the code has this name in it. */
function inside(map, key, c) {
  const names = keysOf(map, c);
  return names ? val(names.includes(String(key.v))) : key.way ? WAY : ANY;
}

function unary(p) {
  tick(p.c);
  p.c.deep++;
  try {
    return unaryIn(p);
  } finally {
    p.c.deep--;
  }
}

function unaryIn(p) {
  p.i = ws(p.u, p.i);
  const b = p.u.bare;
  const ch = b[p.i];
  if (p.i >= p.end) return NONE;
  if (ch === "!" || ch === "~" || ((ch === "-" || ch === "+") && b[p.i + 1] !== ch)) {
    p.i++;
    const v = unary(p);
    p.ref = null;
    if (p.dry) return ANY;
    if (ch !== "!") return v.k === "val" ? val(ch === "-" ? -v.v : +v.v) : ANY;
    const t = truth(v);
    if (v.k === "conf") return { ...v, unset: !v.unset };
    return t === null ? (SURE.includes(v.k) ? v : aboutWho(v, p.c) ? ABOUT : ANY) : val(!t);
  }
  const word = /^(?:await|typeof|void|delete|new|yield)(?![\w$])/.exec(b.slice(p.i, p.i + 8))?.[0];
  if (word === "new") return made(p);
  if (word) {
    p.i += word.length;
    const v = unary(p);
    p.ref = null;
    if (p.dry) return ANY;
    if (word === "await" || word === "yield") {
      const got = settled(v, p.c);
      if (got.k === "failed") throw failing(got);
      return got;
    }
    if (word === "typeof") return v.k === "none" ? val("undefined") : v.k === "val" ? val(v.v === null ? "object" : typeof v.v) : v.k === "fn" ? val("function") : v.made ? val("string") : v.k === "who" ? SOMEBODY : ANY;
    return NONE;
  }
  if ((ch === "+" || ch === "-") && b[p.i + 1] === ch) {
    p.i += 2;
    const v = unary(p);
    if (!p.dry && p.ref) store(p, p.ref, "=", v, v.k === "val" ? val(v.v + (ch === "+" ? 1 : -1)) : ANY);
    p.ref = null;
    return ANY;
  }
  return postfix(p, primary(p));
}

function made(p) {
  const { u, c } = p;
  p.i = ws(u, p.i + 3);
  const m = /^([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*(?:<[^()\n]{0,160}>\s*)?/.exec(u.bare.slice(p.i, p.i + 300));
  if (!m) return postfix(p, primary(p));
  p.i += m[0].length;
  const open = u.bare[p.i] === "(" ? p.i : -1;
  if (open >= 0) p.i = u.pair[open] > 0 ? u.pair[open] + 1 : p.end;
  if (p.dry) return postfix(p, ANY);
  const args = open >= 0 ? values(u, open, p.env, c) : [];
  const name = m[2] ?? m[1];
  let v;
  if (name === "Set" || name === "Array") v = args[0]?.k === "list" ? args[0] : args[0] ? { k: "list", items: [], open: true } : { k: "list", items: [], open: false };
  else if (name === "URL") v = asUrl(args[0], c);
  else if (name === "CookieMap") v = { k: "bag", name: "cookies" };
  else if (name === "RegExp") v = { k: "re", re: args[0]?.k === "val" ? plainRe(String(args[0].v), args[1]?.k === "val" ? String(args[1].v) : "") : args[0]?.k === "re" ? args[0].re : null };
  else if (name === "Promise") v = promised(args[0], c);
  else if (/(?:Error|Exception)$/.test(name)) v = { ...ERR, status: statusIn(name, args, c) };
  else if (/^(?:Next)?Response$/.test(name)) v = answer(name, args, c);
  else if (c.inside && /^(?:URLSearchParams|FormData)$/.test(name)) v = FREE;
  else {
    const cls = m[2] ? prop(idOf(p, m[1]), m[2], c) : idOf(p, m[1]);
    // (`new Uint8Array(digest)`: the same thing in another form)
    v = /^(?:Uint8Array|Buffer|String)$/.test(name) && args.length ? args[0] : cls.k === "cls" ? { k: "inst", cls, args, as: name } : cls.k === "ext" ? { ...cls, calls: [...(cls.calls ?? []), { name, args }] } : ANY;
  }
  return postfix(p, v);
}

function promised(run, c) {
  if (run?.k !== "fn") return ANY;
  const box = { v: null };
  callFn(run, [{ k: "settle", box, ok: true }, { k: "settle", box, ok: false }], c);
  return box.v ?? ANY;
}

/** The arguments of a call as values; a spread list is spread. */
function values(u, open, env, c) {
  const out = [];
  for (const [a, z] of argsIn(u, open).slice(0, 400)) {
    const i = ws(u, a);
    if (!u.bare.startsWith("...", i)) {
      out.push(ev(u, a, z, env, c));
      continue;
    }
    const v = ev(u, i + 3, z, env, c);
    if (v.k === "list") out.push(...v.items);
    if (v.k !== "list" || v.open) out.push({ k: "rest", of: v });
  }
  return out;
}

// (`[...new Uint8Array(digest)]`: still what the visitor made up)
const listOf = (items) => (items.length === 1 && (items[0].of?.made || items[0].of?.lost) ? items[0].of : { k: "list", items: items.filter((v) => v.k !== "rest"), open: items.some((v) => v.k === "rest") });

const NAME = /[A-Za-z_$][\w$]*/y;
function primary(p) {
  const { u, c } = p;
  const b = u.bare;
  p.ref = null;
  const i = p.i;
  const ch = b[i];
  const past = () => {
    if (u.pair[i] < 0) throw new Lost();
    p.i = u.pair[i] + 1;
  };
  if (ch === '"' || ch === "'") {
    const to = b.indexOf(ch, i + 1);
    if (to < 0) throw new Lost();
    p.i = to + 1;
    return val(u.code.slice(i + 1, to).replace(/\\([\s\S])/g, (_, q) => ({ n: "\n", t: "\t" })[q] ?? q));
  }
  if (ch === "`") return template(p);
  if (ch === "/") {
    const to = b.indexOf("/", i + 1);
    if (to < 0) throw new Lost();
    const flags = /^[a-z]*/.exec(b.slice(to + 1, to + 9))[0];
    p.i = to + 1 + flags.length;
    return { k: "re", re: plainRe(u.code.slice(i + 1, to), flags) };
  }
  if (ch === "(") {
    past();
    return p.dry ? ANY : ev(u, i + 1, u.pair[i], p.env, c);
  }
  if (ch === "[") {
    past();
    return p.dry ? ANY : listOf(values(u, i, p.env, c));
  }
  if (ch === "{") {
    past();
    const map = { k: "map", u, from: i, to: u.pair[i], env: p.env };
    // (what is waited for in it is done now, whoever looks at it later: `{ userId: await requireUserId(request) }`)
    if (!p.dry && /\bawait\b/.test(b.slice(i, Math.min(u.pair[i], i + 4000)))) {
      map.had = new Map();
      for (const [a, z] of argsIn(u, i).slice(0, 60)) {
        const at = /^\s*(?:\.\.\.|["'`]?[\w$-]+["'`]?\s*:)/.exec(b.slice(a, Math.min(z, a + 200)))?.[0].length;
        if (at && /\bawait\b/.test(b.slice(a, z))) map.had.set(a, ev(u, a + at, z, p.env, c));
      }
    }
    return map;
  }
  const num = /^\d[\w.]*/.exec(b.slice(i, i + 40));
  if (num) {
    p.i = i + num[0].length;
    return val(Number(num[0].replace(/_/g, "")));
  }
  const name = look(NAME, p)?.[0];
  if (!name) {
    // a sign this reader does not know: the rest of the expression is not read
    p.i = p.end;
    return ANY;
  }
  p.i = i + name.length;
  if (name === "class") {
    const open = b.indexOf("{", i);
    if (open < 0 || u.pair[open] < 0) throw new Lost();
    p.i = u.pair[open] + 1;
    return { k: "cls", u, at: i, from: open, to: u.pair[open] + 1, name: /^class\s+([\w$]+)/.exec(b.slice(i, i + 100))?.[1] };
  }
  if (p.dry) return ANY;
  if (name === "true" || name === "false") return val(name === "true");
  if (name === "null") return val(null);
  if (name === "undefined") return UNDEF;
  if (name === "this") return p.env.self ?? ANY;
  if (name === "super") return { k: "super", of: p.env.self };
  p.ref = { name };
  return idOf(p, name);
}

function template(p) {
  const { u, c } = p;
  let text = "";
  let way = false;
  let odd = null;
  let [made, lost, says] = [false, false, true];
  let k = p.i + 1;
  for (; k < p.end && u.bare[k] !== "`"; k++) {
    if (u.bare[k] !== "$" || u.bare[k + 1] !== "{") {
      text += u.code[k];
      continue;
    }
    const to = u.pair[k + 1];
    if (to < 0) throw new Lost();
    const v = p.dry ? ANY : ev(u, k + 2, to, p.env, c);
    [made, lost] = [made || !!v.made, lost || !!v.lost];
    if (v.made) says &&= !!v.says;
    if (v.k === "val") [text, way] = [text + v.v, way || v.way];
    else odd = odd ? graver(odd, v) : v.k === "none" ? NONE : v;
    k = to;
  }
  p.i = k + 1;
  return odd ? (odd.k === "none" ? NONE : odd.k === "way" || way ? WAY : made ? { ...MADE, ...(says ? { says } : null) } : ANY) : { ...val(text, way), lost };
}

/** What a name stands for: a name of the function's own, of the file, or of another file. */
function idOf(p, name) {
  for (let e = p.env; e; e = e.up) if (e.vars?.has(name)) return e.vars.get(name);
  return inFile(p.c, p.u, name);
}

function inFile(c, u, name) {
  if (name === "process" || name === "Bun" || name === "Deno") return { k: "ext", name, path: name };
  const { x } = c;
  const i = importsIn(u).get(name);
  if (i) {
    const file = fileOf(x, u, i.spec);
    if (!file) return { k: "ext", name, path: name, spec: i.spec, of: i.name };
    const got = i.name === "*" ? null : exported(x, file, i.name);
    return got ? named(fromFile(c, got), name) : (takenOut(c, file, i.name) ?? { k: "mod", file });
  }
  const got = lookup(x, u, name);
  return got ? named(fromFile(c, got), name) : (takenOut(c, u.file, name) ?? { k: "ext", name, path: name });
}

/** `export const { auth, handlers } = NextAuth(...)`: a name of a file that was taken out of a call, or null. */
export function takenOut(c, file, name, deep = 0) {
  if (deep > 3 || !JS.test(file)) return null;
  const u = unit(c.x, file);
  const n = name.replace(/\$/g, "\\$");
  u.taken ??= [...u.bare.matchAll(/\b(?:const|let|var)\s*\{([^{}]{1,2000})\}\s*=(?![=>])\s*(?=(?:[A-Z]|create)[\w$]*\s*(?:<[^()]{0,200}>\s*)?\()/g)].filter((m) => enclosing(u, m.index, "{") < 0);
  for (const m of u.taken) {
    const key = new RegExp(`(?:^|,)\\s*(?:([\\w$]+)\\s*:\\s*)?${n}\\s*(?:,|$)`).exec(m[1]);
    if (!key) continue;
    const from = m.index + m[0].length;
    const v = fromFile(c, { u, name: "{}", at: from, from, to: endOf(u, from) });
    // (it is there for everybody, until it is called)
    return v.k === "ext" ? { ...prop(v, key[1] ?? name, c), root: name, there: true } : null;
  }
  const from = (own, id) => {
    const i = importsIn(own).get(id);
    const to = i ? fileOf(c.x, own, i.spec) : null;
    return i ? (to ? takenOut(c, to, i.name, deep + 1) : null) : takenOut(c, own.file, id, deep + 1);
  };
  if (name === "default") {
    const id = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*(?:;|\n|$)/.exec(u.bare);
    if (id) return from(u, id[1]);
  }
  for (const m of (u.gives ??= [...u.code.matchAll(/\bexport\s*\{([^{}]{0,4000})\}\s*(?:from\s*["']([^"'\n]+)["'])?/g)])) {
    const as = new RegExp(`(?:^|,)\\s*(?:([\\w$]+)\\s+as\\s+)?${n}\\s*(?:,|$)`).exec(m[1]);
    if (!as) continue;
    const to = m[2] ? fileOf(c.x, u, m[2]) : null;
    return m[2] ? (to ? takenOut(c, to, as[1] ?? name, deep + 1) : null) : as[1] ? from(u, as[1]) : null;
  }
  return null;
}

/** A value by the name a file gives it. */
const named = (v, name) => (v.k === "ext" ? { ...v, as: name, root: name } : { ...v, as: name });
/** The value of something a file names, read once. */
export function fromFile(c, got) {
  const { x } = c;
  const { u } = got;
  const key = `${u.file}:${got.from}:${got.name}`;
  x.values ??= new Map();
  if (x.values.has(key)) return x.values.get(key);
  x.values.set(key, ANY);
  const env = fresh(u);
  const at = u.bare.slice(got.at ?? got.from, (got.at ?? got.from) + 40);
  const own = following(x, { making: true });
  const v = reading(() => (/^class\b/.test(at) ? { k: "cls", u, at: got.at, from: got.from, to: got.to, name: got.name } : /^(?:async\s+)?function\b/.test(at) ? (fnAt(u, got.at, got.to, env) ?? ANY) : ev(u, got.from, got.to, env, own)), () => ANY);
  if (v.k === "fn") v.later ||= /\basync\s*$/.test(u.bare.slice(Math.max(0, (got.at ?? 0) - 12), got.at ?? 0));
  x.values.set(key, v);
  return v;
}

/** The names in an object written in the code, or null when one that cannot be read is spread into it. */
export function keysOf(map, c) {
  const out = [];
  for (const [a, z] of argsIn(map.u, map.from)) {
    const i = ws(map.u, a);
    if (map.u.bare.startsWith("...", i)) {
      const v = ev(map.u, i + 3, z, map.env, c);
      const more = v.k === "map" ? keysOf(v, c) : v.k === "req" ? [] : null;
      if (!more) return null;
      out.push(...more);
    } else {
      const m = /^\s*(?:async\s+)?(?:["'`]([^"'`\n]*)["'`]|([\w$]+))/.exec(map.u.code.slice(a, z));
      if (m) out.push(m[1] ?? m[2]);
    }
  }
  return out;
}

/** What an object written in the code holds under a name. */
export function inObject(map, name, c) {
  const { u } = map;
  let from = null;
  for (const [a, z] of argsIn(u, map.from).slice(0, 400)) {
    const i = ws(u, a);
    if (u.bare.startsWith("...", i)) {
      const v = map.had?.get(a) ?? ev(u, i + 3, z, map.env, c);
      const got = v.k === "map" ? inObject(v, name, c) : v.k === "none" ? NONE : ANY;
      if (got.k !== "none") from = got;
      continue;
    }
    const m = /^(async\s+)?(?:["'`]([^"'`\n]*)["'`]|([\w$]+))\s*(:|\()?/.exec(u.code.slice(i, z));
    if (!m || (m[2] ?? m[3]) !== name) continue;
    if (m[4] === ":") from = map.had?.get(a) ?? ev(u, i + m[0].length, z, map.env, c);
    else if (m[4] === "(") from = methodFn(u, { from: i + m[0].length - 1, to: z, name }, map.env) ?? ANY;
    else from = ev(u, i, z, map.env, c);
  }
  return from ?? NONE;
}

/** The calls, members and marks after a value: `x.y(z)?.[0]!`. */
function postfix(p, first) {
  const v = postfixed(p, first);
  if (!p.dry && (NO_ONE(v) || v.empty || (v.k === "val" && v.v === null))) p.c.nobodies++;
  if (!p.dry && p.c.asked && (NO_ONE(v) || v.empty || (v.k === "val" && v.v === null && !p.u.bare.startsWith("null", p.i - 4)))) p.c.noOne++;
  return v;
}

function postfixed(p, first) {
  const { u, c } = p;
  const b = u.bare;
  let v = first;
  let of = null;
  let name = null;
  let gone = 0;
  try {
    for (;;) {
      tick(c);
      const k = ws(u, p.i);
      if (k >= p.end) return v;
      const opt = b.startsWith("?.", k) && !/\d/.test(b[k + 2] ?? "");
      const at = opt ? ws(u, k + 2) : b[k] === "." ? ws(u, k + 1) : k;
      if (opt && !p.dry && (v.of ?? v).k === "asks") (v.of ?? v).tested = true;
      if (opt && !p.dry && (v.k === "none" || (v.k === "val" && (v.v === null || v.v === undefined)))) {
        gone++;
        p.dry++;
      }
      NAME.lastIndex = at + (b[at] === "#" ? 1 : 0);
      const id = opt || b[k] === "." ? NAME.exec(b)?.[0] : null;
      if (id) {
        p.i = NAME.lastIndex;
        if (!p.dry) {
          let next = ws(u, p.i);
          if (b[next] === "<") next += typesAt(b, next);
          of = v;
          name = id;
          // (a method is asked for with its arguments: a promise of nobody has a `then`)
          const call = b[next] === "(" || (b.startsWith("?.", next) && b[next + 2] === "(");
          v = call ? { k: "method" } : prop(v, id, c);
          if (opt && v.k === "none" && NO_ONE(of)) v = UNDEF;
          p.ref = { of, prop: id };
        }
      } else if (b[at] === "[" && (opt || at === k)) {
        if (u.pair[at] < 0) throw new Lost();
        p.i = u.pair[at] + 1;
        if (!p.dry) {
          const key = ev(u, at + 1, u.pair[at], p.env, c);
          of = v;
          v = index(v, key, c);
          name = key.k === "val" ? String(key.v) : null;
          p.ref = name ? { of, prop: name } : null;
        }
      } else if (b[at] === "(" && (opt || at === k)) {
        if (u.pair[at] < 0) throw new Lost();
        p.i = u.pair[at] + 1;
        p.ref = null;
        if (!p.dry) {
          const args = values(u, at, p.env, c);
          const f = v;
          v = v.k === "method" ? method(of, name, args, c, p) : call(v, args, c);
          if ((v.k === "fn" || v.k === "ext") && !v.as && (f.as || name)) v = { ...v, as: f.as ?? name };
          of = null;
        }
      } else if (b[k] === "!" && b[k + 1] !== "=") p.i = k + 1;
      else if (b[k] === "`") {
        p.i = k;
        if (!p.dry) worked(c, "query");
        const said = p.dry ? null : template(p);
        v = said?.says ? FOUND : said && IS_NOBODY(said) ? NO_ROWS : (p.i === k && deadly(p, template), ANY);
      } else if ((b[k] === "+" && b[k + 1] === "+") || (b[k] === "-" && b[k + 1] === "-")) {
        p.i = k + 2;
        if (!p.dry && p.ref) store(p, p.ref, "=", v, v.k === "val" ? val(v.v + (b[k] === "+" ? 1 : -1)) : ANY);
      } else {
        const types = b[k] === "<" ? typesAt(b, k) : 0;
        if (!types) return v;
        p.i = k + types;
      }
    }
  } finally {
    if (gone) {
      p.dry -= gone;
      // eslint-disable-next-line no-unsafe-finally
      return UNDEF;
    }
  }
}

/** `x[key]`. */
function index(v, key, c) {
  if (v.k === "list" && key.k === "val" && typeof key.v === "number") return v.items[key.v] ?? (v.open ? WAY : NONE);
  if (v.size) return v;
  if (key.k === "val") return prop(v, String(key.v), c, key.way);
  if (v.k === "bag") return bagged(v, "", c);
  if (v.k === "none") throw new Flow("throw", ERR);
  if (key.k === "way") return WAY;
  if (key.made && !v.made) return key.says ? FOUND : NONE;
  return v.k === "blank" ? NONE : v.k === "conf" ? v : SURE.includes(v.k) ? v : ANY;
}

/** A header, a cookie or a field that only says who somebody is, `x-user-id`, `uid`, `accountEmail`: the id of somebody else does as well, and it is found. */
export const SAYS_ID = /^(?:x[-_])?(?:(?:current|acting|logged_?in|my)[-_]?)?(?:user|account|acct|member|customer|client|person|profile|employee|staff|admin|owner|tenant|org(?:ani[sz]ation)?|workspace|team|shop|store|merchant|seller)[-_]?(?:id|uuid|no|number|name|e?mail|login|handle)$|^x[-_](?:user|account|member|customer|admin|uid|e?mail)$|^(?:uid|e-?mail)$/i;
/** What is said of a check that asks for no more than that. */
export const HIS_WORD = "it takes the visitor's word for who they are";
/** What stands for who somebody is and came with the request: nothing, or for the second stranger (`bold`) what they made up. `id`: its name, where that may only say who it is. */
function proof(c, name = "", id = name) {
  c.asked = c.looked = true;
  if (c.bold && SAYS_ID.test(id)) return (c.word = true), { ...MADE, says: true };
  return c.bold ? { ...MADE, word: /key|secret|pass/i.test(name) } : NONE;
}
/** Who the visitor says they are, in the form or the address. */
const SAYS_WHO = /^(?:current|owner|author|created_?by)?_?(?:user|account|member|customer|owner|author|admin)_?(?:id|name|email)?$|^(?:uid|createdBy|me)$/i;
/** Whether a header or a cookie of that name came with the request. */
const isIn = (bag, name, c) => {
  const v = bagged(bag, name, c);
  return v.k === "none" || v.made ? val(!!v.made) : FREE;
};

const knownToOne = (n) => KNOWN_TO_ONE.test(n) && !/captcha|turnstile|csrf|xsrf|push|device|fcm|page|next|country|currency|postal|zip|coupon|promo|status|error|lang/i.test(n);

/** What a header, a cookie or a field of the request holds for a stranger. */
function bagged(bag, name, c) {
  if (c.inside && !/^(?:cookies|signed|headers)$/.test(bag.name) && SAYS_WHO.test(name)) c.self = true;
  if (c.inside && !/^(?:cookies|signed|headers)$/.test(bag.name)) return knownToOne(name) ? { ...SENT, word: true } : /^(?:api[-_]?key|access_?token|jwt)$/i.test(name) ? proof(c, name) : /key|secret|pass|token/i.test(name) ? { ...FREE, word: true } : FREE;
  if (c.inside && /^(?:origin|referer|host|user-agent|x-forwarded[\w-]*|x-real-ip|cf-[\w-]*ip)$/i.test(name)) return { k: "free", forged: true };
  if (bag.name === "signed") return (c.asked = true), NONE;
  if (bag.name === "cookies") return proof(c, "", name);
  if (SAYS_ID.test(name)) {
    c.looked = true;
    if (c.bold) return (c.word = true), { ...MADE, says: true };
  }
  // (the code that was mailed to them, `req.body.code`, for the second stranger: a wrong one)
  if (c.bold && !/^(?:headers|query)$/.test(bag.name) && knownToOne(name)) return MADE;
  const own = bag.name === "body" || bag.name === "params" ? /token|secret|api[-_]?key|password|jwt/i.test(name) && !IMPERSONAL.test(name) : personal(name) || /^x-[\w-]*key$/i.test(name) || /cookie/i.test(name);
  return own ? proof(c, name) : /key|secret|pass|token/i.test(name) ? { ...FREE, word: true } : FREE;
}

/** `v.name`. */
function prop(v, name, c, way = false) {
  if (v.shaped && /^(?:success|errors?|issues)$/.test(name)) return name === "success" ? val(true) : NONE;
  if (v.size && /^(?:byteL|l)ength$/.test(name)) return val(v.size);
  switch (v.k) {
    case "wait":
      return NONE;
    case "none":
    case "failed":
      c.decides = true;
      throw new Flow("throw", ERR);
    case "val":
      if (v.v === null || v.v === undefined) {
        c.decides = true;
        throw new Flow("throw", ERR);
      }
      if (/^(?:byteL|l)ength$/.test(name) && typeof v.v === "string") return { ...val(v.v.length, v.way), lost: v.lost };
      if (v.lost) return NONE;
      // (`event.url`, `ctx.url`: an address in some frameworks and a text in others)
      if (v.way && typeof v.v === "string" && /^(?:pathname|path|href)$/.test(name)) return v;
      return v.way && name === "searchParams" ? { k: "bag", name: "query" } : v.way ? WAY : ANY;
    case "asks":
      // (`const { user } = await requireUser(event)`, and nobody looks at it: it throws)
      if (c.inside) return { k: "none", of: v };
      v.tested = true;
      return NONE;
    case "blank": {
      const set = c.props.get(`${v.p ?? ""}.${name}`);
      if (set && v.p) return set;
      if (v.p === "oidc" && IS_IN.test(name)) return THING;
      return v.data && (name === "data" || name === "error") ? v[name] : v.answer && /^(?:ok|success|valid|isValid|active|authenticated|isAuthenticated)$/.test(name) ? val(false) : v.far ? { ...NONE, far: v.far } : NONE;
    }
    case "req":
      return ofRequest(v, name, c);
    case "bag": {
      const got = c.props.get(`${v.name}.${name}`) ?? bagged(v, name, c);
      // (Elysia's `cookie.sid` is there for everybody, and holds nothing)
      return (c.inside || c.jar) && /^(?:cookies|signed)$/.test(v.name) && got.k === "none" ? BLANK : got;
    }
    case "res":
      if (/^(?:headersSent|writableEnded|finished|sent)$/.test(name)) return val(!!c.out.answered);
      // (Hapi's `return h.continue`)
      return c.props.get(`.${name}`) ?? (name === "locals" ? { k: "req", p: "locals" } : name === "raw" ? RES : name === "continue" ? { k: "thing", pass: true } : ANY);
    case "url":
      return name === "pathname" || name === "path" ? val(v.path, true) : name === "href" ? { ...val(v.path, true), tail: true } : name === "searchParams" || name === "query" ? { k: "bag", name: "query" } : FREE;
    case "list":
      if (v.empty) return /^(?:length|rowCount|count|size|affectedRows)$/.test(name) ? val(0) : /^(?:rows|results?|data|recordsets?)$/.test(name) ? v : NONE;
      return name === "length" ? (v.open ? ANY : val(v.items.length)) : ANY;
    case "map": {
      const names = way ? keysOf(v, c) : null;
      if (way && !names) return WAY;
      return inObject(v, name, c);
    }
    case "mod": {
      const got = exported(c.x, v.file, name) ?? methodOf(unit(c.x, v.file), name);
      return got ? { ...(got.u.bare[got.from] === "(" && !/^(?:async\s+)?function\b/.test(got.u.bare.slice(got.at, got.at + 24)) ? (methodFn(got.u, got, fresh(got.u)) ?? ANY) : fromFile(c, got)), as: name } : { k: "ext", name, path: name };
    }
    case "inst":
    case "cls":
      return ofClass(v, name, c) ?? given(v, name, c);
    case "ext":
      if (/^(?:process|Bun|Deno|import\.meta)(?:\.env)?$/.test(v.path)) return name === "env" ? { k: "ext", name, path: `${v.path}.env` } : name === "NODE_ENV" ? val("production") : { k: "conf", name };
      return { ...v, name, as: name, root: v.root, path: `${v.path}.${name}` };
    case "conf":
      return name === "NODE_ENV" ? val("production") : { k: "conf", name, ...(name === "length" ? { long: true } : null) };
    case "err":
    case "thing":
      // (`rows[0]`, `result.rowCount`: there is one; what stands in it is not known)
      if (v.found) return /^(?:length|rowCount|count|size)$/.test(name) ? val(1) : /^(?:rows|results?|data|recordsets?|0)$/.test(name) ? v : /^err(?:or|ors)?$/.test(name) ? NONE : HIS;
      if (v.two) return either(prop(v.two[0], name, c, way), prop(v.two[1], name, c, way), v.kind);
      return /^status(?:Code)?$/.test(name) && v.status ? val(v.status) : ANY;
    case "who":
    case "free":
    case "way":
      // (`JSON.parse(cookie).userId`, `jwt.decode(token).sub`: whoever wrote the cookie wrote that, too)
      if (v.made && !v.says && (SAYS_ID.test(name) || /^_?(?:id|sub)$/.test(name))) return (c.word = true), { ...v, says: true };
      return v.k === "free" && !v.made && !v.his && c.inside && knownToOne(name) ? { ...SENT, word: true } : v;
    default:
      return v.sent ? v : c.inside && v.k === "any" && /^(?:password|passcode|pin|otp)$/i.test(name) ? BY_SENT : way ? WAY : ANY;
  }
}

/** A property or a method of a class of the project's, looked for in the ones it is made from too. */
export function ofClass(v, name, c) {
  const cls = v.k === "inst" ? v.cls : v;
  const { u } = cls;
  const n = name.replace(/\$/g, "\\$");
  const env = { ...fresh(u), self: v };
  for (const m of u.bare.slice(cls.from, cls.to).matchAll(new RegExp(`(?<![\\w$.])${n}\\s*(?:(\\()|(?::[^=;{}\\n]{1,120})?=(?![=>])\\s*)`, "g"))) {
    const at = cls.from + m.index;
    if (enclosing(u, at, "{") !== cls.from) continue;
    if (!m[1]) return withName(ev(u, at + m[0].length, Math.min(endOf(u, at + m[0].length), cls.to), env, c), name);
    const f = methodFn(u, { from: at + m[0].length - 1, to: cls.to, name }, env);
    if (f) return f;
  }
  const up = /\bextends\s+([A-Za-z_$][\w$]*)\s*(\()?/.exec(u.bare.slice(cls.at, cls.from));
  const base = up && !up[2] ? inFile(c, u, up[1]) : null;
  return base?.k === "cls" && base.at !== cls.at ? ofClass(v.k === "inst" ? { ...v, cls: base } : base, name, c) : null;
}

/** What a class is given: `constructor(private readonly sessions: SessionService)`. */
function given(v, name, c) {
  const cls = v.k === "inst" ? v.cls : v;
  if (/reflector/i.test(name)) return { k: "reflector" };
  const n = name.replace(/\$/g, "\\$");
  const text = cls.u.bare.slice(cls.from, cls.to);
  const type = new RegExp(`\\b(?:private|public|protected|readonly)\\s+(?:readonly\\s+)?${n}\\s*[?!]?\\s*:\\s*([A-Z][\\w$]*)`).exec(text)?.[1];
  // (`constructor(role) { this.role = role; }`, and `new Guard()` that was given none)
  const made = v.as && !type ? /\bconstructor\s*(?=\()/.exec(text) : null;
  if (made) {
    const id = new RegExp(`\\bthis\\s*\\.\\s*${n}\\s*=\\s*([\\w$]+)\\s*[;,}\\n]`).exec(text)?.[1] ?? name;
    const list = argsIn(cls.u, cls.from + made.index + made[0].length);
    const at = list.findIndex(([a, z]) => new RegExp(`^\\s*(?:(?:private|public|protected|readonly)\\s+)*${id.replace(/\$/g, "\\$")}\\s*(?:[?:=]|$)`).test(cls.u.bare.slice(a, z)));
    const eq = at < 0 ? -1 : cls.u.bare.slice(...list[at]).search(/=(?!>)/);
    if (at >= 0) return v.args[at] ?? (eq < 0 ? UNDEF : ev(cls.u, list[at][0] + eq + 1, list[at][1], fresh(cls.u), c));
  }
  const is = type ? inFile(c, cls.u, type) : null;
  return is?.k === "cls" ? { k: "inst", cls: is, args: [], as: name } : { k: "ext", name, path: `${cls.name ?? ""}.${name}` };
}

/** What a class is made from, as a value: `extends AuthGuard("jwt")`. */
function baseOf(v, c) {
  const { u, at, from } = v.cls ?? v;
  const m = /\bextends\s+/.exec(u.bare.slice(at, from));
  const to = m ? at + m.index + m[0].length : 0;
  const ends = m ? /\bimplements\b/.exec(u.bare.slice(to, from)) : null;
  return m ? ev(u, to, ends ? to + ends.index : from, fresh(u), c) : null;
}

const asUrl = (v, c) => (v && (v.k === "val" || v.k === "url" || v.k === "req") ? { k: "url", path: v.k === "url" ? v.path : v.k === "req" ? c.full : String(v.v).replace(/^https?:\/\/[^/]*/, "").split("?")[0], way: v.way } : ANY);

const IS_IN = /^is(?:Un|Not)?(?:Auth|Logged|Signed)/;
/** Whether the project itself puts something under this name: `req.isAuthenticated = !!user`. */
function setHere(x, name) {
  x.set ??= new Map();
  if (!x.set.has(name)) x.set.set(name, [...x.repo.files].some(([p, t]) => JS.test(p) && new RegExp(`\\.${name.replace(/\$/g, "\\$")}\\s*=(?![=>])`).test(t)));
  return x.set.get(name);
}

/** The parts of a request that hold what the visitor sends (Koa has `header` and `headers`). */
const PARTS = { header: "headers", headers: "headers", query: "query", searchParams: "query", params: "params", body: "body", cookie: "cookies", cookies: "cookies", signedCookies: "signed" };
/** `req.name` for a stranger. */
function ofRequest(o, name, c) {
  const set = c.props.get(`${o.p}.${name}`);
  const who = personal(name) || (name === "me" && /^(?:state|locals|var|store)$/.test(o.p));
  if (set) return (c.asked ||= who && truth(set) !== true), set;
  const read = (v) => {
    c.read = true;
    return val(v, true);
  };
  if (o.p === "route") {
    if (name === "id" && c.route !== undefined) return read(c.route);
    if (name !== "config" && name !== "meta") return name === "path" || name === "url" ? read(c.way) : name === "method" ? read(c.method) : BLANK;
    c.read = true;
    return c.config?.(c) ?? BLANK;
  }
  if (Object.hasOwn(PARTS, name)) return { k: "bag", name: PARTS[name] };
  if (/^(?:request|req|raw|node|ctx|context|event)$/.test(name)) return REQ;
  if (/^(?:res|response|reply|set)$/.test(name)) return RES;
  if (/^(?:error|status|redirect)$/.test(name)) return { ...RES, as: name };
  if (/^(?:ip|ips)$/.test(name)) return SOMEBODY;
  if (/^(?:route|routeOptions|routeConfig)$/.test(name)) return { k: "req", p: "route" };
  // (`pre`, `clientContext`: what Hapi's steps and Netlify's own sign-in put there)
  if (/^(?:state|locals|var|store|pre|clientContext|data)$/.test(name)) return c.inside && name === "data" && !c.held ? { k: "bag", name: "body" } : { k: "req", p: name };
  if (/^(?:method|httpMethod)$/.test(name)) return read(c.method);
  if (/^path(?:name)?$/.test(name)) return read(c.path);
  if (name === "url") return { ...read(c.path), tail: true };
  if (/^router?Path$/.test(name)) return read(c.way);
  if (/^(?:originalUrl|href|rawUrl)$/.test(name)) return { ...read(c.full), tail: true };
  if (name === "baseUrl") return read(c.full.slice(0, c.full.length - c.path.length));
  if (name === "nextUrl") return (c.read = true), { k: "url", path: c.full };
  if (/^(?:payload|input|parsedInput)$/.test(name)) return c.inside ? { k: "bag", name: "body" } : ANY;
  if (name === "parent") return c.inside ? { k: "parent" } : ANY;
  if (name === "env") return { k: "conf", name };
  if (name === "jwt") return { k: "ext", name, path: "ctx.jwt" };
  if (name === "oidc") return (c.asked = true), { k: "blank", p: name };
  // (tRPC: `.meta({ mustSignIn: true })`, said on the procedure itself)
  if (name === "meta") return (c.rpc && c.told) || ANY;
  switch (name) {
    case "auth":
      if (!c.inside) return (c.asked = true), c.rpc ? { k: "blank", p: name } : NONE;
    case "session":
    case "nextauth":
      c.asked = true;
      c.x.kept ??= [...c.x.repo.conf].some(([p, t]) => /package\.json$/.test(p) && /"(?:express-session|cookie-session|koa-session|@fastify\/(?:secure-)?session)"\s*:/.test(t));
      return { k: "blank", p: name, there: name === "session" && c.x.kept };
    case "bouncer":
      c.x.guests ??= [...c.x.repo.files.values()].some((t) => /\ballowGuest\s*:\s*true/.test(t));
      return c.x.guests ? ANY : { k: "blank", p: name };
    default: {
      if (PASSES.test(name) && o.p === "") return NEXT;
      // (what a step before this one leaves there for somebody it knows)
      const left = c.left?.get(name);
      if (left === "made") return proof(c);
      if (left === "there" && !who) return FREE;
      if (!who && !left) return ANY;
      // (`if (!req.isAuthenticated)`, a function that nobody calls: it is there whoever asks)
      if (o.p === "" && IS_IN.test(name) && !setHere(c.x, name)) return THING;
      c.asked = true;
      // (a middleware wrote `locals.user = got?.user ?? null`: there `user === undefined` is never so)
      c.x.nulled ??= new Set([...c.x.repo.files].flatMap(([p, t]) => (JS.test(p) ? [...t.matchAll(/\.(\w{2,30})\s*=(?![=>])[^=;\n]{1,160}\bnull\b/g)].map((m) => m[1]) : [])));
      return c.x.nulled.has(name) ? { k: "none", nul: true } : NONE;
    }
  }
}

/** `f(...args)`. */
function call(f, args, c) {
  tick(c);
  switch (f.k) {
    case "next": {
      const a = args[0];
      // (`if (!user) next(new Error("no"))` with no return: the answer is sent, and the rest is done all the same)
      if (a?.k === "err" || a?.k === "failed") {
        c.out = { ...c.out, answered: c.out.answered ?? { status: a.status ?? 500, why: c.turned } };
        return NONE;
      }
      if (a?.k === "val" && /^rout/.test(String(a.v))) throw new Flow("halt");
      const on = !a || a.k === "none" || a.k === "map" || a.k === "req" || a.k === "blank" || (a.k === "val" && !a.v);
      // a check by its name that nobody looked at the answer of: it throws
      if (on && c.pending.some((v) => !v.tested)) {
        c.pending.length = 0;
        throw new Flow("throw", ERR);
      }
      throw new Flow(on ? "on" : "halt", a ?? NONE);
    }
    case "settle":
      f.box.v ??= f.ok ? (args[0] ?? NONE) : FAILED;
      return NONE;
    case "fn":
      return callFn(f, args, c);
    case "matcher": {
      const hits = f.list.k === "list" ? f.list.items.map((v) => (v.k === "re" ? fitsOn(v.re, c.full) : v.k === "val" ? fitsOn(matcherRe(String(v.v)), c.full) : null)) : [null];
      if (!hits.includes(true) && (f.list.open || hits.includes(null))) return WAY;
      c.read = true;
      return val(hits.includes(true));
    }
    case "ext":
      return library(f, args, c);
    case "res":
      // Elysia's `status(401)`, `error(401)`, `redirect("/login")`
      return answer(f.as ?? "", args, c);
    case "parent":
      // SvelteKit's `await parent()`: what the layouts above this page do comes first
      if (c.parent?.() !== "asks") return REQ;
      c.asked = true;
      throw new Flow("throw", ERR, false, { why: "nobody" });
    case "none":
    case "failed":
      throw new Flow("throw", ERR);
    default:
      if (args.some((a) => a.k === "next")) return handed({ as: "nothing" }, c);
      if (c.inside && args.some((a) => amongGiven(a, (g) => !!g.sent, c))) return BY_SENT;
      return args.some((a) => a.way || a.k === "way") ? WAY : SURE.includes(f.k) && !(f.k === "any" && c.inside) ? f : ANY;
  }
}

/** Every way a function of the project's can end for a stranger: Flow[], and whether the address decides between them. */
function endsOf(f, args, c, role = null, self = undefined) {
  if (++c.running > 12) throw new Lost();
  const env = scope(f.env ?? { u: f.u, vars: new Map(), up: null }, f.u, { role: role ?? (args.some((a) => a.k === "next") ? "next" : null), plain: !role && !f.later });
  if (self) env.self = self;
  const { side, split } = c;
  c.side = [];
  c.split = false;
  try {
    let end = null;
    try {
      f.params.forEach(([a, z], n) => bind(f.u, a, z, /^\s*\.\.\./.test(f.u.bare.slice(a, z)) ? listOf(args.slice(n)) : (args[n] ?? NONE), env, c));
      if (f.block) end = steps(f.u, f.from + 1, f.to - 1, env, c);
      else end = new Flow("ret", ev(f.u, f.from, f.to, env, c), c.sent);
    } catch (e) {
      if (!(e instanceof Flow)) throw e;
      end = e;
    }
    const list = [...c.side, end && end.type !== "loop" ? end : new Flow("ret", UNDEF, c.sent)];
    if (role) for (const e of list) e.v &&= settled(e.v, c);
    return { list, split: c.split };
  } finally {
    c.side = side;
    c.split ||= split;
    c.running--;
  }
}

/** What a promise holds, once it is waited for; anything else as it is. */
function settled(v, c) {
  if (v.k === "list") return v.items.some((one) => one.k === "wait") ? { ...v, items: v.items.map((one) => settled(one, c)) } : v;
  if (v.k !== "wait") return v;
  c.pending.push(...v.owed);
  return settled(v.v, c);
}

/** The project's own function, called: what it gives a stranger. One that is `async` gives a promise, which is there whoever asks. */
export function callFn(f, args, c, self = undefined) {
  if (!f.later || c.making) return runFn(f, args, c, self);
  const before = c.pending.length;
  const v = runFn(f, args, c, self);
  return { k: "wait", owed: c.pending.splice(before), v };
}

function runFn(f, args, c, self) {
  const { decides } = c;
  const { list, split } = endsOf(f, args, c, null, self);
  if (f.later) for (const e of list) if (e.type === "ret") e.v = settled(e.v, c);
  const rets = list.filter((e) => e.type === "ret");
  const others = list.filter((e) => e.type !== "ret");
  // (what a look-up decided for itself is in its answer: nobody)
  if (!others.length && rets.every((e) => NO_ONE(e.v) || e.v.empty || (e.v.k === "val" && !e.v.v))) c.decides = decides;
  if (rets.length) {
    c.side.push(...others);
    const got = rets.map((e) => e.v).reduce((a, b) => either(a, b, split ? "way" : "any"));
    return rets.some((e) => e.guess) && truth(got) === null ? BY_SENT : got;
  }
  const last = others.pop();
  c.side.push(...others);
  if (last.type === "throw" && f.later) return { ...FAILED, last };
  throw last;
}

/** A guard of a library's, handed the request and the way on. */
function handed(verdict, c) {
  if (verdict.as !== "nothing") c.says ??= verdict.name;
  if (verdict.as === "asks") {
    c.asked = true;
    throw new Flow("halt", ERR);
  }
  if (verdict.as === "unread") {
    c.split = true;
    c.unread ??= verdict.what;
    c.side.push(new Flow("halt", ERR));
  }
  throw new Flow("on");
}

/** Prisma leaves out what is `undefined`: `update({ where: { id, ownerId: session?.user?.id } })` finds the row for anybody. */
function leftOut(name, path, args, c) {
  if (!/^(?:find(?:First|Unique|Many)\w*|update(?:Many)?|delete(?:Many)?)$/.test(name) || args[0]?.k !== "map") return false;
  c.x.prisma ??= [...c.x.repo.conf].some(([p, t]) => /package\.json$/.test(p) && /"@prisma\/client"\s*:/.test(t));
  const where = c.x.prisma || /prisma/i.test(path) ? safely(() => inObject(args[0], "where", c)) : NONE;
  const all = (where.k === "map" ? (keysOf(where, c) ?? []) : []).map((n) => safely(() => inObject(where, n, c)));
  const none = all.filter((v) => amongGiven(v, IS_NOBODY, c));
  return none.length > 0 && none.length < all.length && none.every((v) => v.undef);
}
const UNDEF = { k: "none", undef: true };
const IS_NOBODY = (v) => v.k === "none" || v.k === "blank" || v.k === "failed" || v.k === "asks" || !!v.made || !!v.lost;
/** The row that is found by the id that somebody sent: they choose whose it is. */
const FOUND = { k: "thing", there: true, found: true, says: true };
/** What stands in that row, `user.role`: they choose the row that suits them, and do not know what else is in it. */
const HIS = { k: "free", his: true };
const SAYS_WHO_IT_IS = (v) => !!v.says;
/** What does more with an id than to look for it: `decrypt(cookie)`, `verifyUser(id, code)`. */
export const NO_SEARCH = /crypt|seal|verif|sign|check|valid|auth|open|decode|parse|token|session|jwt|hash|compare|digest|equal|match|allow|(?:^|_)(?:can|has|is|may)(?:_|[A-Z])|[a-z](?:Can|Has|Is)[A-Z]|log|warn|error|^(?:String|Number|parseInt|push|set|json|send|status|print|append|add)$/;
/** What goes on with a search: `User.findById(id).lean()`, `db.select().from(users).where(eq(users.id, id)).limit(1)`. */
const GOES_ON = /^(?:where|and\w*|or\w*|limit|offset|select|populate|include|lean|exec|execute|first|one|get|all|run|rows|toArray|returning|orderBy|order|single|maybeSingle|take|skip|from|with|join|leftJoin|innerJoin|unwrap|orElseThrow|asMap)$/;
const IS_WAY = (v) => !!v.way || v.k === "way";
/** Whether nobody (or the address) is among what a call is given: `find({ where: { token } })`, `query(sql, [id])`. */
function amongGiven(v, is, c, deep = 0) {
  if (is(v)) return true;
  if (deep > 2) return false;
  if (v.k === "list") return v.items.some((i) => amongGiven(i, is, c, deep + 1));
  if (v.k !== "map") return false;
  return (keysOf(v, c) ?? []).slice(0, 12).some((n) => {
    try {
      const got = inObject(v, n, c);
      return got.k !== "fn" && amongGiven(got, is, c, deep + 1);
    } catch (e) {
      if (!(e instanceof Flow)) throw e;
      return is === IS_NOBODY;
    }
  });
}

/** The status an answer or an error is made with: `new Response(null, { status: 401 })`, `fail(401)`, `new ForbiddenError()`. */
function statusIn(name, args, c) {
  for (const v of args) {
    if (v.k === "val" && typeof v.v === "number" && v.v >= 100 && v.v < 600) return v.v;
    if (v.k === "val" && /^(?:UNAUTHORIZED|UNAUTHENTICATED|FORBIDDEN)$/i.test(v.v)) return /^F/i.test(v.v) ? 403 : 401;
    if (v.k === "map") for (const key of ["status", "statusCode", "code"]) {
      const got = statusIn("", [safely(() => inObject(v, key, c))], c);
      if (got) return got;
    }
  }
  return /unauthori[sz]ed|unauthenticated/i.test(name) ? 401 : /forbidden/i.test(name) ? 403 : /notFound/i.test(name) ? 404 : undefined;
}

/** An answer a handler gives back: { k: "thing", status, to, body }. */
function answer(name, args, c) {
  const at = args.findLast((v) => (v.k === "val" && typeof v.v === "string") || v.k === "url");
  return { k: "thing", status: statusIn(name, args, c), to: /redirect/i.test(name) ? (at ? textOfUrl(at) : "") : undefined, body: args[0] };
}

/** Something was done after a refusal was sent: `if (!user) res.status(401).end(); await remove(id)`. */
function worked(c, name, path = name) {
  const { answered: a, status } = c.out;
  if (!c.inside || !(a ? REFUSED(a.status) || a.why : REFUSED(status)) || /^(?:JSON|Math|Object|Array|Date|String|Number|Buffer|process|set(?:Timeout|Immediate))\b/.test(path)) return;
  if (a ? !/^(?:log|audit|track|metric|capture|report|now$|time|warn|error|info|debug|close$|release$)/i.test(name) : /^(?:delete|destroy|remove|unlink|update|create|insert|upsert|save|run|exec|query|find|select|all|first|count|put|send|fetch|charge|transaction|from|prepare|add$|doc$|collection|patch|replace|publish|enqueue|upload)/i.test(name)) c.out = { ...c.out, after: true };
}

/** What a library gives a handler that is no guard: what the visitor sent, read or put into a shape; or null. */
function inHandler({ name, path }, a, args, c) {
  const what = args.slice(1, 3).find((v) => v.k === "val" && typeof v.v === "string")?.v;
  if (a.k === "req" && /^(?:read\w*(?:Body|FormData|Form|JSON|Json)|parse\w*(?:Body|Form|JSON|Json)|get(?:Validated)?(?:Query|RouterParams?)|(?:raw|text|form|json)Body|buffer|formData)$/.test(name)) return what ? bagged({ name: "query" }, what, c) : FREE;
  if (name === "setResponseStatus") return (c.out = { ...c.out, status: statusIn("", args, c) }), NONE;
  if (path === "JSON.parse" || /^(?:Number|parseInt|parseFloat|BigInt)$/.test(path) || (/^(?:parse|safeParse|validate|cast|decode)(?:Async|Sync)?$/.test(name) && (a.k === "free" || a.k === "bag"))) return a.k === "val" || NO_ONE(a) ? null : a;
  return null;
}

/** What a call that reads the session gives for nobody: some libraries give an answer to everybody, with nobody in it. */
function readFrom({ name, path, spec, root, calls }) {
  const own = /(?:^|\.)auth\.(getUser|getSession)$/.exec(path)?.[1];
  if (name === "getClaims") return told(NONE, NONE);
  if (own && !calls?.some((k) => k.name === "auth")) return told(EMPTY, own === "getUser" ? OF_NOBODY : NONE);
  if (/\bauth\b/.test(path.replace(/\.\w+$/, "")) && !/\.api\./.test(path)) return MAYBE;
  return { k: "blank", there: (name === "auth" && /^@clerk\//.test(spec ?? "")) || /^get(?:Iron|User)Session$/.test(name) || /SessionStorage\b/.test(path) || /SessionStorage$/.test(root ?? "") };
}

/** The first number of a package's version in the package.json nearest to a file, or null. */
export function majorOf(x, name, file = "") {
  const of = (p) => new RegExp(`"${name}"\\s*:\\s*"[^\\d"]*(\\d+)`).exec(x.repo.conf.get(p) ?? "")?.[1];
  const parts = file.split("/").slice(0, -1);
  for (let n = parts.length; n >= 0; n--) if (of([...parts.slice(0, n), "package.json"].join("/"))) return +of([...parts.slice(0, n), "package.json"].join("/"));
  const any = file ? null : [...x.repo.conf.keys()].find((p) => p.endsWith("/package.json") && of(p));
  return any ? +of(any) : null;
}

/** Whether a library gives a promise here: before somebody waits for it, that is there whoever asks. */
function isLate({ name, path, spec, calls }, args, c) {
  if (c.making) return false;
  if (/^@clerk\/nextjs/.test(spec ?? "") && /^(?:auth|protect|currentUser)$/.test(name)) return name === "currentUser" || (majorOf(c.x, "@clerk/nextjs") ?? 6) >= 6;
  if (name === "auth") return !!calls?.some((k) => k.name === "NextAuth");
  if (/^(?:compare|verify)$/.test(name)) return /bcrypt|argon2|^jose|^hono/.test(spec ?? "") && !args.some((v) => v.k === "fn");
  return VERIFIES.test(name) || /^(?:unstable_)?getServerSession$|^getIronSession$|^getClaims$/.test(name) || /(?:^|\.)(?:auth|api)\.get(?:User|Session)$/.test(path) || (name === "getToken" && /^next-auth/.test(spec ?? ""));
}

const TAKES_APART = /^(?:jwt_?)?(?:decode\w*|parse|deserialize|from)$/i;
/** Calls that only write something down, and ask nothing about it. */
const NOTES_DOWN = /^(?:create|insert|log|info|warn|debug|error|track|capture|emit|send|add|set|write|save|push|record|publish|incr|increment|observe)/i;
const textOfUrl = (v) => String(v.k === "url" ? v.path : v.k === "val" ? v.v : "login");
/** A call of something that is not in this project. */
function library(f, given, c) {
  const { name, path } = f;
  const args = /^(?:Promise\.\w+|use|cache)$/.test(path) ? given.map((v) => settled(v, c)) : given;
  const late = (v) => (isLate(f, given, c) ? { k: "wait", owed: [], v, name: path } : v);
  // (what `createHmac(...)` makes is always there, whoever asks)
  const grown = () => ({ k: "ext", name, path, as: f.as, root: f.root, spec: f.spec, calls: [...(f.calls ?? []), { name, args }], ...(/\bcreateHmac\b/.test(path) && { there: true }) });
  // (Nest: marks made of marks, `applyDecorators(UseGuards(AuthGuard("jwt")), ApiBearerAuth())`)
  if (name === "applyDecorators" || /^Api[A-Z]/.test(name)) return grown();
  if (args.some((a) => a.k === "next") && !f.later) {
    // passport.authenticate("jwt", (err, user) => ...)(req, res, next): the function is told that there is nobody
    const told = name === "authenticate" ? f.calls?.at(-1)?.args.find((v) => v.k === "fn") : null;
    if (!told) return handed(judged({ ...f, calls: f.calls ?? [] }, c), c);
    c.asked = true;
    const who = f.calls.at(-1).args[0];
    callFn(told, [NONE, c.inside && who?.k === "val" && strategy(c.x, String(who.v)) === "sent" ? BY_SENT : val(false), THING], c);
    return NONE;
  }
  const a = args[0] ?? NONE;
  // (`const { error } = schema.validate(req.body)`: anybody can send what has the right shape)
  // (`schema.parse(process.env)`: the settings, and what is in them is still what only the app knows)
  if (/^(?:safeParse|parse|validate)(?:Async|Sync)?$/.test(name) && path.includes(".") && a.k === "ext" && /^(?:process|Bun|Deno|import\.meta)\.env$/.test(a.path)) return /^parse/.test(name) ? a : { ...a, shaped: true };
  if (/^(?:safeParse|validate)(?:Async|Sync)?$/.test(name) && path.includes(".") && (a.k === "free" || (a.k === "bag" && !/^(?:headers|cookies)$/.test(a.name))) && !c.making) return { ...a, shaped: true };
  // (`const getUser = cache(async () => ...)`, and `getUser()`: the function in there is run)
  const kept = c.running && !c.making ? f.calls?.at(-1) : null;
  if (kept && kept.name === name && (c.inside || /cache|memo|once/i.test(name)) && kept.args.some((v) => v.k === "fn")) return callFn(kept.args.findLast((v) => v.k === "fn"), args, c);
  const mine = path.includes(".") ? c.x.decorated(name) : null;
  if (mine?.k === "fn") return callFn(mine, args, c);
  if (a.k === "cls" && /^(?:get|resolve)$/.test(name)) return { k: "inst", cls: a, args: [], as: a.as ?? a.name };
  if (c.gate && (path === "NextResponse.next" || (path === "NextResponse.rewrite" && !/log-?in|sign-?in|40[134]|denied|unauth|forbidden/i.test(textOfUrl(a))) || /intl|i18n/i.test(f.spec ?? ""))) return { k: "thing", pass: true };
  if (a.says && /^(?:Number(?:\.parse\w+)?|parseInt|parseFloat|BigInt|\w*ObjectId)$/.test(path)) return a;
  if (/^(?:String|decodeURI(?:Component)?|Buffer\.from|atob|Promise\.resolve|Object\.freeze|structuredClone)$/.test(path)) return a;
  switch (path) {
    case "Boolean":
      return truth(a) === null ? a : val(truth(a));
    case "Object.assign":
      if (!/^(?:req|blank|res)$/.test(a.k)) return ANY;
      for (const from of args.slice(1)) for (const n of keysOf(from, c) ?? []) store({ c }, { of: a, prop: n }, "=", null, inObject(from, n, c));
      return a;
    case "Array.from":
      return a.k === "list" || a.made || a.lost ? a : { k: "list", items: [], open: true };
    case "Array.isArray":
      return a.k === "list" ? val(true) : a.k === "val" || a.k === "none" ? val(false) : ANY;
    case "Object.keys":
    case "Object.values":
    case "Object.entries": {
      const names = a.k === "map" ? keysOf(a, c) : null;
      if (!names) return { k: "list", items: [], open: true };
      return { k: "list", open: false, items: names.map((n) => (path === "Object.keys" ? val(n) : path === "Object.values" ? inObject(a, n, c) : { k: "list", open: false, items: [val(n), inObject(a, n, c)] })) };
    }
    case "Promise.all":
      return a.k === "list" && a.items.some((v) => v.k === "failed") ? FAILED : a;
    case "Promise.reject":
      return FAILED;
    case "require":
      return ANY;
    default:
  }
  if (/^(?:console|logger|log|winston|pino|debug)\b/i.test(path)) return NONE;
  if (!f.calls?.length && /^(?:(?:Next)?Response\.(?:json|error)|json|data|text|html|fail|(?:json|error)Response|problem)$/.test(path)) return answer(name, args, c);
  if (/^(?:Boom|httpErrors|createHttpError)\./.test(path)) return { ...ERR, status: statusIn(name, args, c) };
  if (name === "promisify") return a.k === "ext" ? { ...a, later: true } : a;
  if (name === "createRouteMatcher") return { k: "matcher", list: a };
  if (/^(?:minimatch|isMatch|matchPath)$/.test(name)) return WAY;
  if (!c.running) return grown();
  // what frameworks read the request with, given the request
  if (a.k === "req" || !args.length || (a.k === "val" && /^get(?:Cookie|(?:Request)?Header)$/.test(name))) {
    // (hono: `getSignedCookie(c, secret, "sid")`; TanStack Start: `getCookie("sid")`)
    const what = args.slice(a.k === "req" ? 1 : 0, 3).find((v) => v.k === "val" && typeof v.v === "string")?.v ?? "";
    if (/^(?:getHeader|getRequestHeader|header)$/.test(name)) return bagged({ name: "headers" }, what, c);
    if (name === "getSignedCookie") return bagged({ name: "signed" }, what, c);
    if (name === "getSessionCookie") return proof(c);
    // (a name that is not in the code is a cookie's name, too: `getCookie(event, config.cookieName)`)
    if (/^(?:getCookie|parseCookies|cookies)$/.test(name)) return what || (name === "getCookie" && args.length > 1) ? bagged({ name: "cookies" }, what, c) : { k: "bag", name: "cookies" };
    if (/^(?:getHeaders|getRequestHeaders|headers)$/.test(name)) return { k: "bag", name: "headers" };
    // (h3: a session is there for everybody, and what is in it is not)
    if (name === "useSession" && args.length) return (c.asked = true), told(EMPTY);
    if (name === "useRuntimeConfig") return { k: "conf", name: "config" };
    if (/^(?:getRequestURL|parseurl|getRequestPath|getPathname)$/.test(name)) return (c.read = true), /Path|name$/.test(name) ? val(c.full, true) : { k: "url", path: c.full };
    if (/^(?:getRequestEvent|useEvent)$/.test(name)) return REQ;
    if (name === "getMethod") return (c.read = true), val(c.method, true);
  }
  // (`jwt.decode(token)`, `JSON.parse(cookie)`: taken apart, and nothing is asked about who wrote it)
  // (and a digest stands for what it is made of: `digest(given) === digest(process.env.KEY)`)
  if (((a.made || a.lost) && TAKES_APART.test(name) && !/next-auth/.test(f.spec ?? "")) || (args.length && (name === "encode" || (name === "update" && /createHash/.test(path))))) return a;
  // (a key that the visitor sends as well makes what they can make themselves)
  if (name === "createHmac" && args[1]?.k === "free" && !args[1].his) return args[1];
  if (name === "digest" && /\bsubtle\b/.test(path) && args.length > 1) return hashed(args[1]);
  if (c.inside) {
    const got = inHandler(f, a, args, c);
    if (got) return got;
  }
  if (path === "url.parse" || (name === "parse" && f.spec === "url")) return asUrl(a, c);
  // (Remix's `createCookie("uid").parse(header)` gives what is in that one cookie)
  if (name === "parse" && /cookie/i.test(`${path} ${f.spec}`)) return f.calls?.some((k) => k.name === "createCookie") ? ((c.asked = true), NONE) : { k: "bag", name: "cookies" };
  // (a guest is given a name: `id ??= randomUUID()`)
  if (/^(?:randomUUID|nanoid|uuid(?:v\d)?|createId|cuid2?|ulid)$/.test(name)) return THING;
  // (remix-auth: `isAuthenticated(request, { failureRedirect: "/login" })`)
  const away = name === "isAuthenticated" && args.some((v) => v.k === "map") ? safely(() => inObject(args.find((v) => v.k === "map"), "failureRedirect", c)) : NONE;
  if (away.k === "val") throw (c.asked = true), new Flow("throw", { ...answer("redirect", [away], c), k: "err" }, false, { why: "nobody" });
  // (made and not sent, when nobody returns it: `if (!user) NextResponse.redirect(login)`)
  if ((/^(?:redirect|redirectDocument|replace)$/.test(name) && /react-router|remix/.test(f.spec ?? "")) || /^(?:Next)?Response\.redirect$/.test(path)) return answer("redirect", args, c);
  if (/^(?:permanentR|r)edirect$/.test(name) || (name === "error" && /svelte/.test(f.spec ?? "")) || name === "abort" || (/^(?:unauthorized|forbidden|notFound)$/.test(name) && /next/.test(f.spec ?? ""))) throw new Flow("throw", { ...answer(name, args, c), k: "err" });
  if (/^serverSupabase(?:ServiceRole|Client)$/.test(name)) return { k: "ext", name: "client", path: "client" };
  if (name === "createError") return { ...ERR, status: statusIn(name, args, c) };
  if (name === "sendError" && c.inside) return answer(name, args[1]?.status ? [val(args[1].status)] : args, c);
  worked(c, name, path);
  const fns = args.filter((v) => v.k === "fn");
  // (`from("pans").update({ by: user?.id })` writes that nobody did it, and is done all the same)
  const writing = WRITES.test(name) && !KEEPS.test(path);
  const nobody = args.some((v) => !(writing && path.includes(".") && v.k === "map" && !keysOf(v, c)?.includes("where")) && amongGiven(v, IS_NOBODY, c)) && !leftOut(name, path, args, c);
  // (`User.findById(req.get("x-user-id"))`: whoever sends the id of somebody finds them, and not where a token has to fit as well)
  const his = c.bold && !NO_SEARCH.test(name) && args.some((v) => amongGiven(v, SAYS_WHO_IT_IS, c)) && !args.some((v) => amongGiven(v, (g) => IS_NOBODY(g) && !g.says, c));
  // (`createHmac("sha256", key).update(userId)` looks for nobody: it gives what only the app can write)
  if (his && !fns.length) return /hmac/i.test(path) ? grown() : late(FOUND);
  const token = nobody || personal(path.replace(/^(?:\w*[cC]lient|db|prisma)\b/, ""));
  // jwt.verify(token, key), and with a function that is told of the error
  // (one that is called `verify` and is not here to be read may throw or give nothing: it hangs on what is done with that)
  const verifies = VERIFIES.test(name) || (name === "verify" && (/jwt|jsonwebtoken|jose/i.test(`${path} ${f.spec ?? ""}`) || (nobody && (f.spec || path !== name))) && path !== "ctx.jwt.verify");
  const sent = c.inside && !nobody && args.some((v) => amongGiven(v, (g) => !!g.sent, c));
  if (verifies && sent) {
    // (`jwt.verify(body.token, key)`: what is sent is wrong, and it throws)
    c.out = { ...c.out, guess: true };
    throw new Flow("throw", ERR, false, { why: "nobody" });
  }
  if (verifies) {
    c.asked = true;
    if (fns.length) {
      callFn(fns.at(-1), [ERR, NONE], c);
      return NONE;
    }
    if (VERIFIES.test(name) || f.later || /^(?:jose|hono)/.test(f.spec ?? "")) return late(FAILED);
    throw new Flow("throw", ERR);
  }
  // (Shopify's `authenticate.admin(request)` answers by itself: it throws the way to the sign-in)
  if (/(?:^|\.)authenticate\.(?:admin|public\.\w+)$/.test(path) && a.k === "req") throw (c.asked = true), new Flow("throw", ERR, false, { why: "nobody" });
  if (path === "ctx.jwt.verify") return (c.asked = true), val(false);
  // (written down first and asked after: `await db.note.create(...); if (!user) return { error }`)
  if (c.inside && !nobody && writing) c.out = { ...c.out, done: true };
  if (sent && /Or(?:Throw|Fail)$/.test(name)) c.tried = true;
  // (a captcha's answer says that somebody is there, and nothing of who it is)
  if (sent) return CAPTCHA.test(path) || args.some((v) => v.k === "val" && CAPTCHA.test(String(v.v))) ? ANY : late(BY_SENT);
  if (/^(?:timingSafeEqual|compare|compareSync|safeCompare)$/.test(name)) return args.length > 1 && args.every((v) => v.k === "free" || v.lost) && !(args.some((v) => v.his) && args.some((v) => v.made && !v.says)) ? FREE : nobody || args.some(OWN_SECRET) ? ((c.asked = true), c.unfit++, late(val(false))) : ANY;
  if (READS_WHO.test(name) && !(c.inside && args.length && args.every((v) => (v.k === "free" && !v.made) || v.k === "val"))) {
    c.asked = true;
    // (one of the project's that is not here to be read may turn a stranger away by itself)
    if (!path.includes(".") && !isLate(f, args, c) && (!f.spec || /^(?:\.|[@~#]\/|\$lib)/.test(f.spec)) && !/^(?:getUserSession|serverSupabase\w+)$/.test(name)) {
      // (`const me = await readSession(req); if (!me) log("a guest")`: looked at, so it does not throw)
      c.decides = true;
      const v = { ...readFrom(f), far: { tested: false }, ext: grown() };
      c.far.push(v.far);
      return v;
    }
    return late({ ...readFrom(f), nul: /next-auth|@clerk|better-auth/.test(f.spec ?? ""), ext: grown() });
  }
  if (fns.length) {
    // `db.get(sql, [token], (err, row) => ...)`; a function handed to a wrapper waits for its request
    const fn = fns.at(-1);
    // (Passport's function is called with the request, not here)
    if (!c.making && name !== "authenticate" && fn.params.length && !fn.params.some(([p, z]) => PASSES.test(fn.u.bare.slice(p, z).trim()))) callFn(fn, [c.inside && !/^_?e(?:rr(?:or)?)?\b/i.test(fn.u.bare.slice(...fn.params[0]).trim()) ? (nobody ? NONE : ANY) : NONE, his ? FOUND : nobody ? NONE : ANY, ANY], c);
    return grown();
  }
  if (CHECKS_WHO.test(name) && (token || args.some((v) => v.k === "req" && personal(name)))) {
    c.asked = true;
    const v = { k: "asks", tested: false, ext: grown() };
    if (isLate(f, args, c)) return { ...late(v), owed: [v] };
    c.pending.push(v);
    return v;
  }
  // (`OPEN.includes(path)` where nothing in the project is called OPEN: there is nothing to name)
  if (!NOTES_DOWN.test(name) && args.some((v) => amongGiven(v, IS_WAY, c) || ((v.k === "req" || v.k === "url") && LETS.test(name)))) return (c.unread ??= !f.spec && !f.calls && /^(?:includes|has|some|indexOf)$/.test(name) ? null : path), WAY;
  if (REFUSED_WORDS.test(name) && token) return (c.asked = true), THING;
  if (BANNED_WORDS.test(name)) return NONE;
  if (nobody && path.includes(".") && BUILDS.test(name) && (name !== "find" || a.k === "map")) return { ...NO_ROWS, flat: true };
  if (nobody && QUERIES.test(name)) return NO_ROWS;
  if (nobody) return NONE;
  if (!token || (args.length && !args.some((v) => v.k === "req"))) return grown();
  c.named = true;
  return NONE;
}

/** Work that is done, and what is written down only to know the visitor by. */
const WRITES = /^(?:create|insert|update|upsert|delete|destroy|remove)(?:One|Many)?$/;
const KEEPS = /session|log|audit|attempt|rate|limit|cookie|cache|token|header|event|visit|params|hash|hmac/i;
const STRING = /^(?:startsWith|endsWith|includes|indexOf|split|toLowerCase|toUpperCase|trim|slice|substring|substr|replace|replaceAll|match|charAt|at|concat|toString|search|normalize|localeCompare)$/;
const RESPONDS = /^(?:json|send|end|sendStatus|redirect|render|sendFile|text|html|body|write|writeHead|status|code|type|set|header|setHeader|cookie|clearCookie|notFound|newResponse|location|vary|append|format|jsonp|response|unauthorized|forbidden)$/;

/** The hash of a thing stands for the thing, and has a length whatever that is: the hash of nothing is one that nobody has. */
const hashed = (v) => (v.k === "none" ? v : { ...(v.lost ? MADE : v), size: 32 });

/** `of.name(...args)`. */
function method(of, name, args, c, p) {
  tick(c);
  const a = args[0] ?? NONE;
  if (/^(?:then|catch|finally)$/.test(name) && of.k !== "map" && of.k !== "inst") return awaited(of, name, args, c);
  if (name === "unless") return { k: "unless", of, opts: a, as: of.as };
  if (name === "digest" && /^(?:val|free|conf|none)$/.test(of.k)) return hashed(of);
  // (`Buffer.from(given).equals(Buffer.from(KEY))`)
  if (name === "equals" && args.length === 1 && [of, a].some((v) => v.made || v.lost)) return joins("===", of, a, c);
  if (name === "bind" && !(of.k === "ext" && args.some((v) => amongGiven(v, IS_NOBODY, c)))) return of;
  if ((name === "call" || name === "apply") && of.k === "fn") return callFn(of, name === "call" ? args.slice(1) : args[1]?.k === "list" ? args[1].items : [], c);
  switch (of.k) {
    case "val": {
      if (of.v === null || of.v === undefined) throw new Flow("throw", ERR);
      if (typeof of.v === "string" && STRING.test(name)) {
        if (of.lost && name === "at") return NONE;
        const real = args.map((v) => (v.k === "val" ? v.v : v.k === "re" && v.re ? v.re : args));
        if (real.includes(args)) return of.way || args.some((v) => v.k === "way") ? ((c.unread ??= textual(p)), WAY) : ANY;
        // (a list of the visitor's own lengths: nothing longer than an address is made)
        const got = of.v.length > (args.some((v) => v.k === "re") ? LONGEST : 4000) ? null : of.v[name](...real);
        // (what comes after the "?" is the visitor's to write: `req.url.includes("/public")` is so for whom it suits)
        if (of.tail && /^(?:includes|endsWith|match|search|indexOf)$/.test(name) && (!got || got === -1)) return FREE;
        return Array.isArray(got) ? { k: "list", open: false, items: got.slice(0, 200).map((s) => (s === undefined ? NONE : val(s, of.way))) } : got === null || got === undefined ? NONE : { ...val(got, of.way), tail: of.tail && typeof got === "string", lost: of.lost && got === "" };
      }
      return of.way ? WAY : of.lost ? of : ANY;
    }
    case "list":
      return listed(of, name, args, c, p);
    case "re":
      if (name !== "test" && name !== "exec") return ANY;
      if (a.tail && of.re && !of.re.source.startsWith("^") && !fitsOn(of.re, a.v)) return FREE;
      if (a.k === "val" && of.re && String(a.v).length <= LONGEST) return name === "test" ? val(of.re.test(String(a.v))) : of.re.test(String(a.v)) ? THING : NONE;
      return a.way || a.k === "way" ? ((c.unread ??= textual(p)), WAY) : a.k === "none" ? val(false) : a.k !== "free" ? ANY : name === "test" ? FREE : a;
    case "none":
    case "failed":
      throw new Flow("throw", ERR);
    case "asks":
      of.tested = true;
      return NONE;
    case "blank":
      if (name === "getUserOrFail") throw new Flow("throw", ERR, false, { why: "nobody" });
      // (AdonisJS: `auth` is there for everybody, `auth.user` is not: `auth.use("web").login(user)`)
      // (`bouncer.authorize(edit, post)`; an ability may be open to guests, and says so)
      if (of.p === "bouncer") return name === "authorize" ? ((c.asked = true), { ...FAILED, last: { why: "nobody" } }) : name === "with" ? of : /^(?:denies|allows)$/.test(name) ? ((c.asked = true), val(name === "denies")) : ANY;
      if (of.p === "auth" && /^(?:use|login\w*|logout|remember)$/.test(name)) return name === "use" ? of : ANY;
      // `admin.auth().verifyIdToken(token)`
      if (VERIFIES.test(name) || /^(?:verify|require|protect|assert|authenticate)/i.test(name)) return (c.asked = true), FAILED;
      return /^(?:getUser|getSession|data)/.test(name) ? MAYBE : NONE;
    case "bag":
      if (/^(?:get|has|getAll|header|param)$/.test(name)) return a.k === "val" ? (name === "has" ? isIn(of, String(a.v), c) : bagged(of, String(a.v), c)) : of.name === "cookies" ? bagged(of, "", c) : FREE;
      return prop(of, name, c);
    case "url":
      return method(val(of.path, true), name, args, c, p);
    case "req":
      return name === "parent" && c.parent ? call({ k: "parent" }, args, c) : ofVisitor(of, name, args, c);
    case "res":
      if (/^(?:throw|assert)$/.test(name)) throw new Flow("throw", ERR);
      if (name === "takeover") return (c.out = { ...c.out, took: true }), RES;
      if (RESPONDS.test(name)) {
        const at = /^(?:status|code|sendStatus|writeHead|unauthorized|forbidden)$/.test(name) ? statusIn(name, args, c) : undefined;
        if (at) c.out = { ...c.out, status: at };
        if (/^(?:json|send|end|sendStatus|redirect|render|sendFile|jsonp|unauthorized|forbidden)$/.test(name)) {
          c.sent = true;
          // (the first answer is the one that is sent; `res.render("login")` for nobody sends them to the sign-in)
          const { to, body } = answer(name === "render" && TO_SIGN_IN.test(textOfUrl(a)) && c.turned ? "redirect" : name, args, c);
          if (!c.out.answered) c.out = { ...c.out, answered: { status: a.k === "err" ? (a.status ?? 500) : (c.out.status ?? 200), to, body, why: c.turned } };
        }
        return RES;
      }
      return ANY;
    case "reflector":
      return metadata(args, c);
    case "super": {
      const base = baseOf(of.of, c);
      const own = base?.k === "cls" ? ofClass({ ...of.of, cls: base }, name, c) : null;
      if (own?.k === "fn") return callFn(own, args, c, of.of);
      if (name === "handleRequest" && base && truth(args[1] ?? NONE) === false) throw new Flow("throw", ERR);
      if (name !== "canActivate" || !base) return ANY;
      if (judged(base, c).as !== "asks") return val(true);
      c.asked = true;
      throw new Flow("throw", ERR);
    }
    case "map": {
      const f = inObject(of, name, c);
      return f.k === "none" ? (args.some((v) => v.way) ? WAY : ANY) : call(f, args, c);
    }
    case "inst":
    case "cls": {
      const f = prop(of, name, c);
      return f.k === "fn" ? callFn(f, args, c, of) : call(f, args, c);
    }
    case "conf":
      // (`env.SESSIONS.get(token)`, a store and no setting)
      if (name === "get" && args.length && (a.k !== "val" || a.lost)) return IS_NOBODY(a) ? NONE : ANY;
      if ((c.inside || /^(?:prepare|idFromName|fetch)$/.test(name)) && !/^(?:get|getOrThrow|split|includes|startsWith|endsWith|trim|toString)$/.test(name)) return library({ k: "ext", name, path: `env.${name}` }, args, c);
      return name === "get" || name === "getOrThrow" ? { k: "conf", name: "" } : args.some((v) => v.way) ? ((c.unread ??= textual(p)), WAY) : name === "split" ? { k: "list", items: [], open: true } : of;
    case "fn":
      return ANY;
    case "who":
    case "free":
      if (of.made) return /^(?:startsWith|endsWith|includes)$/.test(name) ? FREE : of;
      return of.k === "free" && c.inside && /^get/.test(name) && a.k === "val" && knownToOne(String(a.v)) ? SENT : of;
    default: {
      if (of.sent) return of;
      if (of.found && GOES_ON.test(name)) return of;
      // `(await rules()).some((r) => r.matches(path))`: a list that is not in the code
      if ((of.k === "any" || (of.k === "ext" && of.calls?.length)) && a.k === "fn" && ON_LISTS.test(name)) return listed({ k: "list", items: [], open: true }, name, args, c, p);
      worked(c, name);
      const f = prop(of, name, c);
      return call(f, args, c);
    }
  }
}

const ON_LISTS = /^(?:some|every|find|findIndex|filter|map|flatMap|forEach)$/;
/** The words an address was held against that could not be read. */
const textual = (p) => shownAt(p.u, Math.max(0, p.i - 200, p.u.bare.lastIndexOf("\n", p.i - 1) + 1), p.i, 200).split(/\b(?:if|while|return)\b[\s(!]*|&&|\|\||;/).filter((s) => s.trim()).at(-1)?.trim().slice(0, 60) ?? "";

/** `.then(...)`, `.catch(...)`: a check that fails goes to the second. */
function awaited(from, name, args, c) {
  const of = settled(from, c);
  const fails = of.k === "failed" || of.k === "asks";
  if (of.k === "asks") of.tested = true;
  const fn = name === "catch" ? (fails ? args[0] : null) : name === "then" ? (fails ? args[1] : args[0]) : args[0];
  if (!fn) return of;
  const given = name === "finally" ? [] : [fails ? (of.last?.v ?? ERR) : of];
  try {
    const got = settled(within(c, fails && (of.last?.why || !of.last?.said) ? "thrown" : null, () => call(fn, given, c)), c);
    return name === "finally" ? of : got;
  } catch (e) {
    if (e instanceof Flow && e.type === "throw") return FAILED;
    throw e;
  }
}

/** A method of a list: each thing in it is held against the address, one by one. */
function listed(list, name, args, c, p) {
  const a = args[0] ?? NONE;
  const more = () => ((c.unread ??= textual(p)), WAY);
  const items = list.items.slice(0, 400);
  const each = (item, n = 0) => (a.k === "re" ? method(a, "test", [item], c, p) : call(a, [item, val(n), list], c));
  if (name === "includes" || name === "has" || name === "indexOf") {
    const eqs = items.map((v) => truth(equals(v, a)));
    const at = eqs.indexOf(true);
    if (a.k === "none" || (a.lost && at < 0)) return name === "indexOf" ? val(-1) : val(false);
    if (at >= 0) return name === "indexOf" ? val(at) : val(true);
    if (a.made && !eqs.includes(null)) return name === "indexOf" ? val(-1) : val(false);
    if (list.open || eqs.includes(null) || a.k !== "val") return a.way || a.k === "way" ? more() : a.k === "val" ? ANY : a.k === "who" || a.k === "free" ? a : ANY;
    return name === "indexOf" ? val(-1) : val(false);
  }
  if (name === "some" || name === "every" || name === "find" || name === "findIndex" || name === "filter") {
    if (!args.length) return ANY;
    const want = name !== "every";
    const seen = items.map((v, n) => [v, each(v, n)]);
    const hit = seen.find(([, r]) => truth(r) === want);
    if (name === "filter") return { k: "list", items: seen.filter(([, r]) => truth(r) !== false).map(([v]) => v), open: list.open };
    if (hit) return name === "find" ? hit[0] : name === "findIndex" ? val(items.indexOf(hit[0])) : val(want);
    const odd = [...seen.map(([, r]) => r).filter((r) => truth(r) === null), ...(list.open ? [safely(() => each(WAY))] : [])].filter((r) => truth(r) === null);
    if (odd.length) return odd.some((r) => r.k === "way") ? more() : graver(...odd);
    return name === "find" ? NONE : name === "findIndex" ? val(-1) : val(!want);
  }
  if (name === "map" || name === "flatMap") {
    const got = items.map((v, n) => each(v, n));
    return { k: "list", items: name === "flatMap" ? got.flatMap((v) => (v.k === "list" ? v.items : [v])) : got, open: list.open };
  }
  if (name === "reduce" || name === "reduceRight") {
    const all = name === "reduce" ? [...items] : items.toReversed();
    let got = args.length > 1 ? args[1] : (all.shift() ?? NONE);
    for (const v of all) got = call(a, [got, v, ANY, list], c);
    return list.open ? ANY : got;
  }
  if (name === "forEach") {
    items.forEach((v, n) => each(v, n));
    if (list.open) each(WAY);
    return NONE;
  }
  if (name === "concat") return { k: "list", items: [...items, ...args.flatMap((v) => (v.k === "list" ? v.items : [v]))], open: list.open || args.some((v) => (v.k === "list" ? v.open : v.k !== "val")) };
  if (name === "join") return items.every((v) => v.k === "val") && !list.open ? val(items.map((v) => v.v).join(a.k === "val" ? a.v : ",").slice(0, 8000), items.some((v) => v.way)) : ANY;
  if (name === "at") return a.k === "val" ? (items.at(a.v) ?? (list.open ? WAY : NONE)) : ANY;
  if (name === "slice" || name === "sort" || name === "reverse" || name === "flat" || name === "values" || name === "keys") return name === "slice" && args.every((v) => v.k === "val") ? { ...list, items: items.slice(...args.map((v) => v.v)) } : list;
  if (name === "pop" || name === "shift") return (name === "pop" ? items.at(-1) : items[0]) ?? NONE;
  if (!list.empty) return ANY;
  if (/OrThrow$|OrFail$/.test(name)) return FAILED;
  return /^(?:single|maybeSingle)$/.test(name) ? told(NONE, OF_NOBODY) : /^(?:first|get|one\w*|take\w*|executeTakeFirst|next)$/.test(name) ? NONE : list;
}

const safely = (f) => {
  try {
    return f();
  } catch (e) {
    if (!(e instanceof Flow)) throw e;
    return WAY;
  }
};

/** The same for a list of routes that is read, each with steps of its own: what is too long to read is not known. */
export const softly = (c, f) => {
  c.steps = 0;
  return reading(() => safely(f), () => ANY);
};

/** `req.isAuthenticated()`, `c.req.header("authorization")`, `ctx.throw(401)`: a method of what a guard is handed. */
function ofVisitor(of, name, args, c) {
  const a = args[0] ?? NONE;
  const word = a.k === "val" ? String(a.v) : "";
  const yes = (v) => ((c.asked = true), v);
  if (name === "throw") throw new Flow("throw", ERR);
  if (name === "respondWith") throw new Flow("ret", a);
  if (name === "assert") {
    if (truth(a) === false || truth(a) === null) throw new Flow("throw", ERR);
    return NONE;
  }
  if (/^is(?:Un|Not)(?:Auth|Logged)/i.test(name)) return yes(val(true));
  if (/^is(?:Auth|Logged|Signed)/i.test(name)) return yes(val(false));
  if (/jwtVerify$|^(?:authenticate(?:Using)?|verifyJwt|requireAuth)$/i.test(name)) return yes(FAILED);
  if (/^(?:switchToHttp|getRequest|getContext|getArgs|switchToWs|getNext)$/.test(name)) return name === "getNext" ? NEXT : REQ;
  if (name === "getResponse") return RES;
  if (name === "getType") return val("http");
  if (/^(?:getHandler|getClass|getRoute)$/.test(name)) return THING;
  if (/^(?:header|get|getHeader|cookie|query|param|queries)$/.test(name)) {
    if (name === "cookie") return word ? bagged({ name: "cookies" }, word, c) : { k: "bag", name: "cookies" };
    // (React Router: `context.get(userContext)`)
    if (a.k === "ext" && a.calls?.at(-1)?.name === "createContext") return personal(a.as ?? "") ? yes(NONE) : ANY;
    if (args.length > 1) return RES;
    // (Hono's `c.get("user")` is what a guard before this one kept there, and no header)
    if (name === "get" && (c.left?.has(word) || c.props.has(`var.${word}`))) return ofRequest({ k: "req", p: "var" }, word, c);
    if (name === "get" && /^(?:current_?)?(?:user|session|auth|account|member|viewer|jwtPayload)(?:_?[iI]d)?$/i.test(word)) return ofRequest({ k: "req", p: "var" }, word, c);
    if (c.inside && args.length && /^(?:query|param)$/.test(name)) return bagged({ name: "query" }, word, c);
    return args.length ? bagged({ name: "headers" }, word, c) : { k: "bag", name: name === "header" ? "headers" : "query" };
  }
  if (name === "set" || name === "logout" || name === "logOut") {
    if (args[1] && word) put(c, c.props, `${of.p}.${word}`, args[1]), put(c, c.props, `var.${word}`, args[1]);
    return NONE;
  }
  if (c.inside && /^(?:only|except|all|input|validateUsing|payload)$/.test(name)) return word ? bagged({ name: "body" }, word, c) : FREE;
  if (RESPONDS.test(name)) {
    if (!args.length || (word && /^(?:text|json|header|type)$/.test(name) && args.length === 1 && name !== "text")) return FREE;
    // (Hono's `c.status(401)`, Koa's `ctx.redirect("/login")`)
    if (name === "status") return (c.out = { ...c.out, status: statusIn("", args, c) }), RES;
    const v = answer(name, args, c);
    if (name === "redirect" && c.inside) c.out = { ...c.out, answered: c.out.answered ?? { status: v.status, to: v.to, why: c.turned } };
    return v;
  }
  if (READS_WHO.test(name) || personal(name)) return yes(/^safe/.test(name) ? EMPTY : /^get/.test(name) ? MAYBE : BLANK);
  if (/^(?:formData|blob|arrayBuffer|valid|accepts|is|clone)$/.test(name)) return FREE;
  const own = c.x.decorated(name);
  if (own?.k === "fn") return callFn(own, args, c, of);
  const f = ofRequest(of, name, c);
  return f.k === "next" ? call(f, args, c) : ANY;
}

/** Nest's reflector: what the marks on this route and its class say under a name. */
function metadata(args, c) {
  const key = args[0] ?? NONE;
  if (!c.meta) return NONE;
  return key.k === "val" ? (c.meta(String(key.v)) ?? NONE) : key.k === "ext" && key.as ? (c.meta(null, key.as) ?? NONE) : c.meta(null, null) ? ANY : NONE;
}

/**
 * What a guard does with a stranger: "asks" (they do not get past), "lets" (it can turn people away and passes this
 * request on), "unread" (whether this address or method is spared could not be read; `what` names it), or "nothing".
 */
export const NOTHING = { as: "nothing" };
const LETS_ON = ["lets", "unread", "sent", "asks", "nothing"];
export const leastOf = (list, order = LETS_ON) => order.map((as) => list.find((v) => v.as === as)).find(Boolean) ?? NOTHING;
/** Of guards that stand one behind the other: it is enough that one asks. */
const allOf = (list) => leastOf(list, ["asks", "sent", "unread", "lets", "nothing"]);
/** Names with "auth" in them that are no guard: a limit, a router, a schema. */
export const NO_GUARD = /limit|throttl|slow_?down|rout(?:e|er|es|ers)$|schema|validat(?:or|ion)s?$|logger$|config$|options$|^(?:init|setup|configure|register)[A-Z_]|ExpressWithAuth|^(?:ExpressAuth|NextAuth|toNodeHandler)$|csrf|cors|origin/i;
export const byName = (name, path = name) => (GUARD.test(name) && !ONLY_NOTES.test(name) && !NO_GUARD.test(name)) || (/^(?:required?|check|handle|verify|ensure|middleware|isValid)$/.test(name) && GUARD.test(path) && !NO_GUARD.test(path) && !/keycloak|clerk|optional/i.test(path));
/** Options that make a check of a library one that lets guests through. */
const GUESTS = [["credentialsRequired", false], ["authRequired", false], ["required", false], ["requireAuth", false], ["passthrough", true], ["optional", true], ["allowAnonymous", true], ["mode", "optional"], ["mode", "try"]];
const FOR_GUARDS = /^(?:use|middleware|before|server|derive|resolve|onBeforeHandle|beforeHandle|onRequest)$/;
const FOR_WORK = /^(?:handler|action|mutation|query|subscription|input|output|\w*[sS]chema|metadata|validator|inputValidator|onSuccess|onError|client)$/;

/** Calls that only make a session, a cookie or a header readable. */
const SETS_UP = /^(?:(?:express|cookie|koa|hono)?_?[sS]essions?(?:Middleware|Parser|Plugin)?|cookie_?[pP]arser|cors|helmet|morgan|compression|bodyParser|logger|pinoHttp|clerkMiddleware)$/;

export function judged(v, c) {
  tick(c);
  const name = v.as ?? v.name;
  switch (v.k) {
    case "fn":
      return followed(v, c);
    case "list": {
      const all = v.items.map((i) => judged(i, c));
      return allOf(all);
    }
    case "val":
      return typeof v.v === "string" && /^(?:auth|admin|jwt|session|protected)\b/i.test(v.v) ? { as: "asks", name: v.v } : NOTHING;
    case "map":
      return allOf((keysOf(v, c) ?? []).slice(0, 40).map((n) => {
        if (HOOKS.test(n) || n === "options") return judged(inObject(v, n, c), c);
        // (Elysia: `{ isIn: true }`, where the app has `.macro({ isIn: { resolve } })`)
        const macro = c.jar ? c.x.macro(n) : null;
        if (macro) {
          const told = inObject(v, n, c);
          const does = told.k === "none" || same(told, val(false)) ? NONE : macro.k === "fn" ? (safely(() => callFn(macro, [told], c)) ?? NONE) : macro;
          return does.k === "map" ? { ...allOf(["resolve", "derive", "beforeHandle"].map((h) => judged(inObject(does, h, c), c))), name: n } : NOTHING;
        }
        if (!/^(?:auth|isSignedIn|signedIn|requires?Auth|protected|authenticated|isAuth|isAuthenticated)$/.test(n)) return NOTHING;
        const is = inObject(v, n, c);
        if (is.k === "map" && GUESTS.some(([key, on]) => same(inObject(is, key, c), val(on)))) return { as: "lets", name: n };
        return (is.k === "val" && is.v && is.v !== "none") || is.k === "map" || is.k === "list" ? { as: "asks", name: n } : is.k === "fn" ? judged(is, c) : NOTHING;
      }));
    case "unless": {
      const inner = { ...judged(v.of, c), name: v.of.as ?? v.of.name };
      if (inner.as === "nothing") return inner;
      const free = spared(v.opts, c);
      return free === null ? { ...inner, as: "unread" } : free ? { ...inner, as: "lets" } : inner;
    }
    case "inst":
    case "cls": {
      for (const n of ["canActivate", "use", "handle", "resolve", "execute"]) {
        const f = ofClass(v, n, c);
        if (f?.k === "fn") return { ...followed(f, c, n === "canActivate" ? "nest" : null, v.k === "inst" ? v : { k: "inst", cls: v, args: [] }), name, ...(n === "canActivate" ? { can: f } : {}) };
      }
      const base = baseOf(v, c);
      if (!base) return NOTHING;
      // (@nestjs/passport asks this one what to do when there is nobody: it throws, or lets a guest on)
      const says = ofClass(v, "handleRequest", c);
      if (says?.k !== "fn") return { ...judged(base, c), name };
      const { list } = endsOf(says, [NONE, val(false), NONE, REQ], c, "value", v.k === "inst" ? v : { k: "inst", cls: v, args: [] });
      const on = list.filter((e) => e.type === "ret").length;
      return { ...judged(base, c), ...(on ? { as: on === list.length ? "lets" : "unread" } : {}), name };
    }
    case "asks":
    case "blank":
    case "failed":
      return v.ext ? judged(v.ext, c) : NOTHING;
    case "mod":
      return byName(name ?? "") ? { as: "asks", name } : NOTHING;
    case "ext":
      return byLibrary(v, c);
    default:
      return name && byName(name) ? { as: "asks", name } : NOTHING;
  }
}

/**
 * What the middleware of a sign-in library does with a stranger, by the options it was given: several of them only keep
 * the session fresh until they are told what to ask for. Null when it is none of these.
 */
function byFront(f, c) {
  const last = f.calls?.at(-1);
  if (!last) return null;
  const name = f.root ?? f.name;
  const [opts, fn] = [last.args.find((v) => v.k === "map"), last.args.find((v) => v.k === "fn")];
  const says = (lets) => ({ as: lets === null ? "unread" : lets ? "lets" : "asks", name });
  const option = (key) => (opts ? inObject(opts, key, c) : NONE);
  // the object these hand to a callback: nobody in it, and the request
  const nobody = { k: "blank", p: "front" };
  for (const key of ["req", "request"]) c.props.set(`front.${key}`, REQ);
  const allowed = (cb) => {
    const got = cb.k === "fn" ? settled(call(cb, [nobody], c), c) : ANY;
    // (`authorized: ({ auth }) => auth ? true : Response.json({}, { status: 401 })`)
    return says(got.k === "thing" && (got.to || got.status >= 300) ? false : truth(got));
  };
  const among = (list) => {
    if (list.k === "none") return false;
    if (list.k === "fn") return truth(call(list, [REQ], c));
    const hits = (list.k === "list" ? list.items : [list]).map((v) => (v.k === "val" ? fitsOn(matcherRe(String(v.v)), c.full) : v.k === "re" ? fitsOn(v.re, c.full) : null));
    return hits.includes(true) ? true : list.open || hits.includes(null) ? null : false;
  };
  c.read = true;
  switch (last.name) {
    case "NextAuth": {
      if (f.name !== "auth") return null;
      const callbacks = opts ? option("callbacks") : ANY;
      if (callbacks.k === "none") return says(true);
      const cb = callbacks.k === "map" ? inObject(callbacks, "authorized", c) : ANY;
      return cb.k === "none" ? says(true) : allowed(cb);
    }
    case "withAuth": {
      if (!/^next-auth/.test(f.spec ?? "")) return says(among(option("publicPaths")));
      const callbacks = option("callbacks");
      const cb = callbacks.k === "map" ? inObject(callbacks, "authorized", c) : callbacks;
      const got = cb.k === "none" ? says(false) : allowed(cb);
      return got.as === "lets" && fn ? followed(fn, c) : got;
    }
    case "clerkMiddleware":
      return fn ? { ...followed(fn, c, "hook", undefined, [{ k: "ext", name: "auth", path: "auth", spec: f.spec }, REQ, ANY]), name } : last.args.length ? null : says(true);
    case "convexAuthNextjsMiddleware":
      c.props.set("front.convexAuth", { k: "ext", name: "convexAuth", path: "convexAuth" });
      return fn ? { ...followed(fn, c, "hook", undefined, [REQ, nobody]), name } : last.args.length ? null : says(true);
    case "authMiddleware": {
      if (!/^@clerk\//.test(f.spec ?? "") || option("afterAuth").k !== "none") return null;
      const free = [among(option("publicRoutes")), among(option("ignoredRoutes"))];
      return says(free.includes(true) ? true : free.includes(null) ? null : false);
    }
    case "authkitMiddleware": {
      const own = option("middlewareAuth");
      const on = own.k === "map" ? truth(inObject(own, "enabled", c)) : own.k === "none" ? false : null;
      return says(on === null ? null : on ? among(inObject(own, "unauthenticatedPaths", c)) : true);
    }
    default:
      return null;
  }
}

/** A library's guard, or one of the project's own that a library's call is made around. */
function byLibrary(f, c) {
  const calls = f.calls ?? [];
  const front = c.gate ? byFront(f, c) : null;
  if (front) return front;
  // (`app.use(jwt({ secret }))` of Elysia gives the routes a `jwt` to ask with, and asks nothing itself)
  // (Auth.js' own handle signs people in and out, and turns nobody away)
  if (/^@elysiajs\/|^@auth\//.test(f.spec ?? "")) return { ...NOTHING, setup: true };
  if (c.rpc && !c.told) c.told = calls.findLast((k) => k.name === "meta")?.args[0] ?? NONE;
  const chain = FOR_WORK.test(f.name) || FOR_GUARDS.test(f.name);
  const name = (chain ? f.root : f.as) ?? f.name;
  const last = calls.at(-1);
  // (`app.softAuth`, where `app` itself was made by a call)
  const own = c.x.decorated(f.name);
  if (own && last?.name !== f.name) return { ...judged(own, c), name: f.name };
  if (last && /^(?:authenticate|AuthGuard)$/.test(f.name)) {
    const hows = (last.args[0]?.k === "list" ? last.args[0].items : [last.args[0] ?? NONE]).map((v) => (v.k === "val" ? strategy(c.x, String(v.v)) : "asks"));
    if (hows.includes("session") || (hows.includes("sent") && /sign-?up|regist/i.test(`${c.way} ${last.args[0].v}`))) return { ...NOTHING, setup: true };
    if (!hows.includes("asks") && hows.some((h) => h === "sent" || /auth|log-?in|sign-?in|sso|callback|connect/i.test(c.way))) return { as: hows.includes("sent") ? "sent" : "nothing", name, setup: true };
  }
  if (last?.name === "except" && last.args.length > 1) {
    const inner = allOf(last.args.slice(1).map((v) => judged(v, c)));
    if (inner.as === "nothing") return inner;
    const list = last.args[0].k === "list" ? last.args[0] : { k: "list", items: [last.args[0]], open: false };
    c.read = true;
    const hits = list.items.map((v) => (v.k === "val" ? fits(String(v.v), c.full) : v.k === "fn" ? truth(call(v, [REQ], c)) : null));
    return hits.includes(true) ? { ...inner, as: "lets" } : hits.includes(null) || list.open ? { ...inner, as: "unread" } : inner;
  }
  // (Hono's `some(a, b)`, and Fastify's `app.auth([a, b])`: one of them is enough)
  const either = last?.name === "auth" && last.args[0]?.k === "list" ? !last.args[1] && last.args[0].items : last?.name === "some" && /combine/.test(f.spec ?? "") && last.args;
  if (either) {
    const all = either.map((v) => judged(v, c));
    return all.every((v) => v.as === "asks") ? all[0] : leastOf(all.map((v) => (v.as === "nothing" && all.some((o) => o.as === "asks") ? { ...v, as: "lets" } : v)));
  }
  for (const { args } of calls) for (const o of args) {
    if (o.k !== "map") continue;
    if (GUESTS.some(([key, on]) => same(inObject(o, key, c), val(on)))) return { as: "lets", name };
  }
  if (/^(?:authenticate|AuthGuard)$/.test(f.name) && last?.args.some((v) => same(v, val("anonymous")) || (v.k === "list" && v.items.some((i) => same(i, val("anonymous")))))) return { as: "lets", name };
  // a chain (`t.procedure.use(isSignedIn)`), or a wrapper (`asyncHandler(async (req, res, next) => ...)`)
  const inside = [];
  for (const k of calls) {
    if (FOR_WORK.test(k.name) && !/Procedure$/.test(calls[0].name)) continue;
    for (const v of k.args) {
      if (v.k === "fn" || v.k === "cls" || v.k === "inst" || v.k === "list" || (v.k === "ext" && FOR_GUARDS.test(k.name)) || (v.k === "ext" && v !== f && /handler|wrap|catch|async|compose|every|fp|plugin|sequence|auth$/i.test(k.name)) || v.k === "unless") inside.push(FOR_WORK.test(k.name) ? followed(v, c, "value") : judged(v, c));
    }
  }
  const got = allOf(inside);
  if (got.as !== "nothing") return { ...got, name: (chain && f.root) || !got.name ? name : got.name };
  if (byName(f.name, f.path)) return { as: "asks", name: f.name };
  if (f.as && !calls.length && byName(f.as)) return { as: "asks", name: f.as };
  return SETS_UP.test(f.name) || /^(?:express|passport)\.(?:json|urlencoded|static|raw|text|initialize|session)$/.test(f.path) ? { ...NOTHING, setup: true } : NOTHING;
}

/**
 * What a strategy of Passport does with a stranger: "sent" (it checks the name and password they send), "away" (another
 * site signs them in), "session" (it only reads who is there), "asks". By the package it is made of, where that is there.
 */
function strategy(x, name) {
  if (!x.strategies) {
    x.strategies = new Map();
    for (const [file, text] of x.repo.files) {
      if (!JS.test(file) || !/passport/i.test(text)) continue;
      const u = unit(x, file);
      for (const m of u.code.matchAll(/\.use\s*\(\s*["'`]([\w-]+)["'`]\s*,\s*new\s+([\w$]+)|\bPassportStrategy\s*\(\s*([\w$]+)\s*,\s*["'`]([\w-]+)["'`]/g)) {
        const id = m[2] ?? m[3];
        x.strategies.set(m[1] ?? m[4], importsIn(u).get(id)?.spec ?? new RegExp(`\\b${id.replace(/\$/g, "\\$")}\\s*=\\s*require\\(\\s*["']([^"']+)`).exec(u.code)?.[1] ?? id);
      }
    }
  }
  const of = x.strategies.get(name) ?? name;
  if (/local(?!-?api)|magic|otp|password/i.test(of)) return "sent";
  if (/^session$/.test(of)) return "session";
  if (/jwt|bearer|basic|digest|http|api-?key|custom|cookie|token|hmac/i.test(of)) return "asks";
  return x.strategies.has(name) || /google|github|gitlab|facebook|twitter|apple|discord|linkedin|microsoft|azure|okta|auth0|oidc|openid|oauth|saml|steam|spotify|twitch|slack/i.test(of) ? "away" : "asks";
}

/** Whether `unless({ path, method, ext, custom })` spares this request, or null when that could not be read. */
function spared(o, c) {
  if (o.k === "fn") return truth(call(o, [REQ], c));
  if (o.k !== "map") return null;
  c.read = true;
  const names = keysOf(o, c);
  let open = !names;
  const some = (v, test) => {
    if (v.k === "none") return false;
    const list = v.k === "list" ? v : { k: "list", items: [v], open: v.k !== "val" && v.k !== "re" && v.k !== "map" };
    const all = list.items.map(test);
    if (all.includes(true)) return true;
    open ||= list.open || all.includes(null);
    return false;
  };
  const is = (v) => (v.k === "val" ? String(v.v) === c.full : v.k === "re" ? fitsOn(v.re, c.full) : null);
  const by = (v) => (v.k === "val" ? String(v.v).toUpperCase() === c.method : null);
  const custom = inObject(o, "custom", c);
  if (custom.k === "fn") {
    const t = truth(call(custom, [REQ], c));
    if (t) return true;
    open ||= t === null;
  }
  if (some(inObject(o, "path", c), (v) => {
    if (v.k !== "map") return is(v);
    const at = is(inObject(v, "url", c));
    if (at === false) return false;
    const verbs = [inObject(v, "methods", c), inObject(v, "method", c)].find((m) => m.k !== "none");
    if (!verbs) return at;
    const hit = some(verbs, by);
    return hit ? at : false;
  })) return true;
  for (const key of ["method", "methods"]) if (some(inObject(o, key, c), by)) return true;
  if (some(inObject(o, "ext", c), (v) => (v.k === "val" ? c.full.endsWith(String(v.v)) : null))) return true;
  return open ? null : false;
}

/** Hono's own patterns: "/api/public/*", "/users/:id". */
export const fits = (pattern, path) => (pattern.includes("*") ? covers(pattern, path) : pattern.split("/").length === path.split("/").length && covers(pattern, path));

/** The project's own guard, gone through as a stranger. */
function followed(f, c, role = null, self = undefined, given = null) {
  if (f.k !== "fn") return judged(f, c);
  const names = f.params.map(([a, z]) => f.u.bare.slice(a, z).trim());
  const text = f.u.code.slice(f.from, f.to);
  let args;
  let as = role;
  if (given) args = given;
  else if (role === "nest") args = [REQ];
  else if (role === "value") args = [REQ];
  else if (names.length > 3 && /^_?e(?:rr(?:or)?)?\b/i.test(names[0])) return NOTHING;
  // (a fourth is what `app.param` found in the address)
  else if (names.length >= 3) [args, as] = [[REQ, RES, NEXT, FREE], "next"];
  // (React Router's own goes on without being told to)
  else if (names.length === 2 && PASSES.test(names[1]) && !new RegExp(`\\b${names[1]}\\b`).test(f.u.bare.slice(f.from, f.to))) [args, as] = [[REQ], "hook"];
  else if (names.length === 2) [args, as] = PASSES.test(names[1].replace(/[^\w$][\s\S]*$/, "")) || (/^_?c(?:tx|ontext)?\b/.test(names[0]) && !/^_?re/.test(names[1])) ? [[REQ, NEXT], "next"] : [[REQ, RES], "hook"];
  else [args, as] = [[REQ], /^\{[^}]*\b(?:next|resolve)\b/.test(names[0] ?? "") ? "next" : "hook"];
  // (Express takes the address a guard is mounted on off `req.path`; the others do not)
  const { asked, path, pending, side, says } = c;
  c.asked = false;
  c.says = null;
  c.sent = false;
  c.pending = [];
  if (!/^_?res(?:ponse)?\b/.test(names[1] ?? "")) c.path = c.full;
  let list;
  try {
    list = endsOf(f, args, c, as, self).list;
    const late = c.pending.some((v) => !v.tested);
    const how = list.map((e) => (as === "value" ? (e.type === "throw" || e.v?.status >= 400 ? "stop" : "on") : ending(c, e, { role: as }))).map((h) => (h === "on" && late ? "stop" : h));
    const on = how.some((h) => h !== "stop");
    const stops = how.includes("stop");
    const s = wordsOf(c.x, segOf(f.u, f.from, f.to, { params: names.join(", ") }));
    const evidence = s.by ?? (c.asked && (stops || s.refuses) ? (c.says ?? s.who?.text ?? "an answer that turns people away") : null);
    const out = { name: f.as ?? f.name, says: evidence, on };
    if (!evidence) return { as: "nothing", on };
    if (!on) return { ...out, as: "asks" };
    return { ...out, as: stops ? "unread" : "lets", what: c.unread };
  } finally {
    Object.assign(c, { knew: c.knew || c.asked, asked, path, pending, side, says });
  }
}


/** Addresses a request to this way in can have: a stranger picks the one that suits them. */
export const examples = (way) => [...new Set(["1", "abc"].map((s) => way.replace(/:\w+\*|\*+\w*/g, `${s}/x`).replace(/\{\*?(\w+)\}/g, s).replace(/:\w+\??/g, s)))];

/** What a route's own options say of it: `{ config: { public: true } }`. */
function settingsOf(d, c) {
  for (const g of d.guards ?? []) {
    if (!g.u.js || g.u.bare[ws(g.u, g.from)] !== "{") continue;
    const got = inObject({ k: "map", u: g.u, from: ws(g.u, g.from), env: fresh(g.u) }, "config", c);
    if (got.k !== "none") return got;
  }
  return null;
}

/**
 * Two strangers at one check: the first brings nothing, the second makes something up for every cookie, header and token
 * that is looked at. A check that turns away the first only is none, and `why` says so.
 */
export function twice(c, run) {
  const again = { ...c, props: new Map(c.props), trail: [], side: [], pending: [], far: [], out: {}, bold: true };
  const one = run(c);
  if (!/^(?:asks|sent)$/.test(one?.as) || !c.looked) return one;
  const two = reading(() => run(again), () => one);
  c.read ||= again.read;
  if (two?.as === "asks" || two?.as === "sent") return one;
  return { ...one, ...two, name: one.name, as: two?.as === "unread" ? "unread" : "lets", asked: true, why: again.wrote ? "the key is written in the code" : again.word ? HIS_WORD : "it only looks whether a cookie or token is there" };
}

/** The names a step writes on the request, `req.person = found`, `c.set("person", found)`: Set. */
function writes(x, g) {
  const memo = (x.writes ??= new Map());
  const key = `${g.u.file}:${g.from}:${g.to}`;
  if (!memo.has(key)) memo.set(key, new Set([g, ...shown(x, [g], 2).fns].flatMap((f) => [...f.u.code.slice(f.from, f.to).matchAll(/\.\s*([A-Za-z_$][\w$]*)\s*=(?![=>])|\bset\s*\(\s*["'](\w+)["']/g)].map((m) => m[1] ?? m[2]))));
  return memo.get(key);
}

/**
 * Puts in `leaves` what a step (`walk`, written at `g`) has written on the request when nobody was there: "none", "made"
 * where it takes a made-up cookie for somebody, or "there" for what everybody gets (`req.at = Date.now()`).
 */
export function keeps(c, g, walk, leaves) {
  const all = (c) => new Map([...c.props].map(([k, v]) => [k.slice(k.lastIndexOf(".") + 1), v]));
  // (`req.shop = await db.shop.find(req.hostname)`: found for whoever asks)
  const found = (v) => v.k === "ext" && v.calls?.length > 0 && !v.calls.some((k) => k.args.some((a) => a.k === "req" || a.k === "bag"));
  const there = (v) => found(v) || v === SOMEBODY || v.k === "way" || v.k === "list" || (v.k === "free" && !v.made && !v.sent) || (v.k === "val" && !!v.v);
  const again = c.looked ? { ...c, props: new Map(), trail: [], side: [], pending: [], far: [], out: {}, bold: true } : c;
  if (again !== c) reading(() => walk(again), () => null);
  const [one, two] = [all(c), all(again)];
  for (const name of new Set([...writes(c.x, g), ...one.keys(), ...two.keys()])) {
    const v = one.get(name) ?? NONE;
    if (there(v)) leaves.set(name, "there");
    else if ((c.knew || c.looked) && truth(v) === false) leaves.set(name, truth(two.get(name) ?? NONE) ? "made" : "none");
  }
}

/** What the words of a guard say, with what it names, read once: { who, refuses, by, limit, captcha, checks, sign, secret }. */
function wordsOf(x, g) {
  const memo = (x.words ??= new Map());
  const key = `${g.u.file}:${g.from}:${g.to}`;
  if (!memo.has(key)) {
    const text = g.u.code.slice(g.from, g.to);
    const names = [...g.u.bare.slice(g.from, g.to).matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?/g)];
    const own = shown(x, [g], 2);
    const fns = [own, ...names.map((m) => (m[2] ? member(x, g.u, m[1], m[2]) : lookup(x, g.u, m[1]))).filter(Boolean).map((f) => shown(x, [f], 1))];
    memo.set(key, {
      limit: LIMIT.test(text) || names.some((m) => LIMIT.test(m[2] ?? m[1])) || fns.some((f) => f.limit),
      captcha: CAPTCHA.test(text) || fns.some((f) => f.captcha),
      checks: CHECKS.test(text),
      who: own.who,
      refuses: own.refuses,
      by: turnsAway(own, text),
      sign: fns.some((f) => f.signature || (f.secret && f.refuses)) || ofPackage(g.u, g.from, g.to) ? signsInFront(x, g) : null,
      secret: fns.some((f) => f.secret && f.refuses),
    });
  }
  return memo.get(key);
}

/** What the guard written at `g` does with a stranger's request to this way in; `left`: what those before it wrote on the request. */
function stranger(x, g, d, left) {
  const memo = (x.guards ??= new Map());
  const own = `${g.u.file}:${g.from}:${g.to}`;
  const key = `${own}:${g.value?.at ?? g.value?.cls?.at ?? ""} ${[...left].join()}`;
  const mine = `${key} ${d.method} ${d.way} ${g.mount ?? ""} ${d.id ?? ""}`;
  const had = memo.get(key) ?? memo.get(mine);
  if (had) return had;
  // (too long to be followed, it or all of them together, or written in a way not known here: that is said, and nothing more)
  const lost = (long) => {
    const by = wordsOf(x, g).by ?? (long ? "a step" : null);
    return { ...(by ? { ...NOT_FOLLOWED, says: by, on: false } : NOTHING), leaves: left };
  };
  if (memo.has(own) || (x.stood ??= 0) > 2 * MOST_STEPS) return lost(memo.get(own) ?? true);
  const all = [];
  const leaves = new Map(left);
  let read = !!d.meta;
  for (const method of d.method ? [d.method] : ["GET", "POST", "DELETE"]) {
    for (const full of examples(d.address ?? d.way)) {
      const c = following(x, { method, way: d.way, full, path: g.mount && full.startsWith(g.mount) ? `/${full.slice(g.mount.length).replace(/^\//, "")}` : full, meta: d.meta ?? null, config: (own) => settingsOf(d, own) });
      c.jar = g.u.elysia ??= /\belysia\b/.test(g.u.code);
      c.rpc = d.rpc;
      c.left = left;
      const walk = (c) => {
        const env = fresh(g.u);
        const got = g.value ?? (g.name && g.u.bare[g.from] === "(" ? methodFn(g.u, g, env) : null) ?? ev(g.u, g.from, g.to, env, c);
        return g.gives && got.k === "fn" ? followed(got, c, "value") : judged(got, c);
      };
      let v = reading(() => twice(c, walk), () => (memo.set(own, c.steps > 12_000), lost(c.steps > 12_000)));
      x.stood += c.steps + 20;
      // (a library's guard that looks for the library's own mark, or one spared by a rule that could not be read)
      if (v.as === "asks" && v.on === undefined && g.free) v = { ...v, as: "lets" };
      if (v.as === "asks" && g.unsure) v = { ...v, as: "unread", what: typeof g.unsure === "string" ? g.unsure : v.what };
      all.push(v);
      if (v.as !== "asks") keeps(c, g, walk, leaves);
      read ||= c.read;
      if (!read) break;
    }
    if (!read) break;
  }
  // (it is certain that a stranger gets past: what it says of sessions is no reason to stay quiet about a hole)
  const past = all.every((v) => (v.as === "lets" && v.on !== false) || (v.as === "nothing" && (v.on || v.setup)));
  const out = { ...leastOf(all), past, leaves };
  memo.set(read ? mine : key, out);
  return out;
}

/** What stands in front of a route: a middleware by its name or its body. A body that turns nobody away checks nothing. */
export function guardShown(x, segs, d = {}) {
  const out = { who: null, some: null, unread: null, past: [], left: d.left ?? new Map(), limit: false, captcha: false, checks: false, signature: false, secret: false };
  for (const g of segs) {
    if (!g.u.js) {
      const text = g.u.code.slice(g.from, g.to);
      if (LIMIT.test(text)) out.limit = true;
      if (CAPTCHA.test(text)) out.captcha = true;
      if (CHECKS.test(text)) out.checks = true;
      inFront(x, g, text, out, d);
      continue;
    }
    const words = wordsOf(x, g);
    for (const k of ["limit", "captcha", "checks"]) out[k] ||= words[k];
    const v = stranger(x, g, d, out.left);
    out.left = v.leaves;
    const name = v.name ?? v.says ?? "a check";
    if (v.past && !v.why) out.past.push(g);
    if (v.as === "sent") out.sent = true;
    if (v.as === "asks" && !/csrf|cors|origin/i.test(name)) out.who ??= name;
    else if (v.as === "lets" || v.as === "unread") {
      out.some ??= name;
      // (each reason with the name of the guard it is about)
      if (v.why && !out.why) [out.why, out.whyOf] = [v.why, name];
      if (v.as === "unread" && typeof out.unread !== "string") [out.unread, out.unreadOf] = [v.what ?? "", name];
      if (v.as === "lets" && words.sign?.why) out.unsigned ??= words.sign.why;
      continue;
    }
    if (v.on) {
      // (Nest turns away for what a guard gives back: `return digest === signature;`)
      if (v.can && words.sign?.signed && givesItsCheck(x, v.can)) saysSigned(out, words.sign);
      if (words.sign?.why) out.unsigned ??= words.sign.why;
      continue;
    }
    if (words.sign) saysSigned(out, words.sign);
    out.secret ||= words.secret && !words.sign?.why;
  }
  return out;
}

/** The function a route runs, taken out of what is wrapped around it: `auth(async (req) => ...)`, `{ handler }`, `[guard, fn]`. */
export function handlerIn(v, c, deep = 0) {
  const first = (list) => list.reduce((got, one) => got ?? handlerIn(one(), c, deep + 1), null);
  if (!v || deep > 4) return null;
  if (v.k === "fn") return v;
  if (v.k === "list") return handlerIn(v.items.at(-1), c, deep + 1);
  if (v.k === "map") return first(["handler", "fetch", "resolve"].map((n) => () => safely(() => inObject(v, n, c))));
  return v.k === "ext" ? first((v.calls ?? []).flatMap((k) => k.args).reverse().map((a) => () => a)) : null;
}

/** What a handler is given for each name in its brackets, when a stranger asks. */
function givenTo(f, d, c) {
  const body = { k: "bag", name: "body" };
  return f.params.map(([a, z], n) => {
    const text = f.u.code.slice(a, z).trim();
    const mark = /^@(\w+)\s*\(\s*(?:["'`]([^"'`]*)["'`])?/.exec(text);
    if (mark) {
      if (/^(?:Body|Query|Param)$/.test(mark[1])) return mark[2] ? bagged(body, mark[2], c) : body;
      if (/^(?:Req|Request|Ctx|Context|Session)$/.test(mark[1])) return mark[1] === "Session" ? { k: "blank", p: "session" } : REQ;
      if (mark[1] === "Headers") return mark[2] ? bagged({ name: "headers" }, mark[2], c) : { k: "bag", name: "headers" };
      // (`@Current() user`, one of the project's own: what it takes from the request says whose it is)
      const own = lookup(c.x, f.u, mark[1]);
      const does = own?.u.js ? fromFile(c, own).calls?.find((k) => k.name === "createParamDecorator")?.args.find((v) => v.k === "fn") : null;
      if (does) {
        const v = settled(callFn(does, [ANY, REQ], c), c);
        if (v.k === "failed") throw failing(v);
        return v;
      }
      return /^Res/.test(mark[1]) ? RES : personal(mark[1]) || (own && /\.(?:user|auth|session)\b/.test(own.u.code.slice(own.from, own.to))) ? ((c.asked = true), NONE) : FREE;
    }
    const name = /^_?([\w$]*)/.exec(text)[1];
    // (a server action's arguments are what the visitor sends)
    if (d.sent) return text[0] === "{" || /form|data|input|values/i.test(name) ? body : knownToOne(name) ? SENT : FREE;
    if (/^(?:res|response|reply|h)$/.test(name)) return RES;
    if (/^(?:env|bindings)$/i.test(name)) return { k: "conf", name: "env" };
    if (/^(?:args|input|data|body|formData|payload)$/.test(name)) return body;
    return n === 0 || text[0] === "{" || /^(?:c|ctx|context|event|req|request|info)$/.test(name) ? REQ : PASSES.test(name) ? NEXT : /^url$/i.test(name) ? { k: "url", path: c.full } : ANY;
  });
}

/** The steps all handlers of a project have together (its guards have twice as many), and what is said of one that has none left. */
const MOST_STEPS = 3_000_000;
const NOT_FOLLOWED = { as: "lets", asked: true, unread: "", why: "it was too long to be followed to its end" };
/** What a sign-in library answers by itself, whoever asks. */
const OWN_SIGN_IN = /^(?:NextAuth|toNextJsHandler|toNodeHandler|toSvelteKitHandler|SvelteKitAuth|ExpressAuth|handleAuth|handleLogin|authHandler|create(?:NextApi|HTTP)Handler|createExpressMiddleware)$/;
/**
 * What a handler itself does with a stranger, followed from its first line to its last: { as, by }. "asks": turned away;
 * "sent": turned away unless the password or the code they send is right; "lets": served, or shown less. Null when it
 * hangs on something that could not be read, and its words have to say it. `asked`: it looks at who is asking.
 */
export function insideSays(x, d) {
  const c = following(x, { method: d.method ?? "GET", way: d.way, inside: d.kind === "action" || (d.method && d.method !== "GET") ? "action" : true, parent: d.parent, goal: d.goal, held: d.held, left: d.left });
  return twice(c, (c) => handlerSays(x, d, c));
}

/** Why a refusal in a handler is no check, in words; `refuses`: there is one. */
const whyOpen = (c, refuses, less) => (less ? "a stranger is shown something else, and what that is was not read" : c.keyed && !c.picked ? "it compares a key, and lets in whoever sends none" : !refuses ? null : c.wrote ? "the key is written in the code" : c.self ? "the visitor sends the user id themselves" : null);

function handlerSays(x, d, c) {
  const g = d.segs.at(-1);

  if (!g?.u.js) return null;
  if ((x.walked ??= 0) > MOST_STEPS) return NOT_FOLLOWED;
  // (a server that picks by the address: from the function every request goes through first)
  if (d.runs) return d.runs.reduce((got, f) => got ?? insideSays(x, { ...d, runs: null, run: () => f }), null);
  try {
    const made = following(x, { making: true });
    let from = ws(g.u, g.from);
    from += /^["']?[\w$-]+["']?\s*:(?!:)\s*/.exec(g.u.bare.slice(from, from + 90))?.[0].length ?? 0;
    const env = { ...fresh(g.u), method: true };
    const v = d.run?.(made) ?? (g.name && g.u.bare[from] === "(" ? methodFn(g.u, { ...g, from }, env) : null) ?? (g.name && from === ws(g.u, g.from) ? fromFile(made, g) : (methodAt(g.u, from, g.to, env) ?? ev(g.u, from, g.to, env, made)));
    const calls = v.k === "ext" ? [v.root, v.name, ...(v.calls ?? []).map((k) => k.name)] : [];
    const f = handlerIn(v, made);
    if (!f) {
      // (`app.get("/auth/google", passport.authenticate("google"))`: a library's step is the handler)
      const how = v.k === "ext" ? judged(v, following(x, { method: d.method ?? "GET", way: d.way, full: d.way, path: d.way })) : NOTHING;
      return how.as === "sent" ? { as: "sent" } : how.setup || calls.some((n) => OWN_SIGN_IN.test(n)) ? { as: "lets", asked: false } : null;
    }
    if (calls.some((n) => n !== "auth" && !/session/i.test(n) && /^(?:with|require|ensure|protect)/i.test(n) && byName(n))) return null;
    [c.full] = examples(d.address ?? d.way);
    c.path = c.full;
    let given;
    try {
      given = givenTo(f, d, c);
    } catch (e) {
      // (a mark of the project's own on what the handler is given: it throws for a stranger)
      if (e instanceof Flow && c.asked) return { as: "asks", asked: true };
      throw e;
    }
    const { list } = endsOf(f, given, c, "inside", f.env?.self ?? undefined);
    // (it takes another method, and says so)
    if (!d.method && list.every((e) => (c.out.answered?.status ?? e.v.status) === 405)) return insideSays(x, { ...d, method: "POST" });
    if (d.goal && !c.reached && !list.every((e) => endsLike(c, e, e.out ?? c.out) === "asks")) return null;
    if (c.pending.some((p) => !p.tested)) return { as: "asks", asked: true };
    // (`if (!user) res.status(401).end(); await remove(id)`: the refusal is sent and the work is done)
    if (list.some((e) => (e.out ?? c.out).after)) return { as: "lets", asked: true, leaks: true };
    // (Hapi: a step before the handler only keeps what it gives back, unless that says `takeover()` or is an error)
    if (d.step && list.some((e) => e.type !== "throw" && !(e.out ?? c.out).took && e.v?.k !== "err")) return { as: "lets", asked: c.asked };
    // (`if (!opens(id, token)) return <p>This link does not work</p>`: another answer for a key that does not fit)
    c.picked = list.some((e) => e.guess || (e.out ?? c.out).guess);
    const kinds = list.map((e) => ((e.out ?? c.out).guess && endsLike(c, e, e.out ?? c.out) === "asks" ? "sent" : endsLike(c, e, e.out ?? c.out)));
    // (a library's `ownerOf(event)` tells who asks by its name only: what it gives has to be looked at)
    if (c.named && list.every((e) => e.v !== ERR)) c.asked = true;
    // (a 403 for a record that is not there, a user id that came with the form: refused, and not for who asks)
    if (c.asked && kinds.every((k) => k === "asks")) return { as: list.some((e) => (e.out ?? c.out).done) ? "lets" : "asks", asked: true };
    if (kinds.includes("sent") && kinds.every((k) => k === "asks" || k === "sent")) return { as: "sent", asked: c.asked };
    if (c.far.some((v) => !v.tested)) return null;
    // (`if (!user) return <SignIn />`: they get an answer, and not the one that is behind it)
    const less = c.asked && kinds.every((k) => k === "asks" || k === "less");
    // (`plain`: nothing on the way hung on what could not be known)
    return { as: "lets", asked: c.asked, tried: !!c.tried, plain: !c.forked && list.every((e) => e.type !== "throw"), unread: kinds.includes("asks") || c.doubt ? (c.unread ?? c.doubt) : null, why: whyOpen(c, kinds.includes("asks") || c.doubt !== undefined || c.shut, less), less };
  } catch (e) {
    if (e instanceof Lost || e instanceof RangeError) return NOT_FOLLOWED;
    if (!(e instanceof Flow)) throw e;
    return null;
  } finally {
    x.walked += c.steps;
  }
}

/** `remove({ request }) { ... }` in an object, as a function; null for anything else. */
const methodAt = (u, from, to, env) => {
  const m = /^(?:async\s+)?(?!function\b|if\b|for\b|while\b|switch\b|return\b)[\w$]+\s*(?=\()/.exec(u.bare.slice(from, from + 90));
  const open = m ? from + m[0].length : -1;
  return open > 0 && u.pair[open] > 0 && bodyAfter(u, u.pair[open]) > 0 && /^\s*[{:]/.test(u.bare.slice(u.pair[open] + 1, u.pair[open] + 20)) ? methodFn(u, { from: open, to, name: m[0].trim() }, env) : null;
};

export const NO_ONE = (v) => v.k === "none" || v.k === "blank" || v.k === "failed" || v.k === "asks" || !!v.nobody;
