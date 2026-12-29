// One press, and the same thing is sent twice: by two listeners, or because the app gave up waiting and sends it again so
// that the server cannot know it.
//
//   write-twice    Two equal requests may be meant: two tickets, two columns, two photos. Those come from one piece of code
//                  that runs through a list. So the browser must have been back between the two (it empties the queue of
//                  microtasks after each listener), both within the press itself: what a timer or an outbox sends later is
//                  the app's own affair. And it is what the visitor filled in, not a count of presses.
//   retry-new-key  The server made something new of the repeat (201). A number of the client's own in the body, or a sign of
//                  life that is sent again and again, needs no key; without a network the first one never left.

import { control, textIn } from "./names.js";
import { called, type Check, type Press, type Write } from "./notes.js";

const HEADERS = ["idempotency-key", "x-idempotency-key", "idempotence-key"];
const NAME = /idempoten/i;
/** The client's own number of what it sends, by its name. */
const OWN = /(client|request|extern\w*|merchant|correlation|transaction|message)[\w-]*(id|key|ref|no|number)$|uuid|guid|nonce|reference|dedup/i;
const TOKEN = /^(?=.*\d)[\w-]{20,}$/;

const keyOf = (w: Write): string | undefined => {
  for (const h of HEADERS) if (w.header(h)) return w.header(h);
  const f = w.fields().find(([k]) => NAME.test(k));
  return f && String(f[1]);
};
/** What it says apart from its key. */
const rest = (w: Write): string => JSON.stringify([w.method, w.url, w.fields().filter(([k]) => !NAME.test(k)), w.text && !w.fields().length ? w.text : ""]);
/** A click on a form's button, and the form being sent, are one act. */
const one = (a: Press | undefined, b: Press | undefined): boolean => !!a && !!b && (a === b || (Math.abs(a.t - b.t) < 50 && (a.kind === "submit") !== (b.kind === "submit")));
/** Nobody knows whether the server took it. */
const unknown = ({ op }: Write): boolean => op.end === undefined || op.status === "aborted" || (op.status === "error" && (!Number(op.code) || op.code === 502 || op.code === 504));

export const sentAgain: Check = {
  kinds: ["write-twice", "retry-new-key"],
  start(s) {
    const { notes } = s;
    const acts = (t: number, ms: number): Press | undefined => notes.presses.filter((p) => p.t <= t && t - p.t < ms).pop();
    /** What the visitor did just before it (what led to it is not always known: `await` hides it), or before what it repeats. */
    const by = new Map<Write, Press | undefined>();
    /** Sent within its press, and how often the browser had been back by then. */
    const at = new WeakMap<Write, number>();
    let turn = 0;
    /** Failed without a network. */
    const offline = new WeakSet<Write>();
    /** Repeats with another key: the finding, for when they are answered. */
    const repeats = new WeakMap<Write, () => void>();
    s.on("ended", ({ op, write: w }) => {
      if (!w) return;
      if ((notes.host.global.navigator as Navigator | undefined)?.onLine === false) offline.add(w);
      if (op.code === 201) repeats.get(w)?.();
    });
    s.on("write", (w) => {
      const alike = notes.writes.filter((v) => v !== w && v.method === w.method && v.url === w.url);
      // (nothing was pressed since the one before: it is the app that sends it again)
      const before = alike.at(-1);
      const press = w.press ?? (before && acts(w.t, Infinity) === acts(before.t, Infinity) ? by.get(before) : acts(w.t, 1000));
      if (by.size > 60) by.clear();
      by.set(w, press);
      if (w.press?.event) {
        at.set(w, turn);
        queueMicrotask(() => turn++);
      }
      if (!press) return;
      const mine = alike.filter((v) => one(by.get(v), press));
      const v = mine.at(-1);
      // (a list that is sent row by row: two rows may be the same)
      if (!v || mine.some((x) => rest(x) !== rest(w))) return;
      const [k, was] = [keyOf(w), keyOf(v)];
      if (k && was && k !== was && w.t - v.t >= 500 && unknown(v) && !offline.has(v) && !mine.some((x) => x.op.status === "ok")) {
        if (w.fields().some(([n, x]) => !NAME.test(n) && (OWN.test(n) || (TOKEN.test(String(x)) && !notes.asks.some((a) => a.answer?.()?.includes(String(x))))))) return;
        const how = v.op.end === undefined ? "had no answer yet" : "had failed without an answer";
        const measured = { sends: mine.length + 1, afterMs: Math.round(w.t - v.t) };
        return void repeats.set(w, () =>
          s.tell({
            kind: "retry-new-key",
            el: press.el,
            key: `${w.method} ${w.url}`,
            severity: "high",
            text: `${called(w)} was sent again with another idempotency key after the first ${how}: the server cannot know that both are the same, so one press of ${press.name} may be done twice.`,
            fix: "make the key once, where the visitor presses, and send the same one with every repeat",
            measured,
            threshold: { value: 1, unit: "keys for one action", source: "the Idempotency-Key of each send" },
          }),
        );
      }
      const form = (press.el as HTMLButtonElement | null)?.form ?? press.el?.closest("form");
      const given = [...Array.from(form?.elements ?? []), ...notes.typed.keys()].map((e) => textIn(e).trim()).filter(Boolean);
      if (w.method !== "POST" || k || !at.has(w) || !at.has(v) || (w.press === v.press && at.get(w) === at.get(v)) || !w.fields().some(([, x]) => given.includes(String(x)))) return;
      s.after(1500, function look(): void {
        if (w.op.end === undefined || v.op.end === undefined) return void (s.now - w.t < 20_000 && s.after(1500, look));
        const sends = notes.writes.filter((x) => x.method === "POST" && x.url === w.url && one(by.get(x), press)).length;
        // (what only counts or asks says no "created")
        if (sends !== 2 || [v, w].some(({ op }) => op.code !== 201 && (op.code !== 200 || w.press === v.press))) return;
        const { el, name } = control(notes, press)!;
        s.tell({
          kind: "write-twice",
          el,
          key: `${w.method} ${w.url}`,
          severity: "high",
          text: `One press of ${name} sent ${called(w)} twice with the same content, and the server did both.`,
          fix: "send it from one place: the button's click or the form's submit, and attach the listener once",
          measured: { sends: 2, apartMs: Math.round(w.t - v.t) },
          threshold: { value: 1, unit: "sends of the same content for one press", source: "what was sent and what the server answered" },
        });
      });
    });
  },
};
