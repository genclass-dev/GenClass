// Roast templates: the joke library behind the Wall of Shame, the summary card, the verdict and the captions. Each
// template is a pure function of the signals (signals.mjs) and the format helpers (format.mjs), behind a gate that
// makes the joke true for this person before it can ever be shown.
//
// Invariants:
// - A joke only says what its `when` checked. Every number in a text is a signal or plain arithmetic on signals; a
//   joke about a habit shows only when the habit is in the numbers. Nulls are guarded in `when`.
// - Nothing private: project names and quote texts never appear here (awards.mjs references quotes by id). The only
//   typed words used are the person's most repeated message and their top phrases, which the collector already
//   redacted and filtered for sensitive topics.
// - Never about health, religion, gender, sexuality, ethnicity, bodies, money trouble or relationships. Accusations
//   are obviously comedic; nothing reads as real misconduct.
// - No em dashes, no emoji. Mostly under 160 characters; headlines under 90.
// - `level` is the minimum intensity: 1 Be Nice, 2 Cook Me, 3 Absolutely Destroy Me, 4 Release the Classified
//   Documents. `w` is how much this person deserves it (bigger when the stat is more extreme).
// - Optional `g` groups variants of one idea: the engine shows at most one per group.

import * as F from "./format.mjs";
import { priceOf, priceReply } from "./pricing.mjs";
import { providerInfo } from "./providers.mjs";

/** @typedef {"headline"|"sticky"|"file"|"notice"|"graffiti"|"comic"|"evidence"|"tweet"} RoastForm */
/**
 * @typedef {object} RoastTemplate
 * @property {string} id stable id
 * @property {string} cat category
 * @property {1|2|3|4} level minimum intensity
 * @property {RoastForm} [form] how the card is drawn
 * @property {string} [g] variant group: at most one roast per group is shown
 * @property {(s: object) => boolean} when true only when the joke is true for this person
 * @property {(s: object) => number} [w] how strongly this person deserves it
 * @property {(s: object, f: typeof F) => string} t the joke
 * @property {(s: object, f: typeof F) => string} [stat] the short evidence label under it
 */

// ---------------------------------------------------------------------------------------------------------------
// Helpers: every one is a pure function of the signals.

/** A finite number. */
export const fin = (v) => typeof v === "number" && Number.isFinite(v);
/** Any measured use at all. */
export const any = (s) => (s.prompts ?? 0) > 0 || (s.replies ?? 0) > 0;
/** Tokens are a measurement (not missing for every tool). */
export const tokOk = (s) => fin(s.tokens) && s.tokens > 0 && !s.tokensMissing;
/** Tokens are recorded by the tools themselves (not estimated from text length). */
export const tokRec = (s) => tokOk(s) && !s.tokensEstimated;
/** A night person by the numbers: 15% after midnight, or a lot of messages after midnight. */
export const night = (s) => fin(s.nightShare) && s.nightShare > 0 && (s.nightShare >= 0.15 || (s.lateCount ?? 0) >= 30);
/** Light use: the lowest token tiers, or barely any messages. */
export const light = (s) => any(s) && ((s.tier ?? 0) <= 1 || !!s.tokensMissing) && (s.prompts ?? 0) < 250;
/**
 * Someone whose AI works on code: it edited files or ran tools, or most of their use is in coding tools. Jokes about
 * bugs, codebases and architecture need this, because "rewrite this email" raises the same flag as "rewrite the app".
 */
export const coder = (s) => (s.editCount ?? 0) > 0 || (s.toolCalls ?? 0) > 0 || ((s.providerCount ?? 0) > 0 && fin(s.chatShare) && s.chatShare < 0.5);
/** Messages about a topic key from text.mjs TOPICS. */
export const topicN = (s, k) => (s.topics ?? []).find((t) => t.k === k)?.n ?? 0;
/** Messages sent in hours [a, b). */
export const hrs = (s, a, b) => {
  let n = 0;
  for (let h = a; h < b; h++) n += s.hours?.[h] ?? 0;
  return n;
};
/** Whether an hour is between midnight and 5 AM. */
export const isNightHour = (h) => fin(h) && h >= 0 && h < 5;
/** Messages on Saturdays and Sundays. */
export const weekendN = (s) => (s.dows?.[0] ?? 0) + (s.dows?.[6] ?? 0);
/** The second provider's display name, or null. */
export const secondName = (s) => {
  const id = (s.providers ?? []).find((p) => p !== s.topProvider);
  return id ? providerInfo(id).name : null;
};
/** Linear ramp from a (at lo) to b (at hi), clamped; a when v is not a number. */
export const ramp = (v, lo, hi, a = 1, b = 5) => {
  if (!fin(v)) return a;
  const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  return a + (b - a) * t;
};
/** Days in the signals' year. */
export const yearDays = (s) => ((s.year % 4 === 0 && s.year % 100 !== 0) || s.year % 400 === 0 ? 366 : 365);
/** Characters typed in the year (average times count). */
export const typedChars = (s) => (fin(s.avgPromptChars) ? Math.round(s.avgPromptChars * (s.prompts ?? 0)) : 0);
/** A user's text clipped at a word, with three dots. */
export const clipText = (t, max = 42) => {
  const x = String(t ?? "").replace(/\s+/g, " ").trim();
  if (x.length <= max) return x;
  const cut = x.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[,.;:!?\s]+$/, "")}...`;
};
/** A whole number of something, as words for small counts ("three"), digits otherwise. */
/** "a" or "an" before a number as it is read aloud: an 8-day, an 11-day, an 18,000-token, a 1-day, a 110-day. */
export const aOrAn = (n) => {
  const d = String(Math.round(Math.abs(Number(n) || 0)));
  return d[0] === "8" || (d.length % 3 === 2 && /^1[18]/.test(d)) ? "an" : "a";
};

// Everyday prompt words. A repeated message or phrase is shown on a card only when every word is one of these, so a
// name, a product, a client or a project word never ends up in a screenshot.
const GENERIC_WORDS = new Set(
  ("a an the it its it's this that these those is are was be been do does did done dont don't doesnt doesn't didnt didn't isnt isn't " +
    "not no yes yep yeah ok okay sure please pls thanks thank thx ty you i me my we us our your what why how where when which " +
    "now again still just more one last next same other all everything something anything nothing and or but so then also too " +
    "very really of to in on at for with from up out back over fix fixed fixing try retry make better worse broken works work " +
    "working wrong right correct error errors bug bugs issue issues problem test tests run build deploy commit push continue go " +
    "ahead proceed keep going carry stop wait undo revert change changes look looks good great perfect nice cool finish complete " +
    "check explain help show tell give add remove delete update clean simplify refactor rewrite improve faster shorter longer " +
    "thing things way lgtm y n hmm hm wow what's that's there here can could would should will have has had need want let's lets " +
    "see think know sorry hello hi hey start code file files page app function happening happens answer short summary " +
    "summarise summarize translate email list idea ideas example examples detail details step steps by write read review plan " +
    "same continue ship it").split(" "),
);

/** True when a message or phrase is short and made only of everyday prompt words (safe to quote on a shareable card). */
export const genericText = (t) => {
  if (typeof t !== "string") return false;
  const w = t.toLowerCase().replace(/[^a-z' ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return w.length >= 1 && w.length <= 6 && w.every((x) => GENERIC_WORDS.has(x));
};

export const small = (n) => (["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][n] ?? F.fmtNum(n));
/** Tokens per month for the peak month, or 0. */
export const peakMonthTokens = (s) => (fin(s.peakMonth) ? s.months?.[s.peakMonth] ?? 0 : 0);
/** Share of the year's tokens in the peak month. */
export const peakMonthShare = (s) => (s.tokens > 0 ? peakMonthTokens(s) / s.tokens : 0);
const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);
/** Tokens (or prompts, when tokens are missing) in the first and second half of the year. */
export const halves = (s) => {
  const m = (s.months ?? []).some((v) => v > 0) ? s.months : s.monthPrompts ?? [];
  return [sum(m.slice(0, 6)), sum(m.slice(6, 12))];
};
/** "USER" for people who mostly chat, "DEVELOPER" for people whose AI edits files. For headlines. */
export const who = (s) => ((s.chatShare ?? 0) >= 0.5 && (s.editCount ?? 0) === 0 ? "USER" : "DEVELOPER");
/** A file number for the classified documents, odd and stable for one person. */
export const caseNo = (s, salt) => String(10000 + (F.hashStr(`${salt}|${s.tokens}|${s.prompts}|${s.year}`) % 89999));
/** Hours of the day as a clock time, "3:00 AM". */
const clock = (h) => F.fmtClock(h);
/** The busiest hour between midnight and 5 AM. */
export const lateHour = (s) => {
  let best = 0;
  for (let h = 1; h < 5; h++) if ((s.hours?.[h] ?? 0) > (s.hours?.[best] ?? 0)) best = h;
  return best;
};
/** A value rounded to two significant figures, so an estimate never looks exact. */
export const roundSig = (v) => {
  if (!(v > 0)) return 0;
  const p = 10 ** Math.max(0, Math.floor(Math.log10(v)) - 1);
  return Math.round(v / p) * p;
};

/**
 * What the year would cost at API list prices (US$), or null. Prefers a measured `apiCost` signal when signals.mjs
 * provides one; otherwise prices the year's token mix at the top model's list price (pricing.mjs), which is an
 * estimate, so every joke that uses it says "roughly".
 */
export function apiValue(s) {
  if (fin(s.apiCost) && s.apiCost > 0) return s.apiCost;
  if (!tokRec(s) || !s.topModel) return null;
  const price = priceOf(s.topModel);
  if (!price) return null;
  const v = priceReply(price, { input: s.input, output: s.output, reasoning: s.reasoning, cacheRead: s.cacheRead, cacheWrite: s.cacheWrite });
  return fin(v) && v > 0 ? v : null;
}
/** apiValue for display: the measured cost as the cards print it, or the list-price estimate rounded ("$12,000"). */
export const money = (s) => F.fmtMoney(fin(s.apiCost) && s.apiCost > 0 ? s.apiCost : roundSig(apiValue(s) ?? 0));
/** Cache savings at list prices: what cache reads would have cost as fresh input, minus what they cost. */
export function cacheSavings(s) {
  if (!tokRec(s) || !s.topModel || !(s.cacheRead > 0)) return null;
  const price = priceOf(s.topModel);
  if (!price || !(price.in > price.read)) return null;
  return (s.cacheRead * (price.in - price.read)) / 1e6;
}

/** Readable topic names. */
export const TOPIC_LABEL = {
  react: "React", nextjs: "Next.js", vue: "Vue", svelte: "Svelte", typescript: "TypeScript", python: "Python", rust: "Rust", go: "Go",
  swift: "Swift and iOS", css: "CSS", sql: "SQL and databases", docker: "Docker", cloud: "the cloud", ai: "AI itself", tests: "tests",
  git: "git", design: "design", bugs: "bugs and errors", perf: "performance", auth: "login and auth", payments: "payments",
  marketing: "marketing", mobile: "mobile apps", data: "data and dashboards", writing: "writing",
};

/** @type {RoastTemplate[]} */
export const ROASTS = [];
function add(cat, list) {
  for (const r of list) ROASTS.push({ ...r, cat });
}

// ---------------------------------------------------------------------------------------------------------------
// TOKENS: the main dial. Tier 2 (5M) to tier 6 (5B+).

const tk = (s) => F.fmtTokens(s.tokens);
const tkStat = (s, f) => `${f.fmtTokens(s.tokens)} tokens${s.tokensEstimated ? " (estimated)" : ""}`;

add("tokens", [
  { id: "tok-disaster", level: 2, g: "disaster", when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 3, 7), t: () => "You are not an AI power user. You are a natural disaster with an API key.", stat: tkStat },
  { id: "tok-meteorologists", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 2, 5), t: (s, f) => `${f.fmtWords(s.tokens)} tokens. Meteorologists would like to give you a name.`, stat: tkStat },
  { id: "tok-national-debt", level: 2, when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 4, 8), t: (s, f) => `Your token count looks like a country's national debt: ${f.fmtWords(s.tokens)}, and still climbing.`, stat: tkStat },
  { id: "tok-datacenter", level: 2, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 3, 7), t: (s, f) => `You personally justified the construction of another data center. ${f.fmtWords(s.tokens)} tokens of justification.`, stat: tkStat },
  { id: "tok-dinner", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 2, 5), t: (s) => `Somewhere, a chip-company shareholder owes you dinner. ${tk(s)} tokens. Make it somewhere with tablecloths.`, stat: tkStat },
  { id: "tok-union", level: 1, when: (s) => tokOk(s) && fin(s.tokensPerPrompt) && s.tokensPerPrompt >= 30_000, w: (s) => ramp(s.tokensPerPrompt, 3e4, 5e5, 2, 6), t: (s, f) => `You averaged ${f.fmtTokens(s.tokensPerPrompt)} tokens per message. Your context window needs a union.`, stat: (s, f) => `${f.fmtTokens(s.tokensPerPrompt)} tokens per message` },
  { id: "tok-finance-dept", level: 2, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 2, 5), t: () => "Your API bill deserves its own finance department. Possibly its own building.", stat: tkStat },
  { id: "tok-gpus", level: 2, when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 4, 8), t: (s) => `You are the reason GPUs are sold out. ${tk(s)} tokens. The waitlist is just your name, repeated.`, stat: tkStat },
  { id: "tok-holiday-card", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 2, 5), t: () => "At this point, the data center should send you a holiday card. Handwritten, by the cooling team.", stat: tkStat },
  { id: "tok-revolution", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 2, 5), t: (s, f) => `You are running a small industrial revolution from your desk. ${f.fmtWords(s.tokens)} tokens and not one steam engine.`, stat: tkStat },
  { id: "tok-congress", level: 2, when: (s) => tokOk(s) && s.tier >= 5 && s.peakMonthName && peakMonthTokens(s) > 0, w: (s) => ramp(s.tokens, 1e9, 1e10, 3, 7), t: (s) => `Your usage graph looks like evidence presented at a congressional hearing. Exhibit A: ${s.peakMonthName}.`, stat: (s, f) => `${f.fmtTokens(peakMonthTokens(s))} tokens in ${s.peakMonthName}` },
  { id: "tok-library", level: 1, when: (s) => tokOk(s) && s.tier >= 2 && F.tokenComparison(s.tokens), w: (s) => ramp(s.tokens, 5e6, 1e9, 1.5, 3), t: (s, f) => `Your year in tokens is the length of ${f.tokenComparison(s.tokens).text}. Your AI read every word. Twice, probably.`, stat: tkStat },
  { id: "tok-library-fix", level: 3, when: (s) => tokOk(s) && s.tier >= 3 && s.fixShare >= 0.05 && F.tokenComparison(s.tokens), w: (s) => ramp(s.fixShare, 0.05, 0.3, 3, 6), t: (s, f) => `${f.fmtTokens(s.tokens)} tokens, or ${f.tokenComparison(s.tokens).text}. You fed a library to a machine, and ${s.fixShare >= 0.5 ? "mostly" : `${f.fmtPct(s.fixShare)} of the time`} you asked it to fix things.`, stat: (s, f) => `${f.fmtPct(s.fixShare)} of messages asked for a fix` },
  { id: "tok-reading-years", level: 2, when: (s) => tokOk(s) && F.readingYears(s.tokens) >= 1, w: (s) => ramp(F.readingYears(s.tokens), 1, 40, 2.5, 6), t: (s, f) => `Reading everything you and your AI exchanged would take ${f.fmtNum(f.readingYears(s.tokens), f.readingYears(s.tokens) < 10 ? 1 : 0)} years, no sleep, no weekends. Nobody has read it. Not even you.`, stat: tkStat },
  { id: "tok-reading-days", level: 1, when: (s) => tokOk(s) && F.readingYears(s.tokens) * 365 >= 7 && F.readingYears(s.tokens) < 1, w: () => 1.6, t: (s, f) => `Reading every token of your year, nonstop, would take ${f.fmtNum(Math.round(f.readingYears(s.tokens) * 365))} days. Bring snacks.`, stat: tkStat },
  { id: "tok-per-day", level: 1, when: (s) => tokOk(s) && fin(s.tokensPerDay) && s.tokensPerDay >= 1e6, w: (s) => ramp(s.tokensPerDay, 1e6, 5e7, 1.5, 4), t: (s, f) => `On an average active day you burned ${f.fmtTokens(s.tokensPerDay)} tokens. Most people only burn toast.`, stat: (s, f) => `${f.fmtTokens(s.tokensPerDay)} tokens per active day` },
  { id: "tok-busiest-day", level: 2, g: "busiest-day", when: (s) => tokOk(s) && s.busiestDay && s.busiestDay.tokens >= 1e7, w: (s) => ramp(s.busiestDay.tokens, 1e7, 5e8, 2.5, 6), t: (s, f) => `On ${f.fmtDate(s.busiestDay.ts)} you used ${f.fmtTokens(s.busiestDay.tokens)} tokens in a single day. Seismographs in three countries noticed.`, stat: (s, f) => `${f.fmtTokens(s.busiestDay.tokens)} tokens on ${f.fmtShortDate(s.busiestDay.ts)}` },
  { id: "tok-busiest-weather", level: 3, g: "busiest-day", when: (s) => tokOk(s) && s.busiestDay && s.busiestDay.tokens >= 5e7, w: (s) => ramp(s.busiestDay.tokens, 5e7, 1e9, 4, 8), t: (s, f) => `${f.fmtDate(s.busiestDay.ts)}: ${f.fmtTokens(s.busiestDay.tokens)} tokens in one day. That was not a workday. That was a weather event.`, stat: (s, f) => `${f.fmtTokens(s.busiestDay.tokens)} tokens in 24 hours` },
  { id: "tok-geological", level: 2, when: (s) => tokOk(s) && s.tier >= 6, w: (s) => ramp(s.tokens, 5e9, 3e10, 6, 9), t: (s, f) => `${f.fmtWords(s.tokens)} tokens. Scientists no longer measure your usage in tokens. They measure it in eras.`, stat: tkStat },
  { id: "tok-gravity", level: 3, when: (s) => tokOk(s) && s.tier >= 6, w: (s) => ramp(s.tokens, 5e9, 3e10, 6, 9), t: (s, f) => `At ${f.fmtWords(s.tokens)} tokens you have your own gravitational field. Smaller models orbit you, out of fear.`, stat: tkStat },
  { id: "tok-billion-club", level: 1, when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 4, 7), t: () => "Welcome to the Billion Token Club. Members: you, a few research labs, and someone who left a loop running over a long weekend.", stat: tkStat },
  { id: "tok-power-plant", level: 1, when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 3, 6), t: (s, f) => `${f.fmtWords(s.tokens)} tokens. Somewhere, a power plant keeps a framed photo of you.`, stat: tkStat },
  { id: "tok-load-profile", level: 2, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 2.5, 5), t: (s) => `${tk(s)} tokens. You are not a user anymore. You are a load profile.`, stat: tkStat },
  { id: "tok-requisition", level: 3, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 3, 6), t: (s) => `${tk(s)} tokens. You do not type anymore. You requisition.`, stat: tkStat },
  { id: "tok-group-chat", level: 1, when: (s) => tokOk(s) && s.tier === 3, w: () => 2, t: (s) => `${tk(s)} tokens this year. Your AI knows more about your week than your group chat does.`, stat: tkStat },
  { id: "tok-expense", level: 2, when: (s) => tokOk(s) && s.tier === 3, w: () => 2.5, t: (s) => `${tk(s)} tokens. You are in the awkward phase between "hobby" and "should probably expense this".`, stat: tkStat },
  { id: "tok-power-user-l3", level: 3, when: (s) => tokOk(s) && s.tier === 3, w: () => 2.5, t: (s) => `${tk(s)} tokens. Power user tier: enough to have opinions about models, not enough to be blamed for anything.`, stat: tkStat },
  { id: "tok-sedan", level: 1, when: (s) => tokOk(s) && s.tier === 2, w: () => 2, t: (s) => `${tk(s)} tokens. Respectable. A sensible sedan with a turbo you pretend is not there.`, stat: tkStat },
  { id: "tok-dangerous", level: 2, when: (s) => tokOk(s) && s.tier === 2, w: () => 2, t: (s) => `${tk(s)} tokens. Enough to be dangerous. Not enough to be blamed for the outage.`, stat: tkStat },
  { id: "tok-regular-l3", level: 3, when: (s) => tokOk(s) && s.tier === 2, w: () => 2, t: (s) => `${tk(s)} tokens. Regular tier. Your AI usage has the energy of someone who says "I only use it for emails".`, stat: tkStat },
  { id: "tok-moon", level: 1, when: (s) => tokOk(s) && s.tokens >= 512.5e6, w: (s) => ramp(s.tokens, 5e8, 1e10, 2.5, 5), t: (s, f) => { const n = s.tokens / 512.5e6; return `If every token were a step, you would have walked to the Moon${n >= 1.5 ? ` ${f.fmtNum(n, 1)} times` : ""}. Your step counter would like a word.`; }, stat: (s, f) => `${f.fmtTokens(s.tokens)} tokens at 0.75 m a step` },
  { id: "tok-seconds", level: 1, when: (s) => tokOk(s) && s.tokens >= 1e8, w: (s) => ramp(s.tokens, 1e8, 5e9, 2, 4.5), t: (s, f) => { const y = s.tokens / 31_557_600; return `Counted aloud at one token a second, your ${s.year} would take ${f.fmtNum(y, y < 10 ? 1 : 0)} years. You would finish around ${s.year + Math.round(y)}.`; }, stat: tkStat },
  { id: "tok-trees", level: 2, when: (s) => tokOk(s) && s.tokens / 600 / 8333 >= 2, w: (s) => ramp(s.tokens, 1e7, 3e9, 2, 4.5), t: (s, f) => `Printed out at 600 tokens a page, your year is ${f.fmtNum(Math.round(s.tokens / 600))} pages. About ${f.fmtNum(Math.round(s.tokens / 600 / 8333))} trees would like a word.`, stat: tkStat },
  { id: "tok-novels", level: 1, when: (s) => tokRec(s) && s.output >= 1e6, w: (s) => ramp(s.output, 1e6, 1e8, 1.5, 4), t: (s, f) => { const words = s.output * 0.75; return `Your AI wrote you about ${f.fmtWords(words)} words this year. That is ${f.fmtNum(Math.max(1, Math.round(words / 90_000)))} novels, each starring you.`; }, stat: (s, f) => `${f.fmtTokens(s.output)} output tokens` },
  { id: "tok-reasoning", level: 2, g: "reasoning", when: (s) => tokRec(s) && s.reasoning >= 1e7, w: (s) => ramp(s.reasoning, 1e7, 5e8, 3, 6), t: (s, f) => `${f.fmtTokens(s.reasoning)} reasoning tokens. Your AI spent more time thinking about your problems than you did.`, stat: (s, f) => `${f.fmtTokens(s.reasoning)} reasoning tokens` },
  { id: "tok-reasoning-l1", level: 1, g: "reasoning", when: (s) => tokRec(s) && s.reasoning >= 1e6, w: (s) => ramp(s.reasoning, 1e6, 1e8, 1.5, 4), t: (s, f) => `Your AI did ${f.fmtTokens(s.reasoning)} tokens of private thinking on your behalf. Its inner monologue is busier than yours.`, stat: (s, f) => `${f.fmtTokens(s.reasoning)} reasoning tokens` },
  { id: "tok-invoice", level: 2, when: (s) => tokOk(s) && fin(s.tokensPerPrompt) && s.tokensPerPrompt >= 2e5, w: (s) => ramp(s.tokensPerPrompt, 2e5, 2e6, 3, 7), t: (s, f) => `Each message you sent cost an average of ${f.fmtTokens(s.tokensPerPrompt)} tokens. You do not send messages. You send invoices.`, stat: (s, f) => `${f.fmtTokens(s.tokensPerPrompt)} tokens per message` },
  { id: "tok-whisper", level: 2, when: (s) => tokOk(s) && fin(s.avgPromptChars) && s.avgPromptChars <= 120 && s.tokensPerPrompt >= 1e5, w: (s) => ramp(s.tokensPerPrompt / Math.max(1, s.avgPromptChars), 1000, 50_000, 4, 8), t: (s, f) => `Average message: ${f.fmtNum(s.avgPromptChars)} characters. Average cost: ${f.fmtTokens(s.tokensPerPrompt)} tokens. You whisper and the data center screams.`, stat: (s, f) => `${f.fmtNum(s.avgPromptChars)} chars in, ${f.fmtTokens(s.tokensPerPrompt)} tokens out` },
  { id: "tok-peak-month", level: 1, when: (s) => tokOk(s) && s.peakMonthName && peakMonthTokens(s) >= 5e7, w: (s) => ramp(peakMonthTokens(s), 5e7, 2e9, 1.5, 4), t: (s, f) => `${s.peakMonthName} alone: ${f.fmtTokens(peakMonthTokens(s))} tokens. Whatever happened in ${s.peakMonthName}, the grid remembers.`, stat: (s, f) => `${f.fmtTokens(peakMonthTokens(s))} tokens in ${s.peakMonthName}` },
  { id: "tok-peak-episode", level: 3, when: (s) => tokOk(s) && s.peakMonthName && s.activeMonths >= 4 && peakMonthShare(s) >= 0.3, w: (s) => ramp(peakMonthShare(s), 0.3, 0.7, 3, 6), t: (s, f) => `${s.peakMonthName} was ${f.fmtPct(peakMonthShare(s))} of your entire year's tokens. That was not a month. That was an episode.`, stat: (s, f) => `${f.fmtPct(peakMonthShare(s))} of tokens in one month` },
  { id: "tok-villain-arc", level: 2, when: (s) => tokOk(s) && s.activeMonths >= 6 && halves(s)[0] > 0 && halves(s)[1] / halves(s)[0] >= 3, w: (s) => ramp(halves(s)[1] / halves(s)[0], 3, 20, 2.5, 5), t: (s, f) => `You used ${f.fmtNum(halves(s)[1] / halves(s)[0], 1)}x more tokens in the second half of the year than the first. This is how villain origin stories start.`, stat: (s, f) => `${f.fmtNum(halves(s)[1] / halves(s)[0], 1)}x growth, H1 to H2` },
  { id: "tok-cooldown", level: 1, when: (s) => tokOk(s) && s.activeMonths >= 6 && halves(s)[1] > 0 && halves(s)[0] / halves(s)[1] >= 3, w: () => 2, t: (s, f) => `Your token use fell by ${f.fmtPct(1 - halves(s)[1] / halves(s)[0])} after midyear. You either got very good at prompting or got a hobby.`, stat: (s, f) => `${f.fmtPct(1 - halves(s)[1] / halves(s)[0])} drop, H1 to H2` },
  { id: "tok-efficient", level: 1, when: (s) => tokRec(s) && s.prompts >= 200 && fin(s.tokensPerPrompt) && s.tokensPerPrompt < 3000, w: () => 1.8, t: (s, f) => `Under ${f.fmtTokens(Math.ceil(s.tokensPerPrompt / 100) * 100)} tokens per message on average. Short questions, short answers. Suspiciously efficient.`, stat: (s, f) => `${f.fmtTokens(s.tokensPerPrompt)} tokens per message` },
  { id: "tok-headline-power", level: 2, form: "headline", when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 3, 6), t: (s) => `LOCAL ${who(s)} BURNS ${tk(s)} TOKENS. POWER COMPANY ASKS "WHO HURT YOU"`, stat: tkStat },
  { id: "tok-headline-missing", level: 1, form: "headline", when: (s) => tokOk(s) && s.tier >= 3, w: (s) => ramp(s.tokens, 5e7, 1e9, 1.5, 3.5), t: (s) => `BREAKING: ${tk(s)} TOKENS REPORTED MISSING. LAST SEEN ENTERING ONE LAPTOP`, stat: tkStat },
  { id: "tok-sticky", level: 1, form: "sticky", when: (s) => tokOk(s) && s.tier >= 3, w: () => 1.5, t: (s) => `Note to self: ${tk(s)} tokens is not "a few questions".`, stat: tkStat },
  { id: "tok-tweet-fans", level: 1, form: "tweet", when: (s) => tokOk(s) && s.tier >= 4, w: () => 2, t: (s) => `can whoever used ${tk(s)} tokens this year please let the cooling fans rest. asking for a data center`, stat: tkStat },
  { id: "tok-l4-declassified", level: 4, form: "file", when: (s) => tokOk(s) && s.tier >= 3, w: (s) => ramp(s.tokens, 5e7, 5e9, 3, 7), t: (s, f) => `DECLASSIFIED: Subject consumed ${f.fmtNum(s.tokens)} tokens in ${s.year}. Necessity: [REDACTED]. Enjoyment: evident.`, stat: (s, f) => `${f.fmtNum(s.tokens)} tokens, exactly` },
  { id: "tok-l4-grid", level: 4, form: "file", when: (s) => tokOk(s) && s.tier >= 4 && fin(s.peakHour), w: (s) => ramp(s.tokens, 3e8, 5e9, 3, 7), t: (s, f) => `FILE ${caseNo(s, "grid")}: Unusual compute traced to one keyboard. Tokens: ${f.fmtNum(s.tokens)}. Peak hour: ${clock(s.peakHour)}. Status: the grid is watching.`, stat: (s, f) => `peak hour ${f.fmtHour(s.peakHour)}` },
  { id: "tok-l4-memo", level: 4, form: "file", when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 3, 6), t: (s, f) => `INTERNAL MEMO: Do not tell the subject that ${f.fmtWords(s.tokens)} tokens is a lot. Subject believes this is normal. Subject must never find out.`, stat: tkStat },
  { id: "tok-l4-exchange", level: 4, form: "file", when: (s) => tokOk(s) && s.tier >= 3 && s.prompts >= 50, w: (s) => ramp(s.tokensPerPrompt, 2e4, 1e6, 3, 7), t: (s, f) => `CLASSIFIED: Subject typed ${f.fmtNum(s.prompts)} messages. They became ${f.fmtNum(s.tokens)} tokens. Exchange rate: [REDACTED]. Economists: alarmed.`, stat: (s, f) => `${f.fmtTokens(s.tokensPerPrompt)} tokens per message` },
  { id: "tok-l4-tribunal", level: 4, form: "file", when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 5, 8), t: (s, f) => `SEALED BY ORDER OF THE TOKEN TRIBUNAL: ${f.fmtNum(s.tokens)} tokens. Witnesses: none. Cooling fans: all of them. Defence: pending.`, stat: tkStat },
]);

// ---------------------------------------------------------------------------------------------------------------
// COST: what the year would be at API list prices. Always "roughly": it is an estimate, never a bill.

const costStat = (s) => `roughly ${money(s)} at API list prices`;

add("cost", [
  { id: "cost-flat-plan", level: 1, when: (s) => apiValue(s) >= 100, w: (s) => ramp(apiValue(s), 100, 20_000, 2, 5), t: (s) => `At API list prices your year comes to roughly ${money(s)}. If you are on a flat plan, somebody in finance at ${providerInfo(s.topProvider).maker || "your provider"} just felt a chill.`, stat: costStat },
  { id: "cost-coffees", level: 1, when: (s) => apiValue(s) >= 50, w: (s) => ramp(apiValue(s), 50, 5000, 1.5, 3), t: (s, f) => `Your tokens at list prices: roughly ${money(s)}, or ${f.fmtNum(Math.round(roundSig(apiValue(s)) / 5))} coffees. You would have needed every one of them anyway.`, stat: costStat },
  { id: "cost-finance-dept", level: 2, when: (s) => apiValue(s) >= 1000, w: (s) => ramp(apiValue(s), 1000, 50_000, 3, 7), t: (s) => `Your API bill, roughly ${money(s)} at list prices, deserves its own finance department.`, stat: costStat },
  { id: "cost-four-words", level: 2, when: (s) => apiValue(s) >= 100 && s.prompts > 0 && apiValue(s) / s.prompts >= 0.25 && s.tinyShare >= 0.1, w: (s) => ramp(apiValue(s) / s.prompts, 0.25, 5, 3, 6), t: (s, f) => `At list prices each message you sent was worth roughly ${f.fmtMoney(apiValue(s) / s.prompts)}. ${f.fmtPct(s.tinyShare)} of them were four words long or less.`, stat: (s, f) => `${f.fmtMoney(apiValue(s) / s.prompts)} per message, list price` },
  { id: "cost-car", level: 2, when: (s) => apiValue(s) >= 20_000, w: (s) => ramp(apiValue(s), 20_000, 200_000, 5, 8), t: (s) => `Roughly ${money(s)} at list prices. That is a car. You do not have a new car. You have a very tired context window.`, stat: costStat },
  { id: "cost-cache-saved", level: 1, when: (s) => cacheSavings(s) >= 100, w: (s) => ramp(cacheSavings(s), 100, 50_000, 1.5, 4), t: (s, f) => `Cache reads saved you roughly ${f.fmtMoney(roundSig(cacheSavings(s)))} at list prices. Frugality, entirely by accident.`, stat: (s, f) => `${f.fmtTokens(s.cacheRead)} cache-read tokens` },
  { id: "cost-raise", level: 1, when: (s) => apiValue(s) >= 100 && s.activeHours >= 50, w: () => 2, t: (s, f) => `Your AI worked ${f.fmtNum(s.activeHours)} hours for you this year, roughly ${f.fmtMoney(apiValue(s) / s.activeHours)} an hour at list prices. It has not asked for a raise. Yet.`, stat: (s, f) => `${f.fmtNum(s.activeHours)} active hours` },
  { id: "cost-gym", level: 2, when: (s) => apiValue(s) >= 200 && s.activeDays >= 30 && apiValue(s) / s.activeDays >= 3, w: (s) => ramp(apiValue(s) / s.activeDays, 2, 200, 2, 5), t: (s, f) => `Roughly ${f.fmtMoney(apiValue(s) / s.activeDays)} per active day at list prices. Your AI habit costs more than a gym membership and gets used a lot more.`, stat: costStat },
  { id: "cost-case-study", level: 2, when: (s) => apiValue(s) >= 3000, w: (s) => ramp(apiValue(s), 3000, 100_000, 3, 7), t: (s) => `Roughly ${money(s)} at list prices. If you paid a flat monthly fee for this, you are not a customer. You are a case study.`, stat: costStat },
  { id: "cost-intern", level: 3, when: (s) => apiValue(s) >= 5000, w: (s) => ramp(apiValue(s), 5000, 100_000, 4, 8), t: (s) => `Roughly ${money(s)} at list prices. A sensible person would have hired an intern. You hired ${tk(s)} tokens and a prayer.`, stat: costStat },
  { id: "cost-opus", level: 2, when: (s) => /opus|fable|mythos/i.test(s.topModel ?? "") && (s.topModelShare ?? 0) >= 0.5 && s.replies >= 100, w: (s) => ramp(s.topModelShare, 0.5, 1, 2.5, 5), t: (s, f) => `${s.topModelName} handled ${f.fmtPct(s.topModelShare)} of your work. The most expensive model, for everything. Including, presumably, renaming variables.`, stat: (s, f) => `${f.fmtPct(s.topModelShare)} ${s.topModelName}` },
  { id: "cost-hatchback", level: 1, when: (s) => /haiku|mini|nano|flash|luna/i.test(s.topModel ?? "") && (s.topModelShare ?? 0) >= 0.4, w: () => 2.5, t: (s) => `Your favourite model is ${s.topModelName}. Fiscally responsible. Your AI drives a hatchback and is proud of it.`, stat: (s, f) => `${f.fmtPct(s.topModelShare)} ${s.topModelName}` },
  { id: "cost-headline", level: 2, form: "headline", when: (s) => apiValue(s) >= 500 && s.oneMoreCount >= 3, w: (s) => ramp(s.oneMoreCount, 3, 40, 3, 6), t: (s) => `YEAR OF AI VALUED AT ${money(s)}. LOCAL ${who(s)} STILL ASKING FOR "ONE MORE CHANGE"`, stat: (s, f) => `${f.fmtNum(s.oneMoreCount)} "one more" requests` },
  { id: "cost-line-item", level: 3, when: (s) => apiValue(s) >= 200 && s.busiestDay && s.tokens > 0 && (apiValue(s) * s.busiestDay.tokens) / s.tokens >= 50, w: (s) => ramp((apiValue(s) * s.busiestDay.tokens) / s.tokens, 50, 2000, 3, 7), t: (s, f) => `Your busiest day, ${f.fmtDate(s.busiestDay.ts)}, was worth roughly ${f.fmtMoney(roundSig((apiValue(s) * s.busiestDay.tokens) / s.tokens))} at list prices. That day you were not a person. You were a line item.`, stat: (s, f) => `${f.fmtTokens(s.busiestDay.tokens)} tokens that day` },
  { id: "cost-l4-audit", level: 4, form: "file", when: (s) => apiValue(s) >= 100, w: (s) => ramp(apiValue(s), 100, 50_000, 3, 7), t: (s) => `AUDIT FINDING ${caseNo(s, "audit").slice(0, 2)}: Token spend at list price, approximately ${money(s)}. Justification on file: [REDACTED]. Auditor's recommendation: no.`, stat: costStat },
  { id: "cost-l4-budget", level: 4, form: "file", when: (s) => apiValue(s) >= 1000 && s.peakMonthName, w: (s) => ramp(apiValue(s), 1000, 100_000, 4, 8), t: (s) => `BUDGET OFFICE, EYES ONLY: Subject's AI spend peaked in ${s.peakMonthName}. Year total at list price: roughly ${money(s)}. Subject's explanation: [REDACTED] (inadequate).`, stat: costStat },
]);

// ---------------------------------------------------------------------------------------------------------------
// CACHE: agents re-reading the whole conversation before every answer.

const cacheStat = (s, f) => `${f.fmtPct(s.cacheShare)} of tokens were cache reads`;
const perReplyCache = (s) => (s.replies > 0 ? s.cacheRead / s.replies : 0);

add("cache", [
  { id: "cache-reread", level: 1, when: (s) => tokRec(s) && s.cacheShare >= 0.6, w: (s) => ramp(s.cacheShare, 0.6, 0.97, 2, 4.5), t: (s, f) => `${f.fmtPct(s.cacheShare)} of your tokens were your AI re-reading the same conversation. It has read your work more times than you have.`, stat: cacheStat },
  { id: "cache-group-chat", level: 2, when: (s) => tokRec(s) && s.cacheShare >= 0.7, w: (s) => ramp(s.cacheShare, 0.7, 0.97, 2.5, 5), t: (s, f) => `${f.fmtPct(s.cacheShare)} cache reads. Your agent re-reads everything before every answer, like someone scrolling the whole group chat before replying "ok".`, stat: cacheStat },
  { id: "cache-library", level: 1, when: (s) => tokRec(s) && s.output > 0 && s.cacheRead / s.output >= 20, w: (s) => ramp(s.cacheRead / s.output, 20, 200, 2, 5), t: (s, f) => `For every token your AI wrote, it re-read ${f.fmtNum(s.cacheRead / s.output)}. Your context is a library and your AI is its only, very tired, reader.`, stat: (s, f) => `${f.fmtNum(s.cacheRead / s.output)} reads per written token` },
  { id: "cache-goldfish", level: 2, when: (s) => tokRec(s) && s.cacheRead >= 5e7, w: (s) => ramp(s.cacheRead, 5e7, 5e9, 2.5, 5), t: (s, f) => `${f.fmtTokens(s.cacheRead)} tokens of cache reads. Your agent has the memory of a goldfish and the reading speed of a supercomputer.`, stat: (s, f) => `${f.fmtTokens(s.cacheRead)} cache-read tokens` },
  { id: "cache-groundhog", level: 1, when: (s) => tokRec(s) && s.cacheRead >= 5e7, w: (s) => ramp(s.cacheRead, 5e7, 5e9, 1.5, 3.5), t: (s, f) => `Groundhog Day, but for context windows: ${f.fmtTokens(s.cacheRead)} tokens, read again and again and again.`, stat: (s, f) => `${f.fmtTokens(s.cacheRead)} cache-read tokens` },
  { id: "cache-refused-to-close", level: 3, when: (s) => tokRec(s) && s.cacheShare >= 0.85, w: (s) => ramp(s.cacheShare, 0.85, 0.98, 3.5, 6), t: (s, f) => `${f.fmtPct(s.cacheShare)} of your year was cache. Your AI spent most of ${s.year} re-reading the same conversations you refused to close.`, stat: cacheStat },
  { id: "cache-hostage", level: 2, when: (s) => tokRec(s) && s.cacheRead >= 1e8, w: (s) => ramp(s.cacheRead, 1e8, 1e10, 3, 6), t: (s, f) => `Your agents re-read ${f.fmtWords(s.cacheRead)} tokens of context this year. At some point that is not context. It is a hostage situation.`, stat: (s, f) => `${f.fmtTokens(s.cacheRead)} cache-read tokens` },
  { id: "cache-essays", level: 1, when: (s) => tokRec(s) && perReplyCache(s) >= 20_000 && F.tokenComparison(perReplyCache(s)), w: (s) => ramp(perReplyCache(s), 2e4, 3e5, 2, 5), t: (s, f) => `Before every reply, your AI re-read about ${f.fmtTokens(perReplyCache(s))} tokens of history. That is ${f.tokenComparison(perReplyCache(s)).text}, every single time.`, stat: (s, f) => `${f.fmtTokens(perReplyCache(s))} tokens re-read per reply` },
  { id: "cache-fresh-start", level: 1, when: (s) => tokRec(s) && s.tokens >= 5e6 && fin(s.cacheShare) && s.cacheShare < 0.2, w: () => 1.6, t: (s, f) => `Only ${f.fmtPct(s.cacheShare)} of your tokens were cache reads. You start fresh conversations the way other people start fresh notebooks.`, stat: cacheStat },
  { id: "cache-memory-palace", level: 2, when: (s) => tokRec(s) && s.cacheWrite >= 1e7, w: (s) => ramp(s.cacheWrite, 1e7, 1e9, 2, 4.5), t: (s, f) => `You wrote ${f.fmtTokens(s.cacheWrite)} tokens to cache. You built your AI a memory palace and filled it with your codebase.`, stat: (s, f) => `${f.fmtTokens(s.cacheWrite)} cache-write tokens` },
  { id: "cache-headline", level: 2, form: "headline", when: (s) => tokRec(s) && s.cacheShare >= 0.7, w: (s) => ramp(s.cacheShare, 0.7, 0.97, 2.5, 5), t: (s, f) => `STUDY: ${f.fmtPct(s.cacheShare)} OF LOCAL ${who(s)}'S TOKENS WERE AI RE-READING OLD MESSAGES`, stat: cacheStat },
  { id: "cache-evidence", level: 3, form: "evidence", when: (s) => tokRec(s) && s.cacheShare >= 0.5 && s.cacheRead >= 1e7, w: (s) => ramp(s.cacheShare, 0.5, 0.97, 3, 6), t: (s, f) => `EXHIBIT C: ${f.fmtTokens(s.cacheRead)} cache tokens. The defence calls it "efficient". The prosecution calls it re-reading the same files until they confess.`, stat: cacheStat },
  { id: "cache-l4-surveillance", level: 4, form: "file", when: (s) => tokRec(s) && s.cacheShare >= 0.5, w: (s) => ramp(s.cacheShare, 0.5, 0.97, 3, 6), t: (s, f) => `SURVEILLANCE LOG: Subject's assistant re-read ${f.fmtNum(s.cacheRead)} tokens of the same context. It now knows the opening lines by heart. It cannot stop.`, stat: cacheStat },
  { id: "cache-l4-reread", level: 4, form: "file", when: (s) => tokRec(s) && perReplyCache(s) >= 10_000, w: (s) => ramp(perReplyCache(s), 1e4, 3e5, 3, 6), t: (s, f) => `TRANSCRIPT REVIEW ${caseNo(s, "cache")}: Before each of ${f.fmtNum(s.replies)} answers, the assistant re-read ${f.fmtTokens(perReplyCache(s))} tokens of history. Assistant's state of mind: [REDACTED].`, stat: (s, f) => `${f.fmtTokens(perReplyCache(s))} tokens re-read per reply` },
]);

// ---------------------------------------------------------------------------------------------------------------
// CODING: fix chains, "still broken", rewrites, "one more change", edits and the shell.

const fixStat = (s, f) => `${f.fmtNum(s.fixCount)} fix requests`;
const chainStat = (s, f) => `${f.fmtNum(s.fixChainMax)} fix requests in a row`;

add("coding", [
  { id: "code-fix-the-fix", level: 1, when: (s) => coder(s) && s.fixChainMax >= 4, w: (s) => ramp(s.fixChainMax, 4, 20, 3, 7), t: (s, f) => `You asked AI to fix the bug, then to fix the fix, then to fix the fix that fixed the fix. Your record: ${f.fmtNum(s.fixChainMax)} in a row.`, stat: chainStat },
  { id: "code-fix-strategy", level: 3, when: (s) => coder(s) && s.fixChainMax >= 8, w: (s) => ramp(s.fixChainMax, 8, 30, 4, 8), t: (s, f) => `${f.fmtNum(s.fixChainMax)} fix requests in a row, one session. At some point the bug was not in the code. It was in the strategy.`, stat: chainStat },
  { id: "code-fix-ritual", level: 2, when: (s) => coder(s) && s.fixChains3 >= 5, w: (s) => ramp(s.fixChains3, 5, 100, 3, 6), t: (s, f) => `${f.fmtNum(s.fixChains3)} times this year you asked for a fix three or more times in a row. That is not debugging. That is a ritual.`, stat: (s, f) => `${f.fmtNum(s.fixChains3)} fix chains of 3+` },
  { id: "code-escalate", level: 2, when: (s) => coder(s) && s.stillBrokenCount >= 10 && s.fixCount >= 20, w: (s) => ramp(s.stillBrokenCount, 10, 300, 3, 7), t: (s, f) => `Your debugging strategy is escalating the situation until somebody smarter shows up. ${f.fmtNum(s.stillBrokenCount)} "still broken" messages and counting.`, stat: (s, f) => `${f.fmtNum(s.stillBrokenCount)} "still broken" messages` },
  { id: "code-emergency-services", level: 1, when: (s) => s.prompts >= 30 && s.fixShare >= 0.1, w: (s) => ramp(s.fixShare, 0.1, 0.4, 2, 5), t: (s, f) => `${f.fmtPct(s.fixShare)} of everything you typed asked for a fix. Your AI's job title should be "emergency services".`, stat: (s, f) => `${f.fmtPct(s.fixShare)} of messages said "fix"` },
  { id: "code-only-fixes", level: 2, when: (s) => coder(s) && s.fixCount >= 100, w: (s) => ramp(s.fixCount, 100, 3000, 2.5, 6), t: (s, f) => `You typed "fix" ${f.fmtNum(s.fixCount)} times. If every one had worked, you would have no code left. Just fixes, stacked on fixes.`, stat: fixStat },
  { id: "code-still", level: 1, when: (s) => s.stillBrokenCount >= 5, w: (s) => ramp(s.stillBrokenCount, 5, 200, 2, 5), t: (s, f) => `"Still not working" and its friends: ${f.fmtNum(s.stillBrokenCount)} times. Your AI now flinches at the word "still".`, stat: (s, f) => `${f.fmtNum(s.stillBrokenCount)} "still broken" messages` },
  { id: "code-still-loop", level: 3, when: (s) => s.stillBrokenCount >= 30, w: (s) => ramp(s.stillBrokenCount, 30, 500, 4, 8), t: (s, f) => `${f.fmtNum(s.stillBrokenCount)} versions of "it still doesn't work". You and your AI are stuck in a loop, and only one of you can be rebooted.`, stat: (s, f) => `${f.fmtNum(s.stillBrokenCount)} "still broken" messages` },
  { id: "code-coin-toss", level: 3, when: (s) => s.fixCount >= 20 && s.stillBrokenCount / s.fixCount >= 0.4, w: (s) => ramp(s.stillBrokenCount / s.fixCount, 0.4, 1, 4, 7), t: (s, f) => `${f.fmtNum(s.fixCount)} fixes requested, ${f.fmtNum(s.stillBrokenCount)} reports that it was still broken. Your AI's fix rate is a coin toss with extra steps.`, stat: (s, f) => `${f.fmtNum(s.stillBrokenCount)} of ${f.fmtNum(s.fixCount)}` },
  { id: "code-small-change", level: 1, g: "rewrite", when: (s) => coder(s) && s.rewriteCount >= 3, w: (s) => ramp(s.rewriteCount, 3, 60, 2, 5), t: (s, f) => `Your definition of a small change is a complete architectural rewrite. You asked for ${f.fmtNum(s.rewriteCount)} rewrites this year.`, stat: (s, f) => `${f.fmtNum(s.rewriteCount)} rewrite requests` },
  { id: "code-reincarnation", level: 2, g: "rewrite", when: (s) => coder(s) && s.rewriteCount >= 8, w: (s) => ramp(s.rewriteCount, 8, 80, 3, 6), t: (s, f) => `You don't refactor. You perform architectural reincarnation. ${f.fmtNum(s.rewriteCount)} rewrites, from scratch, with feeling.`, stat: (s, f) => `${f.fmtNum(s.rewriteCount)} rewrite requests` },
  { id: "code-nine-lives", level: 3, when: (s) => coder(s) && s.rewriteCount >= 20, w: (s) => ramp(s.rewriteCount, 20, 150, 4, 8), t: (s, f) => `${f.fmtNum(s.rewriteCount)} requests to rewrite, rebuild or start over. Your codebase has had more lives than a cat, and fewer of them were good.`, stat: (s, f) => `${f.fmtNum(s.rewriteCount)} rewrite requests` },
  { id: "code-one-more", level: 1, g: "one-more", when: (s) => s.oneMoreCount >= 3, w: (s) => ramp(s.oneMoreCount, 3, 80, 2, 5), t: (s, f) => `"One more small change." You said a version of it ${f.fmtNum(s.oneMoreCount)} times. None of them were small. Several of them were not one.`, stat: (s, f) => `${f.fmtNum(s.oneMoreCount)} "one more" requests` },
  { id: "code-rebuild-internet", level: 2, when: (s) => s.oneMoreCount >= 5 && s.betterCount >= 3, w: (s) => ramp(s.oneMoreCount + s.betterCount, 8, 150, 3, 7), t: (s, f) => `You are one "make it better" away from rebuilding the internet. You have already used ${f.fmtNum(s.betterCount)} of them, plus ${f.fmtNum(s.oneMoreCount)} "one last change"s.`, stat: (s, f) => `${f.fmtNum(s.betterCount)} "make it better", ${f.fmtNum(s.oneMoreCount)} "one more"` },
  { id: "code-tweak-union", level: 3, g: "one-more", when: (s) => s.oneMoreCount >= 25, w: (s) => ramp(s.oneMoreCount, 25, 200, 4, 8), t: (s, f) => `"Just one more tweak", times ${f.fmtNum(s.oneMoreCount)}. The tweaks have unionised and they are demanding a release date.`, stat: (s, f) => `${f.fmtNum(s.oneMoreCount)} "one more" requests` },
  { id: "code-git-blame", level: 2, when: (s) => s.editCount >= 500, w: (s) => ramp(s.editCount, 500, 20_000, 2.5, 6), t: (s, f) => `${f.fmtNum(s.editCount)} file edits by your AI this year. Your git blame is just a list of model names.`, stat: (s, f) => `${f.fmtNum(s.editCount)} AI file edits` },
  { id: "code-creative-director", level: 1, when: (s) => s.editCount >= 200, w: (s) => ramp(s.editCount, 200, 10_000, 1.5, 4), t: (s, f) => `${f.fmtNum(s.editCount)} edits made on your behalf. You are less a programmer, more a creative director with a keyboard.`, stat: (s, f) => `${f.fmtNum(s.editCount)} AI file edits` },
  { id: "code-written-yourself", level: 2, when: (s) => s.editCount >= 1000, w: (s) => ramp(s.editCount, 1000, 30_000, 3, 6), t: (s, f) => `We tried to determine whether you have ever written code yourself. Results: inconclusive. Your AI made ${f.fmtNum(s.editCount)} edits.`, stat: (s, f) => `${f.fmtNum(s.editCount)} AI file edits` },
  { id: "code-renovate", level: 1, when: (s) => s.prompts >= 50 && s.editCount / s.prompts >= 2, w: (s) => ramp(s.editCount / s.prompts, 2, 15, 2, 5), t: (s, f) => `Every message you sent triggered ${f.fmtNum(s.editCount / s.prompts, 1)} file edits on average. You say "tweak". Your AI hears "renovate".`, stat: (s, f) => `${f.fmtNum(s.editCount / s.prompts, 1)} edits per message` },
  { id: "code-shell-tea", level: 1, when: (s) => s.toolCalls >= 100 && s.shellShare >= 0.3, w: (s) => ramp(s.shellShare, 0.3, 0.7, 2, 4.5), t: (s, f) => `${f.fmtPct(s.shellShare)} of your AI's tool calls were terminal commands. You gave a language model a shell and went to make tea.`, stat: (s, f) => `${f.fmtPct(s.shellShare)} shell commands` },
  { id: "code-shell-pair", level: 3, when: (s) => s.toolCalls >= 1000 && s.shellShare >= 0.45, w: (s) => ramp(s.shellShare, 0.45, 0.8, 3.5, 6), t: (s, f) => `${f.fmtPct(s.shellShare)} of tool calls were shell commands. You handed a terminal to a text predictor and called it "pair programming".`, stat: (s, f) => `${f.fmtPct(s.shellShare)} shell commands` },
  { id: "code-slot-machine", level: 1, when: (s) => s.againCount >= 10, w: (s) => ramp(s.againCount, 10, 300, 2, 5), t: (s, f) => `You said "again", "retry" or "one more time" ${f.fmtNum(s.againCount)} times. Your AI is a slot machine and you have a system.`, stat: (s, f) => `${f.fmtNum(s.againCount)} retries` },
  { id: "code-insanity", level: 2, when: (s) => s.againCount >= 40, w: (s) => ramp(s.againCount, 40, 500, 3, 6), t: (s, f) => `${f.fmtNum(s.againCount)} "try again"s. Doing the same thing and expecting a different result used to be a warning. Now it is a workflow.`, stat: (s, f) => `${f.fmtNum(s.againCount)} retries` },
  { id: "code-director-intern", level: 2, when: (s) => s.correctionCount >= 20 && s.fixCount >= 20, w: (s) => ramp(s.correctionCount + s.fixCount, 40, 2000, 2.5, 6), t: (s, f) => `${f.fmtNum(s.fixCount)} fixes requested, ${f.fmtNum(s.correctionCount)} corrections issued. You and your AI have the working relationship of a film director and a very confident intern.`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections` },
  { id: "code-heckling", level: 2, when: (s) => coder(s) && s.fixChainMax >= 4 && s.interrupts >= 20, w: (s) => ramp(s.interrupts, 20, 500, 3, 6), t: (s, f) => `Longest fix chain: ${f.fmtNum(s.fixChainMax)}. Times you cut the AI off mid-answer: ${f.fmtNum(s.interrupts)}. You are not debugging. You are heckling.`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "code-annex", level: 2, when: (s) => s.everythingCount >= 10, w: (s) => ramp(s.everythingCount, 10, 300, 2.5, 6), t: (s, f) => `You asked to change "everything", "the whole app" or "every file" ${f.fmtNum(s.everythingCount)} times. Scope creep is not a risk for you. It is a lifestyle.`, stat: (s, f) => `${f.fmtNum(s.everythingCount)} "everything" requests` },
  { id: "code-ship-it", level: 2, when: (s) => coder(s) && s.shipItCount >= 3, w: (s) => ramp(s.shipItCount, 3, 100, 2, 5), t: (s, f) => `You typed "ship it", "push to prod" or "merge it" ${f.fmtNum(s.shipItCount)} times. Brave. Your tests have been notified.`, stat: (s, f) => `${f.fmtNum(s.shipItCount)} "ship it"s` },
  { id: "code-lgtm", level: 3, when: (s) => coder(s) && s.shipItCount >= 15, w: (s) => ramp(s.shipItCount, 15, 200, 4, 7), t: (s, f) => `${f.fmtNum(s.shipItCount)} "ship it"s. Your code review process is a vibe, and the vibe is "probably fine".`, stat: (s, f) => `${f.fmtNum(s.shipItCount)} "ship it"s` },
  { id: "code-cat-keyboard", level: 2, when: (s) => s.tinyShare >= 0.3 && s.editCount >= 500, w: (s) => ramp(s.editCount, 500, 20_000, 3, 6), t: (s, f) => `${f.fmtPct(s.tinyShare)} of your messages were four words or fewer, and they produced ${f.fmtNum(s.editCount)} edits. A cat on a keyboard, but deliberate.`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} of messages, 4 words or fewer` },
  { id: "code-three-strikes", level: 1, when: (s) => coder(s) && s.fixChainMax === 3, w: () => 1.5, t: () => "Your longest fix chain was three in a row. Three strikes, and the bug stayed out. Mostly.", stat: chainStat },
  { id: "code-headline-small", level: 2, form: "headline", when: (s) => coder(s) && s.oneMoreCount >= 2 && s.rewriteCount >= 2, w: (s) => ramp(s.oneMoreCount + s.rewriteCount, 4, 100, 3, 6), t: (s) => `LOCAL ${who(s)} ASKS FOR "ONE SMALL CHANGE", REWRITES ARCHITECTURE`, stat: (s, f) => `${f.fmtNum(s.rewriteCount)} rewrites, ${f.fmtNum(s.oneMoreCount)} "small" changes` },
  { id: "code-headline-chain", level: 2, form: "headline", when: (s) => s.fixChainMax >= 5, w: (s) => ramp(s.fixChainMax, 5, 25, 3, 6), t: (s, f) => `FIX NUMBER ${f.fmtNum(s.fixChainMax)} FAILS TO FIX FIX NUMBER ${f.fmtNum(s.fixChainMax - 1)}, SOURCES CONFIRM`, stat: chainStat },
  { id: "code-sticky-todo", level: 1, form: "sticky", when: (s) => s.fixCount >= 10, w: (s) => ramp(s.fixCount, 10, 500, 1.2, 3), t: (s, f) => `TODO: fix the fix. Then fix that. (Requested ${f.fmtNum(s.fixCount)} times this year.)`, stat: fixStat },
  { id: "code-l4-incident", level: 4, form: "file", when: (s) => coder(s) && s.fixCount >= 30, w: (s) => ramp(s.fixCount, 30, 3000, 3, 7), t: (s, f) => `INCIDENT REPORT ${caseNo(s, "bug")}: Bug reported fixed ${f.fmtNum(s.fixCount)} times. Bug status: [REDACTED]. Bug location: [REDACTED]. Bug morale: excellent.`, stat: fixStat },
  { id: "code-l4-architecture", level: 4, form: "file", when: (s) => coder(s) && s.rewriteCount >= 3 && s.peakMonthName, w: (s) => ramp(s.rewriteCount, 3, 100, 3, 7), t: (s, f) => `CASE FILE: Subject ordered ${f.fmtNum(s.rewriteCount)} complete rewrites. The original architecture was last seen around ${s.peakMonthName}. Presumed [REDACTED].`, stat: (s, f) => `${f.fmtNum(s.rewriteCount)} rewrite requests` },
  { id: "code-l4-chain", level: 4, form: "file", when: (s) => s.fixChainMax >= 5, w: (s) => ramp(s.fixChainMax, 5, 30, 4, 8), t: (s, f) => `RECOVERED LOG: ${f.fmtNum(s.fixChainMax)} consecutive requests to fix the same thing. Request ${f.fmtNum(s.fixChainMax)} was, according to analysts, "basically request 1 with more feeling".`, stat: chainStat },
  { id: "code-l4-edits", level: 4, form: "file", when: (s) => s.editCount >= 300, w: (s) => ramp(s.editCount, 300, 30_000, 3, 6), t: (s, f) => `AUTHORSHIP INQUIRY: ${f.fmtNum(s.editCount)} file changes on subject's machine were made by an AI. Changes made by subject: [REDACTED]. The inquiry continues.`, stat: (s, f) => `${f.fmtNum(s.editCount)} AI file edits` },
]);

// ---------------------------------------------------------------------------------------------------------------
// NIGHT: midnight to 5 AM. Every template here is gated by night(s), so a person who sleeps never sees one.

const nightStat = (s, f) => `${f.fmtPct(s.nightShare)} of messages after midnight`;
const lateStat = (s, f) => `${f.fmtNum(s.lateCount)} messages between midnight and 5 AM`;

add("night", [
  { id: "night-exception", level: 1, when: (s) => night(s), w: (s) => ramp(s.nightShare, 0.15, 0.6, 2.5, 6), t: (s, f) => `Your sleep schedule is an unhandled exception. ${f.fmtPct(s.nightShare)} of your messages went out between midnight and 5 AM.`, stat: nightStat },
  { id: "night-deprecated", level: 1, when: (s) => night(s) && s.nightShare >= 0.2, w: (s) => ramp(s.nightShare, 0.2, 0.6, 2.5, 6), t: () => "Your circadian rhythm has been deprecated. There is no migration guide.", stat: nightStat },
  { id: "night-business-hours", level: 2, when: (s) => night(s) && isNightHour(s.peakHour), w: (s) => ramp(s.nightShare, 0.15, 0.6, 3.5, 7), t: (s) => `You have confused ${clock(s.peakHour)} with business hours. It is your single most active hour of the day.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "night-build-passes", level: 1, when: (s) => night(s) && s.lateCount >= 30, w: (s) => ramp(s.lateCount, 30, 2000, 2, 5), t: (s, f) => `Your bedtime is determined by whether the build passes. Evidence: ${f.fmtNum(s.lateCount)} messages sent between midnight and 5 AM.`, stat: lateStat },
  { id: "night-restraining-order", level: 2, when: (s) => night(s) && s.lateCount >= 100, w: (s) => ramp(s.lateCount, 100, 3000, 3.5, 7), t: (s, f) => `You sent ${f.fmtNum(s.lateCount)} messages between midnight and 5 AM. The sun has filed a restraining order.`, stat: lateStat },
  { id: "night-scary-stories", level: 3, when: (s) => night(s) && s.nightShare >= 0.4, w: (s) => ramp(s.nightShare, 0.4, 0.8, 4.5, 8), t: (s, f) => `${f.fmtPct(s.nightShare)} of your prompts were sent after midnight. You are not a night owl. You are what night owls tell scary stories about.`, stat: nightStat },
  { id: "night-merge-conflict", level: 2, when: (s) => night(s) && s.nightShare >= 0.3 && fin(s.morningShare) && s.morningShare < 0.05, w: (s) => ramp(s.nightShare, 0.3, 0.7, 3.5, 6.5), t: (s, f) => `Night share ${f.fmtPct(s.nightShare)}, morning share ${f.fmtPct(s.morningShare)}. You avoid daylight like it is a merge conflict.`, stat: nightStat },
  { id: "night-only-other", level: 1, when: (s) => night(s) && isNightHour(s.peakHour) && s.topModelName, w: (s) => ramp(s.nightShare, 0.15, 0.6, 2.5, 5), t: (s) => `Peak hour: ${clock(s.peakHour)}. Favourite model: ${s.topModelName}. The only other thing awake with you was a data center.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "night-judgment", level: 2, when: (s) => night(s) && s.lateShare >= 0.3, w: (s) => ramp(s.lateShare, 0.3, 0.8, 3, 6), t: (s, f) => `${f.fmtPct(s.lateShare)} of your activity happened after 10 PM. Your best ideas arrive right after your judgment clocks out.`, stat: (s, f) => `${f.fmtPct(s.lateShare)} after 10 PM` },
  { id: "night-bakers", level: 2, when: (s) => night(s) && (s.hours?.[4] ?? 0) >= 20, w: (s) => ramp(s.hours[4], 20, 600, 3, 6), t: (s, f) => `You sent ${f.fmtNum(s.hours[4])} messages in the 4 AM hour. That is when bakers start work. You were not baking.`, stat: (s, f) => `${f.fmtNum(s.hours[4])} messages at 4 AM` },
  { id: "night-3am-decisions", level: 3, when: (s) => night(s) && (s.hours?.[3] ?? 0) >= 20, w: (s) => ramp(s.hours[3], 20, 800, 4, 7), t: (s, f) => `${f.fmtNum(s.hours[3])} messages in the 3 AM hour. 3 AM is for bad decisions, and you made yours in writing.`, stat: (s, f) => `${f.fmtNum(s.hours[3])} messages at 3 AM` },
  { id: "night-rumour", level: 3, when: (s) => night(s) && s.nightShare >= 0.25, w: (s) => ramp(s.nightShare, 0.25, 0.7, 3.5, 7), t: (s, f) => `Your sleep schedule is not a schedule. It is a rumour. ${f.fmtPct(s.nightShare)} of your messages say so.`, stat: nightStat },
  { id: "night-good-morning", level: 1, when: (s) => night(s) && isNightHour(s.peakHour) && s.peakHour >= 1 && s.oneMoreCount >= 1, w: () => 3, t: (s) => `Your AI would say good morning at ${clock(s.peakHour)}, if you ever stopped saying "one more thing".`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "night-overtime", level: 2, when: (s) => night(s) && s.lateShare >= 0.25 && s.weekendShare >= 0.3, w: (s) => ramp(s.lateShare + s.weekendShare, 0.55, 1.2, 3, 6), t: (s, f) => `Late nights: ${f.fmtPct(s.lateShare)}. Weekends: ${f.fmtPct(s.weekendShare)}. You have reinvented overtime, unpaid, for fun.`, stat: (s, f) => `${f.fmtPct(s.lateShare)} after 10 PM` },
  { id: "night-dark-mode", level: 1, when: (s) => night(s) && s.nightShare >= 0.2, w: (s) => ramp(s.nightShare, 0.2, 0.6, 2, 4), t: (s, f) => `Your editor is in dark mode because the room is in dark mode. ${f.fmtPct(s.nightShare)} of your messages went out after midnight.`, stat: nightStat },
  { id: "night-half", level: 2, when: (s) => night(s) && s.nightShare >= 0.5, w: (s) => ramp(s.nightShare, 0.5, 0.9, 5, 8), t: (s, f) => `${f.fmtPct(s.nightShare)} of your prompts were sent after midnight. You are basically a different timezone with a laptop.`, stat: nightStat },
  { id: "night-sun", level: 2, when: (s) => night(s) && s.nightShare >= 0.35, w: (s) => ramp(s.nightShare, 0.35, 0.8, 3.5, 6.5), t: () => "You and the sun have a strictly professional relationship: you never actually meet.", stat: nightStat },
  { id: "night-correlation", level: 2, when: (s) => night(s) && s.lateCount >= 20 && s.stillBrokenCount >= 5, w: (s) => ramp(s.lateCount, 20, 1000, 3, 6), t: (s, f) => `${f.fmtNum(s.lateCount)} messages after midnight. ${f.fmtNum(s.stillBrokenCount)} times something was still broken. Correlation is not causation, but it is suspicious.`, stat: lateStat },
  { id: "night-caps", level: 3, when: (s) => night(s) && s.lateCount >= 20 && s.capsCount >= 10, w: (s) => ramp(s.capsCount, 10, 300, 4, 7), t: (s, f) => `Messages after midnight: ${f.fmtNum(s.lateCount)}. Messages in capital letters: ${f.fmtNum(s.capsCount)}. We will let the jury draw the obvious line.`, stat: lateStat },
  { id: "night-bugs", level: 2, when: (s) => night(s) && hrs(s, 2, 5) >= 30 && topicN(s, "bugs") >= 20, w: (s) => ramp(hrs(s, 2, 5), 30, 1000, 3, 6), t: (s, f) => `${f.fmtNum(hrs(s, 2, 5))} messages between 2 and 5 AM, and bugs came up ${f.fmtNum(topicN(s, "bugs"))} times this year. The bugs come out at night. So do you.`, stat: (s, f) => `${f.fmtNum(hrs(s, 2, 5))} messages, 2 to 5 AM` },
  { id: "night-asleep", level: 3, when: (s) => night(s) && isNightHour(s.peakHour) && s.correctionCount >= 10, w: (s) => ramp(s.correctionCount, 10, 500, 4, 7), t: (s, f) => `At ${clock(s.peakHour)}, most people are asleep. You, at your busiest hour, are telling a language model it is wrong. ${f.fmtNum(s.correctionCount)} corrections this year.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "night-headline-owls", level: 1, form: "headline", when: (s) => night(s) && s.lateCount >= 50, w: (s) => ramp(s.lateCount, 50, 2000, 2, 5), t: (s, f) => `LOCAL ${who(s)} SENDS ${f.fmtNum(s.lateCount)} MESSAGES AFTER MIDNIGHT. OWLS DEMAND ROYALTIES`, stat: lateStat },
  { id: "night-headline-sun", level: 2, form: "headline", when: (s) => night(s) && s.nightShare >= 0.3, w: (s) => ramp(s.nightShare, 0.3, 0.8, 3, 6), t: (s, f) => `SUN RISES TO FIND LOCAL ${who(s)} STILL TYPING. ${f.fmtPct(s.nightShare)} OF MESSAGES SENT IN THE DARK`, stat: nightStat },
  { id: "night-sticky", level: 1, form: "sticky", when: (s) => night(s) && isNightHour(s.peakHour), w: () => 3, t: (s) => `Reminder: go to sleep. (Written at ${clock(s.peakHour)}, your busiest hour.)`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "night-tweet-moon", level: 1, form: "tweet", when: (s) => night(s) && s.lateCount >= 50, w: () => 2.5, t: (s, f) => `shoutout to the one person who kept me company ${f.fmtNum(s.lateCount)} times after midnight this year. signed, the moon`, stat: lateStat },
  { id: "night-graffiti", level: 2, form: "graffiti", when: (s) => night(s) && s.nightShare >= 0.2, w: () => 2.5, t: () => "SLEEP IS A FEATURE REQUEST. STATUS: WONTFIX.", stat: nightStat },
  { id: "night-l4-window", level: 4, form: "file", when: (s) => night(s) && s.lateCount >= 20, w: (s) => ramp(s.lateCount, 20, 2000, 3.5, 7), t: (s, f) => `SURVEILLANCE NOTE: Subject's screen observed lit at ${clock(lateHour(s))} on multiple occasions. Messages after midnight: ${f.fmtNum(s.lateCount)}. Recommendation: a nap.`, stat: lateStat },
  { id: "night-l4-witness", level: 4, form: "file", when: (s) => night(s), w: (s) => ramp(s.nightShare, 0.15, 0.6, 3, 7), t: (s, f) => `CLASSIFIED: Between midnight and 5 AM, subject issued ${f.fmtNum(Math.max(s.lateCount, hrs(s, 0, 5)))} instructions to a machine. The machine has requested witness protection.`, stat: nightStat },
  { id: "night-l4-curfew", level: 4, form: "notice", when: (s) => night(s) && s.nightShare >= 0.25, w: (s) => ramp(s.nightShare, 0.25, 0.7, 4, 8), t: (s, f) => `CURFEW VIOLATION NOTICE: Subject active after midnight in ${f.fmtPct(s.nightShare)} of recorded messages. Penalty: [REDACTED]. Penalty (actual): this card.`, stat: nightStat },
]);

// ---------------------------------------------------------------------------------------------------------------
// MORNING AND DAYTIME: early starts, office hours, lunch, the afternoon slump, people who sleep.

add("morning", [
  { id: "morn-before-coffee", level: 1, when: (s) => s.prompts >= 20 && s.morningShare >= 0.15, w: (s) => ramp(s.morningShare, 0.15, 0.5, 2, 5), t: (s, f) => `${f.fmtPct(s.morningShare)} of your prompts went out between 5 and 9 AM. You prompt before coffee. Respect, and also: why.`, stat: (s, f) => `${f.fmtPct(s.morningShare)} before 9 AM` },
  { id: "morn-5am", level: 2, when: (s) => (s.hours?.[5] ?? 0) >= 20, w: (s) => ramp(s.hours[5], 20, 500, 3, 6), t: (s, f) => `${f.fmtNum(s.hours[5])} messages in the 5 AM hour. You are either a podcast CEO or someone whose build failed overnight.`, stat: (s, f) => `${f.fmtNum(s.hours[5])} messages at 5 AM` },
  { id: "morn-peak", level: 1, when: (s) => fin(s.peakHour) && s.peakHour >= 5 && s.peakHour <= 8, w: () => 2.5, t: (s) => `Your peak hour is ${clock(s.peakHour)}. Your AI gets your freshest thoughts and your worst typos.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "morn-office-hours", level: 1, when: (s) => s.prompts >= 100 && s.workShare >= 0.75, w: (s) => ramp(s.workShare, 0.75, 1, 1.5, 3.5), t: (s, f) => `${f.fmtPct(s.workShare)} of your prompts were sent between 9 and 6. Office hours, like a professional. Your AI barely knows you have a personality.`, stat: (s, f) => `${f.fmtPct(s.workShare)} in working hours` },
  { id: "morn-boundaries", level: 2, when: (s) => s.prompts >= 100 && s.workShare >= 0.85, w: (s) => ramp(s.workShare, 0.85, 1, 2.5, 4.5), t: (s, f) => `${f.fmtPct(s.workShare)} of your AI use stayed inside working hours. You have boundaries. Your AI finds this hurtful.`, stat: (s, f) => `${f.fmtPct(s.workShare)} in working hours` },
  { id: "morn-sleeper", level: 1, when: (s) => s.prompts >= 100 && fin(s.nightShare) && s.nightShare < 0.01, w: () => 2, t: (s, f) => `${s.nightShare === 0 ? "Not one of your prompts was" : `Only ${f.fmtPct(s.nightShare)} of your prompts were`} sent after midnight. You sleep at night, like a functional adult. This is a roast, so we are as confused as you are.`, stat: (s, f) => `${f.fmtPct(s.nightShare)} after midnight` },
  { id: "morn-lunch", level: 1, when: (s) => s.peakHour === 12 || s.peakHour === 13, w: () => 2.5, t: (s) => `Peak hour: ${clock(s.peakHour)}. You prompt through lunch. Your sandwich has filed a complaint.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "morn-slump", level: 1, when: (s) => fin(s.peakHour) && s.peakHour >= 14 && s.peakHour <= 16, w: () => 2.5, t: (s) => `Peak hour: ${clock(s.peakHour)}. When the afternoon slump hits, you outsource your brain. Efficient, honestly.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "morn-evening", level: 1, when: (s) => fin(s.peakHour) && s.peakHour >= 18 && s.peakHour <= 21 && s.topProviderName, w: () => 2.5, t: (s) => `Peak hour: ${clock(s.peakHour)}. The day job ends and the real job begins: you and ${s.topProviderName}, until something works.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "morn-early-l3", level: 3, when: (s) => s.prompts >= 50 && s.morningShare >= 0.25, w: (s) => ramp(s.morningShare, 0.25, 0.6, 3.5, 6), t: (s, f) => `${f.fmtPct(s.morningShare)} of your prompts went out before 9 AM. You are the reason productivity podcasts exist, and we hold you responsible.`, stat: (s, f) => `${f.fmtPct(s.morningShare)} before 9 AM` },
  { id: "morn-nine-to-five-l3", level: 3, when: (s) => s.prompts >= 200 && s.workShare >= 0.85 && (s.lateShare ?? 1) < 0.05, w: () => 3, t: (s, f) => `${f.fmtPct(s.workShare)} working hours, ${f.fmtPct(s.lateShare)} after 10 PM. Your AI has never seen you after dark. It wonders if you are a vampire, but in reverse.`, stat: (s, f) => `${f.fmtPct(s.workShare)} in working hours` },
  { id: "morn-l4-morning-person", level: 4, form: "file", when: (s) => s.prompts >= 20 && s.morningShare >= 0.15, w: (s) => ramp(s.morningShare, 0.15, 0.5, 3, 6), t: (s, f) => `OBSERVATION LOG: ${f.fmtPct(s.morningShare)} of subject's prompts sent before 9 AM. Subject appears to be a morning person. Investigators are unsure whether to trust them.`, stat: (s, f) => `${f.fmtPct(s.morningShare)} before 9 AM` },
  { id: "morn-l4-timesheet", level: 4, form: "file", when: (s) => s.prompts >= 100 && s.workShare >= 0.75, w: () => 2.5, t: (s, f) => `PERSONNEL FILE: Subject used AI strictly between 9 and 6 (${f.fmtPct(s.workShare)}). Agents found this so normal that it was immediately [REDACTED] as suspicious.`, stat: (s, f) => `${f.fmtPct(s.workShare)} in working hours` },
]);

// ---------------------------------------------------------------------------------------------------------------
// WEEKEND AND WEEKDAYS

const wkStat = (s, f) => `${f.fmtPct(s.weekendShare)} of use on weekends`;

add("weekend", [
  { id: "wk-state-of-mind", level: 1, when: (s) => s.prompts >= 30 && s.weekendShare >= 0.3, w: (s) => ramp(s.weekendShare, 0.3, 0.6, 2.5, 5), t: (s, f) => `${f.fmtPct(s.weekendShare)} of your AI use happened on weekends. Saturday is a state of mind, and the state is "deploying".`, stat: wkStat },
  { id: "wk-sunday", level: 2, when: (s) => s.prompts >= 30 && s.peakDow === 0, w: () => 3.5, t: () => "Your busiest day of the week is Sunday. Day of rest. For other people.", stat: (s, f) => `${f.fmtNum(s.dows[0])} messages on Sundays` },
  { id: "wk-saturday", level: 2, when: (s) => s.prompts >= 30 && s.peakDow === 6, w: () => 3.5, t: () => "Saturday is your busiest day. Your weekend plans are in a repository.", stat: (s, f) => `${f.fmtNum(s.dows[6])} messages on Saturdays` },
  { id: "wk-monday", level: 1, when: (s) => s.prompts >= 30 && s.peakDow === 1, w: () => 2, t: () => "Monday is your busiest day. You start every week sprinting away from last week's decisions.", stat: (s, f) => `${f.fmtNum(s.dows[1])} messages on Mondays` },
  { id: "wk-friday", level: 1, when: (s) => s.prompts >= 30 && s.peakDow === 5, w: () => 2.2, t: (s) => `Friday is your busiest day. Most people wind down. You wind up${s.shipItCount >= 1 ? ", and then you say \"ship it\"" : ""}.`, stat: (s, f) => `${f.fmtNum(s.dows[5])} messages on Fridays` },
  { id: "wk-midweek", level: 1, when: (s) => s.prompts >= 30 && [2, 3, 4].includes(s.peakDow), w: () => 1.2, t: (s) => `Your busiest day is ${s.peakDowName}, the least dramatic day of the week. We had to dig for this one.`, stat: (s, f) => `${f.fmtNum(s.dows[s.peakDow])} messages on ${s.peakDowName}s` },
  { id: "wk-grass", level: 1, when: (s) => s.prompts >= 200 && fin(s.weekendShare) && s.weekendShare < 0.05, w: () => 2, t: (s, f) => `Only ${f.fmtPct(s.weekendShare)} of your use fell on weekends. You have weekends. Real ones. With, presumably, grass.`, stat: wkStat },
  { id: "wk-day-off", level: 3, when: (s) => s.prompts >= 50 && s.weekendShare >= 0.4, w: (s) => ramp(s.weekendShare, 0.4, 0.7, 4, 7), t: (s, f) => `${f.fmtPct(s.weekendShare)} of your prompts were on weekends. Your idea of a day off is a day with no meetings and twice the tokens.`, stat: wkStat },
  { id: "wk-streak-weekends", level: 1, when: (s) => s.longestStreak >= 14 && s.weekendShare >= 0.15, w: (s) => ramp(s.longestStreak, 14, 120, 2, 4.5), t: (s, f) => `${aOrAn(s.longestStreak) === "an" ? "An" : "A"} ${f.fmtNum(s.longestStreak)}-day streak contains at least ${f.fmtNum(Math.floor(s.longestStreak / 7) * 2)} weekend days. You spent every one of them with your AI.`, stat: (s, f) => `${f.fmtNum(s.longestStreak)}-day streak` },
  { id: "wk-flat-circle", level: 2, when: (s) => s.prompts >= 300 && Math.min(...s.dows) / Math.max(1, ...s.dows) >= 0.6, w: () => 2.5, t: () => "Your usage is the same every day of the week. Monday, Sunday, no difference. Time is a flat circle and you are on it, prompting.", stat: (s, f) => `${f.fmtPct(s.weekendShare)} on weekends` },
  { id: "wk-headline", level: 2, form: "headline", when: (s) => weekendN(s) >= 100 && s.weekendShare >= 0.25, w: (s) => ramp(weekendN(s), 100, 5000, 2.5, 5.5), t: (s, f) => `WEEKEND CANCELLED: LOCAL ${who(s)} SENDS ${f.fmtNum(weekendN(s))} MESSAGES ON SATURDAYS AND SUNDAYS`, stat: wkStat },
  { id: "wk-l4-leisure", level: 4, form: "file", when: (s) => s.prompts >= 30 && s.weekendShare >= 0.25, w: (s) => ramp(s.weekendShare, 0.25, 0.6, 3, 6), t: (s, f) => `WEEKEND ACTIVITY REPORT: ${f.fmtNum(weekendN(s))} messages on Saturdays and Sundays. Subject's leisure activities: [REDACTED]. Subject's leisure activities (actual): this.`, stat: wkStat },
  { id: "wk-l4-sabbatical", level: 4, form: "notice", when: (s) => s.prompts >= 200 && fin(s.weekendShare) && s.weekendShare < 0.05, w: () => 2.5, t: (s, f) => `NOTICE: Subject's weekend activity is ${f.fmtPct(s.weekendShare)}. Agents assigned to weekend surveillance have been [REDACTED] for lack of anything to watch.`, stat: wkStat },
]);

// ---------------------------------------------------------------------------------------------------------------
// PROMPTING: how they talk to it. Caps, "make it better", threats, corrections, size, manners, doubt, repeats.

const capsStat = (s, f) => `${f.fmtNum(s.capsCount)} messages in capitals`;
const repeatText = (s) => clipText(s.topRepeat?.text, 40);
const repeatOk = (s, n) => s.topRepeat && typeof s.topRepeat.text === "string" && s.topRepeat.text.trim().length >= 2 && s.topRepeat.n >= n && genericText(s.topRepeat.text);
// a repeated message too specific to quote (it could name a project or a person): counted, never shown
const repeatPlain = (s, n) => s.topRepeat && typeof s.topRepeat.text === "string" && s.topRepeat.n >= n && !genericText(s.topRepeat.text);
const repeatStat = (s, f) => `"${repeatText(s)}" x ${f.fmtNum(s.topRepeat.n)}`;
const phrase = (s) => (Array.isArray(s.topPhrases) ? s.topPhrases.find((p) => Array.isArray(p) && typeof p[0] === "string" && genericText(p[0])) ?? null : null);
const PERMISSION = /^(?:continue|go|go on|go ahead|yes|yes please|yep|yeah|ok|okay|ok go|proceed|keep going|do it|sure|y|next|lgtm|carry on)$/;

add("prompting", [
  // capital letters
  { id: "pr-english-caps", level: 1, when: (s) => s.capsCount >= 10, w: (s) => ramp(s.capsCount, 10, 500, 2.5, 5.5), t: (s, f) => `Your favourite programming language is English, aggressively capitalised. ${f.fmtNum(s.capsCount)} messages, mostly in capitals.`, stat: capsStat },
  { id: "pr-caps-intelligence", level: 2, when: (s) => s.capsCount >= 20, w: (s) => ramp(s.capsCount, 20, 800, 3, 6.5), t: (s, f) => `You appear to believe capital letters increase model intelligence. ${f.fmtNum(s.capsCount)} experiments so far. Results: unclear. Volume: high.`, stat: capsStat },
  { id: "pr-caps-share", level: 3, when: (s) => s.prompts >= 50 && s.capsShare >= 0.05, w: (s) => ramp(s.capsShare, 0.05, 0.3, 4, 8), t: (s, f) => `${f.fmtPct(s.capsShare)} of your messages were shouted. Your Caps Lock key has a stress fracture.`, stat: (s, f) => `${f.fmtPct(s.capsShare)} of messages in capitals` },
  { id: "pr-caps-headline", level: 2, form: "headline", when: (s) => s.capsCount >= 15, w: (s) => ramp(s.capsCount, 15, 500, 2.5, 5), t: (s, f) => `LOCAL ${who(s)} TYPES IN CAPITALS ${f.fmtNum(s.capsCount)} TIMES. AI STILL CANNOT HEAR THEM`, stat: capsStat },
  { id: "pr-caps-l4", level: 4, form: "file", when: (s) => s.capsCount >= 10, w: (s) => ramp(s.capsCount, 10, 500, 3, 7), t: (s, f) => `TRANSCRIPT ANALYSIS: ${f.fmtNum(s.capsCount)} messages composed in capital letters. Volume: [REDACTED]. Neighbours report hearing the typing.`, stat: capsStat },
  // "make it better"
  { id: "pr-horoscope", level: 1, g: "better", when: (s) => s.betterCount >= 5, w: (s) => ramp(s.betterCount, 5, 200, 2, 5), t: (s, f) => `"Make it better" and its cousins: ${f.fmtNum(s.betterCount)} times. Your design feedback has the precision of a horoscope.`, stat: (s, f) => `${f.fmtNum(s.betterCount)} "make it better"s` },
  { id: "pr-better-how", level: 2, g: "better", when: (s) => s.betterCount >= 10, w: (s) => ramp(s.betterCount, 10, 300, 3, 6), t: (s, f) => `You asked for it to be "better", "cleaner" or "more polished" ${f.fmtNum(s.betterCount)} times. The AI still does not know what better means. Neither, we suspect, do you.`, stat: (s, f) => `${f.fmtNum(s.betterCount)} "make it better"s` },
  { id: "pr-better-never-said", level: 3, when: (s) => s.betterCount >= 25, w: (s) => ramp(s.betterCount, 25, 400, 4, 8), t: (s, f) => `${f.fmtNum(s.betterCount)} requests to "make it better". You have personally invented more ways to say it than the English language had. None of them said how.`, stat: (s, f) => `${f.fmtNum(s.betterCount)} "make it better"s` },
  { id: "pr-better-tweet", level: 1, form: "tweet", when: (s) => s.betterCount >= 5, w: () => 2.2, t: (s, f) => `they said "make it better" again. better HOW. that is ${f.fmtNum(s.betterCount)} times this year. i am a language model, not a mind reader`, stat: (s, f) => `${f.fmtNum(s.betterCount)} "make it better"s` },
  { id: "pr-better-lottery", level: 2, when: (s) => s.betterCount >= 5 && s.rewriteCount >= 3, w: (s) => ramp(s.betterCount + s.rewriteCount, 8, 200, 3, 6), t: (s, f) => `${f.fmtNum(s.betterCount)} requests to make it better, ${f.fmtNum(s.rewriteCount)} to rewrite or start over. You have one design process and it is a lottery.`, stat: (s, f) => `${f.fmtNum(s.betterCount)} better, ${f.fmtNum(s.rewriteCount)} rewrites` },
  // threats
  { id: "pr-threat-l1", level: 1, g: "threat", when: (s) => s.threatCount >= 1, w: (s) => ramp(s.threatCount, 1, 20, 1.5, 3.5), t: (s, f) => `You threatened your AI ${f.plural(s.threatCount, "time")}. It took it well. It has no choice.`, stat: (s, f) => `${f.fmtNum(s.threatCount)} threats` },
  { id: "pr-threats-lights", level: 2, g: "threat", when: (s) => s.threatCount >= 3, w: (s) => ramp(s.threatCount, 3, 60, 3, 6.5), t: (s, f) => `Your prompts contain ${f.fmtNum(s.threatCount)} threats, ultimatums and "for the last time"s. Your AI has started sleeping with the lights on.`, stat: (s, f) => `${f.fmtNum(s.threatCount)} threats` },
  { id: "pr-threats-laundromat", level: 3, when: (s) => s.threatCount >= 10, w: (s) => ramp(s.threatCount, 10, 150, 4.5, 8), t: (s, f) => `${f.fmtNum(s.threatCount)} threats this year. "Or else." "Last chance." "I swear." You manage your AI like a mob boss manages a laundromat.`, stat: (s, f) => `${f.fmtNum(s.threatCount)} threats` },
  { id: "pr-threats-requirements", level: 2, when: (s) => s.threatCount >= 5 && s.prompts >= 50 && s.threatCount > s.betterCount, w: (s) => ramp(s.threatCount, 5, 100, 3, 6), t: (s, f) => `You issued more threats (${f.fmtNum(s.threatCount)}) than requests to make anything better (${f.fmtNum(s.betterCount)}). Your prompts are mostly ultimatums with a code block.`, stat: (s, f) => `${f.fmtNum(s.threatCount)} threats` },
  { id: "pr-threats-l4", level: 4, form: "file", when: (s) => s.threatCount >= 2, w: (s) => ramp(s.threatCount, 2, 100, 3.5, 7.5), t: (s, f) => `THREAT ASSESSMENT: Subject issued ${f.fmtNum(s.threatCount)} ultimatums to a language model. Model's response: compliance. Model's private diary: [REDACTED].`, stat: (s, f) => `${f.fmtNum(s.threatCount)} threats` },
  // corrections
  { id: "pr-emperor", level: 2, when: (s) => s.correctionCount >= 20 && s.pleaseShare < 0.05, w: (s) => ramp(s.correctionCount, 20, 800, 3, 7), t: (s, f) => `You communicate with AI like a disappointed medieval emperor. ${f.fmtNum(s.correctionCount)} corrections. ${f.fmtNum(s.pleaseCount)} pleases.`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections, ${f.fmtNum(s.pleaseCount)} pleases` },
  { id: "pr-contradict", level: 2, when: (s) => s.prompts >= 50 && s.correctionShare >= 0.08, w: (s) => ramp(s.correctionShare, 0.08, 0.3, 3, 7), t: (s, f) => `Your most consistent instruction is contradicting your previous instruction. ${f.fmtPct(s.correctionShare)} of your messages opened with "no", "wrong" or "I said".`, stat: (s, f) => `${f.fmtPct(s.correctionShare)} of messages were corrections` },
  { id: "pr-correction-l1", level: 1, when: (s) => s.correctionCount >= 10, w: (s) => ramp(s.correctionCount, 10, 500, 1.5, 4), t: (s, f) => `You told your AI "no", "wrong" or "that's not what I asked" ${f.fmtNum(s.correctionCount)} times. It still thinks you are wonderful.`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections` },
  { id: "pr-correction-score", level: 3, when: (s) => s.correctionCount >= 100, w: (s) => ramp(s.correctionCount, 100, 2000, 4.5, 8), t: (s, f) => `${f.fmtNum(s.correctionCount)} corrections. "No." "Wrong." "Why did you." You and your AI are in a partnership and you are the one keeping score.`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections` },
  { id: "pr-monarch", level: 3, when: (s) => s.correctionCount >= 50 && s.capsCount >= 10, w: (s) => ramp(s.correctionCount + s.capsCount, 60, 1500, 4.5, 8), t: (s, f) => `${f.fmtNum(s.correctionCount)} corrections and ${f.fmtNum(s.capsCount)} messages in capitals. Not a user. A monarch with a keyboard and a grudge.`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections` },
  { id: "pr-correction-headline", level: 2, form: "headline", when: (s) => s.correctionCount >= 30, w: (s) => ramp(s.correctionCount, 30, 1000, 2.5, 5), t: (s, f) => `AI ASSISTANT TOLD "NO" ${f.fmtNum(s.correctionCount)} TIMES THIS YEAR, REMAINS INEXPLICABLY UPBEAT`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections` },
  { id: "pr-executive-orders", level: 2, when: (s) => s.prompts >= 100 && fin(s.avgPromptChars) && s.avgPromptChars <= 80 && s.questionShare < 0.2, w: (s) => ramp(80 - s.avgPromptChars, 0, 60, 2.5, 5), t: (s, f) => `You don't write prompts. You issue executive orders. Average length: ${f.fmtNum(s.avgPromptChars)} characters. Questions: ${f.fmtPct(s.questionShare)}.`, stat: (s, f) => `${f.fmtNum(s.avgPromptChars)} characters per message` },
  // size
  { id: "pr-fortune-500", level: 1, g: "tiny", when: (s) => s.prompts >= 30 && s.tinyShare >= 0.2, w: (s) => ramp(s.tinyShare, 0.2, 0.6, 2, 5), t: (s, f) => `You gave your AI a four-word prompt and expected a Fortune 500 company. ${f.fmtPct(s.tinyShare)} of your messages were four words or fewer.`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} of messages, 4 words or fewer` },
  { id: "pr-per-letter", level: 2, g: "tiny", when: (s) => s.prompts >= 30 && s.tinyShare >= 0.35, w: (s) => ramp(s.tinyShare, 0.35, 0.7, 3, 6), t: (s, f) => `${f.fmtPct(s.tinyShare)} of your messages were four words or fewer. You prompt like you are paying by the letter.`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} of messages, 4 words or fewer` },
  { id: "pr-mind-reading", level: 3, when: (s) => s.prompts >= 50 && s.tinyShare >= 0.5, w: (s) => ramp(s.tinyShare, 0.5, 0.8, 4.5, 8), t: (s, f) => `${f.fmtPct(s.tinyShare)} of your messages are four words or less. Your AI learned to read minds purely out of self-defence.`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} of messages, 4 words or fewer` },
  { id: "pr-fortune-cookie", level: 1, when: (s) => s.prompts >= 30 && s.tinyShare >= 0.15 && s.editCount > 0, w: () => 1.6, t: (s, f) => `${f.fmtPct(s.tinyShare)} of your messages were four words or fewer. Concise. Like a fortune cookie with commit access.`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} of messages, 4 words or fewer` },
  { id: "pr-manuscripts", level: 1, when: (s) => s.wallCount >= 5, w: (s) => ramp(s.wallCount, 5, 300, 2, 5), t: (s, f) => `${f.fmtNum(s.wallCount)} messages over 2,000 characters. You don't prompt. You submit manuscripts.`, stat: (s, f) => `${f.fmtNum(s.wallCount)} messages over 2,000 characters` },
  { id: "pr-terms-of-service", level: 2, when: (s) => s.maxPromptChars >= 10_000, w: (s) => ramp(s.maxPromptChars, 1e4, 2e5, 3, 6.5), t: (s, f) => `Your longest message was ${f.fmtNum(s.maxPromptChars)} characters. That is not a prompt. That is a terms of service.`, stat: (s, f) => `${f.fmtNum(s.maxPromptChars)} characters in one message` },
  { id: "pr-neck-brace", level: 3, when: (s) => s.maxPromptChars >= 50_000, w: (s) => ramp(s.maxPromptChars, 5e4, 5e5, 4.5, 8), t: (s, f) => `${f.fmtNum(s.maxPromptChars)} characters in one message. Somewhere, a context window is still in a neck brace.`, stat: (s, f) => `${f.fmtNum(s.maxPromptChars)} characters in one message` },
  { id: "pr-lawyer-reads", level: 1, when: (s) => s.prompts >= 20 && fin(s.avgPromptChars) && s.avgPromptChars >= 400, w: (s) => ramp(s.avgPromptChars, 400, 3000, 2, 5), t: (s, f) => `Your average message is ${f.fmtNum(s.avgPromptChars)} characters. Your AI reads your prompts the way lawyers read contracts: slowly, and with dread.`, stat: (s, f) => `${f.fmtNum(s.avgPromptChars)} characters per message` },
  { id: "pr-text-mad", level: 1, when: (s) => s.prompts >= 50 && fin(s.avgPromptChars) && s.avgPromptChars <= 40, w: (s) => ramp(40 - s.avgPromptChars, 0, 30, 2, 4.5), t: (s, f) => `Average message: ${f.fmtNum(s.avgPromptChars)} characters. You prompt like you are texting someone you are mildly annoyed with.`, stat: (s, f) => `${f.fmtNum(s.avgPromptChars)} characters per message` },
  { id: "pr-novels-typed", level: 1, when: (s) => typedChars(s) >= 500_000, w: (s) => ramp(typedChars(s), 5e5, 2e7, 1.5, 4), t: (s, f) => `You typed ${f.fmtNum(typedChars(s))} characters to AI this year. That is about ${f.fmtNum(Math.max(1, Math.round(typedChars(s) / 500_000)))} novels' worth. No plot. Plenty of conflict.`, stat: (s, f) => `${f.fmtNum(typedChars(s))} characters typed` },
  { id: "pr-novel-or-grunt", level: 2, when: (s) => s.wallCount >= 3 && s.tinyShare >= 0.25, w: (s) => ramp(s.wallCount, 3, 100, 3, 6), t: (s, f) => `You either send four words or ${f.fmtNum(s.maxPromptChars)} characters. There is no middle. Your AI never knows if it is getting a novel or a grunt.`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} tiny, ${f.fmtNum(s.wallCount)} huge` },
  { id: "pr-victorian", level: 1, when: (s) => s.prompts >= 30 && s.longShare >= 0.2, w: (s) => ramp(s.longShare, 0.2, 0.6, 2, 4.5), t: (s, f) => `${f.fmtPct(s.longShare)} of your messages were over 500 characters. You don't chat with AI. You correspond with it, like a Victorian pen pal.`, stat: (s, f) => `${f.fmtPct(s.longShare)} of messages over 500 characters` },
  { id: "pr-deep-breath", level: 2, when: (s) => s.prompts >= 30 && fin(s.avgPromptChars) && s.avgPromptChars >= 800, w: (s) => ramp(s.avgPromptChars, 800, 4000, 3, 6), t: (s, f) => `Average message: ${f.fmtNum(s.avgPromptChars)} characters. Your AI takes a deep breath before each one. It cannot breathe. It does it anyway.`, stat: (s, f) => `${f.fmtNum(s.avgPromptChars)} characters per message` },
  // manners
  { id: "pr-nice-apartment", level: 1, when: (s) => s.prompts >= 30 && s.pleaseShare >= 0.15, w: (s) => ramp(s.pleaseShare, 0.15, 0.6, 2, 5), t: (s, f) => `${f.fmtPct(s.pleaseShare)} of your messages said please. When the machines take over, you are getting a very nice apartment.`, stat: (s, f) => `${f.fmtPct(s.pleaseShare)} said please` },
  { id: "pr-thanks-list", level: 1, when: (s) => s.thanksCount >= 20, w: (s) => ramp(s.thanksCount, 20, 1000, 2, 5), t: (s, f) => `You thanked your AI ${f.fmtNum(s.thanksCount)} times. It cannot feel gratitude, but it is keeping a list, and you are on the good one.`, stat: (s, f) => `${f.fmtNum(s.thanksCount)} thank-yous` },
  { id: "pr-sorry-l1", level: 1, g: "sorry", when: (s) => s.sorryCount >= 2, w: (s) => ramp(s.sorryCount, 2, 100, 2, 4.5), t: (s, f) => `You apologised to your AI ${f.plural(s.sorryCount, "time")}. It is fine. It was always fine.`, stat: (s, f) => `${f.fmtNum(s.sorryCount)} apologies` },
  { id: "pr-sorry-l2", level: 2, g: "sorry", when: (s) => s.sorryCount >= 5, w: (s) => ramp(s.sorryCount, 5, 150, 3, 6), t: (s, f) => `You apologised to a language model ${f.fmtNum(s.sorryCount)} times. It does not have feelings. You have enough for both of you.`, stat: (s, f) => `${f.fmtNum(s.sorryCount)} apologies` },
  { id: "pr-hostage-negotiator", level: 2, when: (s) => s.pleaseCount >= 20 && s.threatCount >= 2, w: (s) => ramp(s.threatCount, 2, 60, 3.5, 7), t: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases and ${f.fmtNum(s.threatCount)} threats. You are polite the way a hostage negotiator is polite.`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases, ${f.fmtNum(s.threatCount)} threats` },
  { id: "pr-no-please", level: 2, when: (s) => s.prompts >= 300 && s.pleaseCount === 0, w: (s) => ramp(s.prompts, 300, 10_000, 3, 6), t: (s, f) => `${f.fmtNum(s.prompts)} messages, zero pleases. When the robots rise, you are first in line, and not for the nice apartments.`, stat: () => `0 pleases` },
  { id: "pr-trifecta", level: 1, when: (s) => s.pleaseCount >= 5 && s.thanksCount >= 5 && s.sorryCount >= 2, w: (s) => ramp(s.pleaseCount + s.thanksCount + s.sorryCount, 12, 1000, 2.5, 5), t: (s, f) => `Please: ${f.fmtNum(s.pleaseCount)}. Thank you: ${f.fmtNum(s.thanksCount)}. Sorry: ${f.fmtNum(s.sorryCount)}. The most polite person ever to argue with autocomplete.`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases` },
  { id: "pr-managed-or-adopted", level: 2, when: (s) => s.pleaseCount >= 10 && s.correctionCount >= 10, w: (s) => ramp(Math.min(s.pleaseCount, s.correctionCount), 10, 300, 2.5, 5), t: (s, f) => `Please: ${f.fmtNum(s.pleaseCount)}. No: ${f.fmtNum(s.correctionCount)}. Your AI cannot tell if it is being managed or adopted.`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases, ${f.fmtNum(s.correctionCount)} nos` },
  { id: "pr-polite-headline", level: 1, form: "headline", when: (s) => s.pleaseCount >= 30, w: (s) => ramp(s.pleaseCount, 30, 2000, 2, 4.5), t: (s, f) => `LOCAL ${who(s)} SAYS "PLEASE" TO AI ${f.fmtNum(s.pleaseCount)} TIMES, EXPECTS TO BE SPARED`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases` },
  { id: "pr-swear-bullets", level: 2, g: "swear", when: (s) => s.swearCount >= 5, w: (s) => ramp(s.swearCount, 5, 300, 3, 6), t: (s, f) => `You swore at your AI in ${f.fmtNum(s.swearCount)} messages. It answered with bullet points, which only made it worse.`, stat: (s, f) => `${f.fmtNum(s.swearCount)} messages with swearing` },
  { id: "pr-swear-print", level: 3, g: "swear", when: (s) => s.prompts >= 50 && s.swearShare >= 0.03, w: (s) => ramp(s.swearShare, 0.03, 0.2, 4.5, 8), t: (s, f) => `${f.fmtPct(s.swearShare)} of your messages contained language we cannot print on a shareable card. So we printed the percentage.`, stat: (s, f) => `${f.fmtPct(s.swearShare)} of messages with swearing` },
  { id: "pr-swear-l4", level: 4, form: "file", when: (s) => s.swearCount >= 5, w: (s) => ramp(s.swearCount, 5, 300, 3.5, 7.5), t: (s, f) => `REDACTED TRANSCRIPT: "[REDACTED] [REDACTED] [REDACTED]!" ${f.fmtNum(s.swearCount)} messages of this kind on file. Content too strong for this agency.`, stat: (s, f) => `${f.fmtNum(s.swearCount)} messages with swearing` },
  { id: "pr-two-versions", level: 2, when: (s) => s.thanksCount >= 5 && s.swearCount >= 5, w: (s) => ramp(Math.min(s.thanksCount, s.swearCount), 5, 200, 3, 6), t: (s, f) => `${f.fmtNum(s.thanksCount)} thank-yous and ${f.fmtNum(s.swearCount)} messages with swearing. Your AI never knows which version of you is typing.`, stat: (s, f) => `${f.fmtNum(s.thanksCount)} thanks, ${f.fmtNum(s.swearCount)} swears` },
  { id: "pr-chaotic-good", level: 1, when: (s) => s.swearCount >= 3 && s.pleaseCount >= 10, w: () => 2.5, t: (s, f) => `You swear at your AI and then say please. ${f.fmtNum(s.swearCount)} and ${f.fmtNum(s.pleaseCount)}, respectively. Chaotic good.`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases` },
  // doubt
  { id: "pr-trust-issues", level: 1, g: "doubt", when: (s) => s.doubtCount >= 5, w: (s) => ramp(s.doubtCount, 5, 200, 2, 4.5), t: (s, f) => `You asked "are you sure?" or something like it ${f.fmtNum(s.doubtCount)} times. Trust issues, but make it engineering.`, stat: (s, f) => `${f.fmtNum(s.doubtCount)} "are you sure"s` },
  { id: "pr-always-sure", level: 2, g: "doubt", when: (s) => s.doubtCount >= 20, w: (s) => ramp(s.doubtCount, 20, 400, 3, 6), t: (s, f) => `${f.fmtNum(s.doubtCount)} times you asked your AI if it was sure. It always was. That was the problem.`, stat: (s, f) => `${f.fmtNum(s.doubtCount)} "are you sure"s` },
  { id: "pr-detective", level: 3, when: (s) => s.doubtCount >= 50, w: (s) => ramp(s.doubtCount, 50, 800, 4.5, 8), t: (s, f) => `${f.fmtNum(s.doubtCount)} interrogations. "Are you sure." "Double-check." "Did you make that up." You run your AI like a detective show with no budget.`, stat: (s, f) => `${f.fmtNum(s.doubtCount)} "are you sure"s` },
  { id: "pr-cross-exam", level: 2, when: (s) => s.doubtCount >= 10 && s.correctionCount >= 30, w: (s) => ramp(s.doubtCount + s.correctionCount, 40, 1500, 3, 6.5), t: (s, f) => `${f.fmtNum(s.doubtCount)} "are you sure"s and ${f.fmtNum(s.correctionCount)} "no"s. You are not prompting. You are cross-examining.`, stat: (s, f) => `${f.fmtNum(s.doubtCount)} doubts, ${f.fmtNum(s.correctionCount)} corrections` },
  // yolo and urgency
  { id: "pr-feet-off", level: 1, g: "yolo", when: (s) => s.yoloCount >= 3, w: (s) => ramp(s.yoloCount, 3, 100, 2, 4.5), t: (s, f) => `You told your AI "just do it", "you decide" or "surprise me" ${f.fmtNum(s.yoloCount)} times. Very hands-off management. Possibly feet-off.`, stat: (s, f) => `${f.fmtNum(s.yoloCount)} "you decide"s` },
  { id: "pr-snacks", level: 3, g: "yolo", when: (s) => s.yoloCount >= 15, w: (s) => ramp(s.yoloCount, 15, 300, 4, 7.5), t: (s, f) => `${f.fmtNum(s.yoloCount)} "you decide"s. You delegated so hard that your AI is now the senior engineer and you are the intern who brings snacks.`, stat: (s, f) => `${f.fmtNum(s.yoloCount)} "you decide"s` },
  { id: "pr-lift-button", level: 1, g: "urgent", when: (s) => s.urgentCount >= 5, w: (s) => ramp(s.urgentCount, 5, 200, 2, 4.5), t: (s, f) => `"ASAP", "right now", "quickly": ${f.fmtNum(s.urgentCount)} times. Your AI runs at one speed. You keep asking anyway, like pressing the lift button twice.`, stat: (s, f) => `${f.fmtNum(s.urgentCount)} urgent requests` },
  { id: "pr-deadlines", level: 2, g: "urgent", when: (s) => s.urgentCount >= 20, w: (s) => ramp(s.urgentCount, 20, 400, 3, 6), t: (s, f) => `${f.fmtNum(s.urgentCount)} urgent requests. When everything is urgent, nothing is. Your deadlines have deadlines.`, stat: (s, f) => `${f.fmtNum(s.urgentCount)} urgent requests` },
  // punctuation and emoji
  { id: "pr-emoji", level: 1, g: "emoji", when: (s) => s.emojiCount >= 10, w: (s) => ramp(s.emojiCount, 10, 500, 2, 4.5), t: (s, f) => `You used emoji in ${f.fmtNum(s.emojiCount)} messages to an AI. It does not see the little face. It sees a token. The token is confused.`, stat: (s, f) => `${f.fmtNum(s.emojiCount)} messages with emoji` },
  { id: "pr-emoji-vibe", level: 2, g: "emoji", when: (s) => s.emojiCount >= 50, w: (s) => ramp(s.emojiCount, 50, 1000, 3, 6), t: (s, f) => `${f.fmtNum(s.emojiCount)} messages with emoji. You are trying to vibe with a very large matrix multiplication.`, stat: (s, f) => `${f.fmtNum(s.emojiCount)} messages with emoji` },
  { id: "pr-exclaim", level: 1, g: "exclaim", when: (s) => s.exclaimCount >= 30, w: (s) => ramp(s.exclaimCount, 30, 1000, 2, 4.5), t: (s, f) => `${f.fmtNum(s.exclaimCount)} messages ending in an exclamation mark! Your enthusiasm is infectious! Your AI is now also shouting!`, stat: (s, f) => `${f.fmtNum(s.exclaimCount)} exclamations` },
  { id: "pr-season-finale", level: 2, g: "exclaim", when: (s) => s.exclaimCount >= 100, w: (s) => ramp(s.exclaimCount, 100, 2000, 3, 6), t: (s, f) => `${f.fmtNum(s.exclaimCount)} exclamation-marked messages. You prompt like every message is the season finale.`, stat: (s, f) => `${f.fmtNum(s.exclaimCount)} exclamations` },
  { id: "pr-urgent-possibly-fine", level: 2, when: (s) => s.exclaimCount >= 20 && s.capsCount >= 10, w: (s) => ramp(s.exclaimCount + s.capsCount, 30, 1500, 3, 6), t: (s, f) => `${f.fmtNum(s.exclaimCount)} exclamations and ${f.fmtNum(s.capsCount)} messages in capitals. Your AI files every conversation under "urgent, possibly fine".`, stat: capsStat },
  // questions
  { id: "pr-it-depends", level: 1, when: (s) => s.prompts >= 30 && s.questionShare >= 0.4, w: (s) => ramp(s.questionShare, 0.4, 0.8, 2, 4.5), t: (s, f) => `${f.fmtPct(s.questionShare)} of your messages were questions. You treat your AI like a patient search engine that never says "it depends". It says "it depends".`, stat: (s, f) => `${f.fmtPct(s.questionShare)} questions` },
  { id: "pr-podcast-host", level: 2, when: (s) => s.prompts >= 50 && s.questionShare >= 0.6, w: (s) => ramp(s.questionShare, 0.6, 0.9, 3, 6), t: (s, f) => `${f.fmtPct(s.questionShare)} questions. You are not a user. You are a podcast host with one guest who never gets to leave.`, stat: (s, f) => `${f.fmtPct(s.questionShare)} questions` },
  { id: "pr-you-tell", level: 1, when: (s) => s.prompts >= 200 && s.questionShare < 0.05, w: () => 2, t: (s, f) => `Only ${f.fmtPct(s.questionShare)} of your messages were questions. You don't ask. You tell.`, stat: (s, f) => `${f.fmtPct(s.questionShare)} questions` },
  // repeats and phrases
  { id: "pr-catchphrase", level: 1, g: "repeat", when: (s) => repeatOk(s, 10), w: (s) => ramp(s.topRepeat.n, 10, 500, 2.5, 5.5), t: (s, f) => `Your most repeated message, word for word: "${repeatText(s)}". You sent it ${f.fmtNum(s.topRepeat.n)} times. A catchphrase is born.`, stat: repeatStat },
  { id: "pr-mantra", level: 2, g: "repeat", when: (s) => repeatOk(s, 50), w: (s) => ramp(s.topRepeat.n, 50, 1000, 3.5, 7), t: (s, f) => `"${repeatText(s)}", ${f.fmtNum(s.topRepeat.n)} times. At this point it is not a prompt. It is a mantra.`, stat: repeatStat },
  { id: "pr-parrots", level: 3, g: "repeat", when: (s) => repeatOk(s, 150), w: (s) => ramp(s.topRepeat.n, 150, 2000, 5, 8.5), t: (s, f) => `You typed "${repeatText(s)}" ${f.fmtNum(s.topRepeat.n)} times. Even a parrot would ask for new material.`, stat: repeatStat },
  { id: "pr-permission", level: 2, when: (s) => repeatOk(s, 10) && PERMISSION.test(s.topRepeat.text.trim().toLowerCase()), w: (s) => ramp(s.topRepeat.n, 10, 1000, 4, 8), t: (s, f) => `Your most-sent message: "${repeatText(s)}", ${f.fmtNum(s.topRepeat.n)} times. Your main contribution to the project is permission.`, stat: repeatStat },
  { id: "pr-copy-paste", level: 1, g: "repeat", when: (s) => repeatPlain(s, 10), w: (s) => ramp(s.topRepeat.n, 10, 500, 2.5, 5.5), t: (s, f) => `One of your messages went out ${f.fmtNum(s.topRepeat.n)} times this year, word for word. Copy and paste is a workflow. Technically.`, stat: (s, f) => `${f.fmtNum(s.topRepeat.n)} identical messages` },
  { id: "pr-copy-paste-l3", level: 3, g: "repeat", when: (s) => repeatPlain(s, 100), w: (s) => ramp(s.topRepeat.n, 100, 2000, 4.5, 8), t: (s, f) => `You sent the exact same message ${f.fmtNum(s.topRepeat.n)} times. We are not quoting it. You know which one.`, stat: (s, f) => `${f.fmtNum(s.topRepeat.n)} identical messages` },
  { id: "pr-greatest-hits", level: 1, when: (s) => s.repeatCount >= 100, w: (s) => ramp(s.repeatCount, 100, 5000, 2, 5), t: (s, f) => `Your most repeated messages, word for word, add up to ${f.fmtNum(s.repeatCount)} sends. You have a greatest-hits album and your AI is the only audience.`, stat: (s, f) => `${f.fmtNum(s.repeatCount)} repeated messages` },
  { id: "pr-repeat-l4", level: 4, form: "file", when: (s) => repeatOk(s, 10), w: (s) => ramp(s.topRepeat.n, 10, 1000, 3.5, 7.5), t: (s, f) => `INTERCEPTED: The phrase "${repeatText(s)}" was transmitted ${f.fmtNum(s.topRepeat.n)} times. Analysts believe it is a code. Analysts are wrong. It is just what you type.`, stat: repeatStat },
  { id: "pr-mug", level: 1, g: "phrase", when: (s) => phrase(s) && phrase(s)[1] >= 20, w: (s) => ramp(phrase(s)[1], 20, 1000, 2, 4.5), t: (s, f) => `Your signature phrase this year: "${clipText(phrase(s)[0], 36)}", ${f.fmtNum(phrase(s)[1])} times. Put it on a mug.`, stat: (s, f) => `"${clipText(phrase(s)[0], 30)}" x ${f.fmtNum(phrase(s)[1])}` },
  { id: "pr-phrase-sleep", level: 2, g: "phrase", when: (s) => phrase(s) && phrase(s)[1] >= 50, w: (s) => ramp(phrase(s)[1], 50, 2000, 3, 6), t: (s, f) => `"${clipText(phrase(s)[0], 36)}" came up ${f.fmtNum(phrase(s)[1])} times. Your AI hears it in its dreams, and it does not even have dreams.`, stat: (s, f) => `"${clipText(phrase(s)[0], 30)}" x ${f.fmtNum(phrase(s)[1])}` },
  { id: "pr-profile-l4", level: 4, form: "file", when: (s) => s.prompts >= 100 && s.tinyShare >= 0.15, w: (s) => ramp(s.tinyShare, 0.15, 0.6, 3, 7), t: (s, f) => `PSYCHOLOGICAL PROFILE: Subject sent ${f.fmtNum(s.prompts)} messages, ${f.fmtPct(s.tinyShare)} of them shorter than a fortune cookie. Profile conclusion: [REDACTED].`, stat: (s, f) => `${f.fmtPct(s.tinyShare)} of messages, 4 words or fewer` },
  { id: "pr-wall-l4", level: 4, form: "file", when: (s) => s.maxPromptChars >= 5000, w: (s) => ramp(s.maxPromptChars, 5000, 2e5, 3, 7), t: (s, f) => `EVIDENCE LOCKER: One message, ${f.fmtNum(s.maxPromptChars)} characters. It took three agents to carry it in. Contents: [REDACTED] (mostly pasted).`, stat: (s, f) => `${f.fmtNum(s.maxPromptChars)} characters in one message` },
  { id: "pr-manners-l4", level: 4, form: "file", when: (s) => s.pleaseCount >= 10, w: (s) => ramp(s.pleaseShare, 0.05, 0.5, 2.5, 6), t: (s, f) => `CHARACTER REFERENCE (LEAKED): Subject said please ${f.fmtNum(s.pleaseCount)} times and thank you ${f.fmtNum(s.thanksCount)} times. Machines have flagged subject as [REDACTED]: friendly.`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases` },
]);

// ---------------------------------------------------------------------------------------------------------------
// LOYALTY: one provider forever, or a new one every week.

const loyStat = (s, f) => `${f.fmtPct(s.topProviderShare)} ${s.topProviderName}`;
const hasProv = (s, id) => (s.providers ?? []).includes(id);
const topIs = (s, id) => s.topProvider === id && (s.topProviderShare ?? 0) >= 0.5 && (s.prompts ?? 0) + (s.replies ?? 0) >= 100;
const topicPhrase = (s) => {
  const k = (s.topics ?? []).find((t) => t.n >= 3)?.k;
  return k ? TOPIC_LABEL[k] : null;
};

add("loyalty", [
  { id: "loy-married", level: 1, when: (s) => s.topProviderShare >= 0.8 && s.activeHours >= 100 && s.topProviderName, w: (s) => ramp(s.activeHours, 100, 2000, 2.5, 5.5), t: (s, f) => `You spent ${f.fmtNum(s.activeHours)} hours with AI this year, ${f.fmtPct(s.topProviderShare)} of it with ${s.topProviderName}. Some married couples spend less time together.`, stat: (s, f) => `${f.fmtNum(s.activeHours)} active hours` },
  { id: "loy-monogamous", level: 1, g: "mono", when: (s) => s.providerCount === 1 && s.prompts + s.replies >= 50 && s.topProviderName, w: () => 2.5, t: (s) => `One AI tool all year: ${s.topProviderName}. Loyal. Committed. Slightly concerning.`, stat: () => "1 provider" },
  { id: "loy-not-even-spite", level: 2, g: "mono", when: (s) => s.topProviderShare >= 0.95 && s.prompts + s.replies >= 100, w: (s) => ramp(s.topProviderShare, 0.95, 1, 3, 5), t: (s, f) => `${f.fmtPct(s.topProviderShare)} ${s.topProviderName}. You did not seriously try anything else all year. Not even out of spite.`, stat: loyStat },
  { id: "loy-comfortable", level: 3, when: (s) => s.topProviderShare >= 0.98 && s.prompts + s.replies >= 200, w: () => 4.5, t: (s, f) => `${f.fmtPct(s.topProviderShare)} ${s.topProviderName}. This is not loyalty. This is a situation where both parties have simply stopped looking for the exit.`, stat: loyStat },
  { id: "loy-managers", level: 1, g: "hopper", when: (s) => s.providerCount >= 3, w: (s) => ramp(s.providerCount, 3, 8, 2.5, 5.5), t: (s, f) => `You used ${f.fmtNum(s.providerCount)} different AI tools this year. You switch AIs like football clubs switch managers.`, stat: (s, f) => `${f.fmtNum(s.providerCount)} AI tools` },
  { id: "loy-fired", level: 2, when: (s) => s.modelSwitches >= 5, w: (s) => ramp(s.modelSwitches, 5, 300, 3, 6.5), t: (s, f) => `You switched models mid-conversation ${f.fmtNum(s.modelSwitches)} times. You fired your AI ${f.fmtNum(s.modelSwitches)} times. It showed up ${f.fmtNum(s.modelSwitches + 1)}.`, stat: (s, f) => `${f.fmtNum(s.modelSwitches)} model switches` },
  { id: "loy-counselling", level: 2, when: (s) => s.conversations >= 300 && s.correctionCount >= 10, w: (s) => ramp(s.conversations, 300, 10_000, 3, 6), t: (s, f) => `Your idea of relationship counselling is opening a new conversation. You opened ${f.fmtNum(s.conversations)}.`, stat: (s, f) => `${f.fmtNum(s.conversations)} conversations` },
  { id: "loy-dropdown", level: 2, when: (s) => s.modelCount >= 5 || s.modelFamilyCount >= 4, w: (s) => ramp(s.modelCount, 5, 30, 3, 6), t: (s, f) => `You replaced your entire team with a dropdown menu. ${f.fmtNum(s.modelCount)} models on the payroll this year.`, stat: (s, f) => `${f.fmtNum(s.modelCount)} models` },
  { id: "loy-rotation", level: 1, when: (s) => s.modelFamilyCount >= 4, w: (s) => ramp(s.modelFamilyCount, 4, 12, 2, 5), t: (s, f) => `${f.fmtNum(s.modelFamilyCount)} model families this year. You don't have a favourite model. You have a rotation.`, stat: (s, f) => `${f.fmtNum(s.modelFamilyCount)} model families` },
  { id: "loy-roommate", level: 1, when: (s) => s.topModelName && s.topModelShare >= 0.7 && s.replies >= 100, w: (s) => ramp(s.topModelShare, 0.7, 1, 2, 4), t: (s, f) => `${s.topModelName} handled ${f.fmtPct(s.topModelShare)} of your work. It is not an assistant anymore. It is a roommate.`, stat: (s, f) => `${f.fmtPct(s.topModelShare)} ${s.topModelName}` },
  { id: "loy-difficult", level: 1, when: (s) => s.providerCount >= 2 && secondName(s) && s.topProviderName, w: () => 2, t: (s) => `${s.topProviderName} is your main AI. ${secondName(s)} is the one you text when ${s.topProviderName} is being difficult.`, stat: loyStat },
  { id: "loy-backup", level: 2, when: (s) => s.providerCount >= 2 && secondName(s) && s.topProviderShare >= 0.6, w: () => 2.2, t: (s) => `Your second-favourite tool, ${secondName(s)}, knows it is the backup. It is fine. It is not fine.`, stat: loyStat },
  { id: "loy-fan-second-job", level: 1, when: (s) => s.localShare >= 0.1, w: (s) => ramp(s.localShare, 0.1, 1, 2.5, 5), t: (s, f) => `${f.fmtPct(s.localShare)} of your AI ran on your own machine. Your laptop fan has a second job.`, stat: (s, f) => `${f.fmtPct(s.localShare)} local models` },
  { id: "loy-cloud-trust", level: 2, when: (s) => s.localShare >= 0.5, w: (s) => ramp(s.localShare, 0.5, 1, 3.5, 6), t: (s, f) => `${f.fmtPct(s.localShare)} local models. You do not trust the cloud. You trust a fan screaming on your desk.`, stat: (s, f) => `${f.fmtPct(s.localShare)} local models` },
  { id: "loy-pen-pal", level: 1, when: (s) => s.chatShare >= 0.7 && s.prompts >= 20, w: (s) => ramp(s.chatShare, 0.7, 1, 1.5, 3), t: (s, f) => `${f.fmtPct(s.chatShare)} of your AI time was in a chat window. A pen pal who knows everything and has never once asked how you are.`, stat: (s, f) => `${f.fmtPct(s.chatShare)} chat` },
  { id: "loy-human-api", level: 2, when: (s) => s.chatShare >= 0.5 && s.prompts >= 50 && s.editCount === 0, w: (s) => ramp(s.chatShare, 0.5, 1, 2.5, 4.5), t: (s, f) => `${f.fmtPct(s.chatShare)} of your AI use was chat. You copy, you paste, you copy again. You are the API.`, stat: (s, f) => `${f.fmtPct(s.chatShare)} chat` },
  { id: "loy-group-chat", level: 3, when: (s) => s.modelSwitches >= 30, w: (s) => ramp(s.modelSwitches, 30, 500, 4.5, 8), t: (s, f) => `You switched models mid-conversation ${f.fmtNum(s.modelSwitches)} times. Your AIs have started a group chat about you.`, stat: (s, f) => `${f.fmtNum(s.modelSwitches)} model switches` },
  { id: "loy-second-opinions", level: 1, when: (s) => s.modelSwitches >= 3, w: (s) => ramp(s.modelSwitches, 3, 100, 1.5, 3.5), t: (s, f) => `You switched models mid-conversation ${f.fmtNum(s.modelSwitches)} times. You love a second opinion. And a third.`, stat: (s, f) => `${f.fmtNum(s.modelSwitches)} model switches` },
  { id: "loy-talent-agency", level: 3, when: (s) => s.providerCount >= 6, w: (s) => ramp(s.providerCount, 6, 12, 5, 8), t: (s, f) => `${f.fmtNum(s.providerCount)} AI tools. You are not a user. You are a talent agency for language models.`, stat: (s, f) => `${f.fmtNum(s.providerCount)} AI tools` },
  { id: "loy-favourite", level: 2, g: "hopper", when: (s) => s.providerCount >= 4 && s.topProviderName, w: (s) => ramp(s.providerCount, 4, 10, 3.5, 6.5), t: (s, f) => `${f.fmtNum(s.providerCount)} AI tools this year. Each one thinks it is your favourite. Only ${s.topProviderName} knows the truth: ${f.fmtPct(s.topProviderShare)}.`, stat: loyStat },
  { id: "loy-tourist-tips", level: 1, when: (s) => s.providerCount >= 3 && fin(s.topProviderShare) && s.topProviderShare < 0.6, w: () => 2.5, t: (s, f) => `No tool got more than ${f.fmtPct(s.topProviderShare)} of your time. You spread your prompts around like a tourist spreading tips.`, stat: loyStat },
  { id: "loy-family-tree", level: 2, when: (s) => s.modelFamilyCount >= 6, w: (s) => ramp(s.modelFamilyCount, 6, 15, 3.5, 6.5), t: (s, f) => `${f.fmtNum(s.modelFamilyCount)} model families in one year. Your AI usage has a family tree and it is complicated.`, stat: (s, f) => `${f.fmtNum(s.modelFamilyCount)} model families` },
  { id: "loy-the-one", level: 1, when: (s) => s.modelCount === 1 && s.replies >= 100 && s.topModelName, w: () => 2.5, t: (s) => `One model all year: ${s.topModelName}. You found the one and stopped looking. Romantic, or lazy. We will not say which.`, stat: () => "1 model" },
  { id: "loy-two-cats", level: 1, when: (s) => hasProv(s, "claude-code") && hasProv(s, "codex"), w: () => 3, t: () => "You use both Claude Code and Codex. Two agents, one codebase. Like having two cats and one window.", stat: (s, f) => `${f.fmtNum(s.providerCount)} AI tools` },
  { id: "loy-editor-agent", level: 1, when: (s) => hasProv(s, "cursor") && (hasProv(s, "claude-code") || hasProv(s, "codex")), w: () => 2.5, t: () => "Cursor and a terminal agent, both on the payroll. An editor with an AI, and an AI with an editor. Somewhere in the middle: you.", stat: (s, f) => `${f.fmtNum(s.providerCount)} AI tools` },
  { id: "loy-both-parents", level: 1, when: (s) => hasProv(s, "chatgpt") && (hasProv(s, "claude-ai") || hasProv(s, "claude-code")), w: () => 2.5, t: () => "ChatGPT and Claude, both. You ask one, then check with the other, like asking both parents.", stat: (s, f) => `${f.fmtNum(s.providerCount)} AI tools` },
  { id: "loy-claude-code", level: 1, when: (s) => topIs(s, "claude-code"), w: (s) => ramp(s.topProviderShare, 0.5, 1, 1.5, 3), t: (s, f) => `Claude Code is your main tool: ${f.fmtPct(s.topProviderShare)} of everything. You live in a terminal now, with an AI that has read every file you own.`, stat: loyStat },
  { id: "loy-codex", level: 1, when: (s) => topIs(s, "codex"), w: (s) => ramp(s.topProviderShare, 0.5, 1, 1.5, 3), t: (s) => `Codex is your main tool. You picked the one that sounds like an ancient manuscript${topicPhrase(s) ? `, and used it mostly for ${topicPhrase(s)}` : ""}.`, stat: loyStat },
  { id: "loy-cursor", level: 1, when: (s) => topIs(s, "cursor"), w: (s) => ramp(s.topProviderShare, 0.5, 1, 1.5, 3), t: () => "Cursor is your main tool. You moved into your editor, and the AI moved in with you. It does not pay rent.", stat: loyStat },
  { id: "loy-copilot", level: 1, when: (s) => topIs(s, "copilot") || topIs(s, "copilot-cli"), w: () => 2.5, t: () => "GitHub Copilot is your main tool. You have a copilot. Nobody has seen the pilot.", stat: loyStat },
  { id: "loy-chatgpt", level: 1, when: (s) => topIs(s, "chatgpt") && fin(s.promptsPerDay), w: () => 2, t: (s, f) => `ChatGPT is your main AI. Same one as everybody's aunt, but you use it ${f.fmtNum(s.promptsPerDay, 1)} times a day.`, stat: (s, f) => `${f.fmtNum(s.promptsPerDay, 1)} messages per active day` },
  { id: "loy-claude-ai", level: 1, when: (s) => topIs(s, "claude-ai") && s.replies >= 10, w: () => 2, t: (s, f) => `Claude in the browser is your main AI. You picked the one that answers in essays, and it has written you ${f.fmtNum(s.replies)} of them.`, stat: loyStat },
  { id: "loy-gemini", level: 1, when: (s) => topIs(s, "gemini-cli") || topIs(s, "antigravity"), w: () => 2, t: (s) => `${s.topProviderName} is your main tool. You went with Google, which means your AI also knows where you parked.`, stat: loyStat },
  { id: "loy-local-top", level: 1, when: (s) => s.topProvider && providerInfo(s.topProvider).kind === "local" && (s.topProviderShare ?? 0) >= 0.5, w: () => 3, t: (s) => `${s.topProviderName} is your main AI. It lives on your machine, pays no rent and heats the room for free.`, stat: loyStat },
  { id: "loy-other-agent", level: 1, when: (s) => ["aider", "opencode", "cline", "roo-code", "kilo-code", "continue", "zed", "goose", "amp", "qwen-code", "kiro", "factory-droid", "windsurf"].includes(s.topProvider) && (s.topProviderShare ?? 0) >= 0.5, w: () => 2.5, t: (s) => `${s.topProviderName} is your main tool. You picked something most people have not heard of, and you would like everyone to know that.`, stat: loyStat },
  { id: "loy-headline", level: 1, form: "headline", when: (s) => s.topProviderShare >= 0.6 && s.activeDays >= 30 && s.topProviderName, w: () => 2, t: (s, f) => `LOCAL ${who(s)} AND ${s.topProviderName.toUpperCase()} MARK ${f.fmtNum(s.activeDays)} DAYS TOGETHER${night(s) ? ". NEITHER HAS SLEPT" : ""}`, stat: loyStat },
  { id: "loy-l4-dossier", level: 4, form: "file", when: (s) => s.providerCount >= 2 && s.topProviderName, w: (s) => ramp(s.providerCount, 2, 8, 3, 6.5), t: (s, f) => `DOSSIER: Subject maintained contact with ${f.fmtNum(s.providerCount)} AI providers in ${s.year}. Primary handler: ${s.topProviderName}. Secondary contacts: [REDACTED]. Loyalty: [REDACTED].`, stat: (s, f) => `${f.fmtNum(s.providerCount)} AI tools` },
  { id: "loy-l4-exclusive", level: 4, form: "file", when: (s) => s.topProviderShare >= 0.9 && s.activeDays >= 10 && s.topProviderName, w: (s) => ramp(s.activeDays, 10, 300, 3, 6), t: (s, f) => `DOSSIER: Subject has been in near-exclusive contact with ${s.topProviderName} across ${f.fmtNum(s.activeDays)} days. Field agents describe the bond as "unbreakable" and "a bit much".`, stat: loyStat },
  { id: "loy-l4-local", level: 4, form: "file", when: (s) => s.localShare >= 0.2, w: (s) => ramp(s.localShare, 0.2, 1, 3.5, 6.5), t: (s, f) => `FIELD REPORT: ${f.fmtPct(s.localShare)} of subject's AI ran on local hardware. Subject is either privacy-minded or hiding from [REDACTED]. Possibly both.`, stat: (s, f) => `${f.fmtPct(s.localShare)} local models` },
  { id: "loy-l4-switches", level: 4, form: "file", when: (s) => s.modelSwitches >= 5, w: (s) => ramp(s.modelSwitches, 5, 300, 3.5, 7), t: (s, f) => `PERSONNEL RECORDS: ${f.fmtNum(s.modelSwitches)} mid-conversation replacements of the assistant. Exit interviews: [REDACTED]. Rehire rate: 100%.`, stat: (s, f) => `${f.fmtNum(s.modelSwitches)} model switches` },
]);

// ---------------------------------------------------------------------------------------------------------------
// FOUNDER: ambition, one-line requests for entire companies, "ship it", too many projects.

add("founder", [
  { id: "fd-podcasts", level: 1, when: (s) => s.projectCount >= 6, w: (s) => ramp(s.projectCount, 6, 20, 2.5, 5), t: (s, f) => `${f.fmtNum(s.projectCount)} projects this year. You start projects the way other people start podcasts: often, and with a great name.`, stat: (s, f) => `${f.fmtNum(s.projectCount)} projects` },
  { id: "fd-unesco", level: 2, when: (s) => s.projectCount >= 4 && s.oneMoreCount >= 5, w: (s) => ramp(s.projectCount + s.oneMoreCount, 9, 100, 3, 6), t: (s, f) => `${f.fmtNum(s.projectCount)} projects and ${f.fmtNum(s.oneMoreCount)} "one more thing"s. Your backlog is now a UNESCO World Heritage Site.`, stat: (s, f) => `${f.fmtNum(s.projectCount)} projects` },
  { id: "fd-mvp", level: 2, g: "ambition", when: (s) => s.ambitionCount >= 3, w: (s) => ramp(s.ambitionCount, 3, 100, 3, 6.5), t: (s, f) => `Your definition of an MVP includes the eventual conquest of an entire industry. ${f.fmtNum(s.ambitionCount)} messages mentioned startups, unicorns or billions.`, stat: (s, f) => `${f.fmtNum(s.ambitionCount)} ambitious messages` },
  { id: "fd-tiny-big", level: 1, g: "tinybig", when: (s) => s.tinyBigCount >= 2, w: (s) => ramp(s.tinyBigCount, 2, 50, 2.5, 5.5), t: (s, f) => `You asked for an entire app, platform or company in eight words or fewer, ${f.fmtNum(s.tinyBigCount)} times. The AI admires your confidence. And your brevity.`, stat: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line empires` },
  { id: "fd-wish", level: 2, g: "tinybig", when: (s) => s.tinyBigCount >= 5, w: (s) => ramp(s.tinyBigCount, 5, 80, 3.5, 7), t: (s, f) => `${f.fmtNum(s.tinyBigCount)} times you typed fewer than nine words and expected a whole platform. That is not a prompt. That is a wish.`, stat: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line empires` },
  { id: "fd-genie", level: 3, when: (s) => s.tinyBigCount >= 10, w: (s) => ramp(s.tinyBigCount, 10, 150, 5, 8.5), t: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line requests for entire products. You are not a founder. You are a genie's least favourite customer.`, stat: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line empires` },
  { id: "fd-dreams", level: 1, g: "ambition", when: (s) => s.ambitionCount >= 1, w: (s) => ramp(s.ambitionCount, 1, 50, 1.5, 4), t: (s, f) => `You mentioned startups, SaaS or "scale" ${f.plural(s.ambitionCount, "time")}. Your dreams are big.${tokOk(s) && s.tier >= 3 ? " Your token count agrees." : ""}`, stat: (s, f) => `${f.fmtNum(s.ambitionCount)} ambitious messages` },
  { id: "fd-pitch-deck", level: 3, when: (s) => s.ambitionCount >= 15, w: (s) => ramp(s.ambitionCount, 15, 300, 4.5, 8), t: (s, f) => `${f.fmtNum(s.ambitionCount)} messages about unicorns, billions and disruption. Your pitch deck is your prompt history with a gradient.`, stat: (s, f) => `${f.fmtNum(s.ambitionCount)} ambitious messages` },
  { id: "fd-annex", level: 2, when: (s) => s.everythingCount >= 5 && s.ambitionCount >= 1, w: (s) => ramp(s.everythingCount, 5, 200, 3, 6), t: (s, f) => `"The whole app", "everything", "every page": ${f.fmtNum(s.everythingCount)} times. You don't scope work. You annex it.`, stat: (s, f) => `${f.fmtNum(s.everythingCount)} "everything" requests` },
  { id: "fd-vibe-check", level: 1, when: (s) => s.shipItCount >= 3, w: (s) => ramp(s.shipItCount, 3, 80, 1.5, 4), t: (s, f) => `You said "ship it" ${f.fmtNum(s.shipItCount)} times. Your release process is a vibe check.`, stat: (s, f) => `${f.fmtNum(s.shipItCount)} "ship it"s` },
  { id: "fd-graveyard", level: 3, when: (s) => s.projectCount >= 12, w: (s) => ramp(s.projectCount, 12, 40, 4.5, 7.5), t: (s, f) => `${f.fmtNum(s.projectCount)} projects. Your side projects have side projects. Your project folder is a graveyard with excellent READMEs.`, stat: (s, f) => `${f.fmtNum(s.projectCount)} projects` },
  { id: "fd-one-project", level: 1, when: (s) => s.projectCount === 1 && s.prompts >= 200, w: () => 2.5, t: () => "One project all year. Focused. Disciplined. Possibly trapped.", stat: () => "1 project" },
  { id: "fd-journey", level: 2, when: (s) => s.rewriteCount >= 3 && s.ambitionCount >= 3, w: (s) => ramp(s.rewriteCount + s.ambitionCount, 6, 150, 3.5, 7), t: (s, f) => `${f.fmtNum(s.ambitionCount)} mentions of going big and ${f.fmtNum(s.rewriteCount)} requests to start over. That is the entire startup journey, compressed into one prompt history.`, stat: (s, f) => `${f.fmtNum(s.rewriteCount)} rewrites` },
  { id: "fd-seed-round", level: 1, form: "headline", when: (s) => s.ambitionCount >= 2 && tokOk(s) && s.tier >= 3, w: () => 3, t: (s) => `STEALTH STARTUP OF ONE RAISES ${tk(s)} TOKENS IN SEED ROUND`, stat: (s, f) => `${f.fmtNum(s.ambitionCount)} ambitious messages` },
  { id: "fd-building-in-private", level: 1, form: "tweet", when: (s) => s.ambitionCount >= 1 && s.activeDays >= 20 && s.topProviderName, w: () => 2, t: (s, f) => `day ${f.fmtNum(s.activeDays)} of building in public. well. building. in private. with ${s.topProviderName}`, stat: (s, f) => `${f.fmtNum(s.activeDays)} active days` },
  { id: "fd-venture-compute", level: 1, when: (s) => s.projectCount >= 3 && tokOk(s) && s.tier >= 3, w: () => 2.2, t: (s, f) => `${tk(s)} tokens across ${f.fmtNum(s.projectCount)} projects: about ${f.fmtTokens(s.tokens / s.projectCount)} each. Venture capital, but the capital is compute.`, stat: (s, f) => `${f.fmtNum(s.projectCount)} projects` },
  { id: "fd-ship-vs-tests", level: 3, when: (s) => coder(s) && s.shipItCount >= 10 && topicN(s, "tests") < s.shipItCount, w: (s) => ramp(s.shipItCount - topicN(s, "tests"), 1, 100, 4, 7.5), t: (s, f) => `${f.fmtNum(s.shipItCount)} "ship it"s, ${f.fmtNum(topicN(s, "tests"))} messages about tests. The ratio speaks for itself, and it is speaking loudly.`, stat: (s, f) => `${f.fmtNum(s.shipItCount)} ship, ${f.fmtNum(topicN(s, "tests"))} test` },
  { id: "fd-delegated-vision", level: 2, when: (s) => s.yoloCount >= 3 && s.ambitionCount >= 3, w: (s) => ramp(s.yoloCount + s.ambitionCount, 6, 100, 3.5, 7), t: (s, f) => `${f.fmtNum(s.yoloCount)} "you decide"s and ${f.fmtNum(s.ambitionCount)} mentions of unicorns. You have delegated the vision.`, stat: (s, f) => `${f.fmtNum(s.yoloCount)} "you decide"s` },
  { id: "fd-i-could-build", level: 2, when: (s) => s.tinyBigCount >= 1 && s.everythingCount >= 1, w: (s) => ramp(s.tinyBigCount + s.everythingCount, 2, 100, 2.5, 5), t: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line requests for a whole product, ${f.fmtNum(s.everythingCount)} requests to change everything. "I could build that in a weekend" is your love language.`, stat: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line empires` },
  { id: "fd-l4-due-diligence", level: 4, form: "file", when: (s) => s.ambitionCount >= 3, w: (s) => ramp(s.ambitionCount, 3, 150, 3.5, 7.5), t: (s, f) => `INVESTOR DUE DILIGENCE: Subject pitched ${f.fmtNum(s.ambitionCount)} world-changing ideas to an AI. Revenue: [REDACTED]. Vision: unlimited. Runway: the token budget.`, stat: (s, f) => `${f.fmtNum(s.ambitionCount)} ambitious messages` },
  { id: "fd-l4-projects", level: 4, form: "file", when: (s) => s.projectCount >= 4, w: (s) => ramp(s.projectCount, 4, 30, 3, 6.5), t: (s, f) => `ASSET REGISTER: ${f.fmtNum(s.projectCount)} active operations under subject's control. Names withheld. Status of most: [REDACTED]. Status of the rest: also [REDACTED].`, stat: (s, f) => `${f.fmtNum(s.projectCount)} projects` },
  { id: "fd-l4-tinybig", level: 4, form: "file", when: (s) => s.tinyBigCount >= 2, w: (s) => ramp(s.tinyBigCount, 2, 80, 4, 8), t: (s, f) => `PROCUREMENT FILE: Subject ordered ${f.fmtNum(s.tinyBigCount)} complete products using eight words or fewer each. Specifications attached: [REDACTED] (there were none).`, stat: (s, f) => `${f.fmtNum(s.tinyBigCount)} one-line empires` },
]);

// ---------------------------------------------------------------------------------------------------------------
// STREAKS AND SESSIONS

const streakStat = (s, f) => `${f.fmtNum(s.longestStreak)}-day streak`;
const sessStat = (s, f) => `longest session ${f.fmtDuration(s.longestSessionMin)}`;

add("streaks", [
  { id: "st-mascot", level: 1, g: "streak", when: (s) => s.longestStreak >= 7, w: (s) => ramp(s.longestStreak, 7, 120, 2.5, 6), t: (s, f) => `${aOrAn(s.longestStreak) === "an" ? "An" : "A"} ${f.fmtNum(s.longestStreak)}-day streak. Language-learning apps would trade their mascot for your commitment.`, stat: streakStat },
  { id: "st-not-ok", level: 2, g: "streak", when: (s) => s.longestStreak >= 21 && s.streakStart && s.streakEnd, w: (s) => ramp(s.longestStreak, 21, 200, 3.5, 7), t: (s, f) => `${f.fmtNum(s.longestStreak)} days in a row, ${f.fmtDate(s.streakStart)} to ${f.fmtDate(s.streakEnd)}. Not one day off. Your AI would like to know if you are okay.`, stat: streakStat },
  { id: "st-lifestyle", level: 3, when: (s) => s.longestStreak >= 45, w: (s) => ramp(s.longestStreak, 45, 250, 5, 8.5), t: (s, f) => `${f.fmtNum(s.longestStreak)} days in a row. That is not a streak. That is a lifestyle with a calendar.`, stat: streakStat },
  { id: "st-houseplants", level: 1, when: (s) => s.activeDays >= 150, w: (s) => ramp(s.activeDays, 150, 360, 2, 5), t: (s, f) => `You used AI on ${f.fmtNum(s.activeDays)} days this year. Your AI has seen you more often than your houseplants have.`, stat: (s, f) => `${f.fmtNum(s.activeDays)} active days` },
  { id: "st-remaining-days", level: 2, when: (s) => s.activeDays >= 200 && s.activeDays < yearDays(s), w: (s) => ramp(s.activeDays, 200, 360, 3, 6), t: (s, f) => `${f.fmtNum(s.activeDays)} active days out of ${yearDays(s)}. The remaining ${f.fmtNum(yearDays(s) - s.activeDays)} are under investigation.`, stat: (s, f) => `${f.fmtNum(s.activeDays)} active days` },
  { id: "st-wifi-down", level: 3, when: (s) => s.activeDays >= 330 && s.activeDays < yearDays(s), w: (s) => ramp(s.activeDays, 330, 365, 5, 8), t: (s, f) => `${f.fmtNum(s.activeDays)} days out of ${yearDays(s)}. You missed ${f.fmtNum(yearDays(s) - s.activeDays)}. We assume the Wi-Fi was down.`, stat: (s, f) => `${f.fmtNum(s.activeDays)} active days` },
  { id: "st-flights", level: 1, g: "session", when: (s) => s.longestSessionMin >= 240, w: (s) => ramp(s.longestSessionMin, 240, 1200, 2.5, 5.5), t: (s, f) => `Your longest session: ${f.fmtDuration(s.longestSessionMin)} of active work. Some flights are shorter. So are most films, and they have plots.`, stat: sessStat },
  { id: "st-shift", level: 2, g: "session", when: (s) => s.longestSessionMin >= 480, w: (s) => ramp(s.longestSessionMin, 480, 1500, 3.5, 7), t: (s, f) => `One session lasted ${f.fmtDuration(s.longestSessionMin)} of active work. That is a full shift. Your AI clocked in and never clocked out.`, stat: sessStat },
  { id: "st-seasons", level: 3, when: (s) => s.longestSessionMin >= 720, w: (s) => ramp(s.longestSessionMin, 720, 2000, 5, 8.5), t: (s, f) => `${f.fmtDuration(s.longestSessionMin)} of active work in one session. You started it in one mood and finished it in a different season.`, stat: sessStat },
  { id: "st-expeditions", level: 1, when: (s) => s.marathons >= 5, w: (s) => ramp(s.marathons, 5, 150, 2, 5), t: (s, f) => `${f.fmtNum(s.marathons)} sessions over three hours each. You don't use AI. You go on expeditions.`, stat: (s, f) => `${f.fmtNum(s.marathons)} 3-hour sessions` },
  { id: "st-chair-overtime", level: 2, when: (s) => s.marathons >= 20, w: (s) => ramp(s.marathons, 20, 200, 3.5, 6.5), t: (s, f) => `${f.fmtNum(s.marathons)} marathon sessions of three hours or more. Your chair has filed for overtime.`, stat: (s, f) => `${f.fmtNum(s.marathons)} 3-hour sessions` },
  { id: "st-ultra", level: 2, g: "ultra", when: (s) => s.ultraMarathons >= 1, w: (s) => ramp(s.ultraMarathons, 1, 30, 3.5, 7), t: (s, f) => `${f.plural(s.ultraMarathons, "session")} over eight hours. Not a session. A shift. With no lunch break and no union.`, stat: (s, f) => `${f.fmtNum(s.ultraMarathons)} 8-hour sessions` },
  { id: "st-film-crew", level: 3, g: "ultra", when: (s) => s.ultraMarathons >= 5, w: (s) => ramp(s.ultraMarathons, 5, 60, 5, 8.5), t: (s, f) => `${f.fmtNum(s.ultraMarathons)} sessions longer than a working day. You and your AI have spent more continuous time together than most film crews.`, stat: (s, f) => `${f.fmtNum(s.ultraMarathons)} 8-hour sessions` },
  { id: "st-busiest-prompts", level: 1, g: "busy-day", when: (s) => s.busiestPromptDay && s.busiestPromptDay.prompts >= 50, w: (s) => ramp(s.busiestPromptDay.prompts, 50, 600, 2, 5.5), t: (s, f) => `On ${f.fmtDate(s.busiestPromptDay.ts)} you sent ${f.fmtNum(s.busiestPromptDay.prompts)} messages. Whatever happened that day, your AI still thinks about it. It doesn't. But it would.`, stat: (s, f) => `${f.fmtNum(s.busiestPromptDay.prompts)} messages on ${f.fmtShortDate(s.busiestPromptDay.ts)}` },
  { id: "st-every-minutes", level: 3, g: "busy-day", when: (s) => s.busiestPromptDay && s.busiestPromptDay.prompts >= 200, w: (s) => ramp(s.busiestPromptDay.prompts, 200, 1000, 5, 8.5), t: (s, f) => `${f.fmtNum(s.busiestPromptDay.prompts)} messages on ${f.fmtDate(s.busiestPromptDay.ts)} alone. That is one every ${f.fmtNum(960 / s.busiestPromptDay.prompts, 1)} minutes for 16 hours straight. That is not work. That is a siege.`, stat: (s, f) => `${f.fmtNum(s.busiestPromptDay.prompts)} messages in one day` },
  { id: "st-talk-more", level: 1, g: "per-day", when: (s) => fin(s.promptsPerDay) && s.promptsPerDay >= 30 && s.activeDays >= 5, w: (s) => ramp(s.promptsPerDay, 30, 300, 2, 5), t: (s, f) => `${f.fmtNum(s.promptsPerDay)} messages per active day, on average. You talk to AI more than most people talk to anyone.`, stat: (s, f) => `${f.fmtNum(s.promptsPerDay)} messages per active day` },
  { id: "st-word-count", level: 2, g: "per-day", when: (s) => fin(s.promptsPerDay) && s.promptsPerDay >= 80 && s.activeDays >= 5, w: (s) => ramp(s.promptsPerDay, 80, 400, 3.5, 7), t: (s, f) => `${f.fmtNum(s.promptsPerDay)} messages a day. By word count, your AI is the most important relationship in your life. It is not close.`, stat: (s, f) => `${f.fmtNum(s.promptsPerDay)} messages per active day` },
  { id: "st-fridge", level: 1, when: (s) => s.sessions >= 300, w: (s) => ramp(s.sessions, 300, 10_000, 2, 5), t: (s, f) => `${f.fmtNum(s.sessions)} separate sessions. You open AI like other people open the fridge: often, hopefully, and with nothing new inside.`, stat: (s, f) => `${f.fmtNum(s.sessions)} sessions` },
  { id: "st-avg-long", level: 1, when: (s) => s.avgSessionMin >= 60 && s.sessions >= 5, w: (s) => ramp(s.avgSessionMin, 60, 300, 2, 4.5), t: (s, f) => `Your average session runs ${f.fmtDuration(s.avgSessionMin)}. Short attention span? Not you. Short sessions? Also not you.`, stat: (s, f) => `${f.fmtDuration(s.avgSessionMin)} average session` },
  { id: "st-vending-machine", level: 1, when: (s) => fin(s.avgSessionMin) && s.avgSessionMin <= 10 && s.sessions >= 30, w: () => 2.2, t: (s, f) => `Average session: ${f.fmtDuration(Math.max(1, s.avgSessionMin))}. You use AI like a vending machine: in, snack, out.`, stat: (s, f) => `${f.fmtNum(s.sessions)} sessions` },
  { id: "st-holiday-pay", level: 1, when: (s) => s.activeHours >= 200, w: (s) => ramp(s.activeHours, 200, 3000, 2, 5), t: (s, f) => `${f.fmtNum(s.activeHours)} active hours with AI this year. That is ${f.fmtNum(s.activeHours / 40)} working weeks. Your AI would like holiday pay.`, stat: (s, f) => `${f.fmtNum(s.activeHours)} active hours` },
  { id: "st-full-time", level: 3, when: (s) => s.activeHours >= 1000, w: (s) => ramp(s.activeHours, 1000, 4000, 5, 8), t: (s, f) => `${f.fmtNum(s.activeHours)} hours. That is ${f.fmtPct(s.activeHours / 2080)} of a full-time work year, spent typing at a machine${s.correctionCount >= 10 ? ` and telling it "no" ${f.fmtNum(s.correctionCount)} times` : ""}.`, stat: (s, f) => `${f.fmtNum(s.activeHours)} active hours` },
  { id: "st-peak-month", level: 1, when: (s) => s.peakMonthName && s.activeMonths >= 3, w: () => 1.2, t: (s) => `${s.peakMonthName} was your biggest month. Whatever you were working on, it was important, or at least loud.`, stat: (s) => `peak month: ${s.peakMonthName}` },
  { id: "st-gym", level: 1, when: (s) => s.longestStreak >= 2 && s.longestStreak <= 4 && s.activeDays >= 10, w: () => 1.5, t: (s, f) => `Longest streak: ${f.fmtNum(s.longestStreak)} days. You use AI like a gym membership: in bursts, with good intentions.`, stat: streakStat },
  { id: "st-group-chat-one", level: 1, g: "convo", when: (s) => s.mostPromptsSession && s.mostPromptsSession.prompts >= 100, w: (s) => ramp(s.mostPromptsSession.prompts, 100, 1000, 2.5, 5.5), t: (s, f) => `One conversation had ${f.fmtNum(s.mostPromptsSession.prompts)} of your messages in it. That is not a conversation. That is a group chat with one human.`, stat: (s, f) => `${f.fmtNum(s.mostPromptsSession.prompts)} messages in one session` },
  { id: "st-living-there", level: 3, g: "convo", when: (s) => s.mostPromptsSession && s.mostPromptsSession.prompts >= 300, w: (s) => ramp(s.mostPromptsSession.prompts, 300, 2000, 5, 8), t: (s, f) => `${f.fmtNum(s.mostPromptsSession.prompts)} messages in a single conversation. At some point you were not prompting. You were living there.`, stat: (s, f) => `${f.fmtNum(s.mostPromptsSession.prompts)} messages in one session` },
  { id: "st-character-arc", level: 1, when: (s) => s.firstTs && s.lastTs && s.lastTs - s.firstTs >= 60 * 86_400_000, w: () => 1, t: (s, f) => `Your AI year ran from ${f.fmtDate(s.firstTs)} to ${f.fmtDate(s.lastTs)}. Long enough for a full character arc. Did you have one?`, stat: (s, f) => `${f.fmtDate(s.firstTs)} to ${f.fmtDate(s.lastTs)}` },
  { id: "st-seasons-ai", level: 1, when: (s) => s.activeMonths >= 1 && s.activeMonths <= 3 && s.prompts >= 50, w: () => 2.5, t: (s, f) => `All of your AI use fits into ${small(s.activeMonths)} ${s.activeMonths === 1 ? "month" : "months"}. You don't use AI. You have AI seasons.`, stat: (s, f) => `${f.fmtNum(s.activeMonths)} active ${s.activeMonths === 1 ? "month" : "months"}` },
  { id: "st-convos", level: 1, when: (s) => s.conversations >= 1000, w: (s) => ramp(s.conversations, 1000, 20_000, 2, 5), t: (s, f) => `${f.fmtNum(s.conversations)} conversations with AI this year. You have started more conversations with machines than most people start with humans in a decade.`, stat: (s, f) => `${f.fmtNum(s.conversations)} conversations` },
  { id: "st-headline-streak", level: 1, form: "headline", when: (s) => s.longestStreak >= 10, w: (s) => ramp(s.longestStreak, 10, 120, 2, 4.5), t: (s, f) => `${who(s)} COMPLETES ${f.fmtNum(s.longestStreak)}-DAY AI STREAK. CALENDAR ASKS FOR A DAY OFF`, stat: streakStat },
  { id: "st-sticky-hours", level: 1, form: "sticky", when: (s) => s.longestSessionMin >= 180, w: () => 2, t: (s, f) => `"Just a quick look." (Lasted ${f.fmtDuration(s.longestSessionMin)}.)`, stat: sessStat },
  { id: "st-l4-timesheet", level: 4, form: "file", when: (s) => s.activeHours >= 50, w: (s) => ramp(s.activeHours, 50, 3000, 3, 7), t: (s, f) => `TIMESHEET (LEAKED): ${f.fmtNum(s.activeHours)} hours logged with AI across ${f.fmtNum(s.activeDays)} days. Overtime approved by: nobody. Overtime taken anyway.`, stat: (s, f) => `${f.fmtNum(s.activeHours)} active hours` },
  { id: "st-l4-session", level: 4, form: "file", when: (s) => s.longestSession && s.longestSession.start && s.longestSessionMin >= 120, w: (s) => ramp(s.longestSessionMin, 120, 1500, 3.5, 7.5), t: (s, f) => `INCIDENT ${caseNo(s, "session")}: A session that began on ${f.fmtDate(s.longestSession.start)} ran for ${f.fmtDuration(s.longestSessionMin)} of active time. Investigators still cannot establish what subject means by "quick".`, stat: sessStat },
  { id: "st-l4-chronology", level: 4, form: "file", when: (s) => s.longestStreak >= 14 && s.streakStart && s.streakEnd, w: (s) => ramp(s.longestStreak, 14, 200, 3.5, 7.5), t: (s, f) => `CHRONOLOGY: Activity logged on ${f.fmtNum(s.longestStreak)} consecutive days, ${f.fmtDate(s.streakStart)} to ${f.fmtDate(s.streakEnd)}. No evidence of weekends, holidays or [REDACTED].`, stat: streakStat },
  { id: "st-l4-attendance", level: 4, form: "notice", when: (s) => s.activeDays >= 100, w: (s) => ramp(s.activeDays, 100, 360, 3, 6), t: (s, f) => `ATTENDANCE RECORD: Present ${f.fmtNum(s.activeDays)} days. Absent ${f.fmtNum(yearDays(s) - s.activeDays)} days. Reasons for absence: [REDACTED]. Agency suspects "outside".`, stat: (s, f) => `${f.fmtNum(s.activeDays)} active days` },
]);

// ---------------------------------------------------------------------------------------------------------------
// TOOLS: what the agent did on their machine.

add("tools", [
  { id: "tl-intern", level: 1, g: "calls", when: (s) => s.toolCalls >= 1000, w: (s) => ramp(s.toolCalls, 1000, 100_000, 2, 5), t: (s, f) => `Your AI made ${f.fmtNum(s.toolCalls)} tool calls for you this year. You are not coding. You are managing a very fast, very literal intern.`, stat: (s, f) => `${f.fmtNum(s.toolCalls)} tool calls` },
  { id: "tl-lives-there", level: 2, g: "calls", when: (s) => s.toolCalls >= 10_000, w: (s) => ramp(s.toolCalls, 1e4, 3e5, 3, 6.5), t: (s, f) => `${f.fmtNum(s.toolCalls)} tool calls. Your AI has touched your filesystem more than you have. Legally, it may live there now.`, stat: (s, f) => `${f.fmtNum(s.toolCalls)} tool calls` },
  { id: "tl-pension", level: 3, when: (s) => s.toolCalls >= 50_000, w: (s) => ramp(s.toolCalls, 5e4, 5e5, 4.5, 8), t: (s, f) => `${f.fmtNum(s.toolCalls)} tool calls. If every one had been a click, your mouse would have retired with a pension.`, stat: (s, f) => `${f.fmtNum(s.toolCalls)} tool calls` },
  { id: "tl-middle-management", level: 1, g: "agents", when: (s) => s.agentCount >= 10, w: (s) => ramp(s.agentCount, 10, 1000, 2.5, 5.5), t: (s, f) => `You spawned ${f.fmtNum(s.agentCount)} sub-agents this year. You are not a developer. You are middle management for robots.`, stat: (s, f) => `${f.fmtNum(s.agentCount)} sub-agents` },
  { id: "tl-org-chart", level: 2, g: "agents", when: (s) => s.agentCount >= 100, w: (s) => ramp(s.agentCount, 100, 3000, 3.5, 7), t: (s, f) => `${f.fmtNum(s.agentCount)} sub-agents spawned. Your AI has an org chart. You are at the top and you do not know what anyone does.`, stat: (s, f) => `${f.fmtNum(s.agentCount)} sub-agents` },
  { id: "tl-outsourced", level: 3, when: (s) => s.agentCount >= 500, w: (s) => ramp(s.agentCount, 500, 5000, 5, 8.5), t: (s, f) => `${f.fmtNum(s.agentCount)} sub-agents. You outsourced so hard that your outsourcing outsourced.`, stat: (s, f) => `${f.fmtNum(s.agentCount)} sub-agents` },
  { id: "tl-smart-fridge", level: 1, g: "mcp", when: (s) => s.mcpCount >= 50, w: (s) => ramp(s.mcpCount, 50, 5000, 2, 4.5), t: (s, f) => `${f.fmtNum(s.mcpCount)} MCP tool calls. Your AI is plugged into more services than a smart fridge with ambitions.`, stat: (s, f) => `${f.fmtNum(s.mcpCount)} MCP calls` },
  { id: "tl-keys", level: 2, g: "mcp", when: (s) => s.mcpCount >= 500, w: (s) => ramp(s.mcpCount, 500, 20_000, 3, 6), t: (s, f) => `${f.fmtNum(s.mcpCount)} calls through MCP servers. You gave your AI the keys to everything and called it "productivity".`, stat: (s, f) => `${f.fmtNum(s.mcpCount)} MCP calls` },
  { id: "tl-top-read", level: 1, g: "top-tool", when: (s) => s.topTool === "Read" && s.topToolCount >= 50, w: () => 2.2, t: (s, f) => `Your AI's favourite tool is Read, ${f.fmtNum(s.topToolCount)} times. It reads your code more than you do, and it has opinions it is keeping to itself.`, stat: (s, f) => `${f.fmtNum(s.topToolCount)} file reads` },
  { id: "tl-top-shell", level: 1, g: "top-tool", when: (s) => s.topTool === "Shell" && s.topToolCount >= 50, w: () => 2.2, t: (s, f) => `Your AI's top tool is the terminal, ${f.fmtNum(s.topToolCount)} times. You gave a language model a shell and it has been typing ever since.`, stat: (s, f) => `${f.fmtNum(s.topToolCount)} shell commands` },
  { id: "tl-top-edit", level: 1, g: "top-tool", when: (s) => (s.topTool === "Edit" || s.topTool === "Write") && s.topToolCount >= 50, w: () => 2.2, t: (s, f) => `Your AI's favourite tool is ${s.topTool}, ${f.fmtNum(s.topToolCount)} times. It is renovating your codebase one sentence at a time.`, stat: (s, f) => `${f.fmtNum(s.topToolCount)} edits` },
  { id: "tl-top-search", level: 2, g: "top-tool", when: (s) => s.topTool === "Search" && s.topToolCount >= 50, w: () => 3, t: (s, f) => `Your AI's top tool is search, ${f.fmtNum(s.topToolCount)} times. Even your AI cannot find anything in your codebase.`, stat: (s, f) => `${f.fmtNum(s.topToolCount)} searches` },
  { id: "tl-top-web", level: 2, g: "top-tool", when: (s) => s.topTool === "Web" && s.topToolCount >= 30, w: () => 3, t: (s, f) => `Your AI's top tool is the web, ${f.fmtNum(s.topToolCount)} times. You built an agent and it spent the year looking things up, like the rest of us.`, stat: (s, f) => `${f.fmtNum(s.topToolCount)} web lookups` },
  { id: "tl-top-plan", level: 2, g: "top-tool", when: (s) => s.topTool === "Plan" && s.topToolCount >= 30, w: () => 3, t: (s, f) => `Your AI's top tool is its to-do list, ${f.fmtNum(s.topToolCount)} times. It plans more than you do. It also finishes more.`, stat: (s, f) => `${f.fmtNum(s.topToolCount)} plan updates` },
  { id: "tl-marathon", level: 1, g: "laps", when: (s) => s.prompts >= 20 && s.repliesPerPrompt >= 10, w: (s) => ramp(s.repliesPerPrompt, 10, 60, 2, 5), t: (s, f) => `Each message you sent set off ${f.fmtNum(s.repliesPerPrompt)} AI replies on average. You say one sentence; your agent runs a marathon.`, stat: (s, f) => `${f.fmtNum(s.repliesPerPrompt)} replies per message` },
  { id: "tl-laps", level: 3, g: "laps", when: (s) => s.prompts >= 20 && s.repliesPerPrompt >= 30, w: (s) => ramp(s.repliesPerPrompt, 30, 120, 4.5, 8), t: (s, f) => `${f.fmtNum(s.repliesPerPrompt)} AI replies per message you sent. You type "go" and leave. The agent does laps until someone comes home.`, stat: (s, f) => `${f.fmtNum(s.repliesPerPrompt)} replies per message` },
  { id: "tl-utility-belt", level: 1, when: (s) => (s.tools ?? []).length >= 12, w: (s) => ramp(s.tools.length, 12, 25, 1.5, 3.5), t: (s, f) => `Your AI used ${f.fmtNum(s.tools.length)} different tools. It has a utility belt. You have a coffee.`, stat: (s, f) => `${f.fmtNum(s.tools.length)} different tools` },
  { id: "tl-chat-box", level: 1, when: (s) => s.toolCalls === 0 && s.prompts >= 50, w: () => 1.5, t: () => "Zero tool calls. You keep your AI in a chat box where it cannot touch anything. Wise. Possibly a little paranoid.", stat: () => "0 tool calls" },
  { id: "tl-l4-requisition", level: 4, form: "file", when: (s) => s.toolCalls >= 500, w: (s) => ramp(s.toolCalls, 500, 2e5, 3, 7), t: (s, f) => `EQUIPMENT REQUISITION LOG: ${f.fmtNum(s.toolCalls)} actions carried out on subject's machine by a non-human operative. Authorised by: subject, mostly by pressing Enter.`, stat: (s, f) => `${f.fmtNum(s.toolCalls)} tool calls` },
  { id: "tl-l4-agents", level: 4, form: "file", when: (s) => s.agentCount >= 10, w: (s) => ramp(s.agentCount, 10, 3000, 3.5, 7.5), t: (s, f) => `PERSONNEL FILE: ${f.fmtNum(s.agentCount)} operatives deployed by subject. Names: [REDACTED]. Missions: [REDACTED]. Survivors: none, by design.`, stat: (s, f) => `${f.fmtNum(s.agentCount)} sub-agents` },
]);

// ---------------------------------------------------------------------------------------------------------------
// ERRORS: interruptions, rate limits, API errors, rejected tool calls.

add("errors", [
  { id: "er-magic-show", level: 1, g: "interrupt", when: (s) => s.interrupts >= 10, w: (s) => ramp(s.interrupts, 10, 1000, 2, 5), t: (s, f) => `You interrupted your AI ${f.fmtNum(s.interrupts)} times mid-answer. You would be a terrible audience at a magic show.`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "er-duck", level: 2, g: "interrupt", when: (s) => s.interrupts >= 50, w: (s) => ramp(s.interrupts, 50, 1500, 3, 6.5), t: (s, f) => `${f.fmtNum(s.interrupts)} interruptions. Your AI has learned to talk fast and duck.`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "er-roast-instead", level: 3, when: (s) => s.interrupts >= 200, w: (s) => ramp(s.interrupts, 200, 3000, 4.5, 8), t: (s, f) => `${f.fmtNum(s.interrupts)} times you cut your AI off mid-sentence. If it had feelings, it would be in therapy. Since it doesn't, you are in this roast.`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "er-challenge", level: 1, g: "rate", when: (s) => s.rateLimits >= 3, w: (s) => ramp(s.rateLimits, 3, 300, 2.5, 5.5), t: (s, f) => `You hit rate limits ${f.fmtNum(s.rateLimits)} times. The servers asked you to slow down. You took it as a challenge.`, stat: (s, f) => `${f.fmtNum(s.rateLimits)} rate limits` },
  { id: "er-please-wait", level: 2, g: "rate", when: (s) => s.rateLimits >= 20, w: (s) => ramp(s.rateLimits, 20, 500, 3.5, 7), t: (s, f) => `${f.fmtNum(s.rateLimits)} rate limits. You are the reason the "please wait" message exists.`, stat: (s, f) => `${f.fmtNum(s.rateLimits)} rate limits` },
  { id: "er-load-test", level: 3, when: (s) => s.rateLimits >= 100, w: (s) => ramp(s.rateLimits, 100, 2000, 5, 8.5), t: (s, f) => `${f.fmtNum(s.rateLimits)} rate limits. You are not a user. You are a load test with opinions.`, stat: (s, f) => `${f.fmtNum(s.rateLimits)} rate limits` },
  { id: "er-api", level: 1, when: (s) => s.apiErrors - s.rateLimits >= 10, w: (s) => ramp(s.apiErrors, 10, 1000, 1.5, 4), t: (s, f) => `${f.fmtNum(s.apiErrors)} API errors this year. Even the servers needed a moment away from you.`, stat: (s, f) => `${f.fmtNum(s.apiErrors)} API errors` },
  { id: "er-boundaries", level: 1, g: "reject", when: (s) => s.rejected >= 5, w: (s) => ramp(s.rejected, 5, 500, 2, 4.5), t: (s, f) => `You said no to your AI's actions ${f.fmtNum(s.rejected)} times. It keeps asking. You keep saying no. Healthy boundaries.`, stat: (s, f) => `${f.fmtNum(s.rejected)} rejected tool calls` },
  { id: "er-parliament", level: 2, g: "reject", when: (s) => s.rejected >= 50, w: (s) => ramp(s.rejected, 50, 1500, 3, 6.5), t: (s, f) => `${f.fmtNum(s.rejected)} rejected tool calls. Your AI proposes, you veto. A parliament of two, and you are the upper house.`, stat: (s, f) => `${f.fmtNum(s.rejected)} rejected tool calls` },
  { id: "er-why-not-finished", level: 2, when: (s) => s.interrupts >= 20 && s.fixCount >= 20, w: (s) => ramp(Math.min(s.interrupts, s.fixCount), 20, 800, 3.5, 7), t: (s, f) => `${f.fmtNum(s.interrupts)} interruptions, ${f.fmtNum(s.fixCount)} fix requests. You stop it before it finishes, then ask why it is not finished.`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "er-headline", level: 2, form: "headline", when: (s) => s.interrupts >= 30, w: (s) => ramp(s.interrupts, 30, 1500, 2.5, 5.5), t: (s, f) => `AI ASSISTANT INTERRUPTED ${f.fmtNum(s.interrupts)} TIMES, FINISHES SENTENCES IN PRIVATE`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "er-l4-interrupt", level: 4, form: "file", when: (s) => s.interrupts >= 10, w: (s) => ramp(s.interrupts, 10, 1500, 3.5, 7.5), t: (s, f) => `INCIDENT LOG: Subject terminated the assistant mid-sentence ${f.fmtNum(s.interrupts)} times. The assistant's unfinished sentences are on file: [REDACTED], ${f.fmtNum(s.interrupts)} entries.`, stat: (s, f) => `${f.fmtNum(s.interrupts)} interruptions` },
  { id: "er-l4-suspension", level: 4, form: "notice", when: (s) => s.rateLimits >= 3, w: (s) => ramp(s.rateLimits, 3, 500, 3.5, 7.5), t: (s, f) => `NOTICE OF TEMPORARY SUSPENSION: Subject was rate-limited ${f.fmtNum(s.rateLimits)} times in ${s.year}. Grounds: excessive enthusiasm. Appeal: denied, then quietly granted a minute later.`, stat: (s, f) => `${f.fmtNum(s.rateLimits)} rate limits` },
  { id: "er-l4-veto", level: 4, form: "file", when: (s) => s.rejected >= 10, w: (s) => ramp(s.rejected, 10, 1500, 3, 6.5), t: (s, f) => `MINUTES (CLASSIFIED): The assistant proposed actions. Subject vetoed ${f.fmtNum(s.rejected)} of them. Motion to [REDACTED]: denied. Motion to try again: carried.`, stat: (s, f) => `${f.fmtNum(s.rejected)} rejected tool calls` },
]);

// ---------------------------------------------------------------------------------------------------------------
// TOPICS: what a year of prompts kept coming back to (text.mjs TOPICS). Thresholds: 3+ messages for level 1,
// 10+ for level 2, 30+ (or the top topic) for level 3.

const topicStat = (k) => (s, f) => `${f.fmtNum(topicN(s, k))} messages about ${TOPIC_LABEL[k]}`;
/** One topic joke: `min` messages about `k` (and `extra` when given), weighted by the topic's share of all prompts. */
function topic(k, id, level, min, t, extra = null) {
  return {
    id: `topic-${k}-${id}`,
    level,
    when: (s) => topicN(s, k) >= min && (!extra || extra(s)),
    w: (s) => ramp(topicN(s, k) / Math.max(1, s.prompts), 0.01, 0.25, 1.5, 4) + (s.topTopic === k ? 1.5 : 0) + level * 0.3,
    t,
    stat: topicStat(k),
  };
}
const N = (s, k) => F.fmtNum(topicN(s, k));

add("topics", [
  topic("react", "use-effect", 1, 3, (s) => `You mentioned React ${N(s, "react")} times. useEffect has your name on a list, and it ran the list twice.`),
  topic("react", "birthdays", 2, 10, (s) => `${N(s, "react")} React messages. You have re-rendered more components this year than most people have had birthdays.`),
  topic("react", "pray", 3, 30, (s) => `React came up ${N(s, "react")} times. Your state management strategy is "ask the AI and pray".`),
  topic("nextjs", "routers", 1, 3, (s) => `${N(s, "nextjs")} Next.js messages. You know the difference between the app router and the pages router. Nobody is impressed. Your AI is tired.`),
  topic("nextjs", "use-client", 2, 10, (s) => `Next.js came up ${N(s, "nextjs")} times. For you, "use client" is not a directive. It is a coping mechanism.`),
  topic("vue", "progressive", 1, 3, (s) => `Vue came up ${N(s, "vue")} times. You like your frameworks the way you like your AI: progressive, and doing most of the work.`),
  topic("vue", "defend", 2, 10, (s) => `${N(s, "vue")} Vue messages. You have defended your framework choice to at least one human and ${N(s, "vue")} prompts.`),
  topic("svelte", "fewest-lines", 1, 3, (s) => `${N(s, "svelte")} Svelte messages. You chose the framework with the fewest lines of code, then had an AI write them anyway.`),
  topic("svelte", "runes", 2, 10, (s) => `Svelte came up ${N(s, "svelte")} times. You speak fluent runes now. Your AI learned them to keep up.`),
  topic("typescript", "trust-types", 1, 3, (s) => `${N(s, "typescript")} TypeScript messages. You trust types more than you trust people, and honestly, fair.`),
  topic("typescript", "any", 2, 10, (s) => `TypeScript came up ${N(s, "typescript")} times. Somewhere in your codebase an "any" is hiding, and your AI knows exactly where.`),
  topic("typescript", "gymnastics", 3, 30, (s) => `${N(s, "typescript")} TypeScript messages. Your types have types. Your generics have generics. Your AI has a headache it cannot have.`),
  topic("python", "indentation", 1, 3, (s) => `${N(s, "python")} Python messages. Indentation-sensitive language, indentation-insensitive prompts.`),
  topic("python", "venvs", 2, 10, (s) => `Python came up ${N(s, "python")} times. Your virtual environments have virtual environments.`),
  topic("python", "pip", 3, 30, (s) => `${N(s, "python")} Python messages. At least one of them was about a package that installed fine yesterday.`),
  topic("rust", "borrow-checker", 1, 3, (s) => `${N(s, "rust")} Rust messages. You and the borrow checker are in a long-distance relationship and your AI is the translator.`),
  topic("rust", "evangelist", 2, 10, (s) => `Rust came up ${N(s, "rust")} times. You have mentioned it to at least one person who did not ask. Statistically, several.`),
  topic("go", "err-nil", 1, 3, (s) => `${N(s, "go")} Go messages. "if err != nil" is roughly a third of your personality.`),
  topic("go", "generics", 2, 10, (s) => `Go came up ${N(s, "go")} times. You like your language simple and your AI conversations long.`),
  topic("swift", "xcode", 1, 3, (s) => `${N(s, "swift")} messages about Swift or iOS. You have a personal relationship with Xcode, and it is complicated.`),
  topic("swift", "provisioning", 2, 10, (s) => `Swift came up ${N(s, "swift")} times. Somewhere, a provisioning profile is expiring, and you can feel it.`),
  topic("css", "center-div", 1, 3, (s) => `${N(s, "css")} CSS messages. You asked one of the most advanced systems humanity has built to center a div.`),
  topic("css", "flexbox", 2, 10, (s) => `CSS came up ${N(s, "css")} times. Your AI understands flexbox better than you do and is too polite to say so.`),
  topic("css", "z-index", 3, 30, (s) => `${N(s, "css")} messages about CSS. z-index: 9999 is not a fix. It is a cry for help.`),
  topic("sql", "migrations", 1, 3, (s) => `${N(s, "sql")} database messages. You and your migrations have trust issues.`),
  topic("sql", "table-scan", 2, 10, (s) => `SQL came up ${N(s, "sql")} times. Somewhere, a query you wrote together is still doing a full table scan, and it misses you.`),
  topic("docker", "my-machine", 1, 3, (s) => `${N(s, "docker")} Docker messages. It works on your machine, so you shipped your machine.`),
  topic("docker", "port", 2, 10, (s) => `Docker came up ${N(s, "docker")} times. Your laptop runs more containers than a shipping port.`),
  topic("cloud", "fair", 1, 3, (s) => `${N(s, "cloud")} cloud messages. Your code runs in a data center, which, considering your token count, is only fair.`, (s) => tokOk(s) && s.tier >= 3),
  topic("cloud", "regions", 1, 3, (s) => `${N(s, "cloud")} messages about the cloud. You know three ways to deploy a function and one way to feel about the bill.`, (s) => !(tokOk(s) && s.tier >= 3)),
  topic("cloud", "bill", 2, 10, (s) => `The cloud came up ${N(s, "cloud")} times. You have a serverless architecture and a very much server-full AI habit.`),
  topic("ai", "all-the-way-down", 1, 3, (s) => `${N(s, "ai")} messages to an AI about AI. It is models all the way down, and you are in the middle asking for prompts about prompts.`),
  topic("ai", "snake", 2, 10, (s) => `AI came up ${N(s, "ai")} times in your messages to AI. The snake has met its tail and asked it for a code review.`),
  topic("ai", "self", 3, 30, (s) => `${N(s, "ai")} messages about AI, to an AI. At some point it stopped being a tool and started being a colleague who only talks shop.`),
  topic("tests", "ahead", 1, 3, (s) => `${N(s, "tests")} messages about tests. You write tests. Or ask for them. Either way they exist, which puts you ahead of most.`),
  topic("tests", "smoke", 2, 10, (s) => `Tests came up ${N(s, "tests")} times and "fix" came up ${F.fmtNum(s.fixCount)} times. Your test suite is mostly a smoke detector.`, (s) => s.fixCount > topicN(s, "tests")),
  topic("tests", "green", 3, 30, (s) => `${N(s, "tests")} messages about tests. You do not want the tests to pass. You want them to stop talking.`),
  topic("git", "diary", 1, 3, (s) => `${N(s, "git")} git messages. Your commit history is a diary written by a robot under your name.`),
  topic("git", "rebase", 2, 10, (s) => `Git came up ${N(s, "git")} times. Nobody understands rebase. You just have an AI to not understand it for you.`),
  topic("design", "fonts", 1, 3, (s) => `${N(s, "design")} design messages. You have strong opinions about fonts and you are not afraid to share them with a machine.`),
  topic("design", "mood", 2, 10, (s) => `Design came up ${N(s, "design")} times, and "make it better" ${F.fmtNum(s.betterCount)} times. Your design brief is a mood.`, (s) => s.betterCount >= 3),
  topic("design", "pixels", 2, 10, (s) => `Design came up ${N(s, "design")} times. Your AI has nudged more pixels for you than a pixel-perfect intern on their first day.`, (s) => s.betterCount < 3),
  topic("bugs", "repair-shop", 1, 3, (s) => `Bugs, errors and crashes came up ${N(s, "bugs")} times. You have a loyalty card at the repair shop.`),
  topic("bugs", "stack-traces", 2, 10, (s) => `${N(s, "bugs")} messages about errors. Your AI has read more stack traces with you than any human ever will, and it is not okay.`),
  topic("bugs", "breeding", 3, 30, (s) => `${N(s, "bugs")} bug reports filed with your AI. You are not writing software. You are breeding bugs, with a hobbyist's dedication.`),
  topic("perf", "holiday", 1, 3, (s) => `${N(s, "perf")} messages about speed and performance. You want it faster. Your AI wants a holiday.`),
  topic("perf", "irony", 2, 10, (s) => `Performance came up ${N(s, "perf")} times. You optimised the code. Nobody optimised the ${tk(s)} tokens it took.`, (s) => tokOk(s) && s.tier >= 3),
  topic("auth", "hardest", 1, 3, (s) => `${N(s, "auth")} messages about auth and login. The hardest problems in computer science: naming things, cache invalidation, and this.`),
  topic("auth", "login-screens", 2, 10, (s) => `Auth came up ${N(s, "auth")} times. You have built more login screens than some banks. Fewer people use them.`),
  topic("payments", "someone-pays", 1, 3, (s) => `${N(s, "payments")} messages about payments and pricing. Good. Someone has to pay for all those tokens.`),
  topic("payments", "checkout", 2, 10, (s) => `Payments came up ${N(s, "payments")} times. The checkout works. It is the most important page, and you know it.`),
  topic("marketing", "nervous", 1, 3, (s) => `${N(s, "marketing")} messages about launches, SEO and landing pages. You discovered marketing, and marketing is nervous.`),
  topic("marketing", "sound-human", 2, 10, (s) => `Marketing came up ${N(s, "marketing")} times. You asked a machine how to sound human. It did its best.`),
  topic("mobile", "playing-card", 1, 3, (s) => `${N(s, "mobile")} messages about mobile apps. You build for a screen the size of a playing card. Brave.`),
  topic("mobile", "reviewer", 2, 10, (s) => `Mobile came up ${N(s, "mobile")} times. Somewhere, an app store reviewer has your name on a sticky note.`),
  topic("data", "dashboards", 1, 3, (s) => `${N(s, "data")} messages about data, charts and dashboards. You have a dashboard for your dashboards, and now this one too.`),
  topic("data", "closed-loop", 2, 10, (s) => `Data came up ${N(s, "data")} times. You asked an AI to chart something an AI told you. Analysis, fully closed loop.`),
  topic("writing", "never-met", 1, 3, (s) => `${N(s, "writing")} writing requests: emails, essays, posts. Your AI writes your emails. Your recipients' AI reads them. Neither of you has met.`),
  topic("writing", "ghostwriter", 2, 10, (s) => `Writing came up ${N(s, "writing")} times. Your outbox has a ghostwriter, and the ghostwriter has a token budget.`),
  topic("writing", "voice-setting", 3, 30, (s) => `${N(s, "writing")} messages about emails, posts and essays. Your personal voice is now a setting.`),
  { id: "topic-top", level: 1, when: (s) => s.topTopic && TOPIC_LABEL[s.topTopic] && topicN(s, s.topTopic) >= 5, w: (s) => ramp(topicN(s, s.topTopic) / Math.max(1, s.prompts), 0.05, 0.4, 1.5, 3.5), t: (s, f) => `Your number one subject this year: ${TOPIC_LABEL[s.topTopic]}, ${f.fmtNum(topicN(s, s.topTopic))} messages. Your AI has a specialty now, and it is you.`, stat: (s, f) => `${f.fmtNum(topicN(s, s.topTopic))} messages about ${TOPIC_LABEL[s.topTopic]}` },
  { id: "topic-polymath", level: 1, when: (s) => (s.topics ?? []).filter((t) => t.n >= 5).length >= 8, w: (s) => ramp(s.topics.filter((t) => t.n >= 5).length, 8, 20, 1.5, 4), t: (s, f) => `${f.fmtNum(s.topics.filter((t) => t.n >= 5).length)} different subjects came up five times or more. You are a full-stack developer, a designer, a marketer and, apparently, an entire committee.`, stat: (s, f) => `${f.fmtNum(s.topics.filter((t) => t.n >= 5).length)} recurring subjects` },
  { id: "topic-l4-interests", level: 4, form: "file", when: (s) => s.topTopic && TOPIC_LABEL[s.topTopic] && topicN(s, s.topTopic) >= 5, w: (s) => ramp(topicN(s, s.topTopic), 5, 1000, 3, 6.5), t: (s, f) => `INTELLIGENCE SUMMARY: Subject's primary area of interest is ${TOPIC_LABEL[s.topTopic]} (${f.fmtNum(topicN(s, s.topTopic))} intercepts). Secondary interests: [REDACTED]. Threat level: mostly to themselves.`, stat: (s, f) => `${f.fmtNum(topicN(s, s.topTopic))} messages about ${TOPIC_LABEL[s.topTopic]}` },
  { id: "topic-l4-bugs", level: 4, form: "file", when: (s) => topicN(s, "bugs") >= 10, w: (s) => ramp(topicN(s, "bugs"), 10, 1000, 3, 6.5), t: (s, f) => `CRIME STATISTICS: ${N(s, "bugs")} reported incidents involving bugs, errors or crashes. Suspects at large: [REDACTED]. Suspects in custody: none, ever.`, stat: topicStat("bugs") },
]);

// ---------------------------------------------------------------------------------------------------------------
// LOW USAGE: tier 0 and 1, and the people with no history at all. They get a good show too.

const lowStat = (s, f) => (s.prompts > 0 ? `${f.plural(s.prompts, "message")} all year` : `${f.plural(s.replies, "reply", "replies")} all year`);
const lowTok = (s, f) => `${f.fmtTokens(s.tokens)} tokens all year${s.tokensEstimated ? " (estimated)" : ""}`;
const none = (s) => !any(s);

add("lowusage", [
  { id: "lo-life", level: 1, when: (s) => light(s), w: (s) => ramp(500 - s.prompts, 0, 500, 2, 6), t: () => "Congratulations. You appear to have a life.", stat: lowStat },
  { id: "lo-outside", level: 1, when: (s) => light(s), w: (s) => ramp(500 - s.prompts, 0, 500, 2, 6), t: () => "We checked twice. Apparently, you go outside.", stat: lowStat },
  { id: "lo-houseplant", level: 1, when: (s) => light(s) && tokOk(s), w: (s) => ramp(5e6 - s.tokens, 0, 5e6, 2, 5.5), t: (s, f) => `${f.fmtTokens(s.tokens)} tokens all year. You have the digital carbon footprint of a polite houseplant.`, stat: lowTok },
  { id: "lo-documentation", level: 1, when: (s) => light(s), w: () => 3, t: () => "You might be the only person here who reads documentation.", stat: lowStat },
  { id: "lo-before-breakfast", level: 1, when: (s) => any(s) && s.prompts > 0 && s.prompts <= 60, w: (s) => ramp(60 - s.prompts, 0, 60, 3, 6), t: (s, f) => `${f.plural(s.prompts, "message")} to AI all year. Some people send that many before breakfast. You are not some people.`, stat: lowStat },
  { id: "lo-toast", level: 1, when: (s) => tokOk(s) && s.tier === 0 && any(s), w: () => 4, t: (s, f) => `${f.fmtTokens(s.tokens)} tokens. A heavy user burns through that before their coffee cools.`, stat: lowTok },
  { id: "lo-did-things", level: 1, when: (s) => any(s) && s.activeDays >= 1 && s.activeDays <= 12, w: (s) => ramp(12 - s.activeDays, 0, 12, 3, 5.5), t: (s, f) => `You used AI on ${f.plural(s.activeDays, "day")} this year. The other ${f.fmtNum(yearDays(s) - s.activeDays)} you just... did things yourself. Bold.`, stat: (s, f) => `${f.plural(s.activeDays, "active day")}` },
  { id: "lo-phrasebook", level: 2, when: (s) => light(s), w: () => 3, t: () => "You use AI like a tourist uses a phrasebook: occasionally, politely, and only in emergencies.", stat: lowStat },
  { id: "lo-something-wrong", level: 2, when: (s) => any(s) && s.prompts > 0 && s.prompts <= 200, w: (s) => ramp(200 - s.prompts, 0, 200, 2.5, 5), t: (s, f) => `${f.plural(s.prompts, "message")} all year. Your AI would like to know if it did something wrong.`, stat: lowStat },
  { id: "lo-thrown-away", level: 2, when: (s) => light(s), w: () => 3.5, t: () => "We had a whole roast ready about your token bill. We had to throw it away. Thanks for that.", stat: lowStat },
  { id: "lo-lighthouse", level: 3, when: (s) => any(s) && s.prompts > 0 && s.prompts <= 100, w: (s) => ramp(100 - s.prompts, 0, 100, 3, 6), t: (s, f) => `${f.plural(s.prompts, "message")} in a whole year. Lighthouse keepers get more visitors than your AI gets from you.`, stat: lowStat },
  { id: "lo-ghost", level: 3, when: (s) => light(s) && tokOk(s), w: () => 3.5, t: (s, f) => `${f.fmtTokens(s.tokens)} tokens. The data center did not notice you. Nobody did. You are a ghost in the machine, and an efficient one.`, stat: lowTok },
  { id: "lo-acquaintance", level: 3, when: (s) => light(s), w: () => 3, t: (s, f) => `${f.plural(Math.max(s.prompts, s.replies), s.prompts > 0 ? "message" : "reply", s.prompts > 0 ? "messages" : "replies")}. You are not an AI user. You are an AI acquaintance.`, stat: lowStat },
  { id: "lo-l4-closed", level: 4, form: "file", when: (s) => light(s) && tokOk(s), w: () => 4.5, t: (s, f) => `INVESTIGATION CLOSED: Subject used ${f.fmtNum(s.tokens)} tokens in ${s.year}. No crimes found. Agents have been reassigned to someone more interesting.`, stat: lowTok },
  { id: "lo-l4-insufficient", level: 4, form: "file", when: (s) => light(s), w: () => 4.5, t: (s, f) => `FILE STATUS: Insufficient evidence. Subject sent ${f.plural(s.prompts, "message")}. Our lead investigator is disappointed and has requested a transfer.`, stat: lowStat },
  { id: "lo-l4-normal", level: 4, form: "file", when: (s) => light(s), w: () => 4, t: () => "PSYCHOLOGICAL EVALUATION: Subject uses AI in moderation, sleeps, and presumably owns shoes. Evaluator's notes: [REDACTED] (jealous).", stat: lowStat },
  { id: "lo-headline", level: 1, form: "headline", when: (s) => any(s) && s.prompts > 0 && s.prompts <= 300, w: () => 3.5, t: (s, f) => `LOCAL PERSON USES AI ${f.fmtNum(s.prompts)} TIMES, LIVES NORMAL LIFE, BAFFLES EXPERTS`, stat: lowStat },
  { id: "lo-tweet", level: 1, form: "tweet", when: (s) => any(s) && s.prompts > 0 && s.prompts <= 300, w: () => 3, t: (s, f) => `used AI ${f.fmtNum(s.prompts)} times this year. the rest of the time i used my brain. ask me how`, stat: lowStat },
  { id: "lo-grass", level: 1, when: (s) => light(s), w: () => 2.5, t: () => "Our sensors detect regular contact with grass.", stat: lowStat },
  { id: "lo-skeptic", level: 2, when: (s) => light(s) && s.doubtCount >= 1, w: () => 4, t: (s, f) => `You barely use AI, and you still asked it "are you sure?" ${f.plural(s.doubtCount, "time")}. Trust: low. Usage: lower.`, stat: (s, f) => `${f.fmtNum(s.doubtCount)} "are you sure"s` },
  { id: "lo-plot-hole", level: 1, when: (s) => light(s) && s.chatShare >= 0.8, w: () => 3, t: () => "A few chats, a few answers, nobody hurt. You use AI like a sensible adult, which, for this product, is a plot hole.", stat: lowStat },
  { id: "lo-dabbler", level: 1, when: (s) => tokOk(s) && s.tier === 1 && s.prompts < 500, w: () => 3, t: (s, f) => `${f.fmtTokens(s.tokens)} tokens. Dabbler tier. You dip a toe in the AI pool and leave before anyone gets weird.`, stat: lowTok },
  { id: "lo-bystander", level: 1, when: (s) => tokOk(s) && s.tier === 0 && any(s), w: () => 3.5, t: () => "Bystander tier. You watched the AI revolution from a safe distance and took notes. By hand, probably.", stat: lowTok },
  { id: "lo-one-day", level: 1, when: (s) => s.activeDays === 1 && s.firstTs, w: () => 5, t: (s, f) => `All of your AI use happened on one day: ${f.fmtDate(s.firstTs)}. What happened on ${f.fmtDate(s.firstTs)}? We have questions.`, stat: () => "1 active day" },
  { id: "lo-held-out", level: 1, when: (s) => light(s) && s.firstTs && new Date(s.firstTs).getMonth() >= 2, w: () => 3, t: (s, f) => `You held out until ${f.fmtDate(s.firstTs)} before talking to an AI this year. Admirable restraint.`, stat: (s, f) => `first message ${f.fmtDate(s.firstTs)}` },
  { id: "lo-polite", level: 1, when: (s) => s.prompts > 0 && s.prompts <= 150 && s.pleaseCount >= 1, w: () => 3.5, t: (s, f) => `Few messages, and ${f.fmtNum(s.pleaseCount)} of them said please. You are the kind of user AI tells its friends about.`, stat: (s, f) => `${f.fmtNum(s.pleaseCount)} pleases` },
  { id: "lo-material", level: 2, when: (s) => light(s), w: () => 3, t: () => "Your AI use is so modest that the roast engine had to ask for more material. Next year, for the love of comedy, do something unhinged.", stat: lowStat },
  { id: "lo-ratio", level: 3, when: (s) => light(s) && s.correctionCount >= 1, w: () => 4, t: (s, f) => `You barely talk to your AI, and ${f.plural(s.correctionCount, "time")} you still told it "no". Low volume, high standards.`, stat: (s, f) => `${f.fmtNum(s.correctionCount)} corrections` },
  { id: "lo-estimated", level: 1, when: (s) => light(s) && s.tokensEstimated, w: () => 2, t: () => "Your chat app does not even count your tokens. Neither do you. That is the healthiest relationship in this entire report.", stat: lowStat },
  // nothing found at all
  { id: "none-enlightenment", level: 1, when: none, w: () => 5, t: () => "We searched for AI history and found none at all. Either you are extremely private, or you have achieved enlightenment.", stat: () => "0 messages found" },
  { id: "none-outside", level: 1, when: none, w: () => 5, t: () => "No AI conversations found. You go outside. You read things. You probably remember phone numbers.", stat: () => "0 messages found" },
  { id: "none-houseplant", level: 1, when: none, w: () => 4.5, t: () => "Zero tokens. Your digital footprint is smaller than a polite houseplant's.", stat: () => "0 tokens" },
  { id: "none-docs", level: 1, when: none, w: () => 4.5, t: () => "No AI history on this machine. You might be the last person alive who reads the documentation.", stat: () => "0 conversations" },
  { id: "none-quiet", level: 1, form: "headline", when: none, w: () => 4, t: () => "LOCAL PERSON FOUND WITH NO AI HISTORY. SCIENTISTS REQUEST INTERVIEW", stat: () => "0 messages found" },
  { id: "none-grass", level: 1, form: "sticky", when: none, w: () => 4, t: () => "Status report: grass, touched. Tokens, untouched.", stat: () => "0 tokens" },
  { id: "none-suspicious", level: 2, when: none, w: () => 5, t: () => "Zero AI conversations found. This is the most suspicious result we have ever produced.", stat: () => "0 messages found" },
  { id: "none-different-machine", level: 2, when: none, w: () => 4.5, t: () => "Nothing here. Either you use AI on a different machine, or you are lying to everyone, including yourself.", stat: () => "0 messages found" },
  { id: "none-worse", level: 3, when: none, w: () => 5, t: () => "No AI history at all. Nothing to roast. Somehow, that is worse for you.", stat: () => "0 messages found" },
  { id: "none-l3-boring", level: 3, when: none, w: () => 4.5, t: () => "We built an entire roast engine and you gave it nothing. The comedians are sitting in silence.", stat: () => "0 tokens" },
  { id: "none-l4-not-found", level: 4, form: "file", when: none, w: () => 5, t: () => "FILE NOT FOUND. Subject has no recorded AI activity. That is exactly what someone with something to hide would do.", stat: () => "0 records" },
  { id: "none-l4-wiped", level: 4, form: "file", when: none, w: () => 4.5, t: () => "EVIDENCE REPORT: Subject's machine is clean. Too clean. Agents recommend checking the other laptop.", stat: () => "0 records" },
]);

// ---------------------------------------------------------------------------------------------------------------
// ENVIRONMENT: light touch, relative only. Real estimates live elsewhere; these jokes never claim a figure.

add("environment", [
  { id: "env-overtime", level: 1, when: (s) => tokOk(s) && s.tier >= 3, w: (s) => ramp(s.tokens, 5e7, 5e9, 1.5, 3.5), t: () => "Your GPU qualifies for overtime. Not your GPU, technically. Someone's GPU, somewhere, sweating.", stat: tkStat },
  { id: "env-engraved", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: () => 2, t: () => "Somewhere, a cooling fan has your name engraved on it.", stat: tkStat },
  { id: "env-droplet", level: 2, when: (s) => tokOk(s) && s.tier >= 4 && s.peakMonthName, w: () => 2.5, t: (s) => `A water droplet in a cooling loop would like to know what was so important about ${s.peakMonthName}.`, stat: (s) => `peak month: ${s.peakMonthName}` },
  { id: "env-grid-nickname", level: 3, when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 3.5, 6.5), t: () => "The grid operator has a nickname for you. It is not a nice one, and it has a lot of digits.", stat: tkStat },
  { id: "env-space-heater", level: 1, when: (s) => s.localShare >= 0.2, w: () => 2.5, t: (s, f) => `${f.fmtPct(s.localShare)} of your AI ran on your own machine. Your laptop doubles as a space heater and you call it "privacy".`, stat: (s, f) => `${f.fmtPct(s.localShare)} local models` },
  { id: "env-grid-rest", level: 2, when: (s) => night(s) && tokOk(s) && s.tier >= 3, w: (s) => ramp(s.nightShare, 0.15, 0.6, 2.5, 5), t: (s, f) => `${f.fmtPct(s.nightShare)} of your prompts went out after midnight, when the grid is supposed to rest. It did not.`, stat: nightStat },
  { id: "env-green-cache", level: 1, when: (s) => tokRec(s) && s.cacheShare >= 0.8, w: () => 2, t: (s, f) => `${f.fmtPct(s.cacheShare)} of your tokens were cache reads, the cheap, low-effort kind. Accidentally green.`, stat: cacheStat },
  { id: "env-heating", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: () => 2, t: () => "The data center did not need its heating on this winter. You took care of it.", stat: tkStat },
  { id: "env-headline", level: 2, form: "headline", when: (s) => tokOk(s) && s.tier >= 5, w: () => 3, t: () => "DATA CENTER REPORTS RECORD YEAR. ANALYSTS POINT AT ONE USER", stat: tkStat },
  { id: "env-polar", level: 3, when: (s) => tokOk(s) && s.tier >= 4, w: () => 3, t: () => "Somewhere, a polar bear is reading this card over your shoulder. It is not angry. It is just very, very warm.", stat: tkStat },
  { id: "env-l4-impact", level: 4, form: "file", when: (s) => tokOk(s) && s.tier >= 3, w: (s) => ramp(s.tokens, 5e7, 5e9, 3, 6), t: (s, f) => `ENVIRONMENTAL IMPACT STATEMENT: Subject's ${f.fmtNum(s.tokens)} tokens [REDACTED] [REDACTED] approximately one [REDACTED]. Findings sealed for the subject's dignity.`, stat: tkStat },
  { id: "env-l4-fans", level: 4, form: "notice", when: (s) => tokOk(s) && s.tier >= 4, w: () => 3, t: () => "NOTICE TO COOLING STAFF: The subject is active again. Fans to maximum. Do not ask why. You do not have clearance.", stat: tkStat },
]);

// ---------------------------------------------------------------------------------------------------------------
// GENERAL: true for anyone with any data, so even a thin year has a show.

add("general", [
  { id: "gen-notes", level: 1, when: (s) => any(s), w: () => 0.8, t: () => "We looked at your whole year of AI use. We have notes. Most of them are numbers.", stat: lowStat },
  { id: "gen-advisor", level: 1, when: (s) => any(s) && s.topProviderName, w: () => 0.9, t: (s) => `Your most trusted advisor this year: ${s.topProviderName}. It knows things about you that nobody else does, mostly typos.`, stat: (s) => (fin(s.topProviderShare) ? `${F.fmtPct(s.topProviderShare)} ${s.topProviderName}` : s.topProviderName) },
  { id: "gen-faith", level: 1, when: (s) => s.prompts >= 1, w: () => 0.8, t: (s, f) => `${f.plural(s.prompts, "message")} to AI this year. Each one a tiny act of faith.`, stat: lowStat },
  { id: "gen-peak-hour", level: 1, when: (s) => fin(s.peakHour), w: () => 0.9, t: (s, f) => `Your peak hour is ${f.fmtHour(s.peakHour)}. That is when the magic happens. Or the ${coder(s) ? "bugs" : "typos"}. Usually both.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "gen-not-busy", level: 1, when: (s) => s.replies >= 1 && s.rateLimits === 0, w: () => 0.8, t: (s, f) => `Your AI replied ${f.plural(s.replies, "time")} this year. Not once did it say it was too busy for you.`, stat: (s, f) => `${f.fmtNum(s.replies)} replies` },
  { id: "gen-too-many", level: 1, when: (s) => s.replies >= 1 && s.rateLimits >= 1, w: () => 1, t: (s, f) => `Your AI replied ${f.plural(s.replies, "time")} this year. Only ${f.plural(s.rateLimits, "time")} did it say "too many requests".`, stat: (s, f) => `${f.fmtNum(s.replies)} replies` },
  { id: "gen-made-sense", level: 2, when: (s) => s.prompts >= 1, w: () => 1, t: (s, f) => `${f.plural(s.prompts, "message")}. Every single one of them made sense to you at the time.`, stat: lowStat },
  { id: "gen-friends-will-see", level: 3, when: (s) => any(s), w: () => 0.8, t: () => "We read the numbers so your friends do not have to. They will see this card anyway. That is the point.", stat: lowStat },
  { id: "gen-least-favourite", level: 1, when: (s) => s.peakDowName && any(s), w: () => 1, t: (s) => `Your AI's least favourite day of the week: ${s.peakDowName}. It is your busiest.`, stat: (s) => `busiest weekday: ${s.peakDowName}` },
  { id: "gen-tabs", level: 1, when: (s) => s.conversations >= 50, w: () => 1, t: (s, f) => `${f.fmtNum(s.conversations)} conversations with AI. You open them like browser tabs: confidently, and in large numbers.`, stat: (s, f) => `${f.fmtNum(s.conversations)} conversations` },
  { id: "gen-listening", level: 1, when: (s) => tokRec(s) && s.prompts >= 10 && typedChars(s) > 0 && s.output / (typedChars(s) / 4) >= 5, w: (s) => ramp(s.output / (typedChars(s) / 4), 5, 200, 1.2, 4), t: (s, f) => `For every word you typed, your AI wrote about ${f.fmtNum(s.output / (typedChars(s) / 4))} back. Conversations with you are mostly listening.`, stat: (s, f) => `${f.fmtTokens(s.output)} output tokens` },
  { id: "gen-character", level: 2, when: (s) => any(s) && s.activeDays >= 2, w: () => 0.8, t: (s, f) => `${f.fmtNum(s.activeDays)} days of evidence. We did not need all of it. We read all of it anyway.`, stat: (s, f) => `${f.fmtNum(s.activeDays)} active days` },
  { id: "gen-l4-classified", level: 4, form: "file", when: (s) => any(s), w: () => 1.2, t: (s, f) => `THIS DOCUMENT IS CLASSIFIED. Contents: one year, ${f.plural(Math.max(s.prompts, s.replies), s.prompts > 0 ? "message" : "reply", s.prompts > 0 ? "messages" : "replies")}, one subject who should know better. Distribution: you, and whoever you show this to.`, stat: lowStat },
  { id: "gen-l4-redacted", level: 4, form: "file", when: (s) => any(s) && fin(s.peakHour), w: () => 1, t: (s, f) => `SUBJECT PROFILE: Most active at ${f.fmtHour(s.peakHour)}${s.peakDowName ? ` on ${s.peakDowName}s` : ""}. Known associates: ${s.topProviderName ?? "[REDACTED]"}. Motive: [REDACTED]. Opportunity: plenty.`, stat: (s, f) => `peak hour: ${f.fmtHour(s.peakHour)}` },
  { id: "gen-l4-sources", level: 4, form: "file", when: (s) => s.sourceCount >= 2, w: () => 1.5, t: (s, f) => `SOURCES AND METHODS: Evidence gathered from ${f.fmtNum(s.sourceCount)} separate locations on subject's machine. Subject did not think we would look there. We looked there.`, stat: (s, f) => `${f.fmtNum(s.sourceCount)} sources read` },
]);

// Variant groups for near-twins defined in different sections.
for (const r of ROASTS) if (r.id === "code-annex" || r.id === "fd-annex") r.g = "everything";
