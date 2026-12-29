// A press lands on something nobody can see that lies over a button: a note that has faded out, an empty layer that was
// left behind. The visitor sees the button, presses it, and nothing happens.
//
// A layer may be there to take presses: one that did something before, one that hands the focus on, one that closes the
// whole window for a while.

import { describeElement } from "../observe/dom-user.js";
import { hit } from "../reflex/sense.js";
import { selectorOf, type Win } from "../visual/measure.js";
import type { Check } from "./notes.js";
import { showing } from "./see.js";

export const CONTROL =
  "button,a[href],input:not([type=hidden]),select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[contenteditable]:not([contenteditable=false])";
/** While one of these is open, what lies behind it may be out of reach on purpose. */
const OPEN = "dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],[role=menu],[role=listbox],[aria-busy=true]";
/** It paints something of its own, whatever its style says. */
const PAINTS = /^(IMG|CANVAS|VIDEO|IFRAME|OBJECT|EMBED|INPUT|PICTURE)$/;

const styleOf = (e: Element): CSSStyleDeclaration => getComputedStyle(e);
const clear = (colour: string): boolean => !colour || /^transparent$|,\s*0\)$|\/\s*0%?\)$/.test(colour);
const none = (x: string | undefined): boolean => !x || x === "none";
/** The element around it, also where that is the host of its shadow root. */
const up = (e: Element): Element | null => e.parentElement ?? (e.getRootNode() as ShadowRoot).host ?? null;
const holds = (a: Element, b: Element): boolean => {
  for (let e: Element | null = b; e; e = up(e)) if (e === a) return true;
  return false;
};
export const around = (el: Element, sel: string): Element | null => {
  for (let e: Element | null = el; e; e = (e.getRootNode() as ShadowRoot).host ?? null) {
    const f = e.closest(sel);
    if (f) return f;
  }
  return null;
};
/** How much of it can be seen through what it stands in (1: all). */
function opacity(el: Element): number {
  let o = 1;
  for (let e: Element | null = el; e; e = up(e)) o *= Number(styleOf(e).opacity || 1);
  return o;
}
function unseen(el: Element): boolean {
  if (opacity(el) < 0.02) return true;
  const c = styleOf(el);
  if (PAINTS.test(el.tagName) || el.namespaceURI !== "http://www.w3.org/1999/xhtml") return false;
  const bare = clear(c.backgroundColor) && [c.backgroundImage, c.boxShadow, c.backdropFilter].every(none);
  return bare && (["Top", "Right", "Bottom", "Left"] as const).every((s) => !parseFloat(c[`border${s}Width`]) || none(c[`border${s}Style`]));
}
/** Everything at this point, from the top down, inside open shadow roots too. */
function stack(root: DocumentOrShadowRoot, x: number, y: number, deep = 0): Element[] {
  const out: Element[] = [];
  for (const e of root.elementsFromPoint?.(x, y) ?? []) {
    const r = e.shadowRoot;
    if (r && r !== root && deep < 8) out.push(...stack(r, x, y, deep + 1).filter((i) => !out.includes(i)));
    if (!out.includes(e)) out.push(e);
  }
  return out;
}

/** So long a layer over the whole window may keep the page still on purpose. */
const HELD_MS = 10_000;
/** It covers the whole window; and whether it shows something in it (a spinner, "Making your PDF"). */
const covers = (top: Element, doc: Document): boolean => {
  const { width, height } = top.getBoundingClientRect();
  const { clientWidth: w, clientHeight: h } = doc.documentElement;
  return !!w && width > w * 0.98 && height > h * 0.98;
};
const shows = (top: Element): boolean => Array.from(top.querySelectorAll("*")).some((e) => showing(e) && (!!e.textContent!.trim() || !unseen(e)));

/** The button that can be seen at this point, though the press there goes to `top`. */
function under(doc: Document, top: Element, x: number, y: number): Element | undefined {
  const all = stack(doc, x, y);
  if (all[0] !== top) return undefined;
  for (const e of all) {
    const c = around(e, CONTROL);
    if (c && !holds(c, top) && !holds(top, c))
      return showing(c) && opacity(c) > 0.9 && !around(c, "[disabled],[aria-disabled=true],[inert],[aria-hidden=true]") && styleOf(c).cursor !== "not-allowed" ? c : undefined;
    if (!unseen(e)) return undefined;
  }
  return undefined;
}

export const pressCovered: Check = {
  kinds: ["press-covered"],
  start(s) {
    /** Layers that do something when they are pressed. */
    const works = new WeakSet<Element>();
    s.listen("click", (e) => {
      const { clientX: x, clientY: y, detail } = e as MouseEvent;
      const { doc, host } = s.notes;
      const top = hit(e) as Element;
      // (Enter and Space press what has the focus, wherever it is)
      if (!doc || !detail || top.nodeType !== 1 || top === doc.documentElement || top === doc.body || around(top, CONTROL) || works.has(top)) return;
      // (a handle to drag, or something to press after all)
      if (!/^(auto|default)?$/.test(styleOf(top).cursor)) return;
      const t = s.now;
      const did = (): boolean => !!s.notes.presses.find((q) => q.kind === "click" && Math.abs(q.t - t) < 5)?.op.children || s.notes.moves.some((m) => m.t >= t);
      const button = under(doc, top, x, y);
      const busy = (): boolean => [...host.env.ops.inFlight].some((o) => !!o.method) || Array.from(doc.querySelectorAll(OPEN)).some(showing);
      const wait = button && busy();
      s.during(700, (c) => {
        if (c.many || c.recs.length || did()) return void works.add(top);
        if (!button || wait || busy() || under(doc, top, x, y) !== button || holds(button, doc.activeElement!)) return;
        if (!covers(top, doc)) return tell(button);
        if (!shows(top)) s.after(HELD_MS, () => under(doc, top, x, y) === button && !shows(top) && tell(button));
      });
      function tell(button: Element): void {
        const name = describeElement(button);
        const over = selectorOf(top, host.global as unknown as Win).selector;
        s.tell({
          kind: "press-covered",
          el: button,
          severity: "high",
          text: `A press on ${name} did nothing: it landed on "${over}", which lies over the button and cannot be seen.`,
          fix: `take "${over}" off the page once it is hidden, or give it pointer-events: none`,
          measured: { over, opacity: Math.round(opacity(top) * 100) / 100 },
          threshold: { value: 0, unit: "things nobody can see that take a button's presses", source: "what lies on top where the visitor pressed" },
        });
      }
    });
  },
};
