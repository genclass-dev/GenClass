// What happens to a field while the visitor types in it.
//
//   focus-lost     a letter made the field anew: the focus is gone, and the next one goes nowhere
//   typing-undone  an answer writes an older text over what was typed since (not when the visitor asked for it with a key:
//                  Ctrl+Z, an arrow for the line before; nor when the server had the newer text before it was asked)

import { all, nameOf, sign, textIn } from "./names.js";
import type { Check, Typed, Write } from "./notes.js";
import { showing } from "./see.js";

/** Letters are lost that a filter of the field would not have taken: it holds letters. */
const letters = (s: string): number => s.replace(/\P{L}/gu, "").length;

export const typing: Check = {
  kinds: ["focus-lost", "typing-undone"],
  start(s) {
    const { notes } = s;
    /** The field that was typed in last, as long as nothing was pressed since, and what it held when the app was done with it. */
    let f: Typed | undefined;
    let text: string | undefined;
    /** The answer that came just now. */
    let answer: Write | undefined;
    s.on("press", () => (f = undefined));
    s.on("typed", (x) => {
      f = x.secret ? undefined : x;
      text = undefined;
      const { op } = x;
      notes.host.clock.afterTask(() => f?.op === op && (text = textIn(x.el)));
    });

    s.listen("keydown", (x) => {
      undone();
      const e = x as KeyboardEvent;
      if (e.key?.length !== 1 || e.ctrlKey || e.metaKey) text = undefined;
      const { body } = notes.doc!;
      const nowhere = (): boolean => notes.doc!.activeElement === body;
      if (!f || f.el.isConnected || s.now - f.t > 2000 || e.key?.length !== 1 || e.ctrlKey || e.metaKey || !nowhere()) return;
      const { el, op, was } = f;
      // (the app may bring the focus back by itself)
      s.after(60, () => {
        // one like it stands in its place, and holds what was typed
        const now = all(body, `${el.localName}:not(:disabled,[readonly])`).find((x) => textIn(x) === was.at(-1) && sign(x) === sign(el));
        if (f?.op === op && nowhere() && showing(now))
          s.tell({
            kind: "focus-lost",
            el: now,
            text: `A letter typed in ${nameOf(op)} replaced the field: the focus and the next letters are lost.`,
            fix: `keep the field: no new key, no component made inside another`,
          });
      });
    });

    s.on("ended", ({ write, ask }) => {
      answer = write ?? ask;
      s.after(20, undone);
      s.after(400, undone);
      s.after(500, () => (answer = undefined));
    });
    /** The field went back to an older text without a letter of the visitor's, and the answer carries that text. */
    function undone(): void {
      const r = answer;
      if (!r || !f || text === undefined || notes.doc!.activeElement !== f.el) return;
      const at = f;
      const { el, was, had, op, t } = at;
      const [old, now] = [text, textIn(el)];
      if (now === old) return;
      text = undefined;
      if ((now && now !== had && !was.includes(now)) || letters(old) - letters(now) < 2) return;
      // For an emptied field it is the write that sent what stood there before. (A write that went out after the last letter
      // knows all of it: what comes back then is the server's word.)
      if (!(r.answer ? now && r.answer()?.includes(JSON.stringify(now)) : r.t < t && (r.op.code as number) < 400 && r.fields().some(([, v]) => v && (now ? v === now : was.includes(v as string))))) return;
      if (r.answer && r.t > t && notes.writes.some((w) => w.op.end! <= r.t && w.fields().some(([, v]) => v === old))) return;
      // (some pages show the old state for a moment)
      s.after(300, () => {
        if (f === at && !textIn(el).includes(old))
          s.tell({
            kind: "typing-undone",
            el,
            text: `The answer of ${r.op.name} ${now ? "put an older text back into" : "emptied"} ${nameOf(op)} while the visitor was typing: the newer text is lost.`,
            fix: `keep what was typed after the request went out`,
          });
      });
    }
  },
};
