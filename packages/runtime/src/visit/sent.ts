// What stood in a field when the visitor sent it is not what was sent: the digits after a decimal comma are gone, a comma
// that groups digits cut the number, a post code lost its zero, the last letters are missing, a date moved by a day.
//
// A field is told apart by what it held, and by its name; what may as well be another value of the request is left alone.
// Nothing is said when the whole text goes out as well, then or in the next moments, or when it was sent before; when what
// is missing is a value of its own in the same request (the letter of a number, pm, hours beside days); or when the page
// tells the visitor what was made of it.

import { alike, attrs, by, control, low, nameOf, textIn } from "./names.js";
import { pageSays, type Check, type Typed, type Write } from "./notes.js";

/** What stood in a field when the visitor pressed something. */
interface Given extends Typed {
  text: string;
  /** All of it was sent. */
  done?: boolean;
}

/** A number as people write it, with a sign for the money or a unit at most: groups of three, and up to two decimals. What begins with a zero is a code. */
const NUMBER = /^\D{0,4}?(?!0\d)(\d{1,3}(?:[.,'\s]\d{3})+|\d+)(?:[.,](\d\d?))?[^\d.,]{0,4}$/;
/** What a number, or the digits after its comma, may be sent as: pence, grams, minutes, hours of work or of the day, inches, ounces, nanos. */
const UNITS = [1, 100, 1e3, 60, 3600, 8, 24, 12, 16, 1e9];
const units = (v: string, x: number | false): boolean => !!x && UNITS.some((u) => Math.abs(+v / x / u - 1) < 1e-6);
/** Letters and digits only. */
const bare = (x: string): string => low(x).replace(/[^\p{L}\d]/gu, "");
const DAY = /^\d{4}-\d\d-\d\d$/;
/** Names of what is written with digits and is no quantity. (A phone number may go without its zero: the country is known.) */
const CODE = /\b(zip|plz|cep|post)/i;
/** Words that say only that it is a day. */
const ANY_DAY = /date|datum|day/gi;
/** The page tells the visitor: a number as it was sent ("640 €", not "640,00 €") or as it was typed, a text as it was sent. */
const tells = (page: string, text: string, v: string, whole: number): boolean =>
  whole
    ? page.includes(low(text)) || (whole > 9 && new RegExp(`(^|[^\\d.,])${whole}(?![.,]?\\d)`).test(page.replace(/(\d)[.,'\s](?=\d{3}(\D|$))/g, "$1")))
    : page.split(low(text)).join(" ").includes(low(v));
/** So long the whole text may still follow. */
const WAIT_MS = 4000;

export const valueChanged: Check = {
  kinds: ["value-changed"],
  start(s) {
    const { notes } = s;
    let given: Given[] = [];

    /** What stands in the fields that were typed in since the last time. */
    const take = (): void => {
      for (const f of notes.typed.values()) {
        const text = textIn(f.el).trim();
        if (text && !f.secret && !given.some((g) => g.op === f.op)) given = [...given.slice(-40), { ...f, text }];
      }
    };
    s.on("press", take);
    s.on("write", (w) => {
      take();
      const now = given;
      s.after(0, () => now.forEach((g) => judge(g, w)));
    });

    function judge(g: Given, w: Write): void {
      const { el, text } = g;
      const sent = w.fields().map(([k, v]) => [k, String(v)] as const);
      const [, a = "", b = ""] = NUMBER.exec(text) ?? [];
      const whole = +a.replace(/\D/g, "");
      const rest = +`.${b}0`;
      const groups = /[.,]/.test(a);
      const names = `${nameOf(g.op).replace(/^\w+/, "")} ${attrs(el, "name,id")}`;
      const own = names.replace(ANY_DAY, " ");
      const page = low(pageSays(notes));
      // ("1.200" may as well be 1.2)
      g.done ||= sent.some(([, v]) => low(v).includes(low(text)) || [whole + rest, +v !== whole && rest, groups && !b && +a.replace(",", ".")].some((x) => units(v, x)));
      for (const [k, v] of sent) {
        const n = v.length;
        const more = text.slice(n);
        const others = sent.filter(([j]) => j !== k).map(([, x]) => x);
        const cut = [whole, parseInt(a), b && parseFloat(a)].find((c) => c && (+v === c || +v === c * 100)) as number | undefined;
        const day = (): boolean =>
          DAY.test(v) &&
          Date.parse(text) - Date.parse(v) === 864e5 &&
          // (a day with a name of its own is another one: when it is sent off, when a reminder comes)
          (/\p{L}{3}/u.test(own) ? alike(own, k.replace(ANY_DAY, " ")) : /(^|\.)(date|day)$/i.test(k)) &&
          // (with a time beside it that nobody typed it is a moment, in another zone)
          !others.some((x) => /^\d\d:\d\d/.test(x) && !given.some((o) => o.text === x)) &&
          // (the day that begins a week or a month may be meant, and the last night of a stay)
          new Date(v).getUTCDay() > 1 &&
          !v.endsWith("-01");
        const what = DAY.test(text)
          ? day() && "as the day before"
          : !(alike(names, k) || n > 3)
            ? ""
            : cut
              ? // (one digit after the point may be more than the field is for)
                (groups || b[1]) && (el as HTMLInputElement).type !== "tel" && "cut at the comma or point"
              : /^0[1-9]\d{2,9}$/.test(text)
                ? v === text.slice(1) && CODE.test(names) && "without its first zero"
                : // Only the beginning of a text, as it stood a moment before. (A limit cuts at a round length; and an app that
                  // waits for a pause in the typing has not had it yet. What was searched for is sent as it was then.)
                  w.press && !rest && n > 1 && g.was.includes(v) && text.startsWith(v) && /^\w/.test(more) && n % 5 && n % 16 && !(more[1] && (+text || w.press.t - g.t > 1000)) && !notes.asks.some((a) => unescape(a.url).includes(v)) && "without its last letters";
        // (what another field holds may be meant, and the app may have changed this one itself, for all to see)
        if (!what || g.done || textIn(el) === v || given.some((o) => o !== g && (o.text === v || [1, 100].includes(+v / +o.text)))) continue;
        // (what is missing goes beside it)
        if (others.some((x) => units(x, rest) || (bare(x) && text.startsWith(v) && bare(more).endsWith(bare(x)) && bare(more).length - bare(x).length < 2))) continue;
        const told = (page: string): boolean => !/zero|day/.test(what) && tells(page, text, v, cut ?? 0);
        s.after(
          WAIT_MS,
          () =>
            g.done ||
            told(page) ||
            told(low(pageSays(notes))) ||
            s.tell({
              kind: "value-changed",
              el,
              text: `${by(control(notes, w.press))} sent ${w.op.name} with "${k}" ${what}: not what stood in ${nameOf(g.op)}.`,
              fix: `send what the field holds, codes and days as text`,
            }),
        );
      }
    }
  },
};
