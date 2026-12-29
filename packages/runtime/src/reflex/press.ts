// Changes shown before they are saved: what a press changed on the page, and whether it still stands after its write
// failed. The page then says something the server refused. Two short looks: one from the press until 50 ms after its write
// left, one for 120 ms after the app heard of the failure. Nothing of it is sent.
//
// What can be done is to have the app read its data again with the store's own resync handler. (Not by the event a return
// to the tab sends, which data libraries answer by reading again: a chat joins its room anew, an exam notes a visit to
// another tab, a paused game goes on.)

import type { ActionEffect } from "../decide/exec.js";
import { opLabel } from "../situation/describe.js";
import type { SubjectSpec } from "../situation/env.js";
import { isRead, type OpRec } from "../trace/ops.js";
import type { RtEvent } from "../types.js";
import { WAIT } from "./control.js";
import { eventTime } from "../trace/acts.js";
import { debt, paid, Watcher } from "./look.js";
import { ALL, guard, hit, isWrite, lg, type Put, type Sense, type SenseHost } from "./sense.js";

export interface PressInfo {
  /** The write that failed. */
  readonly op: OpRec;
  readonly sentence: string;
  readonly subject: string;
  readonly numbers: Record<string, number | boolean | undefined>;
}

/** A press without a write is watched this long; one with a write until this long after the write left. */
const IDLE_MS = 600;
const RENDER_MS = 50;
/** From then on, while the write has no answer, whether anything else changes is watched for as long as a press can be an impatient one (second.ts). */
const STILL_MS = 2500;
/** An app that heard of the failure gets this long to take the change back. */
const SETTLE_MS = 120;
/** One gesture tells several events: keydown and click, click and submit. */
const GESTURE_MS = 30;
/** The app gets this long to send the write again by itself, or to finish taking the change back after a clear no. */
const GRACE_MS = 1500;
const REFUSED_MS = 300;
const MAX_CHANGES = 64;
/** So many endpoints are remembered. */
const MAX_PAST = 200;

/** Attributes a visitor sees the state of something by (not disabled, expanded, open: those belong to every press). */
const SHOWS = ["class", "fill", "src", "href", "hidden", "checked", "title", "data-state", "aria-pressed", "aria-checked", "aria-selected", "aria-current", "aria-label"];
const WATCH = { ...ALL, attributeFilter: SHOWS };
/** And these: whether a press has shown anything at all (`still`). */
const MORE = { subtree: true, attributes: true, attributeFilter: ["style", "value", "disabled", "open", "max", "transform", "viewBox", "d", "width", "height", "aria-busy", "aria-expanded", "aria-disabled", "aria-valuenow", "aria-hidden", "inert"] };
const INERT = /^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT)$/i;
/** Opening and closing one of these claims nothing. */
const POPUP = "dialog,[popover],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tooltip]";
const CONTROL = "button,a,label,summary,select,input,[role]";
/** Controls that are set, not typed in. */
const PICKED = /^(checkbox|radio|range|color|select-one)$/;
const EVENTS = ["click", "change", "submit", "keydown", "input", "pointerdown", "pointerup", "pointercancel", "dragstart", "dragend", "drop"];

export const words = (n: Node): string => (n.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);

/** Something a press changed: a text, an attribute, a control's own state, a row that came, went or moved. */
interface Change {
  k: "text" | "attr" | "state" | "+" | "-" | "move";
  n: Node;
  /** Where it is. */
  on: Node;
  /** Before and after. */
  a: string | null;
  b: string | null;
  /** Shown before the write even left. */
  early: boolean;
  name?: string;
  /** Classes that came and went. */
  plus?: string[];
  minus?: string[];
  /** Rows that read the same, at the first look. */
  same?: number;
  /** What came after a row that moved. */
  was?: Node | null;
}

interface Seen {
  list: Change[];
  /** What an element was replaced by (a page may build its nodes anew each time). */
  to: Map<Node, Node>;
  /** The words of a row, read once. */
  said: Map<Node, string>;
}
const nothing = (): Seen => ({ list: [], to: new Map(), said: new Map() });

const says = (n: Node): boolean => (n.nodeType === 3 ? !!(n as Text).data.trim() : n.nodeType === 1 && !INERT.test(n.nodeName));
/** What kind of popup something is, or has in it. */
const popup = (n: Node): string => {
  const e = n.nodeType === 1 && ((n as Element).matches(POPUP) ? (n as Element) : (n as Element).querySelector(POPUP));
  return e ? (e.getAttribute("role") ?? e.nodeName) : "";
};

/** A row of a list, or something with a control in it: when that goes, something was done. A message that goes was read. */
function matters(n: Node, on: Node): boolean {
  if (/^(LI|TR)$/.test(n.nodeName)) return true;
  if (n.nodeType !== 1 || n.nodeName === "P") return false;
  const e = n as Element;
  if (e.matches(CONTROL) || e.querySelector(CONTROL)) return true;
  let y = (on as Element).firstElementChild;
  for (let i = 0; y && i < 50; i++, y = y.nextElementSibling) if (y.nodeName === e.nodeName && y.className === e.className) return true;
  return false;
}

/** The records of a while as the few things that are different at its end; the first `mark` of them came early. `all`: also a popup that opened. */
function compare(recs: MutationRecord[], mark = 0, all = false): Seen {
  const seen = nothing();
  const { list, to } = seen;
  const old = new Map<Node, Map<string, [string | null, number]>>();
  const kids = new Map<Node, { i: number; out: Map<Node, Node | null>; came: Set<Node>; back: Map<Node, Node | null> }>();
  const fresh = new Set<Node>();
  recs.forEach((r, i) => {
    const t = r.target;
    if (r.type !== "childList") {
      let m = old.get(t);
      if (!m) old.set(t, (m = new Map()));
      const name = r.attributeName ?? "";
      if (!m.has(name)) m.set(name, [r.oldValue, i]);
      return;
    }
    let k = kids.get(t);
    if (!k) kids.set(t, (k = { i, out: new Map(), came: new Set(), back: new Map() }));
    for (const n of Array.from(r.removedNodes)) {
      if (k.came.delete(n)) continue;
      k.out.set(n, k.back.has(n) ? k.back.get(n)! : r.nextSibling);
      k.back.delete(n);
    }
    for (const n of Array.from(r.addedNodes)) {
      if (k.out.has(n)) {
        k.back.set(n, k.out.get(n)!);
        k.out.delete(n);
      } else {
        k.came.add(n);
        fresh.add(n);
      }
    }
  });
  /** On the page, and not part of something that came as a whole. */
  const stays = (n: Node): boolean => {
    for (let e: Node | null | undefined = n; e; e = e.parentNode ?? (e as ShadowRoot).host) {
      if (fresh.has(e)) return false;
      if (e.nodeType === 9) return true;
    }
    return false;
  };
  const put = (k: Change["k"], n: Node, on: Node, a: string | null, b: string | null, i: number, more?: Partial<Change>) => {
    // ("Saving…" claims nothing)
    if (list.length < MAX_CHANGES && !WAIT.test(b ?? "") && (all || !(/[+-]/.test(k) && popup(n)))) list.push({ k, n, on, a, b, early: i < mark, ...more });
  };
  const value = (n: Node, name: string, a: string | null, i: number): void => {
    const b = name ? (n as Element).getAttribute(name) : (n as Text).data;
    if (a === b) return;
    if (!name) return void (a?.trim() !== b?.trim() && n.parentNode && put("text", n, n.parentNode, a, b, i));
    if (name === "data-state" && /open|closed/.test(`${a}${b}`)) return;
    if (name !== "class") return put("attr", n, n, a, b, i, { name });
    const A = (a ?? "").split(/\s+/);
    const B = (b ?? "").split(/\s+/);
    const plus = B.filter((x) => x && !A.includes(x));
    const minus = A.filter((x) => x && !B.includes(x));
    if (plus.length + minus.length) put("attr", n, n, a, b, i, { name, plus, minus });
  };
  /** What went and what came in one place: the same words are no change, one for another is a change of what differs. */
  const pair = (on: Node, O: Node[], N: Node[], i: number): void => {
    const same = (x: Node, y: Node) => x.isEqualNode(y) && !!to.set(x, y);
    let j = 0;
    let o = O.length;
    let m = N.length;
    while (j < o && j < m && same(O[j], N[j])) j++;
    while (o > j && m > j && same(O[o - 1], N[m - 1])) o--, m--;
    for (; j < o || j < m; j++) {
      const x = j < o ? O[j] : undefined;
      const y = j < m ? N[j] : undefined;
      if (x && x.nodeName === y?.nodeName && popup(x) === popup(y)) {
        to.set(x, y);
        if (x.nodeType === 3) value(y, "", (x as Text).data, i);
        else {
          for (const name of SHOWS) value(y, name, (x as Element).getAttribute(name), i);
          pair(y, Array.from(x.childNodes).filter(says), Array.from(y.childNodes).filter(says), i);
        }
        continue;
      }
      if (x && !x.isConnected && matters(x, on)) put("-", x, on, words(x), null, i); // (else it moved to where it came as new)
      if (y) put("+", y, on, null, words(y), i);
    }
  };
  for (const [n, m] of old) if (stays(n)) for (const [name, [a, i]] of m) value(n, name, a, i);
  for (const [on, k] of kids) {
    if (!stays(on)) continue;
    pair(on, [...k.out.keys()].filter(says), [...k.came].filter(says), k.i);
    for (const [n, was] of k.back) if (says(n) && n.nextSibling !== was) put("move", n, on, null, null, k.i, { was });
  }
  return seen;
}

/** The node that is there now in place of `n`. */
function follow(n: Node, to: Map<Node, Node>): Node | null {
  if (n.isConnected) return n;
  const path: number[] = [];
  for (let e = n; ; ) {
    let x: Node | undefined = to.get(e);
    if (x) {
      for (const i of path) x = x?.childNodes[i];
      return x ? follow(x, to) : null;
    }
    const up = e.parentNode;
    if (!up) return null;
    path.unshift(Array.prototype.indexOf.call(up.childNodes, e));
    e = up;
  }
}

const stateOf = (n: Node): string => {
  const e = n as HTMLInputElement;
  return /^(checkbox|radio)$/.test(e.type) ? String(e.checked) : e.value;
};

const BACK = 0;
const STANDS = 1;
const OTHER = 2;
const GONE = 3;
/** What became of a change: taken back, still there, something else in its place, or its place is gone. */
function fate(c: Change, { list, to, said }: Seen): number {
  const x = follow(c.n, to);
  const on = follow(c.on, to);
  if (!on) return GONE;
  if (c.k === "+" || c.k === "-") {
    const like = (n: Node) => {
      if (n.nodeName !== c.n.nodeName) return false;
      let w = said.get(n);
      if (w === undefined) said.set(n, (w = words(n)));
      return w.includes((c.b ?? c.a)!);
    };
    let there = c.n.parentNode === on;
    if (on.childNodes.length < 500) {
      // rows can read the same: is it one less, or one more, than when this was first asked?
      const n = Array.from(on.childNodes).filter(like).length;
      there ||= c.k === "+" ? n >= (c.same || 1) : n > (c.same ?? 0);
      c.same ??= n;
    } else there ||= x ? x !== c.n && like(x) : list.some((d) => d.k === "+" && d.on === on && like(d.n));
    return there === (c.k === "+") ? STANDS : BACK;
  }
  if (!x) return OTHER;
  if (c.k === "move") return x.nextSibling === (c.was && follow(c.was, to)) ? BACK : STANDS;
  if (c.plus) {
    const l = (x as Element).classList;
    return c.plus.some((k) => l.contains(k)) || c.minus!.some((k) => !l.contains(k)) ? STANDS : BACK;
  }
  const v = c.k === "state" ? stateOf(x) : c.name ? (x as Element).getAttribute(c.name) : (x as Text).data;
  return v === c.b ? STANDS : v === c.a ? BACK : OTHER;
}

interface Hit {
  /** When the visitor did it. */
  t: number;
  name: string;
  /** The user ops of the gesture. */
  ids: Set<number>;
  el: Node | null;
  roots: Node[];
  /** A control's own state, which no record tells. */
  state?: string;
  eye?: Watcher | undefined;
  /** Nothing had changed when the first look ended: what has since. */
  next?: Watcher | undefined;
  /** Whether anything else that shows was touched since the press (`MORE`), and what stood in the fields the visitor had filled in. */
  more?: Watcher | undefined;
  touched?: boolean;
  typed?: [HTMLInputElement, string][];
  /** Records there were when the write left. */
  mark?: number;
  timer?: unknown;
  list: Change[];
  /** Its writes that were saved: the change may be theirs, and the failed one a visit counter's. */
  saved: number;
  /** How often it was asked about. */
  asked: number;
}

/** What is known about a write, by its endpoint: how its presses ended so far. */
interface Past {
  good: number;
  took: number;
  /** Changes that go away by themselves when the write is done: a spinner, "Saving…". */
  fades: Set<string>;
  /** ms after which the app sends a failed one again by itself; the last failure. */
  gap: number;
  failed?: { id: string | undefined; t: number; /** When the last press was. */ p: number | undefined } | undefined;
}

const kindOf = (c: Change): string => `${c.k} ${c.name ?? c.n.nodeName} ${c.plus ?? c.b} ${c.minus ?? ""}`;

export class Press implements Sense {
  private hits: Hit[] = [];
  private readonly past = new Map<string, Past>();
  private readonly heavy = new Set<string>();
  private readonly known = new WeakSet<OpRec>();
  private readonly stop: () => void;
  private dead = false;
  /** Looks under way after a failure. */
  private readonly eyes = new Set<Watcher>();
  /** Reads that wait for the app to put things right itself. */
  private readonly waits = new Set<() => void>();
  /** What was typed in or set, and when. */
  private readonly fields = new Map<HTMLInputElement, number>();
  private down: PointerEvent | null = null;
  private drag = false;

  constructor(readonly host: SenseHost) {
    const g = host.global as unknown as EventTarget;
    if (typeof host.global.MutationObserver !== "function" || !g.addEventListener) {
      this.stop = () => undefined;
      return;
    }
    const off = host.env.events.onEvent((e) => this.safe(() => this.saw(e)));
    for (const t of EVENTS) g.addEventListener(t, this.on, { capture: true, passive: true });
    this.stop = () => {
      off();
      for (const t of EVENTS) g.removeEventListener(t, this.on, true);
    };
  }

  off(): void {
    this.dead = true;
    this.stop();
    this.release();
    for (const p of this.hits) p.eye?.end(), this.blind(p);
    for (const e of this.eyes) e.end();
    this.eyes.clear();
    this.hits = [];
  }

  /** GenClass may do nothing now: what waits is dropped. */
  release(): void {
    for (const f of this.waits) f();
  }

  private safe(f: () => void): void {
    if (!this.dead) guard(this, f);
  }
  private after(ms: number, f: () => void): unknown {
    return this.host.clock.setTimeout(() => this.safe(f), ms);
  }

  // --------------------------------------------------------------------------------------------- the press

  private saw(e: RtEvent): void {
    const op = this.host.env.ops.get(e.op);
    if (e.kind === "user" && op && (e.data as { kind?: string }).kind !== "type") this.open(e.name, this.host.env.when(op)).ids.add(op.id);
    if (e.kind !== "op.start") return;
    const p = isWrite(op) && this.hitOf(op!);
    if (!p || !p.eye) return;
    p.mark ??= (p.eye.take(), p.eye.recs.length);
    this.host.clock.clearTimeout(p.timer);
    p.timer = this.after(RENDER_MS, () => this.close(p));
  }

  private open(name: string, t: number): Hit {
    const last = this.hits[0] as Hit | undefined;
    if (last && t - last.t <= GESTURE_MS) return last;
    if (last) this.close(last), this.blind(last);
    const p: Hit = { t, name, ids: new Set(), el: null, roots: [], list: [], saved: 0, asked: 0 };
    this.hits = [p, ...this.hits.slice(0, 7)];
    if (!this.heavy.has(name) && debt(this.host) < 20) {
      p.eye = this.eye();
      p.typed = [...this.fields.keys()].map((f) => [f, f.value]);
      const more = (p.more = new Watcher(this.host, () => ((p.touched = true), more.end())));
      more.watch(MORE, (this.host.global.document as Document).body);
    }
    p.timer = this.after(IDLE_MS, () => this.close(p));
    this.after(30_000, () => (this.hits = this.hits.filter((x) => x !== p)));
    return p;
  }

  private eye(roots: Node[] = []): Watcher {
    const eye = new Watcher(this.host);
    eye.watch(WATCH, (this.host.global.document as Document).body, ...roots);
    return eye;
  }

  private readonly on = (e: Event): void =>
    this.safe(() => {
      const type = e.type;
      const now = this.host.clock.now();
      const t = eventTime(e, now);
      const el = hit(e) as HTMLInputElement;
      const at = e as PointerEvent;
      if (type === "input") {
        if (el.type !== "search") this.fields.set(el, now);
        for (const f of this.fields.keys()) if (!f.isConnected) this.fields.delete(f);
      } else if (type === "pointerdown") this.down = at;
      else if (type === "pointercancel") this.down = null;
      else if (type === "dragstart") this.drag = true;
      else {
        const d = this.down;
        if (type === "pointerup") {
          this.down = null;
          if (!d || Math.abs(at.clientX - d.clientX) + Math.abs(at.clientY - d.clientY) < 8) return;
        }
        if (type === "dragend") this.drag = false;
        if (type === "pointerup" || type === "drop") {
          this.drag = false;
          this.open(type, t);
        }
        const p = this.hits[0] as Hit | undefined;
        // (the action that the runtime has just recorded, however slow the device is)
        if (!p || !(p.ids.has(this.host.user?.()?.id ?? 0) || t - p.t <= GESTURE_MS)) return;
        // (a field left by a press elsewhere tells its change in the same moment)
        if (!p.el || type === "click") p.el = el.closest?.(CONTROL) ?? el;
        p.roots = (e.composedPath() as Node[]).filter((n) => n.nodeType === 11);
        p.eye?.watch(WATCH, ...p.roots);
        if (PICKED.test(el.type)) {
          p.el = el;
          p.state = stateOf(el);
        }
      }
    });

  private close(p: Hit): void {
    const eye = p.eye;
    if (!eye) return;
    p.eye = undefined;
    this.host.clock.clearTimeout(p.timer);
    if (eye.end().over) return void this.heavy.add(p.name);
    paid(this.host, () => {
      const seen = compare(eye.recs, p.mark ?? Infinity);
      p.list = seen.list;
      p.el &&= follow(p.el, seen.to) ?? p.el;
      if (p.state !== undefined && stateOf(p.el!) === p.state) p.list.push({ k: "state", n: p.el!, on: p.el!, a: null, b: p.state, early: true });
      if (p.mark === undefined || compare(eye.recs, 0, true).list.length) return this.blind(p);
      p.next = this.eye(p.roots);
      this.after(STILL_MS, () => this.blind(p));
    });
  }

  /** Nobody asks any more whether this press showed anything. */
  private blind(p: Hit): void {
    p.next?.end();
    p.more?.end();
    p.next = undefined;
  }

  /**
   * Nothing the visitor could see has changed since the press that made the app send this. False too where nobody knows: too
   * much changed, or the page has a canvas or a component of its own (an open shadow root) that is not watched.
   */
  still(op: OpRec): boolean {
    const p = this.dead ? undefined : this.hitOf(op);
    if (!p) return false;
    this.close(p);
    if (!p.next || p.list.length) return false;
    p.next.take();
    p.more!.take();
    if (p.next.over || p.touched || p.typed!.some(([f, v]) => f.value !== v)) return false;
    return paid(this.host, () => {
      const { body } = this.host.global.document as Document;
      return !compare(p.next!.recs, 0, true).list.length && !body.querySelector("canvas") && !Array.from(body.querySelectorAll("*")).some((e) => e.shadowRoot && !p.roots.includes(e.shadowRoot));
    });
  }

  private hitOf(op: OpRec): Hit | undefined {
    const u = this.host.env.ops.userOf(op);
    return this.hits.find((p) => (u ? p.ids.has(u.id) : op.start >= p.t && op.start - p.t < 1000));
  }

  private pastOf(op: OpRec): Past {
    const k = op.part ?? op.name;
    let h = this.past.get(k);
    if (!h) this.past.set(k, (h = { good: 0, took: 0, fades: new Set(), gap: 0 }));
    if (this.past.size > MAX_PAST) this.past.delete(this.past.keys().next().value!);
    return h;
  }

  // --------------------------------------------------------------------------------------------- its write ended

  /** The app is about to hear how a request ended. */
  heard(op: OpRec, code: number | string | undefined): void {
    this.safe(() => {
      if (!isWrite(op) || this.known.has(op)) return;
      this.known.add(op);
      if (code === "aborted" || op.status === "aborted" || op.status === "blocked") return;
      const { clock, env } = this.host;
      const h = this.pastOf(op);
      // the same once more, and nobody pressed anything
      const f = h.failed;
      if (f?.id && f.id === op.identity && f.p === this.hits[0]?.t) h.gap = Math.max(h.gap, op.start - f.t);
      const good = Number(code) < 400;
      h.failed = good ? undefined : { id: op.identity, t: clock.now(), p: this.hits[0]?.t };
      const p = this.hitOf(op);
      if (!p) return;
      this.close(p);
      if (good) p.saved++;
      if (good && h.good++ > 2) return;
      const now = nothing();
      const there = paid(this.host, () => p.list.filter((c) => fate(c, now) === STANDS));
      if (!there.length) return;
      const from = env.ops.peekNextId;
      const eye = this.eye(p.roots);
      this.eyes.add(eye);
      this.after(SETTLE_MS, () => {
        this.eyes.delete(eye);
        const { recs, over } = eye.end();
        if (!over) paid(this.host, () => this.judge(p, op, code, h, good, there, compare(recs), from));
      });
    });
  }

  private judge(p: Hit, op: OpRec, code: number | string | undefined, h: Past, good: boolean, there: Change[], seen: Seen, from: number): void {
    if (good) {
      for (const c of there) if (fate(c, seen) === BACK) h.fades.add(kindOf(c));
      return;
    }
    const left = there.filter((c) => !h.fades.has(kindOf(c)));
    const n = [0, 0, 0, 0];
    for (const c of left) n[fate(c, seen)]++;
    const kept = left.length > 0 && n[STANDS] * 2 >= left.length;
    const news = seen.list.filter((d) => (d.k === "+" || d.k === "text") && d.b!.trim() && !left.some((c) => c.a && d.b!.includes(c.a)));
    const numbers = {
      ...this.shape(p, h),
      stand: n[STANDS] / left.length,
      told: lg(news.length),
    };
    if (!kept) h.took++;
    if (!kept || p.asked++ > 3) return;
    // (a page that built its nodes anew: the change is where they are now)
    for (const c of left) {
      c.n = follow(c.n, seen.to) ?? c.n;
      c.on = follow(c.on, seen.to) ?? c.on;
    }
    const { env } = this.host;
    const stores = [...new Set(env.chainWrites(op).map((w) => w.path.split(".")[0]))].filter((s) => env.resyncable(s));
    const press: PressInfo = {
      op,
      sentence: `The page still shows a change whose save failed: ${opLabel(op)} (${code}).`,
      subject: "a change shown before it was saved",
      numbers,
    };
    const stands = () => {
      const now = nothing();
      return left.filter((c) => fate(c, now) === STANDS).length * 2 >= left.length;
    };
    this.host.trigger?.(
      { trigger: "inconsistency", violations: [], press, can: { rollback: "not possible here", resync: this.unfit(p, from, stores) } },
      { passive: () => undefined, run: (a) => (a === "resync" ? this.again(p, op, code, h, stores, from, stands) : Promise.reject(new Error(`unsupported action ${a}`))) },
    );
  }

  private shape(p: Hit, h: Past): PressInfo["numbers"] {
    const l = p.list;
    const share = (f: (c: Change) => boolean) => (l.length ? l.filter(f).length / l.length : undefined);
    return {
      n: lg(l.length),
      rows: share((c) => c.k === "+" || c.k === "-" || c.k === "move"),
      own: share((c) => !!p.el && (p.el.contains(c.n) || c.n.contains(p.el))),
      before: share((c) => c.early),
      good: lg(h.good),
      took: lg(h.took),
      saved: p.saved,
    };
  }

  features(s: SubjectSpec, _now: number, put: Put): void {
    const say = (r: PressInfo["numbers"]) => {
      for (const k in r) put(`j.${k}`, r[k]);
    };
    if (s.trigger === "inconsistency" && s.press) say(s.press.numbers);
    if (s.trigger !== "failure" || isRead(s.req.method)) return;
    this.safe(() => {
      const p = this.hitOf(s.op);
      if (!p) return;
      this.close(p);
      say(this.shape(p, this.pastOf(s.op)));
    });
  }

  // --------------------------------------------------------------------------------------------- reading again

  private readsSince(from: number): OpRec[] {
    const { ops } = this.host.env;
    const out: OpRec[] = [];
    for (let i = from; i < ops.peekNextId; i++) {
      const o = ops.get(i);
      if (o?.method && isRead(o.method)) out.push(o);
    }
    return out;
  }

  /** Why the app is not asked to read again now; null = it can be. */
  private unfit(p: Hit, from: number, stores: string[]): string | null {
    const now = this.host.clock.now();
    if (!stores.length) return "the app gave no way to read it again";
    if (this.dead) return "switched off";
    if (this.hits.some((q) => q.t > p.t && q.el === p.el && q.name === p.name)) return "it was pressed again";
    if (this.readsSince(from).length) return "the app is reading again already";
    // (what is typed and not saved: an app may fill its form anew from what it reads)
    for (const [f, t] of this.fields)
      if (f.isConnected && (PICKED.test(f.type) ? f.form && f !== p.el : f.form || now - t < 60_000) && (f.value ?? f.textContent ?? "").trim()) return "the user is typing";
    if (this.drag || this.down) return "the user is dragging";
    return null;
  }

  /** Have the app read its data again, once it had the time to put things right itself. */
  private again(p: Hit, op: OpRec, code: number | string | undefined, h: Past, stores: string[], from: number, stands: () => boolean): Promise<ActionEffect> {
    const { clock, env } = this.host;
    const refused = typeof code === "number" && code < 500 && !/^4(01|08|25|29)$/.test(`${code}`);
    return new Promise((done, fail) => {
      const over = () => {
        clock.clearTimeout(timer);
        this.waits.delete(stop);
      };
      const not = (why: string) => done({ changed: `Did not have the app read again: ${why}.` });
      const stop = () => (over(), not("GenClass was turned off"));
      const timer = clock.setTimeout(() => {
        over();
        try {
          let sent = false;
          let ok = typeof code === "number"; // (the server answered; else it has to be seen that it does again)
          for (const o of env.ops.byId.values()) {
            if (o.id <= op.id || !o.method) continue;
            if (o.identity === op.identity && o.name === op.name) sent = true;
            if (o.status === "ok" && o.start >= op.end!) ok = true;
          }
          const no = this.unfit(p, from, stores) ?? (sent ? "the app sent it again" : !stands() ? "the change is gone" : !ok ? "the server has not answered since" : null);
          if (no) not(no);
          else done(this.host.resync!(stores));
        } catch (e) {
          fail(e);
        }
      }, Math.max(refused ? REFUSED_MS : GRACE_MS, h.gap * 2.5));
      this.waits.add(stop);
    });
  }
}
