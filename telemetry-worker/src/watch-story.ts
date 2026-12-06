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
// - "No response" is a measurement, not a verdict: a click after which nothing the recorder sees changed for DEAD_MS
//   (no change to the page, no scroll, no page change, no typing, the tab still in front). Clicks on form fields and
//   on links are never counted: a field's focus and a slow page load change nothing the recorder sees.

import { cleanRoute } from "./watch.js";

export const STORY_VERSION = 2;
export const MAX_STEPS = 400;
export const MAX_CLICKS = 800;
export const MAX_PAGES = 80;
export const MAX_NODES = 60_000;
export const DEAD_MS = 1000;
export const LABEL = 60;
export const MAX_PROBLEMS = 80;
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
  /** parent id */
  p: number;
  /** tag ("" for text) */
  g: string;
  /** a text node's text */
  x: string | null;
  a: Record<string, string> | null;
  k: number[] | null;
}

const KEEP = new Set(["id", "class", "data-genclass-name", "data-testid", "data-test-id", "aria-label", "title", "alt", "role", "type", "name", "placeholder", "href", "value", "for"]);
const ACTION = new Set(["a", "button", "input", "select", "textarea", "label", "summary", "option"]);
const ROLE = new Set(["button", "link", "tab", "menuitem", "checkbox", "switch", "option", "radio"]);
const FIELD = new Set(["input", "select", "textarea", "label", "option", "video", "audio"]);
const GENERATED = /\d{4}|[0-9a-f]{8}|^:|^(css|sc|jsx|svelte|astro)-|__/i;

const cap = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** A string the recorder sent, as one line of at most `n` characters ("" for anything else). */
const sent = (v: unknown, n: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");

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
const foundName = (d: string): string => FOUND[d] ?? (d.charAt(0).toUpperCase() + d.slice(1)).replace(/[_-]+/g, " ");

/** A problem as one line: what it was, or the kind of problem when the recording does not say. */
export function problemTitle(p: { k: string; s: string }): string {
  if (p.k === "rage") return p.s ? `Rage click on “${p.s}”` : "Rage click";
  if (p.k === "error") return p.s || "JavaScript error";
  return p.s || "GenClass finding";
}
const words = (s: string): string => s.replace(/\s+/g, " ").trim();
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

/** Reads a recording's chunks in order and keeps the story so far. */
export class StoryBuilder {
  private readonly nodes = new Map<number, Nd>();
  private readonly pages: StoryPage[] = [];
  private readonly steps: StoryStep[] = [];
  private readonly clicks: StoryClick[] = [];
  private readonly probs = new Map<string, StoryProblem>();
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
  /** clicks waiting to see whether anything changes */
  private waiting: { c: StoryClick; said: Said | null }[] = [];
  /** the last click's sentence, for "3 times", and the last typed field */
  private lastClick: Said | null = null;
  private typing = 0;

  /** One chunk's events (`seq`: its number). */
  chunk(seq: number, events: unknown[][]): void {
    this.seq = seq;
    for (const e of events) {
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
    return { v: STORY_VERSION, chunks, ms: this.last, pages: this.pages, steps: this.steps, clicks: this.clicks, problems: [...this.probs.values()], ...(this.cut ? { cut: 1 as const } : {}) };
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
    this.nodes.set(id, r[2] === 3 ? { p: pid, g: "", x: cap(String(r[3] ?? ""), 200), a: null, k: null } : { p: pid, g: cap(String(r[3] ?? "").toLowerCase(), 40), x: null, a, k: null });
    const parent = this.nodes.get(pid);
    if (!parent || parent.x !== null) return;
    const kids = (parent.k ??= []);
    const at = root && before ? kids.indexOf(before) : -1;
    if (at >= 0) kids.splice(at, 0, id);
    else kids.push(id);
  }

  private remove(id: number): void {
    const n = this.nodes.get(id);
    if (!n) return;
    const kids = this.nodes.get(n.p)?.k;
    if (kids) {
      const i = kids.indexOf(id);
      if (i >= 0) kids.splice(i, 1);
    }
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      const c = this.nodes.get(cur);
      if (!c) continue;
      this.nodes.delete(cur);
      if (c.k) for (const kid of c.k) stack.push(kid);
    }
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
      let nth = 0;
      let same = 0;
      for (const kid of this.nodes.get(n.p)?.k ?? []) {
        const s = this.nodes.get(kid);
        if (s && s.x === null && s.g === n.g) {
          same++;
          if (kid === cur) nth = same;
        }
      }
      parts.push(same > 1 ? `${n.g}:nth(${nth})` : n.g);
      cur = n.p;
    }
    return cap(parts.reverse().join(" > "), 240);
  }

  private text(id: number): string {
    let out = "";
    let seen = 0;
    const stack = [id];
    while (stack.length && seen < 200 && out.length < 400) {
      const n = this.nodes.get(stack.pop()!);
      if (!n) continue;
      seen++;
      if (n.x !== null) out += n.x + " ";
      else if (n.g !== "style" && n.k) for (let i = n.k.length - 1; i >= 0; i--) stack.push(n.k[i]!);
    }
    return out;
  }

  private label(id: number): string {
    const n = this.nodes.get(id);
    // the page itself has no name: a click on it is a click on nothing
    if (!n || n.g === "html" || n.g === "body") return "";
    const a = n.a ?? {};
    const own = a["aria-label"] || a.title || a.alt || (n.g === "input" || n.g === "textarea" || n.g === "select" ? a.placeholder || (/^(submit|button|reset)$/i.test(a.type ?? "") ? a.value : "") || a.name : "");
    return cap(words(own || this.text(id)), LABEL);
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
    if (!this.waiting.length) return;
    const keep: { c: StoryClick; said: Said | null }[] = [];
    for (const w of this.waiting) {
      if (t - w.c.t > DEAD_MS) {
        w.c.d = 1;
        const p = this.pages[w.c.p];
        if (p) p.dead++;
        if (w.said && !w.said.dead) {
          w.said.dead = true;
          w.said.base += ", and nothing on the page changed";
          w.said.step.s = w.said.base + (w.said.n > 1 ? `, ${w.said.n} times` : "");
        }
      } else if (!answered) keep.push(w);
    }
    this.waiting = keep;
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
            const k = String(op[2]);
            if (n && n.x === null && KEEP.has(k)) {
              if (op[3] === null) {
                if (n.a) delete n.a[k];
              } else (n.a ??= {})[k] = cap(String(op[3]), 200);
            }
          } else if (op[0] === "t") {
            const n = this.nodes.get(num(op[1]));
            if (n && n.x !== null) n.x = cap(String(op[2] ?? ""), 200);
          }
        }
        return;
      }
      case "C": {
        const page = this.page();
        page.clicks++;
        const id = this.target(num(e[4]));
        const n = this.nodes.get(id);
        const g = n?.g ?? "";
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
        const base = empty ? "Clicked an empty part of the page" : c.l ? `Clicked “${c.l}”${g ? ` (${g})` : ""}` : `Clicked${g ? ` a ${g} element` : ""}`;
        let said = this.lastClick;
        if (said && said.key === c.k && c.k && t - said.step.t < 5000) {
          said.n++;
          said.step.s = said.base + `, ${said.n} times`;
        } else {
          const step = this.say(t, "click", base);
          said = this.lastClick = step ? { step, key: c.k, n: 1, base } : null;
        }
        if (waits) this.waiting.push({ c, said });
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
        const name = l ? ` “${l}”` : " a field";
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
          this.say(t, "rage", `Rage click${c?.l ? ` on “${c.l}”` : ""}: three or more quick clicks in one place`);
          this.problem(t, "rage", c?.l ?? "");
        } else if (e[2] === "error") {
          page.errors++;
          const m = sent(what.m, WHAT);
          const at = sent(what.s, 80);
          const s = m ? `${m}${at ? ` (${at})` : ""}` : "";
          this.say(t, "error", s ? `JavaScript error: ${s}` : "A JavaScript error happened on the page");
          this.problem(t, "error", s);
        } else if (e[2] === "finding") {
          page.findings++;
          const d = typeof what.d === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(what.d) ? what.d : "";
          const about = sent(what.w, 120);
          const name = d ? (what.p === "1" ? `Possible ${foundName(d).toLowerCase()}` : foundName(d)) : "";
          const s = name ? `${name}${about ? `: ${about}` : ""}` : "";
          this.say(t, "finding", s ? `GenClass finding: ${s}` : "GenClass reported a problem on the page");
          this.problem(t, "finding", s, d);
        }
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
 * visitor did there, a line each, with the time from the start of the visit.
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
      out.push(`  ${clock(st.t)}  ${st.s}`);
    }
  }
  if (s.cut) out.push("", "(This visit is longer than a story holds: the rest is in the recording.)");
  return out.join("\n");
}
