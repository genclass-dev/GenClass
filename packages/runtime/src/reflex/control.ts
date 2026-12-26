// What a control is and says, for the sense of second presses (second.ts) and the ones that go by a button's words. Only
// the control itself is read, at the press. Its text is compared in memory with what it said before; none of it is sent,
// kept or shown to the model.

/** What is pressed to have something done. */
export const PUSH = "button,[role=button],input[type=submit],input[type=button],input[type=image]";
export const ROW = "li,tr,article,[role=row],[role=listitem],[role=option],[role=article]";
/** Controls that are set, or picked. */
export const SET = "[role=checkbox],[role=switch],[role=radio],[role=option],[role=tab]";
export const STATES = ["aria-pressed", "aria-checked", "aria-selected", "aria-expanded", "data-state"];
/** "Saving…" */
export const WAIT = /(…|\.\.\.)\s*$/;
const MAX_TEXT = 200;

export const digits = (s: string): string => (s.match(/\p{Nd}+/gu) ?? []).join(" ");
export const plain = (s: string): string => s.replace(/\p{Nd}+/gu, "").replace(/\s+/g, " ").trim().toLowerCase();

/** (a field in a form may be called parentNode or host) */
const outer = (n: Node): Node | null => {
  const p = n.nodeType === 1 ? parentOf.call(n) : n.parentNode;
  return p ?? (n.nodeType === 11 ? ((n as ShadowRoot).host ?? null) : null);
};
const parentOf: (this: Node) => Node | null = function () {
  const get = typeof Node === "undefined" ? undefined : Object.getOwnPropertyDescriptor(Node.prototype, "parentNode")?.get;
  return get ? get.call(this) : this.parentNode;
};
/** What it is in, or it itself, through open shadow roots. */
export function around(c: Element, what: string): Element | null {
  for (let n: Node | null = c; n; n = outer(n)) if (typeof (n as Element).matches === "function" && (n as Element).matches(what)) return n as Element;
  return null;
}

/** The words on it, or on the component it is the button of. */
export function wordsOn(c: Element): string {
  const own = (c.nodeName === "INPUT" ? (c as HTMLInputElement).value : c.textContent) ?? "";
  const root = c.getRootNode();
  const s = own.trim() || (root.nodeType === 11 && ((root as ShadowRoot).host?.textContent ?? "")) || "";
  return s.slice(0, MAX_TEXT).replace(/\s+/g, " ").trim().toLowerCase();
}

/** One letter, one digit, or a digit with its letters as on a telephone ("5 JKL"). */
const SIGN = /^(\p{L}|\p{N}|\p{Nd}\s*\p{L}{2,4})$/u;
/** It is a key: most of its kind around it say one letter or digit each, and not all the same. */
export function isKey(c: Element): boolean {
  // ("00" and "⌫" are keys among keys; "Save" is none, and of a picture nothing is known)
  const own = wordsOn(c);
  if (!SIGN.test(own) && (!own || /\p{L}/u.test(own))) return false;
  // (a component that is nothing but this button, <sl-button>, stands for it)
  let f = c;
  for (let r = f.getRootNode(); r.nodeType === 11 && (r as ShadowRoot).host && !(r as ShadowRoot).querySelectorAll(PUSH)[1]; r = f.getRootNode()) f = (r as ShadowRoot).host;
  const kind = f.matches(PUSH) ? PUSH : f.localName;
  for (let e = outer(f), i = 0; e && i < 4; e = outer(e), i++) {
    const l = (e as ParentNode).querySelectorAll?.(kind) ?? [];
    if (l.length > 100) return false;
    const keys = new Set(Array.from(l, wordsOn).filter((t) => SIGN.test(t))).size;
    if (keys > 2 && keys * 2 > l.length) return true;
  }
  return false;
}

/** The same numbers are there as before, and one says something else. */
export const counted = (a: string, b: string): boolean => {
  const [x, y] = [digits(a), digits(b)];
  return !!x && !!y && x !== y && x.split(" ").length === y.split(" ").length;
};
