// Runtime fixes for measured visual checks (docs/runtime/VISUAL.md section 11). The only module that writes to the
// page, and only behind the gate the engine checks (visual.fix allows the kind, guard or heal mode, sampled in,
// visible tab, no abstain condition, the kind not disabled, fewer than 50 fixes on this page). Never in observe.
//
// Two kinds of change:
// 1. An owned rule (text-invisible): one constructed stylesheet adopted by the document, one rule per fix and colour,
//    `[data-genclass-fix~="f3"] { color: rgb(...) !important }`, and that token on every element of the finding that
//    was measured unreadable. The colour is generated here, never page text, so the rule cannot inject CSS. App
//    classes and inline styles are never touched.
// 2. Removing one leaked inline declaration (pointer-events-leak, scroll-lock-stuck) on html or body, after recording
//    its value and priority. Locks set through classes or stylesheets are never touched.
//
// Every fix is re-measured 50 ms later and undone if it did not clear the threshold. A colour fix is computed for one
// background: it is re-measured on every periodic read, after class and style changes anywhere and when the colour
// scheme changes, and undone as soon as the background differs or the colour no longer reaches its target (the app's
// own colour may be right again, for example when an item stops being the active one). A fix on several elements is
// measured on each and comes off the ones it does not fit; the last one undoes it. Undo restores exactly what was
// there; a developer undo disables the kind for the session (three undos disable all fixes). When the app changes a
// fixed element's class or style, or replaces it, the fix is dropped, never restored over the app's write. Tokens
// carry a per-engine prefix, so two runtimes on one page never share a rule.

import type { AuditEntry, CheckFinding, Clock, VisualFixKind } from "../types.js";
import type { FixPlan } from "./draft.js";
import type { Win } from "./measure.js";

export const FIX_KINDS: VisualFixKind[] = ["text-invisible", "pointer-events-leak", "scroll-lock-stuck"];
export const MAX_FIXES = 50;
/** Elements one colour fix covers at most (as many as one pass measures). */
export const MAX_ELEMENTS = 200;
/** The undo reason when a colour fix no longer fits its element (a re-check may apply it again). */
export const CONTEXT_CHANGED = "the background or colour scheme changed, so the fix no longer fits";
/** The text changed under a colour fix, nobody refused it: a re-check may apply it again (at most twice per finding and page). */
export const mayReturn = (reason?: string): boolean => reason === CONTEXT_CHANGED || !!reason?.startsWith("the app ");
const ATTR = "data-genclass-fix";
/** The only colours a rule is written with: generated ones, never page text. */
const COLOUR = /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/;

export interface FixHost {
  win: Win;
  clock: Clock;
  audit(fix: NonNullable<AuditEntry["fix"]>): void;
  note(message: string, f: CheckFinding, important: boolean): void;
  warn(message: string): void;
  /** Run a write so that the engine's MutationObserver does not see it as an app change. */
  quietly(fn: () => void): void;
  /** Token prefix of this engine (default none). */
  prefix?: string;
  /** Run a re-measure `ms` from now, one element a step (the engine: in idle slices; default: at once in a Clock timer). */
  defer?(work: () => Generator<void>, ms: number): void;
}

/**
 * Re-measure one element: the fix fits it (or nothing in view says otherwise), or it does not. null: only the backgrounds
 * behind it were compared (it is out of view, or `full` is false), and they are the same.
 */
export type Fits = (plan: FixPlan, full: boolean) => boolean | null;

interface Applied {
  id: string;
  kind: VisualFixKind;
  /** The elements the fix is on, each with the plan it was measured for; the one re-measured last is at the end. */
  els: Map<Element, FixPlan>;
  finding: CheckFinding;
  css: string;
  /** Owned rules by their declarations: one per colour, with the token that selects it. */
  rules: Map<string, { rule: CSSRule; token: string }>;
  inline?: { prop: string; value: string; priority: string }[];
  /** Re-measure later (colour fixes): false means the fix no longer fits. */
  recheck?: Fits;
}

type AdoptDoc = Document & { adoptedStyleSheets?: CSSStyleSheet[] };

export class Fixer {
  private sheet: CSSStyleSheet | null = null;
  private readopted = false;
  private seq = 0;
  private live = new Map<string, Applied>();
  private perKey = new Map<string, number>();
  private disabledKinds = new Set<VisualFixKind>();
  private devUndos = 0;
  private pageFixes = 0;
  /** How often a fix came off an element while it stayed on others (an app that keeps writing to it wins). */
  private cameOff = new WeakMap<Element, number>();
  /** Fixes off for the rest of the session (a CSP style-src violation, three developer undos, the page removed our sheet). */
  off = false;
  applied = 0;
  undone = 0;

  constructor(private readonly h: FixHost) {}

  get active(): number {
    return this.live.size;
  }

  /** Live owned-rule (colour) fixes. */
  get colour(): number {
    let n = 0;
    for (const a of this.live.values()) if (a.rules.size) n++;
    return n;
  }

  /** A removed inline declaration is live. */
  get inline(): boolean {
    for (const a of this.live.values()) if (a.inline) return true;
    return false;
  }

  /** The kind may be fixed now (the engine checks mode, sampling and visibility). */
  allowed(kind: VisualFixKind, key: string): boolean {
    return !this.off && !this.disabledKinds.has(kind) && this.pageFixes < MAX_FIXES && (this.perKey.get(key) ?? 0) < 2;
  }

  /** A new page (route change): the per-page counters start again. */
  newPage(): void {
    this.pageFixes = 0;
    this.perKey.clear();
    this.cameOff = new WeakMap();
  }

  /**
   * Apply a plan for a finding. `verify` re-measures 50 ms later (true: the threshold is cleared); `recheck`, when
   * given, re-measures on every reverify() afterwards. Returns the finding's `fix` value. cover() puts it on more
   * elements.
   */
  apply(plan: FixPlan, f: CheckFinding, key: string, verify: Fits, recheck?: Fits): NonNullable<CheckFinding["fix"]> {
    const doc = this.h.win.document as AdoptDoc;
    const id = `f${this.h.prefix ?? ""}${++this.seq}`;
    const a: Applied = { id, kind: plan.kind, els: new Map([[plan.el, plan]]), finding: f, css: "", rules: new Map(), ...(recheck ? { recheck } : {}) };
    const fail = (reason: string): NonNullable<CheckFinding["fix"]> => ({ id, applied: false, reason, undo: () => false });
    try {
      if (plan.type === "color") {
        const Sheet = this.h.win.CSSStyleSheet;
        if (!Sheet || !Array.isArray(doc.adoptedStyleSheets)) return fail("this browser has no constructed stylesheets (adoptedStyleSheets)");
        if (!COLOUR.test(plan.color)) return fail("no safe colour");
        if (!this.sheet) {
          this.sheet = new Sheet();
          doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, this.sheet];
        }
        this.h.quietly(() => this.mark(a, plan));
        a.css = `${f.selector} { ${[...a.rules.keys()][0].replace(/ !important/g, "")} }`;
      } else {
        const el = plan.el;
        const rec: { prop: string; value: string; priority: string }[] = [];
        for (const prop of plan.props) {
          const value = el.style.getPropertyValue(prop);
          if (!value) continue;
          rec.push({ prop, value, priority: el.style.getPropertyPriority(prop) });
        }
        if (!rec.length) return fail("the inline declaration is gone");
        this.h.quietly(() => {
          for (const r of rec) el.style.removeProperty(r.prop);
        });
        a.inline = rec;
        a.css = `removed the inline ${rec.map((r) => `${r.prop}: ${r.value}`).join("; ")} on ${el === doc.body ? "body" : "html"}`;
      }
    } catch (e) {
      return fail(`could not apply: ${(e as Error)?.message ?? e}`);
    }
    this.live.set(id, a);
    this.applied++;
    this.pageFixes++;
    this.perKey.set(key, (this.perKey.get(key) ?? 0) + 1);
    this.h.audit({ what: "apply", checkId: f.id, kind: f.kind, css: a.css });
    const out: NonNullable<CheckFinding["fix"]> = {
      id,
      applied: true,
      css: a.css,
      undo: () => this.undo(id, "undone by the developer", true),
    };
    this.soon(() => this.measure(a, [plan.el], verify, "did not clear the threshold"));
    return out;
  }

  /**
   * Put a finding's live colour fix on more elements, each with the colour computed for its own background (at most
   * MAX_ELEMENTS; not where it came off twice). Each is re-measured 50 ms later and loses the fix alone.
   */
  cover(f: CheckFinding, plans: FixPlan[]): void {
    const a = f.fix && this.live.get(f.fix.id);
    if (!a?.recheck) return;
    const added: Element[] = [];
    this.h.quietly(() => {
      for (const p of plans) {
        if (!this.live.has(a.id) || a.els.size >= MAX_ELEMENTS) break;
        if (p.type !== "color" || !COLOUR.test(p.color) || a.els.has(p.el) || !p.el.isConnected || (this.cameOff.get(p.el) ?? 0) >= 2) continue;
        try {
          this.mark(a, p);
        } catch {
          break;
        }
        a.els.set(p.el, p);
        added.push(p.el);
      }
    });
    if (added.length) this.soon(() => this.measure(a, added, a.recheck!, "did not clear the threshold"));
  }

  /** The token of the plan's colour on its element; the first element with a colour adds the rule. */
  private mark(a: Applied, plan: Extract<FixPlan, { type: "color" }>): void {
    const decl = `color: ${plan.color} !important;${plan.fill ? ` -webkit-text-fill-color: ${plan.color} !important;` : ""}`;
    let r = a.rules.get(decl);
    if (!r) {
      const token = a.rules.size ? `${a.id}-${a.rules.size + 1}` : a.id;
      const i = this.sheet!.insertRule(`[${ATTR}~="${token}"] { ${decl} }`, this.sheet!.cssRules.length);
      a.rules.set(decl, (r = { rule: this.sheet!.cssRules[i], token }));
    }
    const cur = plan.el.getAttribute(ATTR);
    plan.el.setAttribute(ATTR, cur ? `${cur} ${r.token}` : r.token);
  }

  private soon(work: () => Generator<void>): void {
    if (this.h.defer) this.h.defer(work, 50);
    else this.h.clock.setTimeout(() => void [...work()], 50);
  }

  /**
   * Re-measure elements of a fix, one a step, and take it off each one it does not fit. `max`: once that many
   * were measured, only the backgrounds of the rest are compared, unless one did not fit; the next call starts with them.
   */
  private *measure(a: Applied, els: Element[], fits: Fits, reason: string, max = Infinity): Generator<void> {
    let n = 0;
    for (const el of els) {
      const plan = this.live.has(a.id) && a.els.get(el);
      if (!plan) continue;
      let ok: boolean | null = false;
      try {
        ok = fits(plan, n < max);
      } catch {
        ok = false;
      }
      if (ok) {
        n++;
        a.els.delete(el);
        a.els.set(el, plan);
      } else if (ok === false) {
        max = Infinity;
        this.takeOff(a, el, () => this.undo(a.id, reason, false));
      }
      yield;
    }
  }

  /** Take a fix off one element; with its last element the whole fix goes (`last`). */
  private takeOff(a: Applied, el: Element, last: () => void): void {
    if (!a.els.has(el)) return;
    if (a.els.size === 1) return last();
    a.els.delete(el);
    this.cameOff.set(el, (this.cameOff.get(el) ?? 0) + 1);
    this.h.quietly(() => this.unmark(a, el));
  }

  private unmark(a: Applied, el: Element): void {
    const own = [...a.rules.values()].map((r) => r.token);
    const cur = el.getAttribute(ATTR);
    if (!own.length || cur === null) return;
    const toks = cur.split(/\s+/).filter((t) => t && !own.includes(t));
    if (toks.length) el.setAttribute(ATTR, toks.join(" "));
    else el.removeAttribute(ATTR);
  }

  /** Reverse a fix exactly. `developer`: counts toward disabling the kind (and all fixes after three). */
  undo(id: string, reason: string, developer: boolean): boolean {
    const a = this.live.get(id);
    if (!a) return false;
    this.live.delete(id);
    this.revert(a, true);
    this.undone++;
    if (a.finding.fix) {
      a.finding.fix.applied = false;
      a.finding.fix.reason = reason;
    }
    if (developer) {
      this.disabledKinds.add(a.kind);
      if (++this.devUndos >= 3) this.off = true;
    }
    this.h.audit({ what: "undo", checkId: a.finding.id, kind: a.kind, css: a.css, reason });
    this.h.note(`[GenClass] Undid the CSS fix for check ${a.finding.id} (${reason}): ${a.css}.${developer ? ` Fixes of kind ${a.kind} stay off for this session.` : ""}`, a.finding, true);
    return true;
  }

  /** Forget a fix because the app took the element or value over (never written back over the app). */
  drop(id: string, reason: string): void {
    const a = this.live.get(id);
    if (!a) return;
    this.live.delete(id);
    this.revert(a, false);
    if (a.finding.fix) {
      a.finding.fix.applied = false;
      a.finding.fix.reason = reason;
    }
    this.h.audit({ what: "drop", checkId: a.finding.id, kind: a.kind, css: a.css, reason });
    this.h.note(`[GenClass] Dropped the CSS fix for check ${a.finding.id}: ${reason}.`, a.finding, false);
  }

  undoAll(reason: string): void {
    for (const id of [...this.live.keys()]) this.undo(id, reason, false);
  }

  /**
   * Re-measure the fixes that can be (colour fixes), one element a step: each element it no longer fits loses it
   * (CONTEXT_CHANGED). The backgrounds of every element are compared, and `max` in view of each fix are measured, in
   * turn, and all of them once one does not fit.
   */
  *reverify(max = Infinity): Generator<void> {
    for (const a of [...this.live.values()]) if (a.recheck) yield* this.measure(a, [...a.els.keys()], a.recheck, CONTEXT_CHANGED, max);
  }

  /** Drop every inline fix (a dialog or menu opened: the app owns html/body again). */
  dropInline(reason: string): void {
    for (const a of [...this.live.values()]) if (a.inline) this.drop(a.id, reason);
  }

  /** The app changed a fixed element's class or style, or removed it: the fix comes off that element. */
  watch(records: MutationRecord[]): void {
    if (!this.live.size) return;
    for (const rec of records) {
      for (const a of [...this.live.values()]) {
        const off = (el: Element, reason: string): void => this.takeOff(a, el, () => this.drop(a.id, reason));
        if (rec.type === "attributes" && (rec.attributeName === "class" || rec.attributeName === "style")) off(rec.target as Element, `the app changed the element's ${rec.attributeName}`);
        else if (rec.type === "childList") {
          for (const n of rec.removedNodes as unknown as Iterable<Element>) {
            // a leaf can only be a fixed element itself: no search. One that is back in the page was moved (a sorted list)
            if (n.nodeType === 1 && !n.isConnected && (n.firstElementChild || a.els.has(n))) for (const el of [...a.els.keys()]) if (n.contains(el)) off(el, "the app replaced the element");
          }
        }
      }
    }
  }

  /** Our stylesheet is still adopted; a page that replaces adoptedStyleSheets gets one re-adoption, then fixes stop. */
  checkSheet(): void {
    const doc = this.h.win.document as AdoptDoc;
    if (!this.sheet || !Array.isArray(doc.adoptedStyleSheets) || doc.adoptedStyleSheets.includes(this.sheet)) return;
    const owned = [...this.live.values()].filter((a) => a.rules.size);
    if (!owned.length) return;
    if (!this.readopted) {
      this.readopted = true;
      doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, this.sheet];
      return;
    }
    for (const a of owned) this.drop(a.id, "fix removed by the page (it replaced document.adoptedStyleSheets)");
    this.disabledKinds.add("text-invisible");
  }

  /** A CSP style-src violation while fixes are active: remove them all and stop fixing for the session. */
  cspBlocked(): void {
    if (!this.live.size || this.off) return;
    this.undoAll("a Content-Security-Policy style-src violation happened while fixes were active");
    this.off = true;
    this.h.warn("Visual fixes are off for this session: a Content-Security-Policy style-src violation happened while they were active.");
  }

  private revert(a: Applied, restore: boolean): void {
    this.h.quietly(() => {
      for (const el of a.els.keys()) {
        this.unmark(a, el);
        const st = (el as HTMLElement).style;
        if (a.inline && restore) for (const r of a.inline) if (!st.getPropertyValue(r.prop)) st.setProperty(r.prop, r.value, r.priority);
      }
      if (this.sheet) {
        const own = [...a.rules.values()].map((r) => r.rule);
        const rules = this.sheet.cssRules;
        for (let i = rules.length - 1; i >= 0; i--) if (own.includes(rules[i])) this.sheet.deleteRule(i);
      }
    });
  }
}
