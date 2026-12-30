// Every set of rules of `genclass cyber`, together: what each finds is one Map(rule -> places), and one table says what
// a rule means. A new set is added here and nowhere else.

import * as doorsPack from "./doors.mjs";
import * as flowLang from "./flow-lang.mjs";
import * as flow from "./flow.mjs";
import { hide } from "./hide.mjs";
import * as infra from "./infra.mjs";
import * as lang from "./lang.mjs";
import * as logic from "./logic.mjs";
import * as money from "./money.mjs";
import * as page from "./page.mjs";
import { readOwn } from "./repo.mjs";
import * as secrets from "./secrets.mjs";
import * as web from "./web.mjs";
import * as whoseLang from "./whose-lang.mjs";
import * as whose from "./whose.mjs";
import * as workflows from "./workflows.mjs";
import { TooLong, within } from "./within.mjs";

/** Every set by the name a failure is told under. */
const SETS = { web, flow, logic, whose, money, page, lang, "flow-lang": flowLang, "whose-lang": whoseLang, infra, workflows, doors: doorsPack };
const PACKS = Object.values(SETS);

/** @type {Record<string, import("./base.mjs").Rule>} Every rule by its name. */
export const RULES = Object.assign({}, ...PACKS.map((p) => p.RULES), secrets.RULES);

/** What a rule means at a place: two sets share a few rules, and JavaScript gets the words written for it. */
export const ruleAt = (id, file = "") => (/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/.test(file) ? logic.RULES[id] : null) ?? RULES[id];

/** The first word after each `genclass-ignore` on a line of a file or right above it: a rule's name, or something else. */
export function ignored(text, line) {
  if (!text?.includes("genclass-ignore")) return [];
  const lines = text.split("\n");
  return [lines[line - 1], lines[line - 2]].map((l) => /genclass-ignore(?![\w-])[:\s]*([\w-]*)/.exec(l ?? "")?.[1]).filter((x) => x !== undefined);
}

/**
 * The longest one set may take on the whole project, then once a file was left out, and all of them together, in ms; and
 * how many files one set leaves out. A set always gets `least`, however late it is.
 */
const LONGEST = { first: 45_000, again: 15_000, all: 150_000, least: 1500, files: 12 };

/**
 * `fn(repo)`, and when it does not come back in time, again without the file it was reading (which goes in
 * `repo.slow`, to be said). Any other failure is the caller's.
 */
export function inTime(repo, fn, limit = LONGEST) {
  const until = (repo.until ??= performance.now() + (limit.all ?? LONGEST.all));
  for (let go = 0; ; go++) {
    try {
      return within(Math.max(limit.least ?? LONGEST.least, Math.min(go ? limit.again : limit.first, until - performance.now())), () => fn(repo));
    } catch (e) {
      const file = repo.at?.file;
      if (!(e instanceof TooLong) || !file || go >= limit.files || (go && performance.now() > until)) throw e;
      for (const m of [repo.files, repo.conf, repo.code.files]) m.delete(file);
      repo.cache.clear();
      (repo.slow ??= []).push(file);
    }
  }
}

/**
 * What every set finds: { found: Map(rule -> places), aside, nameless, failed }. `aside`: how many lines a comment set
 * aside (`genclass-ignore <rule>`: the rule it names, and the ones that say the same of that line in other words);
 * `nameless`: comments that name no rule, and so set nothing aside; `failed`: the sets that broke on this repository.
 * The last two are said, never passed over.
 */
export function allHoles(repo, facts) {
  const found = new Map();
  const failed = [];
  const aside = [];
  const nameless = new Set();
  const textOf = (file) => repo.files.get(file) ?? repo.conf.get(file) ?? repo.code?.files.get(file) ?? readOwn(repo.cwd, file) ?? "";
  const take = (name, fn) => {
    try {
      for (const [id, places] of fn()) {
        for (const at of places) {
          const p = { ...at, text: hide(at.text) };
          for (const name of ignored(textOf(p.file), p.line)) {
            if (!Object.hasOwn(RULES, name)) nameless.add(`${p.file}:${p.line}`);
            else if (name === id) aside.push({ id, file: p.file, line: p.line });
          }
          const list = found.get(id) ?? [];
          if (!list.some((x) => x.file === p.file && x.line === p.line && x.text === p.text)) list.push(p);
          found.set(id, list);
        }
      }
    } catch (e) {
      failed.push(`${name}: ${hide(String(e?.message ?? e)).slice(0, 120)}`);
    }
  };
  for (const [name, p] of Object.entries(SETS)) take(name, () => inTime(repo, (r) => p.holes(r)));
  if (facts) take("secrets", () => secrets.holes(facts, repo.files));
  for (const [id, places] of [...found]) {
    const mine = places.filter((p) => !aside.some((a) => a.file === p.file && sameHole(a, { id, line: p.line })));
    if (mine.length) found.set(id, mine);
    else found.delete(id);
  }
  // (a map that could not be made, or not in time, hides nothing)
  let map = [];
  if (!failed.some((f) => f.startsWith("doors:"))) {
    try {
      map = inTime(repo, (r) => doorsPack.pieces(r));
    } catch {}
  }
  return { found: once(found, map), aside: new Set(aside.map((a) => `${a.file}:${a.line}`)).size, nameless: [...nameless], failed };
}

/** What the map of the ways in says about a route, and the rules that say the same more closely. */
const CLOSER = { "door-cost": /^(?:model|mail|sms)-open$/, "door-delete": /^(?:action-open|procedure-open|user-id-visitor)$/ };

/** Rules that say the same of one statement, which can stand on two or three lines. */
const SAME = { "setting-spare": /^(?:secret-fallback|sign-secret-code)$/, "amount-visitor": /^price-visitor$/, "webhook-unsigned": /^(?:payment-event-unsigned|signature-optional)$/ };

/** Whether two findings of one file, { id, line }, are one hole in two rules' words: what is set aside of one is of both. */
function sameHole(a, b) {
  if (a.id === b.id) return a.line === b.line;
  if (a.line === b.line && a.line > 1 && RULES[a.id].cwe.some((c) => RULES[b.id].cwe.includes(c))) return true;
  return Math.abs(a.line - b.line) <= 3 && [[a.id, b.id], [b.id, a.id]].some(([x, y]) => SAME[x]?.test(y));
}

/** Rules that say nobody is asked who they are, from what the handler shows: the map of the ways in also reads what stands before it. */
const NOBODY_ASKED = /^(?:people-open|model-open|sms-open|mail-open|action-open|route-open|p(?:artner|ayment)-event-unsigned)$/;

/** One hole named by two rules is the graver one's, and one route's hole is said once: the reader fixes it once. `map`: doors.mjs pieces. */
export function once(found, map = []) {
  /** The pieces of ways in a line is in. */
  const on = (p) => map.filter((d) => d.file === p.file && d.from <= p.line && p.line <= d.to);
  for (const [id, places] of [...found]) {
    if (!NOBODY_ASKED.test(id)) continue;
    // hidden only where every way in to that line has a sign-in in front of it, or, for an unsigned message, its signature checked
    const mine = places.filter((p) => !on(p).length || on(p).some((d) => !d.shut && !(d.signed && /-unsigned$/.test(id))));
    if (mine.length) found.set(id, mine);
    else found.delete(id);
  }
  for (const [id, same] of Object.entries(SAME)) {
    const others = [...found].filter(([k]) => same.test(k)).flatMap(([, l]) => l);
    if (!found.has(id) || !others.length) continue;
    const mine = found.get(id).filter((p) => !others.some((o) => o.file === p.file && Math.abs(o.line - p.line) <= 3));
    if (mine.length) found.set(id, mine);
    else found.delete(id);
  }
  for (const [id, closer] of Object.entries(CLOSER)) {
    const others = [...found].filter(([k]) => closer.test(k)).flatMap(([, l]) => l);
    if (!found.has(id) || !others.length) continue;
    /** Whether two lines are in one way in; without a map of them, whether they are one line. */
    const oneWay = (a, b) => (a.file === b.file && a.line === b.line) || on(a).some((d) => on(b).some((e) => e.file === d.file && e.line === d.line));
    const mine = found.get(id).filter((p) => !others.some((o) => oneWay(o, p)));
    if (mine.length) found.set(id, mine);
    else found.delete(id);
  }
  /** Every rule that names a line. */
  const at = new Map();
  const key = (p) => `${p.file}:${p.line}`;
  for (const [id, places] of found) for (const p of places) at.set(key(p), [...(at.get(key(p)) ?? []), id]);
  /** Whether a graver rule says the same kind of thing there. Two kinds of hole on one line are two holes. */
  const said = (id, p) => at.get(key(p)).some((o, i, l) => o !== id && (RULES[o].score > RULES[id].score || (RULES[o].score === RULES[id].score && i < l.indexOf(id))) && RULES[o].cwe.some((c) => RULES[id].cwe.includes(c)));
  const out = new Map();
  for (const [id, places] of found) {
    // (line 1 stands for the whole file there: two different findings can both be about it)
    const mine = places.filter((p) => p.line === 1 || !said(id, p));
    if (mine.length) out.set(id, mine);
  }
  return out;
}
