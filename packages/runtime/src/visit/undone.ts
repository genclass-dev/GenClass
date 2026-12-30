// The visitor takes a row out of a list and then takes that back ("Undo"), and it is done all the same, because the timer
// of the first press is still running.
//
// What leaves the page at a press and comes back at the next one is as a rule no undo: a mail that is opened and closed, a
// slide, a filter, a preview. So one row must have left (the button that was pressed goes with it, others like it stay) and
// come back as it was, button and all ("Show hidden" shows it with another one). What brings it back must have come with
// that press, and the server must have heard of nothing yet.

import { called, pageSays, type Changes, type Check, type Press, type Write } from "./notes.js";
import { showing } from "./see.js";

/** A press is given so long to change the page. */
const SOON = 700;
const UNDO = 15_000;

/** The texts in these parts of the page, each as it stands there, but for what is hidden. */
function texts(nodes: Iterable<Node>, into = new Set<string>(), most = 300): Set<string> {
  for (const n of nodes) {
    if (into.size > most) break;
    if (n.nodeType !== 3) (n as HTMLElement).hidden || texts(Array.from(n.childNodes), into, most);
    else if (/\p{L}{3}/u.test(n.nodeValue!)) into.add(n.nodeValue!.replace(/\s+/g, " ").trim());
  }
  return into;
}
/** What left the page in this time, and what came. */
function moved({ recs }: Changes): { gone: Set<string>; came: Set<string> } {
  const gone = new Set<string>();
  const came = new Set<string>();
  for (const r of recs) {
    if (r.type === "childList") texts(Array.from(r.removedNodes), gone), texts(Array.from(r.addedNodes), came);
    else if (r.attributeName === "hidden") texts(Array.from(r.target.childNodes), (r.target as HTMLElement).hidden ? gone : came);
  }
  for (const x of gone) if (came.delete(x)) gone.delete(x);
  return { gone, came };
}
/** Something may have left the page with this. */
const leaves = (r: MutationRecord): boolean => (r.type === "childList" ? r.removedNodes.length > 0 : r.attributeName === "hidden");
/** How many buttons that say the same can be seen where this one stands or stood (one without words: that look the same). */
function like(el: Element, root: ParentNode): number {
  const by = el.textContent!.trim() ? "textContent" : "className";
  const is = el[by];
  return is ? Array.from(root.querySelectorAll(el.localName)).filter((x) => x[by] === is && showing(x)).length : 0;
}

export const undoIgnored: Check = {
  kinds: ["undo-ignored"],
  start(s) {
    const { notes } = s;
    /** `row`: a row left with its button, and these texts of it stand nowhere else. `n`: so many buttons like it stayed. */
    let did: { p: Press; gone: Set<string>; came: Set<string>; row: string[]; n: number; root: ParentNode }[] = [];
    /** Looks at what became of a write that are still to come: they read `did` then, also when their own row has left it. */
    let open = 0;

    s.on("press", (p) => {
      const { el } = p;
      if (p.kind !== "click" || !el) return;
      const root = el.getRootNode() as ParentNode;
      s.during(
        SOON,
        (c) => {
          // Only a row that goes with its button can be taken back, and what other presses move matters only while such a
          // row is known. Else nothing is read: a list drawn anew under a button that stays is a lot of text.
          if (!open && !did.some((d) => d.row.length) && !(c.recs.some(leaves) && !showing(el))) return;
          const m = moved(c);
          if (!m.gone.size && !m.came.size) return;
          const n = m.gone.size && !showing(el) ? like(el, root) : 0;
          const here = n && texts([root], new Set(), 3000);
          did = [...did.slice(-9), { p, ...m, row: here ? [...m.gone].filter((x) => !here.has(x)) : [], n, root }];
        },
        el,
      );
    });

    s.on("write", (w) => {
      const a = w.press;
      if (!a || w.t - a.t < SOON || w.t - a.t > UNDO) return;
      const later = notes.presses.filter((q) => q !== a && q.t > a.t && q.kind === "click");
      const first = did.find((d) => d.p === a);
      if (!later.length || !first?.row.length || like(a.el!, first.root) <= first.n) return;
      const says = pageSays(notes);
      open++;
      s.after(2500, () => {
        open--;
        undone(w, first, later, says);
      });
    });
    function undone(w: Write, first: (typeof did)[0], later: Press[], says: string): void {
      if (w.op.status !== "ok") return;
      const a = first.p;
      for (const u of later) {
        const back = did.find((d) => d.p === u);
        const it = first.row.filter((x) => back?.came.has(x) && !did.some((d) => d !== first && d.p.t > a.t && d.gone.has(x)));
        if (!it.length || ![...texts([u.el!])].some((x) => first.came.has(x))) continue;
        // (what the server heard before is no timer's, and an undo that tells the server is one: the app sends the one after the other)
        if (notes.asks.some((x) => x.press === a && x.t < u.t) || notes.writes.some((x) => x !== w && x.t >= a.t && (!x.press || x.press === a || x.press === u))) continue;
        const now = pageSays(notes);
        const vanished = it.some((x) => says.includes(x) && !now.includes(x)) && !notes.presses.some((q) => q.t >= w.t);
        // (an app that saves how things are now saves them undone)
        if (!vanished && w.method !== "DELETE" && (w.method !== "POST" || w.text)) continue;
        return s.tell({
          kind: "undo-ignored",
          el: a.el,
          key: `${a.name}|${w.method}`,
          severity: "high",
          text: `${a.name} was taken back with ${u.name}, and ${called(w)} went out all the same ${((w.t - u.t) / 1000).toFixed(1)} s later${vanished ? ", and what had come back went away again" : ""}.`,
          fix: "stop the timer of the first press where it is taken back (clearTimeout)",
          measured: { afterMs: Math.round(w.t - u.t), vanished },
          threshold: { value: 0, unit: "requests for something that was taken back", source: "what left the page at the first press and came back at the second" },
        });
      }
    }
  },
};
