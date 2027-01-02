// Live Watch and recordings: the lazy chunk (docs/runtime/LIVE-WATCH.md). Loaded by src/watch/start.ts only when the
// app turned it on and telemetry runs with the app's token (or a custom endpoint). It records what the visitor's
// screen shows, as structure, not video: a copy of the page (the DOM, in idle slices), then its changes, the pointer,
// clicks, scrolling, typing (masked), the window size and page changes, and sends them in compressed chunks to the
// collector's /v1/watch, where the app's dashboard plays them (Recordings) or streams them while someone watches
// (Live Watch).
//
// Invariants:
// - Read-only on the page and the runtime (AGENTS.md rules 1 to 3): passive listeners, no preventDefault, no DOM
//   writes, node ids in a WeakMap (never an attribute), in every mode. The one patch, CSSStyleSheet insertRule and
//   deleteRule (CSS-in-JS writes rules there, not into the DOM), calls the original with the same arguments first and
//   returns its result or throws its error unchanged; it is removed on stop. It never calls rt.user, rt.emit or rt.op;
//   nothing it records reaches the event log, a situation, a fact, the gate or the model.
// - Privacy (TELEMETRY.md "Live Watch"): never a script, an inline handler, a javascript: URL, a hidden input's value,
//   a password, card or one-time-code field (isSensitiveField: not even the length), data-genclass-unmask or not. What
//   stands in one is not remembered either, so a copy of it elsewhere on the page is the page's text.
//   Typed text is dots of the same length (at most 24) unless the field or an ancestor has data-genclass-unmask: a
//   field's value, all text in an editor (EDITOR: contenteditable, role=textbox, designMode, a code editor's drawn
//   lines), the attributes in an editor that hold text, and what the app shows again of a text typed on this page
//   (typedTexts: hashes of it, kept in memory only): a typed line, or 12 letters and digits in a row of one, in texts,
//   attributes, errors and addresses. What was typed is taken in before a batch of changes, or the first copy, is
//   recorded, so it does not matter which of the two the app draws first.
//   One typed word or a short piece inside a longer text, other capitals, and what is shown after the next page load
//   are page text (data-genclass-mask hides it).
//   Text under data-genclass-mask (or every text with maskText) is dots, and so is what attributes there hold;
//   data-genclass-block keeps only the box; e-mail addresses and runs of 9 or more digits in any text, a phone
//   number's bracketed area code included, are dots.
// - Addresses: a link or a form keeps where it leads, without query and fragment (cleanLink); what the replay loads (an
//   image, a sheet, a url() in CSS) keeps its query without the parameters that look secret (cleanSource); parts of a
//   path that look like a token, in links and in the page's own address, become HIDDEN. <meta>: only what a replay
//   needs (META). Other attributes: the names and states styles select on stay; a token, a secret's name, a long text
//   and JSON are dots (attrValue). What looksSecret does not know is sent: these are best efforts, not a promise.
// - Nothing here throws into the page. One odd node (a property the page replaced, a form with a field named like a
//   method) is hidden or left out and the recording goes on (recordOf, attrOf, learn); an error nobody expected in
//   copying the page or sending a chunk ends the recording with the reason "error".
// - Cost: the copy of the page runs in idle slices of SLICE_MS on the injected Clock (rule 5), so it never makes a long
//   task of its own; a page over MAX_NODES nodes is not recorded. Mutation batches over MAX_BATCH_NODES nodes start a
//   new sliced copy instead of serialising in the observer callback. Pointer moves are sampled every MOVE_MS, scrolls
//   every SCROLL_MS. Chunks go every FLUSH_MS (LIVE_FLUSH_MS while someone watches, which the collector's reply says),
//   gzip-compressed by the browser (CompressionStream), with the page's own fetch captured at load (never observed).
//   A recording stops after MAX_RECORDING_MS or MAX_BYTES, after 3 failed sends in a row, or when the collector says
//   the app's plan records no more (`rec: false`).
// - A recording is one tab's visit: sessionStorage keeps its id and next chunk number for IDLE_MS, so the pages of a
//   multi-page site are one recording (each page load starts with a new copy). Written with rt.selfStorage set.
// - Paint timings (LIVE-WATCH.md section 10; the owner, 2026-12-02): the first and the largest contentful paint of
//   every page load, and of every page change inside the app where the browser measures those (soft navigations), as
//   the browser's own PerformanceObserver entries give them: numbers, the element's tag and a short name from its
//   markup, an image's address without its query. Entries are read, never performance.now (rule 5); a page that was
//   in a background tab before it painted reports none. A click also says where in its element it landed (two
//   numbers from one getBoundingClientRect).
// - One file with no static imports: the script tag loads it by URL (src/cdn/global.ts).

import type { RuntimeImpl } from "../runtime.js";
import type { RtEvent } from "../types.js";

/** The chunk format (LIVE-WATCH.md section 3). */
export const WATCH_SCHEMA = "genclass-watch/1";
export const FLUSH_MS = 10_000;
export const LIVE_FLUSH_MS = 1_000;
export const MOVE_MS = 50;
export const SCROLL_MS = 100;
export const RESIZE_MS = 200;
export const SLICE_MS = 8;
export const MAX_NODES = 25_000;
export const MAX_BATCH_NODES = 3_000;
export const MAX_RECORDING_MS = 60 * 60_000;
export const IDLE_MS = 30 * 60_000;
export const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT = 4_000;
export const MAX_ATTR = 4_000;
export const MAX_DATA_URL = 32_000;
export const MAX_CSS = 256 * 1024;
/** A linked stylesheet's text sent whole, at most; a bigger one is played from its address. */
export const MAX_SHEET = 400 * 1024;
/** Linked stylesheets' text in one copy of the page, at most; past it the rest are played from their address. */
export const MAX_SHEETS = 1536 * 1024;
/** Stylesheet keys a recording remembers across its pages. */
export const MAX_SHEET_KEYS = 40;

/** A stylesheet's key: its address, its length and an FNV-1a hash of its text (the same sheet on two pages is sent once). */
export function sheetKey(href: string, css: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < css.length; i++) {
    h ^= css.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = 0x811c9dc5;
  for (let i = 0; i < href.length; i++) {
    a ^= href.charCodeAt(i);
    a = Math.imul(a, 0x01000193);
  }
  return (a >>> 0).toString(36) + "." + css.length.toString(36) + "." + (h >>> 0).toString(36);
}
/** Buffered events that send a chunk before the timer. */
export const MAX_EVENTS = 400;
/**
 * A fresh copy of the page now and then, marked `again: 1` in its meta: once COPY_AFTER chunks have gone since the
 * last copy and COPY_EVERY_MS has passed, while the page is in sight and the recording has room (COPY_ROOM of
 * MAX_BYTES, so copies never end a recording early). Live Watch joining a visit reads its last chunks and starts from
 * the latest copy among them; a visitor long on one page had none there and was replayed from the start (2026-12-01).
 * Node ids stay the same, so the dashboard skips such a copy while playing forward and uses it to seek and to join.
 */
export const COPY_AFTER = 24;
export const COPY_EVERY_MS = 4 * 60_000;
export const COPY_ROOM = 0.75;
/** A pagehide chunk goes by sendBeacon, which refuses more than 64 KiB. */
export const BEACON_MAX = 60_000;
export const STORE_KEY = "genclass.watch.";
export const RAGE_CLICKS = 3;
export const RAGE_MS = 1000;
export const RAGE_PX = 40;
export const MASK = "\u2022";
/** Paint timings are sent this long after the last new one (and when the tab is hidden or the page goes). */
export const VITALS_MS = 1_000;
/** Page changes inside the app whose paint timings one page load keeps. */
export const MAX_SOFT = 50;
/** Said once per page when recording starts (TELEMETRY.md "Live Watch"; AGENTS.md rule 8: disclosed). */
export const WATCH_NOTICE =
  "[GenClass] Live Watch is on (this app turned it on): this page is recorded for the app's dashboard (its layout and text, the pointer, clicks and scrolling; typed text, passwords and card fields never). Opt out: ?genclass=no-telemetry.";

const SVG_NS = "http://www.w3.org/2000/svg";
/** Elements never recorded (their subtree neither). */
const SKIP = new Set(["script", "noscript", "template", "object", "embed", "applet", "portal"]);
/** Attributes never recorded (besides on*). */
const DROP_ATTR = new Set(["nonce", "integrity", "crossorigin", "srcdoc", "ping", "autofocus"]);
/** Inline handlers, and the same thing as frameworks write it in the markup (Alpine, Vue, htmx). */
const HANDLER = /^(?:on|@|x-on|v-on|hx-on)/;
/** Attributes the replay loads a file from, and those that only say where a link or a form leads. */
const LOADS = new Set(["src", "poster", "background", "href", "xlink:href"]);
const LEADS = new Set(["action", "formaction", "cite", "longdesc"]);
/** The <meta> elements a replay needs; every other one's content stays in the page (a CSRF token, an account's id). */
const META = /^(?:viewport|color-scheme|supported-color-schemes|theme-color)$/i;
/** Attributes that hold words: masked like text. */
const WORDS = /^(?:title|alt|placeholder|label|summary|aria-(?:label|description|placeholder|valuetext|roledescription|braille.*))$/;
/** Names that styles and other attributes refer to, and what lays an element out: recorded as they are. */
const PLAIN = /^(?:class|id|for|name|role|type|rel|sizes|media|headers|form|list|part|exportparts|slot|coords|width|height|(?:col|row)span|aria-.*)$/;
/** Of these, the ones that hold a name or refer to one: in an editor they are made of what is typed (a heading's id). */
const REFS = /^(?:id|for|name|headers|form|list|aria-(?:activedescendant|controls|describedby|details|errormessage|flowto|labelledby|owns))$/;
/** An element's name for tests and heatmaps (elementName): long ones are names too. */
const NAME = /^data-(?:testid|test-id|genclass-name)$/;
/** A data-* value with spaces longer than this is a text, not a state or a name. */
const MAX_WORD = 32;
/** Names of attributes whose short value is a state that styles select on (data-state="open", data-list="bullet"). */
const STATE = /(?:^|-)(?:state|status|type|kind|list|align|side|orientation|placement|theme|mode|variant|size|color|level|indent|depth|node|lang|language|direction)$/;
/**
 * Where typed text is on the page as text: an editing host, a text box by role, a one-time-code field drawn as boxes
 * (input-otp), and code editors and terminals, which draw what is typed next to a hidden field of their own.
 */
const EDITOR =
  '[contenteditable]:not([contenteditable="false"]),[role~="textbox"],[role~="searchbox"],[data-input-otp-container],.monaco-editor,.CodeMirror,.ace_editor,.xterm';
/** Inputs whose value is a choice or the page's own, not a text someone typed. */
const NOT_TYPED = /^(?:checkbox|radio|range|color|file|button|submit|reset|image|hidden)$/;
const UNMASK = "[data-genclass-unmask]";
const MASKED = "[data-genclass-mask]";
/**
 * Typed text remembered on this page (typedTexts), to know it when the app shows it again: every run of RUN letters and
 * digits in it, and the lines shorter than that. Of a longer text MAX_READ characters are read at once, around the
 * place that changed; past MAX_RUNS or MAX_LINES the oldest go. A line that a key press made longer is forgotten about
 * MAX_PASSED key presses later, unless the app showed it: a preview may lag behind its field, and `Home` is a word of the page's.
 */
const RUN = 12;
const MAX_READ = 100_000;
const MAX_RUNS = 150_000;
const MAX_LINES = 20_000;
const MAX_PASSED = 200;
/**
 * A line of the page's text is read SPAN text nodes at a time (SPAN_TEXT characters), with AROUND nodes on each side
 * for the typed text that begins or ends there; an editor's line LINE nodes each way. So a very long line (highlighted
 * code) costs what its length is, once, whatever a slice has room for.
 */
const SPAN = 200;
const SPAN_TEXT = 64_000;
const AROUND = 60;
const LINE = 1_000;
/** So many letters between two typed runs, or between one and the end of its line, go with them (a preview drawn before the editor). */
const SLIP = 2;
/** Elements that stand in a line of text. */
const INLINE = /^(?:a|abbr|b|bdi|bdo|big|cite|code|data|del|dfn|em|font|i|img|ins|kbd|label|mark|q|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr)$/;
const KEEP_LINK = /(^|\s)(stylesheet|icon|shortcut|apple-touch-icon)(\s|$)/i;
/** An address's name part is at most 64 characters; the limit keeps a long unbroken text (base64) from being read again from every character. */
const EMAIL = /[A-Z0-9._%+-]{1,64}@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi;
const DIGITS = /\d(?:[ .-]?\d){8,}/g;
/**
 * A phone number with its area code in brackets, which breaks the run DIGITS reads: `(416) 555-1234`,
 * `+1 (416) 555-1234`, `+44 (0)20 7946 0958`. Groups: the plus, the area code, the rest. The digits and what may stand
 * between them share no character and every repeat but the last is limited, so a pass is linear in the text.
 */
const PHONE = /(\+?)(?:\d{1,3}[ \u00a0.-]?)?\((\d{1,5})\)[ \u00a0.-]{0,3}(\d(?:[ \u00a0.-]?\d){4,})/g;
/** What follows a count or a year in brackets and is no phone number: a price or an amount, or a date with its year. */
const NOT_PHONE =
  /^\d+\.\d{1,2}$|^\d{1,3}(?:[ \u00a0.]\d{3})+(?:\.\d{1,2})?$|^(?:19|20)\d\d([.-])\d\d?\1\d\d?(?!\d)|^\d\d?([.-])\d\d?\2(?:19|20)\d\d(?!\d)/;
/** Text that can hold a number to mask: three digits in a row, two pairs (`01 23 45 67 89`) or a bracketed one. */
const MAYBE_LONG = /\d{3}|\d\d[ .-]\d\d|\(\d/;

/** One recorded event: an array whose first item is its type (LIVE-WATCH.md section 3). */
export type WatchEvent = unknown[];
/** A node record: [id, parent id (0: the document), kind (1 element, 2 SVG element, 3 text), tag or text, attributes]. */
export type NodeRecord = [number, number, 1 | 2, string, Record<string, unknown>] | [number, number, 3, string];

/** What the stub hands over (it holds the runtime's own helpers, so this file imports none). */
export interface WatchContext {
  token: string | undefined;
  /** The collector's recording endpoint (src/watch/start.ts watchEndpoint). */
  endpoint: string;
  /** Telemetry's id-normalised route of a path (no query, ids as :id). */
  route(path?: string): string | undefined;
  /** dom-user's isSensitiveField: passwords, card and one-time-code fields, secret names. */
  sensitive(el: Element | null): boolean;
  maskText: boolean;
  /** Share of new recordings kept, 0 to 1. */
  sample: number;
  /** Record crawlers and automated browsers too (InitOptions.watch `automation`). */
  automation?: boolean;
  senders: { fetch?: typeof fetch; beacon?: (url: string, data?: BodyInit | null) => boolean };
  /** The recording ended for good on this page (the reason is runtime.watch.reason). */
  done(reason: string): void;
}

export interface WatchController {
  /** The recording's id, or null before it started (or when it will not). */
  readonly id: string | null;
  /** Milliseconds into the recording now (0 before it started): the monitor's errors say where they happened in it. */
  at?(): number;
  /** Stop recording. `forget`: also remove the tab's recording entry (the visitor withdrew consent). */
  stop(forget: boolean): void;
}

/** What the stub (src/watch/start.ts) calls: the telemetry client, InitOptions.watch and the runtime's own helpers. */
export interface WatchChunk {
  startWatch(
    rt: RuntimeImpl,
    t: { token?: string; endpoint: string; route(p?: string): string | undefined },
    on: unknown,
    sensitive: (el: Element | null) => boolean,
    senders: WatchContext["senders"],
    done: (reason: string) => void,
  ): WatchController;
}

/** The collector's recording endpoint next to the telemetry endpoint: `.../v1/events` becomes `.../v1/watch`. */
export const watchEndpoint = (events: string): string => (/\/v1\/events\/?$/.test(events) ? events.replace(/\/v1\/events\/?$/, "/v1/watch") : `${events.replace(/\/+$/, "")}/watch`);

interface G {
  document?: Document;
  location?: Location;
  navigator?: Navigator & { userAgentData?: { mobile?: boolean } };
  performance?: { timeOrigin?: number; getEntriesByType?: (type: string) => PerfEntry[]; getEntriesByName?: (name: string, type?: string) => PerfEntry[] };
  PerformanceObserver?: (new (fn: (list: { getEntries(): PerfEntry[] }) => void) => { observe(o: Record<string, unknown>): void; disconnect(): void }) & { supportedEntryTypes?: readonly string[] };
  sessionStorage?: Storage;
  crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array };
  MutationObserver?: typeof MutationObserver;
  CompressionStream?: new (f: "gzip") => TransformStream<Uint8Array, Uint8Array>;
  CSSStyleSheet?: { prototype: CSSStyleSheet };
  Blob?: typeof Blob;
  Response?: typeof Response;
  TextEncoder?: typeof TextEncoder;
  innerWidth?: number;
  innerHeight?: number;
  scrollX?: number;
  scrollY?: number;
  devicePixelRatio?: number;
  requestIdleCallback?: (cb: (d: { timeRemaining(): number }) => void, o?: { timeout: number }) => unknown;
  addEventListener(type: string, fn: (e: Event) => void, o?: AddEventListenerOptions): void;
  removeEventListener(type: string, fn: (e: Event) => void, o?: AddEventListenerOptions): void;
}

/** A performance entry as the browser hands it over: only what is read here. */
interface PerfEntry {
  name?: string;
  entryType?: string;
  startTime: number;
  duration?: number;
  renderTime?: number;
  loadTime?: number;
  paintTime?: number;
  presentationTime?: number;
  size?: number;
  url?: string;
  element?: Element | null;
  responseStart?: number;
  requestStart?: number;
  responseEnd?: number;
  activationStart?: number;
  type?: string;
  interactionId?: unknown;
  navigationId?: unknown;
  largestContentfulPaint?: PerfEntry | null;
  getLargestInteractionContentfulPaint?: () => PerfEntry | null;
}

/** One page view's paint timings: a page load (v 0) or a page change inside the app (v 1, 2, ...). */
interface View {
  v: number;
  r: string;
  fcp: number | null;
  lcp: number | null;
  /** the largest paint's element, while it is in the page */
  el: Element | null;
  tag: string;
  key: string;
  url: string;
  /** the image's whole address: only to find its own timing entry, never sent */
  raw: string;
  size: number;
  /** a page change: when it began on the page's own timeline, and the browser's ids for it */
  start: number;
  iid?: unknown;
  nav?: unknown;
  /** what was last sent, so nothing is sent twice */
  sent: string;
}

/**
 * A short name for an element from its markup: a name the app gave it (data-genclass-name, data-testid), its tag and
 * id, or its tag and up to two class names; ids and classes that look generated are left out. At most 120 characters.
 */
export function elementName(el: Element): string {
  const tag = (el.localName || "").toLowerCase();
  const esc = (v: string): string => v.replace(/["\\]/g, "").slice(0, 60);
  const name = el.getAttribute("data-genclass-name");
  if (name) return `[data-genclass-name="${esc(name)}"]`;
  const tid = el.getAttribute("data-testid") ?? el.getAttribute("data-test-id");
  if (tid) return `[data-testid="${esc(tid)}"]`;
  const gen = /\d{4}|[0-9a-f]{8}|^:|^(css|sc|jsx|svelte|astro)-|__/i;
  const id = el.getAttribute("id") ?? "";
  if (id && id.length <= 40 && /^[A-Za-z][\w-]*$/.test(id) && !gen.test(id)) return `${tag}#${id}`;
  const cls = (el.getAttribute("class") ?? "").split(/\s+/).filter((c) => /^[A-Za-z][\w-]{1,30}$/.test(c) && !gen.test(c) && !/[:\[\/]/.test(c)).slice(0, 2);
  return cap(tag + (cls.length ? "." + cls.join(".") : ""), 120);
}

interface Stored {
  /** recording id ("-": this tab was sampled out) */
  r: string;
  /** wall time the recording started */
  t0: number;
  /** next chunk number */
  s: number;
  /** wall time of the last chunk */
  l: number;
  /** page loads so far */
  n: number;
  /** the route the recording started on */
  u?: string;
  /** clicks and flags so far (the collector's list shows them) */
  c?: number;
  g?: number;
  /** keys of the stylesheets this recording already sent whole (later pages send only the key) */
  k?: string[];
}

/** "desktop", "mobile" or "tablet", from the user agent and touch points (never sent as a string). */
export function deviceOf(nav: (Navigator & { userAgentData?: { mobile?: boolean } }) | undefined): "desktop" | "mobile" | "tablet" {
  const ua = nav?.userAgent ?? "";
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1)) return "tablet";
  if (nav?.userAgentData?.mobile === true || /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) return "mobile";
  if (/Android/i.test(ua)) return "tablet";
  return "desktop";
}

/** Dots for every character that is not white space. */
export const dots = (s: string): string => s.replace(/\S/g, MASK);

/** A PHONE match as recorded: dots, unless it has fewer than 9 digits or reads as a count or year, then an amount or date. */
function maskPhone(m: string, plus: string, area: string, rest: string): string {
  if (m.replace(/\D/g, "").length < 9) return m;
  if (!plus && area[0] !== "0" && (/^(?:19|20)\d\d$/.test(area) || NOT_PHONE.test(rest))) return m;
  return dots(m);
}

/** Text as recorded: e-mail addresses, long digit runs and phone numbers always become dots; everything with `all`. */
export function maskTextValue(s: string, all: boolean): string {
  if (all) return dots(s);
  if (s.indexOf("@") < 0 && !MAYBE_LONG.test(s)) return s;
  return s.replace(EMAIL, dots).replace(PHONE, maskPhone).replace(DIGITS, dots);
}

/** A typed value as recorded: dots of its length (at most 24), or "" for a secret field. */
export function maskTyped(v: string, secret: boolean): string {
  return secret ? "" : MASK.repeat(Math.min(v.length, 24));
}

const cap = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

// ------------------------------------------------------------------ typed text, known when the app shows it again

/** `s` with the places in `marks` (typedTexts `at`) as dots, at most 24 a line; line breaks stay. */
export function blot(s: string, marks: number[]): string {
  let out = "";
  let from = 0;
  for (let i = 0; i < marks.length; i += 2) {
    out += s.slice(from, marks[i]) + s.slice(marks[i], marks[i + 1]).replace(/[^\n\0]+/g, (m) => maskTyped(m, false));
    from = marks[i + 1]!;
  }
  return from ? out + s.slice(from) : s;
}

/** What someone typed on this page: `saw` takes it in, `at` finds it in a text the app shows. */
export interface TypedTexts {
  /** `src` (a field, an editor, a line of one) holds `v` now. Reads what changed since the last time, and a little around it. */
  saw(src: object, v: string): void;
  /**
   * Where typed text stands in `s`: from, to, from, to, ... `how` 0: a typed line that is a line of `s`, one of two words
   * and 8 letters or more anywhere, and any run of RUN letters. 1: also a line of one word, 4 characters or more (an
   * error's text, an address). 2: the runs only.
   */
  at(s: string, how?: 0 | 1 | 2): number[];
  /** True when nothing else is in `s`. */
  all(s: string): boolean;
  /** True once anything was typed. */
  any(): boolean;
}

/**
 * Texts are compared by their letters and digits only, so that a line break, a bullet, a `**` or a curly quote between
 * what was typed and what is shown makes no difference; capitals do. What is kept is numbers: a 53-bit hash of every
 * RUN letters in a row and of every line shorter than that. One pass over a text, whatever it holds.
 */
export function typedTexts(): TypedTexts {
  // the text read last: where each letter stands, two running hashes up to it, and what is in front of it (0 a letter,
  // 1 something else, 2 the start of a line)
  let pos = new Int32Array(1);
  let a = pos;
  let b = pos;
  let edge = new Uint8Array(1);
  let count = 0;
  const pa = [1];
  const pb = [1];
  for (let i = 0; i < RUN; i++) {
    pa.push(Math.imul(pa[i]!, 0x01000193));
    pb.push(Math.imul(pb[i]!, 0x5bd1e995));
  }
  /** One byte for the first 16 bits of every hash kept: most texts of a page are told apart here. */
  const maybe = new Uint8Array(65_536);
  const runs = new Set<number>();
  /** Short lines, and in how many places each was typed or shown. */
  const lines = new Map<number, number>();
  const passed: number[] = [];
  const last = new WeakMap<object, string>();

  const read = (s: string): number => {
    if (s.length >= pos.length) {
      pos = new Int32Array(s.length + 512);
      a = new Int32Array(s.length + 512);
      b = new Int32Array(s.length + 512);
      edge = new Uint8Array(s.length + 512);
    }
    let n = 0;
    let gap = 2;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      // no letter and no digit: ASCII, Latin-1 and general punctuation, spaces of every width
      if (c < 48 || (c > 57 && c < 65) || (c > 90 && c < 97) || (c > 122 && c < 170) || (c > 8191 && c < 8304) || (c > 12287 && c < 12293) || c === 65279) {
        gap = c < 14 && c !== 9 ? 2 : gap || 1;
        continue;
      }
      pos[n] = i;
      edge[n] = gap;
      gap = 0;
      a[n + 1] = Math.imul(a[n]!, 0x01000193) + c;
      b[n + 1] = Math.imul(b[n]!, 0x5bd1e995) + c;
      n++;
    }
    edge[n] = 2;
    return (count = n);
  };
  /** The hash of letters i to j of the text read last, in two parts. */
  const high = (i: number, j: number): number => (a[j]! - Math.imul(a[i]!, pa[j - i]!)) | 0;
  const hash = (i: number, j: number): number => high(i, j) * 2_097_152 + ((b[j]! - Math.imul(b[i]!, pb[j - i]!)) >>> 11);
  const mark = (i: number, j: number): number => {
    maybe[high(i, j) >>> 16] = 1;
    return hash(i, j);
  };
  /** The short lines of the text read last (also several together), and how a longer one begins (a list cuts it). */
  const short = (n: number): Set<number> => {
    const out = new Set<number>();
    for (let i = 0; i < n; i++) {
      if (edge[i] !== 2) continue;
      for (let j = i + 2; j <= n && j - i < RUN; j++) if ((edge[j] === 2 || j - i > 7) && pos[j - 1]! - pos[i]! > 1) out.add(mark(i, j));
    }
    return out;
  };
  const trim = (m: { size: number; delete(k: number): unknown; keys(): Iterable<number> }, max: number): void => {
    if (m.size > max)
      for (const k of m.keys()) {
        m.delete(k);
        if (m.size <= max * 0.7) return;
      }
  };
  /** A short line known, and from now on one the app shows. */
  const known = (i: number, j: number): boolean => {
    if (!maybe[high(i, j) >>> 16]) return false;
    const h = hash(i, j);
    const n = lines.get(h);
    if (!n) return false;
    lines.delete(h);
    lines.set(h, n + 1);
    return true;
  };

  const at = (s: string, how = 0): number[] => {
    const out: number[] = [];
    if (s.length < 3 || !(lines.size + runs.size)) return out;
    const n = read(s);
    for (let j = 2; j <= n; j++) {
      let from = j;
      if (j >= RUN && maybe[high(j - RUN, j) >>> 16] && runs.has(hash(j - RUN, j))) from = j - RUN;
      if (how < 2 && edge[j]) {
        for (let i = j - 1, words = 0; i >= 0 && j - i < RUN; i--) {
          if (!edge[i]) continue;
          words++;
          const line = edge[i] === 2 && edge[j] === 2;
          const size = pos[j - 1]! - pos[i]! + 1;
          if ((line ? size > 2 : how ? size > 3 : words > 1 && j - i > 7) && (known(i, j) || (line && j - i > 4 && known(i, j - 1)))) from = Math.min(from, i);
        }
      }
      if (from === j) continue;
      while (out.length && from - out[out.length - 1]! <= SLIP) {
        out.pop();
        from = Math.min(from, out.pop()!);
      }
      out.push(from, j);
    }
    for (let k = 0; k < out.length; k += 2) {
      let i = out[k]!;
      let j = out[k + 1]!;
      if (j - i >= RUN) {
        for (let x = 1; x <= SLIP && edge[i] !== 2; x++) if (edge[i - x] === 2) i -= x;
        for (let x = 1; x <= SLIP && edge[j] !== 2; x++) if (edge[j + x] === 2) j += x;
      }
      out[k] = pos[i]!;
      out[k + 1] = pos[j - 1]! + 1;
    }
    return out;
  };
  return {
    at,
    any: () => lines.size + runs.size > 0,
    all(s) {
      const m = at(s);
      return m.length === 2 && m[0] === pos[0] && m[1] === pos[count - 1]! + 1;
    },
    saw(src, v) {
      const was = last.get(src) ?? "";
      if (v === was) return;
      last.set(src, v);
      // what is the same before and after the change
      const least = Math.min(v.length, was.length);
      let p = 0;
      while (p < least && v.slice(p, p + 999) === was.slice(p, p + 999)) p += 999;
      while (p < least && v.charCodeAt(p) === was.charCodeAt(p)) p++;
      let q = 0;
      while (q < least - p && v.charCodeAt(v.length - 1 - q) === was.charCodeAt(was.length - 1 - q)) q++;
      // the lines it is in, and the ones next to them: at most 200 characters each way, enough for a run
      const from = Math.max(p - 200, p > 40 ? v.lastIndexOf("\n", p - 41) + 1 : 0);
      const end = Math.min(v.length - q, p + MAX_READ);
      const line = v.indexOf("\n", end + 40);
      const to = Math.min(line < 0 ? v.length : line, end + 200);
      const had = was ? short(read(was.slice(from, Math.max(from, was.length - v.length + to)))) : new Set<number>();
      const n = read(v.slice(from, to));
      const now = short(n);
      for (const h of now) if (!had.has(h) || !lines.has(h)) lines.set(h, (lines.get(h) ?? 0) + 1);
      // the 0 is the key press itself: `passed` moves on with every one
      passed.push(0);
      if (p + q === was.length) for (const h of had) if (!now.has(h)) passed.push(h);
      while (passed.length > MAX_PASSED) {
        const h = passed.shift()!;
        const left = (lines.get(h) ?? 0) - 1;
        if (left > 0) lines.set(h, left);
        else lines.delete(h);
      }
      for (let j = RUN; j <= n; j++) runs.add(mark(j - RUN, j));
      trim(runs, MAX_RUNS);
      trim(lines, MAX_LINES);
    },
  };
}

// ------------------------------------------------------------------ secrets in attributes and addresses
// Every pattern below reads its text once: no repeat can match what stands next to it, so none can go back and forth.

/** What stands in a recording where a secret-looking piece was. */
export const HIDDEN = MASK.repeat(3);
/** Names of attributes and parameters that hold a secret or an e-mail address. */
const SECRET = /token|secret|passw|pwd|signature|session|jwt|credential|csrf|xsrf|hmac|api[-_]?key|access[-_]?key|authorization|e-?mail|^x-(?:amz|goog)-/i;
/** The same for parameters only, as whole words: `sig`, `key`, `Key-Pair-Id`, `auth_code`. */
const SECRET_WORD = /(?:^|[^a-z])(?:sig|sign|key|auth|code|sid|pass|pin|otp|ticket|mail|phone|policy|nonce)(?![a-z])/i;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/** A parameter that is a file's id (`id`, `fileId`, `image_id`) and the ids it may hold: the replay finds the image by it. */
const ID_NAME = /^id$|Id$|_id$/;
const ID_VALUE = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{24})$/i;
/** Path parts whose next part is a one-time link's secret (`/invite/Ab3xY9`, `/verify-email/Ab3xY9`). */
const ONE_TIME = /^(?:[a-z]{1,12}-)?(?:tokens?|invites?|invitations?|reset|verify|verification|confirm|confirmation|magic|activate|activation|unsubscribe)(?:-[a-z]{1,12})?$/i;
/** True when text typed on this page is in a decoded piece of an address or a style: 0 a part of a path, 1 a parameter's value, 2 a CSS string. */
export type IsTyped = (s: string, what: 0 | 1 | 2) => boolean;

/** Percent-escapes read, or the text itself when they are not valid. */
const plain = (s: string): string => {
  if (s.indexOf("%") < 0) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** encodeURIComponent, which throws on half an emoji: HIDDEN then, never the text as it was. */
const encoded = (s: string): string => {
  try {
    return encodeURIComponent(s);
  } catch {
    return HIDDEN;
  }
};

/**
 * True for text that reads as a token, not as words and numbers: a signed token (JWT), or 16 letters and digits and
 * more that change between capitals, small letters and digits all the time, in a piece of 8 or more without a
 * separator. `galaxy-s24-5g-256gb`, a date with its time and a long camelCase name are none. One pass.
 */
export function looksSecret(s: string): boolean {
  if (s.length < 16) return false;
  if (/eyJ[\w.-]{13}/.test(s)) return true;
  let n = 0;
  let turns = 0;
  let digits = 0;
  let piece = 0;
  let mixed = false;
  let longest = 0;
  let last = 0;
  for (let i = 0; i < s.length && i < 500; i++) {
    const c = s.charCodeAt(i);
    const k = c > 47 && c < 58 ? 1 : c > 64 && c < 91 ? 2 : c > 96 && c < 123 ? 3 : 0;
    if (!k) {
      last = piece = 0;
      mixed = false;
      continue;
    }
    n++;
    piece++;
    if (k === 1) digits++;
    // a capital and the small letters after it are one word
    if (last && k !== last && !(last === 2 && k === 3)) {
      turns++;
      mixed = true;
    }
    if (mixed && piece > longest) longest = piece;
    last = k;
  }
  return digits > 0 && digits < n ? n > 15 && longest > 7 && turns * 5 >= n : longest > 23 && turns * 6 >= n;
}

/** Text with its token-looking pieces replaced (`row-<uuid>` keeps `row-`). */
export function hideTokens(s: string): string {
  if (s.length < 16) return s;
  return s.replace(UUID, HIDDEN).replace(/[\w.~+=-]{16,}/g, (m) => (looksSecret(m) ? HIDDEN : m));
}

/** A text without the query of an address in it (`reset.php?token=...`). */
const noQuery = (s: string): string => (s.indexOf("=") < 0 ? s : s.replace(/[?#][^\s?#=]{1,64}=[^\s"')]*/g, ""));
/** `name=value`, `name: value` and `"name":"value"` pairs whose name is a secret's, the value hidden; `AuthError: ...` is no such pair. */
const hidePairs = (s: string): string =>
  s.replace(/([\w.%[\]-]{1,64})(\\?["']?[=:]\s{0,3}\\?["']?(?:(?:bearer|basic)\s)?)([^\s&;,"'<>()]+)/gi, (m, name: string, eq: string) => (secretName(name) && !/(?:Error|Exception)$/.test(name) ? name + eq + HIDDEN : m));

/** An e-mail address, and not a version, a pixel ratio or a file's name (`bootstrap@5.3.0`, `logo@2x.png`, `logo@dark.svg`). */
const hasMail = (s: string): boolean =>
  s.indexOf("@") >= 0 && s.search(EMAIL) >= 0 && !/@v?\d+(?:x|\.\d)|@[\w-]{1,64}\.(?:png|jpe?g|webp|avif|svg|gif|ico|css|m?js|woff2?|ttf|otf|eot)$/i.test(s);
/** The part of an address before its path, without a name and password in it. */
const hostOfUrl = (s: string): string => /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]*/i.exec(s)?.[0] ?? "";
const noUser = (host: string): string => host.replace(/\/\/.*@/, "//");

/** A path with its secret-looking parts replaced by `by`: tokens, e-mail addresses, phone numbers, one-time links, typed text. */
export function cleanPath(path: string, by = HIDDEN, all = false, typed?: IsTyped): string {
  let after = false;
  return path
    .split("/")
    .map((part) => {
      const s = plain(part.split(";", 1)[0]!);
      const hide = !!s && (all || hideTokens(s) !== s || looksSecret(s) || maskTextValue(s, false) !== s || (after && s.length > 5 && /\d|[a-z][A-Z]/.test(s)) || (s.indexOf("=") > 0 && /[?&#]/.test(s)) || typed?.(s, 0));
      after = ONE_TIME.test(s);
      return hide ? by : part.split(";", 1)[0]!;
    })
    .join("/");
}

/**
 * Where a link or a form leads, as recorded: no query, no fragment, no name and password, and a clean path; of an
 * address that is not a page (mailto:, tel:, sms:, data:) only the scheme. "#" when nothing is left, so that the
 * element still is a link.
 */
export function cleanLink(v: string, all = false, typed?: IsTyped): string {
  const s = v.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
  if (!s) return "";
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(s)?.[0].toLowerCase();
  if (scheme && scheme !== "http:" && scheme !== "https:") return scheme;
  const end = s.search(/[?#]/);
  const cut = (end < 0 ? s : s.slice(0, end)).replace(/\\/g, "/");
  const host = hostOfUrl(cut);
  return noUser(host) + cleanPath(cut.slice(host.length), HIDDEN, all, typed) || "#";
}

/** A name's words apart (`authCode`), for SECRET_WORD. */
const secretName = (name: string): boolean => SECRET.test(name) || SECRET_WORD.test(name.replace(/([a-z])([A-Z])/g, "$1-$2"));

/** One parameter without a secret or typed text in it, or null to leave it out; an address in it is cleaned as well. */
function cleanParam(p: string, depth: number, typed?: IsTyped): string | null {
  const eq = p.indexOf("=");
  const name = plain(p.slice(0, Math.max(eq, 0)));
  if (secretName(name)) return null;
  const v = plain(p.slice(eq + 1));
  if (v.indexOf("?") >= 0 || (v.indexOf("/") >= 0 && /[.:]|^\//.test(v))) {
    if (depth > 3 || /^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i.test(v)) return null;
    const c = cleanSource(v, depth + 1, typed);
    return c === v ? p : p.slice(0, eq + 1) + encoded(c);
  }
  // encoded twice: an address in it that has to be cleaned goes
  const twice = plain(v);
  return (looksSecret(v) && !(ID_NAME.test(name) && ID_VALUE.test(v))) || hasMail(v) || typed?.(v.replace(/\+/g, " "), 1) || (twice !== v && (depth > 3 || cleanSource(twice, depth + 1, typed) !== twice)) ? null : p;
}

/** A query without the parameters that look secret by name or by value. */
const cleanQuery = (q: string, depth: number, typed?: IsTyped): string =>
  q
    .split("&")
    .map((p) => {
      // `;` stands between parameters too, and inside a value (`wght@400;700`)
      const parts = p.split(";").map((x) => cleanParam(x, depth, typed));
      return parts.every((x) => x === null) ? null : parts.filter((x) => x !== null).join(";");
    })
    .filter((p) => p !== null)
    .join("&");

/**
 * An address the replay loads a file from: its path and its query stay (image services read the query), without the
 * parameters that look secret, signed tokens, e-mail addresses and typed text. An image that needs one of them stays
 * empty in the replay. A data: address is the file itself.
 */
export function cleanSource(v: string, depth = 0, typed?: IsTyped): string {
  if (/^\s*data:/i.test(v)) return v;
  const hash = v.indexOf("#");
  const rest = hash < 0 ? v : v.slice(0, hash);
  const frag = hash < 0 ? "" : v.slice(hash);
  const mark = rest.indexOf("?");
  const path = mark < 0 ? rest : rest.slice(0, mark);
  const q = mark < 0 ? "" : rest.slice(mark + 1);
  const host = hostOfUrl(path);
  const clean = path
    .slice(host.length)
    .split("/")
    .map((whole) => {
      // a part's own parameters (`/i.png;jsessionid=...`)
      const part = whole.indexOf(";") < 0 ? whole : whole.split(";").map((x, i) => (i ? cleanParam(x, depth, typed) : x)).filter((x) => x !== null).join(";");
      const s = plain(part);
      if (/^eyJ[\w-]+\.[\w-]/.test(part) || hasMail(s) || typed?.(s, 0)) return HIDDEN;
      // a whole address as one part (`/fetch/https%3A%2F%2F...%3Ftoken%3D...`)
      const c = s !== part && /[?;]/.test(s) && depth < 4 ? cleanSource(s, depth + 1, typed) : s;
      return c === s ? part : encoded(c);
    })
    .join("/");
  const query = q && cleanQuery(q, depth, typed);
  return noUser(host) + clean + (mark >= 0 && (query || !q) ? "?" + query : "") + (/[=&]/.test(frag) || typed?.(plain(frag.slice(1)), 1) ? "" : frag);
}

/** Every address in a srcset. */
const cleanSrcset = (v: string, typed?: IsTyped): string =>
  v.replace(/\S+/g, (u) => {
    let n = u.length;
    while (n && u[n - 1] === ",") n--;
    return cleanSource(u.slice(0, n), 0, typed) + u.slice(n);
  });

/**
 * CSS in pieces, each read once: a comment, an escape (`.content-\[\'\'\]`), a string or a url(). A comment or a
 * string that is not closed ends with the text or its line, as CSS has it.
 */
const CSS_PARTS =
  /\/\*[^*]*(?:\*(?!\/)[^*]*)*(?:\*\/)?|\\[^]|(url\(\s*)?(?:"([^"\\\n]*(?:\\[^][^"\\\n]*)*)"?|'([^'\\\n]*(?:\\[^][^'\\\n]*)*)'?)|(url\(\s*)([^"')\s][^)\\]*(?:\\[^][^)\\]*)*)/gi;
/** Text of a CSS string or address with its escapes read (`\3f`, `\?`). */
const unescapeCss = (s: string): string =>
  s.indexOf("\\") < 0 ? s : s.replace(/\\(?:([0-9a-f]{1,6})\s?|\n|([^]))/gi, (_, hex?: string, c?: string) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : (c ?? "")));

/** CSS with the addresses in its url()s and strings cleaned like a source's. */
export function cleanCss(css: string, typed?: IsTyped): string {
  if (!typed && !/url\(|[?\\]|eyJ|:\/\//i.test(css)) return css;
  return css.replace(CSS_PARTS, (m: string, url?: string, dq?: string, sq?: string, open?: string, bare?: string) => {
    const raw = bare ?? dq ?? sq;
    // a comment draws nothing: one with an address in it goes
    if (!raw) return m.length > 2 && m[1] === "*" && /\?|eyJ|:\/\//.test(m) ? "/**/" : m;
    const t = unescapeCss(raw);
    // a string that is no url() is an address when it has no white space (image-set, @import); a `content` text is not
    const c = url || open || (!/\s/.test(t) && /\?|eyJ|:\/\//.test(t)) ? cleanSource(t, 0, typed) : typed?.(t, 2) ? maskTyped(t, false) : t;
    if (c === t) return m;
    const safe = c.replace(open ? /[\\"'()\s]/g : /[\\"'\n]/g, (x) => `\\${x.charCodeAt(0).toString(16)} `);
    const head = open ?? `${url ?? ""}${dq === undefined ? "'" : '"'}`;
    return head + safe + m.slice(head.length + raw.length);
  });
}

function randomId(g: G): string {
  const b = g.crypto?.getRandomValues?.(new Uint8Array(8));
  if (!b) return "";
  let s = "";
  for (const x of b) s += (x < 16 ? "0" : "") + x.toString(16);
  return s;
}

async function gzip(g: G, text: string): Promise<Uint8Array | null> {
  try {
    if (!g.CompressionStream || !g.Blob || !g.Response) return null;
    const stream = new g.Blob([text]).stream().pipeThrough(new g.CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
    return new Uint8Array(await new g.Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** Start recording (the stub checked telemetry and the token). */
export function startWatch(
  rt: RuntimeImpl,
  t: { token?: string; endpoint: string; route(p?: string): string | undefined },
  on: unknown,
  sensitive: (el: Element | null) => boolean,
  senders: WatchContext["senders"],
  done: (reason: string) => void,
): WatchController {
  const o = (on !== null && typeof on === "object" ? on : {}) as { maskText?: unknown; sample?: unknown; automation?: unknown };
  return record(rt, {
    token: t.token,
    endpoint: watchEndpoint(t.endpoint),
    route: (p) => t.route(p),
    sensitive,
    maskText: o.maskText === true,
    sample: typeof o.sample == "number" && o.sample >= 0 && o.sample <= 1 ? o.sample : 1,
    automation: o.automation === true,
    senders,
    done,
  });
}

/**
 * A user agent that names a crawler (Googlebot/2.1, bingbot/2.0, AhrefsBot/7.0, "compatible; ... bot", a spider or
 * crawler, Lighthouse, PageSpeed, a headless browser) or a browser driven by automation (navigator.webdriver). A
 * phone named "CUBOT" is not one: "bot" counts only before a slash or as a word of its own.
 */
const BOT_UA = /[a-z]bot\/|\bbot\b|duckduckbot|crawler|spider|slurp|mediapartners|bingpreview|facebookexternalhit|headlesschrome|phantomjs|lighthouse|pagespeed|gtmetrix|inspectiontool|prerender/i;
export function isAutomation(nav: { webdriver?: unknown; userAgent?: unknown } | undefined): boolean {
  if (!nav) return false;
  return nav.webdriver === true || (typeof nav.userAgent === "string" && BOT_UA.test(nav.userAgent));
}

/** The recorder itself, with everything it uses handed in. */
export function record(rt: RuntimeImpl, ctx: WatchContext): WatchController {
  const g = rt.global as unknown as G;
  const doc = g.document;
  const clock = rt.clock;
  let id: string | null = null;
  let stopped = false;
  /** Stopped by stop(), not by the page's end: what is still being packed is not sent. */
  let forgot = false;
  if (!doc || !g.MutationObserver || typeof g.addEventListener !== "function") {
    ctx.done("unsupported");
    return { id: null, stop() {} };
  }
  // crawlers and automated browsers are not visitors: nothing is recorded and none of the plan's recordings is used
  // (a page Googlebot renders would otherwise start one), unless the app asks for its own tests
  if (!ctx.automation && isAutomation(g.navigator as { webdriver?: unknown; userAgent?: unknown } | undefined)) {
    ctx.done("automation");
    return { id: null, stop() {} };
  }
  const origin0 = g.performance?.timeOrigin;
  const wall = (): number => Math.round((typeof origin0 === "number" ? origin0 : 0) + clock.now());
  const owner = rt as unknown as { selfStorage: boolean };
  const skey = STORE_KEY + (ctx.token ?? "endpoint");
  const store = (v: Stored | null): void => {
    owner.selfStorage = true;
    try {
      if (v === null) g.sessionStorage?.removeItem(skey);
      else g.sessionStorage?.setItem(skey, JSON.stringify(v));
    } catch {
      /* storage blocked: the recording lasts this page load */
    } finally {
      owner.selfStorage = false;
    }
  };
  const read = (): Stored | null => {
    try {
      const v = JSON.parse(g.sessionStorage?.getItem(skey) ?? "null") as Stored | null;
      return v && typeof v.r === "string" && typeof v.s === "number" && typeof v.t0 === "number" ? v : null;
    } catch {
      return null;
    }
  };
  const device = deviceOf(g.navigator);
  /** Telemetry's route of a path (ids as :id), and as :id too what only looksSecret and ONE_TIME know (a signed token). */
  const routeOf = (path?: string): string => cleanPath(ctx.route(path) ?? "/", ":id", false, inAddress);
  const routeNow = (): string => routeOf(g.location?.pathname);

  // ------------------------------------------------------------------ state
  const ids = new WeakMap<Node, number>();
  /** A recorded <style>'s sheet and the element's id (CSSStyleSheet.ownerNode is not everywhere). */
  const sheets = new WeakMap<object, number>();
  let nextId = 1;
  let st: Stored | null = null;
  let buf: WatchEvent[] = [];
  let timer: unknown = null;
  let sending = false;
  let again = false;
  let live = false;
  let fails = 0;
  let bytes = 0;
  let snapping = false;
  /** What is left to take in of the page's fields and editors, once a page load. */
  let before: (() => void)[] | undefined;
  /** The last copy of the page: the chunk it went in, when, and about how many bytes it took (see COPY_AFTER). */
  let copySeq = 0;
  let copiedAt = 0;
  let copyBytes = 0;
  /** pagehide came: the page is going (until a pageshow from the back/forward cache). */
  let leaving = false;
  let pendingRecords: MutationRecord[] = [];
  let mo: MutationObserver | null = null;
  const timers = new Set<unknown>();
  const at = (): number => (st ? Math.max(0, wall() - st.t0) : 0);

  /** A callback of ours that the browser calls: an error in it is never the page's. */
  const quiet = (fn: () => void): void => {
    try {
      if (!stopped) fn();
    } catch {
      /* never into the app */
    }
  };
  const later = (fn: () => void, ms: number): unknown => {
    const h = clock.setTimeout(() => {
      timers.delete(h);
      quiet(fn);
    }, ms);
    timers.add(h);
    return h;
  };
  const idle = (fn: () => void): void => {
    const ric = g.requestIdleCallback;
    if (typeof ric === "function") {
      try {
        ric.call(g, () => quiet(fn), { timeout: 500 });
        return;
      } catch {
        /* fall through to a timer */
      }
    }
    later(fn, 0);
  };

  // ------------------------------------------------------------------ serialising
  const nid = (n: Node): number => {
    let v = ids.get(n);
    if (v === undefined) {
      v = nextId++;
      ids.set(n, v);
    }
    return v;
  };
  /** Whether an element has the attribute; true as well when it cannot be asked, since these attributes hide. */
  const has = (el: Element, name: string): boolean => {
    try {
      return !!el.hasAttribute?.(name);
    } catch {
      return true;
    }
  };
  const closest = (el: Element | null, sel: string): boolean => {
    try {
      return !!el?.closest?.(sel);
    } catch {
      return false;
    }
  };
  /** Fields that held a secret once: "show password" makes a text field of one. */
  const secrets = new WeakSet<Element>();
  const secretField = (el: Element): boolean => {
    try {
      if (!secrets.has(el) && (ctx.sensitive(el) || /^password$/i.test(el.getAttribute("type") ?? ""))) secrets.add(el);
      return secrets.has(el);
    } catch {
      return true;
    }
  };
  /** True when the app shows what is typed in `el`: data-genclass-unmask on it or around it, a web component's host included. */
  const unmasked = (el: Element | null): boolean => {
    if (closest(el, UNMASK)) return true;
    const host = (el?.getRootNode?.() as ShadowRoot | undefined)?.host;
    return !!host && unmasked(host);
  };
  // ---- typed text that is on the page as text: an editor's, and what the app shows again of a field's
  /** Editing hosts seen, and whether one stopped being one: what was typed there is typed text for as long as the page lives. */
  const hosts = new WeakSet<Element>();
  let lost = false;
  let design = false;
  const hostOf = (el: Element | null): Element | null => {
    try {
      if (design || doc.designMode === "on") {
        design = true;
        return doc.documentElement;
      }
      const h = el?.closest?.(EDITOR) ?? null;
      if (h) hosts.add(h);
      else if (lost) for (let x = el; x; x = x.parentElement) if (hosts.has(x)) return x;
      return h;
    } catch {
      return null;
    }
  };
  /** What the text in `el` is: 0 the page's, 1 masked by the app, 2 typed, 3 typed in a secret field. */
  const levelOf = (el: Element | null, host = hostOf(el)): 0 | 1 | 2 | 3 =>
    host && (secretField(host) || has(host, "data-input-otp-container")) ? 3 : host && !unmasked(host) ? 2 : ctx.maskText || closest(el, MASKED) ? 1 : 0;
  /** What was typed on this page, only to know it when the app shows it again: never sent, never stored. */
  const typedText = typedTexts();
  const isField = (tag: string): boolean => tag === "input" || tag === "textarea";
  /** A field's value: a text whatever the page made of the property, and none when it cannot be read. */
  const valueOf = (el: Element): string => {
    try {
      return String((el as HTMLInputElement).value ?? "");
    } catch {
      return "";
    }
  };
  /** What someone typed into `el` itself, or undefined: never read from a secret field, or from one nobody types in. */
  const typedIn = (el: Element | null): string | undefined => {
    const field = !!el && isField(el.localName);
    if (!el || !(field ? !NOT_TYPED.test((el as HTMLInputElement).type) : hosts.has(el) || el.hasAttribute("contenteditable")) || unmasked(el)) return undefined;
    return secretField(el) ? undefined : field ? valueOf(el) : (el.textContent ?? "");
  };
  /** True for what stands in the field that `el` is, is around or is next to. */
  const mirrors = (el: Element, v: string): boolean => {
    const t = v.trim();
    if (t.length < 3) return false;
    const is = (x: Element | null): boolean => typedIn(x)?.trim() === t;
    if (is(el) || is(el.previousElementSibling) || is(el.nextElementSibling)) return true;
    let c = el.firstElementChild;
    for (let i = 0; c && i < 8; i++, c = c.nextElementSibling) if (is(c)) return true;
    return false;
  };
  /**
   * Typed text in an address the replay loads, and in the page's own: words with spaces between them, or a parameter
   * that is nothing else. A file or a page named after what was typed (`/winter-tires.jpg`) is the site's.
   */
  const inAddress: IsTyped = (t, what) => (what === 2 ? typedText.at(t, 2).length > 0 : /[\s+]/.test(t) ? typedText.at(t, 1).length > 0 : what === 1 && typedText.all(t));
  const styles = (css: string): string => cleanCss(css, typedText.any() ? inAddress : undefined);
  /** In a link, which the replay does not load, such a name goes too. */
  const inLink: IsTyped = (t, what) => typedText.at(t).length > 0 || inAddress(t, what);

  // An editor's lines, and a text's: the text nodes that stand next to each other with no block and no <br> between.
  /** The text node next to `n` on its line, or null at the line's end. */
  const beside = (n: Node, after: boolean): Node | null => {
    for (;;) {
      let m: Node | null = after ? n.nextSibling : n.previousSibling;
      if (!m) {
        const p = n.parentNode as Element | null;
        if (!p || !INLINE.test(p.localName ?? "")) return null;
        n = p;
        continue;
      }
      while (m.nodeType === 1 && INLINE.test((m as Element).localName)) {
        const c: Node | null = after ? m.firstChild : m.lastChild;
        if (!c) break;
        m = c;
      }
      if (m.nodeType === 3) return m;
      // an empty element or a comment is passed over
      if (m.nodeType === 1 && !INLINE.test((m as Element).localName)) return null;
      n = m;
    }
  };
  /** The text nodes next to `n` on its line, the nearest first: at most `max`, and `room` characters. */
  const near = (n: Node, after: boolean, max: number, room = Infinity): Node[] => {
    const out: Node[] = [];
    for (let x = beside(n, after); x && out.length < max && room > 0; x = beside(x, after)) {
      out.push(x);
      room -= x.nodeValue!.length;
    }
    return out;
  };
  const piece = (n: Node, from = 0, to?: number): string => (n.nodeValue ?? "").slice(from, to).replace(/\0/g, " ");
  /** Texts with a NUL between them: a line's end to typedTexts, which finds a node's text alone and the whole. */
  const joined = (line: Node[]): string => line.map((x) => piece(x)).join("\0");
  /** The texts of lines in pieces, as recorded, for as long as nothing can change the page (one slice, one batch). */
  let shown = new Map<Node, string>();
  /** A text of the page's as recorded: typed text in it is dots, also where its line is in pieces (`I have <b>HIV</b>`). */
  const pageText = (n: Node): string => {
    const text = n.nodeValue ?? "";
    if (!/\S/.test(text)) return text;
    const had = shown.get(n);
    if (had !== undefined) return had;
    const part = [n, ...near(n, true, SPAN, SPAN_TEXT)];
    const lead = near(n, false, AROUND).reverse();
    const tail = near(part[part.length - 1]!, true, AROUND);
    // of the texts around the part only the ends next to it: enough for a run
    const all = [...lead.map((x) => piece(x, -200)), ...part.map((x) => piece(x, 0, MAX_TEXT * 4)), ...tail.map((x) => piece(x, 0, 200))].join("\0");
    const parts = blot(all, typedText.at(all)).split("\0").slice(lead.length);
    if (part.length > 1) part.forEach((x, i) => void shown.set(x, parts[i]!));
    return parts[0]!;
  };

  /** Takes in what stands in a field, or on the line of an editor that `n` is on. */
  const take = (n: Node, host: Element | null, done: Set<Node>): void => {
    if (n.nodeType === 1) {
      const el = n as Element;
      const v = isField(el.localName) ? typedIn(el) : undefined;
      if (v !== undefined) typedText.saw(el, v);
      // an editor in a shadow root, which the observer does not see: all of it, of which `saw` reads what changed
      else if (el.getRootNode() !== doc && editorOf(el)) typedText.saw(el, joined(textsIn(el)));
    } else if (host && !done.has(n)) {
      const line = [...near(n, false, LINE).reverse(), n, ...near(n, true, LINE)];
      for (const x of line) done.add(x);
      // with a little of the lines around it: the app may show two short lines as one text
      let text = joined(line);
      const walk = doc.createTreeWalker(host, 4);
      walk.currentNode = line[0]!;
      for (let i = 0, x; i < 40 && (x = walk.previousNode()); i += 8 + x.nodeValue!.length) text = x.nodeValue!.slice(-200) + "\n" + text;
      walk.currentNode = line[line.length - 1]!;
      for (let i = 0, x; i < 40 && (x = walk.nextNode()); i += 8 + x.nodeValue!.length) text += "\n" + x.nodeValue!.slice(0, 200);
      typedText.saw(line[0]!, text);
    }
  };
  /** The same, for a node that may be odd. */
  const learn = (n: Node, host: Element | null, done: Set<Node>): void => {
    try {
      take(n, host, done);
    } catch {
      /* the next one */
    }
  };
  /** The editor `el` is in, when its text is typed text that may be known: not a secret's, and not what a terminal prints. */
  const editorOf = (el: Element | null): Element | null => {
    const host = hostOf(el);
    return host && levelOf(el, host) === 2 && !closest(host, ".xterm") ? host : null;
  };
  const textsIn = (root: Node): Node[] => {
    const out: Node[] = [];
    const walk = doc.createTreeWalker(root, 4);
    while (walk.nextNode()) out.push(walk.currentNode);
    return out;
  };
  /** False on a page nobody has touched, where the browser says so: what a field holds is the page's. */
  const touched = (): boolean => (g.navigator as { userActivation?: { hasBeenActive?: boolean } } | undefined)?.userActivation?.hasBeenActive !== false;
  /**
   * What was typed, from a batch of changes and before any of it is recorded: an app often draws its preview together
   * with the editor, or before it says that a field has changed.
   */
  const learnFrom = (list: MutationRecord[]): void => {
    // an element that became an editor, or stopped being one
    for (const m of list)
      if (m.attributeName === "contenteditable" || m.attributeName === "role") {
        if (hosts.has(m.target as Element)) lost = true;
        else hostOf(m.target as Element);
      }
    let f = doc.activeElement;
    while (f?.shadowRoot?.activeElement) f = f.shadowRoot.activeElement;
    const done = new Set<Node>();
    if (f) learn(f, null, done);
    const editors = new Map<Node | null, Element | null>();
    const around = (p: Node | null): Element | null => {
      let h = editors.get(p);
      if (h === undefined) editors.set(p, (h = editorOf(p as Element | null)));
      return h;
    };
    const text = (n: Node): void => learn(n, around(n.parentNode), done);
    const added = (n: Node): void => {
      if (n.nodeType === 3) text(n);
      else if (n.nodeType !== 1) return;
      else if (around(n.parentNode)) textsIn(n).forEach(text);
      else for (const h of [n as Element, ...(n as Element).querySelectorAll(EDITOR)]) if (h !== n || h.matches(EDITOR)) textsIn(h).forEach(text);
    };
    for (const m of list) {
      try {
        // not a field that a script fills: a picked option, a stepper's number or a form's loaded values are the page's
        if (m.type === "characterData") text(m.target);
        else if (m.type === "childList") m.addedNodes.forEach(added);
      } catch {
        /* an odd node: the next record */
      }
    }
  };
  /**
   * What was typed before the recording began: the page's fields and editors, those in open shadow roots as well. A
   * field that still holds what the page gave it, on a page nobody has touched, is the page's.
   */
  const learnPage = (root: Document | ShadowRoot): (() => void)[] => {
    const out: (() => void)[] = [];
    const any = touched();
    const done = new Set<Node>();
    const each = (sel: string, fn: (el: Element) => void): void =>
      root.querySelectorAll(sel).forEach((el) => {
        try {
          fn(el);
        } catch {
          /* an odd element: the next one */
        }
      });
    each(`input,textarea,${EDITOR}`, (el) => {
      if (isField(el.localName)) {
        out.push(() => {
          if (any || typedIn(el) !== (el as HTMLInputElement).defaultValue) learn(el, null, done);
        });
      } else if (editorOf(el) === el) for (const n of textsIn(el)) out.push(() => learn(n, el, done));
    });
    each("*", (el) => void (el.shadowRoot && out.push(...learnPage(el.shadowRoot))));
    return out;
  };
  /** A field's current value as recorded. */
  const typed = (el: Element): string => {
    if (secretField(el)) return "";
    const v = valueOf(el);
    return unmasked(el) ? cap(maskTextValue(v, false), 200) : maskTyped(v, false);
  };
  /** An SVG's paint named by the page's whole address (`url(https://app.example/reset?token=...#g)`): only `url(#g)`. */
  const ownPaint = (v: string): string =>
    v.replace(/(url\(\s*["']?)([^\s"'()#][^"'()#]*)(?=#)/gi, (m, open: string, u: string) => {
      try {
        const at = new URL(u, doc.baseURI);
        return at.origin === g.location?.origin && at.pathname === g.location.pathname ? open : m;
      } catch {
        return m;
      }
    });
  /** One attribute as recorded, or undefined to leave it out. `known`: what is true for all of the element's, found once. */
  const attrValue = (el: Element, tag: string, name: string, raw: string, known: { host?: Element | null; level?: number } = {}): string | undefined => {
    const n = name.toLowerCase();
    if (HANDLER.test(n) || DROP_ATTR.has(n)) return undefined;
    const loads = LOADS.has(n) || n === "srcset" || n === "imagesrcset";
    const data = loads && /^\s*data:/i.test(raw);
    if (data && raw.length > MAX_DATA_URL) return "";
    // the work on one attribute has a limit; what is cut off here would be cut off below too
    const v = data ? raw : cap(raw, MAX_ATTR * 4);
    if (n === "value") {
      if (isField(tag)) return (el as HTMLInputElement).type === "hidden" ? undefined : typed(el);
      // a custom element's value is a field's own, copied to its attribute
      if (tag.indexOf("-") > 0) return unmasked(el) && !secretField(el) ? cap(maskTextValue(v, false), 200) : maskTyped(v, secretField(el));
    }
    if (tag === "iframe" && n === "src") return undefined;
    if ((tag === "video" || tag === "audio" || tag === "source" || tag === "track") && (n === "src" || n === "autoplay")) return undefined;
    if (n === "style") return styles(v);
    if (n === "content" && tag === "meta") return META.test(el.getAttribute("name") ?? "") ? cap(v, 200) : undefined;
    const words = WORDS.test(n);
    const svg = el.namespaceURI === SVG_NS;
    /** Sent as it is, but for an e-mail address and a signed token. */
    const kept = (x: string): string => {
      const y = hasMail(x) ? x.replace(EMAIL, dots) : x;
      return cap(y.indexOf("eyJ") < 0 ? y : y.replace(/[\w.-]{16,}/g, (m) => (/eyJ[\w-]{8}/.test(m) && m.indexOf(".") > 0 ? HIDDEN : m)), MAX_ATTR);
    };
    // names that styles refer to, and what draws an SVG
    if (!words && PLAIN.test(n)) {
      if (n === "class") return kept(v);
      // a form's token as the name of a hidden field
      if (n === "name" && tag === "input" && (el as HTMLInputElement).type === "hidden") return kept(hideTokens(v));
      const host = REFS.test(n) && !svg ? (known.host = hostOf(el)) : null;
      const level = host && host !== el ? levelOf(el, host) : 0;
      return level > 1 ? maskTyped(v, level === 3) : kept(blot(v, typedText.at(v, 2)));
    }
    if (!words && svg && !loads && !n.startsWith("data-") && !/^\s*[[{<]/.test(v)) {
      if (secretName(n)) return HIDDEN;
      return kept(v.indexOf("url(") >= 0 ? styles(ownPaint(v)) : /^(?:d|points|path)$/.test(n) || !typedText.at(v).length ? v : maskTyped(v, false));
    }
    if (/^(?:true|false|\d{0,2})$/.test(v)) return v;
    const host = known.host === undefined ? (known.host = hostOf(el)) : known.host;
    // an editor's own attributes are the app's words
    const level = (known.level ??= levelOf(el, host === el ? null : host));
    if (loads || LEADS.has(n)) {
      if (/^(javascript|vbscript):/i.test(v.replace(/[\u0000- ]+/g, ""))) return undefined;
      // where a link leads; one in an editor was typed or pasted there
      if (!loads || (n.endsWith("href") && (tag === "a" || tag === "area" || tag.indexOf("-") > 0))) return level > 1 ? "#" : cap(cleanLink(v, level > 0, inLink), MAX_ATTR);
      // a picture pasted into an editor is not the page's, and one drawn as text may say what was typed
      if (data) return level > 1 || (v.indexOf(";base64,") < 0 && typedText.at(plain(v), 0).length) ? "" : v;
      // a sheet or an icon is a file of the site's
      const typedIn = tag === "link" ? undefined : inAddress;
      return cap(n.endsWith("srcset") ? cleanSrcset(v, typedIn) : cleanSource(v, 0, typedIn), MAX_ATTR);
    }
    // typed text in another attribute: inside an editor, or what was typed in a field. With data-genclass-mask every
    // value but a short state is dots.
    const at = level ? [] : typedText.at(v);
    const echo = mirrors(el, v) || (!words && at.length > 0);
    if (echo || level > 1 || (level === 1 && !words)) return !echo && STATE.test(n) && /^[\w-]{1,20}$/.test(v) ? v : maskTyped(v, level === 3);
    if (level === 1) return cap(dots(v), MAX_ATTR);
    if (!words && SECRET.test(n)) return maskTyped(v, false);
    // the shorter names too (`data-otp`), but for a state (`data-auth-state`) and a word under a row's or a button's name (`data-key="Enter"`)
    if (!words && secretName(n) && !STATE.test(n) && (/\d/.test(v) || !/(?:key|code)$/.test(n))) return HIDDEN;
    const t = v.trim();
    const space = /\s/.test(t);
    // a title that is an address, not one that is a "?" or a "/"
    if (!space && (!words || t.length > 1) && /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|sms:|data:|\.{0,2}\/|\?)/i.test(t)) return cap(cleanLink(t, false, inLink), MAX_ATTR);
    if (words) return cap(maskTextValue(hideTokens(noQuery(blot(v, at))), false), MAX_ATTR);
    // state a framework keeps in the markup (JSON, a request's headers), and texts that are not on the page as text
    if (/^[[{]/.test(t) || (t.length > MAX_WORD && /[-:]/.test(n + tag) && !NAME.test(n) && (space || t.length > 100))) return maskTyped(v, false);
    return cap(maskTextValue(hideTokens(hidePairs(noQuery(v))), false), MAX_ATTR);
  };
  /** The same for an element that may be odd: an attribute that cannot be read is left out. */
  const attrOf = (el: Element, tag: string, name: string, raw: string, known?: { host?: Element | null; level?: number }): string | undefined => {
    try {
      return attrValue(el, tag, name, raw, known);
    } catch {
      return undefined;
    }
  };
  /** The text of the linked stylesheets sent in this copy of the page (MAX_SHEETS). */
  let sheetBytes = 0;
  /** Keys of sheets sent whole in records not queued yet. */
  let pendingKeys: string[] = [];
  /**
   * A linked stylesheet the page can read (its own, or another site's that allows it), sent as its text: the replay
   * then never depends on loading it again from the app (a private app, a deploy that removed it, a header that keeps
   * it from other sites). Its address goes along, the base of the url()s in it. A sheet this recording already sent
   * goes as its key. One the page cannot read (another site's without CORS), or not loaded yet, or too big, is played
   * from its address.
   */
  const sheetOf = (el: HTMLLinkElement, out: Record<string, unknown>): void => {
    try {
      if (!/(^|\s)stylesheet(\s|$)/i.test(el.getAttribute("rel") ?? "")) return;
      const sheet = el.sheet;
      const rules = sheet ? sheet.cssRules : null; // another site's sheet without CORS throws here
      if (!sheet || !rules || !rules.length) return;
      const parts: string[] = [];
      let size = 0;
      for (let i = 0; i < rules.length; i++) {
        const t = cleanCss(rules[i]!.cssText);
        size += t.length + 1;
        if (size > MAX_SHEET) return;
        parts.push(t);
      }
      const css = parts.join("\n");
      const href = cleanSource((sheet.href ?? el.href ?? "").split(/[?#]/, 1)[0]!);
      const key = sheetKey(href, css);
      out[":cssbase"] = href;
      if ((st?.k ?? []).includes(key) || pendingKeys.includes(key)) {
        out[":cssref"] = key;
        return;
      }
      if (sheetBytes + css.length > MAX_SHEETS) return;
      sheetBytes += css.length;
      out[":css"] = css;
      out[":csskey"] = key;
      // counted as sent once the event that carries it is queued (push)
      pendingKeys.push(key);
    } catch {
      /* a sheet the page cannot read: played from its address */
    }
  };
  const attrsOf = (el: Element, tag: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const list = el.attributes;
    const known = {};
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      const v = attrOf(el, tag, a.name, a.value, known);
      if (v !== undefined) out[a.name] = v;
    }
    // what a form field shows now (a property, not the markup's attribute)
    if (tag === "input") {
      const t = ((el as HTMLInputElement).type ?? "").toLowerCase();
      if (t === "checkbox" || t === "radio") out[":checked"] = (el as HTMLInputElement).checked === true;
      else if (t !== "hidden" && t !== "file") out[":value"] = typed(el);
    } else if (tag === "textarea") out[":value"] = typed(el);
    else if (tag === "select") out[":sel"] = (el as HTMLSelectElement).selectedIndex ?? -1;
    else if (tag === "iframe") out[":frame"] = 1;
    else if (tag === "canvas") out[":canvas"] = 1;
    else if (tag === "link") sheetOf(el as HTMLLinkElement, out);
    else if (tag === "style") {
      // CSS-in-JS: rules inserted through the CSSOM are not in the element's text
      try {
        const sheet = (el as HTMLStyleElement).sheet;
        const text = el.textContent ?? "";
        if (sheet && sheet.cssRules && sheet.cssRules.length && !text.trim()) {
          const rules: string[] = [];
          let size = 0;
          for (let i = 0; i < sheet.cssRules.length && size < MAX_CSS; i++) {
            const r = styles(sheet.cssRules[i]!.cssText);
            size += r.length;
            rules.push(r);
          }
          out[":rules"] = rules;
        }
      } catch {
        /* a sheet that cannot be read */
      }
    }
    if (el.hasAttribute("data-genclass-block")) {
      try {
        const r = el.getBoundingClientRect();
        out[":block"] = [Math.round(r.width), Math.round(r.height)];
      } catch {
        out[":block"] = [0, 0];
      }
    }
    return out;
  };
  const nodeRecord = (n: Node, pid: number): NodeRecord | null => {
    if (n.nodeType === 3) {
      const p = n.parentNode as Element | null;
      const ptag = p?.localName ?? "";
      let text = n.nodeValue ?? "";
      if (ptag === "style") text = styles(cap(text, MAX_CSS));
      else if (ptag === "textarea") text = maskTyped(text, p ? secretField(p) : true);
      else {
        const level = levelOf(p);
        // the white space between an editor's blocks stays: dots there would be lines of their own
        if (level > 1) text = /^[\s\u200b-\u200d\u2060]*$/.test(text) ? cap(text, 24) : maskTyped(text, level === 3);
        else text = cap(maskTextValue(level ? text : pageText(n), level === 1), MAX_TEXT);
      }
      return [nid(n), pid, 3, text];
    }
    if (n.nodeType !== 1) return null;
    const el = n as Element;
    const tag = (el.localName || el.nodeName || "").toLowerCase();
    if (!tag || SKIP.has(tag) || has(el, "data-genclass-ignore")) return null;
    if (tag === "base") return null;
    if (tag === "link" && !KEEP_LINK.test(el.getAttribute("rel") ?? "")) return null;
    if (tag === "meta" && el.hasAttribute("http-equiv")) return null;
    const v = nid(n);
    if (tag === "style") {
      try {
        const sh = (el as HTMLStyleElement).sheet;
        if (sh) sheets.set(sh, v);
      } catch {
        /* ignore */
      }
    }
    return [v, pid, el.namespaceURI === SVG_NS ? 2 : 1, tag, attrsOf(el, tag)];
  };
  /** The record of one node, or null when it is not recorded (and its subtree neither): an odd text is hidden, an odd element left out. */
  const recordOf = (n: Node, pid: number): NodeRecord | null => {
    try {
      return nodeRecord(n, pid);
    } catch {
      if (n.nodeType === 3) return [nid(n), pid, 3, HIDDEN];
      ids.delete(n);
      return null;
    }
  };
  const descend = (r: NodeRecord, n: Node): boolean => r[2] !== 3 && !has(n as Element, "data-genclass-block") && (r[3] as string) !== "iframe";

  /** Records `n` and queues its children, the first on top. What is under an odd node is left out. */
  const visit = (n: Node, pid: number, out: NodeRecord[], stack: [Node, number][]): void => {
    try {
      const r = recordOf(n, pid);
      if (!r) return;
      out.push(r);
      if (descend(r, n)) for (let c = n.lastChild; c; c = c.previousSibling) stack.push([c, r[0]]);
    } catch {
      /* the next node */
    }
  };

  /** A subtree's records in document order, synchronously (mutations); null past `max` nodes. */
  const subtree = (root: Node, pid: number, max: number): NodeRecord[] | null => {
    const out: NodeRecord[] = [];
    const stack: [Node, number][] = [[root, pid]];
    while (stack.length) {
      const [n, p] = stack.pop()!;
      visit(n, p, out, stack);
      if (out.length > max) return null;
    }
    return out;
  };

  // ------------------------------------------------------------------ sending
  const params = (s: number, z: 0 | 1, end: boolean): string => {
    const q = [
      `t=${encodeURIComponent(ctx.token ?? "")}`,
      `r=${id}`,
      `s=${s}`,
      `z=${z}`,
      `d=${at()}`,
      `n=${st?.n ?? 1}`,
      `c=${st?.c ?? 0}`,
      `g=${st?.g ?? 0}`,
      `dev=${device}`,
      `w=${Math.round(g.innerWidth ?? 0)}`,
      `h=${Math.round(g.innerHeight ?? 0)}`,
      `u=${encoded(st?.u ?? routeNow())}`,
    ];
    if (end) q.push("e=1");
    return `${ctx.endpoint}?${q.join("&")}`;
  };
  const post = (url: string, body: Uint8Array | string, beacon: boolean): Promise<{ live?: unknown; rec?: unknown } | null> => {
    const { fetch: f, beacon: b } = ctx.senders;
    if (beacon && b && typeof body === "string" && body.length <= BEACON_MAX) {
      try {
        if (b(url, body)) return Promise.resolve({});
      } catch {
        /* fall back to fetch */
      }
    }
    if (!f) return Promise.resolve(null);
    try {
      return f(url, {
        method: "POST",
        body: body as BodyInit,
        headers: { "content-type": "text/plain" },
        credentials: "omit",
        mode: "cors",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        keepalive: beacon && (typeof body === "string" ? body.length : body.byteLength) <= BEACON_MAX,
      }).then(
        (r) => (r.ok ? (r.json() as Promise<{ live?: unknown; rec?: unknown }>).catch(() => ({})) : r.status === 402 || r.status === 403 ? { rec: false } : null),
        () => null,
      );
    } catch {
      return Promise.resolve(null);
    }
  };
  const arm = (): void => {
    if (timer !== null || stopped) return;
    timer = later(() => {
      timer = null;
      void flush(false);
    }, live ? LIVE_FLUSH_MS : FLUSH_MS * 2 ** Math.min(fails, 3));
  };
  const push = (ev: WatchEvent): void => {
    if (stopped || !st || (leaving && ev[0] !== "X")) return;
    if (pendingKeys.length && (ev[0] === "S" || ev[0] === "M")) {
      st.k = [...(st.k ?? []), ...pendingKeys].slice(-MAX_SHEET_KEYS);
      pendingKeys = [];
      store(st);
    }
    buf.push(ev);
    if (buf.length >= MAX_EVENTS) void flush(false);
    else arm();
  };
  /** Sends what is buffered; an error in it ends the recording, and is no unhandled rejection of the page's. */
  const flush = (beacon: boolean, end = false): Promise<void> => send(beacon, end).catch(() => finish("error"));
  const send = async (beacon: boolean, end: boolean): Promise<void> => {
    if (!st || !id || (!buf.length && !end)) return;
    if (sending && !beacon) {
      again = true;
      return;
    }
    const events = buf;
    buf = [];
    const s = st.s;
    st.s = s + 1;
    st.l = wall();
    store(st);
    const json = JSON.stringify(events);
    bytes += json.length;
    if (beacon) {
      void post(params(s, 0, end), json, true);
      return;
    }
    sending = true;
    const gz = await gzip(g, json);
    // turned off meanwhile (stop(), not a page that ends): what was waiting is dropped
    if (forgot) return;
    const r = await post(params(s, gz ? 1 : 0, end), gz ?? json, false);
    sending = false;
    if (stopped) return;
    if (r === null) {
      // keep the chunk and its number for the next try
      fails++;
      buf = events.concat(buf);
      st.s = s;
      store(st);
      if (fails >= 3) return finish("error");
    } else {
      fails = 0;
      if (r.rec === false) return finish("plan");
      live = r.live === true;
      if (bytes > MAX_BYTES || at() > MAX_RECORDING_MS) return finish("limit");
      if (!snapping && !leaving && !doc.hidden && st.s - copySeq >= COPY_AFTER && clock.now() - copiedAt >= COPY_EVERY_MS && bytes + copyBytes < MAX_BYTES * COPY_ROOM) snapshot(true);
    }
    if (again || buf.length) {
      again = false;
      arm();
    }
  };

  // ------------------------------------------------------------------ copying the page
  /** A copy of the page in idle slices, then the changes the observer saw meanwhile. */
  const snapshot = (fresh = false): void => {
    if (stopped || snapping) return;
    const root = doc.documentElement;
    if (!root) return;
    sheetBytes = 0;
    pendingKeys = [];
    const out: NodeRecord[] = [];
    const stack: [Node, number][] = [[root, 0]];
    const meta = {
      w: Math.round(g.innerWidth ?? 0),
      h: Math.round(g.innerHeight ?? 0),
      // the base for relative URLs: the page's origin and path, without e-mail addresses and tokens, never the query
      url: g.location ? g.location.origin + cleanPath(g.location.pathname, HIDDEN, false, inAddress) : "",
      route: routeNow(),
      dev: device,
      dpr: g.devicePixelRatio ?? 1,
      load: st?.n ?? 1,
      // this recorder marks live fixes (`G`): a visit without one had none
      g: 1,
      // a fresh copy of the same page (COPY_AFTER), not a page load
      ...(fresh ? { again: 1 } : {}),
    };
    const step = (): void => {
      try {
        copy();
      } catch {
        // never into the app, and never a recording that says it runs and sends nothing
        finish("error");
      }
    };
    const copy = (): void => {
      if (stopped) return;
      const until = clock.now() + SLICE_MS;
      shown = new Map();
      // first what was typed before the recording began, so that no copy of it on the page goes as the page's text
      before ??= learnPage(doc).reverse();
      while (before.length) {
        before.pop()!();
        if (clock.now() > until) return idle(step);
      }
      while (stack.length) {
        if (clock.now() > until) return idle(step);
        const [n, pid] = stack.pop()!;
        // moved or removed since it was queued: the observer's records bring it where it is now
        if (pid && ids.get(n.parentNode as Node) !== pid) continue;
        visit(n, pid, out, stack);
        if (out.length > MAX_NODES) {
          snapping = false;
          return finish("too-big");
        }
      }
      snapping = false;
      copySeq = st?.s ?? 0;
      copiedAt = clock.now();
      copyBytes = out.length * 64;
      push(["S", at(), meta, out, [Math.round(g.scrollX ?? 0), Math.round(g.scrollY ?? 0)]]);
      const queued = pendingRecords;
      pendingRecords = [];
      if (queued.length) mutations(queued);
      void flush(false);
    };
    snapping = true;
    idle(step);
  };

  /** One observer batch as one "M" event: removes, inserts (subtrees), attributes, texts. */
  const mutations = (list: MutationRecord[]): void => {
    if (stopped) return;
    if (snapping) {
      pendingRecords.push(...list);
      return;
    }
    shown = new Map();
    const added = new Set<Node>();
    const removed: number[] = [];
    const attrs = new Map<Element, Set<string>>();
    const texts = new Set<Node>();
    for (const m of list) {
      if (m.type === "childList") {
        m.removedNodes.forEach((n) => {
          if (added.has(n)) added.delete(n);
          const v = ids.get(n);
          if (v !== undefined) removed.push(v);
        });
        m.addedNodes.forEach((n) => void added.add(n));
      } else if (m.type === "attributes") {
        const el = m.target as Element;
        if (ids.has(el) && m.attributeName) {
          let s = attrs.get(el);
          if (!s) attrs.set(el, (s = new Set()));
          s.add(m.attributeName);
        }
      } else if (m.type === "characterData" && ids.has(m.target)) texts.add(m.target);
    }
    const ops: unknown[] = [];
    for (const v of removed) ops.push(["-", v]);
    // inserts: nodes in the page now whose parent is recorded and that no other inserted node contains
    const byParent = new Map<Node, Set<Node>>();
    let count = 0;
    for (const n of added) {
      const p = n.parentNode;
      // never inside a blocked element: only its box is recorded, whatever is added to it later
      if (!p || !n.isConnected || !ids.has(p) || has(p as Element, "data-genclass-block")) continue;
      let inside = false;
      for (let a: Node | null = p; a && a !== doc; a = a.parentNode) if (added.has(a)) inside = true;
      if (inside) continue;
      let s = byParent.get(p);
      if (!s) byParent.set(p, (s = new Set()));
      s.add(n);
    }
    for (const [p, set] of byParent) {
      const pid = ids.get(p)!;
      // last to first: each insert's next sibling is already recorded
      for (let c = p.lastChild; c; c = c.previousSibling) {
        if (!set.has(c)) continue;
        const recs = subtree(c, pid, MAX_BATCH_NODES - count);
        if (recs === null) return void restart();
        if (!recs.length) continue;
        count += recs.length;
        let before = 0;
        for (let x = c.nextSibling; x; x = x.nextSibling) {
          const v = ids.get(x);
          if (v !== undefined && x.parentNode === p) {
            before = v;
            break;
          }
        }
        ops.push(["+", pid, before, recs]);
      }
    }
    for (const [el, names] of attrs) {
      const v = ids.get(el)!;
      if (!el.isConnected || added.has(el) || typeof el.localName !== "string" || typeof el.getAttribute !== "function") continue;
      const tag = el.localName.toLowerCase();
      for (const name of names) {
        const raw = el.getAttribute(name);
        const val = raw === null ? null : attrOf(el, tag, name, raw);
        if (val !== undefined) ops.push(["a", v, name, val]);
      }
    }
    for (const n of texts) {
      if (!n.isConnected) continue;
      const r = recordOf(n, 0) as [number, number, 3, string] | null;
      if (r) ops.push(["t", r[0], r[3]]);
    }
    if (ops.length) push(["M", at(), ops]);
  };
  /** A batch too large to copy in the observer callback: a new copy of the page, in slices. */
  const restart = (): void => snapshot();

  // ------------------------------------------------------------------ input
  let px = 0;
  let py = 0;
  let movePending = false;
  let lastMove = -Infinity;
  const emitMove = (): void => {
    movePending = false;
    lastMove = clock.now();
    push(["P", at(), px, py]);
  };
  const onMove = (e: Event): void => {
    const p = e as PointerEvent;
    px = Math.round(p.clientX);
    py = Math.round(p.clientY);
    if (clock.now() - lastMove >= MOVE_MS) emitMove();
    else if (!movePending) {
      movePending = true;
      later(() => {
        if (movePending) emitMove();
      }, MOVE_MS);
    }
  };
  let clicks: { t: number; x: number; y: number }[] = [];
  let rageOn = false;
  // a flag, and from 0.3.0-beta.11 what it was (`what`): an error's name, message and place, a finding's diagnosis and
  // subject. Text goes through the recorder's own masking; with maskText an error is its name only.
  const flag = (kind: string, what?: Record<string, string>): void => {
    if (!st) return;
    st.g = (st.g ?? 0) + 1;
    push(what ? ["F", at(), kind, what] : ["F", at(), kind]);
  };
  /** A text of an error or a finding as recorded. `file`: it names a script's file, whose hash is no secret. */
  const said = (v: unknown, n: number, file = false): string => {
    if (typeof v !== "string") return "";
    // an error's text may quote what was typed, also as an address has it
    let s = cap(v, 2_000).replace(/[^\s/?#&=]+/g, (m) => (m.indexOf("%") >= 0 && typedText.at(plain(m), 1).length ? maskTyped(m, false) : m));
    s = blot(s, typedText.at(s, 1));
    s = hidePairs(s).replace(/([?&#][^=&#\s"]+)=([^&#\s"]*)/g, "$1=…").replace(/eyJ[\w.=-]{13,}/g, HIDDEN);
    return cap(maskTextValue(file ? s : hideTokens(s), false), n);
  };
  /**
   * An error's place, `app-4f2a.js:120`. An inline script's is the last part of the page's address instead, and that
   * is a one-time link's secret on such a page: it is read as the part after `/verify/` is.
   */
  const place = (source: unknown): string => {
    const v = typeof source === "string" ? cap(source, 2_000) : "";
    if (/\.(?:[cm]?[jt]sx?|vue|svelte|html?|php|aspx?|jsp)(?![\w-])/i.test(v)) return said(v, 80, true);
    const end = v.search(/:\d+$|[?#]/);
    const name = end < 0 ? v : v.slice(0, end);
    return said(cleanPath("/verify/" + name).slice(8) + v.slice(name.length), 80);
  };
  const onClick = (e: Event): void => {
    if (e.isTrusted === false) return;
    const m = e as MouseEvent;
    const x = Math.round(m.clientX);
    const y = Math.round(m.clientY);
    const target = e.target as Node | null;
    let tid = 0;
    let hit: Node | null = null;
    for (let n: Node | null = target; n && !tid; n = n.parentNode) {
      tid = ids.get(n) ?? 0;
      if (tid) hit = n;
    }
    if (st) st.c = (st.c ?? 0) + 1;
    // where in the recorded element the click landed, in thousandths of its width and height: a heatmap puts it on
    // that element whatever the visitor's screen was
    let fx = -1;
    let fy = -1;
    try {
      const r = (hit as Element | null)?.getBoundingClientRect?.();
      if (r && r.width > 0 && r.height > 0) {
        fx = Math.min(1000, Math.max(0, Math.round(((m.clientX - r.left) / r.width) * 1000)));
        fy = Math.min(1000, Math.max(0, Math.round(((m.clientY - r.top) / r.height) * 1000)));
      }
    } catch {
      /* no offsets */
    }
    push(fx >= 0 ? ["C", at(), x, y, tid, fx, fy] : ["C", at(), x, y, tid]);
    const now = clock.now();
    clicks = clicks.filter((c) => now - c.t <= RAGE_MS && Math.abs(c.x - x) <= RAGE_PX && Math.abs(c.y - y) <= RAGE_PX);
    clicks.push({ t: now, x, y });
    if (clicks.length >= RAGE_CLICKS) {
      if (!rageOn) flag("rage");
      rageOn = true;
    } else rageOn = false;
  };
  const scrollAt = new Map<number, number>();
  const scrollTimers = new Map<number, unknown>();
  const onScroll = (e: Event): void => {
    const t = e.target as (Element & { scrollLeft?: number; scrollTop?: number }) | Document | null;
    const isDoc = !t || t === doc || t === (doc.documentElement as unknown) || t === (doc.scrollingElement as unknown);
    const sid = isDoc ? 0 : ids.get(t as Node);
    if (sid === undefined) return;
    const emit = (): void => {
      scrollAt.set(sid, clock.now());
      if (isDoc) push(["W", at(), 0, Math.round(g.scrollX ?? 0), Math.round(g.scrollY ?? 0)]);
      else {
        const el = t as Element & { scrollLeft: number; scrollTop: number };
        push(["W", at(), sid, Math.round(el.scrollLeft), Math.round(el.scrollTop)]);
      }
    };
    if (clock.now() - (scrollAt.get(sid) ?? -Infinity) >= SCROLL_MS) emit();
    else if (!scrollTimers.has(sid)) {
      scrollTimers.set(
        sid,
        later(() => {
          scrollTimers.delete(sid);
          emit();
        }, SCROLL_MS),
      );
    }
  };
  let resizeTimer: unknown = null;
  const onResize = (): void => {
    if (resizeTimer !== null) return;
    resizeTimer = later(() => {
      resizeTimer = null;
      push(["V", at(), Math.round(g.innerWidth ?? 0), Math.round(g.innerHeight ?? 0)]);
    }, RESIZE_MS);
  };
  const onInput = (e: Event): void => {
    const el = e.target as Element | null;
    if (!el) return;
    // the field itself when it is inside a custom element; what a script put there as well (a password manager, dictation)
    learn((e.composedPath?.()[0] ?? el) as Element, null, new Set());
    if (e.isTrusted === false) return;
    const v = ids.get(el);
    if (v === undefined) return;
    const tag = (el.localName || "").toLowerCase();
    if (tag === "select") push(["I", at(), v, (el as HTMLSelectElement).selectedIndex]);
    else if (tag === "input" && /^(checkbox|radio)$/i.test((el as HTMLInputElement).type)) push(["I", at(), v, (el as HTMLInputElement).checked === true]);
    else if (isField(tag)) push(["I", at(), v, typed(el)]);
    // an editor's text comes from the observer, as dots (recordOf)
  };
  /**
   * What is pasted or dropped, for an app that takes it itself and puts it on the page without any field having held
   * it. Not in a secret field or one the app shows; a drop only where text is typed, since a page's own cards drop too.
   */
  const onGive = (e: Event): void => {
    const el = (e.composedPath?.()[0] ?? e.target) as Element | null;
    const on = el?.nodeType === 1 ? el : (el?.parentElement ?? null);
    const level = on && isField(on.localName) ? (secretField(on) ? 3 : 2) : levelOf(on);
    // a component that keeps its field to itself (a closed shadow root): it may be a password's, which is never read
    if (on && on.localName.indexOf("-") > 0 && !on.shadowRoot && level !== 2) return;
    if (level === 3 || unmasked(on) || (e.type === "drop" && level !== 2)) return;
    const data = (e as ClipboardEvent).clipboardData ?? (e as DragEvent).dataTransfer;
    typedText.saw({}, String(data?.getData("text/plain") ?? ""));
  };
  // ------------------------------------------------------------------ paint timings
  // The first and the largest contentful paint of every page view, as the browser's own entries give them
  // (LIVE-WATCH.md section 10). View 0 is the page load; each page change inside the app that the browser measures (a
  // soft navigation) is the next view. A view the tab was hidden in before it painted reports nothing: a background
  // tab paints late for no reason of the page's.
  const views: View[] = [];
  const perfObservers: { disconnect(): void }[] = [];
  /** When the tab went hidden, on the page's own timeline. */
  const hides: number[] = [];
  /** Paints of a page change whose own entry has not come yet. */
  let orphans: PerfEntry[] = [];
  let vitalsTimer: unknown = null;
  const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const pathOf = (url: unknown): string | null => {
    const m = typeof url === "string" ? /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(url) : null;
    return m ? m[1] || "/" : null;
  };
  const navEntry = (): PerfEntry | undefined => {
    try {
      return g.performance?.getEntriesByType?.("navigation")[0];
    } catch {
      return undefined;
    }
  };
  /** A prerendered page counts from the moment it was shown. */
  const activation = (): number => Math.max(0, fin(navEntry()?.activationStart) ?? 0);
  const hiddenIn = (from: number, to: number): boolean => hides.some((h) => h >= from && h < to);
  const cleanUrl = (u: string): string => {
    if (!u) return "";
    const scheme = /^(data|blob):/i.exec(u);
    return scheme ? scheme[0]!.toLowerCase() : cap(maskTextValue(cleanSource(u.split(/[?#]/, 1)[0]!, 0, inAddress), false), 300);
  };
  const takeLargest = (vw: View, e: PerfEntry, value: number): void => {
    const el = e.element ?? null;
    // nothing of an element the app keeps out of recordings but its tag
    const kept = !!el && !closest(el, "[data-genclass-ignore],[data-genclass-block]");
    vw.lcp = value;
    vw.el = el;
    vw.tag = el ? cap((el.localName || "").toLowerCase(), 40) : "";
    // in an editor a name is made of what is typed
    const host = hostOf(el);
    const name = el && kept && (!host || host === el || levelOf(el, host) < 2) ? elementName(el) : "";
    vw.key = name && cap(maskTextValue(hideTokens(blot(name, typedText.at(name))), false), 120);
    vw.raw = (kept || !el) && typeof e.url === "string" ? e.url : "";
    vw.url = cleanUrl(vw.raw);
    vw.size = Math.max(0, Math.round(fin(e.size) ?? 0));
  };
  /** One view as it is sent, or null while it has no paint. */
  const viewOut = (vw: View): Record<string, unknown> | null => {
    if (vw.fcp === null && vw.lcp === null) return null;
    const o: Record<string, unknown> = { n: st?.n ?? 1, v: vw.v, r: vw.r };
    if (vw.fcp !== null) o.fcp = Math.round(vw.fcp);
    if (vw.lcp !== null) {
      o.lcp = Math.round(vw.lcp);
      const eid = vw.el ? ids.get(vw.el) : undefined;
      if (eid !== undefined) o.el = eid;
      if (vw.tag) o.tag = vw.tag;
      if (vw.key) o.key = vw.key;
      if (vw.url) o.url = vw.url;
      if (vw.size) o.size = vw.size;
    }
    if (vw.v > 0) {
      o.ts = Math.max(0, Math.round((typeof origin0 === "number" ? origin0 : 0) + vw.start - (st?.t0 ?? 0)));
      return o;
    }
    const nav = navEntry();
    const first = nav ? fin(nav.responseStart) : null;
    if (!nav || first === null || first <= 0) return o;
    const act = activation();
    const ttfb = Math.max(0, first - act);
    o.ttfb = Math.round(ttfb);
    if (typeof nav.type === "string" && /^(navigate|reload|back_forward|prerender)$/.test(nav.type)) o.nt = nav.type;
    if (vw.lcp !== null) {
      // the largest paint's time in parts (web.dev, "Optimize LCP"): the wait for the page, the wait before its image
      // was asked for, the image's download, and the wait until it was drawn
      let res: PerfEntry | undefined;
      try {
        if (vw.raw) res = g.performance?.getEntriesByName?.(vw.raw, "resource")[0];
      } catch {
        /* no entry */
      }
      const asked = Math.max(ttfb, res ? (fin(res.requestStart) || fin(res.startTime) || 0) - act : 0);
      const got = Math.min(vw.lcp, Math.max(asked, res ? (fin(res.responseEnd) ?? 0) - act : 0));
      o.rd = Math.max(0, Math.round(asked - ttfb));
      o.rl = Math.max(0, Math.round(got - asked));
      o.ed = Math.max(0, Math.round(vw.lcp - got));
    }
    return o;
  };
  const sendVitals = (now: boolean): void => {
    if (vitalsTimer !== null) {
      clock.clearTimeout(vitalsTimer);
      timers.delete(vitalsTimer);
      vitalsTimer = null;
    }
    // while the page is being copied its elements have no numbers yet
    if (!now && snapping) return vitalsSoon();
    for (const vw of views) {
      const o = viewOut(vw);
      const sig = o ? JSON.stringify(o) : "";
      if (!o || sig === vw.sent) continue;
      vw.sent = sig;
      push(["T", at(), o]);
    }
  };
  const vitalsSoon = (): void => {
    if (vitalsTimer !== null || stopped) return;
    vitalsTimer = later(() => {
      vitalsTimer = null;
      sendVitals(false);
    }, VITALS_MS);
  };
  const onPaint = (e: PerfEntry): void => {
    const vw = views[0];
    if (!vw || vw.fcp !== null || e.name !== "first-contentful-paint") return;
    const act = activation();
    if (hiddenIn(act, e.startTime)) return;
    vw.fcp = Math.max(0, e.startTime - act);
    vitalsSoon();
  };
  const onLargest = (e: PerfEntry): void => {
    const vw = views[0];
    const act = activation();
    if (!vw || hiddenIn(act, e.startTime)) return;
    takeLargest(vw, e, Math.max(0, e.startTime - act));
    vitalsSoon();
  };
  /** A paint after an interaction: it belongs to the page change that interaction began. */
  const onInteractionPaint = (e: PerfEntry): void => {
    const vw = views.find(
      (x) => x.v > 0 && ((x.iid !== undefined && x.iid !== 0 && x.iid === e.interactionId) || (x.nav !== undefined && x.nav === e.navigationId)),
    );
    if (!vw) {
      if (orphans.length < 20) orphans.push(e);
      return;
    }
    const inner = e.largestContentfulPaint ?? e;
    let t: number | null = null;
    for (const v of [e.presentationTime, e.paintTime, inner.renderTime, inner.loadTime, e.renderTime, e.loadTime]) {
      const n = fin(v);
      if (t === null && n !== null && n > 0) t = n;
    }
    if (t === null) {
      const s0 = fin(e.startTime);
      const d = fin(e.duration) ?? 0;
      t = s0 === null ? null : s0 > vw.start ? s0 : d > 0 ? s0 + d : null;
    }
    if (t === null || t < vw.start || hiddenIn(vw.start, t)) return;
    const value = t - vw.start;
    const size = fin(inner.size) ?? fin(e.size) ?? 0;
    if (vw.fcp === null || value < vw.fcp) vw.fcp = value;
    if (vw.lcp !== null && size < vw.size) return;
    takeLargest(vw, { startTime: t, element: inner.element ?? e.element, url: inner.url ?? e.url, size }, value);
    vitalsSoon();
  };
  const onSoftNavigation = (e: PerfEntry): void => {
    const start = fin(e.startTime);
    if (start === null || views.length > MAX_SOFT || views.some((vw) => vw.v > 0 && vw.start === start)) return;
    const path = pathOf(e.name);
    const vw: View = {
      v: views.length,
      r: path !== null ? routeOf(path) : routeNow(),
      fcp: null,
      lcp: null,
      el: null,
      tag: "",
      key: "",
      url: "",
      raw: "",
      size: 0,
      start,
      iid: e.interactionId,
      nav: e.navigationId,
      sent: "",
    };
    const shown = fin(e.presentationTime) ?? fin(e.paintTime);
    const first = shown !== null && shown >= start ? shown - start : fin(e.duration);
    if (first !== null && first > 0 && !hiddenIn(start, start + first)) vw.fcp = first;
    views.push(vw);
    const waiting = orphans;
    orphans = [];
    for (const x of waiting) onInteractionPaint(x);
    try {
      const largest = e.getLargestInteractionContentfulPaint?.();
      if (largest) onInteractionPaint({ ...largest, element: largest.element, interactionId: largest.interactionId ?? e.interactionId, navigationId: largest.navigationId ?? e.navigationId, startTime: largest.startTime });
    } catch {
      /* this browser has no such method */
    }
    if (vw.fcp !== null || vw.lcp !== null) vitalsSoon();
  };
  const startPaints = (): void => {
    const PO = g.PerformanceObserver;
    const types = PO?.supportedEntryTypes;
    if (typeof PO !== "function" || !types) return;
    const path = pathOf(navEntry()?.name);
    views.push({ v: 0, r: path !== null ? routeOf(path) : routeNow(), fcp: null, lcp: null, el: null, tag: "", key: "", url: "", raw: "", size: 0, start: 0, sent: "" });
    try {
      for (const e of g.performance?.getEntriesByType?.("visibility-state") ?? []) if (e.name === "hidden") hides.push(e.startTime);
    } catch {
      /* no such entries */
    }
    // hidden now, and the browser does not say since when: since the start
    if (!hides.length && doc.visibilityState === "hidden") hides.push(activation());
    const watch = (type: string, fn: (e: PerfEntry) => void): void => {
      if (!types.includes(type)) return;
      try {
        const ob = new PO((list) => {
          if (stopped) return;
          try {
            for (const e of list.getEntries()) fn(e);
          } catch {
            /* never into the app */
          }
        });
        ob.observe({ type, buffered: true });
        perfObservers.push(ob);
      } catch {
        /* this browser does not report it */
      }
    };
    watch("paint", onPaint);
    watch("largest-contentful-paint", onLargest);
    if (types.includes("soft-navigation")) {
      watch("soft-navigation", onSoftNavigation);
      watch("interaction-contentful-paint", onInteractionPaint);
    }
  };

  // Leaving fires pagehide, then visibilitychange: once the page is going, nothing more is queued (a fetch started
  // then would be cut off and its chunk number lost). A hidden tab may never come back (phones), so its chunk goes by
  // sendBeacon too.
  const onVisibility = (): void => {
    if (leaving) return;
    const hidden = doc.visibilityState === "hidden";
    if (hidden) {
      if (hides.length < 50) hides.push(clock.now());
      sendVitals(true);
    }
    push(["H", at(), hidden ? 1 : 0]);
    if (hidden) void flush(true);
  };
  const onPageHide = (): void => {
    if (leaving) return;
    sendVitals(true);
    leaving = true;
    push(["X", at()]);
    void flush(true, true);
  };
  const onPageShow = (e: Event): void => {
    // back from the back/forward cache: the same page, still recorded
    if ((e as PageTransitionEvent).persisted && leaving) {
      leaving = false;
      push(["H", at(), 0]);
    }
  };
  const guard =
    (fn: (e: Event) => void) =>
    (e: Event): void => {
      try {
        if (!stopped) fn(e);
      } catch {
        /* never into the app */
      }
    };
  const listeners: [EventTarget, string, (e: Event) => void, AddEventListenerOptions][] = (
    [
    [g as unknown as EventTarget, "pointermove", onMove, { capture: true, passive: true }],
    [g as unknown as EventTarget, "click", onClick, { capture: true, passive: true }],
    [doc, "scroll", onScroll, { capture: true, passive: true }],
    [g as unknown as EventTarget, "resize", onResize, { passive: true }],
    [doc, "input", onInput, { capture: true, passive: true }],
    [doc, "change", onInput, { capture: true, passive: true }],
    [doc, "paste", onGive, { capture: true, passive: true }],
    [doc, "drop", onGive, { capture: true, passive: true }],
    [doc, "visibilitychange", onVisibility, { passive: true }],
    [g as unknown as EventTarget, "pagehide", onPageHide, { passive: true }],
    [g as unknown as EventTarget, "pageshow", onPageShow, { passive: true }],
  ] as [EventTarget, string, (e: Event) => void, AddEventListenerOptions][]
  ).map(([t, type, fn, o]) => [t, type, guard(fn), o]);

  // CSS-in-JS rules (insertRule / deleteRule on a recorded <style>)
  const proto = g.CSSStyleSheet?.prototype as (CSSStyleSheet & Record<string, unknown>) | undefined;
  const origInsert = proto?.insertRule;
  const origDelete = proto?.deleteRule;
  let wrapInsert: ((this: CSSStyleSheet, rule: string, index?: number) => number) | null = null;
  let wrapDelete: ((this: CSSStyleSheet, index: number) => void) | null = null;
  const patchSheets = (): void => {
    if (!proto || typeof origInsert !== "function" || typeof origDelete !== "function") return;
    wrapInsert = function (this: CSSStyleSheet, rule: string, index?: number): number {
      // eslint-disable-next-line prefer-rest-params
      const r = (origInsert as (...a: unknown[]) => number).apply(this, arguments as unknown as unknown[]);
      try {
        const v = stopped ? undefined : (sheets.get(this) ?? (this.ownerNode ? ids.get(this.ownerNode) : undefined));
        if (v !== undefined) push(["Ri", at(), v, r, styles(cap(String(rule), MAX_ATTR * 4))]);
      } catch {
        /* never into the app */
      }
      return r;
    };
    wrapDelete = function (this: CSSStyleSheet, index: number): void {
      // eslint-disable-next-line prefer-rest-params
      (origDelete as (...a: unknown[]) => void).apply(this, arguments as unknown as unknown[]);
      try {
        const v = stopped ? undefined : (sheets.get(this) ?? (this.ownerNode ? ids.get(this.ownerNode) : undefined));
        if (v !== undefined) push(["Rd", at(), v, index]);
      } catch {
        /* never into the app */
      }
    };
    try {
      proto.insertRule = wrapInsert;
      proto.deleteRule = wrapDelete;
    } catch {
      wrapInsert = wrapDelete = null;
    }
  };
  const unpatchSheets = (): void => {
    try {
      if (proto && wrapInsert && proto.insertRule === wrapInsert) proto.insertRule = origInsert!;
      if (proto && wrapDelete && proto.deleteRule === wrapDelete) proto.deleteRule = origDelete!;
    } catch {
      /* leave it: the wrappers check `stopped` */
    }
  };

  const offEvent = rt.on("event", (e: RtEvent) => {
    try {
      if (e.kind === "nav") push(["U", at(), routeNow()]);
      else if (e.kind === "error") {
        const m = ctx.maskText ? said(e.name, 60) : said(e.data?.message, 160) || said(e.name, 60);
        const s = place(e.data?.source);
        flag("error", { ...(m ? { m } : {}), ...(s ? { s } : {}) });
      }
    } catch {
      /* ignore */
    }
  });
  const offDetect = rt.on("detect", (x) => {
    try {
      const d = rt.told(x, "detect");
      if (!d) return;
      const w = ctx.maskText ? "" : said(d?.subject, 120);
      flag("finding", { ...(typeof d?.diagnosis === "string" ? { d: cap(d.diagnosis, 40) } : {}), ...(w ? { w } : {}), ...(d?.detection === "possible" ? { p: "1" } : {}) });
    } catch {
      /* ignore */
    }
  });

  // a live fix that ran ("G"): what was wrong and what GenClass did, by name, so the dashboard can show the moment. Not
  // a flag: it is no problem of the visit, and a player that does not know it passes over it.
  const offAct = rt.on("act", (a) => {
    try {
      if (!a?.ok || typeof a.action !== "string") return;
      const d = rt.explain(a.id)?.decision.diagnosis;
      push(["G", at(), { a: cap(a.action, 40), ...(typeof d === "string" ? { d: cap(d, 40) } : {}) }]);
    } catch {
      /* ignore */
    }
  });

  // ------------------------------------------------------------------ lifecycle
  const finish = (reason: string): void => {
    if (stopped) return;
    stopped = true;
    teardown();
    ctx.done(reason);
  };
  const teardown = (): void => {
    try {
      mo?.disconnect();
    } catch {
      /* ignore */
    }
    mo = null;
    for (const ob of perfObservers.splice(0)) {
      try {
        ob.disconnect();
      } catch {
        /* ignore */
      }
    }
    for (const [t, type, fn, o] of listeners) {
      try {
        t.removeEventListener(type, fn, o);
      } catch {
        /* ignore */
      }
    }
    for (const h of timers) clock.clearTimeout(h);
    timers.clear();
    unpatchSheets();
    offEvent();
    offDetect();
    offAct();
  };

  const begin = (): void => {
    try {
      run();
    } catch {
      finish("error");
    }
  };
  const run = (): void => {
    if (stopped) return;
    id = st!.r;
    st!.n = (st!.n ?? 0) + 1;
    st!.l = wall();
    store(st);
    try {
      mo = new g.MutationObserver!((list) => {
        try {
          // also while the page is being copied: the next slice may come to the preview
          learnFrom(list);
          mutations(list);
        } catch {
          /* never into the app */
        }
      });
      mo.observe(doc, { childList: true, subtree: true, attributes: true, characterData: true });
    } catch {
      return finish("unsupported");
    }
    for (const [t, type, fn, o] of listeners) {
      try {
        t.addEventListener(type, fn, o);
      } catch {
        /* ignore */
      }
    }
    patchSheets();
    try {
      startPaints();
    } catch {
      /* no paint timings */
    }
    try {
      ((g as unknown as { console?: Console }).console ?? (globalThis as { console?: Console }).console)?.info?.(WATCH_NOTICE);
    } catch {
      /* ignore */
    }
    snapshot();
  };

  // a recording this tab started earlier continues; a new one asks the collector whether the app's plan records it
  const prev = read();
  const now = wall();
  if (prev && now - prev.l <= IDLE_MS && now - prev.t0 <= MAX_RECORDING_MS) {
    if (prev.r === "-") {
      stopped = true;
      teardownLight();
      ctx.done("sampled-out");
    } else {
      st = prev;
      begin();
    }
  } else {
    const b = g.crypto?.getRandomValues?.(new Uint8Array(1));
    const r = randomId(g);
    if (!r || !b) {
      stopped = true;
      teardownLight();
      ctx.done("no-crypto");
    } else if (ctx.sample < 1 && b[0]! / 256 >= ctx.sample) {
      store({ r: "-", t0: now, s: 0, l: now, n: 0 });
      stopped = true;
      teardownLight();
      ctx.done("sampled-out");
    } else {
      const f = ctx.senders.fetch;
      const ask: Promise<{ rec?: unknown; live?: unknown } | null> = f
        ? f(`${ctx.endpoint}/ok?t=${encodeURIComponent(ctx.token ?? "")}`, { credentials: "omit", mode: "cors", referrerPolicy: "no-referrer" }).then(
            (x) => (x.ok ? (x.json() as Promise<{ rec?: unknown; live?: unknown }>) : null),
            () => null,
          )
        : Promise.resolve(null);
      ask.then(
        (ok) => {
          if (stopped) return;
          if (!ok || ok.rec !== true) {
            stopped = true;
            teardownLight();
            return ctx.done(ok ? "plan" : "unavailable");
          }
          live = ok.live === true;
          st = { r, t0: wall(), s: 0, l: wall(), n: 0, u: routeNow(), c: 0, g: 0 };
          begin();
        },
        () => {
          stopped = true;
          teardownLight();
          ctx.done("unavailable");
        },
      );
    }
  }
  function teardownLight(): void {
    try {
      offEvent();
      offDetect();
      offAct();
    } catch {
      /* ignore */
    }
  }

  return {
    get id() {
      return id;
    },
    at,
    stop(forget: boolean) {
      forgot = forget;
      if (!stopped) {
        if (!forget && st && buf.length) void flush(true, true);
        stopped = true;
        teardown();
      }
      buf = [];
      if (forget) store(null);
    },
  };
}
