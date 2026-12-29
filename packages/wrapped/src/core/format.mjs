// Numbers as people read them, and the comparisons that make a token count feel like something. Shared by the
// story, the roasts, the cards and the CLI's terminal summary.
//
// Invariants: pure; every comparison's factor is a constant with its source next to it, so a joke is never built on
// a number that moves.

/** 1234 -> "1,234"; 0.5 -> "0.5". */
export function fmtNum(n, digits = 0) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "?";
  return n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** 1_234_567 -> "1.2M"; 3_400_000_000 -> "3.4B"; 812 -> "812". */
export function fmtTokens(n) {
  if (!Number.isFinite(n)) return "?";
  const a = Math.abs(n);
  if (a >= 1e12) return `${trim(n / 1e12)}T`;
  if (a >= 1e9) return `${trim(n / 1e9)}B`;
  if (a >= 1e6) return `${trim(n / 1e6)}M`;
  if (a >= 1e4) return `${trim(n / 1e3)}K`;
  return fmtNum(Math.round(n));
}

/** The long form: "3.4 billion", "812 thousand". */
export function fmtWords(n) {
  if (!Number.isFinite(n)) return "?";
  const a = Math.abs(n);
  if (a >= 1e12) return `${trim(n / 1e12)} trillion`;
  if (a >= 1e9) return `${trim(n / 1e9)} billion`;
  if (a >= 1e6) return `${trim(n / 1e6)} million`;
  if (a >= 1e3) return fmtNum(Math.round(n));
  return fmtNum(Math.round(n));
}

function trim(v) {
  const s = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return s.replace(/\.0+$/, "").replace(/(\.\d)0$/, "$1");
}

/** 0.234 -> "23%"; tiny shares say "<1%". */
export function fmtPct(share) {
  if (share === null || share === undefined || !Number.isFinite(share)) return "?";
  const p = share * 100;
  if (p > 0 && p < 1) return "<1%";
  return `${Math.round(p)}%`;
}

/** US dollars: 1234.5 -> "$1,235"; 0.42 -> "$0.42". */
export function fmtMoney(usd) {
  if (!Number.isFinite(usd)) return "?";
  if (usd >= 100) return `$${fmtNum(Math.round(usd))}`;
  if (usd >= 1) return `$${usd.toFixed(2).replace(/\.00$/, "")}`;
  return `$${usd.toFixed(2)}`;
}

/** 0 -> "12 AM", 15 -> "3 PM". */
export function fmtHour(h) {
  if (h === null || h === undefined) return "?";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh} ${h < 12 ? "AM" : "PM"}`;
}

/** A clock time for a peak hour, as "3:00 AM". */
export function fmtClock(h) {
  if (h === null || h === undefined) return "?";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:00 ${h < 12 ? "AM" : "PM"}`;
}

/** Minutes as "3h 12m" / "45m". */
export function fmtDuration(min) {
  if (!Number.isFinite(min)) return "?";
  if (min < 60) return `${Math.round(min)}m`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h >= 48) return `${fmtNum(Math.round(min / 60))}h`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** A date as "March 14". */
export function fmtDate(ts) {
  if (!ts) return "?";
  return new Date(ts).toLocaleDateString("en-US", { month: "long", day: "numeric" });
}

/** A date as "Mar 14". */
export function fmtShortDate(ts) {
  if (!ts) return "?";
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "1 conversation" / "3 conversations". */
export function plural(n, one, many = `${one}s`) {
  return `${fmtNum(n)} ${n === 1 ? one : many}`;
}

/**
 * Things a token count is as big as, each with how many tokens one of it is. Tokens per word: about 1.33 for English
 * prose (OpenAI's tokenizer guide: "1 token ~= 3/4 of a word"). Word counts are the books' commonly cited lengths.
 */
export const TOKEN_THINGS = [
  { id: "tweet", one: "tweet", many: "tweets", tokens: 50 },
  { id: "email", one: "work email", many: "work emails", tokens: 250 },
  { id: "essay", one: "college essay", many: "college essays", tokens: 870 },
  { id: "gatsby", one: "copy of The Great Gatsby", many: "copies of The Great Gatsby", tokens: Math.round(47_094 * 1.33) },
  { id: "hp", one: "full Harry Potter series", many: "full Harry Potter series", tokens: Math.round(1_084_170 * 1.33) },
  { id: "warpeace", one: "War and Peace", many: "copies of War and Peace", tokens: Math.round(587_287 * 1.33) },
  { id: "bible", one: "King James Bible", many: "King James Bibles", tokens: Math.round(783_137 * 1.33) },
  { id: "wikipedia", one: "English Wikipedia", many: "English Wikipedias", tokens: 4_700_000_000 * 1.33 },
];

/** The comparison that reads best for a token count: a thing it is between 2 and 999 of, biggest thing first. */
export function tokenComparison(tokens) {
  if (!(tokens > 0)) return null;
  for (let i = TOKEN_THINGS.length - 1; i >= 0; i--) {
    const th = TOKEN_THINGS[i];
    const n = tokens / th.tokens;
    if (n >= 2) return { n, text: `${n >= 100 ? fmtNum(Math.round(n)) : trim(n)} ${th.many}`, thing: th };
  }
  const th = TOKEN_THINGS[0];
  return { n: tokens / th.tokens, text: `${trim(tokens / th.tokens)} ${th.many}`, thing: th };
}

/** Reading time for N tokens at 238 words a minute (Brysbaert 2019, mean adult silent reading speed), in years. */
export function readingYears(tokens) {
  const words = tokens / 1.33;
  return words / 238 / 60 / 24 / 365;
}

/** Deterministic random numbers (mulberry32) from a seed: the same Wrapped always rolls the same jokes. */
export function rng(seed) {
  let a = typeof seed === "number" ? seed >>> 0 : hashStr(String(seed));
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit seed from a string. */
export function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** One element of `arr`, by a random function. */
export function pick(arr, rand) {
  return arr[Math.floor(rand() * arr.length) % arr.length];
}
