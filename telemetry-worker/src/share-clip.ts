// A piece of a recording made fit to show to anyone (docs/runtime/LIVE-WATCH.md section 15): events of a genclass-watch/1
// recording in, a new, shorter recording of the same format out. The clip starts with a copy of the page as it was at
// its first moment, so nothing from before it is in it, and holds only what the owner chose to show.
//
// Invariants:
// - Pure: no storage, no clock, nothing random. The same chunks and options give the same clip, so what the owner sees
//   before making the link is what the link shows.
// - An allowlist, not a filter: an attribute, an event or a tag this file does not name is left out. What the recorder
//   already masked (typed text, e-mail addresses, secrets) arrives masked and stays so.
// - Never in a clip, whatever the options: the page's address and title, where a link or a form leads, <meta>, labels
//   for screen readers, an id or a data attribute no style asks for, where the visitor was, when it happened.
// - `words`: "none" and "buttons" turn every letter into a dot of the page's own length ("buttons" keeps what is written
//   on buttons, tabs and field labels). What is in a field or an editor is dots whatever the options, also where the app
//   shows it to the recorder (data-genclass-unmask): that was for its own team, not for a public page.
// - `images: false`: no address of the app or of anyone else is in the clip, in styles either (the frame it plays in
//   also refuses them: src/share.ts), so opening a link loads nothing from the app and does not say whose it is.
// - Bounded work, whatever was sent (an app's key is public, so anyone can send a recording): every pattern reads its
//   text once (none goes back over what it read: a new one goes through the timing test in
//   test/recording-limits.test.ts), and what the page's tree costs is counted: past MAX_CLIP_WORK the page is too big
//   for a clip.

/** Text in one of these is what somebody wrote there (the recorder's own list: packages/runtime/src/watch EDITOR). */
const isEditor = (n: Node): boolean =>
  !!n.a && (str(n.a.contenteditable ?? "false") !== "false" || /(?:^|\s)(?:textbox|searchbox)(?:\s|$)/.test(str(n.a.role)) || /(?:^|\s)(?:monaco-editor|CodeMirror|ace_editor|xterm)(?:\s|$)/.test(str(n.a.class)));

/** The clip's format: genclass-watch/1 events (S, M, P, C, W, V, I, Ri, Rd, F, G), times from the clip's start. */
export const CLIP_SCHEMA = "genclass-clip/1";
export const MAX_CLIP_MS = 60_000;
export const MIN_CLIP_MS = 2_000;
/** A clip's JSON, at most. */
export const MAX_CLIP_CHARS = 5 * 1024 * 1024;
/** Steps one clip may take to find places among siblings and to look up a text's ancestors. */
export const MAX_CLIP_WORK = 50_000_000;
/** Ancestors looked at for an editor around a text. Deeper than any page; also where a recording makes a ring of them. */
const MAX_DEPTH = 1000;

export type Words = "none" | "buttons" | "all";
export interface ClipOptions {
  words: Words;
  images: boolean;
}
export interface ClipMoment {
  /** ms from the clip's start */
  t: number;
  /** fix: GenClass acted; else what the recording flags (rage, error, finding) */
  k: string;
  /** a finding's or a fix's diagnosis, and the fix's action, as the runtime names them */
  d?: string;
  a?: string;
  /** a finding GenClass only calls possible */
  p?: 1;
}
export interface Clip {
  schema: typeof CLIP_SCHEMA;
  /** the clip's length, the window's size at its start, the kind of device */
  ms: number;
  w: number;
  h: number;
  dev: string;
  images: boolean;
  moments: ClipMoment[];
  ev: unknown[][];
}

interface Node {
  p: number;
  /** 1 an HTML element, 2 an SVG one, 3 text */
  k: number;
  /** the tag, or a text's words */
  g: string;
  a: Record<string, unknown> | null;
  c: number[];
  /** a <style>'s rules added and removed since it was written, in order */
  s?: unknown[][];
}

const DOT = "\u2022";
export const dotted = (s: string): string => s.replace(/\S/g, DOT);
/** A name, a value or a text. Lists are none: String() of 3,000 in each other copies what is inside 3,000 times. */
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);

/** Nothing of these is in a clip, their contents neither. */
const NEVER = /^(?:script|noscript|template|meta|base|title|object|embed|param|track|audio|source|datalist)$/;
const BUTTON = /^(?:button|summary|label)$/;
const BUTTON_ROLE = /^(?:button|tab|menuitem|menuitemcheckbox|menuitemradio|switch)$/i;
const BUTTON_TYPE = /^(?:submit|button|reset)$/i;
/** Icon fonts whose icons are words in the page ("shopping_cart"): their words are never read, so they are no words. */
const ICON = /(?:^|\s)(?:material-(?:icons|symbols)|material-icons-)/i;

const HTML_KEEP = /^(?:class|type|dir|hidden|disabled|readonly|required|checked|selected|open|multiple|rows|cols|size|width|height|colspan|rowspan|span|scope|align|valign|bgcolor|border|cellpadding|cellspacing|nowrap|start|reversed|min|max|step|role|inert|popover)$/;
/** States a style selects on: a short word, never a sentence. */
const ARIA_KEEP = /^aria-(?:expanded|selected|hidden|current|disabled|checked|pressed|busy|sort|orientation|invalid|modal|level|valuenow|valuemin|valuemax)$/;
const SVG_KEEP =
  /^(?:class|d|points|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|fx|fy|fr|dx|dy|width|height|viewbox|preserveaspectratio|transform|transform-origin|opacity|color|display|visibility|overflow|fill|fill-.*|stroke|stroke-.*|clip-path|clip-rule|clippathunits|mask|mask-type|maskunits|maskcontentunits|offset|stop-.*|gradientunits|gradienttransform|spreadmethod|patternunits|patterncontentunits|patterntransform|marker-.*|markerwidth|markerheight|markerunits|refx|refy|orient|font-.*|text-anchor|dominant-baseline|alignment-baseline|letter-spacing|rotate|pathlength|vector-effect|xmlns|xmlns:xlink|version|filter|filterunits|primitiveunits|in|in2|result|stddeviation|type|values|mode|operator|flood-.*|lighting-color|k1|k2|k3|k4|radius|scale|xchannelselector|ychannelselector|shape-rendering|paint-order|mix-blend-mode)$/i;
const STATE_WORD = /^(?:[A-Za-z][A-Za-z-]{0,23}|-?\d{1,3}(?:\.\d{1,3})?)?$/;

/** An image that is not shown: a plain box, small unless the page's styles size it. */
export const NO_IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='36'%3E%3Crect width='48' height='36' fill='%23D9DCE3'/%3E%3C/svg%3E";

const absolute = (v: string, base: string): string | null => {
  const t = v.trim();
  if (/^data:image\//i.test(t)) return t;
  try {
    const u = new URL(t, base || undefined);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
};

/**
 * CSS in pieces, each read once: a comment, an escaped quote, a string (after `@import` or `url(`, or on its own) or an
 * unquoted url(). What is not closed ends with the text or its line, as CSS has it, and a string after 50,000 escapes
 * (an engine throws on a loop of millions). The player has the same pattern
 * (src/watch-ui.ts Mirror.css), and the recorder one like it (packages/runtime/src/watch CSS_PARTS).
 */
export const CSS_PARTS =
  /\/\*[^]*?(?:\*\/|$)|\\["'\\/]|(@import\s+|url\(\s*)?(?:"([^"\\\n\r\f]*(?:\\[^][^"\\\n\r\f]*){0,50000})"?|'([^'\\\n\r\f]*(?:\\[^][^'\\\n\r\f]*){0,50000})'?)|(url\(\s*)([^"')\s][^)\\]*(?:\\[^][^)\\]*){0,50000})/gi;
/** Text of a CSS string or address with its escapes read (`\\3f`, `\\?`). */
const unescapeCss = (s: string): string =>
  s.indexOf("\\") < 0 ? s : s.replace(/\\(?:([0-9a-f]{1,6})\s?|\n|([^]))/gi, (_, hex?: string, c?: string) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : (c ?? "")));

/**
 * Each @import, up to its `;` (one in a string or in brackets is none), as `to` has it. A loop, not one pattern: an
 * engine throws on a pattern that repeats millions of times.
 */
function eachImport(t: string, to: (rule: string) => string): string {
  const start = /@import\b/gi;
  const part = /"[^"]*"?|'[^']*'?|\([^)]*\)?|[^;"'(]+/y;
  let out = "";
  let from = 0;
  for (let m = start.exec(t); m; m = start.exec(t)) {
    let end = start.lastIndex;
    for (part.lastIndex = end; part.test(t); ) end = part.lastIndex;
    if (t[end] === ";") end++;
    out += t.slice(from, m.index) + to(t.slice(m.index, end));
    start.lastIndex = from = end;
  }
  return from ? out + t.slice(from) : t;
}

/** A stylesheet's or a style attribute's text for the clip. */
export function clipCss(text: string, base: string, o: ClipOptions): string {
  // comments (a `/*` in a string or an address is none: `[accept="image/*"]`)
  let t = text.replace(CSS_PARTS, (m: string) => (m.startsWith("/*") ? " " : m));
  // @import: a sheet of the app's, which the recording did not read. The empty rule keeps the count of rules
  t = eachImport(t, (m) => {
    const u = /(?:url\(\s*)?["']?([^"')\s;]+)/i.exec(m.slice(7).trim())?.[1];
    const at = o.images && u ? absolute(u, base) : null;
    return at ? `@import "${at.replace(/["\\\n]/g, "")}";` : "@media not all{}";
  });
  t = t.replace(CSS_PARTS, (m: string, lead?: string, a?: string, b?: string, open?: string, c?: string) => {
    // a plain string (or an escape): none of its own addresses either
    if (!open && !/^url/i.test(lead ?? "")) return o.images ? m : m.replace(/url\([^)]*/gi, "url(");
    const u = unescapeCss(a ?? b ?? c ?? "").trim();
    if (u.startsWith("#") || /^data:(?:image|font|application\/(?:x-)?font)/i.test(u)) return `url("${u.replace(/["\\\n]/g, (x) => (x === '"' ? "%22" : ""))}"`;
    const at = o.images ? absolute(u, base) : null;
    // its `)` is not part of the match
    return at ? `url("${at.replace(/["\\\n]/g, "")}"` : 'url("data:,"';
  });
  if (!o.images) t = t.replace(/(?:-webkit-)?image-set\(/gi, "none-set(");
  // words a style puts on the page (content: "New"); a sign or an icon font's character stays
  if (o.words !== "all")
    t = t.replace(/(content\s*:\s*)("[^"\\]*(?:\\[^][^"\\]*){0,50000}"|'[^'\\]*(?:\\[^][^'\\]*){0,50000}')/gi, (_m, k: string, v: string) => {
      const plain = v.slice(1, -1).replace(/\\[0-9a-f]{1,6}\s?|\\[\s\S]/gi, "");
      return k + (/[\p{L}\p{N}]{2}/u.test(plain) ? `"${dotted(plain)}"` : v);
    });
  return t;
}

/** The page as a recording's events leave it, one after the other. */
class Page {
  nodes = new Map<number, Node>();
  root = 0;
  url = "";
  dev = "desktop";
  w = 1280;
  h = 800;
  scroll = new Map<number, [number, number]>();
  px: [number, number] | null = null;
  /** the stylesheets the recording sent as text, by key (a later page names them by it) */
  sheets = new Map<string, { css: string; base: string }>();
  /** the ids and attributes styles select on */
  asked = new Set<string>();
  /** steps taken so far (MAX_CLIP_WORK) */
  work = 0;

  private hear(css: string): void {
    for (const m of css.matchAll(/([#[])\s*(-?[A-Za-z_][\w-]*)/g)) this.asked.add(m[1]! + m[2]!);
  }
  /** Take a list of nodes in; the first one's id. */
  take(recs: unknown, parent: number, before: number): number {
    if (!Array.isArray(recs)) return 0;
    let first = 0;
    for (const r of recs as unknown[][]) {
      if (!Array.isArray(r) || typeof r[0] !== "number") continue;
      const id = r[0];
      const k = r[2] === 3 ? 3 : r[2] === 2 ? 2 : 1;
      const a = k !== 3 && r[4] && typeof r[4] === "object" ? { ...(r[4] as Record<string, unknown>) } : null;
      this.detach(id);
      const p = first ? num(r[1]) : parent;
      // never its own child: a copy of the page would not end
      if (p === id) continue;
      this.nodes.set(id, { p, k, g: k === 3 ? str(r[3]) : str(r[3]).toLowerCase(), a, c: [] });
      const up = this.nodes.get(p);
      if (up) {
        const i = !first && before ? this.at(up.c, before) : -1;
        if (i >= 0) up.c.splice(i, 0, id);
        else up.c.push(id);
        if (k === 3 && up.g === "style" && up.k !== 3) this.hear(str(r[3]));
      }
      if (a) {
        if (typeof a[":css"] === "string" && typeof a[":csskey"] === "string") {
          this.sheets.set(a[":csskey"], { css: a[":css"], base: str(a[":cssbase"]) });
          this.hear(a[":css"]);
        }
        if (Array.isArray(a[":rules"])) for (const x of a[":rules"]) this.hear(str(x));
      }
      if (!first) first = id;
    }
    return first;
  }
  /** Where `id` is in a list of children. An engine reads about 16 of them in the time of one step. */
  at(list: number[], id: number): number {
    this.work += 1 + list.length / 16;
    return this.work > MAX_CLIP_WORK ? -1 : list.indexOf(id);
  }
  detach(id: number): void {
    const n = this.nodes.get(id);
    const up = n && this.nodes.get(n.p);
    if (!up) return;
    const i = this.at(up.c, id);
    if (i >= 0) up.c.splice(i, 1);
  }
  apply(e: unknown[]): void {
    switch (e[0]) {
      case "S": {
        const m = (e[2] && typeof e[2] === "object" ? e[2] : {}) as Record<string, unknown>;
        this.nodes = new Map();
        this.scroll = new Map();
        this.url = /^https?:\/\//.test(str(m.url)) ? str(m.url) : "";
        if (num(m.w) > 0 && num(m.h) > 0) [this.w, this.h] = [num(m.w), num(m.h)];
        if (m.dev === "mobile" || m.dev === "tablet" || m.dev === "desktop") this.dev = m.dev;
        this.root = this.take(e[3], 0, 0);
        if (Array.isArray(e[4])) this.scroll.set(0, [num(e[4][0]), num(e[4][1])]);
        return;
      }
      case "M":
        for (const op of (Array.isArray(e[2]) ? e[2] : []) as unknown[][]) if (Array.isArray(op)) this.change(op);
        return;
      case "P":
      case "C":
        this.px = [num(e[2]), num(e[3])];
        return;
      case "W":
        this.scroll.set(num(e[2]), [num(e[3]), num(e[4])]);
        return;
      case "V":
        if (num(e[2]) > 0 && num(e[3]) > 0) [this.w, this.h] = [num(e[2]), num(e[3])];
        return;
      case "I": {
        const n = this.nodes.get(num(e[2]));
        if (n?.a) n.a[typeof e[3] === "boolean" ? ":checked" : typeof e[3] === "number" ? ":sel" : ":value"] = e[3];
        return;
      }
      case "Ri":
      case "Rd": {
        const n = this.nodes.get(num(e[2]));
        if (!n) return;
        (n.s ??= []).push(e);
        if (e[0] === "Ri") this.hear(str(e[4]));
        return;
      }
    }
  }
  private change(op: unknown[]): void {
    const id = num(op[1]);
    if (op[0] === "-") this.detach(id);
    else if (op[0] === "+") {
      if (this.nodes.has(id)) this.take(op[3], id, num(op[2]));
    } else {
      const n = this.nodes.get(id);
      if (!n) return;
      if (op[0] === "a" && n.a) {
        if (op[3] === null) delete n.a[str(op[2])];
        else n.a[str(op[2])] = op[3];
      } else if (op[0] === "t" && n.k === 3) {
        n.g = str(op[2]);
        const up = this.nodes.get(n.p);
        if (up?.g === "style") {
          // new text: the browser reads the sheet again, without the rules that were added to it
          delete up.s;
          this.hear(n.g);
        }
      }
    }
  }
}

export class ClipBuilder {
  private page = new Page();
  private ev: unknown[][] = [];
  /** ids in the clip */
  private out = new Set<number>();
  /** stylesheets the clip already holds as text */
  private sent = new Set<string>();
  private moments: ClipMoment[] = [];
  private started = false;
  private chars = 0;
  private last = 0;
  private size = { w: 0, h: 0, dev: "desktop" };
  /** more than a clip may hold */
  tooBig = false;

  constructor(
    readonly from: number,
    readonly to: number,
    readonly o: ClipOptions,
  ) {}

  /** Take a chunk's events, in order. True when the clip is complete: the rest of the recording is not needed. */
  add(events: readonly unknown[][]): boolean {
    for (const e of events) {
      if (!Array.isArray(e) || typeof e[1] !== "number") continue;
      if (this.page.work > MAX_CLIP_WORK) this.tooBig = true;
      if (e[1] > this.to || this.tooBig) {
        this.start();
        return true;
      }
      if (e[1] >= this.from) this.start();
      this.last = Math.max(this.last, e[1]);
      if (this.started) this.event(e);
      else this.page.apply(e);
    }
    return false;
  }

  /** The clip; null when the recording has no page at that moment. */
  clip(): Clip | null {
    this.start();
    if (!this.ev.some((e) => e[0] === "S") || this.tooBig) return null;
    return {
      schema: CLIP_SCHEMA,
      ms: Math.max(0, Math.min(this.to, this.last) - this.from),
      ...this.size,
      images: this.o.images,
      moments: this.moments,
      ev: this.ev,
    };
  }

  private push(e: unknown[]): void {
    this.chars += e[0] === "S" || e[0] === "M" || e[0] === "Ri" ? JSON.stringify(e).length : 24;
    if (this.chars > MAX_CLIP_CHARS || this.page.work > MAX_CLIP_WORK) this.tooBig = true;
    else this.ev.push(e);
  }

  /** The page as it is at the clip's first moment. */
  private start(): void {
    if (this.started || this.tooBig) return;
    this.started = true;
    const p = this.page;
    this.size = { w: p.w, h: p.h, dev: p.dev };
    if (!p.root) return;
    this.copy(0);
    if (p.px) this.push(["P", 0, ...p.px]);
  }

  private copy(t: number): void {
    const p = this.page;
    this.out = new Set();
    const recs: unknown[][] = [];
    const rules: unknown[][] = [];
    // parents first, children in order; no recursion, a page can be deep
    const stack = [p.root];
    while (stack.length && p.work++ <= MAX_CLIP_WORK) {
      const id = stack.pop()!;
      const n = p.nodes.get(id);
      if (!n) continue;
      const r = this.record(id, n, recs.length === 0);
      if (!r) continue;
      recs.push(r);
      for (const e of n.s ?? []) rules.push(e);
      for (let i = n.c.length - 1; i >= 0; i--) stack.push(n.c[i]!);
    }
    const at = p.scroll.get(0) ?? [0, 0];
    this.push(["S", t, { w: p.w, h: p.h, dev: p.dev }, recs, at]);
    for (const e of rules) if (this.out.has(num(e[2]))) this.rule(e, t);
    for (const [id, [x, y]] of p.scroll) if (id && this.out.has(id)) this.push(["W", t, id, x, y]);
  }

  private event(e: unknown[]): void {
    const p = this.page;
    const t = Math.max(0, num(e[1]) - this.from);
    if (e[0] === "M") {
      const ops: unknown[][] = [];
      for (const op of (Array.isArray(e[2]) ? e[2] : []) as unknown[][]) {
        if (!Array.isArray(op)) continue;
        p.apply(["M", e[1], [op]]);
        const x = this.op(op);
        if (x) ops.push(x);
      }
      if (ops.length) this.push(["M", t, ops]);
      return;
    }
    p.apply(e);
    switch (e[0]) {
      case "S":
        // a fresh copy of the page the clip already shows (the recorder's COPY_AFTER, the same node ids): not shown again
        if (!p.root || ((e[2] as { again?: unknown } | null)?.again && this.out.has(p.root))) return;
        this.copy(t);
        if (!this.size.w) this.size = { w: p.w, h: p.h, dev: p.dev };
        return;
      case "P":
      case "C":
        this.push([e[0], t, num(e[2]), num(e[3])]);
        return;
      case "W":
        if (!num(e[2]) || this.out.has(num(e[2]))) this.push(["W", t, num(e[2]), num(e[3]), num(e[4])]);
        return;
      case "V":
        this.push(["V", t, num(e[2]), num(e[3])]);
        return;
      case "I":
        if (this.out.has(num(e[2]))) this.push(["I", t, num(e[2]), typeof e[3] === "boolean" || typeof e[3] === "number" ? e[3] : dotted(str(e[3]))]);
        return;
      case "Ri":
      case "Rd":
        if (this.out.has(num(e[2]))) this.rule(e, t);
        return;
      case "F": {
        const w = (e[3] && typeof e[3] === "object" ? e[3] : {}) as Record<string, unknown>;
        const k = e[2] === "rage" || e[2] === "error" || e[2] === "finding" ? e[2] : null;
        // what GenClass judged expected is no problem to show
        if (!k || (k === "finding" && w.d === "expected")) return;
        this.moments.push({ t, k, ...(k === "finding" && word(w.d) ? { d: word(w.d) } : {}), ...(w.p === "1" ? { p: 1 as const } : {}) });
        this.push(["F", t, k]);
        return;
      }
      case "G": {
        const w = (e[2] && typeof e[2] === "object" ? e[2] : {}) as Record<string, unknown>;
        if (!word(w.a)) return;
        this.moments.push({ t, k: "fix", a: word(w.a), ...(word(w.d) ? { d: word(w.d) } : {}) });
        this.push(["G", t]);
        return;
      }
    }
  }

  private op(op: unknown[]): unknown[] | null {
    const p = this.page;
    const id = num(op[1]);
    if (op[0] === "-") return this.out.has(id) ? ["-", id] : null;
    const n = p.nodes.get(id);
    if (!n || !this.out.has(id)) return null;
    if (op[0] === "+") {
      const recs: unknown[][] = [];
      for (const r of (Array.isArray(op[3]) ? op[3] : []) as unknown[][]) {
        const m = Array.isArray(r) ? p.nodes.get(num(r[0])) : undefined;
        // a node whose parent is left out is left out too
        const x = m && this.out.has(m.p) ? this.record(num(r[0]), m, false) : null;
        if (x) recs.push(x);
        // the first one leads the rest: left out, nothing of it is in the clip
        if (!recs.length) return null;
      }
      if (!recs.length) return null;
      // before the next one that is in the clip (the one it stood before can be left out of it)
      const first = num(recs[0]![0]);
      let next: number | null = null;
      for (let i = p.at(n.c, first) + 1; i > 0 && i < n.c.length && next === null; i++, p.work++) if (this.out.has(n.c[i]!)) next = n.c[i]!;
      return ["+", id, next, recs];
    }
    if (op[0] === "t") return n.k === 3 ? ["t", id, this.text(n)] : null;
    if (op[0] !== "a" || !n.a) return null;
    const k = str(op[2]);
    if (op[3] === null) return this.attribute(n, k, "") === null && k !== "style" ? null : ["a", id, k, null];
    const v = this.attribute(n, k, str(op[3]));
    return v === null ? null : ["a", id, k, v];
  }

  private rule(e: unknown[], t: number): void {
    if (e[0] === "Rd") this.push(["Rd", t, num(e[2]), num(e[3])]);
    else this.push(["Ri", t, num(e[2]), num(e[3]), clipCss(str(e[4]), this.page.url, this.o)]);
  }

  /** One node for the clip; null for one that is not in it. Its parent is in the clip already. */
  private record(id: number, n: Node, root: boolean): unknown[] | null {
    if (n.k === 3) {
      if (!this.out.has(n.p)) return null;
      this.out.add(id);
      return [id, n.p, 3, this.text(n)];
    }
    if (NEVER.test(n.g) || (!root && !this.out.has(n.p))) return null;
    const a = n.a ?? {};
    const out: Record<string, unknown> = {};
    if (n.g === "link") {
      if (!/(^|\s)stylesheet(\s|$)/i.test(str(a.rel))) return null;
      const key = str(a[":csskey"]) || str(a[":cssref"]);
      const sheet = key ? this.page.sheets.get(key) : undefined;
      out.rel = "stylesheet";
      if (typeof a.media === "string") out.media = a.media.slice(0, 200);
      if (sheet) {
        if (this.sent.has(key)) out[":cssref"] = key;
        else {
          this.sent.add(key);
          out[":css"] = clipCss(sheet.css, sheet.base || absolute(str(a.href), this.page.url) || this.page.url, this.o);
          out[":csskey"] = key;
        }
      } else {
        // not read by the recorder: only from its own address, which says whose it is
        const at = this.o.images && !("disabled" in a) ? absolute(str(a.href), this.page.url) : null;
        if (!at) return null;
        out.href = at;
      }
      this.out.add(id);
      return [id, n.p, 1, "link", out];
    }
    this.out.add(id);
    for (const k in a) {
      if (k.startsWith(":")) continue;
      const v = this.attribute(n, k, str(a[k]));
      if (v !== null) out[k] = v;
    }
    if (n.g === "img" && !("src" in out)) out.src = NO_IMAGE;
    if (n.g === "input" || n.g === "textarea") {
      if (typeof a[":checked"] === "boolean") out[":checked"] = a[":checked"];
      if (":value" in a) out[":value"] = BUTTON_TYPE.test(str(a.type)) ? this.written(str(a[":value"]), this.o.words === "buttons") : dotted(str(a[":value"]));
    }
    if (typeof a[":sel"] === "number") out[":sel"] = a[":sel"];
    if (a[":frame"]) out[":frame"] = 1;
    if (a[":canvas"]) out[":canvas"] = 1;
    if (Array.isArray(a[":block"])) out[":block"] = [num(a[":block"][0]), num(a[":block"][1])];
    if (Array.isArray(a[":rules"])) out[":rules"] = a[":rules"].map((x) => clipCss(str(x), this.page.url, this.o));
    return [id, root ? 0 : n.p, n.k, n.g, out];
  }

  /** An attribute's value for the clip; null: not in it. */
  private attribute(n: Node, name: string, v: string): string | null {
    const k = name.toLowerCase();
    const css = (): string => clipCss(v, this.page.url, this.o);
    if (k === "style") return css();
    if (k === "id") return this.page.asked.has("#" + v) || (n.k === 2 && /^[\w:.-]{1,80}$/.test(v)) ? v : null;
    if (k.startsWith("data-")) return !k.startsWith("data-genclass") && this.page.asked.has("[" + name) && STATE_WORD.test(v) ? v : null;
    if (ARIA_KEEP.test(k)) return STATE_WORD.test(v) ? v : null;
    if (n.k === 2) {
      if (k === "href" || k === "xlink:href") return v.startsWith("#") ? v : n.g === "a" ? null : this.o.images ? absolute(v, this.page.url) : null;
      return SVG_KEEP.test(k) ? (/url\(/i.test(v) ? css() : v) : null;
    }
    if (HTML_KEEP.test(k)) return v;
    if (n.g === "a" && k === "href") return "#";
    if (n.g === "img" && k === "src") return this.o.images ? (absolute(v, this.page.url) ?? NO_IMAGE) : NO_IMAGE;
    if (n.g === "img" && k === "srcset" && this.o.images) return srcset(v, this.page.url);
    if (n.g === "img" && k === "sizes" && this.o.images) return v;
    if (n.g === "video" && k === "poster") return this.o.images ? absolute(v, this.page.url) : null;
    if (k === "placeholder") return this.written(v, false);
    if (k === "value") return n.g === "input" ? (BUTTON_TYPE.test(str(n.a?.type)) ? this.written(v, this.o.words === "buttons") : dotted(v)) : /^(?:li|progress|meter)$/.test(n.g) && /^[\d.]{1,12}$/.test(v) ? v : null;
    return null;
  }

  private written(v: string, button: boolean): string {
    return this.o.words === "all" || button ? v : dotted(v);
  }
  private text(n: Node): string {
    let up = this.page.nodes.get(n.p);
    if (up?.k === 1 && up.g === "style") return clipCss(n.g, this.page.url, this.o);
    if (up?.g === "textarea") return dotted(n.g);
    // in an editor, or too deep to tell: dots
    let depth = 0;
    for (let q = up; q; q = this.page.nodes.get(q.p), this.page.work += 10) if (isEditor(q) || ++depth > MAX_DEPTH) return dotted(n.g);
    if (this.o.words === "all") return n.g;
    if (up?.g === "option") return dotted(n.g);
    if (ICON.test(str(up?.a?.class))) return "";
    if (this.o.words === "buttons")
      for (let i = 0; up && i < 12; i++, up = this.page.nodes.get(up.p)) if (BUTTON.test(up.g) || BUTTON_ROLE.test(str(up.a?.role))) return n.g;
    return dotted(n.g);
  }
}

/** A name of the runtime's (a diagnosis, an action): a short key, or nothing. */
const word = (v: unknown): string | undefined => (typeof v === "string" && /^[a-z][a-z_-]{0,31}$/.test(v) ? v : undefined);

const srcset = (v: string, base: string): string | null => {
  if (/data:/i.test(v)) return null;
  const parts = v.split(",").flatMap((p) => {
    const [u, size] = p.trim().split(/\s+/);
    const at = u ? absolute(u, base) : null;
    return at ? [size ? `${at} ${size}` : at] : [];
  });
  return parts.length ? parts.join(", ") : null;
};

/** A clip's window around a moment: 8 s before it to 7 s after, inside the recording, at most MAX_CLIP_MS. */
export function clipWindow(at: number, ms: number, from?: number | null, to?: number | null): { from: number; to: number } {
  const end = Math.max(MIN_CLIP_MS, ms);
  const a = Math.max(0, Math.min(from ?? at - 8_000, end - MIN_CLIP_MS));
  const b = Math.min(end, Math.max(a + MIN_CLIP_MS, Math.min(to ?? Math.max(at, a) + 7_000, a + MAX_CLIP_MS)));
  return { from: Math.round(a), to: Math.round(b) };
}
