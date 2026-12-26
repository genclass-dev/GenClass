// The page that test/visit-*.test.ts visit: a real (happy-dom) page with a fake server, in observe, and what the checks
// of a visit (src/visit/) found on it.
import { SENSES } from "../src/reflex/senses.js";
import type { CheckFinding } from "../src/types.js";
import { setup, type Setup } from "./helpers.js";

export interface VisitPage extends Setup {
  found: CheckFinding[];
  /** The kinds that were found, in order. */
  kinds(): string[];
}
let open: VisitPage | undefined;
let undo: (() => void)[] = [];
let later = 0;
export function done(): void {
  open?.rt.destroy();
  open = undefined;
  for (const f of undo.splice(0)) f();
  document.body.innerHTML = "";
}
export const $ = <E extends HTMLElement = HTMLElement>(sel: string, e: ParentNode = document) => e.querySelector(sel) as E;
export const on = (t: EventTarget | string, type: string, f: (e: Event) => void, how?: AddEventListenerOptions) => {
  const el = typeof t === "string" ? $(t) : t;
  el.addEventListener(type, f, how);
  undo.push(() => el.removeEventListener(type, f, how));
};
/** `late`: the chunk with the checks comes later (the test hands it over, `useSenses`). */
export function visit(html: string, o: Parameters<typeof setup>[0] = {}, late = false): VisitPage {
  document.body.innerHTML = html;
  const s = setup({
    mode: "observe",
    visual: "local",
    ...o,
    observe: { fetch: true, xhr: false, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false, ...o.observe },
    extraGlobal: { crypto: globalThis.crypto, document, location: window.location, MutationObserver, Event, addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window), ...o.extraGlobal },
  } as never);
  s.clock.t = later += 1_000_000;
  if (!late) s.rt.useSenses(SENSES);
  const found: CheckFinding[] = [];
  s.rt.on("check", (f) => found.push(f));
  return (open = { ...s, found, kinds: () => found.map((f) => f.kind) });
}
const o = { bubbles: true, cancelable: true, composed: true };
/** The visitor clicks. */
export const press = (el: Element | string, more: object = {}) => {
  const t = typeof el === "string" ? $(el) : el;
  t.dispatchEvent(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "mouse" }));
  return t.dispatchEvent(new MouseEvent("click", { ...o, detail: 1, ...more }));
};
/** The visitor types `text` after what the field holds, letter by letter. */
export const type = (el: Element | string, text: string) => {
  const t = (typeof el === "string" ? $(el) : el) as HTMLInputElement;
  t.focus();
  for (const c of text) {
    t.value += c;
    t.dispatchEvent(new Event("input", o));
  }
};
/** The visitor's keyboard: each letter goes to what has the focus, or nowhere. `each` runs after a letter (time that passes). */
export const keys = async (text: string, each?: () => unknown) => {
  for (const key of text) {
    const at = (document.activeElement ?? document.body) as HTMLInputElement;
    const stay = at.dispatchEvent(new KeyboardEvent("keydown", { ...o, key }));
    if (stay && "value" in at && !at.readOnly) {
      at.value += key;
      at.dispatchEvent(new Event("input", o));
    }
    await each?.();
  }
};
/** What is in no finding: neither what was typed nor what a request held. */
export const says = (s: VisitPage, ...secrets: string[]) => secrets.filter((x) => JSON.stringify(s.found).includes(x));
