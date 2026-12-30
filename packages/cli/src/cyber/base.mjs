// What every set of rules of `genclass cyber` is written with: reading a place, a file once, what a name stands for, and
// whether what a visitor sent reaches a call as they sent it. The sets: web.mjs, flow.mjs, logic.mjs, whose.mjs,
// money.mjs, page.mjs, lang.mjs, flow-lang.mjs, whose-lang.mjs, infra.mjs, workflows.mjs, doors.mjs. Each exports RULES (id -> { title, score, cwe, why, fix }) and `holes(repo)`, a
// Map(id -> Place[]).
//
// Invariants:
// - Read only, on this machine: nothing read here is sent anywhere. A place is a file, a line and that line's text
//   with anything that looks like a key taken out (hide.mjs).
// - A rule fires on something that is in the code, never on something it did not understand. The grave ones need the
//   visitor's own input to reach the dangerous call in what was read (read.mjs namesOf); the same call on the app's
//   own stored data is told apart, and on a constant it is nothing.
// - False alarms cost more than a miss: a check anywhere near the call (an allow-list, an escape, a signature) keeps
//   the rule quiet. Every hole's test has a safe twin.
// - Pure once the files are read: the same code gives the same findings in the same order.

import { importsOf } from "../code.mjs";
import { hideLine } from "./hide.mjs";
import { exprEnd, lineOf, lineTextOf, mask, namesOf, VISITOR } from "./read.mjs";

/**
 * @typedef {{ file: string, line: number, text: string, from?: string, route?: string, note?: string }} Place
 * @typedef {{ title: string, score: number, cwe: string[], why: string, fix: string }} Rule
 *   `score`: cyber-engine.mjs BANDS (80 Act now, 60 Today, 40 This week, below: Track); `cwe`: the kind of weakness, the
 *   first one the closest: it is what ties a hole to the published flaws of the same kind.
 */

/** Code that runs for the developer only: its input is theirs. */
// (`src/tools/`, `app/docs/` and their like are pages and code of the app)
export const TOOLING = /(?:^|\/)(?:scripts?|bin|bench(?:marks?)?|seeds?)\/|(?:^|(?<!(?:^|\/)(?:app|src|lib|server|pages|routes|components|modules|features)(?:\/[^/]{1,80}){0,8})\/)(?:tools?|examples?|docs?)\/|(?:^|\/)(?:migrate|seed|backfill)[\w-]*\.(?:[cm]?[jt]s|py|rb)$/i;
export const SERVER = /(?:^|\/)(?:route|\+server|\+page\.server|\+layout\.server|hooks\.server|middleware|proxy|server|worker)\.[cm]?[jt]sx?$|(?:^|\/)(?:pages\/api|server|api|functions|workers?|backend|controllers?|routes)\//i;
/** Whether a file says "use client" before anything but comments. */
export const CLIENT = {
  test(text) {
    for (let i = 0; ; ) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith("//", i)) i = text.indexOf("\n", i);
      else if (text.startsWith("/*", i)) i = text.indexOf("*/", i + 2) + 2;
      else return /^["']use client["']/.test(text.slice(i, i + 12));
      if (i < 2) return false; // a comment with no end
    }
  },
};
export const AUTH = /auth|session|require[A-Z]\w*|verif|permission|isAdmin|currentUser|getUser|secret|token|api_?key|clerk|guard|protect|jwt|unauthori[sz]ed|forbidden|\b40[13]\b|with[A-Z]\w*(?:Admin|User)/i;
export const SIGNED = /constructEvent|verif|signature|hmac|timingSafe|svix|secret|token|auth/i;
export const ESCAPED = /\besc\w*\s*\(|\\u003c|\\x3c|&lt;|sanitize|purify|escape|xss\(|serialize-?javascript|\bdevalue\b|jsesc|htmlSafe|safeJson|\bhe\.encode\s*\(|\bencode(?:HTML|XML|Entities)\w*\s*\(/i;

/** Collects places by rule, each line once: { found: Map(id -> Place[]), add(id, place) }. */
export function collector() {
  const found = new Map();
  const seen = new Set();
  const add = (id, p) => {
    if (!found.has(id)) found.set(id, []);
    const key = `${id}\n${p.file}\n${p.line}`;
    if (!seen.has(key)) found.get(id).push(p);
    seen.add(key);
  };
  return { found, add };
}

export const place = (file, text, i, extra = {}) => ({ file, line: lineOf(text, i), text: hideLine(lineTextOf(text, i)), ...extra });

/** A file, masked once: { text, code, bare, names }. */
export function openFile(code, cache, file) {
  if (!cache.has(file)) {
    const text = code.files.get(file) ?? "";
    // a page's own scripts are read as they are; a built or generated file of one long line is not somebody's code
    const m = mask(text);
    let names = null;
    // (what the names hold is worked out for the files a rule asks about, not for all)
    cache.set(file, { text, ...m, get names() { return (names ??= namesOf(m.code, m.bare)); } });
  }
  return cache.get(file);
}

/** The route file's text with that of the project's own functions it hands the whole request to. */
export function withHandlers(code, file, f) {
  let all = f.code;
  if (/\(\s*(?:request|req|event|ctx|context|c|env)\s*[,)]/.test(f.bare) || /export\s*(?:\{|\*)/.test(f.bare)) for (const to of importsOf(code, file)) all += `\n${code.files.get(to) ?? ""}`;
  return all;
}

/** What a dangerous call is given: from the bracket to its end. */
export const argsAt = (f, i) => {
  const at = f.bare.indexOf("(", i) + 1;
  return at ? { at, expr: f.code.slice(at, exprEnd(f.bare, at)) } : { at: i, expr: "" };
};

/** An expression that is one name stands for what the name was set to (two steps at most). */
export function meant(f, expr) {
  let e = expr.trim();
  for (let i = 0; i < 2; i++) {
    const d = /^[A-Za-z_$][\w$]*$/.test(e) ? f.names.valueOf(e) : null;
    if (!d?.whole) break;
    e = d.expr.trim();
  }
  return e;
}

/** Whether the code asks a function of its own about the value first: `if (!isAllowedImage(src)) return ...`. */
export function guardedBy(f, expr) {
  const seen = new Set();
  let edge = [...mask(expr).bare.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((m) => m[0]);
  for (let i = 0; i < 4 && edge.length; i++) {
    const next = [];
    for (const x of edge) {
      const d = seen.has(x) ? null : f.names.valueOf(x);
      seen.add(x);
      if (d) next.push(...[...mask(d.expr).bare.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((m) => m[0]).filter((y) => f.names.visitor.has(y)));
    }
    edge = next;
  }
  return [...seen].some((x) => f.names.visitor.has(x) && new RegExp(`if\\s*\\([^\\n]*!\\s*(?:await\\s+)?[\\w$.]+\\(\\s*${x.replace(/\$/g, "\\$")}\\b`).test(f.bare));
}

/** The request itself: its own address and headers are not a place a visitor picked for somebody else. */
export const REQUEST_ITSELF = /^(?:await\s+)?(?:req|request|event|ctx|context|c\.req)\.(?:url|nextUrl|headers|cookies)\b(?!\.searchParams)/;
export const STARTS = new RegExp(`^(?:${VISITOR.source}|new URL\\(\\s*(?:req|request|event)\\.url\\s*\\)\\.searchParams)`);

/**
 * Whether an expression is what the visitor sent, as they sent it: `searchParams.get("next")`, `body.url`, a name set
 * from one of these, `new URL(next, request.url)` (an absolute `next` wins over the base). Something built around it
 * (a path in front, a call, a choice) is not.
 */
export function direct(f, expr, deep = 0) {
  let e = expr.trim().replace(/^await\s+/, "");
  for (let go = 0; go < 4; go++) {
    e = e.replace(/\s*(?:\?\?|\|\|)\s*(?:["'`][^"'`]*["'`]|null|undefined)\s*$/, "").replace(/\s+as\s+[\w[\]| ]+$/, "").replace(/(?:\.(?:trim|toString|toLowerCase)\(\))+$/, "").replace(/!$/, "").trim();
    const wrap = /^(?:String|decodeURIComponent)?\(([\s\S]*)\)$/.exec(e);
    if (wrap && balanced(wrap[1])) e = wrap[1].trim().replace(/^await\s+/, "");
  }
  const url = /^new URL\(\s*/.exec(e);
  if (url && !STARTS.test(e)) return direct(f, e.slice(url[0].length, exprEnd(mask(e).bare, url[0].length)), deep + 1);
  if (/^["'`]/.test(e) || REQUEST_ITSELF.test(e)) return false;
  const path = /^([A-Za-z_$][\w$]*)(?:[?!]?\.(?!searchParams\.get)[\w$]+|\[["'`]?[\w$]+["'`]?\])*$/.exec(e);
  if (path && !STARTS.test(e)) {
    const d = f.names.valueOf(path[1]);
    return !!d && deep < 5 && direct(f, d.expr, deep + 1);
  }
  const m = STARTS.exec(e);
  // the whole expression is the reading of it: `searchParams.get("next")`, `body.next`, `(await request.json()).url`
  return !!m && !/[+`]|\?(?!\.|\?)|\)\s*\.\s*(?:map|filter|split|replace|slice|join|has|includes|startsWith)\b/.test(mask(e.slice(m[0].length)).bare);
}
export const balanced = (t) => {
  let d = 0;
  for (const ch of t) if (ch === "(") d++;
  else if (ch === ")" && --d < 0) return false;
  return d === 0;
};

