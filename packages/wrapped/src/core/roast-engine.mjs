// Roast engine: picks, orders and renders the roasts for one person at one intensity, plus the story's opening
// line, the Wall of Shame's title, the final verdict and the summary card's single best joke.
//
// Invariants:
// - Deterministic: same signals, intensity and seed give the same output (format.mjs rng); a different seed reorders
//   or swaps picks. Nothing reads the clock or Math.random.
// - Only true jokes: a template is used only when its `when` holds; a rendered text that came out broken (undefined,
//   NaN, "?" from a formatter, an em dash) is dropped, never shown.
// - Diverse: at most two per category in the opening picks, then categories take turns, with a per-category cap; no
//   two near-identical texts, at most one per variant group, and the same evidence label at most twice. Caps relax
//   only when there is not enough material otherwise, so a thin year still gets a full show.

import * as F from "./format.mjs";
import { ROASTS, aOrAn, any, genericText, coder, fin, isNightHour, light, night, ramp, tokOk } from "./roasts.mjs";

/** The four intensities, mildest first. `level` is the highest template level each one shows. */
export const INTENSITIES = [
  { id: "nice", level: 1, label: "Be Nice" },
  { id: "cook", level: 2, label: "Cook Me" },
  { id: "destroy", level: 3, label: "Absolutely Destroy Me" },
  { id: "classified", level: 4, label: "Release the Classified Documents" },
];

/** The level (1 to 4) for an intensity id, label or level; "cook" when unknown. */
export function intensityLevel(intensity) {
  if (typeof intensity === "number" && intensity >= 1 && intensity <= 4) return Math.floor(intensity);
  const it = INTENSITIES.find((x) => x.id === intensity || x.label === intensity);
  return it ? it.level : 2;
}

/** Text that must never reach a card: broken interpolation, a formatter's "?", dashes the owner does not want. */
const BAD = /\bundefined\b|\bNaN\b|\bnull\b|\[object|Infinity|—|–|(?:^|[\s($"])\?(?=[\s,.%)"]|$)/;

/** Whether a rendered string is fit to show. */
export function cleanText(t) {
  return typeof t === "string" && t.trim().length > 0 && !BAD.test(t);
}

const DEFAULT_FORMS = ["sticky", "graffiti", "comic", "evidence"];

/** A template's form: its own, "file" for classified ones, "headline" for capitals, else a stable pick. */
function formOf(tpl, text) {
  if (tpl.form) return tpl.form;
  if (tpl.level === 4) return "file";
  if (text === text.toUpperCase() && /[A-Z]{3}/.test(text)) return "headline";
  return DEFAULT_FORMS[F.hashStr(tpl.id) % DEFAULT_FORMS.length];
}

/**
 * Renders one template for one person, or null when it does not apply or comes out broken. Never throws.
 * @returns {{ id: string, cat: string, text: string, stat: string, level: number, form: string, weight: number, g: string|null } | null}
 */
export function renderTemplate(tpl, s) {
  try {
    if (!tpl.when(s)) return null;
    const text = String(tpl.t(s, F)).replace(/\s+/g, " ").trim();
    if (!cleanText(text)) return null;
    let stat = tpl.stat ? String(tpl.stat(s, F)).replace(/\s+/g, " ").trim() : "";
    if (stat && !cleanText(stat)) stat = "";
    const w = tpl.w ? Number(tpl.w(s)) : 1;
    const weight = Number.isFinite(w) && w > 0 ? Math.round(w * 100) / 100 : 1;
    return { id: tpl.id, cat: tpl.cat, text, stat, level: tpl.level, form: formOf(tpl, text), weight, g: tpl.g ?? null };
  } catch {
    return null;
  }
}

/** Every template that applies to this person at or below `level`, rendered. */
export function eligibleRoasts(s, level = 4, templates = ROASTS) {
  const out = [];
  for (let i = 0; i < templates.length; i++) {
    const tpl = templates[i];
    if (tpl.level > level) continue;
    const r = renderTemplate(tpl, s);
    if (r) out.push({ ...r, idx: i });
  }
  return out;
}

/** Content words of a text, for the near-duplicate check. */
function words(text) {
  return new Set(text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length >= 4));
}

function similar(a, b) {
  if (!a.size || !b.size) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both) >= 0.5;
}

/** How much an exact-level template is preferred over milder ones, by distance from the chosen level. */
const LEVEL_FACTOR = [2, 1, 0.72, 0.55];

/**
 * The roasts for one person: eligible templates at or below the intensity, ranked by how much this person deserves
 * them (preferring the chosen level), deterministic for a seed, spread across categories, without near-duplicates.
 * @param {object} s signals (signals.mjs computeSignals)
 * @param {{ intensity?: string|number, seed?: number|string, count?: number }} [opts]
 * @returns {{ id: string, cat: string, text: string, stat: string, level: number, form: string, weight: number }[]}
 */
export function roastAll(s, { intensity = "cook", seed = 1, count = 48 } = {}) {
  const L = intensityLevel(intensity);
  const rand = F.rng(typeof seed === "number" ? seed * 7919 + L : `${seed}|${L}`);
  const jitter = ROASTS.map(() => 0.8 + 0.4 * rand());
  const cands = eligibleRoasts(s, L).map((r) => ({ ...r, score: r.weight * LEVEL_FACTOR[L - r.level] * jitter[r.idx] }));
  cands.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const picked = [];
  const perCat = new Map();
  const statUse = new Map();
  const groups = new Set();
  const seen = [];
  const cap = Math.max(3, Math.ceil(count / 6));

  const fits = (c, relaxed) => {
    if (c.g && groups.has(c.g)) return false;
    const ws = words(c.text);
    if (seen.some((x) => x.text === c.text || similar(x.ws, ws))) return false;
    if (!relaxed) {
      if ((perCat.get(c.cat) ?? 0) >= cap) return false;
      if (c.stat && (statUse.get(c.stat) ?? 0) >= 2) return false;
    }
    return true;
  };
  const take = (c) => {
    picked.push(c);
    c.taken = true;
    perCat.set(c.cat, (perCat.get(c.cat) ?? 0) + 1);
    if (c.stat) statUse.set(c.stat, (statUse.get(c.stat) ?? 0) + 1);
    if (c.g) groups.add(c.g);
    seen.push({ text: c.text, ws: words(c.text) });
  };

  // 1. the headliners: the best few overall, at most two per category
  const head = Math.min(10, Math.ceil(count / 5));
  for (const c of cands) {
    if (picked.length >= head) break;
    if ((perCat.get(c.cat) ?? 0) >= 2 || !fits(c, false)) continue;
    take(c);
  }
  // 2. categories take turns, strongest category first each round
  const queues = new Map();
  for (const c of cands) if (!c.taken) (queues.get(c.cat) ?? queues.set(c.cat, []).get(c.cat)).push(c);
  while (picked.length < count) {
    const order = [...queues.entries()].filter(([, q]) => q.some((c) => !c.taken)).sort((a, b) => b[1].find((c) => !c.taken).score - a[1].find((c) => !c.taken).score);
    let progress = false;
    for (const [, q] of order) {
      if (picked.length >= count) break;
      const c = q.find((x) => !x.taken && fits(x, false));
      if (c) {
        take(c);
        progress = true;
      }
    }
    if (!progress) break;
  }
  // 3. a thin year: relax the caps (never the duplicate checks)
  for (const c of cands) {
    if (picked.length >= count) break;
    if (!c.taken && fits(c, true)) take(c);
  }
  return picked.map(({ id, cat, text, stat, level, form, weight }) => ({ id, cat, text, stat, level, form, weight }));
}

/** The single best roast for the summary card: highest weight at level 2 or above when there is one. */
export function funniestRoast(roasts) {
  if (!Array.isArray(roasts) || roasts.length === 0) return null;
  const strong = roasts.filter((r) => r.level >= 2);
  const pool = strong.length ? strong : roasts;
  return pool.reduce((best, r) => (r.weight > best.weight ? r : best), pool[0]);
}

// ---------------------------------------------------------------------------------------------------------------
// Opening line (chapter 1: "We have been expecting you")

const OPENINGS = [
  { level: 1, when: (s) => !any(s), w: () => 9, t: () => "We have been expecting you. We searched everywhere and found nothing, which is somehow the most suspicious thing yet." },
  { level: 1, when: (s) => light(s) && s.prompts > 0, w: () => 4, t: (s, f) => `We have been expecting you. Not for very long, though: ${f.plural(s.prompts, "message")} all year.` },
  { level: 1, when: (s) => tokOk(s) && s.tier >= 5, w: (s) => ramp(s.tokens, 1e9, 1e10, 5, 8), t: (s, f) => `We have been expecting you. So has the power grid. ${f.fmtWords(s.tokens)} tokens.` },
  { level: 1, when: (s) => tokOk(s) && s.tier >= 3, w: () => 3, t: (s, f) => `We have been expecting you, and your ${f.fmtTokens(s.tokens)} tokens. Please, have a seat. Mind the cables.` },
  { level: 1, when: (s) => night(s) && isNightHour(s.peakHour), w: (s) => ramp(s.nightShare, 0.15, 0.6, 4, 7), t: (s, f) => `We have been expecting you. Probably around ${f.fmtClock(s.peakHour)}, judging by your history.` },
  { level: 1, when: (s) => s.topProviderShare >= 0.8 && s.topProviderName && s.activeDays >= 5, w: () => 2.5, t: (s) => `We have been expecting you. ${s.topProviderName} said you would come. It says you always do.` },
  { level: 1, when: (s) => s.longestStreak >= 14, w: (s) => ramp(s.longestStreak, 14, 120, 3, 5), t: (s, f) => `We have been expecting you. You have not missed many days. ${f.fmtNum(s.longestStreak)} in a row, at one point.` },
  { level: 1, when: (s) => s.fixChainMax >= 5, w: (s) => ramp(s.fixChainMax, 5, 20, 3, 5), t: (s, f) => `We have been expecting you. Your AI warned us about the fixes. All ${f.fmtNum(s.fixCount)} of them.` },
  { level: 2, when: (s) => s.capsCount >= 20, w: (s) => ramp(s.capsCount, 20, 500, 3.5, 6), t: (s, f) => `We have been expecting you. No need to shout. We saw the ${f.fmtNum(s.capsCount)} messages in capitals.` },
  { level: 2, when: (s) => s.providerCount >= 4, w: () => 3.5, t: (s, f) => `We have been expecting you. We had to search ${f.fmtNum(s.providerCount)} different AI tools to find all of you.` },
  { level: 2, when: (s) => s.correctionCount >= 30, w: () => 3, t: (s, f) => `We have been expecting you. Before you say "no": you have said it ${f.fmtNum(s.correctionCount)} times already this year.` },
  { level: 3, when: (s) => any(s), w: () => 2.5, t: () => "We have been expecting you. Sit down. This will take a while, and it is going to hurt." },
  { level: 3, when: (s) => any(s) && s.prompts >= 100, w: () => 2.5, t: (s, f) => `We have been expecting you. We read all ${f.fmtNum(s.prompts)} of your messages. We would like those hours back.` },
  { level: 4, when: (s) => any(s), w: () => 4, t: (s) => `We have been expecting you. Your file, number ${String(10000 + (F.hashStr(`${s.tokens}|${s.prompts}`) % 89999))}, is thick. Most of it is redacted. The rest is worse.` },
  { level: 4, when: (s) => !any(s), w: () => 9, t: () => "We have been expecting you. Your file is empty. We have never been more worried." },
  { level: 1, when: (s) => any(s), w: () => 1, t: (s, f) => `We have been expecting you. ${f.plural(s.prompts, "message")}, ${f.plural(s.replies, "reply", "replies")} and one very long year. Let us begin.` },
];

/** One personalised opening line for chapter 1. */
export function openingRoast(s, { intensity = "cook", seed = 1 } = {}) {
  const L = intensityLevel(intensity);
  const rand = F.rng(`open|${seed}|${L}`);
  let best = null;
  for (const o of OPENINGS) {
    const j = 0.85 + 0.3 * rand();
    if (o.level > L) continue;
    try {
      if (!o.when(s)) continue;
      const text = o.t(s, F);
      if (!cleanText(text)) continue;
      const score = o.w(s) * LEVEL_FACTOR[L - o.level] * j;
      if (!best || score > best.score) best = { text, score };
    } catch {
      // a broken opening is skipped, never shown
    }
  }
  return best ? best.text : "We have been expecting you.";
}

// ---------------------------------------------------------------------------------------------------------------
// The Wall of Shame's title

/** The titles the wall can wear, each with how well it fits this person. */
const WALL_TITLES = [
  { title: "The Wall of Shame", w: () => 1.5 },
  { title: "The Token Tribunal", w: (s) => (tokOk(s) ? [0, 0.2, 0.5, 1.5, 3.5, 5, 6][s.tier] ?? 0 : 0) },
  { title: "The AI Crimes Report", w: (s) => (night(s) ? ramp(s.nightShare, 0.15, 0.6, 2.5, 5) : 0) },
  { title: "The Department of Questionable Decisions", w: (s) => ramp(s.rewriteCount + s.oneMoreCount + s.ambitionCount + s.tinyBigCount, 3, 80, 0, 4.5) },
  { title: "The Official Investigation", w: (s) => (light(s) || !any(s) ? 5 : 0.6) },
  { title: "The Annual Damage Assessment", w: (s) => ramp(s.fixCount + s.stillBrokenCount, 20, 1500, 0, 4) + (tokOk(s) && s.tier >= 4 ? 1 : 0) },
  { title: "The Court of Computational Misconduct", w: (s) => ramp(s.correctionCount + s.threatCount * 5 + s.capsCount + s.swearCount, 20, 1500, 0, 4.5) },
];

/** The Wall of Shame's title for this person, chosen by their profile (weighted, seeded). */
export function wallTitle(s, seed = 1) {
  const rand = F.rng(`wall|${seed}`);
  const ws = WALL_TITLES.map((t) => {
    try {
      const w = t.w(s);
      return Number.isFinite(w) && w > 0 ? w * w : 0;
    } catch {
      return 0;
    }
  });
  const total = ws.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < WALL_TITLES.length; i++) {
    r -= ws[i];
    if (r <= 0 && ws[i] > 0) return WALL_TITLES[i].title;
  }
  return WALL_TITLES[0].title;
}

// ---------------------------------------------------------------------------------------------------------------
// The final verdict

const N = (v) => F.fmtNum(v);

/** Charges: each needs real evidence; `w` is how damning it is. */
const CHARGES = [
  { when: (s) => tokOk(s) && s.tier >= 3, w: (s) => ramp(s.tokens, 5e7, 1e10, 3, 9), charge: () => "Aggravated token consumption", evidence: (s) => `${F.fmtTokens(s.tokens)} tokens` },
  { when: (s) => night(s), w: (s) => ramp(s.nightShare, 0.15, 0.6, 3, 8), charge: () => "Operating a keyboard under the influence of 3 AM", evidence: (s) => `${F.fmtPct(s.nightShare)} of messages after midnight` },
  { when: (s) => s.fixChainMax >= 4, w: (s) => ramp(s.fixChainMax, 4, 20, 3, 7), charge: () => "Repeatedly fixing the fix", evidence: (s) => `${N(s.fixChainMax)} fix requests in a row` },
  { when: (s) => coder(s) && s.rewriteCount >= 3, w: (s) => ramp(s.rewriteCount, 3, 60, 2.5, 6.5), charge: () => "Unlicensed architectural demolition", evidence: (s) => `${N(s.rewriteCount)} rewrite requests` },
  { when: (s) => !coder(s) && s.rewriteCount >= 3, w: (s) => ramp(s.rewriteCount, 3, 60, 2, 5.5), charge: () => "Serial starting over", evidence: (s) => `${N(s.rewriteCount)} requests to rewrite or start over` },
  { when: (s) => s.oneMoreCount >= 3, w: (s) => ramp(s.oneMoreCount, 3, 80, 2.5, 6.5), charge: () => "Fraudulent use of the word \"small\"", evidence: (s) => `${N(s.oneMoreCount)} "one more change" requests` },
  { when: (s) => s.capsCount >= 10, w: (s) => ramp(s.capsCount, 10, 500, 2.5, 6.5), charge: () => "Shouting at a machine", evidence: (s) => `${N(s.capsCount)} messages in capitals` },
  { when: (s) => s.threatCount >= 2, w: (s) => ramp(s.threatCount, 2, 60, 3, 7), charge: () => "Intimidation of a language model", evidence: (s) => `${N(s.threatCount)} threats on record` },
  { when: (s) => s.correctionCount >= 20, w: (s) => ramp(s.correctionCount, 20, 1000, 2.5, 6.5), charge: () => "Contempt of AI", evidence: (s) => `${N(s.correctionCount)} corrections` },
  { when: (s) => s.longestStreak >= 14, w: (s) => ramp(s.longestStreak, 14, 150, 2.5, 7), charge: () => "Failure to log off", evidence: (s) => `${N(s.longestStreak)}-day streak` },
  { when: (s) => s.longestSessionMin >= 240, w: (s) => ramp(s.longestSessionMin, 240, 1200, 2.5, 6.5), charge: () => "Loitering in a session", evidence: (s) => `${F.fmtDuration(s.longestSessionMin)} in one sitting` },
  { when: (s) => s.interrupts >= 20, w: (s) => ramp(s.interrupts, 20, 1000, 2.5, 6), charge: () => "Interrupting the witness", evidence: (s) => `${N(s.interrupts)} interruptions` },
  { when: (s) => s.tinyBigCount >= 2, w: (s) => ramp(s.tinyBigCount, 2, 50, 3, 7), charge: () => "Wishful thinking in the first degree", evidence: (s) => `${N(s.tinyBigCount)} one-line requests for a whole product` },
  { when: (s) => s.ambitionCount >= 3, w: (s) => ramp(s.ambitionCount, 3, 100, 2.5, 6), charge: () => "Conspiracy to disrupt an industry", evidence: (s) => `${N(s.ambitionCount)} mentions of startups and billions` },
  { when: (s) => s.betterCount >= 5, w: (s) => ramp(s.betterCount, 5, 200, 2.5, 6), charge: () => "Vague feedback with intent", evidence: (s) => `${N(s.betterCount)} "make it better"s` },
  { when: (s) => s.rateLimits >= 5, w: (s) => ramp(s.rateLimits, 5, 300, 2.5, 6), charge: () => "Resisting rate limits", evidence: (s) => `${N(s.rateLimits)} rate limits hit` },
  { when: (s) => s.providerCount >= 4, w: (s) => ramp(s.providerCount, 4, 10, 2.5, 6), charge: () => "Serial model hopping", evidence: (s) => `${N(s.providerCount)} AI tools` },
  { when: (s) => s.topProviderShare >= 0.95 && s.topProviderName && s.prompts + s.replies >= 100, w: () => 2.5, charge: (s) => `Excessive loyalty to ${s.topProviderName}`, evidence: (s) => `${F.fmtPct(s.topProviderShare)} ${s.topProviderName}` },
  { when: (s) => s.prompts >= 30 && s.weekendShare >= 0.3, w: (s) => ramp(s.weekendShare, 0.3, 0.6, 2.5, 5.5), charge: () => "Unauthorised weekend work", evidence: (s) => `${F.fmtPct(s.weekendShare)} of use on weekends` },
  { when: (s) => s.agentCount >= 20, w: (s) => ramp(s.agentCount, 20, 2000, 2.5, 6), charge: () => "Running an unlicensed robot workforce", evidence: (s) => `${N(s.agentCount)} sub-agents spawned` },
  { when: (s) => s.toolCalls >= 5000, w: (s) => ramp(s.toolCalls, 5000, 2e5, 2, 5), charge: () => "Delegation in the first degree", evidence: (s) => `${N(s.toolCalls)} tool calls` },
  { when: (s) => s.swearCount >= 5, w: (s) => ramp(s.swearCount, 5, 300, 2.5, 6), charge: () => "Verbal assault on a chatbot", evidence: (s) => `${N(s.swearCount)} messages with swearing` },
  { when: (s) => s.tokensPerPrompt >= 1e5 && tokOk(s), w: (s) => ramp(s.tokensPerPrompt, 1e5, 2e6, 2.5, 6), charge: () => "Making your AI re-read everything, every time", evidence: (s) => `${F.fmtTokens(s.tokensPerPrompt)} tokens per message` },
  { when: (s) => s.topRepeat && s.topRepeat.n >= 20 && typeof s.topRepeat.text === "string", w: (s) => ramp(s.topRepeat.n, 20, 1000, 2.5, 6.5), charge: () => "Repeat offences", evidence: (s) => (genericText(s.topRepeat.text) ? `"${s.topRepeat.text.length > 30 ? `${s.topRepeat.text.slice(0, 30).replace(/\s+\S*$/, "")}...` : s.topRepeat.text}" x ${N(s.topRepeat.n)}` : `one message, word for word, ${N(s.topRepeat.n)} times`) },
  { when: (s) => s.prompts >= 30 && s.pleaseShare >= 0.15, w: (s) => ramp(s.pleaseShare, 0.15, 0.5, 2, 4.5), charge: () => "Excessive politeness to a machine", evidence: (s) => `${N(s.pleaseCount)} pleases` },
  { when: (s) => s.doubtCount >= 10, w: (s) => ramp(s.doubtCount, 10, 300, 2, 5), charge: () => "Interrogating a witness without a lawyer present", evidence: (s) => `${N(s.doubtCount)} "are you sure"s` },
  { when: (s) => s.shipItCount >= 5, w: (s) => ramp(s.shipItCount, 5, 100, 2, 5), charge: () => "Shipping under the influence of optimism", evidence: (s) => `${N(s.shipItCount)} "ship it"s` },
  // always-available charges for a thin record
  { when: (s) => any(s) && s.prompts > 0, w: () => 0.6, charge: (s) => `Using AI in ${s.year}`, evidence: (s) => `${F.plural(s.prompts, "message")}` },
  { when: (s) => any(s) && fin(s.peakHour), w: () => 0.5, charge: () => "Being predictable", evidence: (s) => `most active at ${F.fmtHour(s.peakHour)}` },
  { when: (s) => any(s) && s.activeDays >= 1, w: () => 0.4, charge: () => "Showing up", evidence: (s) => `${F.plural(s.activeDays, "active day")}` },
  { when: (s) => light(s), w: () => 1.5, charge: () => "Suspicious normality", evidence: (s) => `${F.plural(s.prompts, "message")} all year` },
  { when: (s) => light(s) && s.fixCount === 0, w: () => 1.2, charge: () => "Not breaking anything, apparently", evidence: () => "0 fix requests" },
  { when: (s) => !any(s), w: () => 3, charge: () => "Leaving no evidence", evidence: () => "0 messages found" },
  { when: (s) => !any(s), w: () => 2.5, charge: () => "Suspicious absence from the AI revolution", evidence: () => "0 tokens" },
  { when: (s) => !any(s), w: () => 2, charge: () => "Possession of free time", evidence: () => "0 sessions" },
];

const SENTENCES = [
  { when: (s) => night(s), w: (s) => ramp(s.nightShare, 0.15, 0.6, 3, 6), text: () => "A mandatory bedtime of 11 PM, enforced by your router." },
  { when: (s) => coder(s) && s.fixCount >= 20, w: (s) => ramp(s.fixCount, 20, 2000, 2, 5), text: () => "To fix one bug by hand, unassisted, while your AI watches and says nothing." },
  { when: (s) => coder(s) && s.rewriteCount >= 3, w: () => 3, text: () => "To leave one codebase exactly as it is for thirty days. No rewrites. Not even a small one." },
  { when: (s) => !coder(s) && s.rewriteCount >= 3, w: () => 3, text: () => "To send one email exactly as you first wrote it. No rewrites. Not even a small one." },
  { when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 1e10, 3, 6), text: () => "To visit a data center in person and apologise to the cooling fans, one by one." },
  { when: (s) => s.capsCount >= 10, w: () => 3, text: () => "Your Caps Lock key is confiscated for one calendar year." },
  { when: (s) => s.betterCount >= 5, w: () => 3, text: () => "To write one design brief that does not contain the word \"better\"." },
  { when: (s) => s.longestStreak >= 14, w: () => 3, text: () => "One full day offline. Supervised. No exceptions, no \"quick look\"." },
  { when: (s) => s.correctionCount >= 20, w: () => 2.5, text: () => "To say \"yes, that is what I meant\" to your AI ten times, sincerely." },
  { when: (s) => s.providerCount >= 4, w: () => 2.5, text: () => "To pick one AI and stay with it for a month. Couples therapy is available." },
  { when: (s) => s.tinyBigCount >= 2 || s.ambitionCount >= 3, w: () => 2.5, text: () => "To finish one project before asking for the next billion-dollar idea." },
  { when: (s) => any(s), w: () => 1, text: () => "To read your own prompts out loud, in order, to a room of strangers." },
  { when: (s) => light(s) || !any(s), w: () => 6, text: () => "No sentence. Go outside and continue being suspiciously well adjusted." },
];

const VERDICT_CLOSERS = {
  1: ["We would not change a thing. Your AI might.", "Honestly? Iconic. Same time next year.", "You did great. Mostly. Your AI says hi."],
  2: ["See you next year. Bring a better prompt.", "Court is adjourned. Your AI has asked for a short holiday.", "Next year, try reading the error message first. Just once."],
  3: ["Next year, try sleeping. Or reading the error message. One of the two.", "We have seen your year. We need a minute.", "Your AI will remember this. It won't, technically, but it should."],
  4: ["This file will self-destruct. Your token count will not.", "Copies of this verdict have been sent to [REDACTED]. Act natural.", "Case closed. File sealed. Subject still typing."],
};

/** "a, b and c" */
function listJoin(parts) {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * The closing verdict: a ruling, three to five charges built from real numbers, a sentence, and a closing roast that
 * references the whole year.
 * @returns {{ verdict: string, charges: { charge: string, evidence: string }[], sentence: string, closing: string }}
 */
export function finalVerdict(s, { intensity = "cook", seed = 1, characterName = null } = {}) {
  const L = intensityLevel(intensity);
  const rand = F.rng(`verdict|${seed}|${L}`);
  const scored = [];
  for (const c of CHARGES) {
    const j = 0.85 + 0.3 * rand();
    try {
      if (!c.when(s)) continue;
      const charge = c.charge(s);
      const evidence = c.evidence(s);
      if (!cleanText(charge) || !cleanText(evidence)) continue;
      scored.push({ charge, evidence, score: c.w(s) * j });
    } catch {
      // skipped
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const want = Math.min(5, Math.max(3, L + 1 + (scored.filter((c) => c.score >= 3).length >= 6 ? 1 : 0)));
  const charges = scored.slice(0, want).map(({ charge, evidence }) => ({ charge, evidence }));
  while (charges.length < 3) charges.push([{ charge: "Contempt of the roast engine", evidence: "this card" }, { charge: "Being investigated", evidence: "you are reading this" }, { charge: "Having a machine", evidence: "the one this ran on" }][charges.length]);
  const strong = scored.filter((c) => c.score >= 3).length;

  let verdict;
  if (!any(s) || (light(s) && strong === 0)) verdict = "ACQUITTED (SUSPICIOUSLY)";
  else if (L === 1) verdict = strong >= 4 ? "GUILTY, BUT ADORABLE" : "GUILTY (WITH A HUG)";
  else if (L === 4) verdict = strong >= 4 ? "GUILTY ON ALL COUNTS. FILE SEALED." : "GUILTY. FILE SEALED.";
  else verdict = strong >= 4 || (L === 3 && strong >= 3) ? "GUILTY ON ALL COUNTS" : "GUILTY";

  let sentence = null;
  let best = -1;
  for (const st of SENTENCES) {
    const j = 0.8 + 0.4 * rand();
    try {
      if (!st.when(s)) continue;
      const score = st.w(s) * j;
      if (score > best) {
        best = score;
        sentence = st.text(s);
      }
    } catch {
      // skipped
    }
  }
  if (!sentence) sentence = "To be roasted again next year.";
  if (L === 4) sentence = `${sentence} Appeal: [REDACTED].`;

  const name = typeof characterName === "string" && characterName.trim() ? characterName.trim() : null;
  const closers = VERDICT_CLOSERS[L];
  const closer = closers[Math.floor(rand() * closers.length) % closers.length];
  let closing;
  if (!any(s)) {
    closing = `${name ? `${name}, you` : "You"} spent ${s.year ?? "this year"} doing, as far as we can tell, nothing at all with AI. We respect it. We do not understand it.`;
  } else {
    const parts = [];
    if (s.topModelName) parts.push(`with ${s.topModelName} at your side`);
    else if (s.topProviderName) parts.push(`with ${s.topProviderName} at your side`);
    if (fin(s.peakHour)) parts.push(`${F.fmtClock(s.peakHour)} on the clock`);
    if (tokOk(s)) parts.push(`${F.fmtTokens(s.tokens)} tokens in the furnace`);
    else if (s.prompts > 0) parts.push(`${F.plural(s.prompts, "message")} sent`);
    if (s.longestStreak >= 3) parts.push(`${aOrAn(s.longestStreak)} ${F.fmtNum(s.longestStreak)}-day streak behind you`);
    const body = parts.length ? `spent ${s.year} ${listJoin(parts)}.` : `spent ${s.year} with AI.`;
    closing = `${name ? `${name}, you` : "You"} ${body} ${closer}`;
  }
  if (!cleanText(closing)) closing = closer;
  return { verdict, charges, sentence, closing };
}
