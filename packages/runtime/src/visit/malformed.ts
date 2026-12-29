// A request holds what no app means to send: "[object PointerEvent]" (the event of a press taken for an argument), or a
// value made of nothing ("NaN-NaN-NaN", "Invalid Date", "undefined undefined").
//
// An object is a mistake wherever it stands. One word alone is a value to some servers and tools (NaN for a number that is
// not set, "undefined" for a parameter that is left out, a user of that name), so it counts only when the server refused
// the request; "null" only in an address, and in a form "undefined" never. The value has to be all of it: a text about
// such a bug, code or a line of a log holds the words too. Nothing is said when a visitor can have meant them: they were
// typed, or stand on the page.

import { all, by, control } from "./names.js";
import { fieldsOf, type Check, type Write } from "./notes.js";

const WORD = "undefined|null|NaN|Invalid Date|\\[object \\w+]";
/** (A query language may put its operator before: "eq.undefined".) */
const ONE = new RegExp(`^(?:[a-z]+\\.)?(${WORD})$`);
const MANY = new RegExp(`^(${WORD})(?:[\\s:./-]+(?:${WORD}))+$`);
const OBJECT = /^[\w-]*(\[object \w+])[\w-]*$/;

const site = (l: URL | Location): string => l.hostname.split(".").slice(-2).join();

export const requestMalformed: Check = {
  kinds: ["request-malformed"],
  start(s) {
    const { notes } = s;
    const look = (r: Write, refused?: boolean): void => {
      s.after(0, () => {
        const l = notes.host.global.location as Location;
        const url = new URL(r.url, l.href);
        const json = /^\s*[[{]/.test(r.text);
        const path = url.pathname.split("/").map((x) => unescape(x));
        const address = [...path.map((x, i) => [path[i - 1] ?? "", x] as const), ...fieldsOf("", r.url)];
        for (const [name, v] of [...address, ...fieldsOf(r.text, "")]) {
          if (typeof v !== "string") continue;
          const many = MANY.exec(v);
          const what = (many ?? ONE.exec(v) ?? OBJECT.exec(v))?.[1];
          if (!what) continue;
          const object = what[0] === "[";
          const here = address.some(([k, x]) => k === name && x === v);
          const word = here ? refused : r.press && what !== "null" && (json || what[0] !== "u") && (many || refused || what[0] === "I");
          // (a list may be a log)
          if (!(object || word) || (json && !here && /(^|\.)\d+$/.test(name))) continue;
          const p = control(notes, r.press);
          const has = (x: string): boolean => x.includes(what);
          if (
            // what others put on the page (counters, ads) is not the app's to mend, and a report of an error holds what was thrown
            site(url) !== site(l) || (!here && json && notes.host.env.events.last(30).some((e) => e.kind === "error")) ||
            has(by(p)) || (has(l.href) && !notes.moves[0]) || [...notes.typed.values()].some((f) => f.was.some(has)) ||
            all(notes.doc!, "body :not(script,style)").some((e) => (!object && (e as HTMLInputElement).value === what) || Array.from(e.childNodes).some((n) => n.nodeType === 3 && (object ? n.nodeValue!.trim() === what : has(n.nodeValue!))))
          )
            continue;
          s.tell({
            kind: "request-malformed",
            el: p?.el,
            key: r.op.name + name,
            text: `${by(p)} sent ${r.op.name} with "${what}" as "${name}", which is no value.`,
            fix: `pass the value itself: onClick={() => load(id)}`,
          });
        }
      });
    };
    for (const n of ["ask", "write"] as const) s.on(n, (r) => look(r));
    // refused, and not for who asks, nor because there is too much to do
    s.on("ended", ({ op, write, ask }) => {
      const r = write ?? ask;
      if (r && /^4(?!01|03|08|29)/.test(op.code as string)) look(r, true);
    });
  },
};
