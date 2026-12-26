// The visitor opened one thing, then another of the same group, and the next press sends the first one.
//
//   opened   both presses asked for something ("/orders/1042", then "/orders/1038"), and a control in the part of the page
//            that is about the second one sends the number of the first
//   kept     something picked in one view (10:30 on Thursday) is still picked in the next (10:30 on Friday, as the button
//            says), and what is sent is the one of the view that was left
//
// Only when the presses follow each other: whatever else the visitor pressed in between may have meant the first one, but for
// the button that closed it; then the one that sends must have come with the second. And not where the page says which one is meant: a row of a list has buttons of its own, and what was picked may stand beside
// the button with its day.

import { parts } from "../reflex/asked.js";
import { labelOf } from "../reflex/second.js";
import { about, said, switched, words } from "./choice.js";
import { CONTROL } from "./covered.js";
import { all, by, control, low, saysLow } from "./names.js";
import type { Check, Press } from "./notes.js";

/** What a part of an address is the number of: the part before it, or its name in the query. */
const named = (of: Map<string, string>, k: string): string => (k[0] === "/" ? (of.get(`/${+k.slice(1) - 1}`) ?? "") : low(k));

export const oldChoiceSent: Check = {
  kinds: ["old-choice-sent"],
  start(s) {
    const { notes } = s;
    /** Presses after one that closed what its button stood in (it is gone by now), and what could be pressed then. */
    const there = new WeakMap<Press, WeakSet<Element>>();
    let last: Press | undefined;
    s.on("press", (p) => {
      if (p.kind !== "click") return;
      if (last && !last.el?.isConnected) there.set(p, new WeakSet(all(notes.doc!, CONTROL)));
      last = p;
    });
    s.on("write", (w) => {
      const p = control(notes, w.press);
      if (!p) return;
      const before = notes.presses.filter((x) => x.kind === "click" && !x.el?.closest("input,select,textarea,label") && x.t < p.t - 100);
      const [first, then] = before.slice(-2);
      const entry = then?.el;
      s.after(0, () => {
        for (const a of notes.asks) {
          const d = entry && a.press === then && switched(notes, a);
          if (!d) continue;
          let [was, is] = [[d[1]], [d[2]]];
          const [old, now] = [said(d[0]), said(a)];
          const name = labelOf(low(first!.name));
          let kind = "";
          if (name && low(p.name).includes(name)) {
            // what the two answers call the thing that is picked in both
            const of = (t: string, not: string): string[] => words(t.split(/[{}]/).filter((x) => x.replaceAll(`"${name}":`, "").includes(`"${name}"`)).join(), not);
            [was, is] = [of(old, now), [d[2], ...of(now, old)]];
            const day = labelOf(low(d[0].press?.name));
            let part = p.el;
            while (part?.parentElement && !part.parentElement.contains(entry)) part = part.parentElement;
            if (!is[1] || (day && saysLow(part).includes(day))) continue;
          } else {
            const at = about(p.el, words(old, now), words(now, old));
            // (the second one may belong to the first: an answer in a thread, a folder in a folder)
            if (!at || !old || now.includes(d[1]) || all(at, entry.localName).some((x) => x === entry || (x.textContent === entry.textContent && x.className === entry.className))) continue;
            const i = before.indexOf(d[0].press!);
            if (i < 0 || (d[0].press !== first && (before[i + 1] !== first || (there.get(then!)?.has(p.el!) ?? true)))) continue;
            // (a list: every row has such a button of its own, and it sends its row)
            const { localName, classList } = p.el!;
            if (Array.from(at.parentElement?.children ?? []).some((x) => x !== at && x.tagName === at.tagName && all(x, localName).some((e) => !classList[0] || e.classList.contains(classList[0])))) continue;
            const where = parts(d[0].op);
            const [k] = [...where].find(([, v]) => v === d[1])!;
            kind = named(where, k).replace(/(ies|e?s)$/, "");
          }
          // (a list may well hold what was picked before, a small number may be anything, and a word may be
          // what new things begin with: "open")
          const to = parts(w.op);
          const sent = [...w.fields().map(([k, v]) => [k, low(v), k]), ...[...to].map(([k, v]) => ["address", v, named(to, k)])].filter(([k]) => !/\.\d/.test(k!)) as [string, string, string][];
          const k = sent.find(([, v, of]) => v[1] && /\d/.test(v) && was.includes(v) && (low(of).includes(kind) || /(^|\.)id$/i.test(of)))?.[0];
          if (k && !sent.some(([, v]) => is.includes(v)))
            s.tell({
              kind: "old-choice-sent",
              el: p.el,
              text: `${by(p)} sent ${w.op.name} with the old choice: ${k} is from before ${by(then)}.`,
              fix: `read the choice when the button is pressed`,
            });
        }
      });
    });
  },
};
