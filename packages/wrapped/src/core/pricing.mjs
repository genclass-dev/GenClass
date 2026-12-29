// API list prices, to say what a year of use would have cost at pay-as-you-go rates ("API-equivalent cost").
// Most people pay a subscription instead, so this is a measure of how much was used, never a bill.
//
// Prices are US$ per million tokens, read from the providers' own pricing pages on PRICES_AS_OF:
// - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (input, 5-minute and 1-hour cache writes,
//   cache reads, output; fast mode; Claude Haiku 5.5's higher prices for prompts over 100,000 tokens; the 1.1x
//   multiplier for US-only inference).
// - OpenAI: https://developers.openai.com/api/docs/pricing (input, cached input, output; reasoning tokens are billed
//   as output). The page says the GPT-5.4, 5.5, 5.6 and 6 families charge more above 272K input tokens and gives
//   gpt-5.4's rates (2x input, 2x cached, 1.5x output); the same ratios are assumed for the others in those families.
// - Google: https://aistudio.google.com/docs/pricing (input, output including thinking, context caching).
// Models the pages no longer list but that people used this year carry their last list price and `retired: true`.
// A model with no known price is never guessed: its tokens are counted and reported as unpriced.
//
// Invariants: pure functions, no I/O; the same reply always prices the same; a recorded cost (the tool's own number)
// always wins over a computed one.

export const PRICES_AS_OF = "2026-12-05";

export const PRICE_SOURCES = [
  { name: "Anthropic API pricing", url: "https://platform.claude.com/docs/en/about-claude/pricing" },
  { name: "OpenAI API pricing", url: "https://developers.openai.com/api/docs/pricing" },
  { name: "Google Gemini API pricing", url: "https://aistudio.google.com/docs/pricing" },
];

// Claude: [input, 5m write, 1h write, cache read, output]
const C = (i, w5, w1, r, o, extra = {}) => ({ vendor: "anthropic", in: i, w5, w1, read: r, out: o, ...extra });
const CLAUDE = {
  "fable-5-2": C(8, 10, 16, 0.2, 40, { fast: [16, 80] }),
  "mythos-5-2": C(8, 10, 16, 0.2, 40, { fast: [16, 80] }),
  "fable-5-1": C(10, 12.5, 20, 0.25, 50),
  "mythos-5-1": C(10, 12.5, 20, 0.25, 50),
  "fable-5": C(10, 12.5, 20, 1, 50),
  "mythos-5": C(10, 12.5, 20, 1, 50),
  "opus-5-5": C(4, 5, 8, 0.2, 20, { fast: [8, 40] }),
  "opus-5": C(5, 6.25, 10, 0.5, 25, { fast: [10, 50] }),
  "opus-4-8": C(5, 6.25, 10, 0.5, 25, { fast: [10, 50] }),
  "opus-4-7": C(5, 6.25, 10, 0.5, 25),
  "opus-4-6": C(5, 6.25, 10, 0.5, 25),
  "opus-4-5": C(5, 6.25, 10, 0.5, 25),
  "opus-4-1": C(15, 18.75, 30, 1.5, 75),
  "opus-4": C(15, 18.75, 30, 1.5, 75),
  "sonnet-5-5": C(2, 2.5, 4, 0.1, 10),
  "sonnet-5": C(2, 2.5, 4, 0.2, 10),
  "sonnet-4-6": C(3, 3.75, 6, 0.3, 15),
  "sonnet-4-5": C(3, 3.75, 6, 0.3, 15),
  "sonnet-4": C(3, 3.75, 6, 0.3, 15),
  "haiku-5-5": C(0.1, 0.125, 0.2, 0.01, 0.5, { long: { over: 100_000, in: 0.5, w5: 0.625, w1: 1, read: 0.05, out: 2.5 } }),
  "haiku-4-5": C(1, 1.25, 2, 0.1, 5),
  // retired before this year's price page; last list prices
  "sonnet-3-7": C(3, 3.75, 6, 0.3, 15, { retired: true }),
  "sonnet-3-5": C(3, 3.75, 6, 0.3, 15, { retired: true }),
  "haiku-3-5": C(0.8, 1, 1.6, 0.08, 4, { retired: true }),
  "haiku-3": C(0.25, 0.3, 0.5, 0.03, 1.25, { retired: true }),
  "opus-3": C(15, 18.75, 30, 1.5, 75, { retired: true }),
};

// OpenAI: [input, cached input, output]; long: the family charges more above 272K input tokens
const LONG_OAI = { over: 272_000, inX: 2, readX: 2, outX: 1.5 };
const O = (i, r, o, extra = {}) => ({ vendor: "openai", in: i, w5: i, w1: i, read: r ?? i, out: o, ...extra });
const OPENAI = {
  "gpt-6.2-astra": O(8, 0.4, 40, { longX: LONG_OAI }),
  "gpt-6.2-sol": O(2, 0.1, 10, { longX: LONG_OAI }),
  "gpt-6.1-sol": O(2, 0.1, 10, { longX: LONG_OAI }),
  "gpt-6.1-terra": O(1, 0.05, 5, { longX: LONG_OAI }),
  "gpt-6-astra": O(10, 1, 50, { longX: LONG_OAI }),
  "gpt-6-sol": O(2, 0.2, 10, { longX: LONG_OAI }),
  "gpt-6-luna": O(0.1, 0.01, 0.5, { longX: LONG_OAI }),
  "gpt-5.6-sol": O(5, 0.5, 30, { longX: LONG_OAI }),
  "gpt-5.6-terra": O(2, 0.2, 12, { longX: LONG_OAI }),
  "gpt-5.6-luna": O(0.2, 0.02, 1.2, { longX: LONG_OAI }),
  "gpt-5.5": O(5, 0.5, 30, { longX: LONG_OAI }),
  "gpt-5.5-pro": O(30, null, 180, { longX: LONG_OAI }),
  "gpt-5.4": O(2.5, 0.25, 15, { longX: LONG_OAI }),
  "gpt-5.4-pro": O(30, null, 180, { longX: LONG_OAI }),
  "gpt-5.4-mini": O(0.75, 0.075, 4.5, { longX: LONG_OAI }),
  "gpt-5.4-nano": O(0.2, 0.02, 1.25, { longX: LONG_OAI }),
  "gpt-5.3-codex": O(1.75, 0.175, 14),
  "gpt-5.2": O(1.75, 0.175, 14),
  "gpt-5.2-pro": O(21, null, 168),
  "gpt-5.1": O(1.25, 0.125, 10),
  "gpt-5": O(1.25, 0.125, 10),
  "gpt-5-mini": O(0.25, 0.025, 2),
  "gpt-5-nano": O(0.05, 0.005, 0.4),
  "gpt-5-pro": O(15, null, 120),
  "gpt-4.1": O(2, 0.5, 8),
  "gpt-4.1-mini": O(0.4, 0.1, 1.6),
  "gpt-4o": O(2.5, 1.25, 10),
  "gpt-4o-mini": O(0.15, 0.075, 0.6),
  "o3-pro": O(20, null, 80),
  o3: O(2, 0.5, 8),
};

// Gemini: [input, output, context caching]
const G = (i, o, r, extra = {}) => ({ vendor: "google", in: i, w5: i, w1: i, read: r, out: o, ...extra });
const GEMINI = {
  "gemini-4-carbon": G(4, 20, 0.2),
  "gemini-4-neon": G(3, 15, 0.15),
  "gemini-4-hydrogen": G(1.5, 7.5, 0.075),
  "gemini-4-argon": G(4, 20, 0.2),
  "gemini-3.8-flash": G(0.75, 3.75, 0.075),
  "gemini-3.6-flash": G(0.75, 3.75, 0.075),
  "gemini-3.5-flash-lite": G(0.3, 2.5, 0.03),
  "gemini-3.1-pro": G(2, 12, 0.2, { long: { over: 200_000, in: 4, w5: 4, w1: 4, read: 0.4, out: 18 } }),
  "gemini-3.1-flash-lite": G(0.25, 1.5, 0.025),
  "gemini-3-flash": G(0.5, 3, 0.05),
  "gemini-2.5-flash-lite": G(0.1, 0.4, 0.01),
  // no longer on the page; last list prices
  "gemini-3-pro": G(2, 12, 0.2, { retired: true, long: { over: 200_000, in: 4, w5: 4, w1: 4, read: 0.4, out: 18 } }),
  "gemini-2.5-pro": G(1.25, 10, 0.125, { retired: true, long: { over: 200_000, in: 2.5, w5: 2.5, w1: 2.5, read: 0.25, out: 15 } }),
  "gemini-2.5-flash": G(0.3, 2.5, 0.03, { retired: true }),
};

/** A model id as tools write it, reduced to the key the tables use (vendor prefixes, dates and suffixes removed). */
export function normalizeModel(id) {
  let s = String(id ?? "").trim().toLowerCase();
  s = s.replace(/\[[^\]]*\]$/, ""); // claude-opus-5-5[1m]
  s = s.replace(/^.*\//, ""); // anthropic/claude-..., models/gemini-...
  s = s.replace(/^(?:us|eu|apac|global|jp|au)\.anthropic\.|^anthropic\./, "");
  s = s.replace(/[@-]\d{8}$/, "").replace(/-v\d+(?::\d+)?$/, "").replace(/-latest$/, "");
  return s;
}

function claudeKey(s) {
  // claude-opus-4-5, claude-fable-5-2, claude-3-5-sonnet, claude-3-7-sonnet, claude-3-haiku, opus (alias)
  let m = s.match(/(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d+))?/);
  if (m) {
    const k = m[3] !== undefined && m[3].length === 1 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
    return CLAUDE[k] ? k : CLAUDE[`${m[1]}-${m[2]}`] ? `${m[1]}-${m[2]}` : null;
  }
  m = s.match(/claude-(\d)(?:[-.](\d))?-(opus|sonnet|haiku)/);
  if (m) {
    const k = m[2] ? `${m[3]}-${m[1]}-${m[2]}` : `${m[3]}-${m[1]}`;
    return CLAUDE[k] ? k : null;
  }
  return null;
}

function openaiKey(s) {
  if (OPENAI[s]) return { key: s, exact: true };
  // gpt-5.1-codex-max, gpt-5.2-codex, gpt-5-codex-mini, gpt-6.2-sol-2026-11-01
  const base = s.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (OPENAI[base]) return { key: base, exact: true };
  const v = base.match(/^(gpt-\d+(?:\.\d+)?)(.*)$/);
  if (v) {
    const [, fam, rest] = v;
    const size = /nano/.test(rest) ? "-nano" : /mini/.test(rest) ? "-mini" : /pro/.test(rest) ? "-pro" : "";
    const tier = rest.match(/-(sol|luna|terra|astra)/)?.[0] ?? "";
    for (const k of [`${fam}${tier}${size}`, `${fam}${tier}`, `${fam}${size}`, fam, size ? `gpt-5${size}` : null]) if (k && OPENAI[k]) return { key: k, exact: false };
  }
  const o = s.match(/^(o\d)(-pro)?/);
  if (o && OPENAI[o[0]]) return { key: o[0], exact: o[0] === s };
  return null;
}

function geminiKey(s) {
  const b = s.replace(/-(?:preview|exp)(?:-[\w-]*)?$/, "").replace(/-\d{3}$/, "");
  if (GEMINI[b]) return { key: b, exact: b === s || GEMINI[b] !== undefined };
  const m = b.match(/gemini-?(\d+(?:\.\d+)?)-?(pro|flash-lite|flash|carbon|neon|hydrogen|argon)/);
  if (m) {
    const k = `gemini-${m[1]}-${m[2]}`;
    if (GEMINI[k]) return { key: k, exact: false };
  }
  return null;
}

/**
 * The list price of a model, or null when it is not known. `exact` is false when the price is that of the closest
 * listed model (a "-codex" variant priced as its base model, say); `retired` when it is a last list price.
 */
export function priceOf(id) {
  const s = normalizeModel(id);
  if (!s) return null;
  if (/claude|opus|sonnet|haiku|fable|mythos/.test(s)) {
    const k = claudeKey(s);
    return k ? { key: `claude-${k}`, exact: true, ...CLAUDE[k] } : null;
  }
  if (/^gpt-|^o\d/.test(s)) {
    const r = openaiKey(s);
    return r ? { key: r.key, exact: r.exact, ...OPENAI[r.key] } : null;
  }
  if (/gemini/.test(s)) {
    const r = geminiKey(s);
    return r ? { key: r.key, exact: r.exact, ...GEMINI[r.key] } : null;
  }
  return null;
}

/**
 * What one reply costs at list prices, in US$. `u` has the reply's token counts (input = uncached input, cacheRead,
 * cacheWrite of which cacheWrite1h were 1-hour writes, output, reasoning) and optionally `speed` ("fast") and `geo`
 * ("us"). Returns null when the model has no known price.
 */
export function priceReply(price, u) {
  if (!price) return null;
  const input = u.input || 0;
  const read = u.cacheRead || 0;
  const write = u.cacheWrite || 0;
  const write1h = Math.min(write, u.cacheWrite1h || 0);
  const out = (u.output || 0) + (u.reasoning || 0);
  const prompt = input + read + write;
  let p = price;
  if (price.long && prompt > price.long.over) p = { ...price, ...price.long };
  else if (price.longX && prompt > price.longX.over) p = { ...price, in: price.in * price.longX.inX, w5: price.w5 * price.longX.inX, w1: price.w1 * price.longX.inX, read: price.read * price.longX.readX, out: price.out * price.longX.outX };
  if (u.speed === "fast" && price.fast) {
    // fast mode replaces input and output prices; cache multipliers apply on top (5m 1.25x, 1h 2x, read at the model's ratio)
    const [fi, fo] = price.fast;
    const k = fi / price.in;
    p = { ...p, in: fi, w5: price.w5 * k, w1: price.w1 * k, read: price.read * k, out: fo };
  }
  let usd = (input * p.in + (write - write1h) * p.w5 + write1h * p.w1 + read * p.read + out * p.out) / 1e6;
  if (u.geo === "us" && price.vendor === "anthropic") usd *= 1.1;
  return usd;
}

/** Every priced model's key, for tests and the methodology page. */
export function priceTable() {
  const rows = [];
  for (const [k, v] of Object.entries(CLAUDE)) rows.push({ key: `claude-${k}`, ...v });
  for (const [k, v] of Object.entries(OPENAI)) rows.push({ key: k, ...v });
  for (const [k, v] of Object.entries(GEMINI)) rows.push({ key: k, ...v });
  return rows;
}
