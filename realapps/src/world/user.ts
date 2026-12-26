// Scripted user on virtual time. Steps run in order, each at max(scheduled time, previous step done), as
// user-phase tasks (after every other task due at the same instant, like input arriving between tasks). Events are
// dispatched the way @testing-library/user-event does it (pointer/mouse/focus/key/beforeinput/input/change
// sequences, native value setters so framework value trackers see the change); they are untrusted, which the
// runtime's DOM observer accepts when no operation is ambient.

import type { Step } from "../shared/types.js";
import type { VirtualLoop } from "./loop.js";
import { ANEW_MS, landing } from "../../../sim/src/app/again.js";
import { hashAll, Rng } from "../../../sim/src/rng.js";

const USER_PHASE = 1;

export interface DriverHooks {
  /** Called synchronously before each atomic input dispatch (step index, sub-action index). */
  begin(step: Step, sub: number): void;
  end(): void;
  inflight(): number;
  /** Nothing came of step `of`, nor of what was pressed there after it: their requests failed. */
  failed(of: number, tries: readonly Try[]): boolean;
  skipped(step: Step, why: string): void;
  /** `again`: the press before it on the same spot, whether something else stands there by now, and is disabled. */
  ran(step: Step, el?: Element, again?: { gap: number; moved: boolean; off: boolean }): void;
}

/** A press: which step, and when. */
export interface Try {
  i: number;
  t: number;
}

/** Where a step pressed: what stood there, which of its kind it was, where the pointer has been since, how it looked. */
interface Spot {
  sel: string;
  at: number;
  el: Element;
  x: number;
  y: number;
  look: string;
  /** The words of its item. */
  says: string[];
  t: number;
  /** The presses there so far. */
  tries: Try[];
}

function deepQueryAll(root: ParentNode, sel: string): Element[] {
  const parts = sel.split(">>>").map((s) => s.trim());
  let scope: ParentNode[] = [root];
  for (let i = 0; i < parts.length; i++) {
    const found: Element[] = [];
    for (const s of scope) found.push(...Array.from(s.querySelectorAll(parts[i]!)));
    if (i === parts.length - 1) return found;
    scope = found.map((e) => (e as Element & { shadowRoot: ShadowRoot | null }).shadowRoot).filter(Boolean) as ParentNode[];
  }
  return [];
}

function visible(el: Element): boolean {
  if (!el.isConnected) return false;
  const he = el as HTMLElement;
  if (he.hidden) return false;
  return el.getClientRects().length > 0;
}

function textOf(el: Element): string {
  const he = el as HTMLElement;
  return (he.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
}

const ITEM = "li, tr, article, [data-id], [data-key], .card, .item, .row, .result, .product, .todo, .message, .post, .entry, .line, .slot";

/** Identity tokens of the item an element belongs to: words of its list item / card / row, its numbers as weaker
 * evidence ("#n:": counts and prices change), and its own label. "#own:" marks what the item says and its neighbours do
 * not: a user looking for "Buy milk" does not take another row when it is gone. Pins a step to one entity across runs. */
export function pinOf(el: Element): string[] {
  let host: Element | null = el.closest(ITEM);
  if (!host) {
    const root = el.getRootNode();
    const h = (root as ShadowRoot).host;
    host = h ? h.closest(ITEM) ?? h : null;
  }
  // controls outside any list item (a unique "Save" button) are not pinned: the selector identifies them; neither
  // is a one-off container (a detail <article>): only hosts that repeat among their siblings are list items
  if (!host || host === el) return [];
  const sibs = host.parentElement ? Array.from(host.parentElement.children).filter((c) => c.tagName === host!.tagName) : [];
  if (sibs.length < 2) return [];
  const own = new Set(words(textOf(el)));
  const t = textOf(host);
  if (t.length > 400) return [];
  // look-alike controls in one row ("2" favourites and "2" page link): the control's own label and its index among
  // the row's controls of the same tag tell them apart
  const label = textOf(el).toLowerCase().slice(0, 30);
  const same = Array.from(host.querySelectorAll(el.tagName)).filter((x) => x !== host);
  const mine = [...new Set(words(t).filter((w) => !own.has(w)))].slice(0, 24);
  const nums = numbers(t).slice(0, 6);
  const others = sibs.filter((s) => s !== host).slice(0, 60).map((s) => textOf(s));
  const rare = (xs: string[], of: (s: string) => string[]) => {
    const n = new Map<string, number>();
    for (const o of others) for (const w of new Set(of(o))) n.set(w, (n.get(w) ?? 0) + 1);
    return xs.filter((w) => (n.get(w) ?? 0) * 3 <= others.length && (n.get(w) ?? 0) < others.length);
  };
  const telling = rare(mine, words);
  return [...mine, ...nums, ...(telling.length ? telling : rare(nums, numbers)).map((w) => `#own:${w}`), `#label:${label}`, `#idx:${same.indexOf(el)}`];
}

/** How a control and its row look: what a visitor sees change. */
function lookOf(el: Element): string {
  if (!visible(el)) return "";
  const row = el.closest(ITEM) ?? el;
  const marks = ["class", "aria-pressed", "aria-checked", "aria-busy", "disabled"].map((k) => el.getAttribute(k) ?? "");
  return JSON.stringify([textOf(row).slice(0, 400), row.className, ...marks, (el as HTMLInputElement).checked]);
}
const saysOf = (el: Element): string[] => words(textOf(el.closest(ITEM) ?? el));
/** Most of what stood there is gone: another item, not the same one that says "Saving". */
export const another = (was: string[], now: string[]): boolean => was.length > 0 && was.filter((w) => !now.includes(w)).length > was.length / 2;
/** What kind of control it is, for the count of second presses. */
export function controlOf(el: Element): string {
  const c = el.closest("button,a,label,input,select,summary,[role]") ?? el;
  const role = c.getAttribute("role");
  const type = c.getAttribute("type");
  const kind = /^(checkbox|radio)$/.test(type ?? "") || /^(checkbox|switch|menuitemcheckbox)$/.test(role ?? "") || c.localName === "label" ? "checkbox" : c.localName === "button" ? ((c as HTMLButtonElement).form && type !== "button" ? "submit button" : "button") : c.localName === "a" ? "link" : role ?? c.localName;
  return c.closest(ITEM) && c.closest(ITEM) !== c ? `${kind} in a row` : kind;
}
const DISABLED = "button:disabled,input:disabled,select:disabled,textarea:disabled";

const words = (s: string): string[] => s.toLowerCase().replace(/[0-9]+/g, " ").split(/[^a-z\u00c0-\u024f]+/).filter((w) => w.length >= 3);
const numbers = (s: string): string[] => [...new Set(s.match(/[0-9]+/g) ?? [])].map((d) => `#n:${d}`);

function pinScore(pin: string[], el: Element): number {
  if (!pin.length) return 0;
  const have = new Set(pinOf(el));
  let n = 0;
  let all = 0;
  let own = 0;
  let mine = 0;
  for (const w of pin) {
    if (w.startsWith("#own:")) {
      own++;
      if (have.has(w.slice(5))) mine++;
      continue;
    }
    const weight = w.startsWith("#n:") ? 0.2 : 1;
    all += weight;
    if (have.has(w)) n += weight;
  }
  // none of what told the item from its neighbours: another item
  if (own && !mine) return 0;
  return n / all;
}

export class UserDriver {
  private i = 0;
  private busyUntil = 0;
  private lastFocus: Element | null = null;
  private dirtyValue = false;

  constructor(
    private w: Window & typeof globalThis,
    private loop: VirtualLoop,
    private steps: Step[],
    private ideal: boolean,
    private hooks: DriverHooks,
  ) {}

  /** Recovery chains (manifest `recover`) and the ideal run's alternative picks (reused by every other run). */
  recover: Step[][] = [];
  altPicks: Record<number, number> | undefined;
  /** By finger. */
  touch = false;
  /** By keyboard, where the browser makes a click of it. */
  keys = false;
  /** Ideal run: the alternative each step ended up as, and how long the user looked for the step first: j + ms / 1e6
   * (the other runs' user looks as long, or the same actions would come seconds apart). */
  picked: Record<number, number> = {};
  private lookedSince = new Map<number, number>();
  private injected: Step[] = [];
  private recoveries = 0;
  private altTried = new Map<number, number>();

  start(): void {
    this.next();
  }

  private next(): void {
    if (this.injected.length) {
      const st = this.injected.shift()!;
      this.loop.at(Math.max(this.busyUntil, this.loop.now), () => this.run(st, 0), "user", USER_PHASE);
      return;
    }
    const none = (s: Step) => (this.ideal ? !!s.accidental || s.when === "failed" : this.altPicks?.[s.i] === -2);
    while (this.i < this.steps.length && none(this.steps[this.i]!)) this.i++;
    if (this.i >= this.steps.length) return;
    let st = this.steps[this.i++]!;
    // every run takes the alternative the ideal run's user took
    const picked = !this.ideal ? this.altPicks?.[st.i] : undefined;
    let looked = 0;
    if (picked !== undefined && picked >= 0 && st.alts?.[Math.floor(picked)]) {
      looked = Math.round((picked % 1) * 1e6);
      st = { ...st.alts[Math.floor(picked)]!, i: st.i, t: st.t };
    }
    // a press again follows the one before it as fast as it was meant to, however long that one had to wait (but nobody
    // waits to see whether something failed: who is late goes on)
    const first = st.when === "failed" ? undefined : st.repeatOf ?? st.again?.of;
    const spot = first === undefined ? undefined : this.spots.get(first);
    const gap = spot ? st.t - this.steps[st.i - 1]!.t : 0;
    const at = Math.max(st.t, this.busyUntil, this.loop.now, spot ? spot.t + gap : 0) + looked;
    this.loop.at(at, () => this.run(st, 0), "user", USER_PHASE);
  }

  /** A recovery chain whose precondition holds now (e.g. the app signed the user out), if any. */
  private recoveryNow(): Step[] | null {
    if (this.recoveries >= 6) return null;
    for (const chain of this.recover) {
      const h = chain[0];
      if (!h?.requires) continue;
      try {
        if (deepQueryAll(this.w.document, h.requires).some((e) => visible(e) && (!h.requiresText || textOf(e).toLowerCase().includes(h.requiresText.toLowerCase())))) return chain;
      } catch {
        /* bad selector */
      }
    }
    return null;
  }

  /** Ideal run: replace a step that cannot be taken by its next alternative (the user does something else). */
  private tryAlt(st: Step): boolean {
    if (!this.ideal || !st.alts?.length || st.i >= 100000) return false;
    const orig = this.steps.find((x) => x.i === st.i);
    if (!orig?.alts?.length) return false;
    const j = (this.altTried.get(st.i) ?? -1) + 1;
    if (j >= orig.alts.length) return false;
    this.altTried.set(st.i, j);
    const alt: Step = { ...orig.alts[j]!, i: st.i, t: st.t };
    this.picked[st.i] = j + Math.min(900000, Math.round(this.loop.now - (this.lookedSince.get(st.i) ?? this.loop.now))) / 1e6;
    this.hooks.skipped(st, "alt");
    this.loop.schedule(0, () => this.run(alt, 0), "user", USER_PHASE);
    return true;
  }

  /**
   * What stands now where an earlier step pressed; the pointer has not moved since. The same element, or, when that is
   * gone or stands elsewhere, the one of its kind in its place: a row went away, and the next one's button moved up.
   * Told by the order of the elements, not by pixels, which are not the same on every machine.
   */
  private there(s: Spot): Element | null {
    const els = deepQueryAll(this.w.document, s.sel).filter(visible);
    const k = els.indexOf(s.el);
    if (k === s.at) return s.el;
    if (k < 0 && visible(s.el)) {
      // it is there, and called something else since it was pressed ("free" became "mine")
      const r = s.el.getBoundingClientRect();
      if (s.x >= r.left && s.x <= r.right && s.y >= r.top && s.y <= r.bottom) return s.el;
    }
    return els[s.at] ?? null;
  }

  private find(st: Step): Element | null {
    let els = deepQueryAll(this.w.document, st.sel).filter(visible);
    if (st.text) els = els.filter((e) => textOf(e).toLowerCase().includes(st.text!.toLowerCase()));
    if (!els.length) return null;
    // the same intent as the ideal run's user: the element whose list item matches the pinned item best
    const pin = this.pins?.[st.i];
    if (pin && pin.length) {
      let best: Element | null = null;
      let bestScore = -1;
      for (const e of els) {
        const sc = pinScore(pin, e);
        if (sc > bestScore + 1e-9) {
          best = e;
          bestScore = sc;
        }
      }
      return bestScore >= 0.6 ? best : null;
    }
    return els[(st.nth ?? 0) % els.length]!;
  }

  /** Where each step pressed; the presses that repeat one share its spot. */
  private spots = new Map<number, Spot>();
  /** Ideal run: what each step acted on (exported as RunResult.pins). */
  recorded: Record<number, string[]> = {};
  pins: Record<number, string[]> | undefined;

  /** Longest wait of a visitor who presses again on purpose, for the page to show the press before. */
  static LOOK = 2500;
  /** Sooner nobody has noticed that a press failed. */
  static NOTICE = 800;

  /** A press that comes again on the same spot, by accident or meant: lands on what stands there, or on nothing. */
  private pressAgain(st: Step, first: number, waited: number): void {
    const s = this.spots.get(first);
    // (the ideal run's visitor did something else instead: that is not done twice)
    if (!s || (st.again && (this.ideal ? this.altTried.has(first) : (this.altPicks?.[first] ?? -1) >= 0))) return this.leave(st, "repeat-of-other");
    if (st.when === "failed" && (this.loop.now - s.t < UserDriver.NOTICE || !this.hooks.failed(first, s.tries))) return this.leave(st, "not-failed");
    const el = this.there(s);
    if (st.again && waited < UserDriver.LOOK) {
      const wait = !el || el.closest(DISABLED) || (st.again.look && el === s.el && lookOf(el) === s.look);
      if (wait) return void this.loop.schedule(100, () => this.run(st, waited + 100), "user-wait", USER_PHASE);
      // seen, and then pressed
      if (waited && st.again.look && !this.seen.has(st.i)) {
        this.seen.add(st.i);
        return void this.loop.schedule(200, () => this.run(st, waited), "user-wait", USER_PHASE);
      }
    }
    if (!el) return this.leave(st, "gone");
    // (nobody presses out of impatience when something else stands there by now: that is an answer)
    if (st.accidental && st.when === "inflight" && el !== s.el && another(s.says, saysOf(el))) return this.leave(st, "answered");
    const now = this.loop.now;
    this.hooks.ran(st, el, { gap: now - s.t, moved: el !== s.el, off: !!el.closest(DISABLED) });
    const at = this.aim(el, st, s);
    Object.assign(s, { el, look: lookOf(el), says: saysOf(el), t: now, x: at.clientX, y: at.clientY });
    s.tries.push({ i: st.i, t: now });
    this.atomic(st, 0, () => (st.kind === "click" || st.kind === "check" ? this.click(el, st, at) : this.act(st, el)));
    this.busyUntil = this.loop.now;
    this.next();
  }
  private seen = new Set<number>();
  /** A repeat that does not happen. What the ideal run's visitor does not do on purpose, nobody does (altPicks). */
  private leave(st: Step, why: string): void {
    if (this.ideal && st.again) this.picked[st.i] = -2;
    this.hooks.skipped(st, why);
    this.busyUntil = this.loop.now;
    this.next();
  }

  private skippedSteps = new Set<number>();
  private reqOk = new Set<number>();

  private skip(st: Step, why: string): void {
    if ((why === "precondition" || why === "missing" || why === "after") && this.tryAlt(st)) return;
    this.skippedSteps.add(st.i);
    this.hooks.skipped(st, why);
    this.busyUntil = this.loop.now;
    this.next();
  }

  /** Affordances whose steps actually ran (minus those reset since). */
  private ranAff = new Set<string>();

  /** Grace (virtual ms) for a `requires` precondition: a few-ms difference in when a response lands (e.g. GenClass
   * holding it briefly) must not flip whether the user can take the step. */
  static REQUIRES_GRACE = 300;

  private run(st: Step, waited: number): void {
    if (this.ideal && !this.lookedSince.has(st.i)) this.lookedSince.set(st.i, this.loop.now);
    // a recovery the user must make first (only before a scheduled step, never inside a recovery chain)
    if (waited === 0 && st.i < 100000 && this.recover.length && !this.injected.length) {
      const chain = this.recoveryNow();
      if (chain) {
        this.recoveries++;
        this.injected = [...chain.slice(1), st];
        this.loop.schedule(0, () => this.run(chain[0]!, 0), "user", USER_PHASE);
        return;
      }
    }
    if (waited === 0 && st.head !== undefined && st.head !== st.i && this.skippedSteps.has(st.head)) return this.skip(st, "chain");
    // a repeat of a step the user could not take does not happen either
    const first = st.repeatOf ?? st.again?.of;
    if (waited === 0 && first !== undefined && this.skippedSteps.has(first)) return this.leave(st, "repeat-of-skipped");
    // `after`: one of these affordances must have actually run (not just been scheduled)
    if (waited === 0 && st.after?.length && !st.after.some((a) => this.ranAff.has(a))) return this.skip(st, "after");
    if (st.requires && !this.reqOk.has(st.i)) {
      let ok = false;
      try {
        ok = deepQueryAll(this.w.document, st.requires).some((e) => visible(e) && (!st.requiresText || textOf(e).toLowerCase().includes(st.requiresText.toLowerCase())));
      } catch {
        ok = false;
      }
      if (!ok) {
        if (waited >= UserDriver.REQUIRES_GRACE) return this.skip(st, "precondition");
        this.loop.schedule(100, () => this.run(st, waited + 100), "user-wait", USER_PHASE);
        return;
      }
      this.reqOk.add(st.i);
    }
    if (st.when === "inflight" && this.hooks.inflight() === 0) {
      this.hooks.skipped(st, "not-inflight");
      this.busyUntil = this.loop.now;
      this.next();
      return;
    }
    if (first !== undefined) return this.pressAgain(st, first, waited);
    let el = this.find(st);
    if (el && st.requires && this.reqOk.has(st.i)) {
      // the precondition must still hold when the user acts (e.g. a text that appears while waiting)
      let ok = false;
      try {
        ok = deepQueryAll(this.w.document, st.requires).some((e) => visible(e) && (!st.requiresText || textOf(e).toLowerCase().includes(st.requiresText.toLowerCase())));
      } catch {
        ok = false;
      }
      if (!ok) el = null;
    }
    if (!el) {
      const limit = st.waitMs ?? 2000;
      if (waited >= limit) return this.skip(st, "missing");
      this.loop.schedule(100, () => this.run(st, waited + 100), "user-wait", USER_PHASE);
      return;
    }
    // (a step that had to wait for its element can come right after another one on the same control; not all of them wait
    // for the same instant)
    const anew = ANEW_MS * new Rng(hashAll("anew", st.i, st.sel)).float(1, 2);
    const soon = st.kind !== "type" && this.under(el) ? this.lastClick!.t + anew - this.loop.now : 0;
    if (soon > 0) return void this.loop.schedule(soon, () => this.run(st, waited + soon), "user-wait", USER_PHASE);
    this.hooks.ran(st, el);
    this.ranAff.add(st.intent.affordance);
    for (const r of st.resets ?? []) this.ranAff.delete(r);
    if (st.kind !== "type") {
      const c = this.aim(el, st);
      this.spots.set(st.i, { sel: st.sel, at: deepQueryAll(this.w.document, st.sel).filter(visible).indexOf(el), el, x: c.clientX, y: c.clientY, look: lookOf(el), says: saysOf(el), t: this.loop.now, tries: [{ i: st.i, t: this.loop.now }] });
    }
    if (this.ideal && st.kind !== "type" && st.kind !== "key") {
      const pin = pinOf(el);
      if (pin.length) this.recorded[st.i] = pin;
    }
    switch (st.kind) {
      case "type":
        this.typeInto(st, el);
        return;
      default:
        this.atomic(st, 0, () => this.act(st, el));
        this.busyUntil = this.loop.now;
        this.next();
    }
  }

  private atomic(st: Step, sub: number, fn: () => void): void {
    this.hooks.begin(st, sub);
    try {
      fn();
    } catch (e) {
      this.w.reportError?.(e);
    } finally {
      this.hooks.end();
    }
  }

  private center(el: Element): { clientX: number; clientY: number } {
    const r = el.getBoundingClientRect();
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  }

  private focus(el: Element): void {
    const d = this.w.document;
    const prev = d.activeElement;
    if (prev === el) return;
    if (prev && this.dirtyValue && (prev instanceof HTMLInputElement || prev instanceof HTMLTextAreaElement)) {
      prev.dispatchEvent(new Event("change", { bubbles: true }));
    }
    this.dirtyValue = false;
    // a user who clicks an element is looking at it: focusing never scrolls (scrolling is real-time; see loop.ts)
    if (typeof (el as HTMLElement).focus === "function") (el as HTMLElement).focus({ preventScroll: true });
    this.lastFocus = el;
  }

  private mouse(el: Element, type: string, c = this.center(el)): void {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true, button: 0, buttons: type.endsWith("down") ? 1 : 0, view: this.w, ...c, ...(type.startsWith("pointer") ? { pointerId: 1, pointerType: this.touch ? "touch" : "mouse", isPrimary: true } : {}) }));
  }

  /** The browser's click count (MouseEvent.detail): clicks on one element within the double-click time count up. */
  private lastClick: { el: Element; t: number; n: number; at?: { x: number; y: number } } | null = null;

  /** The last press was on `el`, or on what stood in its place then (many pages draw a row anew). */
  private under(el: Element): boolean {
    const l = this.lastClick;
    const r = el.getBoundingClientRect();
    return !!l && (l.el === el || (!!l.at && l.at.x >= r.left && l.at.x <= r.right && l.at.y >= r.top && l.at.y <= r.bottom));
  }

  /** Where step `st` presses `el`; `spot`: where the press was that it comes after. */
  private aim(el: Element, st: Step, spot?: Spot): { clientX: number; clientY: number } {
    const r = el.getBoundingClientRect();
    const l = this.lastClick;
    const last = spot ?? (this.under(el) && l!.at ? { ...l!.at, t: l!.t } : null);
    const p = landing(new Rng(hashAll("hand", st.i, st.sel)), this.touch, { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }, last, this.loop.now - (last?.t ?? 0));
    return { clientX: p.x, clientY: p.y };
  }

  /** `again`: where a press lands that comes after another one on the same spot. */
  private click(el: Element, st: Step, again?: { clientX: number; clientY: number }): void {
    const control = this.keys && el.closest<HTMLElement>("button,a[href],input[type=checkbox],input[type=radio]");
    if (control) return this.keyPress(control, !!again && !!st.accidental);
    const c = again ?? this.aim(el, st);
    const l = this.lastClick;
    const detail = l && l.el === el && this.loop.now - l.t < 500 ? l.n + 1 : 1;
    this.lastClick = { el, t: this.loop.now, n: detail, at: { x: c.clientX, y: c.clientY } };
    this.mouse(el, "pointerdown", c);
    const ok = el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, detail, view: this.w, ...c }));
    const focusable = el.closest("button,a,input,select,textarea,[tabindex],summary") ?? el;
    if (ok) this.focus(focusable);
    this.mouse(el, "pointerup", c);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, composed: true, button: 0, detail, view: this.w, ...c }));
    // el.click() would report a click count of 0; like it, a disabled control does nothing
    if (el.closest(DISABLED)) return;
    el.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, composed: true, button: 0, detail, view: this.w, pointerId: 1, pointerType: this.touch ? "touch" : "mouse", isPrimary: true, ...c }));
  }

  /** `slip`: the key goes down once more without looking, and reaches what has the focus. */
  private keyPress(el: HTMLElement, slip: boolean): void {
    const there = (el.getRootNode() as Document | ShadowRoot).activeElement === el;
    if (el.matches(DISABLED) || (slip && !there)) return;
    this.lastClick = { el, t: this.loop.now, n: 0 };
    if (!there) this.key(this.w.document.activeElement ?? this.w.document.body, "Tab");
    this.focus(el);
    const box = el.localName === "input";
    const ok = this.key(el, box ? " " : "Enter");
    if (box) this.keyUp(el, " ");
    if (ok) el.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, composed: true, button: 0, detail: 0, view: this.w, pointerId: -1, pointerType: "" }));
    if (!box) this.keyUp(el, "Enter");
  }

  private key(el: Element, key: string): boolean {
    const code = key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : key === " " ? "Space" : "") : key;
    const keyCode = key === "Enter" ? 13 : key === "Escape" ? 27 : key === "Backspace" ? 8 : key === "Tab" ? 9 : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
    const init = { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true, view: this.w };
    const ok = el.dispatchEvent(new KeyboardEvent("keydown", init));
    if (ok && key.length === 1) el.dispatchEvent(new KeyboardEvent("keypress", { ...init, charCode: key.charCodeAt(0) }));
    return ok;
  }

  private keyUp(el: Element, key: string): void {
    el.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, composed: true, view: this.w }));
  }

  private setValue(el: Element, v: string): void {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, v);
    else (el as HTMLInputElement).value = v;
  }

  private input(el: Element, data: string | null, inputType: string): void {
    el.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: false, composed: true, data, inputType }));
  }

  private act(st: Step, el: Element): void {
    switch (st.kind) {
      case "click":
      case "dblclick":
        this.click(el, st);
        if (st.kind === "dblclick") {
          this.click(el, st);
          el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, composed: true, view: this.w, ...this.center(el) }));
        }
        return;
      case "hover":
        this.mouse(el, "pointerover");
        el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, composed: true, view: this.w }));
        el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false, composed: true, view: this.w }));
        return;
      case "check":
        this.click(el, st);
        return;
      case "select": {
        const s = el as HTMLSelectElement;
        this.focus(s);
        const opts = Array.from(s.options);
        const o = opts.find((x) => x.value === st.value) ?? opts.find((x) => x.text.trim() === st.value) ?? (st.value === undefined ? opts[((st.nth ?? 0) % Math.max(1, opts.length))] : undefined);
        if (!o) return;
        this.setValue(s, o.value);
        s.dispatchEvent(new Event("input", { bubbles: true }));
        s.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
      case "clear": {
        this.click(el, st);
        this.setValue(el, "");
        this.input(el, null, "deleteContentBackward");
        this.dirtyValue = true;
        return;
      }
      case "key": {
        const target = this.w.document.activeElement && this.w.document.activeElement !== this.w.document.body ? this.w.document.activeElement : el;
        const k = st.key ?? st.value ?? "Enter";
        const ok = this.key(target, k);
        if (ok && k === "Enter") this.implicitSubmit(target);
        this.keyUp(target, k);
        return;
      }
    }
  }

  private implicitSubmit(el: Element): void {
    const f = (el as HTMLInputElement).form;
    if (f && el instanceof HTMLInputElement) {
      // (it is the press of its button: that is not pressed anew in the same instant)
      const b = f.querySelector("button:not([type]),[type=submit]");
      if (b) this.lastClick = { el: b, t: this.loop.now, n: 0 };
      try {
        f.requestSubmit();
      } catch {
        /* ignore */
      }
    }
  }

  private typeInto(st: Step, el: Element): void {
    const text = st.value ?? "";
    const delays = st.keyMs ?? [];
    let j = 0;
    let sub = 0;
    // focus (click) first
    this.atomic(st, sub++, () => {
      this.click(el, st);
      if (st.clear && ((el as HTMLInputElement).value ?? "") !== "") {
        this.setValue(el, "");
        this.input(el, null, "deleteContentBackward");
        this.dirtyValue = true;
      }
    });
    const typeOne = () => {
      if (j >= text.length) {
        if (st.enter) {
          this.atomic(st, sub++, () => {
            const ok = this.key(el, "Enter");
            if (ok) this.implicitSubmit(el);
            this.keyUp(el, "Enter");
          });
        }
        this.busyUntil = this.loop.now;
        this.next();
        return;
      }
      const ch = text[j]!;
      const target = el.isConnected ? el : this.w.document.activeElement ?? el;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        // the field went away (view changed): the rest of the text is not typed anywhere
        this.busyUntil = this.loop.now;
        this.next();
        return;
      }
      this.atomic(st, sub++, () => {
        const ok = this.key(target, ch === "\b" ? "Backspace" : ch);
        if (ok) {
          const cur = (target as HTMLInputElement).value ?? "";
          if (ch === "\b") {
            this.setValue(target, cur.slice(0, -1));
            this.input(target, null, "deleteContentBackward");
          } else {
            const before = new InputEvent("beforeinput", { bubbles: true, cancelable: true, composed: true, data: ch, inputType: "insertText" });
            if (target.dispatchEvent(before)) {
              const max = (target as HTMLInputElement).maxLength;
              if (!(max > 0 && cur.length >= max)) {
                this.setValue(target, cur + ch);
                this.input(target, ch, "insertText");
              }
            }
          }
          this.dirtyValue = true;
        }
        this.keyUp(target, ch === "\b" ? "Backspace" : ch);
      });
      j++;
      const d = delays[j - 1] ?? 120;
      this.loop.schedule(d, typeOne, "user-key", USER_PHASE);
    };
    this.loop.schedule(delays.length ? 30 : 0, typeOne, "user-key", USER_PHASE);
  }
}
