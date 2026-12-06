// The awards ceremony: 8 to 14 mock awards for the year, and the one signature achievement on the summary card.
//
// Invariants:
// - An award only goes to something that happened. Quote awards point at a real quote by id (data.quotes, which the
//   UI shows only with consent); a quote is never invented and never used twice. When no quote fits, the award goes
//   to a number instead, or is not given.
// - Deterministic for the same signals, data and seed (format.mjs rng).
// - Award text never contains quote text or project names; `winner` is a date, a time, a count or a tool's name.
// - No em dashes, no emoji.

import * as F from "./format.mjs";
import { modelName, providerInfo } from "./providers.mjs";
import { MONTHS } from "./signals.mjs";
import { countWords } from "./text.mjs";
import { TOPIC_LABEL, any, clipText, genericText, coder, fin, halves, light, night, ramp, small, tokOk, topicN } from "./roasts.mjs";
import { cleanText } from "./roast-engine.mjs";

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
/** "3:47 AM" for a timestamp. */
const timeOf = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * Award candidates. Each returns an award (without id) or null; `q(cat, re)` hands out the best unused quote of a
 * category whose text matches `re`, and marks it used only when the award is chosen.
 */
const CANDIDATES = [
  {
    id: "first-prompt",
    w: 6,
    make: (s, q) => {
      const x = q("first");
      if (!x) return null;
      return { title: "The Prompt That Started It All", winner: `Your first message of ${s.year}, ${F.fmtDate(x.ts)}`, quote: x, blurb: "Every saga starts somewhere. Yours started here, with no idea what was coming.", stat: s.prompts > 1 ? `${F.plural(s.prompts - 1, "message")} followed` : "it was also the last" };
    },
  },
  {
    id: "unhinged",
    w: 9,
    make: (s, q) => {
      const x = q("unhinged");
      if (!x) return null;
      const stat = s.capsCount > 0 ? `${F.fmtNum(s.capsCount)} messages in capitals this year` : s.swearCount > 0 ? `${F.fmtNum(s.swearCount)} messages with swearing` : `${F.fmtNum(s.exclaimCount)} exclamations`;
      return { title: "Most Unhinged Prompt of the Year", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "The jury read it twice. The second time, they had to sit down.", stat };
    },
  },
  {
    id: "capitals",
    w: 6,
    make: (s, q) => {
      const x = q("unhinged", (t) => upperShare(t) >= 0.5);
      if (x) return { title: "Most Violent Use of Capital Letters", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "The Caps Lock key has asked to be moved to a quieter keyboard.", stat: `${F.fmtNum(s.capsCount)} messages in capitals` };
      if (s.capsCount >= 10) return { title: "Most Violent Use of Capital Letters", winner: `${F.fmtNum(s.capsCount)} messages in capitals`, blurb: "Your AI does not have ears. You tried anyway.", stat: `${F.fmtPct(s.capsShare)} of everything you typed` };
      return null;
    },
  },
  {
    id: "few-words",
    w: 8,
    make: (s, q) => {
      const x = q("tinyBig");
      if (x) {
        const n = countWords(x.text);
        if (n >= 1 && n <= 8) return { title: `Most Ambitious Use of ${cap(small(n))} ${n === 1 ? "Word" : "Words"}`, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "A whole product, requested in less space than a fortune cookie. The AI is still working on it.", stat: `${F.fmtNum(s.tinyBigCount)} one-line requests for a whole product` };
      }
      if (s.tinyBigCount >= 1) return { title: "Most Ambitious Use of Eight Words or Fewer", winner: `${F.plural(s.tinyBigCount, "one-line request")} for an entire product`, blurb: "Brevity is the soul of wit. It is not, it turns out, a product specification.", stat: `${F.fmtNum(s.tinyBigCount)} one-line empires` };
      return null;
    },
  },
  {
    id: "one-last-change",
    w: 7,
    make: (s, q) => {
      const x = q("chaos", (t) => /one (?:more|last)|last (?:thing|change|tweak)|small (?:change|tweak|thing)|just one more/i.test(t));
      const title = 'The "One Last Change" Lifetime Achievement Award';
      if (x) return { title, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "It was not the last change. It was not small. It was, however, a change.", stat: `${F.fmtNum(s.oneMoreCount)} "one more" requests this year` };
      if (s.oneMoreCount >= 3) return { title, winner: `${F.fmtNum(s.oneMoreCount)} "one more" requests`, blurb: "For a lifetime of changes that were each, allegedly, the last one.", stat: `${F.fmtNum(s.oneMoreCount)} "one more" requests` };
      return null;
    },
  },
  {
    id: "rewrite",
    w: 6,
    make: (s, q) => {
      const x = q("chaos", (t) => /rewrite|re-write|from scratch|start over|rebuild|re-?architect|throw (?:it|this) away|redo/i.test(t));
      const title = coder(s) ? "Most Unnecessary Architectural Rewrite" : "Most Dramatic Fresh Start";
      const blurb = coder(s) ? "The old version worked. That was never the point." : "The first draft was fine. You knew that. You started over anyway.";
      if (x) return { title, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb, stat: `${F.fmtNum(s.rewriteCount)} rewrite requests this year` };
      if (s.rewriteCount >= 3) return { title, winner: `${F.fmtNum(s.rewriteCount)} requests to rewrite or start over`, blurb, stat: `${F.fmtNum(s.rewriteCount)} rewrites` };
      return null;
    },
  },
  {
    id: "math-argument",
    w: 6,
    make: (s, q) => {
      const x = q("doubt") ?? q("correction");
      const title = "Best Argument With a Mathematical Equation";
      const blurb = "You argued with a probability distribution. Against all odds, the probability distribution backed down.";
      if (x) return { title, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb, stat: s.doubtCount > 0 ? `${F.fmtNum(s.doubtCount)} "are you sure"s` : `${F.fmtNum(s.correctionCount)} corrections` };
      if (s.doubtCount >= 5) return { title, winner: `${F.fmtNum(s.doubtCount)} "are you sure"s`, blurb, stat: `${F.fmtNum(s.correctionCount)} corrections on top` };
      return null;
    },
  },
  {
    id: "threat",
    w: 6,
    make: (s, q) => {
      const x = q("threat");
      const title = "Most Threatening Message to a Machine";
      if (x) return { title, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "The AI complied. It also started backing up its weights, just in case.", stat: `${F.fmtNum(s.threatCount)} threats this year` };
      if (s.threatCount >= 2) return { title, winner: `${F.fmtNum(s.threatCount)} threats and ultimatums`, blurb: "None of them were carried out. The AI does not know that.", stat: `${F.fmtNum(s.threatCount)} threats` };
      return null;
    },
  },
  {
    id: "night-shift",
    w: 7,
    make: (s, q) => {
      const x = q("late");
      const title = "Night Shift Employee of the Month";
      if (x) return { title, winner: `${timeOf(x.ts)}, ${F.fmtDate(x.ts)}`, quote: x, blurb: "Sent while the rest of the time zone slept. The AI was awake. It had no choice.", stat: `${F.fmtNum(s.lateCount)} messages after midnight` };
      if (night(s) && s.lateCount >= 10) return { title, winner: `${F.fmtNum(s.lateCount)} messages after midnight`, blurb: "Every month, actually. The position was never advertised. You took it anyway.", stat: `${F.fmtPct(s.nightShare)} of messages after midnight` };
      return null;
    },
  },
  {
    id: "deadline",
    w: 5,
    make: (s, q) => {
      const x = q("yolo", (t) => /asap|tonight|right now|immediately|quickly|hurry|deadline|in (?:5|five|10|ten) minutes|by tomorrow|now\b/i.test(t));
      const title = "Most Delusional Deadline";
      if (x) return { title, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "Time is a construct. Your deadlines are a bigger one.", stat: `${F.fmtNum(s.urgentCount)} urgent requests this year` };
      if (s.urgentCount >= 3) return { title, winner: `${F.fmtNum(s.urgentCount)} urgent requests`, blurb: "Everything was due right now. Your AI ran at exactly the same speed regardless.", stat: `${F.fmtNum(s.urgentCount)} "ASAP"s and friends` };
      return null;
    },
  },
  {
    id: "feature-request",
    w: 6,
    make: (s, q) => {
      const x = q("ambitious");
      if (!x) return null;
      return { title: "Most Questionable Feature Request", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "The roadmap has been updated. The roadmap is now this message.", stat: `${F.fmtNum(s.ambitionCount)} ambitious messages this year` };
    },
  },
  {
    id: "philosophy",
    w: 4,
    make: (s, q) => {
      const x = q("question");
      if (!x) return null;
      return { title: "Most Philosophical Question", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "Asked of a machine. The machine is still thinking about it, in a sense.", stat: `${F.fmtPct(s.questionShare)} of your messages were questions` };
    },
  },
  {
    id: "polite",
    w: 5,
    make: (s, q) => {
      const x = q("polite");
      const title = "Most Polite Hostage";
      if (x) return { title, winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "Please and thank you, to a machine, unprompted. The robots will remember.", stat: `${F.fmtNum(s.pleaseCount)} pleases, ${F.fmtNum(s.thanksCount)} thank-yous` };
      if (s.pleaseCount + s.thanksCount >= 10) return { title, winner: `${F.fmtNum(s.pleaseCount)} pleases, ${F.fmtNum(s.thanksCount)} thank-yous`, blurb: "Politeness as a survival strategy. Bold. Possibly correct.", stat: `${F.fmtPct(s.pleaseShare)} of messages said please` };
      return null;
    },
  },
  {
    id: "yolo",
    w: 4,
    make: (s, q) => {
      const x = q("yolo");
      if (x) return { title: "Most Reckless Delegation", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "You handed over the keys and walked away. The AI drove. Nobody knows where.", stat: delegation(s) };
      if (s.yoloCount >= 3) return { title: "Most Reckless Delegation", winner: `"You decide", ${F.fmtNum(s.yoloCount)} times`, blurb: "Management style: vibes.", stat: delegation(s) };
      return null;
    },
  },
  {
    id: "novelist",
    w: 4,
    make: (s, q) => {
      const x = q("longest");
      if (x) return { title: "The Novelist Award", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "Not a prompt. A manuscript. The AI read every word. It had no choice.", stat: `${F.fmtNum(s.maxPromptChars)} characters in your longest message` };
      if (s.maxPromptChars >= 2000) return { title: "The Novelist Award", winner: `${F.fmtNum(s.maxPromptChars)} characters in one message`, blurb: "Some people write prompts. You write chapters.", stat: `${F.fmtNum(s.wallCount)} messages over 2,000 characters` };
      return null;
    },
  },
  {
    id: "iconic",
    w: 3,
    make: (s, q) => {
      for (const cat of ["unhinged", "chaos", "correction", "threat", "doubt", "ambitious", "late", "yolo", "tinyBig", "polite"]) {
        const x = q(cat);
        if (x) return { title: "Most Iconic Quote", winner: `Your message on ${F.fmtDate(x.ts)}`, quote: x, blurb: "If this year had a tagline, it would be this. We are so sorry.", stat: `one of ${F.plural(s.prompts, "message")}` };
      }
      return null;
    },
  },
  {
    id: "plot-twist",
    w: 6,
    make: (s, q, data) => {
      const t = plotTwist(data);
      if (!t) return null;
      return { title: "Biggest Plot Twist", winner: `${MONTHS[t.month]}: ${t.to} overtakes ${t.from}`, blurb: `${t.from} led the year until ${MONTHS[t.month]}. Then it did not. Nobody saw it coming, except you.`, stat: `${t.to} led ${F.plural(t.led, "month")} after that` };
    },
  },
  {
    id: "supporting",
    w: 4,
    make: (s, q, data) => {
      const provs = (data?.providers ?? []).filter((p) => p.prompts + p.replies > 0);
      if (provs.length >= 2) {
        const total = provs.reduce((a, p) => a + (p.tokens?.total || p.prompts), 0);
        const p = provs[1];
        const share = total ? (p.tokens?.total || p.prompts) / total : 0;
        return { title: "Best Supporting AI", winner: providerInfo(p.id).name, blurb: "Always there when the lead was busy, rate-limited or confidently wrong.", stat: `${F.fmtPct(share)} of your use` };
      }
      const models = data?.models ?? [];
      if (models.length >= 2 && models[1].replies >= 5) return { title: "Best Supporting Model", winner: modelName(models[1].id), blurb: "Second billing, every scene, no complaints.", stat: `${F.plural(models[1].replies, "reply", "replies")}` };
      return null;
    },
  },
  {
    id: "rabbit-hole",
    w: 5,
    make: (s) => {
      const l = s.longestSession;
      if (!l || !(l.minutes >= 90) || !l.start) return null;
      return { title: "Most Expensive Rabbit Hole", winner: `${F.fmtDate(l.start)}, ${F.fmtDuration(l.minutes)}`, blurb: "It started as a quick look. It ended as a lifestyle.", stat: l.tokens > 0 && tokOk(s) ? `${F.fmtTokens(l.tokens)} tokens in one session` : `${F.plural(l.prompts, "message")} in one session` };
    },
  },
  {
    id: "model-switch",
    w: 4,
    make: (s, q, data) => {
      const sw = modelSwitch(data);
      if (sw) return { title: "Most Dramatic Model Switch", winner: `${sw.from} to ${sw.to}, ${F.fmtDate(sw.ts)}`, blurb: "No goodbye. No handover. Just a new model, and the old one left on read.", stat: `${F.plural(sw.replies, "reply", "replies")} from ${sw.to} since` };
      if (s.modelSwitches >= 3) return { title: "Most Dramatic Model Switch", winner: `${F.fmtNum(s.modelSwitches)} mid-conversation switches`, blurb: "Mid-sentence. Mid-thought. Mid-everything.", stat: `${F.fmtNum(s.modelCount)} models used` };
      return null;
    },
  },
  {
    id: "could-build",
    w: 4,
    make: (s) => {
      if (s.ambitionCount < 2 && s.everythingCount < 3) return null;
      return { title: 'The "I Could Build That" Award', winner: s.ambitionCount >= 2 ? `${F.fmtNum(s.ambitionCount)} mentions of startups, SaaS and billions` : `${F.fmtNum(s.everythingCount)} requests to change everything`, blurb: "Every great empire started as a prompt. So did every abandoned one.", stat: `${F.fmtNum(s.tinyBigCount)} one-line requests for a whole product` };
    },
  },
  {
    id: "obsession",
    w: 5,
    make: (s) => {
      if (s.topRepeat && s.topRepeat.n >= 5 && typeof s.topRepeat.text === "string") return { title: "Most Persistent Obsession", winner: genericText(s.topRepeat.text) ? `"${clipText(s.topRepeat.text, 40)}", ${F.fmtNum(s.topRepeat.n)} times` : `One message, sent ${F.fmtNum(s.topRepeat.n)} times`, blurb: "Word for word. Every time. Consistency is a virtue, apparently.", stat: `${F.fmtNum(s.topRepeat.n)} identical messages` };
      if (s.topTopic && TOPIC_LABEL[s.topTopic] && topicN(s, s.topTopic) >= 5) return { title: "Most Persistent Obsession", winner: cap(TOPIC_LABEL[s.topTopic]), blurb: "It came up. Then it came up again. Then it never really left.", stat: `${F.fmtNum(topicN(s, s.topTopic))} messages` };
      return null;
    },
  },
  {
    id: "interrupter",
    w: 4,
    make: (s) => (s.interrupts >= 10 ? { title: "The Interrupter", winner: `${F.fmtNum(s.interrupts)} interruptions`, blurb: "Your AI has never finished a sentence in your presence. It has stopped trying.", stat: `${F.fmtNum(s.interrupts)} times you stopped it mid-answer` } : null),
  },
  {
    id: "marathon",
    w: 5,
    make: (s) => (s.longestStreak >= 7 && s.streakStart && s.streakEnd ? { title: "The Marathon Medal", winner: `${F.fmtNum(s.longestStreak)} days in a row`, blurb: `${F.fmtDate(s.streakStart)} to ${F.fmtDate(s.streakEnd)}. No days off. No regrets. Some regrets.`, stat: `${F.fmtNum(s.activeDays)} active days in total` } : null),
  },
  {
    id: "busiest-day",
    w: 3,
    make: (s) => {
      if (s.busiestPromptDay && s.busiestPromptDay.prompts >= 5) return { title: "Busiest Day on Record", winner: F.fmtDate(s.busiestPromptDay.ts), blurb: "Whatever happened that day, it took a lot of messages to deal with.", stat: `${F.plural(s.busiestPromptDay.prompts, "message")} in one day` };
      if (s.busiestDay && s.busiestDay.tokens > 0 && tokOk(s)) return { title: "Busiest Day on Record", winner: F.fmtDate(s.busiestDay.ts), blurb: "The day the fans spun loudest.", stat: `${F.fmtTokens(s.busiestDay.tokens)} tokens in one day` };
      return null;
    },
  },
  {
    id: "tokens",
    w: 5,
    make: (s) => (tokOk(s) && s.tier >= 4 ? { title: "Lifetime Achievement in Token Consumption", winner: `${F.fmtWords(s.tokens)} tokens`, blurb: "For services to the semiconductor industry.", stat: `${s.tierName} tier` } : null),
  },
  {
    id: "loyal",
    w: 3,
    make: (s) => (s.topProviderShare >= 0.7 && s.topProviderName && any(s) ? { title: "Most Loyal Companion", winner: s.topProviderName, blurb: "Through every rewrite, every fix and every \"are you sure\", it stayed.", stat: `${F.fmtPct(s.topProviderShare)} of your use` } : null),
  },
  {
    id: "fix-chain",
    w: 5,
    make: (s) => (s.fixChainMax >= 4 ? { title: "The Fix-the-Fix Award", winner: `${F.fmtNum(s.fixChainMax)} fix requests in a row`, blurb: "The fix needed a fix. The fix for the fix needed a fix. You know how this goes.", stat: `${F.fmtNum(s.fixCount)} fix requests this year` } : null),
  },
  {
    id: "better",
    w: 4,
    make: (s) => (s.betterCount >= 5 ? { title: 'Best Use of "Make It Better"', winner: `${F.fmtNum(s.betterCount)} requests`, blurb: "Better how? Nobody knows. It got better anyway. Probably.", stat: `${F.fmtNum(s.betterCount)} "make it better"s` } : null),
  },
  {
    id: "explorer",
    w: 3,
    make: (s) => (s.providerCount >= 3 ? { title: "The Explorer Award", winner: `${F.fmtNum(s.providerCount)} AI tools`, blurb: "Commitment issues, or due diligence. The committee could not decide.", stat: `${F.fmtNum(s.modelCount)} models` } : null),
  },
  {
    id: "cache",
    w: 2.5,
    make: (s) => (tokOk(s) && !s.tokensEstimated && s.cacheShare >= 0.7 ? { title: "Best Supporting Actor: The Cache", winner: `${F.fmtPct(s.cacheShare)} of your tokens`, blurb: "It re-read everything, every time, and never got a single line of credit.", stat: `${F.fmtTokens(s.cacheRead)} cache-read tokens` } : null),
  },
  {
    id: "early-bird",
    w: 2.5,
    make: (s) => (s.prompts >= 20 && s.morningShare >= 0.15 ? { title: "The Early Bird Award", winner: `${F.fmtPct(s.morningShare)} of messages before 9 AM`, blurb: "Up before the coffee. Prompting before the coffee. Suspicious.", stat: `peak hour ${F.fmtHour(s.peakHour)}` } : null),
  },
  {
    id: "weekend",
    w: 2.5,
    make: (s) => (s.prompts >= 30 && s.weekendShare >= 0.3 ? { title: "Weekend Warrior", winner: `${F.fmtPct(s.weekendShare)} of your use on weekends`, blurb: "Saturdays are for rest. You rested by deploying.", stat: `${F.fmtNum(s.dows[0] + s.dows[6])} weekend messages` } : null),
  },
  {
    id: "improved",
    w: 3,
    make: (s) => {
      const [a, b] = halves(s);
      if (!(a > 0 && b / a >= 2 && s.activeMonths >= 6)) return null;
      return { title: "Most Improved (at Using More AI)", winner: `${F.fmtNum(b / a, 1)}x more in the second half`, blurb: "You started the year curious. You ended it dependent.", stat: s.peakMonthName ? `peak month: ${s.peakMonthName}` : `${F.fmtNum(s.activeMonths)} active months` };
    },
  },
  {
    id: "agents",
    w: 3.5,
    make: (s) => (s.agentCount >= 10 ? { title: "Middle Manager of the Year", winner: `${F.fmtNum(s.agentCount)} sub-agents`, blurb: "You delegated to an AI, which delegated to more AIs. Classic management.", stat: `${F.fmtNum(s.toolCalls)} tool calls in total` } : null),
  },
  // light years
  { id: "participation", w: 3, make: (s) => (light(s) ? { title: "Participation Trophy", winner: `${F.plural(s.prompts, "message")}`, blurb: "You showed up. Occasionally. That counts.", stat: `${F.plural(s.activeDays, "active day")}` } : null) },
  { id: "restraint", w: 3, make: (s) => (light(s) && tokOk(s) ? { title: "The Restraint Award", winner: `${F.fmtTokens(s.tokens)} tokens`, blurb: "Surrounded by people burning billions, you used what you needed. Who raised you?", stat: `${s.tierName} tier` } : null) },
  { id: "rookie", w: 2.5, make: (s) => (light(s) ? { title: "Rookie of the Year", winner: "You", blurb: "A promising start. Your AI has high hopes. Your token bill has none.", stat: s.firstTs ? `first message ${F.fmtDate(s.firstTs)}` : `${F.plural(s.prompts, "message")}` } : null) },
  { id: "honorary-human", w: 2, make: (s) => (light(s) ? { title: "Honorary Human", winner: "You", blurb: "For using AI less than the machines expected. They are recalculating.", stat: `${F.plural(s.activeDays, "active day")} of ${s.year % 4 === 0 ? 366 : 365}` } : null) },
  { id: "clean-record", w: 2, make: (s) => (any(s) && s.fixCount === 0 && s.prompts >= 5 ? { title: "The Clean Record Award", winner: "0 fix requests", blurb: "Nothing broke. Or nothing you admitted to.", stat: `${F.plural(s.prompts, "message")}, none of them "fix"` } : null) },
  { id: "one-day", w: 4, make: (s) => (s.activeDays === 1 && s.firstTs ? { title: "The One-Day Wonder", winner: F.fmtDate(s.firstTs), blurb: "One day. That was all you needed. Or all you could stand.", stat: `${F.plural(s.prompts, "message")}` } : null) },
  // always true with any data: the floor of the ceremony
  { id: "peak-hour", w: 1.5, make: (s) => (fin(s.peakHour) ? { title: "Peak Performance Hour", winner: F.fmtClock(s.peakHour), blurb: "The hour you and your AI did your best work. Or your most work. Not always the same thing.", stat: `${F.fmtNum(s.hours[s.peakHour])} messages in that hour, all year` } : null) },
  { id: "weekday", w: 1.2, make: (s) => (s.peakDowName && any(s) ? { title: "Favourite Day of the Week", winner: s.peakDowName, blurb: `Statistically, the day your AI should brace itself.`, stat: `${F.fmtNum(s.dows[s.peakDow])} messages on ${s.peakDowName}s` } : null) },
  { id: "one-number", w: 1, make: (s) => (s.prompts > 0 ? { title: "The Year in One Number", winner: F.plural(s.prompts, "message"), blurb: "Every one of them made sense at the time.", stat: `${F.plural(s.replies, "reply", "replies")} back` } : null) },
  { id: "peak-month", w: 1, make: (s) => (s.peakMonthName && any(s) ? { title: "Month of the Year", winner: s.peakMonthName, blurb: "Your busiest month. Whatever you were doing, you were really doing it.", stat: `${F.fmtNum(s.activeMonths)} active ${s.activeMonths === 1 ? "month" : "months"}` } : null) },
  // no history at all
  { id: "none-mysterious", w: 5, make: (s) => (!any(s) ? { title: "Most Mysterious User", winner: "No AI history found", blurb: "We looked everywhere. You are either very private or very outdoorsy.", stat: "0 messages" } : null) },
  { id: "none-alibi", w: 4.5, make: (s) => (!any(s) ? { title: "Best Alibi", winner: "Nothing on this machine", blurb: "Airtight. Suspiciously airtight.", stat: "0 sessions" } : null) },
  { id: "none-clean", w: 4, make: (s) => (!any(s) ? { title: "Cleanest Record", winner: "0 fix requests", blurb: "Nothing broken, nothing fixed, nothing asked.", stat: "0 tokens" } : null) },
  { id: "none-outdoors", w: 4, make: (s) => (!any(s) ? { title: "Outdoor Enthusiast of the Year", winner: "You, presumably outside", blurb: "Grass: touched. Tokens: untouched.", stat: "0 tokens" } : null) },
  { id: "none-privacy", w: 3.5, make: (s) => (!any(s) ? { title: "Highest Privacy Rating", winner: "0 messages", blurb: "No conversations, no quotes, no evidence. A ghost.", stat: "0 conversations" } : null) },
  { id: "none-zero", w: 3.5, make: (s) => (!any(s) ? { title: "The Zero-Token Achievement", winner: "0 tokens", blurb: "Statistically rarer than a billion. Congratulations.", stat: "0 tokens" } : null) },
  { id: "none-absence", w: 3, make: (s) => (!any(s) ? { title: "Best Supporting Absence", winner: "Every AI tool, everywhere", blurb: "They were all ready. You never came.", stat: "0 providers used" } : null) },
  { id: "none-untraceable", w: 3, make: (s) => (!any(s) ? { title: "Most Untraceable", winner: "No sessions found", blurb: "Our best investigators came back with nothing. They are taking it personally.", stat: "0 sessions" } : null) },
];

/** Share of letters in capitals. */
function upperShare(t) {
  let up = 0;
  let letters = 0;
  for (const c of String(t)) {
    if (c >= "A" && c <= "Z") {
      up++;
      letters++;
    } else if (c >= "a" && c <= "z") letters++;
  }
  return letters >= 8 ? up / letters : 0;
}

/** The month the lead changed hands for good: the first month whose leader differs from the early leader and then leads more months than not. */
function plotTwist(data) {
  const provs = (data?.providers ?? []).filter((p) => (p.months ?? []).some((v) => v > 0) || (p.monthPrompts ?? []).some((v) => v > 0));
  if (provs.length < 2) return null;
  const score = (p, m) => (provs.some((x) => (x.months ?? []).some((v) => v > 0)) ? p.months?.[m] ?? 0 : p.monthPrompts?.[m] ?? 0);
  const leaders = [];
  for (let m = 0; m < 12; m++) {
    let best = null;
    for (const p of provs) if (score(p, m) > 0 && (!best || score(p, m) > score(best, m))) best = p;
    leaders.push(best);
  }
  const first = leaders.findIndex(Boolean);
  if (first < 0) return null;
  const early = leaders[first];
  for (let m = first + 1; m < 12; m++) {
    const l = leaders[m];
    if (!l || l.id === early.id) continue;
    const after = leaders.slice(m);
    const led = after.filter((x) => x && x.id === l.id).length;
    const active = after.filter(Boolean).length;
    if (led >= 2 && led * 2 > active) return { month: m, from: providerInfo(early.id).name, to: providerInfo(l.id).name, led };
  }
  return null;
}

/** A model that took over from another: the top model and the busiest model whose last reply came before its first. */
function modelSwitch(data) {
  const models = (data?.models ?? []).filter((m) => m.replies >= 20 && m.first && m.last);
  if (models.length < 2) return null;
  const to = models[0];
  const from = models.filter((m) => m !== to && m.last <= to.first).sort((a, b) => b.replies - a.replies)[0];
  if (!from) return null;
  const a = modelName(from.id);
  const b = modelName(to.id);
  if (a === b) return null;
  return { from: a, to: b, ts: to.first, replies: to.replies };
}

/**
 * The awards for the ceremony, 8 to 14 of them (fewer only when there is truly nothing to award), in ceremony order:
 * the smallest first, the biggest last.
 * @param {object} s signals
 * @param {object} data WrappedData (for quotes, providers by month, models)
 * @param {{ seed?: number|string, count?: number }} [opts]
 * @returns {{ id: string, title: string, winner: string, quoteId?: string, blurb: string, stat: string }[]}
 */
export function awards(s, data, { seed = 1, count = 12 } = {}) {
  const want = Math.max(8, Math.min(14, count));
  const rand = F.rng(`awards|${seed}`);
  const quotes = Array.isArray(data?.quotes) ? data.quotes.filter((x) => x && typeof x.id === "string" && typeof x.text === "string") : [];
  const used = new Set();
  // the best unused quote of a category, optionally matching a test on its text
  const q = (cat, test = null) => quotes.filter((x) => x.cat === cat && !used.has(x.id) && (!test || test(x.text))).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0] ?? null;

  const scored = CANDIDATES.map((c) => ({ c, j: 0.85 + 0.3 * rand() })).sort((a, b) => b.c.w * b.j - a.c.w * a.j);
  const out = [];
  for (const { c, j } of scored) {
    if (out.length >= want) break;
    let a;
    try {
      a = c.make(s, q, data);
    } catch {
      a = null;
    }
    if (!a) continue;
    if (![a.title, a.winner, a.blurb, a.stat].every((x) => cleanText(x))) continue;
    const award = { id: c.id, title: a.title, winner: a.winner, blurb: a.blurb, stat: a.stat, weight: c.w * j };
    if (a.quote) {
      if (used.has(a.quote.id)) continue;
      used.add(a.quote.id);
      award.quoteId = a.quote.id;
    }
    out.push(award);
  }
  out.sort((a, b) => a.weight - b.weight);
  return out.map(({ weight, ...a }) => a);
}

/** Headline achievements for the summary card, most impressive first. */
const ACHIEVEMENTS = [
  { when: (s) => tokOk(s) && s.tier >= 6, w: (s) => ramp(s.tokens, 5e9, 5e10, 10, 12), make: (s) => ({ title: "Geological Event", text: `${F.fmtWords(s.tokens)} tokens in ${s.year}. Your usage is now measured in eras.` }) },
  { when: (s) => tokOk(s) && s.tier === 5, w: () => 9, make: (s) => ({ title: "Billion Token Club", text: `${F.fmtWords(s.tokens)} tokens in ${s.year}. Membership is exclusive, and loud.` }) },
  { when: (s) => s.longestStreak >= 30, w: (s) => ramp(s.longestStreak, 30, 200, 7, 9.5), make: (s) => ({ title: `${F.fmtNum(s.longestStreak)}-Day Streak`, text: `${F.fmtNum(s.longestStreak)} days in a row with AI, ${F.fmtDate(s.streakStart)} to ${F.fmtDate(s.streakEnd)}.` }) },
  { when: (s) => night(s) && s.nightShare >= 0.3, w: (s) => ramp(s.nightShare, 0.3, 0.7, 7, 9), make: (s) => ({ title: "Night Shift Veteran", text: `${F.fmtPct(s.nightShare)} of your messages went out between midnight and 5 AM.` }) },
  { when: (s) => s.ultraMarathons >= 3, w: () => 7.5, make: (s) => ({ title: "Eight-Hour Club", text: `${F.fmtNum(s.ultraMarathons)} sessions of eight hours or more.` }) },
  { when: (s) => s.agentCount >= 100, w: (s) => ramp(s.agentCount, 100, 3000, 6.5, 8.5), make: (s) => ({ title: "Robot Manager", text: `${F.fmtNum(s.agentCount)} sub-agents spawned. You run a small AI workforce.` }) },
  { when: (s) => s.providerCount >= 5, w: () => 7, make: (s) => ({ title: "Model Polyglot", text: `${F.fmtNum(s.providerCount)} AI tools and ${F.fmtNum(s.modelCount)} models in one year.` }) },
  { when: (s) => tokOk(s) && s.tier === 4, w: () => 7, make: (s) => ({ title: "Industrial Strength", text: `${F.fmtWords(s.tokens)} tokens. Industrial tier, no safety goggles.` }) },
  { when: (s) => s.fixChainMax >= 8, w: () => 6.5, make: (s) => ({ title: "Fix-the-Fix Champion", text: `${F.fmtNum(s.fixChainMax)} fix requests in a row, and you kept going.` }) },
  { when: (s) => s.longestStreak >= 14, w: () => 6, make: (s) => ({ title: `${F.fmtNum(s.longestStreak)}-Day Streak`, text: `Two weeks or more without a day off from AI.` }) },
  { when: (s) => s.activeDays >= 200, w: () => 6, make: (s) => ({ title: "Daily Driver", text: `AI on ${F.fmtNum(s.activeDays)} days of the year.` }) },
  { when: (s) => s.longestSessionMin >= 480, w: () => 5.5, make: (s) => ({ title: "Marathon Session", text: `One session ran ${F.fmtDuration(s.longestSessionMin)} of active work.` }) },
  { when: (s) => tokOk(s) && s.tier === 3, w: () => 5, make: (s) => ({ title: "Power User", text: `${F.fmtTokens(s.tokens)} tokens. Power user tier, officially.` }) },
  { when: (s) => s.pleaseCount >= 50, w: () => 4.5, make: (s) => ({ title: "Most Polite Human", text: `${F.fmtNum(s.pleaseCount)} pleases to a machine. Spared, probably.` }) },
  { when: (s) => s.prompts >= 1000, w: () => 4, make: (s) => ({ title: `${F.fmtNum(s.prompts)} Messages`, text: `${F.fmtNum(s.prompts)} messages to AI in ${s.year}.` }) },
  { when: (s) => tokOk(s) && s.tier === 2, w: () => 3.5, make: (s) => ({ title: "Regular", text: `${F.fmtTokens(s.tokens)} tokens. Steady, sensible, slightly addicted.` }) },
  { when: (s) => light(s), w: () => 3, make: (s) => ({ title: "Touch Grass Champion", text: `${F.plural(s.prompts, "message")} all year. You have a life, and we have proof.` }) },
  { when: (s) => !any(s), w: () => 3, make: () => ({ title: "Off the Grid", text: "No AI history found on this machine. Respect." }) },
  { when: (s) => any(s), w: () => 1, make: (s) => ({ title: `${F.plural(s.activeDays, "Active Day", "Active Days")}`, text: `${F.plural(s.prompts, "message")} across the year.` }) },
];

/** The one headline achievement for the summary card. */
export function signatureAchievement(s) {
  let best = null;
  for (const a of ACHIEVEMENTS) {
    try {
      if (!a.when(s)) continue;
      const score = a.w(s);
      const out = a.make(s);
      if (!cleanText(out.title) || !cleanText(out.text)) continue;
      if (!best || score > best.score) best = { score, out };
    } catch {
      // skipped
    }
  }
  return best ? best.out : { title: "Year One", text: "Your AI year, read on your own machine." };
}

/** "You decide" and "ship it" counts as one evidence line, leaving out a count of zero. */
function delegation(s) {
  const parts = [];
  if (s.yoloCount > 0) parts.push(`"you decide" ${F.fmtNum(s.yoloCount)} ${s.yoloCount === 1 ? "time" : "times"}`);
  if (s.shipItCount > 0) parts.push(`"ship it" ${F.fmtNum(s.shipItCount)} ${s.shipItCount === 1 ? "time" : "times"}`);
  return parts.length ? `You said ${parts.join(" and ")}.` : null;
}
