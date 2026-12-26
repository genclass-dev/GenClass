// The visitor picks another entry, and the page goes on showing what was fetched for the one before: picking the first one
// asked for two things, picking the second only for one of them, and the answer to the other question still stands there (a
// cache whose key does not know the choice).
//
// An answer that covers all entries names the new one as well: then it is no mistake. Nor is it one where both entries say
// that they belong together (two colours of one shoe have the same reviews). And where nothing at all is asked for, nothing
// is said: a tab that filters or sorts what is there may come to the same list.

import { parts } from "../reflex/asked.js";
import { about, has, said, switched, words } from "./choice.js";
import { all, by, low, saysLow } from "./names.js";
import { pageSays, type Check, type Write } from "./notes.js";
import { showing } from "./see.js";

const SETTLE_MS = 2500;
/** Names and texts of an answer that its answer for another entry says as well. */
const share = (a: string, b: string): boolean => (a.match(/"\w+":"[^"]{2,}"/g) ?? []).some((x) => b.includes(x));

export const choiceIgnored: Check = {
  kinds: ["choice-ignored"],
  start(s) {
    const { notes } = s;
    const page = (): string => low(pageSays(notes));
    const values = (x: Write): string[] => [...parts(x.op).values()];

    s.on("ask", (a) => {
      const p = a.press;
      const el = p?.el as HTMLElement | null | undefined;
      if (el)
        s.after(SETTLE_MS, () => {
          const d = a.answer && switched(notes, a);
          // (the visitor went on: the page is about something else by now)
          if (!d || notes.presses.at(-1) !== p) return;
          const [before, was, is] = d;
          const [old, now] = [said(before), said(a)];
          const label = saysLow(el);
          // (both asked for by one press; a press on something else that asks again; two entries that belong together)
          if (before.t >= p!.t || !(low([label, el.id, Object.values(el.dataset)]).includes(is) || (label && now.includes(label))) || share(old, now)) return;
          for (const b of notes.asks) {
            // asked for together with what the old entry showed, then or when that was read again, and not since
            if (b.t >= p!.t || notes.asks.some((x) => x.t >= p!.t && x.url === b.url) || !notes.asks.some((x) => x.url === before.url && Math.abs(x.t - b.t) < 1000)) continue;
            // the rest of the old entry has to be gone: two entries may be open side by side
            const gone = words(old, now + said(b));
            if (!gone[0] || has(page(), gone)) continue;
            // it was about the old one, does not name the new one, and nobody asked the same about that
            if (!values(b).includes(was) || has(said(b), [is, label]) || notes.asks.some((x) => x.op.name === b.op.name && has(values(x).join(), [is, label]))) continue;
            // two texts of it can still be read (numbers alone may stand there for something else)
            const [y, x] = words(said(b), old + now).filter((x) => has(page(), [x])).sort().slice(-2);
            const at = x && /\D/.test(x) && all(notes.doc!, "body *").filter((e) => saysLow(e).includes(x)).pop();
            // What is new stands beside them, away from the entries. (What was fetched with the page may be about the visitor's
            // own shop or account, whichever is looked at.)
            if (at && showing(at) && !(about(at, [was], words(now, old + said(b)))?.contains(el) ?? true))
              s.tell({
                kind: "choice-ignored",
                el,
                key: b.op.name,
                text: `${by(p)} was picked, but the page still shows the answer of ${b.op.name} for the one before.`,
                fix: `ask again when the choice changes (query key)`,
              });
          }
        });
    });
  },
};
