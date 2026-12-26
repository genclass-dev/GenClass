// Two rows of a form share one object: what is typed in one of them changes the same field of the other as well.
//
// Fields may follow each other on purpose (the same address for both, linked margins, one name that stands twice in a
// contract, the head of every page, a record that is open beside its row). So it counts only between two rows of one list
// with the same fields, two at least, which all hold the same; when the row was added since the visitor filled the other
// one in, when their own text there is lost by it, letter by letter, and with nothing switched on around the rows.

import { all, nameOf, sign, textIn } from "./names.js";
import type { Check } from "./notes.js";
import { showing } from "./see.js";

const ON = "input:checked,[aria-pressed=true],[aria-checked=true]";
/** So many letters in a row, and it is sure. */
const LETTERS = 3;

/** The part around `a` that stands beside the one around `b`. */
function row(a: Element, b: Element): Element {
  let x = a;
  while (x.parentElement && !x.parentElement.contains(b)) x = x.parentElement;
  return x;
}
/** What the fields of a row are, and what they hold. */
const holds = (x: Element): string[] => all(x, "input:not([type=hidden]),select,textarea").map((f) => `${f.localName},${sign(f)}=${textIn(f)}`);
/** Two rows of one list, of two fields or more, that hold the same. */
function twins(a: Element, b: Element): boolean {
  const [x, y] = [row(a, b), row(b, a)];
  const mine = holds(x);
  return x.tagName === y.tagName && mine.length > 1 && mine.join("\n") === holds(y).join("\n");
}

export const fieldsLinked: Check = {
  kinds: ["fields-linked"],
  start(s) {
    const { notes } = s;
    /** The fields that were there when the visitor first typed in one, and how many letters it has followed another. */
    const seen = new WeakMap<Element, { there: Element[]; n: number }>();
    s.on("typed", (f) =>
      s.after(20, () => {
        const { el } = f;
        if (!seen.has(el)) seen.set(el, { there: all(notes.doc!, el.localName), n: 0 });
        for (const [x, { was }] of notes.typed) {
          const o = seen.get(x);
          const text = textIn(x);
          if (!o || o.there.includes(el)) continue;
          o.n = was[0] && text === textIn(el) && !text.includes(was.at(-1)!) && sign(x) === sign(el) ? o.n + 1 : 0;
          if (o.n === LETTERS && showing(x) && twins(x, el) && !(x.closest("form,section") ?? notes.doc!).querySelector(ON))
            s.tell({
              kind: "fields-linked",
              el,
              key: sign(el),
              text: `Typing in ${nameOf(f.op)} also changed that field of another row: the rows share one object.`,
              fix: `give each row its own object`,
            });
        }
      }),
    );
  },
};
