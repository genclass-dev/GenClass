// Errors observer. An uncaught error or a promise rejection nobody handles becomes an `error` trigger (the event log, the
// breaker, the "error" decision of a rollback), as before. And it gives a report line of its own: that it was thrown is a
// fact, so no model is asked and nothing is done about it (ErrorLines). What the browser would not call the app's error
// either gives no line: an error its own handler took (preventDefault, `onerror` returning true), a rejection somebody
// looks at a moment later, a request the app gave up, an extension's script, an error React's development build only
// shows the browser on its way to a boundary.

import { opPhrase, statusText } from "../situation/describe.js";
import type { ErrorInfo } from "../situation/env.js";
import type { OpRec } from "../trace/ops.js";
import type { Clock, ErrorReport } from "../types.js";
import { plural, secs, truncate } from "../util.js";

/** Lines a page load gets at most; what comes after them is only counted (rt.summary().errors). */
export const ERROR_LINES = 20;
/** The same error gives one line in this time; its `count` goes on. */
export const ERROR_AGAIN_MS = 60_000;
/** Different errors kept apart. */
const KEYS = 100;
/**
 * A rejection may still get its handler (`const p = load(); await fadeOut(); try { await p }`): it is told this long after
 * it, or when what the app may be waiting for is over: a request or a timer (of PAUSE_MS at most) that was running then.
 * After REJECTION_MAX_MS it is told in any case.
 */
export const REJECTION_MS = 750;
export const REJECTION_MAX_MS = 5000;
const PAUSE_MS = 2000;
const LOOK_MS = 125;
/** The app's timers kept at once; and how late one may fire (ms) before it counts as cleared. */
const TIMERS = 200;
const LATE_MS = 1000;
/** Rejections waiting for that at once; more are only counted. */
const OPEN = 1000;

/** No error: what a browser says where it may not say more, and a notice that says nothing went wrong. */
const NOISE = /^Script error\.?$|^ResizeObserver loop /;
/** The app gave a request up. */
const GIVEN_UP = /^(Abort|Cancel+ed)Error$/;
const EXTENSION = /^[a-z-]*-extension:|^webkit-masked-url:/;
/** A place in a stack: an address with its line and column, as every browser writes it. */
const PLACE = /[a-z-]+:\/\/\/?[^\s()]+?(?::\d+){1,2}(?=[\s)]|$)/g;
/** GenClass's own file (the script tag, or the package served as it is). */
const OWN = /(^|\/)(genclass(\.[\w-]+)*\.m?js|@genclass\/.*)$/;

export function normalizeError(error: unknown, source?: string): ErrorInfo {
  let name = "Error";
  let message = "";
  if (error instanceof Error || (typeof error === "object" && error !== null && "message" in error)) {
    const e = error as { name?: string; message?: string };
    name = e.name || "Error";
    message = String(e.message ?? "");
  } else if (typeof error === "string") message = error;
  else {
    try {
      message = JSON.stringify(error) ?? String(error);
    } catch {
      message = String(error);
    }
  }
  const key = `${name}:${message.replace(/\d+/g, "n").slice(0, 120)}`;
  const info: ErrorInfo = { name, message, raw: error, key };
  if (source) info.source = source;
  return info;
}

/** Names that say what went wrong, in an object that is no error. */
const WORDS = ["error", "code", "status", "statusText", "reason", "type", "title", "detail"];

/**
 * What was thrown, or its text when it is an object but no error: more often than not that is an answer of the server,
 * with somebody's data in it. What says what went wrong is there with its value, everything else by its name.
 */
function plain(x: unknown): unknown {
  if (typeof x !== "object" || !x || x instanceof Error || "message" in x) return x;
  if (Array.isArray(x)) return `[${plural(x.length, "item")}]`;
  const o = x as Record<string, unknown>;
  const said = WORDS.filter((k) => typeof o[k] === "string" || typeof o[k] === "number");
  return `{${[...said.map((k) => `${k}: ${o[k]}`), ...Object.keys(o).filter((k) => !said.includes(k)).slice(0, 8)].join(", ")}}`;
}

/**
 * "app.js:12:7" of "https://shop.example/js/app.js?v=3:12:7". An address without a script's name is the page's own (an
 * inline script) or another host's, and may hold a token or an e-mail address: "page:12:7", "cdn.example:12:7".
 */
function short(place: string, host?: string): string {
  const m = /^(?:[^/]*\/\/([^/]*))?(.*?)([?#].*?)?((?::\d+){1,2})$/.exec(place);
  if (!m) return "";
  const file = m[2].split("/").pop()!;
  return truncate(/\.([cm]?[jt]sx?|vue|svelte|astro|wasm)$/i.test(file) ? file : m[1] && host && m[1] !== host ? m[1] : "page", 60) + m[4];
}

const own = (place: string): boolean => OWN.test(place.replace(/([?#].*?)?(:\d+){1,2}$/, ""));

/**
 * Where it was thrown: what the browser says (`file`), unless somebody else threw it again there (its own stack does not
 * know that line). Then, and for a rejection, the first place in its stack that is not GenClass's (whose wrapper of
 * `fetch` stands before the app's call); else GenClass's.
 */
function thrownAt(error: unknown, message: string, file: string | undefined): string {
  let stack: unknown;
  try {
    stack = (error as { stack?: unknown } | null)?.stack;
  } catch {
    /* a getter of the app's */
  }
  let places: string[] = [];
  if (typeof stack === "string") {
    const at = message ? stack.indexOf(message) : -1;
    places = stack.slice(at < 0 ? 0 : at + message.length, 8000).match(PLACE) ?? [];
  }
  const line = file?.replace(/:\d+$/, ":");
  if (file && !own(file) && (!places.length || places.some((p) => p.startsWith(line!)))) return file;
  return places.find((p) => !own(p)) || file || places[0] || "";
}

/**
 * React 16 to 18, development build: it runs a component or a handler inside an event of its own, so that the browser
 * tells of an error before a boundary has it. What nobody takes is thrown again afterwards, and that is the one to tell.
 * (While `callCallback` still runs it is another error, of a listener of the page's own that the handler set off.)
 */
function rehearsed(): boolean {
  const [above, below] = (new Error().stack ?? "").split("invokeGuardedCallback");
  return below !== undefined && !above.includes("callCallback");
}

/** What an error came after: the operation it was thrown under and the visitor's action, else the last ones before it. */
export interface Before {
  op: OpRec | null;
  after: OpRec[];
  /** GenClass's action on one of them (ActionRecord.id and name). */
  action?: { id: string; action: string } | undefined;
}

export interface ErrorHost {
  readonly clock: Clock;
  /** The page's host. */
  host(): string | undefined;
  /** Null: nothing is reported here now (paused, off, outside the functions GenClass is limited to). */
  before(now: number): Before | null;
  /** A request that was under way at `t` still is: what the app awaits first may be holding up its other handlers. */
  waiting(t: number): boolean;
  /** The app's text without what looks like a secret. */
  clean(text: string): string;
  /** `n` more (less) of them. `line`: what to say about it; else once more the same (null: past the cap). */
  tell(r: ErrorReport | null, line?: string, op?: OpRec | null, n?: number): void;
}

interface Timer {
  due: number;
}

/** Tells an error, unless it was told another way; the key it is counted under. */
type Tell = () => string | void;

export class ErrorLines {
  private seen = new Map<string, ErrorReport>();
  /** Error objects and how they came first: the app may report one itself and throw it on. */
  private told = new WeakMap<object, ErrorReport["how"]>();
  private lines = 0;
  private open = new Map<object, { t: number; timers: Timer[]; lived: number; busy: boolean; tell: Tell }>();
  private looking: unknown = null;
  /** Rejections told, until their handler comes after all. */
  private said = new WeakMap<object, string>();
  /** What the app's own listeners make of a line: no news to tell them. */
  private telling = false;
  private heard = new WeakSet<object>();
  /** The app's timers that have not fired yet. */
  private timers = new Set<Timer>();

  constructor(private readonly h: ErrorHost) {}

  /**
   * An error as it is thrown: what is known about it now, and the function that tells it (at once, or when it turns out
   * that nobody handles it). Undefined: not one to tell.
   */
  note(error: unknown, how: ErrorReport["how"], source?: string, file?: string): Tell | undefined {
    const now = this.h.clock.now();
    const e = normalizeError(plain(error));
    const at = thrownAt(error, e.message, file);
    // GenClass's own errors (rt.ask() without a model) say what they are themselves
    if (NOISE.test(e.message) || GIVEN_UP.test(e.name) || EXTENSION.test(at) || /^(GenClass|Model\w+Error$|MaxTokens)/.test(e.name)) return undefined;
    const b = this.h.before(now);
    if (!b) return undefined;
    const clean = (t: string, n: number): string => truncate(this.h.clean(t), n);
    const obj = typeof error === "object" && error !== null ? error : undefined;
    // the state of what it followed, as it was then
    const after = b.after.map((o) => ({ o, end: o.end === undefined ? " was sent" : ` ended (${statusText(o)})`, ms: Math.max(0, now - (o.end ?? o.start)) }));
    return () => {
      if (obj) {
        if ((this.told.get(obj) ?? how) !== how) return;
        this.told.set(obj, how);
      }
      if (this.telling) return this.h.tell(null);
      const place = source === undefined ? short(at, this.h.host()) : clean(source, 60);
      const key = `${e.key}|${place}`;
      const old = this.seen.get(key);
      if (old) old.count++;
      if (this.lines >= ERROR_LINES || (old ? now - old.at < ERROR_AGAIN_MS : this.seen.size >= KEYS)) {
        this.h.tell(old ?? null);
        return old && key;
      }
      this.lines++;
      const r: ErrorReport = {
        how,
        name: e.name,
        message: clean(e.message, 200),
        at: now,
        // (a button's words and a request's address are the app's text too)
        after: after.map(({ o, end, ms }) => ({ op: o.id, what: o.kind === "user" ? clean(opPhrase(o), 200) : clean(opPhrase(o), 90) + end, ms })),
        count: old?.count ?? 1,
      };
      if (place) r.source = place;
      if (b.action) r.action = b.action;
      this.seen.set(key, r);
      this.say(r, errorLine(r, this.lines >= ERROR_LINES), b.op);
      return key;
    };
  }

  private say(r: ErrorReport, line: string, op?: OpRec | null, n?: number): void {
    this.telling = true;
    try {
      this.h.tell(r, line, op, n);
    } finally {
      this.telling = false;
    }
  }

  /** What a listener of the app's gave back for an error's report: when that promise fails, nobody is told of it as a new error. */
  answered(x: unknown): void {
    if (typeof x === "object" && x) this.heard.add(x);
  }

  /** The app starts a timer that ends in `ms`; what it returns is called when the timer fires. */
  timer(ms: number): (() => void) | undefined {
    if (ms > PAUSE_MS) return undefined;
    const now = this.h.clock.now();
    const t: Timer = { due: now + ms };
    // (a cleared one never fires)
    for (const x of this.timers) {
      if (this.timers.size < TIMERS && x.due + LATE_MS > now) break;
      this.timers.delete(x);
    }
    this.timers.add(t);
    return () => void this.timers.delete(t);
  }

  /** A rejection without a handler: told unless one comes. */
  rejected(p: object, tell: Tell): void {
    if (this.heard.has(p) || this.open.size >= OPEN) return this.h.tell(null);
    this.open.set(p, { t: this.h.clock.now(), timers: [...this.timers], lived: 0, busy: false, tell });
    this.wait();
  }

  private wait(): void {
    if (this.looking) return;
    const since = this.h.clock.now();
    this.looking = this.h.clock.setTimeout(() => {
      this.looking = null;
      // (a page that comes back from the back/forward cache, or a laptop from its sleep, has not lived in the meantime)
      const lived = Math.min(this.h.clock.now() - since, 2 * LOOK_MS);
      for (const [p, o] of this.open) {
        o.lived += Math.min(lived, this.h.clock.now() - o.t);
        // (what it waited for is over: its handler comes in this moment, and the browser says so a little later)
        const was = o.busy;
        o.busy = this.h.waiting(o.t) || o.timers.some((x) => this.timers.has(x) && o.lived < x.due - o.t + LATE_MS);
        if (o.lived < REJECTION_MS || (o.lived < REJECTION_MAX_MS && (o.busy || was))) continue;
        this.open.delete(p);
        const key = o.tell();
        if (key) this.said.set(p, key);
      }
      if (this.open.size) this.wait();
    }, LOOK_MS);
  }

  /** Its handler came: nothing to tell, or what was told is taken back. */
  handled(p: object): void {
    if (this.open.delete(p)) return;
    const r = this.seen.get(this.said.get(p) ?? "");
    if (!r || !this.said.delete(p)) return;
    if (--r.count || r.handled) return this.h.tell(null, undefined, null, -1);
    r.handled = true;
    this.say(r, `[GenClass] No error after all: the promise rejection${r.source ? ` at ${r.source}` : ""} (${r.message}) was handled ${secs(this.h.clock.now() - r.at)} later.`, null, -1);
  }

  dispose(): void {
    this.open.clear();
    this.h.clock.clearTimeout(this.looking);
  }
}

const LEAD: Record<ErrorReport["how"], string> = { uncaught: "Uncaught error", rejection: "Unhandled promise rejection", reported: "The app reported an error" };

/** One line: what was thrown, where, and what it came after. */
function errorLine(r: ErrorReport, last: boolean): string {
  const what = r.message.startsWith(r.name) ? r.message : r.name === "Error" ? r.message : `${r.name}: ${r.message}`;
  const after = r.after.map((a) => `${secs(a.ms)} after ${a.what} (#${a.op})`).join(", ");
  return `[GenClass] ${LEAD[r.how]}${r.source ? ` at ${r.source}` : ""}: ${what || r.name}${/[.!?]$/.test(what) ? "" : "."}${after ? ` It came ${after}.` : ""}${r.action ? ` GenClass had acted there before it (${r.action.action}, ${r.action.id}).` : ""}${r.count > 1 ? ` Seen ${r.count} times on this page.` : ""}${last ? " Further errors on this page are only counted: rt.summary().errors." : ""}`;
}

interface ErrorSink {
  /** The event log, the breaker and the "error" decision. */
  noteError(error: unknown, info?: { source?: string }): void;
  readonly errorLines: ErrorLines;
  readonly clock: Clock;
}

export function installErrors(g: Record<string, unknown>, sink: ErrorSink): (() => void) | null {
  const t = g as unknown as EventTarget;
  if (typeof t.addEventListener !== "function") return null;
  // (nothing here may throw: it would be the next error)
  const safe = <T>(f: () => T): T | undefined => {
    try {
      return f();
    } catch {
      return undefined;
    }
  };
  const onError = (e: Event) => {
    const ev = e as ErrorEvent;
    if (typeof ev.message !== "string" && !ev.error) return; // resource load errors
    const source = ev.filename ? `${ev.filename.split("/").pop()}:${ev.lineno ?? 0}` : undefined;
    const error: unknown = ev.error ?? ev.message;
    // read before the decision, told after the page's own handlers had it
    const tell = safe(() => (rehearsed() ? undefined : sink.errorLines.note(typeof error === "string" ? error.replace(/^Uncaught /, "") : error, "uncaught", undefined, ev.filename && `${ev.filename}:${ev.lineno ?? 0}${ev.colno ? `:${ev.colno}` : ""}`)));
    if (tell) sink.clock.afterTask(() => ev.defaultPrevented || safe(tell));
    sink.noteError(error, source ? { source } : {});
  };
  const onRejection = (e: Event) => {
    const { reason, promise } = e as PromiseRejectionEvent;
    const tell = safe(() => sink.errorLines.note(reason, "rejection"));
    if (tell) sink.errorLines.rejected(promise ?? e, () => (e.defaultPrevented ? undefined : safe(tell)));
    sink.noteError(reason, { source: "unhandledrejection" });
  };
  const onHandled = (e: Event) => sink.errorLines.handled((e as PromiseRejectionEvent).promise);
  t.addEventListener("error", onError);
  t.addEventListener("unhandledrejection", onRejection);
  t.addEventListener("rejectionhandled", onHandled);
  return () => {
    t.removeEventListener("error", onError);
    t.removeEventListener("unhandledrejection", onRejection);
    t.removeEventListener("rejectionhandled", onHandled);
  };
}
