// What the page says about two answers of one endpoint and the visitor's actions behind them, for `again` and the numbers
// of a late answer (late.ts). For each of the last actions it remembers, in memory only, the control and what changed on
// the page from then until shortly after the request went out. From that it can tell
//
//   over    whether the page still says that the newer answer was asked for, and no longer the older one
//   slot    whether the newer answer took the place of something: then the two do not stand side by side
//   apart   whether two presses were on two buttons that stand beside each other
//
// What it did not see is unknown, never a yes.

import { isSensitiveField } from "../observe/dom-user.js";
import type { OpRec } from "../trace/ops.js";
import { PUSH } from "./control.js";
import { ALL, hit, observer, type SenseHost } from "./sense.js";

/** What follows an action is written down for this long at most, and this long after its request went out. */
const ASK_MS = 500;
const SENT_MS = 50;
const MAX_ASKS = 24;
const MAX_CHANGES = 1000;
/** A place with more rows than this is not compared row by row. */
const MAX_ROWS = 60;

/** Changes of the page while it is watched. */
export interface Changes {
  rs: MutationRecord[];
  /** Too much changed, or some of it was not seen. */
  over?: boolean;
  /** Called at each change instead. */
  on?: () => void;
}

interface Ask extends Changes {
  /** The user action's operation. */
  id: number;
  t: number;
  el: Element;
  typed: boolean;
  had: string[];
  /** Classes, aria and data attributes that the control got through this action. */
  got: Set<string>;
  /** What the control said when the request went out. */
  v?: string;
}

/** An older answer and a newer one, and the actions that asked for them. */
export interface Pair {
  a: OpRec;
  b: OpRec;
  x: Ask;
  y: Ask;
}

const BUTTON = `${PUSH},a,[role=link],[role=menuitem]`;
const marks = (el: Element): string[] => [...el.attributes].flatMap((a) => (a.name === "class" ? a.value.split(/\s+/) : /^(aria|data)-/.test(a.name) ? `${a.name}=${a.value}` : []));
export const norm = (s: unknown): string => String(s ?? "").trim().toLowerCase();
const isField = (el: Element): boolean => (/^(input|select|textarea)$/i.test(el.tagName) && !/^(submit|button|image|reset|file)$/.test((el as HTMLInputElement).type)) || !!(el as HTMLElement).isContentEditable;
const isBox = (el: Element): boolean => /^(checkbox|radio)$/.test((el as HTMLInputElement).type);
/** What a field says; nothing for a box or a choice that is not on, for a button, and for a secret (a password, a card number), which is not read. */
const said = (el: Element): string => {
  if (!isField(el) || isSensitiveField(el)) return "";
  const { value, checked } = el as HTMLInputElement;
  return isBox(el) ? (checked ? norm(value) || "on" : "") : norm(value ?? el.textContent);
};
/** One field, or choices of which only one can be on. */
const one = (x: Element, y: Element): boolean => x === y || ((x as HTMLInputElement).type === "radio" && (y as HTMLInputElement).type === "radio" && !!(x as HTMLInputElement).name && (x as HTMLInputElement).name === (y as HTMLInputElement).name);
const kindOf = (n: Node): string => `${n.nodeName} ${(n as Element).className ?? ""}`;
const filled = (n: Node): boolean => !!n.textContent?.trim();

/** What a request asks for: its parameters by name, and the parts of its path by place. */
export function parts(op: OpRec): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const u = new URL(op.url!, "http://localhost/");
    for (const [i, v] of u.pathname.split("/").entries()) if (v) out.set(`/${i}`, norm(decodeURIComponent(v)));
    for (const k of new Set(u.searchParams.keys())) out.set(k, norm(u.searchParams.getAll(k).join()));
  } catch {
    /* it says nothing */
  }
  return out;
}

export class Asked {
  /** By the id of the user action. */
  private readonly asks = new Map<number, Ask>();
  private readonly open = new Map<Changes, unknown>();
  private obs: MutationObserver | undefined;

  constructor(
    private readonly h: SenseHost,
    private readonly after: (ms: number, fn: () => void) => unknown,
    private readonly cancel: (t: unknown) => void,
    private readonly safe: (f: () => void) => void,
  ) {}

  /** The visitor typed, chose or pressed something (the runtime has just recorded it, or it is no user action). */
  acted(e: Event): void {
    const u = this.h.user?.();
    const t = hit(e) as Element | null;
    if (!u || !t?.attributes || this.asks.has(u.id)) return;
    const active = (t.ownerDocument as Document | null)?.activeElement;
    const el =
      e.type === "click" ? (t.closest("button,a,[role],label,li") ?? t) : e.type !== "submit" ? t : active && t.contains(active) && said(active) ? active : (t.querySelector("input:not([type=hidden]),textarea,select") ?? (e as SubmitEvent).submitter ?? t);
    const ask: Ask = { id: u.id, t: u.start, el, typed: e.type === "input", had: marks(el), got: new Set(), rs: [] };
    this.asks.set(u.id, ask);
    if (this.asks.size > MAX_ASKS) this.asks.delete(this.asks.keys().next().value!);
    this.watch(ask, ASK_MS);
  }

  /** The action behind a request; the last one before it when nobody knows (React may send it in a task of its own). */
  ask(op: OpRec): Ask | undefined {
    const u = this.h.env.ops.userOf(op);
    let x: Ask | undefined;
    for (const a of this.asks.values()) if (u ? a.id === u.id : a.id < op.id) x = a;
    return x;
  }

  /**
   * Two actions pressed two buttons that stand beside each other: no slip does that. A button that is gone or hidden may
   * have made room for the other one, and then they are one to the visitor.
   */
  apart(old: OpRec, u: OpRec): boolean {
    const [a, b] = [old, u].map((o) => this.asks.get(o.id)?.el.closest<HTMLElement>(BUTTON));
    return !!a && !!b && !a.contains(b) && !b.contains(a) && a.isConnected && (a.checkVisibility?.() ?? true);
  }

  /** A read went out: what its action put on the page is there a moment after the app's code is done. */
  sent(op: OpRec): void {
    const x = this.ask(op);
    if (!x) return;
    x.v ??= said(x.el);
    if (!this.open.has(x)) return void (x.over = true); // nobody looked when it did
    this.cancel(this.open.get(x));
    this.open.set(x, this.after(0, () => this.watch(x, SENT_MS)));
  }

  private get doc(): Document | undefined {
    return this.h.global.document as Document | undefined;
  }

  pair(a: OpRec, b: OpRec): Pair | undefined {
    const [x, y] = [this.ask(a), this.ask(b)];
    return x && y && x !== y ? { a, b, x, y } : undefined;
  }

  /** Write down what changes on the page from now on, for `ms`. */
  watch(c: Changes, ms: number): void {
    const body = this.doc?.body;
    this.obs ??= observer(this.h.global, (rs) => this.safe(() => this.see(rs)));
    if (!this.obs || !body?.nodeType) return void (c.over = true);
    this.see();
    if (!this.open.size) this.obs.observe(body, ALL);
    this.cancel(this.open.get(c));
    this.open.set(c, this.after(ms, () => this.close(c)));
  }

  close(c: Changes): void {
    this.see();
    this.cancel(this.open.get(c));
    this.open.delete(c);
    if (!this.open.size) this.obs?.disconnect();
  }

  /** Forget the actions before `t`; true when some are left. */
  forget(t: number): boolean {
    for (const [id, x] of this.asks) if (x.t < t) this.asks.delete(id);
    return this.asks.size > 0;
  }

  off(): void {
    this.obs?.disconnect();
    this.open.clear();
    this.asks.clear();
  }

  private see(rs = this.obs?.takeRecords() ?? []): void {
    if (!rs.length) return;
    for (const c of [...this.open.keys()]) {
      if (c.on) c.on();
      else if (c.rs.length + rs.length > MAX_CHANGES) c.over = true;
      else c.rs.push(...rs);
      const { el, had, got } = c as Ask;
      if (el && rs.some((r) => r.target === el)) for (const m of marks(el)) if (!had.includes(m)) got.add(m);
    }
  }

  /**
   * Whether the page says that `b` was asked for and `a` no longer. 1: whatever else the visitor did since, 2: as long
   * as they did nothing else, 3: and only where answers are known to take each other's place, 0: it does not.
   *
   *   the same question    says nothing: the answer that took longer may even be the one that knows more
   *   one field            says something else now than when it sent `a`: typed on, emptied, another choice; and also
   *                        when it was filled in by a suggestion, which is gone since, and `b` asks for what it says
   *   one button           was pressed again, for something else: the next page, and the next
   *   two controls         `b` still asks for what the first one says (or for what it says now), and the second one has
   *                        not gone back to what `a` has; or `b` asks for all that `a` does and one thing more
   *   two buttons          the mark that the first got when it was pressed (a tab, a filter) is on the second now; without
   *                        a mark: they ask for two things of one kind (rows, the week before and after)
   *
   * And it does not ask for `a` again (`back`).
   */
  over(p: Pair): 0 | 1 | 2 | 3 {
    const { a, b, x, y } = p;
    if (!x.el.isConnected || a.url === b.url || x.v === undefined || this.back(p)) return 0;
    const { first, moved, mine, other, was } = this.change(p);
    if (moved || this.marked(p)) return 1;
    if (one(x.el, y.el)) return isField(x.el) ? 1 : 2;
    if (!mine || (!first && other)) return 0;
    if (isField(y.el)) return 1;
    // (a request of a timer's, long after the press, is not about what the button says)
    const { ops, when } = this.h.env;
    if (!ops.userOf(b) && when(b) - when(y.t) > SENT_MS) return 0;
    return first || !was ? 2 : 3;
  }

  /** A mark that both controls got when they were pressed is on the second one, and no longer on the first. */
  private marked({ x, y }: Pair): boolean {
    const [m, n] = [marks(x.el), marks(y.el)];
    return [...y.got].some((k) => x.got.has(k) && n.includes(k) && !m.includes(k));
  }

  /**
   * How `b` differs from `a`: `first`: it still has what the first control said. `moved`: it has what that says now, and
   * `a` has not. `mine`: what the second one says (`was`: what `a` has there). `other`: and something else.
   */
  private change({ a, b, x, y }: Pair): { first: boolean; moved: boolean; mine: boolean; other: boolean; was: string } {
    const [A, B] = [parts(a), parts(b)];
    const at = (m: Map<string, string>, k: string | undefined) => (k && m.get(k)) ?? "";
    const now = said(x.el);
    const first = x.v ? [...A.keys()].find((k) => at(A, k) === x.v && at(B, k) === x.v) : undefined;
    const moved = !!now && now !== x.v && [...B].some(([k, v]) => v === now && at(A, k) !== now);
    const differ = [...new Set([...A.keys(), ...B.keys()])].filter((k) => k !== first && at(A, k) !== at(B, k));
    const mine = isField(y.el) ? differ.find((k) => at(B, k) === y.v) : differ[0];
    return { first: !!first, moved, mine: !!mine, other: differ.length > 1, was: at(A, mine) };
  }

  /** Whether the page asks for `a` again: the field or the mark went back, or a button that says it was pressed. */
  back(p: Pair): boolean {
    const { a, b, x, y } = p;
    const { was, moved } = this.change(p);
    for (const z of this.asks.values()) if (z.id > y.id && !isField(z.el) && [x.v, was].includes(norm(z.el.textContent) || "?")) return true;
    if (moved && x.el.isConnected) return false;
    if (!y.el.isConnected) return true;
    if (one(x.el, y.el)) return isField(x.el) && said(x.el) === x.v;
    return this.marked({ a: b, b: a, x: y, y: x }) || (isField(y.el) && y.v !== was && said(y.el) === was);
  }

  /** The visitor was still typing one word: an answer to a part of it is never to be seen next to the answer to more of it. */
  typing({ x, y }: Pair): boolean {
    return x.typed && y.typed && x.el === y.el && x.v !== undefined && y.v !== undefined && (y.v.startsWith(x.v) || x.v.startsWith(y.v));
  }

  /**
   * The text of the places where the newer answer (`words`; `landed`: what changed as it did) replaced something that was
   * there before the older one was asked for, or that the newer question took away. In a log or a list that grows there
   * is none.
   */
  slot({ x, y }: Pair, landed: Changes, words: string[]): string {
    this.see();
    if (x.over || y.over || landed.over) return "";
    const fresh = new Set<Node>();
    const asks = new Set(y.rs);
    for (const r of landed.rs) asks.delete(r);
    const places = new Map<Node, { n: number; kind: string }>();
    let text = "";
    for (const r of new Set([...x.rs, ...y.rs, ...landed.rs])) {
      const t = r.target;
      if (r.type === "characterData" && t.isConnected && !fresh.has(t) && r.oldValue?.trim()) text += `${(t as Text).data} `;
      for (const k of r.removedNodes) {
        const by = asks.has(r);
        if (!filled(k) || (fresh.has(k) && !by)) continue;
        const p = places.get(t) ?? { n: 0, kind: "" };
        places.set(t, p);
        if (by) p.n = Infinity;
        p.n++;
        p.kind = kindOf(k);
      }
      for (const k of r.addedNodes) fresh.add(k);
    }
    for (const [t, { n, kind }] of places) {
      const kids = [...t.childNodes].filter(filled);
      // rows that both answers have may have stayed: each one there is a row of the newer answer, with a word of its own
      const all = () => {
        const texts = kids.map((k) => k.textContent!);
        return kids.length <= MAX_ROWS && texts.every((s) => words.some((w) => s.includes(w) && texts.filter((o) => o.includes(w)).length === 1));
      };
      // a hint or a placeholder is no answer: rows of the same kind are, or the text of one element
      if (t.isConnected && kids.length && (n === Infinity || (kindOf(kids[0]) === kind && (n > 1 || kind[0] === "#"))) && (kids.every((k) => fresh.has(k)) || all())) text += `${t.textContent} `;
    }
    return text;
  }
}
