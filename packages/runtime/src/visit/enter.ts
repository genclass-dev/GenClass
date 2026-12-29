// Enter in a field of a form presses the form's first submit button, and a <button> without a type is one. Where that is
// the Remove button of the first row, Enter in the last row removes the first.
//
// A button that was made for Enter may take something out of a list as well ("Next track", "Approve"). So the row that
// went away must be one of those the visitor writes in, or stand above the field, with the button that was meant below it.

import { all, sign } from "./names.js";
import type { Check, Press } from "./notes.js";

const SENDS = "button,input[type=submit],input[type=image]";
const says = (b: Element): string => (b.textContent ?? "").replace(/\s+/g, " ").trim() || b.getAttribute("class") || "";

export const enterRemoves: Check = {
  kinds: ["enter-removes"],
  start(s) {
    let enter: { p: Press; value: string } | undefined;
    s.on("press", (p) => {
      if (p.key === "Enter") return void (enter = p.el?.tagName === "INPUT" ? { p, value: (p.el as HTMLInputElement).value } : undefined);
      const field = enter?.p.el as HTMLInputElement | undefined;
      const b = p.el as HTMLButtonElement | null;
      if (!enter || !field || !b || p.kind !== "click" || p.t - enter.p.t > 50 || !b.form || b.form !== field.form || !/^(submit|image)$/.test(b.type)) return;
      const { value, p: from } = enter;
      const { form } = b;
      enter = undefined;
      const word = says(b);
      const like = (): number => all(form, SENDS).filter((x) => says(x) === word).length;
      const n = like();
      if (!value.trim() || !word || n < 2) return;
      // its row: the largest part of the form that holds it and none of the others
      let row: Element = b;
      for (let e = b.parentElement; e && e !== form && all(e, SENDS).filter((x) => says(x) === word).length === 1; e = e.parentElement) row = e;
      const after = (x: Element, y: Element): boolean => !!(x.compareDocumentPosition(y) & 4);
      if (row.contains(field) || !(all(row, "input").some((x) => sign(x) === sign(field)) || (after(row, field) && all(form, SENDS).some((x) => after(field, x) && (x as HTMLButtonElement).type === "submit" && says(x) !== word)))) return;
      const t = p.t;
      s.during(700, () => {
        // (a list of proposals takes the word that was typed, and a form that was sent goes away as a whole)
        if (!form.isConnected || like() !== n - 1 || !field.isConnected || field.value !== value || s.notes.presses.some((q) => q.kind === "submit" && q.t >= t)) return;
        s.tell({
          kind: "enter-removes",
          el: field,
          key: word,
          severity: "high",
          text: `Enter in ${from.name} pressed ${p.name} of another row, and that row went away: a <button> without a type is a submit button, and Enter presses the first one of the form.`,
          fix: `give that button type="button"`,
          measured: { rows: n, left: n - 1 },
          threshold: { value: 0, unit: "rows removed by Enter in another one", source: "HTML: implicit submission, the form's default button" },
        });
      }, b);
    });
  },
};
