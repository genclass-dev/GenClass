// The core's front door: buildWrapped() turns WrappedData (model.mjs, made by the CLI's local scan or an imported
// export) into the view the story, the studio and the cards read. The CLI, the browser app and the tests all call
// this one function, so the terminal card and the web story can never disagree.
//
// Invariants:
// - Pure and deterministic for (data, intensity, seed). Runs in Node and in the browser (no Node APIs).
// - Everything said about the person comes from signals (signals.mjs) or the estimates (estimate.mjs). Quotes are the
//   collector's redacted candidates, used as-is, never written by us.
// - A roast or Wall of Shame item that repeats the person's own words (their most repeated message, phrases, topics,
//   project names) is marked `personal`, so the studio keeps it off public cards unless picked on purpose.

import { assignCharacter, characterInfo, CHARACTER_BY_ID, RARITY } from "./characters.mjs";
import { bill, environment } from "./estimate.mjs";
import * as F from "./format.mjs";
import { computeSignals } from "./signals.mjs";
import { providerInfo } from "./providers.mjs";
import { roastAll, openingRoast, wallTitle, finalVerdict, funniestRoast, INTENSITIES } from "./roast-engine.mjs";
import { awards as awardList, signatureAchievement } from "./awards.mjs";
import { reactiveLine, concernLevel, OPENERS } from "./loading.mjs";
import { captions as captionList } from "./captions.mjs";
import { testimony, WITNESSES } from "./witnesses.mjs";

export { fmtNum, fmtTokens, fmtWords, fmtPct, fmtMoney, fmtHour, fmtClock, fmtDuration, fmtDate, fmtShortDate, plural, tokenComparison, readingYears, hashStr } from "./format.mjs";
export { INTENSITIES, OPENERS, WITNESSES, RARITY, concernLevel };
export { computeSignals } from "./signals.mjs";
export { environment, bill } from "./estimate.mjs";

/** The story's thirteen chapters, in order. */
export const CHAPTERS = [
  { id: "intro", title: "We Have Been Expecting You" },
  { id: "damage", title: "The Damage" },
  { id: "coworker", title: "Your Favourite Artificial Coworker" },
  { id: "night", title: "The Night Shift" },
  { id: "chaos", title: "Your Year in Chaos" },
  { id: "invoice", title: "The Environmental Invoice" },
  { id: "quotes", title: "You Actually Said This" },
  { id: "shame", title: "The Wall of Shame" },
  { id: "awards", title: "The Annual Awards" },
  { id: "personality", title: "Your AI Personality" },
  { id: "reveal", title: "The Character Reveal" },
  { id: "verdict", title: "The Final Verdict" },
  { id: "wrapped", title: "Your Entire Year, Wrapped" },
];

const FORMS = ["headline", "sticky", "file", "evidence", "graffiti", "comic", "notice", "tweet"];
const FORM_TITLES = {
  headline: (i) => (i % 2 ? "BREAKING" : "EXTRA! EXTRA!"),
  sticky: () => "Note found on monitor",
  file: (i) => `CLASSIFIED FILE No. ${String(41 + i * 7).padStart(3, "0")}`,
  evidence: (i) => `EXHIBIT ${String.fromCharCode(65 + (i % 26))}`,
  graffiti: () => "Spotted on the server room wall",
  comic: () => "Meanwhile, in the data center",
  notice: () => "PUBLIC NOTICE",
  tweet: () => "Posted by your GPU",
};

/** The intensity entry for an id or a level; "cook" when unknown. */
export function intensityOf(x) {
  return INTENSITIES.find((i) => i.id === x || i.level === x) ?? INTENSITIES[1];
}

/** Words of the person's own that a roast may repeat: if a text contains one, it is personal. */
function personalNeedles(s, data) {
  const out = [];
  const add = (t) => {
    const v = typeof t === "string" ? t.trim().toLowerCase() : "";
    if (v.length >= 3) out.push(v.slice(0, 24));
  };
  add(s.topRepeat?.text);
  for (const p of (s.topPhrases ?? []).slice(0, 8)) add(Array.isArray(p) ? p[0] : p);
  for (const p of (data.projects ?? []).slice(0, 20)) add(p.name);
  return out;
}

const isPersonal = (r, needles) => r.cat === "topics" || needles.some((n) => r.text.toLowerCase().includes(n));

/**
 * Everything the story, the studio and the cards need. `intensity`: an INTENSITIES id ("nice", "cook", "destroy",
 * "classified"). `seed` changes which jokes are picked and how ties break; the same seed always gives the same view.
 * @param {object} data WrappedData
 * @param {{ intensity?: string, seed?: number }} [opts]
 */
export function buildWrapped(data, { intensity = "cook", seed } = {}) {
  const level = intensityOf(intensity);
  const s = computeSignals(data);
  const sd = seed ?? F.hashStr(`${s.year}|${s.tokens}|${s.prompts}|${s.topModel ?? ""}`);
  const money = bill(data);
  // the jokes quote the same cost the cards and the invoice show
  if (money?.ok && money.usd > 0) s.apiCost = money.usd;
  const env = environment(data);
  const needles = personalNeedles(s, data);

  const a = assignCharacter(s, sd);
  const info = characterInfo(a.character);
  const character = {
    ...info,
    rarityLabel: RARITY[info.rarity]?.label ?? info.rarity,
    rarityColor: RARITY[info.rarity]?.color ?? "#999",
    title: a.title,
    traits: a.traits,
    stats: a.stats.map((x) => ({ key: x.key, label: x.label, value: x.value, display: x.display ?? null, basis: x.basis })),
    score: a.score,
    // only characters this year actually unlocked (the fallback fillers would contradict a heavy year)
    runnersUp: a.runnersUp.filter((id) => (CHARACTER_BY_ID[id]?.score(s) ?? 0) > 0).map((id) => ({ id, name: CHARACTER_BY_ID[id].name })),
  };

  const roasts = roastAll(s, { intensity: level.id, seed: sd, count: 60 }).map((r) => ({ ...r, personal: isPersonal(r, needles) }));
  const shame = roasts.slice(0, 24).map((r, i) => {
    const form = r.form ?? FORMS[i % FORMS.length];
    return { id: `w-${r.id}`, roastId: r.id, form, title: FORM_TITLES[form]?.(i) ?? "EVIDENCE", text: r.text, stat: r.stat, cat: r.cat, personal: r.personal };
  });

  const quoteIds = new Set((data.quotes ?? []).map((q) => q.id));
  const aw = awardList(s, data, { seed: sd })
    .filter((x) => !x.quoteId || quoteIds.has(x.quoteId))
    .map((x) => ({ id: x.id, title: x.title, winner: x.winner, blurb: x.blurb, stat: x.stat ?? null, quoteId: x.quoteId ?? null, text: [x.winner, x.blurb].filter(Boolean).join(". ").replace(/\.\./g, "."), personal: !!x.quoteId }));

  const sig = signatureAchievement(s);
  const achievements = achievementList(s, money, env, sig);
  const v = finalVerdict(s, { intensity: level.id, seed: sd, characterName: character.name });
  const funny = funniestRoast(roasts.filter((r) => !r.personal)) ?? roasts.find((r) => !r.personal) ?? null;

  return {
    v: 1,
    year: s.year,
    seed: sd,
    intensity: level.id,
    data,
    s,
    money,
    env,
    character,
    opening: openingRoast(s, { intensity: level.id, seed: sd }),
    roasts,
    funniest: funny,
    wallTitle: wallTitle(s, sd),
    shame,
    witnesses: testimony(s, { seed: sd, intensity: level.id }),
    awards: aw,
    achievements,
    signature: sig,
    quotes: (data.quotes ?? []).map((q) => ({ id: q.id, text: q.text, cat: q.cat, ts: q.ts ?? null, provider: q.provider ?? null })),
    verdict: v?.closing ?? null,
    verdictFull: v,
    captions: captionList(s, { character, intensity: level.id, seed: sd }),
    notes: coverageNotes(data, s, money, env),
  };
}

/** Achievements for the studio and the card: the signature one first, then the other milestones the data proves. */
function achievementList(s, money, env, sig) {
  const out = [];
  const add = (id, title, text) => {
    if (!out.some((x) => x.title === title)) out.push({ id, title, text });
  };
  if (sig?.title) add("signature", sig.title, sig.text ?? "");
  const tok = s.tokens ?? 0;
  if (!s.tokensMissing) {
    for (const [min, name] of [[1e10, "Ten Billion Token Club"], [1e9, "Billion Token Club"], [1e8, "Hundred Million Club"], [1e7, "Ten Million Club"], [1e6, "Millionaire (Tokens Only)"]]) {
      if (tok >= min) {
        add(`tok-${min}`, name, `${F.fmtTokens(tok)} tokens in ${s.year}.`);
        break;
      }
    }
  }
  if (s.longestStreak >= 7) add("streak", `${F.fmtNum(s.longestStreak)}-Day Streak`, `${F.fmtNum(s.longestStreak)} days in a row with AI.`);
  if (s.activeDays >= 100) add("days", "Showed Up", `AI on ${F.fmtNum(s.activeDays)} different days.`);
  if (s.lateShare !== null && s.lateShare >= 0.25) add("night", "Night Shift Veteran", `${F.fmtPct(s.lateShare)} of activity after 10 PM.`);
  if (s.ultraMarathons > 0) add("marathon", "Ultramarathon Session", `${F.fmtNum(s.ultraMarathons)} sessions with 8+ active hours.`);
  else if (s.longestSessionMin >= 180) add("marathon", "Marathon Session", `Longest session: ${F.fmtDuration(s.longestSessionMin)}.`);
  if (s.providerCount >= 4) add("poly", "Polyglot", `${F.fmtNum(s.providerCount)} different AI tools.`);
  if (s.modelCount >= 10) add("models", "Model Collector", `${F.fmtNum(s.modelCount)} models tried.`);
  if (s.toolCalls >= 10_000) add("tools", "Tool Wrangler", `${F.fmtTokens(s.toolCalls)} tool calls.`);
  if (s.topProviderShare !== null && s.topProviderShare >= 0.9 && s.topProviderName) add("loyal", "Ride or Die", `${F.fmtPct(s.topProviderShare)} of it in ${s.topProviderName}.`);
  if (s.pleaseShare >= 0.1) add("polite", "Diplomatic Immunity", `Said please in ${F.fmtPct(s.pleaseShare)} of messages.`);
  if (money?.ok && money.usd >= 1000) add("spend", "Patron of the Compute Arts", `${F.fmtMoney(money.usd)} at API list prices.`);
  if (s.prompts > 0 && s.prompts < 100) add("touch-grass", "Touched Grass", `Only ${F.fmtNum(s.prompts)} messages all year.`);
  return out.slice(0, 10);
}

/** Honest notes about coverage: what was estimated, missing or unpriced. Shown in the story and the CLI. */
function coverageNotes(data, s, money, env) {
  const notes = [];
  const est = (data.providers ?? []).filter((p) => p.tokenSource === "estimated").map((p) => providerInfo(p.id).name);
  const none = (data.providers ?? []).filter((p) => p.tokenSource === "none").map((p) => providerInfo(p.id).name);
  if (est.length) notes.push(`Token counts for ${est.join(", ")} are estimated from text length (about 4 characters a token).`);
  if (none.length) notes.push(`${none.join(", ")} keep no token counts, so their messages count but their tokens do not.`);
  if (money && !money.ok) notes.push("Cost: not enough priced usage to estimate.");
  else if (money?.unpricedTokens > 0) notes.push(`${F.fmtTokens(money.unpricedTokens)} tokens are from models without a public price and are not in the cost.`);
  if (env && !env.ok && env.reason) notes.push(`Environment: ${env.reason}`);
  if (!s.firstTs || !s.lastTs) notes.push("No dated activity found.");
  for (const n of data.notes ?? []) if (typeof n === "string") notes.push(n);
  return notes;
}

/** One loading-screen line for a progress report; `tick` rotates the line every few seconds. */
export function loadingLine(progress, tick = 0) {
  try {
    return reactiveLine(progress, tick);
  } catch {
    return OPENERS[tick % OPENERS.length];
  }
}

/**
 * Two public artifacts compared on the stats both people chose to share. Never a ranking against anyone else.
 * Returns [{ key, a, b, winner: "a" | "b" | "tie" | null }].
 */
export function compareShared(a, b) {
  const out = [];
  for (const k of Object.keys(a?.stats ?? {})) {
    if (b?.stats?.[k] === undefined) continue;
    const x = a.stats[k];
    const y = b.stats[k];
    const numeric = typeof x === "number" && typeof y === "number" && k !== "peakHour";
    out.push({ key: k, a: x, b: y, winner: numeric ? (x > y ? "a" : y > x ? "b" : "tie") : null });
  }
  return out;
}
