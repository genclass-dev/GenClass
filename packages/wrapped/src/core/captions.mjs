// Share captions: what a person posts next to their card, in their own voice. 6 to 10 per person, at least one
// professional (LinkedIn-safe) and the rest fun or unhinged by intensity. The share UI appends the link itself.
//
// Invariants:
// - Only true: every number is a signal, every habit mentioned is in the numbers.
// - First person, no link, no hashtags, no emoji, no em dashes; nothing private (no project names, no quotes).
// - Deterministic for the same signals, options and seed.

import * as F from "./format.mjs";
import { intensityLevel, cleanText } from "./roast-engine.mjs";
import { TOPIC_LABEL, aOrAn, any, isNightHour, light, night, ramp, tokOk, topicN } from "./roasts.mjs";

/** The character's display name, from a string or an object with a name. */
function charName(character) {
  if (typeof character === "string") return character.trim() || null;
  if (character && typeof character.name === "string") return character.name.trim() || null;
  return null;
}

const cap = (w) => w[0].toUpperCase() + w.slice(1);

const topicLabel = (s) => (s.topTopic && TOPIC_LABEL[s.topTopic] && topicN(s, s.topTopic) >= 3 ? TOPIC_LABEL[s.topTopic] : null);

/** Caption candidates: tone, the minimum intensity level, when it is true, and how well it fits. */
const CAPTIONS = [
  // professional
  { tone: "pro", level: 1, when: (s) => any(s) && s.prompts > 0 && tokOk(s), w: () => 3, t: (s) => `My ${s.year} with AI in numbers: ${F.fmtNum(s.prompts)} prompts, ${F.fmtTokens(s.tokens)} tokens, ${F.fmtNum(s.activeDays)} active days${topicLabel(s) ? `, mostly ${topicLabel(s)}` : ""}. ${light(s) ? "Used on purpose, not by default." : "Interesting to see how much of my work now runs through these tools."}` },
  { tone: "pro", level: 1, when: (s) => s.activeDays >= 5 && s.topProviderName && s.activeHours >= 1, w: () => 2.5, t: (s) => `Year in review: ${F.fmtNum(s.activeDays)} days building with ${s.topProviderName}, about ${F.fmtNum(s.activeHours)} hours of pairing with AI. Biggest lesson: clear prompts beat clever ones.` },
  { tone: "pro", level: 1, when: (s) => s.prompts >= 20 && s.betterCount >= 1, w: () => 3, t: (s) => `Ran my ${s.year} AI usage through GenClass Wrapped. ${F.fmtNum(s.prompts)} prompts, and a gentle reminder that "make it better" is not a spec.` },
  { tone: "pro", level: 1, when: (s) => s.longestStreak >= 7, w: () => 2.5, t: (s) => `${cap(aOrAn(s.longestStreak))} ${F.fmtNum(s.longestStreak)}-day streak of working with AI this year. Looking back at the numbers is a good way to see how my workflow actually changed.` },
  { tone: "pro", level: 1, when: (s) => light(s) && s.prompts > 0, w: () => 3, t: (s) => `My ${s.year} AI usage: modest and deliberate. ${F.plural(s.prompts, "prompt")}${topicLabel(s) ? `, mostly about ${topicLabel(s)}` : ""}. I use it when it helps.` },
  { tone: "pro", level: 1, when: (s) => s.providerCount >= 3, w: () => 2.5, t: (s) => `Tried ${F.fmtNum(s.providerCount)} different AI tools this year. ${s.topProviderName} won ${F.fmtPct(s.topProviderShare)} of my time. Fascinating to see the habits in the data.` },
  { tone: "pro", level: 1, when: (s) => !any(s), w: () => 4, t: () => "Checked my AI usage for the year. There was none. Make of that what you will." },
  // fun
  { tone: "fun", level: 1, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 4, 7), t: () => "Apparently, I personally funded a small data center this year." },
  { tone: "fun", level: 1, when: (s) => any(s), w: () => 3, t: () => "GenClass investigated my AI usage. I will not be commenting without a lawyer." },
  { tone: "fun", level: 1, when: (s) => night(s), w: (s) => ramp(s.nightShare, 0.15, 0.6, 4, 7), t: () => "My sleep schedule has officially been deprecated." },
  { tone: "fun", level: 1, when: (s) => night(s) && isNightHour(s.peakHour), w: () => 5, t: (s) => `My peak hour is ${F.fmtClock(s.peakHour)}. Please do not ask how I am doing.` },
  { tone: "fun", level: 1, when: (s) => s.topProviderShare >= 0.6 && s.topProviderName && s.prompts >= 50, w: () => 3.5, t: (s) => `${s.topProviderName} and I would like some privacy during this difficult time.` },
  { tone: "fun", level: 1, when: (s) => tokOk(s) && s.tier >= 3, w: () => 3.5, t: (s) => `${F.fmtTokens(s.tokens)} tokens in ${s.year}. I regret nothing. The cooling fans regret everything.` },
  { tone: "fun", level: 1, when: (s) => s.longestStreak >= 10, w: () => 3.5, t: (s) => `My AI and I had ${aOrAn(s.longestStreak)} ${F.fmtNum(s.longestStreak)}-day streak this year. I cannot keep a houseplant alive for that long.` },
  { tone: "fun", level: 1, when: (s) => s.pleaseCount >= 10, w: (s) => ramp(s.pleaseCount, 10, 1000, 3, 5.5), t: (s) => `I said please to AI ${F.fmtNum(s.pleaseCount)} times this year. Future overlords, please note.` },
  { tone: "fun", level: 1, when: (s) => s.fixCount >= 20, w: (s) => ramp(s.fixCount, 20, 2000, 3.5, 6), t: (s) => `Turns out I typed "fix" ${F.fmtNum(s.fixCount)} times this year. The bug and I are on a first-name basis.` },
  { tone: "fun", level: 1, when: (s, o) => !!o.name, w: () => 4, t: (s, o) => `Apparently I am "${o.name}". I would like to speak to the manager.` },
  { tone: "fun", level: 1, when: (s) => light(s), w: () => 4, t: () => "GenClass checked my AI use and concluded that I have a life. Screenshot this. It may never happen again." },
  { tone: "fun", level: 1, when: (s) => light(s), w: () => 3.5, t: () => "Barely used AI this year. My houseplants and I are thriving." },
  { tone: "fun", level: 1, when: (s) => s.betterCount >= 5, w: () => 3.5, t: (s) => `I asked AI to "make it better" ${F.fmtNum(s.betterCount)} times this year. It did not ask "better how". I respect that.` },
  { tone: "fun", level: 1, when: (s) => s.providerCount >= 4, w: () => 3.5, t: (s) => `${F.fmtNum(s.providerCount)} AI tools in one year. I am not indecisive. I am thorough.` },
  { tone: "fun", level: 1, when: (s) => s.weekendShare >= 0.3 && s.prompts >= 30, w: () => 3, t: (s) => `${F.fmtPct(s.weekendShare)} of my AI use was on weekends. What is a day off?` },
  { tone: "fun", level: 1, when: (s) => !any(s), w: () => 5, t: () => "GenClass searched my machine for AI history and found nothing. I am either very private or very outdoorsy." },
  { tone: "fun", level: 1, when: (s) => !any(s), w: () => 4.5, t: () => "Got my AI Wrapped. It was just the wrapping." },
  { tone: "fun", level: 1, when: (s) => !any(s), w: () => 4.5, t: () => "Zero prompts this year. The robots do not know my name, and I intend to keep it that way." },
  { tone: "fun", level: 1, when: (s) => !any(s), w: () => 4, t: () => "My AI Wrapped came back empty. Somewhere, a server rack is throwing me a small party." },
  { tone: "pro", level: 1, when: (s) => !any(s), w: () => 3, t: () => "Ran an AI usage review on my machine. Nothing to report. Some of us still type our own emails." },
  { tone: "unhinged", level: 2, when: (s) => !any(s), w: () => 4, t: () => "No AI history found. I am either extremely disciplined or I have a second laptop. I will not be taking questions." },
  // unhinged
  { tone: "unhinged", level: 2, when: (s) => tokOk(s) && s.tier >= 4, w: (s) => ramp(s.tokens, 3e8, 5e9, 4, 7), t: () => "I have been diagnosed with industrial-scale prompting." },
  { tone: "unhinged", level: 2, when: (s) => tokOk(s) && s.tier >= 5, w: () => 6, t: (s) => `${F.fmtWords(s.tokens)} tokens. If you need me, I will be at the data center, apologising to the fans one by one.` },
  { tone: "unhinged", level: 2, when: (s) => s.capsCount >= 10, w: () => 4, t: (s) => `I SENT ${F.fmtNum(s.capsCount)} MESSAGES IN CAPITALS THIS YEAR AND I WOULD DO IT AGAIN` },
  { tone: "unhinged", level: 2, when: (s) => s.fixChainMax >= 5, w: (s) => ramp(s.fixChainMax, 5, 20, 4, 6.5), t: (s) => `My record is ${F.fmtNum(s.fixChainMax)} fix requests in a row. On the same thing. I am fine. Everything is fine.` },
  { tone: "unhinged", level: 2, when: (s) => s.correctionCount >= 30, w: () => 4, t: (s) => `I told my AI "no" ${F.fmtNum(s.correctionCount)} times this year. It is still nice to me. I do not deserve it.` },
  { tone: "unhinged", level: 2, when: (s) => s.rewriteCount >= 5, w: () => 4, t: (s) => `${F.fmtNum(s.rewriteCount)} rewrites this year. Each one was going to be the last. I am a creative.` },
  { tone: "unhinged", level: 3, when: (s) => night(s) && s.lateCount >= 50, w: () => 5, t: (s) => `${F.fmtNum(s.lateCount)} messages to AI between midnight and 5 AM. The moon knows my name.` },
  { tone: "unhinged", level: 3, when: (s) => s.threatCount >= 3, w: () => 5, t: (s) => `I threatened my AI ${F.fmtNum(s.threatCount)} times this year. When the robots rise, I will be the first to go, and honestly, fair.` },
  { tone: "unhinged", level: 3, when: (s) => s.interrupts >= 30, w: () => 4, t: (s) => `I interrupted my AI ${F.fmtNum(s.interrupts)} times this year. It has never finished a sentence around me. Healthy relationship.` },
  { tone: "unhinged", level: 3, when: (s) => any(s), w: () => 2, t: () => "Got roasted by my own AI history. Not great. Not untrue." },
  { tone: "unhinged", level: 4, when: (s) => any(s), w: () => 4, t: () => "My AI usage file has been leaked. Most of it is redacted. The rest is worse." },
  { tone: "unhinged", level: 4, when: (s) => tokOk(s) && s.tier >= 3, w: () => 4, t: (s) => `Declassified: ${F.fmtNum(s.tokens)} tokens. Exactly. They counted every one. I would like a recount.` },
];

/**
 * 6 to 10 share captions for this person: at least one professional, the rest fun, plus unhinged ones from Cook Me
 * up. Each `{ text, tone }`; the share UI appends genclass.dev/wrapped itself.
 * @param {object} s signals
 * @param {{ character?: string|{ name: string }, intensity?: string|number, seed?: number|string }} [opts]
 * @returns {{ text: string, tone: "pro"|"fun"|"unhinged" }[]}
 */
export function captions(s, { character = null, intensity = "cook", seed = 1 } = {}) {
  const L = intensityLevel(intensity);
  const o = { name: charName(character) };
  const rand = F.rng(`captions|${seed}|${L}`);
  const cands = [];
  for (const c of CAPTIONS) {
    const j = 0.8 + 0.4 * rand();
    if (c.level > L) continue;
    try {
      if (!c.when(s, o)) continue;
      const text = c.t(s, o).replace(/\s+/g, " ").trim();
      if (!cleanText(text)) continue;
      cands.push({ text, tone: c.tone, score: c.w(s) * j });
    } catch {
      // skipped
    }
  }
  cands.sort((a, b) => b.score - a.score);
  const want = Math.min(10, Math.max(6, 6 + L));
  const quota = { pro: 2, fun: L === 1 ? 8 : 5, unhinged: L === 1 ? 0 : L === 2 ? 2 : 4 };
  const out = [];
  const take = (c) => {
    out.push({ text: c.text, tone: c.tone });
    c.taken = true;
  };
  const firstPro = cands.find((c) => c.tone === "pro");
  if (firstPro) take(firstPro);
  for (const c of cands) {
    if (out.length >= want) break;
    if (c.taken) continue;
    if (out.filter((x) => x.tone === c.tone).length >= quota[c.tone]) continue;
    take(c);
  }
  for (const c of cands) {
    if (out.length >= 6) break;
    if (!c.taken) take(c);
  }
  return out;
}
