// What the checks of a visit (src/visit/index.ts) share: what the visitor pressed and typed, what the app sent and what
// came of it, and what the page did then. One set of listeners and one observer for all of them. Nothing here decides
// anything, is told to the model, or changes the page (AGENTS.md rule 2, exception for measured checks).

import { isSensitiveField } from "../observe/dom-user.js";
import { allText } from "../observe/page.js";
import { ALL, hit, observer, type SenseHost } from "../reflex/sense.js";
import type { Read, Sent } from "../reflex/writes.js";
import { isRead, type OpRec } from "../trace/ops.js";
import type { CheckFinding, CheckKind, CheckSeverity, UserAction } from "../types.js";
import { normalizePath } from "../util.js";

/** The visitor pressed, sent, chose or used Enter or Escape. */
export interface Press {
  op: OpRec;
  t: number;
  kind: string;
  /** "Enter" or "Escape" when it was that key. */
  key?: string | undefined;
  /** The control it hit (a click: the button or link around what was hit). */
  el: Element | null;
  /** 'button "Save"' */
  name: string;
  event: Event | undefined;
}

/** A text field the visitor typed in. */
export interface Typed {
  el: Element;
  op: OpRec;
  t: number;
  /** What it held after each input, the newest last (40 at most). Empty for one that may hold a secret. */
  was: string[];
  /** It may hold a secret: nothing of it is kept. */
  secret: boolean;
  /** What it held when the visitor last came to it, if that is known. */
  had?: string | undefined;
}

/** A request of the app's that changes something, or one that only reads (`asks`, GraphQL queries too). */
export interface Write {
  op: OpRec;
  t: number;
  method: string;
  url: string;
  /** What the visitor did that led to it. */
  press: Press | undefined;
  header(name: string): string | undefined;
  /** The body as text (64 KB at most, else ""). */
  text: string;
  /** Every value it carries, with its name: fields of the body (paths with dots) and of the address. */
  fields(): [string, unknown][];
  /** Of a read: what a good answer said, once it is there. */
  answer?: (() => string | undefined) | undefined;
}

/** The address changed: by the app (`push`, `replace`) or by the visitor (`pop`: Back, Forward, a # link). */
export interface Move {
  t: number;
  pop: boolean;
  from: string;
  to: string;
}

export interface Changes {
  recs: MutationRecord[];
  /** Too much changed to look at. */
  many: boolean;
  /** There is something on the page that cannot be watched (a frame, a canvas, a closed component): "nothing changed" is not known. */
  blind: boolean;
}

interface Notices {
  press: Press;
  typed: Typed;
  write: Write;
  ask: Write;
  /** A request ended, also one that only read. `answer`: a failed answer, before the app gets it (fetch only). */
  ended: { op: OpRec; write: Write | undefined; ask: Write | undefined };
  failed: { op: OpRec; write: Write | undefined; answer: Response };
  move: Move;
}

/** What a check found out. Never a value that somebody typed, nor text of the page that is no label. */
export interface Found {
  kind: CheckKind;
  el?: Element | null | undefined;
  /** One finding for each of these and each page (default: the element's selector). */
  key?: string;
  /** Default: high. */
  severity?: CheckSeverity;
  /** The sentence for the developer: what happened, and why it is wrong. */
  text: string;
  /** What to change. */
  fix?: string;
  measured?: Record<string, number | string | boolean>;
  /** Default: none of it is right. */
  threshold?: CheckFinding["threshold"];
  details?: string[];
}

const PRESSES = 40;
const TYPED = 60;
/** Requests that change something, and as many that read. (Each of those may keep its answer, 64 KB at most.) */
const WRITES = 40;
const BIG = 64 * 1024;
const MAX_RECS = 2000;
/** What changes on the page but cannot be watched. */
const BLIND = "iframe,canvas,object,embed,video";
const MAX_ROOTS = 5000;

type Any = (x: never) => void;

/** The page and the visit. A check sees it through its own `Scope`. */
export class Notes {
  presses: Press[] = [];
  typed = new Map<Element, Typed>();
  writes: Write[] = [];
  asks: Write[] = [];
  moves: Move[] = [];
  private came = new WeakMap<Element, string>();
  private heard = new Map<string, Set<Any>>();
  private looks = new Set<{ until: number; recs: MutationRecord[]; many: boolean; blind: boolean; done: (c: Changes) => void }>();
  private obs: MutationObserver | undefined;
  private timer: unknown;
  private at: string;
  private stops: (() => void)[] = [];

  constructor(readonly host: SenseHost) {
    const g = host.global as unknown as EventTarget;
    this.at = this.address();
    const pop = (): void => this.moved(true);
    const came = (e: Event): void => {
      const el = hit(e) as HTMLInputElement | null;
      if (typeof el?.value === "string" && !isSensitiveField(el)) this.came.set(el, el.value);
    };
    for (const [t, f] of Object.entries({ popstate: pop, hashchange: pop, focusin: came })) {
      g.addEventListener?.(t, f as EventListener, true);
      this.stops.push(() => g.removeEventListener?.(t, f as EventListener, true));
    }
    this.stops.push(
      host.env.events.onEvent((e) => {
        if (e.kind === "nav") this.moved(false);
        else if (e.kind === "op.end" && e.op !== undefined) {
          const op = host.env.ops.get(e.op);
          if (op && (op.kind === "fetch" || op.kind === "xhr") && !op.genclass) this.say("ended", { op, write: this.writes.find((w) => w.op === op), ask: this.asks.find((a) => a.op === op) });
        }
      }),
    );
  }

  get now(): number {
    return this.host.clock.now();
  }
  get doc(): Document | undefined {
    return this.host.global.document as Document | undefined;
  }
  /** Path, query and hash. */
  address(): string {
    const l = this.host.global.location as Location | undefined;
    return `${l?.pathname ?? ""}${l?.search ?? ""}${l?.hash ?? ""}`;
  }

  /** The app's code hears it after this: `press` and `typed` come before what they set off. */
  did(op: OpRec, a: UserAction, e: Event | undefined, el: Element | null | undefined): void {
    const t = this.now;
    if (a.kind === "type") {
      if (!el) return;
      let f = this.typed.get(el);
      if (!f) {
        this.typed.set(el, (f = { el, op, t, was: [], secret: false }));
        if (this.typed.size > TYPED) this.typed.delete(this.typed.keys().next().value!);
      }
      f.op = op;
      f.had = this.came.get(el);
      f.t = t;
      f.secret ||= !!a.sensitive;
      f.was = f.secret ? [] : [...f.was.slice(-39), String(a.value ?? "")];
      return this.say("typed", f);
    }
    const p: Press = { op, t, kind: String(a.kind), key: a.key as string | undefined, el: el ?? null, name: String(a.target ?? ""), event: e };
    this.presses = [...this.presses.slice(1 - PRESSES), p];
    // (an event says less once it is over, and keeps what it hit)
    this.host.clock.afterTask(() => (p.event = undefined));
    this.say("press", p);
  }

  /** What the visitor did that led to this, if that is still known. */
  pressOf(op: OpRec): Press | undefined {
    const id = op.root ?? op.id;
    return this.presses.find((p) => p.op.id === id);
  }

  /** The app sends a request, or gets the good answer to a read. */
  sent(s: Sent | Read): void {
    if (s.op.genclass) return;
    if ("status" in s) {
      const a = this.asks.find((x) => x.op === s.op);
      if (a) a.answer = s.text;
      return;
    }
    const { method, url } = s.req;
    const read = isRead(method) || s.op.asks;
    const text = s.req.bodyBytes! > BIG ? "" : textOf(s.body?.());
    let fields: [string, unknown][] | undefined;
    const w: Write = {
      op: s.op,
      t: s.op.start,
      method: method.toUpperCase(),
      url,
      press: this.pressOf(s.op),
      header: (n) => s.headers().get(n.toLowerCase()),
      text,
      fields: () => (fields ??= fieldsOf(text, url)),
      answer: s.text,
    };
    const list = read ? "asks" : "writes";
    this[list] = [...this[list].slice(1 - WRITES), w];
    this.say(read ? "ask" : "write", w);
  }

  failed(op: OpRec, answer: Response): void {
    this.say("failed", { op, write: this.writes.find((w) => w.op === op), answer });
  }

  private moved(pop: boolean): void {
    const to = this.address();
    if (to === this.at) return;
    const m: Move = { t: this.now, pop, from: this.at, to };
    this.at = to;
    this.moves = [...this.moves.slice(-19), m];
    this.say("move", m);
  }

  private say<K extends keyof Notices>(what: K, x: Notices[K]): void {
    for (const f of this.heard.get(what) ?? []) (f as (x: Notices[K]) => void)(x);
  }

  on(what: string, f: Any): () => void {
    const s = this.heard.get(what) ?? new Set();
    this.heard.set(what, s.add(f));
    return () => s.delete(f);
  }

  /**
   * All that changes on the page in the next `ms`, open shadow roots included. The page is watched only then. `near`: only
   * the document and the root this stands in, which costs nothing on the way of a press.
   */
  during(ms: number, done: (c: Changes) => void, near?: Element | null): () => void {
    const { doc } = this;
    const look = { until: this.now + ms, recs: [], many: false, blind: false, done };
    if (doc?.documentElement) {
      this.obs ??= observer(this.host.global, (rs) => this.take(rs));
      const { roots, blind } = near ? { roots: [doc, near.getRootNode()], blind: false } : rootsOf(doc);
      look.blind = blind || !this.obs;
      for (const r of roots) this.obs?.observe(r, ALL);
    } else look.blind = true;
    this.looks.add(look);
    this.wait();
    return () => {
      this.looks.delete(look);
      this.wait();
    };
  }

  private take(rs: MutationRecord[]): void {
    for (const l of this.looks) {
      if (l.many) continue;
      l.recs.push(...rs.slice(0, MAX_RECS));
      if (l.recs.length < MAX_RECS) continue;
      l.many = true;
      l.recs = [];
    }
    // (a page that changes all the time is not worth more of it)
    if (this.looks.size && [...this.looks].every((l) => l.many)) this.obs?.disconnect();
  }

  private wait(): void {
    const { clock } = this.host;
    if (this.timer !== undefined) clock.clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.looks.size) return this.obs?.disconnect();
    const next = Math.min(...[...this.looks].map((l) => l.until));
    this.timer = clock.setTimeout(() => {
      this.timer = undefined;
      this.take(this.obs?.takeRecords() ?? []);
      const over = [...this.looks].filter((l) => l.until <= this.now + 1);
      for (const l of over) this.looks.delete(l);
      this.wait();
      for (const l of over) l.done(l);
    }, Math.max(0, next - this.now));
  }

  off(): void {
    for (const f of this.stops.splice(0)) f();
    this.looks.clear();
    this.wait();
    this.heard.clear();
    this.typed.clear();
    this.presses = this.writes = this.asks = this.moves = [] as never[];
  }
}

/** The document and every open shadow root in it, and whether there is something on the page that nobody can watch. */
export function rootsOf(doc: Document): { roots: Node[]; blind: boolean } {
  const roots: Node[] = [doc];
  let blind = false;
  let n = 0;
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i] as ParentNode;
    blind ||= !!r.querySelector(BLIND);
    for (const e of Array.from(r.querySelectorAll("*"))) {
      if (++n > MAX_ROOTS) return { roots, blind: true };
      if (e.shadowRoot) roots.push(e.shadowRoot);
      // (a component that shows nothing of its own may have a closed root)
      else if (e.localName.includes("-") && !e.firstChild) blind = true;
    }
  }
  return { roots, blind };
}

/** "POST /api/orders/:id" */
export function called(w: Write): string {
  let path = w.url;
  try {
    path = new URL(w.url, "http://localhost/").pathname;
  } catch {
    /* as it is */
  }
  return `${w.method} ${normalizePath(path)}`;
}

/** The page's text, white space collapsed. */
export const pageSays = (n: Notes): string => allText(n.host.global) ?? "";

export function textOf(b: unknown): string {
  if (typeof b === "string") return b;
  if (typeof URLSearchParams !== "undefined" && b instanceof URLSearchParams) return b.toString();
  if (typeof FormData !== "undefined" && b instanceof FormData) {
    const p = new URLSearchParams();
    b.forEach((v, k) => p.append(k, typeof v === "string" ? v : `(file ${v.size})`));
    return p.toString();
  }
  if (b instanceof ArrayBuffer || ArrayBuffer.isView(b)) return new TextDecoder().decode(b);
  return "";
}

const MAX_FIELDS = 300;

/** Names and values of a JSON body, a form, and the query of the address. */
export function fieldsOf(text: string, url: string): [string, unknown][] {
  const out: [string, unknown][] = [];
  const walk = (x: unknown, at: string): void => {
    if (out.length >= MAX_FIELDS) return;
    if (typeof x === "object" && x) for (const [k, v] of Object.entries(x)) walk(v, at ? `${at}.${k}` : k);
    else out.push([at, x]);
  };
  const t = text.trim();
  try {
    if (/^[[{"]/.test(t)) walk(JSON.parse(t), "");
    else if (t.includes("=")) new URLSearchParams(t).forEach((v, k) => out.push([k, v]));
  } catch {
    /* no JSON after all */
  }
  try {
    new URL(url, "http://localhost/").searchParams.forEach((v, k) => out.push([k, v]));
  } catch {
    /* no address */
  }
  return out;
}

/** What one check works with. What goes wrong in it ends that check, not more. */
export interface Scope {
  readonly notes: Notes;
  readonly now: number;
  on<K extends keyof Notices>(what: K, f: (x: Notices[K]) => void): void;
  /** A listener of the page's own, on the window, in the capture phase (passive; not for what is marked data-genclass-ignore). */
  listen(type: string, f: (e: Event) => void): void;
  after(ms: number, f: () => void): () => void;
  during(ms: number, f: (c: Changes) => void, near?: Element | null): () => void;
  tell(f: Found): void;
}

/** A check: it hears what it needs and tells what it found. Returns what it has to give back, if anything. */
export interface Check {
  kinds: CheckKind[];
  start(s: Scope): (() => void) | void;
}
