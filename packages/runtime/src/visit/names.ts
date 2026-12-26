// Names and values, for the checks that compare what was typed or picked with what was sent.

import { norm } from "../reflex/asked.js";
import { actionOf } from "../reflex/sense.js";
import type { OpRec } from "../trace/ops.js";
import type { Notes, Press } from "./notes.js";

export const textIn = (el: Element): string => (el as HTMLInputElement).value ?? "";
export { norm as low };
/** What an element says, in small letters. */
export const saysLow = (el: Element | null | undefined): string => norm(el?.textContent);
/** Every element that `q` says. */
export const all = (at: ParentNode, q: string): Element[] => Array.from(at.querySelectorAll(q));
/** What stands in these attributes. */
export const attrs = (x: Element, names: string): string => names.split(",").map((a) => x.getAttribute(a)).join();
/** What two fields of one kind have in common; the number of a row left out. */
export const sign = (x: Element): string => attrs(x, "type,name,placeholder,aria-label").replace(/\d/g, "");
/** 'input "Amount in euros"': what the visitor's action was on. */
export const nameOf = (op: OpRec): string => actionOf(op)?.target ?? "";
const within = (a: string, b: string): boolean => !!a.match(/\p{L}{3,}/gu)?.some((w) => norm(b).includes(norm(w)));
/** Two names have a word in common ("zipCode", "ZIP code"). */
export const alike = (a: string, b: string): boolean => within(a, b) || within(b, a);

/** The control behind a press: a click makes a "submit" of the form as well. */
export const control = (n: Notes, p: Press | undefined): Press | undefined => p && (n.presses.filter((x) => x.kind === "click" && x.t <= p.t && p.t - x.t < 100).pop() ?? p);
/** What was pressed, to begin a sentence. */
export const by = (p: Press | undefined): string => p?.name || "The page";
