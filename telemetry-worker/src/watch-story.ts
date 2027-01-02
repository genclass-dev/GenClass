// Live Watch: one recording as a story (docs/runtime/LIVE-WATCH.md section 11): what the visitor did, in order, as
// plain sentences, and where each click landed, read from the recording's events without playing them. The heatmap
// (src/watch-heat.ts) adds the stories of many visits up; `genclass recording <id>` and the MCP server's
// genclass_sessions hand one to a developer or their coding agent.
//
// Invariants:
// - Pure: events in, a Story out. No storage, no clock, nothing random; the same chunks give the same story.
// - It reads what the recorder already masked (the runtime's src/watch/index.ts: typed text is dots, e-mail addresses
//   and long digit runs are dots, secret fields are empty) and adds nothing: a label is the element's own aria-label,
//   title, alt, placeholder or words, cut to LABEL characters. A typed value is never in a story, not even as dots.
// - Bounded: at most MAX_NODES nodes of a page are kept, MAX_STEPS sentences, MAX_CLICKS clicks, MAX_PAGES pages
//   (`cut: 1` says something was left out).
// - Bounded work, whatever was sent (an app's key is public, so anyone can send a recording): reading an event takes
//   time in its own size only. Adding or removing an element never walks its siblings, a click's place among them is
//   counted once per change of the list, and what naming clicks costs is counted (`work`): past MAX_WORK the story
//   ends there, with `cut`. A count and not a clock, so the same chunks still give the same story, and because a
//   Worker's clock stands still while it computes.
// - Page addresses, element tags and words, error messages and findings are what a visitor's browser sent, and anyone
//   can send one: a story is read through tidyStory, and stepText puts an error's and a finding's words in quotes.
// - "No response" is a measurement, not a verdict: a click after which nothing the recorder sees changed for DEAD_MS
//   (no change to the page, no scroll, no page change, no typing, the tab still in front). Clicks on form fields and
//   on links are never counted: a field's focus and a slow page load change nothing the recorder sees.

import { isKindKey, kindKey, pageName, plainText, quotedText, tagName, wordsText } from "./names.mjs";
import { cleanRoute } from "./watch.js";

/** 3 (2026-12-23): what is written in an editor names nothing (`editor`). An older story is made again when it is read. */
export const STORY_VERSION = 3;
export const MAX_STEPS = 400;
export const MAX_CLICKS = 800;
export const MAX_PAGES = 80;
export const MAX_NODES = 60_000;
export const DEAD_MS = 1000;
export const LABEL = 60;
export const MAX_PROBLEMS = 80;
/**
 * Steps one story may take to name what was clicked: siblings counted, ancestors and texts read. Real visits stay
 * below (800 clicks in a list of 5,000 rows that changes at every click take about 22 million).
 */
export const MAX_WORK = 50_000_000;
/** What naming one element costs, in steps of about 10 ns on a laptop: its label, and each sibling, ancestor and text. */
const LABEL_WORK = 400;
const SIBLING_WORK = 5;
const ANCESTOR_WORK = 20;
const TEXT_WORK = 10;
/** Clicks that can wait for a change at once: more within DEAD_MS are no person's, and are not judged. */
const MAX_WAITING = 1000;
export const WHAT = 160;

export interface StoryClick {
  /** ms from the recording's start */
  t: number;
  /** its page: an index into `pages` */
  p: number;
  /** where on the page (the click plus the window's scroll), and the window's width then */
  x: number;
  y: number;
  w: number;
  /** the element: a key that is the same for every visitor of a page built the same way, its tag and its words */
  k: string;
  g: string;
  l: string;
  /** where in the element, in thousandths of its width and height (recorder 0.3.0-beta.11 and later) */
  fx?: number;
  fy?: number;
  /** nothing changed within DEAD_MS */
  d?: 1;
  /** part of a rage click (three quick clicks in one place) */
  r?: 1;
}

export interface StoryPage {
  i: number;
  /** ms from the recording's start, and how long the visitor stayed */
  t: number;
  ms: number;
  /** the chunk it opened in, and the chunk of the page copy a player builds it from */
  c: number;
  sc: number;
  route: string;
  /** which page load of the visit; `soft: 1` for a page change inside the app (no load) */
  load: number;
  soft?: 1;
  dev: string;
  w: number;
  h: number;
  clicks: number;
  rage: number;
  dead: number;
  errors: number;
  findings: number;
  /** how far down the visitor saw, in pixels from the top of the page */
  depth: number;
  /** paint timings, where the recorder measured them (ms) */
  fcp?: number;
  lcp?: number;
  ttfb?: number;
}

/** A problem of the visit, once per page and kind of problem (`n`: how many times there). */
export interface StoryProblem {
  /** ms from the recording's start, the first time; its page: an index into `pages`, and that page's address */
  t: number;
  p: number;
  r: string;
  /** rage, error, finding */
  k: string;
  /**
   * What it was: a rage click's element in words, an error's name, message and place, a finding's name and subject.
   * "" when the recording does not say (an element with no words; a recorder before 0.3.0-beta.11 sent only the kind).
   */
  s: string;
  n: number;
  /** a finding's diagnosis, as the runtime names it */
  d?: string;
}

/** A live fix of the visit: GenClass acted on a problem while the visitor was there. */
export interface StoryFix {
  /** ms from the recording's start; its page's address */
  t: number;
  r: string;
  /** the problem's diagnosis and what GenClass did, as the runtime names them */
  d: string;
  a: string;
}

export interface StoryStep {
  t: number;
  /** open, go, click, type, pick, scroll, resize, rage, error, finding, away, back, leave */
  k: string;
  s: string;
}

export interface Story {
  v: number;
  /** chunks read, and the recording's length in ms */
  chunks: number;
  ms: number;
  pages: StoryPage[];
  steps: StoryStep[];
  clicks: StoryClick[];
  /** what went wrong during the visit: rage clicks, JavaScript errors, GenClass findings */
  problems: StoryProblem[];
  /** live fixes; without `marks`, none here may only mean that the recorder did not say (runtime 0.3.4 and earlier) */
  fixes?: StoryFix[];
  /** every page of the visit was recorded by a runtime that marks its live fixes */
  marks?: 1;
  cut?: 1;
}

/** A click's sentence while it can still change ("3 times", "and nothing on the page changed"). */
interface Said {
  step: StoryStep;
  key: string;
  n: number;
  base: string;
  dead?: boolean;
}

interface Nd {
  id: number;
  /** parent id */
  p: number;
  /** tag ("" for text) */
  g: string;
  /** a text node's text */
  x: string | null;
  a: Record<string, string> | null;
  /** its place in the page: the parent it stands in (null: in none), its neighbours there, and its own children */
  up: Nd | null;
  prev: Nd | null;
  next: Nd | null;
  first: Nd | null;
  end: Nd | null;
  /** how many of its children there are of each tag, while that is known; and which of its tag this one is */
  tags: Map<string, number> | null;
  nth: number;
}

const KEEP = new Set(["id", "class", "data-genclass-name", "data-testid", "data-test-id", "aria-label", "title", "alt", "role", "type", "name", "placeholder", "href", "value", "for", "contenteditable"]);
const ACTION = new Set(["a", "button", "input", "select", "textarea", "label", "summary", "option"]);
const ROLE = new Set(["button", "link", "tab", "menuitem", "checkbox", "switch", "option", "radio"]);
const FIELD = new Set(["input", "select", "textarea", "label", "option", "video", "audio"]);
const GENERATED = /\d{4}|[0-9a-f]{8}|^:|^(css|sc|jsx|svelte|astro)-|__/i;

const cap = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** A name, a value or a text the recorder sent. Lists are none: String() of 3,000 in each other copies what is inside 3,000 times. */
const word = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
/** A string the recorder sent, as one line of at most `n` characters ("" for anything else). */
const sent = (v: unknown, n: number): string => (typeof v === "string" ? plainText(v.replace(/\s+/g, " "), n) : "");

/** A finding's diagnosis as the dashboard names one of them (src/report.ts KINDS, in the singular). */
export const FOUND: Record<string, string> = {
  duplicate: "Double submit",
  stale: "Stale response",
  failing: "Failing endpoint",
  slow: "Slow operation",
  conflict: "Write race",
  transient: "One-off failure",
  inconsistent: "Broken state",
  overload: "Request storm",
  unusual: "Unusual behaviour",
};
/** What a finding of a kind FOUND does not have is called: its key stays a key, never words of a sentence. */
export const foundName = (d: string): string => (Object.hasOwn(FOUND, d) ? FOUND[d]! : isKindKey(d) ? `Other problem "${d}"` : "Other problem");
/** How such a kind was named in the stories made until 2026-12-23. */
const oldName = (d: string): string => (d.charAt(0).toUpperCase() + d.slice(1)).replace(/[_-]+/g, " ");
/** Every way a finding's line can start. */
const FOUND_STARTS = [...Object.values(FOUND).flatMap((n) => [n, `Possible ${n.toLowerCase()}`]), "Other problem", "Possible other problem"];

/** A finding's line with its kind named as foundName does ("" stays ""). */
function tidyFinding(s: string, d: string | undefined): string {
  if (!s || FOUND_STARTS.some((x) => s === x || s.startsWith(`${x}: `) || s.startsWith(`${x} "`))) return s;
  const maybe = s.startsWith("Possible ");
  const name = d ? foundName(d) : "Other problem";
  const old = d ? (maybe ? `Possible ${oldName(d).toLowerCase()}` : oldName(d)) : "";
  const rest = old && s.startsWith(`${old}: `) ? s.slice(old.length) : "";
  return `${maybe ? `Possible ${name.charAt(0).toLowerCase()}${name.slice(1)}` : name}${rest}`;
}

const SAID_ERROR = "JavaScript error: ";
const SAID_FOUND = "GenClass finding: ";
const SAID_RAGE = ": three or more quick clicks in one place";
const SAID_DEAD = ", and nothing on the page changed";
/** The longest line of a problem: an error's message and place, or a finding's name and what it was about. */
const LINE = WHAT + 90;
/** What a sentence about an element starts with, before its words in curly quotes. */
const LEADS: Record<string, readonly string[]> = { click: ["Clicked "], rage: ["Rage click on "], type: ["Typed in "], pick: ["Ticked ", "Cleared ", "Chose an option in "] };

/** No editor is in one of these, and what is typed in a field is never its words. */
const CONTROLS = new Set(["button", "input", "select", "textarea"]);

/** A click's sentence: the element's words in quotes they cannot close, and its tag. */
const clickSaid = (label: string, tag: string): string => (label ? `Clicked ${wordsText(label, 200)}${tag ? ` (${tag})` : ""}` : !tag ? "Clicked" : tag === "element" ? "Clicked an element" : `Clicked a ${tag} element`);

/** What a click's sentence says after the element: that nothing changed, and how many times it was clicked. */
function clickEnd(s: string): string {
  const times = /, \d{1,9} times$/.exec(s.slice(-20))?.[0] ?? "";
  return (s.slice(0, s.length - times.length).endsWith(SAID_DEAD) ? SAID_DEAD : "") + times;
}

/**
 * A sentence about an element as it is written now. Stories kept until 2026-12-23 hold the element's words and its tag
 * as they were sent: the words are what stands between the first and the last curly quote. `unsure`: they may be an
 * editor's (tidyStory).
 */
function tidySaid(k: string, s: string, unsure: boolean): string {
  const lead = LEADS[k]?.find((l) => s.startsWith(`${l}“`));
  const end = k === "click" ? clickEnd(s) : "";
  const said = s.slice(0, s.length - end.length);
  if (lead === undefined) return k === "click" && said.startsWith("Clicked a ") ? clickSaid("", tagName(said.slice("Clicked a ".length, -" element".length))) + end : s;
  const to = said.lastIndexOf("”");
  const label = said.slice(lead.length + 1, to > lead.length ? to : undefined);
  if (unsure && k === "rage") return `Rage click${SAID_RAGE}`;
  if (unsure && k === "type") return "Typed in a field";
  if (k !== "click") return `${lead}${wordsText(label, 200)}${k === "rage" ? SAID_RAGE : ""}`;
  const after = to > lead.length ? said.slice(to + 1) : "";
  const tag = after && tagName(after.slice(" (".length, -1));
  return clickSaid(unsure && !CONTROLS.has(tag) ? "" : label, tag) + end;
}

/** A story's problems with their pages, kinds and lines cleaned (tidyStory). */
export const tidyProblems = (list: readonly StoryProblem[]): StoryProblem[] =>
  list.map((p) => {
    const d = typeof p.d === "string" && p.d ? p.d : undefined;
    const s = typeof p.s === "string" ? p.s : "";
    return { ...p, r: pageName(p.r), s: plainText(p.k === "finding" ? tidyFinding(s, d) : s, LINE), ...(d ? { d: kindKey(d) } : {}) };
  });

/**
 * A story with the names in it cleaned (names.mjs): its pages' addresses, its elements' tags and words, its errors and
 * findings, and the sentences about them. Every story goes through it when it is read, so the ones kept before a rule
 * changed do too. A story kept before version 3 may name an element by what a visitor wrote in an editor and does not
 * say so: until it is made again, only a control (CONTROLS) keeps its words. A click's `k` stays as it was sent: the
 * heatmap's view finds the element by it, and text puts it in quotes. Gives a new story; the one passed in stays.
 */
export function tidyStory(story: Story): Story {
  const unsure = !(story.v >= 3);
  const raw = (Array.isArray(story.problems) ? story.problems : []).filter((p) => p && typeof p === "object").map((p) => (unsure && p.k === "rage" ? { ...p, s: "" } : p));
  const problems = tidyProblems(raw);
  // a finding's sentence is its problem's line: the same words before and after
  const found = new Map(raw.flatMap((p, i) => (p.k === "finding" ? [[p.s, problems[i]!.s] as const] : [])));
  const steps = (Array.isArray(story.steps) ? story.steps : []).map((x) => {
    if (typeof x.s !== "string") return x;
    const cut = x.k === "open" ? "Opened " : x.k === "go" ? "Went to " : x.k === "error" ? SAID_ERROR : x.k === "finding" ? SAID_FOUND : "";
    if (!cut || !x.s.startsWith(cut)) return { ...x, s: tidySaid(x.k, x.s, unsure) };
    const rest = x.s.slice(cut.length);
    return { ...x, s: cut + (x.k === "error" ? plainText(rest, LINE) : x.k === "finding" ? (found.get(rest) ?? plainText(tidyFinding(rest, undefined), LINE)) : pageName(rest)) };
  });
  const clicks = (Array.isArray(story.clicks) ? story.clicks : []).map((c) => ({ ...c, g: c.g ? tagName(c.g) : "", l: unsure && !CONTROLS.has(c.g) ? "" : plainText(c.l, LABEL) }));
  const fixes = (Array.isArray(story.fixes) ? story.fixes : []).filter((x) => x && isKindKey(x.a)).map((x) => ({ t: num(x.t), r: pageName(x.r), d: isKindKey(x.d) ? x.d : "", a: x.a }));
  return { ...story, pages: story.pages.map((p) => ({ ...p, route: pageName(p.route) })), steps, clicks, problems, ...(fixes.length ? { fixes } : {}) };
}

/** A step's sentence for a person, their agent or a model: what an error or a finding said stands in quotes. */
export function stepText(x: StoryStep): string {
  if (x.k === "error" && x.s.startsWith(SAID_ERROR)) return `${SAID_ERROR}${quotedText(x.s.slice(SAID_ERROR.length), LINE)}`;
  if (x.k === "finding" && x.s.startsWith(SAID_FOUND)) return `${SAID_FOUND}${foundLine(x.s.slice(SAID_FOUND.length))}`;
  return x.s;
}

/** A finding's line with what it was about in quotes: `Stale response: "GET /api/search was answered."`. */
export function foundLine(s: string): string {
  const i = s.indexOf(": ");
  return i < 0 ? s : `${s.slice(0, i)}: ${quotedText(s.slice(i + 2), WHAT)}`;
}

/** A problem as one line: what it was, or the kind of problem when the recording does not say. */
export function problemTitle(p: { k: string; s: string }): string {
  if (p.k === "rage") return p.s ? `Rage click on ${wordsText(p.s)}` : "Rage click";
  if (p.k === "error") return p.s || "JavaScript error";
  return p.s || "GenClass finding";
}
const words = (s: string): string => s.replace(/\s+/g, " ").trim();
/** A label with nothing hidden in it (`plainText`), or "" when all of it is dots: a masked text or a typed one names nothing. */
const name = (s: string): string => {
  const l = plainText(words(s), LABEL);
  return /[^\s\u2022]/.test(l) ? l : "";
};
/** An editing host: what is in it is what the visitor wrote. */
const editor = (n: Nd): boolean => !!n.a && ((n.a.contenteditable ?? "false") !== "false" || /^(?:textbox|searchbox)$/.test(n.a.role ?? ""));
const quote = (s: string): string => s.replace(/["\\]/g, "").slice(0, 60);

/** The part of a key that needs no path above it: a name the app gave the element, or an id that looks written by hand. */
export function anchorOf(tag: string, a: Record<string, string> | null): string | null {
  if (!a) return null;
  if (a["data-genclass-name"]) return `[data-genclass-name="${quote(a["data-genclass-name"])}"]`;
  const tid = a["data-testid"] ?? a["data-test-id"];
  if (tid) return `[data-testid="${quote(tid)}"]`;
  const id = a.id ?? "";
  if (id && id.length <= 40 && /^[A-Za-z][\w-]*$/.test(id) && !GENERATED.test(id)) return `${tag}#${id}`;
  return null;
}

/** The node that comes after `n` in the page's order, inside `top`; `into`: its own children count. */
function after(n: Nd, top: Nd, into: boolean): Nd | null {
  if (into && n.first) return n.first;
  for (let x: Nd | null = n; x && x !== top; x = x.up) if (x.next) return x.next;
  return null;
}

/** Reads a recording's chunks in order and keeps the story so far. */
export class StoryBuilder {
  private readonly nodes = new Map<number, Nd>();
  private readonly pages: StoryPage[] = [];
  private readonly steps: StoryStep[] = [];
  private readonly clicks: StoryClick[] = [];
  private readonly probs = new Map<string, StoryProblem>();
  private readonly fixes: StoryFix[] = [];
  private marks: boolean | null = null;
  private sx = 0;
  private sy = 0;
  private w = 0;
  private h = 0;
  private dev = "desktop";
  private load = 1;
  private seq = 0;
  private copy = 0;
  private last = 0;
  private cut = false;
  /** the scroll position the story last said */
  private saidY = 0;
  /** clicks waiting to see whether anything changes, the oldest first */
  private waiting: { c: StoryClick; said: Said | null }[] = [];
  /** steps taken so far (MAX_WORK) */
  work = 0;
  /** the last click's sentence, for "3 times", and the last typed field */
  private lastClick: Said | null = null;
  private typing = 0;

  /** The story took all the work one may: it ends here, and the chunks left need not be read. */
  get full(): boolean {
    return this.work > MAX_WORK;
  }

  /** One chunk's events (`seq`: its number). */
  chunk(seq: number, events: unknown[][]): void {
    this.seq = seq;
    for (const e of events) {
      if (this.full) {
        this.cut = true;
        return;
      }
      try {
        this.event(e);
      } catch {
        /* one odd event never stops the story */
      }
    }
  }

  /** The story of the chunks read so far. */
  done(chunks: number): Story {
    this.settle(this.last);
    for (let i = 0; i < this.pages.length; i++) {
      const p = this.pages[i]!;
      p.ms = Math.max(0, (this.pages[i + 1]?.t ?? this.last) - p.t);
    }
    return { v: STORY_VERSION, chunks, ms: this.last, pages: this.pages, steps: this.steps, clicks: this.clicks, problems: [...this.probs.values()], ...(this.fixes.length ? { fixes: this.fixes } : {}), ...(this.marks ? { marks: 1 as const } : {}), ...(this.cut ? { cut: 1 as const } : {}) };
  }

  // ---------------------------------------------------------------------------------------------- the page's nodes

  private put(r: unknown, before = 0, root = false): void {
    if (!Array.isArray(r) || typeof r[0] !== "number") return;
    const id = r[0];
    if (this.nodes.has(id)) this.remove(id);
    if (this.nodes.size >= MAX_NODES) {
      this.cut = true;
      return;
    }
    const pid = num(r[1]);
    let a: Record<string, string> | null = null;
    if (r[2] !== 3 && r[4] && typeof r[4] === "object") {
      for (const k in r[4] as Record<string, unknown>) {
        if (!KEEP.has(k)) continue;
        const v = (r[4] as Record<string, unknown>)[k];
        if (typeof v === "string") (a ??= {})[k] = cap(v, 200);
      }
    }
    const text = r[2] === 3;
    const n: Nd = { id, p: pid, g: text ? "" : tagName(word(r[3]).toLowerCase(), 40), x: text ? cap(word(r[3]), 200) : null, a, up: null, prev: null, next: null, first: null, end: null, tags: null, nth: 0 };
    // both looked up before the node is in the page: it is never its own parent or neighbour
    const parent = this.nodes.get(pid);
    const next = root && before ? this.nodes.get(before) : undefined;
    this.nodes.set(id, n);
    if (!parent || parent.x !== null) return;
    n.up = parent;
    n.next = next && next.up === parent ? next : null;
    n.prev = n.next ? n.next.prev : parent.end;
    if (n.prev) n.prev.next = n;
    else parent.first = n;
    if (n.next) n.next.prev = n;
    else parent.end = n;
    if (!text) parent.tags = null;
  }

  private remove(id: number): void {
    const top = this.nodes.get(id);
    if (!top) return;
    const up = top.up;
    if (up) {
      if (top.prev) top.prev.next = top.next;
      else up.first = top.next;
      if (top.next) top.next.prev = top.prev;
      else up.end = top.prev;
      if (top.x === null) up.tags = null;
      top.up = top.prev = top.next = null;
    }
    for (let n: Nd | null = top; n; n = after(n, top, true)) this.nodes.delete(n.id);
  }

  /** Which of its parent's children with its tag `n` is, and how many there are; counted once per change of the list. */
  private place(n: Nd): { nth: number; same: number } {
    const parent = this.nodes.get(n.p);
    if (!parent) return { nth: 0, same: 0 };
    if (!parent.tags) {
      const tags = (parent.tags = new Map<string, number>());
      for (let kid = parent.first; kid; kid = kid.next) {
        this.work += SIBLING_WORK;
        if (kid.x === null) tags.set(kid.g, (kid.nth = (tags.get(kid.g) ?? 0) + 1));
      }
    }
    return { nth: n.up === parent ? n.nth : 0, same: parent.tags.get(n.g) ?? 0 };
  }

  /** The element a click on node `id` is about: the nearest control around it (a button's icon is the button). */
  private target(id: number): number {
    const n0 = this.nodes.get(id);
    if (!n0) return 0;
    const start = n0.x !== null ? n0.p : id;
    let cur = start;
    for (let i = 0; i < 5 && cur; i++) {
      const n = this.nodes.get(cur);
      if (!n) break;
      if (ACTION.has(n.g) || ROLE.has(n.a?.role ?? "") || n.a?.["data-genclass-name"] || n.a?.["data-testid"]) return cur;
      cur = n.p;
    }
    return start;
  }

  /** A key for an element: its own anchor, or the path of tags from the nearest anchor (or the body) down to it. */
  private keyOf(id: number): string {
    const parts: string[] = [];
    let cur = id;
    for (let d = 0; d < 14 && cur; d++) {
      const n = this.nodes.get(cur);
      if (!n || n.x !== null) break;
      const anchor = anchorOf(n.g, n.a);
      if (anchor) {
        parts.push(anchor);
        break;
      }
      if (n.g === "body" || n.g === "html") {
        parts.push(n.g);
        break;
      }
      this.work += ANCESTOR_WORK;
      const { nth, same } = this.place(n);
      parts.push(same > 1 ? `${n.g}:nth(${nth})` : n.g);
      cur = n.p;
    }
    return cap(parts.reverse().join(" > "), 240);
  }

  private text(id: number): string {
    const top = this.nodes.get(id);
    let out = "";
    let seen = 0;
    for (let n = top; n && seen < 200 && out.length < 400; n = after(n, top!, n.g !== "style" && !editor(n)) ?? undefined) {
      seen++;
      this.work += TEXT_WORK;
      if (n.x !== null) out += n.x + " ";
    }
    return out;
  }

  private label(id: number): string {
    const n = this.nodes.get(id);
    this.work += LABEL_WORK;
    // the page itself has no name: a click on it is a click on nothing
    if (!n || n.g === "html" || n.g === "body") return "";
    // what is written in an editor was typed there and names nothing, on a click and in the text around it: the
    // editor's own label does (a recorder up to 0.3.2 sent that text readable)
    for (let x: Nd | undefined = n, i = 0; x && i < 100; x = this.nodes.get(x.p), i++, this.work++) if (editor(x)) return name(x.a?.["aria-label"] || x.a?.title || x.a?.placeholder || "");
    const a = n.a ?? {};
    const own = a["aria-label"] || a.title || a.alt || (n.g === "input" || n.g === "textarea" || n.g === "select" ? a.placeholder || (/^(submit|button|reset)$/i.test(a.type ?? "") ? a.value : "") || a.name : "");
    return name(own || this.text(id));
  }

  // ---------------------------------------------------------------------------------------------- the story

  private page(): StoryPage {
    return this.pages[this.pages.length - 1] ?? this.open(this.last, "/", false);
  }

  private open(t: number, route: string, soft: boolean): StoryPage {
    const p: StoryPage = { i: this.pages.length, t, ms: 0, c: this.seq, sc: soft ? this.copy : this.seq, route, load: this.load, ...(soft ? { soft: 1 as const } : {}), dev: this.dev, w: this.w, h: this.h, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, depth: this.sy + this.h };
    if (this.pages.length >= MAX_PAGES) {
      this.cut = true;
      return this.pages[this.pages.length - 1]!;
    }
    this.pages.push(p);
    this.saidY = this.sy;
    return p;
  }

  /** Counts a problem on the page the visitor is on. */
  private problem(t: number, k: string, s: string, d = ""): void {
    const page = this.page();
    const p = page.i;
    const key = `${p}|${k}|${s}`;
    const had = this.probs.get(key);
    if (had) {
      had.n++;
      return;
    }
    if (this.probs.size >= MAX_PROBLEMS) {
      this.cut = true;
      return;
    }
    this.probs.set(key, { t, p, r: page.route, k, s, n: 1, ...(d ? { d } : {}) });
  }

  private say(t: number, k: string, s: string): StoryStep | null {
    if (k !== "scroll") this.scrolled(t);
    if (k !== "click") this.lastClick = null;
    if (k !== "type") this.typing = 0;
    if (this.steps.length >= MAX_STEPS) {
      this.cut = true;
      return null;
    }
    const step = { t, k, s };
    this.steps.push(step);
    return step;
  }

  /** A sentence for the scrolling since the last one, when it moved half a screen or more. */
  private scrolled(t: number): void {
    if (!this.pages.length || Math.abs(this.sy - this.saidY) < Math.max(200, this.h / 2)) return;
    const down = this.sy > this.saidY;
    this.saidY = this.sy;
    this.say(t, "scroll", `Scrolled ${down ? "down" : "up"} to ${this.sy} px from the top`);
  }

  /** The waiting clicks at `t`: past their wait with nothing changed (no response), or answered by a change in time. */
  private settle(t: number, answered = false): void {
    // the oldest first: once one is inside its wait, so are the ones after it
    let i = 0;
    for (let w = this.waiting[0]; w && t - w.c.t > DEAD_MS; w = this.waiting[++i]) {
      w.c.d = 1;
      const p = this.pages[w.c.p];
      if (p) p.dead++;
      if (w.said && !w.said.dead) {
        w.said.dead = true;
        w.said.base += SAID_DEAD;
        w.said.step.s = w.said.base + (w.said.n > 1 ? `, ${w.said.n} times` : "");
      }
    }
    if (answered) this.waiting.length = 0;
    else if (i) this.waiting.splice(0, i);
  }

  private event(e: unknown[]): void {
    const type = e[0];
    const t = Math.max(this.last, Math.round(num(e[1])));
    this.last = t;
    if (type === "P") return;
    this.settle(t, type === "S" || type === "M" || type === "U" || type === "I" || type === "W" || type === "X" || type === "Ri" || type === "Rd" || (type === "H" && e[2] === 1));
    switch (type) {
      case "S": {
        const meta = (e[2] && typeof e[2] === "object" ? e[2] : {}) as Record<string, unknown>;
        this.marks = this.marks !== false && meta.g === 1;
        this.nodes.clear();
        if (Array.isArray(e[3])) for (const r of e[3]) this.put(r);
        this.copy = this.seq;
        // the page before this one: its scrolling is said with its own numbers
        if (!meta.again) this.scrolled(t);
        this.w = num(meta.w) || this.w;
        this.h = num(meta.h) || this.h;
        if (typeof meta.dev === "string" && /^(desktop|mobile|tablet)$/.test(meta.dev)) this.dev = meta.dev;
        const scroll = Array.isArray(e[4]) ? e[4] : [0, 0];
        this.sx = num(scroll[0]);
        this.sy = num(scroll[1]);
        if (meta.again) {
          const p = this.pages[this.pages.length - 1];
          if (p) p.depth = Math.max(p.depth, this.sy + this.h);
          else this.open(t, cleanRoute(typeof meta.route === "string" ? meta.route : null), false);
          return;
        }
        this.load = num(meta.load) || this.load;
        this.saidY = this.sy;
        const route = cleanRoute(typeof meta.route === "string" ? meta.route : null);
        this.say(t, "open", `Opened ${route}`);
        this.open(t, route, false);
        return;
      }
      case "M": {
        if (!Array.isArray(e[2])) return;
        for (const op of e[2] as unknown[][]) {
          if (!Array.isArray(op)) continue;
          if (op[0] === "-") this.remove(num(op[1]));
          else if (op[0] === "+" && Array.isArray(op[3])) (op[3] as unknown[]).forEach((r, i) => this.put(r, num(op[2]), i === 0));
          else if (op[0] === "a") {
            const n = this.nodes.get(num(op[1]));
            const k = word(op[2]);
            if (n && n.x === null && KEEP.has(k)) {
              if (op[3] === null) {
                if (n.a) delete n.a[k];
              } else (n.a ??= {})[k] = cap(word(op[3]), 200);
            }
          } else if (op[0] === "t") {
            const n = this.nodes.get(num(op[1]));
            if (n && n.x !== null) n.x = cap(word(op[2]), 200);
          }
        }
        return;
      }
      case "C": {
        const page = this.page();
        page.clicks++;
        const id = this.target(num(e[4]));
        const n = this.nodes.get(id);
        const g = n?.g ? tagName(n.g) : "";
        const c: StoryClick = { t, p: page.i, x: Math.round(num(e[2]) + this.sx), y: Math.round(num(e[3]) + this.sy), w: this.w, k: id ? this.keyOf(id) : "", g, l: id ? this.label(id) : "" };
        if (typeof e[5] === "number" && typeof e[6] === "number") {
          c.fx = Math.max(0, Math.min(1000, Math.round(e[5])));
          c.fy = Math.max(0, Math.min(1000, Math.round(e[6])));
        }
        if (this.clicks.length < MAX_CLICKS) this.clicks.push(c);
        else this.cut = true;
        // a field's focus and a link's page load change nothing the recorder sees: never "no response"
        const empty = g === "html" || g === "body";
        const waits = !!id && !empty && !FIELD.has(g) && !(g === "a" && !!n?.a?.href);
        const base = empty ? "Clicked an empty part of the page" : clickSaid(c.l, g);
        let said = this.lastClick;
        if (said && said.key === c.k && c.k && t - said.step.t < 5000) {
          said.n++;
          said.step.s = said.base + `, ${said.n} times`;
        } else {
          const step = this.say(t, "click", base);
          said = this.lastClick = step ? { step, key: c.k, n: 1, base } : null;
        }
        if (waits && this.waiting.length < MAX_WAITING) this.waiting.push({ c, said });
        return;
      }
      case "W": {
        if (num(e[2]) !== 0) return;
        this.sx = num(e[3]);
        this.sy = num(e[4]);
        const p = this.pages[this.pages.length - 1];
        if (p) p.depth = Math.max(p.depth, this.sy + this.h);
        return;
      }
      case "V": {
        const w = num(e[2]);
        const h = num(e[3]);
        if (!w || !h || (w === this.w && h === this.h)) return;
        this.w = w;
        this.h = h;
        this.say(t, "resize", `Resized the window to ${w} by ${h}`);
        return;
      }
      case "I": {
        const id = num(e[2]);
        const l = this.label(id);
        const name = l ? ` ${wordsText(l, 200)}` : " a field";
        if (typeof e[3] === "boolean") this.say(t, "pick", `${e[3] ? "Ticked" : "Cleared"}${name}`);
        else if (typeof e[3] === "number") this.say(t, "pick", `Chose an option in${name}`);
        else if (this.typing !== id) {
          this.say(t, "type", `Typed in${name}`);
          this.typing = id;
        }
        return;
      }
      case "U": {
        const route = cleanRoute(typeof e[2] === "string" ? e[2] : null);
        if (this.pages.length && this.page().route === route) return;
        this.say(t, "go", `Went to ${route}`);
        this.open(t, route, true);
        return;
      }
      case "F": {
        const page = this.page();
        // what it was, from recorder 0.3.0-beta.11 on: never trusted, cut to one short line
        const what = (e[3] && typeof e[3] === "object" && !Array.isArray(e[3]) ? e[3] : {}) as Record<string, unknown>;
        if (e[2] === "rage") {
          page.rage++;
          const c = this.clicks[this.clicks.length - 1];
          if (c && t - c.t <= 1500) c.r = 1;
          this.say(t, "rage", `Rage click${c?.l ? ` on ${wordsText(c.l, 200)}` : ""}${SAID_RAGE}`);
          this.problem(t, "rage", c?.l ?? "");
        } else if (e[2] === "error") {
          page.errors++;
          const m = sent(what.m, WHAT);
          const at = sent(what.s, 80);
          const s = m ? `${m}${at ? ` (${at})` : ""}` : "";
          this.say(t, "error", s ? `${SAID_ERROR}${s}` : "A JavaScript error happened on the page");
          this.problem(t, "error", s);
        } else if (e[2] === "finding") {
          page.findings++;
          const d = typeof what.d === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(what.d) ? what.d : "";
          const about = sent(what.w, 120);
          const kind = foundName(d);
          const name = d ? (what.p === "1" ? `Possible ${kind.charAt(0).toLowerCase()}${kind.slice(1)}` : kind) : "";
          const s = name ? `${name}${about ? `: ${about}` : ""}` : "";
          this.say(t, "finding", s ? `${SAID_FOUND}${s}` : "GenClass reported a problem on the page");
          this.problem(t, "finding", s, d);
        }
        return;
      }
      case "G": {
        const w = (e[2] && typeof e[2] === "object" && !Array.isArray(e[2]) ? e[2] : {}) as Record<string, unknown>;
        if (isKindKey(w.a) && this.fixes.length < MAX_PROBLEMS) this.fixes.push({ t, r: this.page().route, d: isKindKey(w.d) ? (w.d as string) : "", a: w.a as string });
        return;
      }
      case "H":
        this.say(t, e[2] ? "away" : "back", e[2] ? "Switched to another tab or app" : "Came back to the page");
        return;
      case "X":
        this.say(t, "leave", "Left the page");
        return;
      case "T": {
        const v = (e[2] && typeof e[2] === "object" ? e[2] : {}) as Record<string, unknown>;
        const load = num(v.n);
        const soft = num(v.v) > 0;
        const route = cleanRoute(typeof v.r === "string" ? v.r : null);
        // the page load's own page, or the latest page of that address the visitor went to inside the app
        let page: StoryPage | undefined;
        for (let i = this.pages.length - 1; i >= 0 && !page; i--) {
          const p = this.pages[i]!;
          if (p.load === load && (soft ? !!p.soft && p.route === route : !p.soft)) page = p;
        }
        if (!page) return;
        if (typeof v.fcp === "number") page.fcp = Math.round(v.fcp);
        if (typeof v.lcp === "number") page.lcp = Math.round(v.lcp);
        if (typeof v.ttfb === "number") page.ttfb = Math.round(v.ttfb);
        return;
      }
    }
  }
}

/** A story from chunks already in memory (tests, the sample). */
export function storyOf(chunks: { s: number; ev: unknown[][] }[]): Story {
  const b = new StoryBuilder();
  for (const c of chunks) b.chunk(c.s, c.ev);
  return b.done(chunks.length);
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const secs = (ms: number): string => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
/** A paint time, exact: "40 ms", "2,636 ms" (in seconds a fast page would read "0.0 s"). */
const paint = (ms: number): string => `${Math.round(ms).toLocaleString("en-US")} ms`;

/**
 * A story as text for a person or their coding agent: one header line per page with its numbers, then what the
 * visitor did there, a line each, with the time from the start of the visit. An error's message and what a finding is
 * about are in quotes: they are the visitor's browser's words, not GenClass's.
 */
export function storyText(s: Story, head: string[] = []): string {
  const out: string[] = [...head];
  let i = 0;
  for (const p of s.pages) {
    const end = s.pages[p.i + 1]?.t ?? Infinity;
    const facts = [`${p.dev} ${p.w} by ${p.h}`, `stayed ${secs(p.ms)}`, `${p.clicks} click${p.clicks === 1 ? "" : "s"}`, `saw down to ${p.depth} px`];
    if (p.fcp !== undefined) facts.push(`first contentful paint ${paint(p.fcp)}`);
    if (p.lcp !== undefined) facts.push(`largest contentful paint ${paint(p.lcp)}`);
    if (p.rage) facts.push(`${p.rage} rage click${p.rage === 1 ? "" : "s"}`);
    if (p.dead) facts.push(`${p.dead} click${p.dead === 1 ? "" : "s"} with no response`);
    if (p.errors) facts.push(`${p.errors} JavaScript error${p.errors === 1 ? "" : "s"}`);
    if (p.findings) facts.push(`${p.findings} GenClass finding${p.findings === 1 ? "" : "s"}`);
    out.push("", `Page ${p.i + 1}: ${p.route} (${facts.join(", ")})`);
    for (; i < s.steps.length && s.steps[i]!.t < end; i++) {
      const st = s.steps[i]!;
      if (st.t < p.t && p.i > 0) continue;
      out.push(`  ${clock(st.t)}  ${stepText(st)}`);
    }
  }
  if (s.cut) out.push("", "(This visit is longer than a story holds: the rest is in the recording.)");
  return out.join("\n");
}
