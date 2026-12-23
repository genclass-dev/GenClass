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
//   a password, card or one-time-code field (isSensitiveField: not even the length), the query string or fragment.
//   Typed values are dots of the same length (at most 24) unless the field or an ancestor has data-genclass-unmask;
//   text under data-genclass-mask (or every text with maskText) is dots; data-genclass-block keeps only the box;
//   e-mail addresses and runs of 9 or more digits in any text, a phone number's bracketed area code included, are dots.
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
const URL_ATTR = new Set(["href", "src", "action", "formaction", "xlink:href", "poster", "data"]);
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
  const routeNow = (): string => ctx.route(g.location?.pathname) ?? "/";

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

  const later = (fn: () => void, ms: number): unknown => {
    const h = clock.setTimeout(() => {
      timers.delete(h);
      if (!stopped) fn();
    }, ms);
    timers.add(h);
    return h;
  };
  const idle = (fn: () => void): void => {
    const ric = g.requestIdleCallback;
    if (typeof ric === "function") {
      try {
        ric.call(g, () => void (!stopped && fn()), { timeout: 500 });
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
  const ignoredEl = (el: Element): boolean => el.hasAttribute("data-genclass-ignore");
  const closest = (el: Element | null, sel: string): boolean => {
    try {
      return !!el?.closest?.(sel);
    } catch {
      return false;
    }
  };
  const secretField = (el: Element): boolean => {
    try {
      return ctx.sensitive(el);
    } catch {
      return true;
    }
  };
  /** A field's current value as recorded. */
  const typed = (el: Element): string => {
    const v = (el as HTMLInputElement).value ?? "";
    if (secretField(el)) return "";
    if (closest(el, "[data-genclass-unmask]")) return cap(maskTextValue(v, false), 200);
    return maskTyped(v, false);
  };
  /** One attribute as recorded, or undefined to leave it out. */
  const attrValue = (el: Element, tag: string, name: string, v: string): string | undefined => {
    const n = name.toLowerCase();
    if (n.startsWith("on") || DROP_ATTR.has(n)) return undefined;
    if (URL_ATTR.has(n) && /^\s*(javascript|vbscript):/i.test(v)) return undefined;
    if (tag === "input" || tag === "textarea") {
      if (n === "value") return (el as HTMLInputElement).type === "hidden" ? undefined : typed(el);
    }
    if (tag === "iframe" && n === "src") return undefined;
    if ((tag === "video" || tag === "audio" || tag === "source" || tag === "track") && (n === "src" || n === "autoplay")) return undefined;
    if (tag === "meta" && n === "content" && /refresh/i.test(el.getAttribute("http-equiv") ?? "")) return undefined;
    if ((n === "src" || n === "href" || n === "srcset") && v.startsWith("data:")) return v.length > MAX_DATA_URL ? "" : v;
    if (n === "style") return cap(v, MAX_ATTR * 4);
    // words a person reads (or an app stored on the element): masked like text
    if (n === "title" || n === "alt" || n === "aria-label" || n === "placeholder") return cap(maskTextValue(v, ctx.maskText || closest(el, "[data-genclass-mask]")), MAX_ATTR);
    if (n.startsWith("data-") || n === "value") return cap(maskTextValue(v, false), MAX_ATTR);
    return cap(v, MAX_ATTR);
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
        const t = rules[i]!.cssText;
        size += t.length + 1;
        if (size > MAX_SHEET) return;
        parts.push(t);
      }
      const css = parts.join("\n");
      const href = sheet.href ?? el.href ?? "";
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
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      const v = attrValue(el, tag, a.name, a.value);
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
            const r = sheet.cssRules[i]!.cssText;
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
  /** The record of one node, or null when it is not recorded (and its subtree neither). */
  const recordOf = (n: Node, pid: number): NodeRecord | null => {
    if (n.nodeType === 3) {
      const p = n.parentNode as Element | null;
      const ptag = p?.localName ?? "";
      let text = n.nodeValue ?? "";
      if (ptag === "style") text = cap(text, MAX_CSS);
      else if (ptag === "textarea") text = maskTyped(text, p ? secretField(p) : true);
      else text = cap(maskTextValue(text, ctx.maskText || closest(p, "[data-genclass-mask]")), MAX_TEXT);
      return [nid(n), pid, 3, text];
    }
    if (n.nodeType !== 1) return null;
    const el = n as Element;
    const tag = (el.localName || el.nodeName || "").toLowerCase();
    if (!tag || SKIP.has(tag) || ignoredEl(el)) return null;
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
  const descend = (r: NodeRecord, n: Node): boolean => r[2] !== 3 && !(n as Element).hasAttribute?.("data-genclass-block") && (r[3] as string) !== "iframe";

  /** A subtree's records in document order, synchronously (mutations); null past `max` nodes. */
  const subtree = (root: Node, pid: number, max: number): NodeRecord[] | null => {
    const out: NodeRecord[] = [];
    const stack: [Node, number][] = [[root, pid]];
    while (stack.length) {
      const [n, p] = stack.pop()!;
      const r = recordOf(n, p);
      if (!r) continue;
      out.push(r);
      if (out.length > max) return null;
      if (descend(r, n)) for (let c = n.lastChild; c; c = c.previousSibling) stack.push([c, r[0]]);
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
      `u=${encodeURIComponent(st?.u ?? routeNow())}`,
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
  const flush = async (beacon: boolean, end = false): Promise<void> => {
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
    snapping = true;
    sheetBytes = 0;
    pendingKeys = [];
    const out: NodeRecord[] = [];
    const stack: [Node, number][] = [[root, 0]];
    const meta = {
      w: Math.round(g.innerWidth ?? 0),
      h: Math.round(g.innerHeight ?? 0),
      // the base for relative URLs: the page's origin and path, e-mail-like parts as dots, never the query
      url: (() => {
        const l = g.location;
        return l ? `${l.origin}${maskTextValue(l.pathname, false)}` : "";
      })(),
      route: routeNow(),
      dev: device,
      dpr: g.devicePixelRatio ?? 1,
      load: st?.n ?? 1,
      // a fresh copy of the same page (COPY_AFTER), not a page load
      ...(fresh ? { again: 1 } : {}),
    };
    const step = (): void => {
      if (stopped) return;
      const until = clock.now() + SLICE_MS;
      while (stack.length) {
        if (clock.now() > until) return idle(step);
        const [n, pid] = stack.pop()!;
        // moved or removed since it was queued: the observer's records bring it where it is now
        if (pid && ids.get(n.parentNode as Node) !== pid) continue;
        const r = recordOf(n, pid);
        if (!r) continue;
        out.push(r);
        if (out.length > MAX_NODES) {
          snapping = false;
          return finish("too-big");
        }
        if (descend(r, n)) for (let c = n.lastChild; c; c = c.previousSibling) stack.push([c, r[0]]);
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
    idle(step);
  };

  /** One observer batch as one "M" event: removes, inserts (subtrees), attributes, texts. */
  const mutations = (list: MutationRecord[]): void => {
    if (stopped) return;
    if (snapping) {
      pendingRecords.push(...list);
      return;
    }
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
      if (!p || !n.isConnected || !ids.has(p) || (p as Element).hasAttribute?.("data-genclass-block")) continue;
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
      if (!el.isConnected || added.has(el)) continue;
      const v = ids.get(el)!;
      const tag = (el.localName || "").toLowerCase();
      for (const name of names) {
        const raw = el.getAttribute(name);
        const val = raw === null ? null : attrValue(el, tag, name, raw);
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
  const said = (v: unknown, n: number): string => (typeof v === "string" ? cap(maskTextValue(v.replace(/([?&#][^=&#\s"]+)=([^&#\s"]*)/g, "$1=…"), false), n) : "");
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
    if (!el || e.isTrusted === false) return;
    const v = ids.get(el);
    if (v === undefined) return;
    const tag = (el.localName || "").toLowerCase();
    if (tag === "select") push(["I", at(), v, (el as HTMLSelectElement).selectedIndex]);
    else if (tag === "input" && /^(checkbox|radio)$/i.test((el as HTMLInputElement).type)) push(["I", at(), v, (el as HTMLInputElement).checked === true]);
    else if (tag === "input" || tag === "textarea") push(["I", at(), v, typed(el)]);
    else if ((el as HTMLElement).isContentEditable) {
      /* the observer records the text */
    }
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
    return scheme ? scheme[0]!.toLowerCase() : cap(maskTextValue(u.split(/[?#]/)[0]!, false), 300);
  };
  const takeLargest = (vw: View, e: PerfEntry, value: number): void => {
    const el = e.element ?? null;
    // nothing of an element the app keeps out of recordings but its tag
    const kept = !!el && !closest(el, "[data-genclass-ignore],[data-genclass-block]");
    vw.lcp = value;
    vw.el = el;
    vw.tag = el ? cap((el.localName || "").toLowerCase(), 40) : "";
    vw.key = el && kept ? cap(maskTextValue(elementName(el), false), 120) : "";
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
      r: path !== null ? (ctx.route(path) ?? "/") : routeNow(),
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
    views.push({ v: 0, r: path !== null ? (ctx.route(path) ?? "/") : routeNow(), fcp: null, lcp: null, el: null, tag: "", key: "", url: "", raw: "", size: 0, start: 0, sent: "" });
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
        if (v !== undefined) push(["Ri", at(), v, r, cap(String(rule), MAX_ATTR * 4)]);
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
        const s = said(e.data?.source, 80);
        flag("error", { ...(m ? { m } : {}), ...(s ? { s } : {}) });
      }
    } catch {
      /* ignore */
    }
  });
  const offDetect = rt.on("detect", (d) => {
    try {
      const w = ctx.maskText ? "" : said(d?.subject, 120);
      flag("finding", { ...(typeof d?.diagnosis === "string" ? { d: cap(d.diagnosis, 40) } : {}), ...(w ? { w } : {}), ...(d?.detection === "possible" ? { p: "1" } : {}) });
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
  };

  const begin = (): void => {
    if (stopped) return;
    id = st!.r;
    st!.n = (st!.n ?? 0) + 1;
    st!.l = wall();
    store(st);
    try {
      mo = new g.MutationObserver!((list) => {
        try {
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
    } catch {
      /* ignore */
    }
  }

  return {
    get id() {
      return id;
    },
    stop(forget: boolean) {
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
