// Late answers without app state. GenClass sees the state of some apps only (atoms, Redux, observed React state); for
// the others a late answer used to be invisible: nothing conflicted, so the model was never asked. The network and
// the page itself still show it:
//
//   - order: a request that started after this one was already answered and delivered (`newer`), an older one is still
//     in flight (`older`), or a write to the same resource overlapped this read (`write`);
//   - the page: whether the newer answer's own words are on the page now, and whether answers of this endpoint replace
//     each other there or stand side by side (`shown`, `coexist`). Text is compared in memory and never sent;
//   - what happened before: late answers of this endpoint that did (`flips`), or did not (`kept`), take the newer one
//     off the page; and in order, an answer that landed when a newer one was already asked for and was shown all the
//     same, then replaced (`took`), or was not shown, or stayed next to the newer one (`left`).
//
// What happened before outlives the page (`keep`: the tab's session by default), so that the model knows it from the
// first late answer of the next page on. It never makes a swap possible there: that needs proof from this page load,
// this route and this field (`place`), because only then it was this code that gave it.
//
// Looking at the page is work on the app's main thread, so it is rationed (`page`): it takes 2 % of the time at most, an
// endpoint that teaches nothing new is looked at ever more seldom, and a page too big to read at once is not read. What
// was not looked at is no evidence, for or against.
//
// This file gathers that evidence for the model and carries out what it chooses. It decides nothing (AGENTS.md rule 2);
// it only says what can be done without hurting a correct app (`look`).
//
//   discard   the app gets the newer answer once more in place of the late one, so its callbacks run, its spinner
//             stops and the page keeps the newest data. An app that stores each answer under its own key (a query
//             cache, pages of a list, one widget per URL) would keep the wrong data under that key, so this is possible
//             only between two requests of one text field that differ in one parameter, when nothing else happened since
//             the older one, the newer answer is on the page, and this field was seen both to let a late answer take a
//             newer one off the page and to ask again for something the app already had (`fits`)
//
//   again     the late answer went through and took the newer one off the page: what it wrote over is put back
//             (redo.ts). Asked as a question of its own (`tell`), as soon as the damage is seen
//
// Three more were built and measured, and are not offered: letting the newer answer wait for the older one, and asking
// again for a read that a write overlapped, did not help on average. Keeping a late answer back is only safe until the
// next one comes that is already on its way (an app may count what is under way, or need more of an answer than it
// shows, and none of that can be seen here), and then it gains nothing.
//
// Waiting never changes the order: an answer that is still held (for its body, or over a conflict in visible state)
// goes to the app before anything newer of its endpoint does, an error or an answer of GenClass's own included, and
// before a related write is answered (`first`).

import type { ActionEffect } from "../decide/exec.js";
import type { Buffered } from "../observe/cache.js";
import type { Can, ReqMeta, SitEnv } from "../situation/env.js";
import { opLabel } from "../situation/describe.js";
import type { OpRec } from "../trace/ops.js";
import type { Clock, RtEvent } from "../types.js";
import { fnv1a, normalizePath, secs } from "../util.js";
import { MAX_TEXT, numbersIn, ODD } from "../observe/page.js";
import { Asked, type Changes, type Pair } from "./asked.js";
import { around, PUSH, wordsOn } from "./control.js";
import { fresh, paid, texts, whole } from "./look.js";
import { Redo, type Setter } from "./redo.js";
import { actionOf, hit, lg } from "./sense.js";

/** Deliveries remembered per endpoint, endpoints remembered, and for how long. */
const MAX_PER_SIG = 5;
const MAX_SIGS = 48;
const MAX_RECS = 64;
const KEEP_MS = 30_000;
const MAX_SEEN = 200;
/** Counts from earlier pages weigh at most this much: what the app does now can outvote them. */
const MAX_KEPT = 5;
/** Evidence is written this long after it changed. */
const SAVE_MS = 200;
/** Requests one operation starts together are peers of one intent, in any order. */
const FANOUT_MS = 50;
/** A write that ended this long before a read started can still be missing from it (replication, a queue). */
const WRITE_LAG_MS = 50;
/** The page is compared this long after a late answer reached the app. */
const SETTLE_MS = 120;
/** People tap about five to seven times a second at most: two presses closer than this are one gesture. */
const TAP_MS = 125;
/** Time a page gets to show an answer before its absence counts. */
const RENDER_MS = 30;
/** Asked for again within this time, with one other question between at most, an answer was not kept under its own key. */
const AGAIN_MS = 2000;
/** An answer is on the page when it shows this share of the words that only this answer has. */
const SHOWN = 0.3;
/** An answer took a place when this share of its own words is in places that held something else before. */
const TOOK = 0.5;
/** One look at the page reads no more text nodes and elements: a bigger page is not read. */
const MAX_NODES = 60_000;
/** Looks in a row that may teach nothing new about an endpoint before it is looked at more seldom, and how seldom at most. */
const IDLE = 3;
const IDLE_MS = 60_000;
const MAX_BODY_TEXT = 64_000;
const MAX_WORDS = 48;

/** What the observer of a response hands the delivery gate beyond the response itself. */
export interface LateHandle {
  op: OpRec;
  req?: ReqMeta;
  status?: number;
  /** Content type without parameters. */
  type?: string;
  /** The response body as text, when it is in memory. */
  text?: () => string | undefined;
  /** The response as it can be given to another request: undefined while its body is read, null when it cannot. */
  buffered?: () => Buffered | null | undefined;
  /** Answer the app with another response instead. False when it cannot be done. */
  swap?: (b: Buffered) => boolean;
  /** The app already has an answer, or gave the request up. */
  gone?: () => boolean;
  /** The request carries an abort signal of the app's: it hears of that also while its answer waits. */
  abortable?: boolean;
}

/** What the page is looked at for: answers that came in order, or one that came late. */
type Look = "order" | "late";

interface Rec {
  h: LateHandle;
  op: OpRec;
  t: number;
  identity: string;
  words?: string[];
  /** The page just before this answer landed, when a newer request was already in flight. */
  before?: string | null;
  /** What changed on the page as it landed, when an older request was still in flight. */
  landed?: Changes;
}

/** How answers of an endpoint treated each other on the page. */
export interface Seen {
  /** Late answers that did (flips) or did not (kept) take a newer one off the page. */
  flips: number;
  kept: number;
  /** Superseded answers in order: shown and then replaced (took), or not shown or not replaced (left). */
  took: number;
  left: number;
  /** Requests for something already answered: the app asks again instead of keeping answers by key. */
  repeat: number;
}

const NONE: Seen = { flips: 0, kept: 0, took: 0, left: 0, repeat: 0 };

export interface LateInfo {
  newer?: Rec;
  older: OpRec[];
  write?: OpRec;
  h: LateHandle;
  /** What the endpoint's earlier answers did (never this one: `flipped` is its own result). */
  seen: Seen;
  /** The page's text before this answer lands. */
  page?: string | null;
  /** After a passive delivery: the newer answer left the page and this one replaced it. */
  flipped?: boolean;
  watched?: boolean;
  /** The wait for this answer's body is over: what is still not known about it now is a reason not to act. */
  read?: boolean;
  /** Why what only Reflex does is not possible here (null: it is). */
  can: Can;
  /** The damage was seen: this is the question after the fact. */
  landed?: boolean;
  /** Ask that question (set by the runtime). */
  tell?: () => void;
}

export interface LateHost {
  env: SitEnv;
  clock: Clock;
  global: Record<string, unknown>;
  /** The user action that the runtime has recorded in this task (its listeners come first). */
  user?(): OpRec | null;
  /** What a write of the app's says (src/reflex/writes.ts). */
  says?(op: OpRec): { by: boolean; sets: boolean | undefined } | undefined;
  /** Where evidence outlives the page. `version`: of what writes it (another one's is dropped). `own`: storage calls of
   *  the runtime itself. `persist` as in learn.persist: the tab's session, or localStorage with true or "local". */
  keep?: { persist?: boolean | "local" | "session"; key: string; version: string; own<T>(kind: "local" | "session", f: (s: Storage | undefined) => T): T };
}

/** A write that a press sent, and the numbers the page showed then (null: not read). */
export interface Asking {
  op: OpRec;
  numbers: () => string[] | null;
}

const COUNTS = ["flips", "kept", "took", "left", "repeat"] as const;

/** The key answers are compared under: the endpoint, with numbered files (page1.html, page2.html) as one. */
const family = (name: string): string => name.replace(/\d+(?=(\.\w+)?(\?|$))/, "");
const isRead = (o: { method?: string }): boolean => o.method === undefined || o.method === "GET" || o.method === "HEAD";
const after = (a: OpRec, b: OpRec): boolean => a.start > b.start || (a.start === b.start && a.id > b.id);
/** Peers of one intent; without a known cause too (a page load asks for several things at once). */
const together = (a: OpRec, b: OpRec): boolean => a.cause === b.cause && Math.abs(a.start - b.start) <= FANOUT_MS;

/** Parameters that say what is done, not to what: requests that differ in one are different questions. */
const OPERATION = /^(operation(_?name|_?id)?|op|query|action|method|extensions|variables)$/i;

/** What a URL asks for apart from its values: the path, the parameter names, and the values of those that name an operation. */
function useOf(url: string | undefined): { use: string; values: string[]; names: string[] } | undefined {
  try {
    const u = new URL(url!, "http://localhost/");
    const params = [...u.searchParams];
    return {
      use: `${u.origin}${u.pathname}?${params.map(([k, v]) => (OPERATION.test(k) ? `${k}=${v}` : k)).join("&")}`,
      names: params.map(([k]) => k),
      values: params.map(([, v]) => v),
    };
  } catch {
    return undefined;
  }
}

/** Both actions typed into, or changed, one and the same field. */
function sameField(a: OpRec | undefined, b: OpRec | undefined): boolean {
  const x = actionOf(a);
  const y = actionOf(b);
  if (!x || !y || x.kind !== y.kind || (x.kind !== "type" && x.kind !== "change")) return false;
  return x.el !== undefined && y.el !== undefined ? x.el === y.el : !!x.target && x.target === y.target;
}

/** A button that says "+", "−" or "+1": each press of it counts. */
const EACH = /"\s*[+＋➕−–➖-]\s*\d*\s*"$/;

/** Input the runtime does not record as a user action (it records clicks, typing, changes, submits, Enter and Escape). */
const INPUTS = ["keydown", "pointerdown", "wheel", "popstate", "hashchange", "pointerover"];
/** Actions of the visitor that send requests; Enter comes as a keydown. */
const ACTIONS = ["click", "input", "change", "submit"];
const TYPED = /^(.|Backspace|Delete|Shift|CapsLock|Dead|Process|Unidentified)$/su;

/** A key that only types into a field: not an arrow, a shortcut, or a letter pressed elsewhere on the page. */
function types(e: KeyboardEvent): boolean {
  const t = hit(e) as HTMLElement | null;
  return TYPED.test(e.key ?? "") && !e.ctrlKey && !e.metaKey && !e.altKey && !!t && (/^(input|textarea)$/i.test(t.tagName ?? "") || !!t.isContentEditable);
}

/** The words of an endpoint's path that name a resource: no host, no parameters, no version or "api" prefix. */
function segments(sig: string): string[] {
  const path = sig.replace(/^\S+\s+/, "").replace(/^[a-z]+:\/\/[^/]+/i, "").split("?")[0];
  return path.split("/").filter((s) => s && !/^(:|\{|\[|\*|api$|v\d+$|rest$)/i.test(s) && !/^\d+$/.test(s)).map((s) => s.toLowerCase());
}

/** Shared leading resource words of two endpoints, as a share of the shorter one. */
function related(a: string, b: string): number {
  const x = segments(a);
  const y = segments(b);
  const n = Math.min(x.length, y.length);
  let i = 0;
  while (i < n && x[i] === y[i]) i++;
  return n ? i / n : 0;
}

const SKIP = /^(https?:|\/|data:|#|\d{4}-\d\d-\d\dT|[0-9a-f]{8}-[0-9a-f]{4}-|[A-Za-z0-9+/_-]{28,}$)/;

/** One shows a number that the other does not, or shows it more often (both in order). */
function more(a: string[], b: string[]): boolean {
  let i = 0;
  return a.some((x) => {
    while (i < b.length && b[i]! < x) i++;
    return b[i] === x ? (i++, false) : true;
  });
}

/** Text and numbers of a body that a page could show. */
export function wordsOf(text: string): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const v = s.replace(/\s+/g, " ").trim();
    if (v.length >= 3 && v.length <= 160 && !SKIP.test(v)) out.add(v);
  };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (json === undefined || typeof json === "string") {
    for (const part of (typeof json === "string" ? json : text).replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").split(/<[^>]*>|\n/)) {
      add(part);
      if (out.size >= MAX_WORDS) break;
    }
    return [...out];
  }
  const stack: unknown[] = [json];
  for (let n = 0; stack.length && n < 1500 && out.size < MAX_WORDS; n++) {
    const v = stack.pop();
    if (typeof v === "string") add(v);
    else if (typeof v === "number" && (Math.abs(v) >= 100 || !Number.isInteger(v))) out.add(String(v));
    else if (v && typeof v === "object") {
      const kids = Array.isArray(v) ? v : Object.values(v);
      for (let i = Math.min(kids.length, 200) - 1; i >= 0; i--) stack.push(kids[i]);
    }
  }
  return [...out];
}

const INERT = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"];

/**
 * The page's visible words (text nodes, no scripts or styles), whitespace collapsed; null without a document. Open
 * shadow roots are read too: what an app of web components shows is only there. Null as well when there is more than the
 * limits allow or `stop` says so (asked now and then): in a part of the page, a missing word would mean nothing.
 */
export function pageText(g: Record<string, unknown>, stop?: () => boolean): string | null {
  const doc = g.document as (Document & { body?: HTMLElement }) | undefined;
  const body = doc?.body;
  if (!body) return null;
  if (typeof doc!.createTreeWalker !== "function") return typeof body.textContent === "string" && body.textContent.length <= MAX_TEXT ? body.textContent : null;
  const roots: Node[] = [body];
  const skip = new Set<Node>();
  let out = "";
  let seen = 0;
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i] as Element;
    if ((seen += root.querySelectorAll?.("*").length ?? 0) > MAX_NODES) return null;
    for (const el of root.querySelectorAll?.(ODD) ?? []) {
      if (INERT.includes(el.nodeName)) el.childNodes.forEach((n) => skip.add(n));
      else if (el.localName.includes("-") && el.shadowRoot) roots.push(el.shadowRoot);
    }
    const w = doc!.createTreeWalker(root, 4);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if ((++seen & 255) === 0 && (seen > MAX_NODES || stop?.())) return null;
      if (skip.has(n)) continue;
      const s = (n as Text).data;
      if (!s.trim()) continue;
      out += `${s} `;
      if (out.length > MAX_TEXT) return null;
    }
  }
  // (only where there is something to collapse: most of a page's white space is one blank)
  return out.replace(/[^\S ]\s*| \s+/g, " ");
}

function share(words: string[], text: string): number | undefined {
  if (!words.length) return undefined;
  let n = 0;
  for (const w of words) {
    if (text.includes(w)) n++;
    else if (/^-?\d+(\.\d+)?$/.test(w) && text.includes(Number(w).toLocaleString("en-US"))) n++;
  }
  return n / words.length;
}

export class Late {
  private readonly recs = new Map<string, Rec[]>();
  readonly seen = new Map<string, Seen>();
  /** Writes that ended lately, for the reads they overlapped. */
  private readonly writes: OpRec[] = [];
  /** The visitor's last writes, by what they say, and the numbers that were on the page as each left. */
  private readonly asked = new Map<string, { op: OpRec; u: OpRec; numbers: () => string[] | null }>();
  /** Presses of a button that shows "+", whatever its name for screen readers, or the form it sends. */
  private readonly each = new WeakSet<OpRec>();
  /** Responses on their way that the app does not have yet, and how it gets them now. */
  private readonly held = new Map<OpRec, () => void>();
  /** Those of them that wait over a conflict in visible state. */
  private readonly visible = new WeakSet<OpRec>();
  /**
   * What this page load saw of a use of an endpoint (`useOf`) by one field (`place`), as hashes: asked again for what it
   * had; flipped, with the parameter that differed. Never stored: another page, or this one after a deploy, may run
   * other code, and an app that keeps its answers by key would get the wrong one under a key.
   */
  private readonly proof = new Set<string>();
  private readonly about: Asked;
  private readonly redo: Redo;
  /** Per endpoint, route and kind of comparison: how many in a row taught nothing new, and when it is worth another. */
  private readonly looks = new Map<string, { idle: number; next: number }>();
  /**
   * The id the next operation got when the user last pressed a key, did something else that is no user action, moved the
   * pointer onto something, or the route changed: over X.id, it came after operation X.
   */
  private key = 0;
  private other = 0;
  private hover = 0;
  private nav = 0;
  /** The same for Back and Forward (`other` has them too). */
  private back = 0;
  /** Nothing is known of what happened before this operation. */
  private readonly born: number;
  /** Pending timers, and what must still happen when they are cancelled. */
  private readonly timers = new Map<unknown, (() => void) | undefined>();
  private dead = false;
  private sweeping = false;

  constructor(private readonly host: LateHost) {
    const off = host.env.ops.onEnd((o) => {
      if ((o.kind !== "fetch" && o.kind !== "xhr") || o.genclass || isRead(o) || o.status !== "ok") return;
      this.writes.push(o);
      if (this.writes.length > 24) this.writes.shift();
    });
    const { ops } = host.env;
    this.born = ops.peekNextId;
    const offEvents = host.env.events.onEvent((e) => this.safe(() => this.saw(e), undefined));
    this.about = new Asked(
      host,
      (ms, fn) => this.after(ms, fn),
      (t) => this.cancel(t),
      (f) => this.safe(f, undefined),
    );
    this.redo = new Redo(host);
    const target = host.global as unknown as EventTarget;
    const heardOf = (e: Event) => {
      const at = ops.peekNextId;
      if (ACTIONS.includes(e.type) || (e as KeyboardEvent).key === "Enter") {
        this.about.acted(e);
        this.pressed(e);
        this.forget();
      }
      if (ACTIONS.includes(e.type)) return;
      if (e.type === "popstate" || e.type === "hashchange") this.back = at;
      if (e.type === "pointerover") this.hover = at;
      else if (e.type === "keydown" && types(e as KeyboardEvent)) this.key = at;
      else this.other = at;
    };
    const input = (e: Event) => this.safe(() => heardOf(e), undefined);
    const how = { capture: true, passive: true };
    const listens = typeof target.addEventListener === "function";
    const heard = [...INPUTS, ...ACTIONS];
    if (listens) for (const t of heard) target.addEventListener(t, input, how);
    this.restore();
    this.off = () => {
      if (this.dead) return;
      this.dead = true;
      if (this.saving) this.save();
      off();
      offEvents();
      if (listens) for (const t of heard) target.removeEventListener(t, input, how);
      for (const [t, stop] of [...this.timers]) {
        this.cancel(t);
        stop?.();
      }
      this.release();
      this.recs.clear();
      this.writes.length = 0;
      this.asked.clear();
      this.redo.clear();
      this.about.off();
    };
  }
  private saving = false;

  /** Evidence of earlier pages: all of it, or none when any of it is not as it was written. */
  private restore(): void {
    const keep = this.host.keep;
    try {
      const v = JSON.parse(this.stored((s, key) => s.getItem(key)) ?? "null") as { version: string; seen: [string, number[]][] } | null;
      if (!v || v.version !== keep!.version) return;
      const seen = v.seen.map(([k, n]): [string, Seen] => {
        const c = COUNTS.map((x, i) => [x, Math.min(MAX_KEPT, n[i])] as const);
        if (!c.every(([, x]) => Number.isInteger(x) && x >= 0)) throw 0;
        return [String(k), Object.fromEntries(c) as unknown as Seen];
      });
      for (const [k, x] of seen.slice(-MAX_SEEN)) this.seen.set(k, x);
    } catch {
      /* start over */
    }
  }

  private save(): void {
    this.saving = false;
    this.stored((s, key) => s.setItem(key, JSON.stringify({ version: this.host.keep!.version, seen: [...this.seen].map(([k, s]) => [k, COUNTS.map((x) => s[x])]) })));
  }

  /** The names in it are hashes. No store, a full one, or learn.persist false: nothing is kept. */
  private stored<T>(f: (s: Storage, key: string) => T): T | null {
    const k = this.host.keep;
    if (!k || k.persist === false) return null;
    try {
      return k.own(k.persist === true || k.persist === "local" ? "local" : "session", (s) => (s ? f(s, k.key) : null));
    } catch {
      return null;
    }
  }

  private saveSoon(): void {
    if (this.saving || this.dead || !this.host.keep) return;
    this.saving = true;
    this.after(SAVE_MS, () => this.saving && this.save());
  }

  /** Forget the evidence, the stored copy too (rt.learn.clear()). */
  clear(): void {
    this.seen.clear();
    this.proof.clear();
    this.looks.clear();
    this.saving = false;
    this.stored((s, key) => s.removeItem(key));
  }

  private known(op: OpRec): Seen | undefined {
    return this.seen.get(fnv1a(family(op.name)));
  }

  /** Stop: no timer is left, nothing is kept in memory, and every response still held goes to the app. */
  readonly off: () => void;

  /** Every answer that is held or kept back goes to the app now (GenClass is paused, only observes, was switched off). */
  release(): void {
    const all = [...this.held.values()];
    this.held.clear();
    for (const go of all)
      try {
        go();
      } catch {
        /* the next one all the same */
      }
  }

  /** An error of this sense must not cost the app its answer, nor be told as the app's: it switches itself off. */
  private safe<T>(f: () => T, no: T): T {
    try {
      return this.dead ? no : f();
    } catch {
      this.off();
      return no;
    }
  }

  private after(ms: number, fn: () => void, stop?: () => void): unknown {
    const t = this.host.clock.setTimeout(() => {
      this.timers.delete(t);
      if (!this.safe(() => (fn(), true), false)) stop?.();
    }, ms);
    this.timers.set(t, stop);
    return t;
  }

  private cancel(t: unknown): void {
    this.timers.delete(t);
    this.host.clock.clearTimeout(t);
  }

  /**
   * Whether the newer answer may stand in for this one: they are two states of one field (`one`), the newer one's own
   * words are on the page now, and the app shows whatever arrives and keeps nothing by key. That needs both proofs, from
   * this page load and this field, for the same use of the endpoint: a late answer took a newer one off the page when
   * this parameter differed (answers that replace each other in order, `took`, are none: a list in a fast scroll or a
   * cache with a guard on what is shown does the same), and the field asked again for something it already had. Whatever
   * is not known counts as a no, a page that may not be looked at now included.
   */
  private fits(me: Rec, n: Rec, read: boolean | undefined, look: () => string | null): boolean {
    const p = this.one(me.op, n.op);
    const s = this.known(me.op);
    if (!p || !this.proof.has(fnv1a(p.use)) || !this.proof.has(fnv1a(p.flip)) || (s && s.kept + s.left > 0)) return false;
    const b = me.h.buffered?.();
    if (b === null || (!b && read)) return false;
    const text = look();
    const v = text === null ? 0 : this.paid(() => share(this.apart(me, n).onlyB, text) ?? 0);
    // (the words that both have are known once the body is: until then it is only worth waiting for)
    return b ? v >= SHOWN : v > 0;
  }

  /**
   * The use of the endpoint and the parameter in which two requests differ, when both were started by typing into (or
   * changing) the same field and nothing else happened since the older one, as far as anything can tell: no other user
   * action, key, pointer, wheel or navigation, and no request that something else started (a timer, a prefetch, a pointer
   * that rests on a link). Undefined otherwise, and whenever one of these is not known.
   */
  private one(a: OpRec, b: OpRec): { use: string; flip: string } | undefined {
    const { ops } = this.host.env;
    const x = useOf(a.url);
    const y = useOf(b.url);
    if (!a.url || !x || !y || x.use !== y.use) return undefined;
    const differ = x.names.filter((_, i) => x.values[i] !== y.values[i]);
    const ua = ops.userOf(a);
    const ub = ops.userOf(b);
    const end = ops.peekNextId;
    if (differ.length !== 1 || !ua || !ub || ua === ub || !sameField(ua, ub) || ua.id < this.born) return undefined;
    if (this.key > b.id || Math.max(this.other, this.nav) > ua.id || this.blind()) return undefined;
    for (let id = ua.id + 1; id < end; id++) {
      const o = ops.get(id);
      if (!o) return undefined; // forgotten: too much happened since
      if (o === a || o === b || o.genclass) continue;
      if (o.kind === "user" && (id > b.id || !sameField(o, ub))) return undefined;
      if (o.kind !== "fetch" && o.kind !== "xhr") continue;
      const u = ops.userOf(o);
      if (id > a.id && !sameField(u, ub)) return undefined;
      // two requests of the endpoint for one keystroke: one of them may be for later (the next page, loaded ahead)
      if ((u === ua || u === ub) && family(o.name) === family(a.name)) return undefined;
    }
    const use = this.place(ub) + x.use;
    return { use, flip: `${use} ${differ[0]}` };
  }

  /**
   * The newer request came from the visitor's last action, and neither action sent another one to this endpoint. (What
   * they did since does not count where it sent a request for something else. An action that sent nothing may ask for this
   * answer: the app may know that it is on its way.)
   */
  private last(pair: Pair): boolean {
    const { ops } = this.host.env;
    const since = new Set<number>();
    for (let id = pair.y.id + 1; id < ops.peekNextId; id++) {
      const o = ops.get(id);
      if (o?.kind === "user") since.add(id);
      else if (o?.kind === "fetch" || o?.kind === "xhr") {
        if (o.url === pair.a.url) return false;
        since.delete(ops.userOf(o)?.id ?? 0);
      }
    }
    return !since.size && this.alone(pair) && this.back <= pair.y.id;
  }

  /** Neither action sent another request to this endpoint, and all that happened since is known. */
  private alone({ a, b, x, y }: Pair): boolean {
    const { ops } = this.host.env;
    for (let id = x.id + 1, end = ops.peekNextId; id < end; id++) {
      const o = ops.get(id);
      if (!o) return false;
      if (o === a || o === b || (o.kind !== "fetch" && o.kind !== "xhr") || family(o.name) !== family(a.name)) continue;
      const u = this.about.ask(o);
      if (u === x || u === y) return false;
    }
    return true;
  }

  /**
   * Whether answers of this endpoint take each other's place: this newer one did just now (asked.ts `slot`), or others
   * did before, and none stayed next to its successor.
   */
  private replaces(pair: Pair, n: Rec, own: string[], all: string[]): boolean {
    const s = this.known(n.op);
    return (!!s && s.flips + s.took > 0 && !s.left) || (!!n.landed && (share(own, this.about.slot(pair, n.landed, all)) ?? 0) >= TOOK);
  }

  /** How the newer answer gets back what this one took from it, if that is all that happened since. */
  private plan(h: LateHandle, n: Rec): ReturnType<Redo["plan"]> {
    const pair = this.about.pair(h.op, n.op);
    try {
      return pair && [1, 2].includes(this.about.over(pair)) && this.last(pair) ? this.redo.plan(h.op, n.op, h.text?.(), n.h.text?.()) : undefined;
    } catch {
      return undefined; // (a reducer of the app's threw)
    }
  }

  /** The app calls a React state setter (discover/react.ts). */
  called(set: Setter, arg: unknown, op: OpRec | null): void {
    this.safe(() => this.redo.called(set, arg, op), undefined);
  }

  /** `again`: the newer answer gets back what this one wrote over. */
  again(i: LateInfo): ActionEffect {
    const { op } = i.h;
    const p = this.plan(i.h, i.newer!);
    if (!p) throw new Error("nothing to put back");
    p.run();
    return { changed: `The late answer to ${opLabel(op)} had taken the newer ${opLabel(i.newer!.op)} off the page: what it wrote over was put back (${p.way === 1 ? "React state" : "store"}).` };
  }

  /**
   * Whose code a proof is about, as near as the page can tell: this route (ids left out, a route in the hash included)
   * and the field of this user action. A page of several views may ask one endpoint from two fields, one of which keeps
   * its answers by key.
   */
  private place(user: OpRec): string {
    const a = actionOf(user);
    return `${this.route()} ${a?.el ?? ""} ${a?.target ?? ""} `;
  }

  private route(): string {
    const l = this.host.global.location as { pathname?: string; hash?: string } | undefined;
    return normalizePath((l?.pathname ?? "/") + (/^#!?\//.test(l?.hash ?? "") ? l!.hash!.split("?")[0] : ""));
  }

  /** Route changes by script are seen through the navigation observer: without it nobody knows of them. */
  private blind(): boolean {
    const push = (this.host.global.history as History | undefined)?.pushState;
    return typeof push === "function" && /\[native code\]/.test(Function.prototype.toString.call(push));
  }

  private prove(what: string): void {
    const h = fnv1a(what);
    this.proof.delete(h);
    this.proof.add(h);
    if (this.proof.size > MAX_SEEN) this.proof.delete(this.proof.values().next().value!);
  }

  /** Counts it; false when it is known well enough already. */
  private count(op: OpRec, k: keyof Seen): boolean {
    const name = fnv1a(family(op.name));
    const s = this.seen.get(name) ?? { ...NONE };
    // (more of what is known already is not worth a write: a poll repeats itself all day)
    const news = ++s[k] <= MAX_KEPT;
    if (news) this.saveSoon();
    this.seen.delete(name);
    this.seen.set(name, s);
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.keys().next().value!);
    return news;
  }

  /** The app already has this one: it was sent ahead of a newer answer while its own decision was under way. */
  private has(op: OpRec): boolean {
    return !!this.recs.get(family(op.name))?.some((r) => r.op === op);
  }

  private mine(a: OpRec, b: OpRec): boolean {
    const { ops } = this.host.env;
    return ops.isAncestorOrSelf(a, b) || ops.isAncestorOrSelf(b, a);
  }

  /**
   * What the user did since `op` started: the page may show something else because they asked for it. Input that is no
   * user action (Back, arrow keys, a press, the wheel) counts as one, and the pointer moving onto something does where
   * one of the two requests has no user action behind it (it may have been started by that). A route change by script
   * does not: it is the app's answer to an action that is counted itself, often the one that started `op`.
   */
  private acts(op: OpRec, older: OpRec): number {
    const { ops } = this.host.env;
    let n = 0;
    for (let id = op.id + 1, end = Math.min(ops.peekNextId, op.id + 2000); id < end; id++) if (ops.get(id)?.kind === "user") n++;
    const hover = ops.userOf(op) && ops.userOf(older) ? 0 : this.hover;
    return n || (Math.max(this.key, this.other, hover) > op.id ? 1 : 0);
  }

  /** What overlaps this response; null when nothing does, which is nearly always. */
  look(h: LateHandle): LateInfo | null {
    return this.safe(() => this.overlap(h), null);
  }

  private overlap(h: LateHandle): LateInfo | null {
    const op = h.op;
    if (!h.req || !isRead(h.req) || (op.kind !== "fetch" && op.kind !== "xhr") || this.has(op)) return null;
    const { env } = this.host;
    const now = this.host.clock.now();
    const mine = (o: OpRec) => this.mine(o, op);
    let newer: Rec | undefined;
    for (const r of this.recs.get(family(op.name)) ?? []) {
      if (now - r.t > KEEP_MS || !after(r.op, op) || together(r.op, op) || mine(r.op)) continue;
      if (!newer || after(r.op, newer.op)) newer = r;
    }
    const older: OpRec[] = [];
    let write: OpRec | undefined;
    for (const o of env.ops.inFlight) {
      if (o === op || o.genclass || (o.kind !== "fetch" && o.kind !== "xhr") || mine(o)) continue;
      if (family(o.name) === family(op.name)) {
        if (after(op, o) && !together(o, op)) older.push(o);
      } else if (!isRead(o) && related(o.name, op.name) > 0) write = write && after(write, o) ? write : o;
    }
    if (!write) {
      // a write that ended while this read was on its way (or just before): the read may have missed it
      for (const o of this.writes) {
        if (o.end! < op.start - WRITE_LAG_MS || now - o.end! > KEEP_MS || related(o.name, op.name) <= 0 || mine(o)) continue;
        write = write && after(write, o) ? write : o;
      }
    }
    if (!newer && !older.length && !write) return null;
    // what can be done, asked each time: it changes while the answer waits. The newer answer instead only where it `fits`
    // (and is of the same kind)
    const { swap, ...rest } = h;
    const me: Rec = { h, op, t: now, identity: op.identity ?? "" };
    let looked = false; // the first look of a decision has to be affordable, the ones that make sure of it follow
    const look = () => {
      const text = this.page(looked ? "go on" : "late");
      looked ||= text !== null;
      return text;
    };
    const fits = () => !!newer && newer.h.type === h.type && this.safe(() => this.fits(me, newer, info.read, look), false);
    const again = () => (info.landed && this.safe(() => this.plan(h, newer!), undefined) ? null : "nothing to put back");
    const info: LateInfo = {
      older,
      h: {
        ...rest,
        get swap() {
          return swap && fits() ? swap : undefined;
        },
      },
      seen: { ...NONE, ...this.known(op) },
      can: {
        get again() {
          return again();
        },
      },
      ...(newer ? { newer } : {}),
      ...(write ? { write } : {}),
    };
    return info;
  }

  private words(r: Rec): string[] {
    if (!r.words) {
      let t: string | undefined;
      try {
        t = r.h.text?.();
      } catch {
        t = undefined;
      }
      if (t === undefined) return [];
      r.words = t.length > MAX_BODY_TEXT ? [] : wordsOf(t);
    }
    return r.words;
  }

  /** The evidence as numbers, for reflexFeatures (names with prefix y.). */
  features(i: LateInfo, now: number, put: (name: string, v: number | boolean | undefined | null) => void): void {
    this.safe(() => this.numbers(i, now, put), undefined);
  }

  private numbers(i: LateInfo, now: number, put: (name: string, v: number | boolean | undefined | null) => void): void {
    const { env } = this.host;
    const op = i.h.op;
    put("y.older", i.older.length);
    if (i.older.length) {
      const first = i.older.reduce((a, b) => (after(a, b) ? b : a));
      const age = now - first.start;
      const lat = env.base.latency(op.name);
      put("y.oldAge", lg(age));
      put("y.oldLeft", lat ? Math.max(-3, Math.min(3, (lat.median - age) / Math.max(20, lat.median))) : undefined);
      put("y.oldGap", lg(env.when(op) - env.when(first)));
      put("y.oldSame", first.identity !== undefined && first.identity === op.identity);
      this.pair(put, "y.old", first, op);
    }
    const w = i.write;
    put("y.write", !!w);
    if (w) {
      put("y.wRel", related(w.name, op.name));
      put("y.wDepth", segments(op.name).length);
      put("y.wExtra", segments(w.name).length - segments(op.name).length); // /users/heartbeat is not /users
      put("y.wFlying", w.end === undefined);
      put("y.wAfter", (w.start - op.start) / 1000);
      put("y.wEnd", w.end === undefined ? undefined : (w.end - op.start) / 1000);
      put("y.wLag", (op.end ?? now) - op.start > 0 ? Math.min(3, ((w.end ?? now) - op.start) / Math.max(1, (op.end ?? now) - op.start)) : undefined);
      put("y.wUser", !!env.ops.userOf(w));
    }
    for (const k of COUNTS) put(`y.${k}`, i.seen[k]);
    const list = (this.recs.get(family(op.name)) ?? []).filter((r) => now - r.t <= KEEP_MS);
    put("y.kinds", new Set(list.map((r) => r.identity)).size);
    put("y.newer", !!i.newer);
    put("y.signal", !!i.h.req?.signal);
    const n = i.newer;
    if (!n) return;
    put("y.ago", lg(now - n.t));
    put("y.gap", lg(env.when(n.op) - env.when(op)));
    put("y.acts", this.acts(n.op, op));
    put("y.same", n.identity === (op.identity ?? ""));
    this.pair(put, "y", op, n.op);
    const me: Rec = { h: i.h, op, t: now, identity: op.identity ?? "" };
    const { a, b, onlyA, onlyB } = this.apart(me, n);
    const B = new Set(b);
    const text = i.page === undefined ? (i.page = this.page("late")) : i.page;
    const pair = this.about.pair(op, n.op);
    if (pair) {
      put("y.says", this.about.over(pair) > 0);
      // (a list shows names, not ids and phone numbers: those on the page say what became of its place)
      put("y.replaced", this.about.typing(pair) || this.replaces(pair, n, text === null ? onlyB : onlyB.filter((w) => text.includes(w)), b));
    }
    if (i.landed) {
      put("y.landed", true);
      put("y.way", this.plan(i.h, n)?.way ?? 0);
    }
    put("y.words", lg(b.length));
    put("y.differ", a.length || b.length ? (onlyA.length + onlyB.length) / (a.length + b.length) : undefined);
    put("y.page", text !== null && (a.length > 0 || b.length > 0));
    if (text === null) return;
    this.paid(() => {
      put("y.shown", share(onlyB, text));
      put("y.mine", share(onlyA, text));
      // earlier answers of the endpoint: still on the page next to the newest one, or gone
      let sum = 0;
      let k = 0;
      for (const r of list) {
        if (r === n || r.identity === n.identity || r.identity === me.identity || after(r.op, n.op)) continue;
        const v = share(this.words(r).filter((x) => !B.has(x)), text);
        if (v !== undefined) {
          sum += v;
          k++;
        }
      }
      put("y.coexist", k ? sum / k : undefined);
    });
    put("y.flipped", i.flipped);
  }

  /** How the user actions behind two requests relate. */
  private pair(put: (name: string, v: number | boolean | undefined | null) => void, p: string, a: OpRec, b: OpRec): void {
    const { ops, when } = this.host.env;
    const ua = ops.userOf(a);
    const ub = ops.userOf(b);
    put(`${p}SameRoot`, a.root === b.root);
    put(`${p}Users`, (ua ? 1 : 0) + (ub ? 1 : 0));
    if (!ua || !ub || ua === ub) return;
    const x = (ua.meta as { action?: { kind?: string; target?: string; value?: string } } | undefined)?.action;
    const y = (ub.meta as { action?: { kind?: string; target?: string; value?: string } } | undefined)?.action;
    put(`${p}SameKind`, x?.kind === y?.kind);
    put(`${p}SameTarget`, !!x?.target && x.target === y?.target);
    put(`${p}Typed`, x?.kind === "type" && y?.kind === "type");
    put(`${p}UserGap`, lg(when(ub) - when(ua)));
  }

  /**
   * The page's text now (look.ts); null when there is none, it is too much to read, or it may not be looked at now. To
   * compare answers in `order` nothing may be owed for the looks before, for a `late` one a little; a comparison that has
   * begun may `go on`, because half of one says nothing.
   */
  private page(why: Look | "go on"): string | null {
    return texts(this.host, why === "late" ? "need" : why === "order" ? "learn" : why);
  }

  /** Work on the page's text, which counts as looking at it. */
  private paid<T>(f: () => T): T {
    return paid(this.host, f);
  }

  /** Whether such a comparison may still teach something about this endpoint. */
  private worth(op: OpRec, why: Look): boolean {
    return (this.looks.get(`${why} ${family(op.name)} ${this.route()}`)?.next ?? 0) <= this.host.clock.now();
  }

  /** A comparison ended. One that says nothing new again and again is made ever more seldom, but never given up. */
  private learned(op: OpRec, why: Look, news: boolean): void {
    const k = `${why} ${family(op.name)} ${this.route()}`;
    const idle = news ? 0 : (this.looks.get(k)?.idle ?? 0) + 1;
    this.looks.delete(k);
    this.looks.set(k, { idle, next: idle < IDLE ? 0 : this.host.clock.now() + Math.min(IDLE_MS, 1000 * 2 ** (idle - IDLE)) });
    if (this.looks.size > MAX_SEEN) this.looks.delete(this.looks.keys().next().value!);
  }

  /**
   * Something of this request is about to reach the app: the older answers of its endpoint that are still held go now,
   * before it does. For a write, every related read: it was answered before the write was, so it would put the old value
   * back. (Where the state is visible, a newer read does not hurry an answer: it is decided again, against that state.)
   */
  private first(op: OpRec): void {
    for (const [o, go] of [...this.held]) {
      if (this.mine(o, op)) continue;
      const other = family(o.name) !== family(op.name);
      if (isRead(op) ? other || this.visible.has(o) || !after(op, o) || together(o, op) : related(o.name, op.name) <= 0) continue;
      this.held.delete(o);
      go();
      fresh(this.host); // (the app may have shown it at once)
    }
  }

  /** The app is about to get an answer or a failure of this request, whatever way it takes. */
  comes(op: OpRec): void {
    if (this.held.size) this.safe(() => this.first(op), undefined);
  }

  /** The event log sees every way an answer takes to the app, also those that do not pass the delivery gate. */
  private saw(e: RtEvent): void {
    const { ops } = this.host.env;
    if (e.kind === "nav") this.nav = ops.peekNextId;
    if (!this.held.size && e.kind !== "op.start") return;
    const op = ops.get(e.op);
    if (!op || op.genclass || (op.kind !== "fetch" && op.kind !== "xhr")) return;
    if (e.kind === "op.start") isRead(op) ? this.about.sent(op) : this.asks(op);
    if (!this.held.size) return;
    // a write starts: what is held was read before it (a task of its own: the app's code that sends it is still running)
    if (e.kind === "op.start") return void (isRead(op) || this.after(0, () => this.first(op)));
    // a failure, an answer GenClass gave (a reused or a cached one), the end of a write; a good answer of a read is
    // announced by `delivered` when its own wait is over
    if (e.kind === "op.end" ? !isRead(op) || op.status !== "ok" || !!e.data?.synthetic : e.name === "stall.answered") this.first(op);
  }

  private pressed(e: Event): void {
    const u = this.host.user?.();
    const on = hit(e) as Element | null;
    const b = e.type === "submit" ? (e as SubmitEvent).submitter : e.type === "click" && on?.matches ? around(on, PUSH) : null;
    if (u && b && EACH.test(`"${wordsOn(b)}"`)) this.each.add(u);
  }

  /**
   * A press may be the one before once more, or a wish of its own that sends the same words. It is its own when something
   * was typed since, when it was made on another button (a link for Anna, a link for Ben), when the button or the write
   * says "one more" (+, {"add": 1}: a page that counts the answers would count two and the server one), or when the page
   * has counted the one before: it shows a number that was not there when that one was sent (+1, +1). What the page says
   * in words does not count: "Saving…" appears for either. Nor does a number that only went ("Pay $496" says "Paying"
   * while it waits), nor a clock that runs. Nor does any number when the two came faster than anybody taps on purpose: a
   * page counts both presses of a double click.
   */
  private asks(op: OpRec): void {
    if (!op.identity || !this.host.env.ops.userOf(op)) return;
    // (this is the app's click handler: the numbers are picked out of the text once it has returned, or when they are needed)
    let text = whole(this.host);
    let said: string[] | null = null;
    const numbers = () => {
      if (text !== null) said = numbersIn(text);
      text = null;
      return said;
    };
    this.noted({ op, numbers });
    this.after(0, numbers);
  }

  /** What the page showed at the writes that were sent before this file was here, in order (runtime.ts keeps them). */
  before(asked: Asking[]): void {
    for (const a of asked) this.noted(a);
  }

  private noted({ op, numbers }: Asking): void {
    const { ops, when } = this.host.env;
    const u = ops.userOf(op);
    if (!u) return;
    const now = { op, u, numbers };
    const old = this.asked.get(op.identity!);
    const counted = () => {
      const [a, b] = [numbers(), old!.numbers()];
      return !!a && !!b && more(a, b);
    };
    const oneMore = () => this.each.has(u) || EACH.test(actionOf(u)?.target ?? "") || !!this.host.says?.(old!.op)?.by;
    if (old && old.u !== u) op.anew = this.key > old.op.id || this.about.apart(old.u, u) || oneMore() || (when(u) - when(old.u) >= TAP_MS && counted());
    this.asked.delete(op.identity!);
    this.asked.set(op.identity!, now);
    if (this.asked.size > 16) this.asked.delete(this.asked.keys().next().value!);
  }

  /** The response is on its way to the app: older ones that are still held go first. */
  delivered(h: LateHandle, i: LateInfo | null = null): void {
    this.safe(() => this.gave(h, i), undefined);
  }

  private gave(h: LateHandle, i: LateInfo | null): void {
    const op = h.op;
    this.held.delete(op);
    this.first(op);
    if (this.dead || h.gone?.()) return; // an answer the app never got is not the newest one it has
    if (i?.newer && !i.watched) this.watch(i, () => undefined);
    if (!h.req || !isRead(h.req) || (h.status ?? 200) >= 400 || (op.kind !== "fetch" && op.kind !== "xhr") || this.has(op)) return;
    const now = this.host.clock.now();
    const rec: Rec = { h, op, t: now, identity: op.identity ?? "" };
    for (const [k, l] of this.recs) {
      const keep = l.filter((r) => now - r.t <= KEEP_MS);
      if (keep.length) this.recs.set(k, keep);
      else this.recs.delete(k);
    }
    const list = this.recs.get(family(op.name)) ?? [];
    if (!i?.newer) this.learn(list, rec);
    const had = list.filter((r) => r.identity === rec.identity && r.t <= op.start);
    if (had.length) this.count(op, "repeat");
    const { ops, when } = this.host.env;
    const u = ops.userOf(op);
    // asked again so soon that a store by key would still have had it, whatever it keeps and for how long
    const soon = (r: Rec) => when(op) - when(r.t) < AGAIN_MS && new Set(list.filter((o) => after(o.op, r.op) && o.identity !== rec.identity).map((o) => o.identity)).size <= 1;
    const use = u && this.nav <= u.id && had.some((r) => sameField(ops.userOf(r.op), u) && soon(r)) && useOf(op.url)?.use;
    if (use) this.prove(this.place(u) + use);
    for (const o of this.host.env.ops.inFlight)
      if (family(o.name) === family(op.name) && after(o, op) && !together(o, op) && !this.mine(o, op)) {
        for (const r of list) delete r.before; // only the newest superseded answer is compared
        if (this.worth(op, "order")) rec.before = this.page("order");
        break;
      }
    list.push(rec);
    // the newest requests stay, whatever order their answers came in
    if ([...ops.inFlight].some((o) => family(o.name) === family(op.name) && after(op, o))) this.about.watch((rec.landed = { rs: [] }), SETTLE_MS);
    if (list.length > MAX_PER_SIG) list.splice(list.indexOf(list.reduce((a, b) => (after(a.op, b.op) ? b : a))), 1);
    this.recs.delete(family(op.name));
    this.recs.set(family(op.name), list);
    this.forget();
    let n = 0;
    for (const l of this.recs.values()) n += l.length;
    for (const [k, l] of this.recs) {
      if (this.recs.size <= MAX_SIGS && n <= MAX_RECS) break;
      this.recs.delete(k);
      n -= l.length;
    }
  }

  /** Answers older than KEEP_MS go, also when no new one comes: their bodies are not kept on an idle page. */
  private forget(): void {
    if (this.sweeping || !(this.recs.size || this.about.forget(0))) return;
    this.sweeping = true;
    this.after(KEEP_MS, () => {
      this.sweeping = false;
      const now = this.host.clock.now();
      for (const [k, l] of this.recs) {
        const keep = l.filter((r) => now - r.t < KEEP_MS);
        if (keep.length) this.recs.set(k, keep);
        else this.recs.delete(k);
      }
      this.about.forget(now - KEEP_MS);
      this.redo.clear();
      this.forget();
    });
  }

  /**
   * An answer in order whose predecessor landed when this one was already asked for: did the page show the superseded
   * one all the same, and did this one then take its place? Apps that key, guard or list their answers do not.
   */
  private learn(list: Rec[], rec: Rec): void {
    const { op } = rec;
    let p: Rec | undefined;
    for (const r of list) if (after(op, r.op) && r.t > op.start && !together(r.op, op) && !this.mine(r.op, op) && (!p || after(r.op, p.op))) p = r;
    const first = p?.before ?? null;
    if (!p || first === null) return;
    const prev = p;
    const before = this.acts(op, prev.op) ? null : this.page("go on");
    if (before === null) return this.learned(op, "order", false);
    const waited = rec.t - prev.t;
    /** What it did, or undefined: the page does not show this endpoint's words, or the user moved on meanwhile. */
    const told = (): "took" | "left" | undefined => {
      const { onlyA: was, onlyB: is } = this.apart(prev, rec);
      const text = was.length && is.length && !this.acts(op, prev.op) ? this.page("go on") : null;
      if (text === null) return undefined;
      return this.paid(() => {
        const mine = share(is, text) ?? 0;
        if (mine < SHOWN || mine <= (share(is, before) ?? 0)) return undefined;
        const had = share(was, before) ?? 0;
        if ((share(was, first) ?? 0) > had * 0.5) return undefined; // its words were there before it landed
        if (had >= SHOWN) return (share(was, text) ?? 0) <= had * 0.5 ? "took" : "left";
        return waited >= RENDER_MS ? "left" : undefined;
      });
    };
    this.after(SETTLE_MS, () => {
      const k = told();
      this.learned(op, "order", !!k && this.count(op, k));
    });
  }

  /** The words of one answer that the other does not have. */
  private apart(a: Rec, b: Rec): { a: string[]; b: string[]; onlyA: string[]; onlyB: string[] } {
    const x = this.words(a);
    const y = this.words(b);
    const X = new Set(x);
    const Y = new Set(y);
    return { a: x, b: y, onlyA: x.filter((w) => !Y.has(w)), onlyB: y.filter((w) => !X.has(w)) };
  }

  /**
   * After a late answer reached the app: did it take the newer one off the page? Looked at whenever the page changes, and
   * at last after 120 ms. If it did, that is a question of its own, at once (`tell`: put it back, or only name it); if
   * not, `done` is called.
   */
  watch(i: LateInfo, done: () => void): void {
    const n = i.newer;
    const op = i.h.op;
    if (!n || this.dead) return done();
    i.watched = true;
    if (i.page === undefined) i.page = this.words(n).length && this.worth(op, "late") ? this.page("late") : null;
    const { page } = i;
    if (page === null) return void this.after(SETTLE_MS, done);
    let over = false;
    const look = (last: boolean) => {
      if (over) return;
      const { onlyA, onlyB } = this.apart({ h: i.h } as Rec, n); // (its body may still have been on its way until now)
      const [was, had] = this.paid(() => [share(onlyB, page) ?? 0, share(onlyA, page) ?? 0]);
      const text = was < SHOWN ? null : this.page(last ? "go on" : "late");
      const mine = text === null ? undefined : this.paid(() => share(onlyA, text));
      const flipped = text !== null && this.paid(() => share(onlyB, text) ?? 0) <= was * 0.5 && (mine === undefined || mine > had);
      if (!flipped && !last) return;
      over = true;
      this.about.close(eye);
      this.cancel(timer);
      if (text !== null) i.flipped = flipped;
      this.learned(op, "late", text !== null && this.judge(i, n, mine));
      if (!flipped || !i.tell) return done();
      i.landed = true;
      i.can.discard = i.can.defer = "already delivered";
      i.tell();
    };
    const eye: Changes = { rs: [], on: () => look(false) };
    const timer = this.after(SETTLE_MS, () => look(true));
    this.about.watch(eye, SETTLE_MS);
  }

  /** What a late answer did to the page (`mine`: the share of its own words there now); true when that is news. */
  private judge(i: LateInfo, n: Rec, mine: number | undefined): boolean {
    const { op } = i.h;
    // the user went back to what this answer is about: a correct app shows it then
    if (!i.flipped) return this.count(op, "kept");
    if (mine === undefined || this.acts(n.op, op)) return false;
    this.count(op, "flips");
    const p = this.one(op, n.op);
    if (p) this.prove(p.flip);
    return true; // always worth another look
  }

  /**
   * Decide an overlapped delivery: held while the model answers when `hold` and something can be done, else delivered
   * at once and judged after the page shows what it did (detection). Only a newer answer can have been hurt, so nothing
   * else is judged then.
   */
  run(i: LateInfo, release: () => void, hold: boolean, waitMs: number, body: (() => Promise<unknown>) | undefined, ask: (hold: boolean) => void): void {
    if (!this.safe(() => (this.wait(i, release, hold, waitMs, body, ask), true), false)) release();
  }

  private wait(i: LateInfo, release: () => void, hold: boolean, waitMs: number, body: (() => Promise<unknown>) | undefined, ask: (hold: boolean) => void): void {
    const can = () => !!i.h.swap;
    const pass = () => {
      if (i.newer) this.watch(i, () => ask(false));
      release();
    };
    // what the body says may leave nothing to decide about
    const decide = () => {
      i.read = true;
      if (can()) ask(true);
      else pass();
    };
    if (!hold || !can()) return pass();
    this.held.set(i.h.op, release);
    this.visible.delete(i.h.op);
    if (i.newer) i.page = this.page("late");
    if (!body || !(i.newer || i.write)) return decide();
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      this.cancel(timer);
      this.safe(decide, undefined);
    };
    const timer = this.after(waitMs, go);
    body().then(go, go);
  }

  /** An answer that waits over a conflict in visible state: a related write sends it to the app first, too. */
  waits(op: OpRec, go: () => void): void {
    if (this.dead) return;
    this.held.set(op, go);
    this.visible.add(op);
  }

  /** `discard`: the newer answer in place of this one. */
  async act(i: LateInfo): Promise<ActionEffect> {
    const { clock } = this.host;
    const { h } = i;
    const what = opLabel(h.op);
    const n = i.newer;
    const b = n?.h.buffered?.();
    fresh(this.host); // what counts is the page at this moment
    if (!n || !b || !h.swap?.(b)) throw new Error("no newer answer to give");
    this.held.delete(h.op);
    return { changed: `The answer to ${what} arrived ${secs(clock.now() - n.t)} after the newer ${opLabel(n.op)}; the app got the newer answer again instead of the old one (x-genclass: newer).` };
  }

  /** Resolves once the app has handled these older answers (or `ms` passed), so a newer one can follow them. */
  handled(ops: OpRec[], ms: number): Promise<void> {
    const { clock } = this.host;
    const end = clock.now() + ms;
    const left = (n: number) => Math.max(0, Math.min(n, end - clock.now()));
    const reads = ops.filter((o) => o.status === "ok" && isRead(o));
    if (!ops.some((o) => o.status === "ok")) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        const waiting = reads.some((o) => !(this.recs.get(family(o.name)) ?? []).some((r) => r.op === o && r.h.buffered?.() !== undefined));
        if (waiting && left(1)) this.after(left(10), check, resolve);
        else this.after(left(5), resolve, resolve);
      };
      if (this.dead) resolve();
      else check();
    });
  }
}
