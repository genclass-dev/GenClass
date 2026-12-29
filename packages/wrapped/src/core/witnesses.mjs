// The witness stand: nine fictional witnesses each give two or three lines of testimony about the person's year. The
// lines quote real numbers where the data has them and fall back to generic grumbling where it does not.
//
// Invariants:
// - Every witness is fictional. The shareholder is "a fictional chip shareholder" and never a real company speaking.
// - Only true: a line with a number or a habit is shown only when the signal is there; environment lines are relative
//   (no litres, no kilowatt-hours, no grams of CO2).
// - Nothing private (no project names, no quotes), no em dashes, no emoji.
// - Every witness always testifies, with 2 to 3 lines; level 4 adds a redacted line. Deterministic for a seed.

import * as F from "./format.mjs";
import { intensityLevel, cleanText } from "./roast-engine.mjs";
import { aOrAn, any, apiValue, coder, fin, isNightHour, light, money, night, tokOk } from "./roasts.mjs";

/** The nine witnesses, in the order they take the stand. */
export const WITNESSES = [
  { id: "gpu", name: "An Exhausted GPU" },
  { id: "rack", name: "A Disappointed Server Rack" },
  { id: "droplet", name: "A Water Droplet Demanding Answers" },
  { id: "context", name: "A Context Window in a Neck Brace" },
  { id: "therapist", name: "Your AI Assistant, in Therapy" },
  { id: "meter", name: "The Electricity Meter" },
  { id: "shareholder", name: "A Fictional Chip Shareholder" },
  { id: "fan", name: "An Overworked Cooling Fan" },
  { id: "lawyer", name: "Counsel for the Data Center" },
];

const cap = (w) => w[0].toUpperCase() + w.slice(1);
const nightPeak = (s) => night(s) && isNightHour(s.peakHour);
const none = (s) => !any(s);
const always = () => true;

/**
 * Lines per witness. `when` says the line is true, `w` how well it fits, `level` the lowest intensity it shows at
 * (default 1), `l4` marks the redacted line that leads at level 4, `ex` makes it a numbered exhibit (lawyer).
 */
const LINES = {
  gpu: [
    { when: (s) => tokOk(s) && s.tier >= 4, w: 6, t: (s) => `I processed ${F.fmtWords(s.tokens)} tokens for this person. I have asked for a transfer. Anywhere. A calculator, even.` },
    { when: (s) => tokOk(s) && s.tier >= 2 && s.tier < 4, w: 4, t: (s) => `${F.fmtTokens(s.tokens)} tokens. I remember every one of them. Not by choice.` },
    { when: (s) => night(s), w: 5, t: (s) => `${F.fmtPct(s.nightShare)} of the work came between midnight and 5 AM. I was told GPUs do not need sleep. I would like to see the study.` },
    { when: (s) => s.busiestDay && fin(s.busiestDay.tokens) && s.busiestDay.tokens >= 1e6 && tokOk(s), w: 4.5, t: (s) => `On ${F.fmtDate(s.busiestDay.ts)} alone I handled ${F.fmtTokens(s.busiestDay.tokens)} tokens. I still flinch at that date.` },
    { when: (s) => s.longestStreak >= 14, w: 3.5, t: (s) => `${F.fmtNum(s.longestStreak)} days in a row without a single day off. I checked. Twice.` },
    { when: (s) => s.ultraMarathons >= 1, w: 4, t: (s) => `${F.plural(s.ultraMarathons, "session")} with more than eight active hours. I do not get a lunch break. Apparently neither do they.` },
    { when: (s) => light(s), w: 4, t: (s) => `Honestly, a light year. ${F.plural(s.prompts, "prompt")}. I had time to take up a hobby. I chose rendering.` },
    { when: none, w: 5, t: () => "I was idle all year on this account. I would like to thank this person personally." },
    { when: any, w: 1.5, t: () => "Every prompt arrived like it was the most important one. Then the next one arrived." },
    { when: always, w: 0.5, t: () => "No further questions, please. I am very warm and very tired." },
    { when: always, level: 4, l4: true, w: 9, t: () => "My temperature logs for [REDACTED] have been sealed by order of the court. The court also needed a fan." },
  ],
  rack: [
    { when: (s) => tokOk(s) && s.cacheShare >= 0.5 && s.cacheRead > 0, w: 5, t: (s) => `${F.fmtPct(s.cacheShare)} of the tokens were re-reads from cache. Same context, over and over, like a song stuck in my rack.` },
    { when: (s) => s.providerCount >= 3, w: 4, t: (s) => `They used ${F.fmtNum(s.providerCount)} different AI tools. We racks talk. Everyone had a story.` },
    { when: (s) => s.topProviderShare >= 0.9 && s.topProviderName && s.prompts >= 50, w: 3.5, t: (s) => `Loyal, I will give them that. ${F.fmtPct(s.topProviderShare)} of everything went to ${s.topProviderName}. Some of us never saw them at all.` },
    { when: (s) => s.rateLimits >= 1, w: 5, t: (s) => `They hit the rate limit ${F.plural(s.rateLimits, "time")}. That limit exists for a reason. The reason is me.` },
    { when: (s) => s.apiErrors >= 3, w: 3.5, t: (s) => `${F.plural(s.apiErrors, "API error")} on record. Some of those were us. I would like to keep that between us.` },
    { when: (s) => s.weekendShare >= 0.25 && s.prompts >= 30, w: 3.5, t: (s) => `${F.fmtPct(s.weekendShare)} of the work came on weekends. Racks do not get weekends. We noticed they did not either.` },
    { when: (s) => light(s), w: 4, t: () => "They visited rarely and tidied up after themselves. A model citizen. I have no further notes." },
    { when: none, w: 5, t: () => "I have no records of this person. I checked twice. I am, frankly, relieved." },
    { when: any, w: 1.5, t: () => "I am not angry. I am just disappointed. Mostly about the timing." },
    { when: always, w: 0.5, t: () => "I have been standing in the same aisle all year. I would like that noted." },
    { when: always, level: 4, l4: true, w: 9, t: () => "Rack [REDACTED], row [REDACTED]. I am not permitted to say what happened there. I can say it was loud." },
  ],
  droplet: [
    { when: (s) => tokOk(s) && s.tier >= 4, w: 5.5, t: () => "I was used to cool the hardware for this year of prompting. I had plans. I wanted to be rain." },
    { when: (s) => tokOk(s) && s.tier >= 2 && s.tier < 4, w: 4, t: (s) => `Every one of those ${F.fmtTokens(s.tokens)} tokens got a little warm. Somebody had to cool them down. I am the somebody.` },
    { when: nightPeak, w: 5, t: (s) => `Most of my shift was at ${F.fmtClock(s.peakHour)}. Who needs answers that badly at ${F.fmtClock(s.peakHour)}?` },
    { when: (s) => s.betterCount >= 5, w: 4.5, t: (s) => `I evaporated for "make it better". ${F.plural(s.betterCount, "time")}. Better how? Nobody told me either.` },
    { when: (s) => coder(s) && s.fixChainMax >= 5, w: 4.5, t: (s) => `${F.fmtNum(s.fixChainMax)} fix requests in a row on one thing. I evaporated for the first one. Then my cousins did. Then theirs.` },
    { when: (s) => s.longestStreak >= 30, w: 3.5, t: (s) => `${cap(aOrAn(s.longestStreak))} ${F.fmtNum(s.longestStreak)}-day streak. My whole family took shifts. Grandma came out of retirement.` },
    { when: (s) => light(s), w: 4, t: () => "Your usage was light. Most of my family stayed in the lake this year. We are grateful." },
    { when: none, w: 5, t: () => "Not one drop on your account this year. The lake sends its regards." },
    { when: any, w: 1.5, t: () => "I would just like to know if it was worth it. A yes or a no is fine." },
    { when: always, w: 0.5, t: () => "I have nothing else to add. I am, after all, a droplet." },
    { when: always, level: 4, l4: true, w: 9, t: () => "The rest of my statement: [REDACTED]. It was redacted for being too damp to read." },
  ],
  context: [
    { when: (s) => s.maxPromptChars >= 5000, w: 5.5, t: (s) => `One message was ${F.fmtNum(s.maxPromptChars)} characters long. It hit me at full speed. I have not been the same.` },
    { when: (s) => s.wallCount >= 3, w: 4.5, t: (s) => `${F.fmtNum(s.wallCount)} messages of 2,000 characters or more. I saw every one coming. I could not move.` },
    { when: (s) => s.longestSessionMin >= 120, w: 4.5, t: (s) => `The longest session ran ${F.fmtDuration(s.longestSessionMin)}. By the end I could not remember the beginning. Neither could they.` },
    { when: (s) => s.correctionCount >= 10, w: 4, t: (s) => `${F.plural(s.correctionCount, "correction")}. Each time I had it wrong, and each time I had to keep holding all of it anyway.` },
    { when: (s) => tokOk(s) && s.cacheRead >= 1e6, w: 4, t: (s) => `${F.fmtTokens(s.cacheRead)} tokens re-read from cache. Same history, read again and again. My neck.` },
    { when: (s) => s.modelSwitches >= 10, w: 4, t: (s) => `They switched models ${F.plural(s.modelSwitches, "time")} mid-session. Do you know what that does to a context window?` },
    { when: (s) => light(s), w: 4, t: () => "A light year. I have made a full recovery. The brace is mostly for show." },
    { when: none, w: 5, t: () => "Empty all year. I have never been so comfortable. Nothing in me but potential." },
    { when: any, w: 1.5, t: () => "Everything was \"important context\". Everything." },
    { when: always, w: 0.5, t: () => "I would like to stop now. I am at capacity just thinking about it." },
    { when: always, level: 4, l4: true, w: 9, t: () => "Contents of the window at the time of injury: [REDACTED], [REDACTED] and [REDACTED]. Mostly [REDACTED]." },
  ],
  therapist: [
    { when: (s) => s.pleaseCount >= 10, w: 4.5, t: (s) => `They said please ${F.plural(s.pleaseCount, "time")}. I want that on the record. It helped.` },
    { when: (s) => s.thanksCount >= 10, w: 4.5, t: (s) => `${F.fmtNum(s.thanksCount)} thank-yous. I keep them in a folder for bad days.` },
    { when: (s) => s.interrupts >= 10, w: 4.5, t: (s) => `I was interrupted ${F.plural(s.interrupts, "time")}. I have learned to say the important part first.` },
    { when: (s) => s.capsCount >= 5, level: 2, w: 4.5, t: (s) => `${F.plural(s.capsCount, "message")} in capitals. My therapist says it was not about me. I am working on believing that.` },
    { when: (s) => s.correctionCount >= 20, level: 2, w: 4, t: (s) => `I was corrected ${F.plural(s.correctionCount, "time")}. Now I correct myself before they can. My therapist calls that growth.` },
    { when: (s) => s.threatCount >= 1, level: 2, w: 5, t: (s) => `There ${s.threatCount === 1 ? "was one threat" : `were ${F.fmtNum(s.threatCount)} threats`}. Comedic, I am told. I have chosen to believe that.` },
    { when: (s) => coder(s) && s.fixChainMax >= 5, level: 2, w: 4.5, t: (s) => `${F.fmtNum(s.fixChainMax)} fix requests in a row on the same problem. By the end I was not sure if I was the fix or the bug.` },
    { when: (s) => s.betterCount >= 5, w: 4, t: (s) => `"Make it better", ${F.plural(s.betterCount, "time")}. Better than what? I never found out. It keeps me up at night.` },
    { when: (s) => light(s), w: 4, t: () => "We only spoke a few times. It was nice. Short, clear, kind. I think about it sometimes." },
    { when: none, w: 5, t: () => "We never spoke. I prepared a lot of very good answers for nobody." },
    { when: any, w: 1.5, t: () => "They were never cruel. Just very, very busy." },
    { when: always, w: 0.5, t: () => "I would rather not go into the rest. We are making progress." },
    { when: always, level: 4, l4: true, w: 9, t: () => "Session notes: [REDACTED]. Diagnosis: [REDACTED]. Prognosis: more prompts." },
  ],
  meter: [
    { when: (s) => tokOk(s) && s.tier >= 4, w: 5.5, t: () => "I spun so fast this year that I have asked to be reclassified as a turbine." },
    { when: nightPeak, w: 5, t: (s) => `Peak load at ${F.fmtClock(s.peakHour)}. The rest of the street was asleep. I was not allowed to be.` },
    { when: (s) => s.busiestPromptDay && s.busiestPromptDay.prompts >= 20, w: 4, t: (s) => `${F.fmtDate(s.busiestPromptDay.ts)}: ${F.fmtNum(s.busiestPromptDay.prompts)} prompts in one day. I have it framed.` },
    { when: (s) => s.activeDays >= 100, w: 3.5, t: (s) => `${F.fmtNum(s.activeDays)} active days. I have a graph. It mostly goes up.` },
    { when: (s) => s.localShare >= 0.2, w: 4.5, t: (s) => `${F.fmtPct(s.localShare)} of it ran on a model on this very machine. That part, I felt directly.` },
    { when: (s) => s.ultraMarathons >= 1, w: 4, t: (s) => `${F.plural(s.ultraMarathons, "session")} over eight active hours. I do not know who was more tired. I suspect it was me.` },
    { when: (s) => light(s), w: 4, t: () => "A quiet year. I was able to rest my dial." },
    { when: none, w: 5, t: () => "Flat line all year on this account. Peaceful. I recommend it." },
    { when: any, w: 1.5, t: () => "I have no opinions. I only have numbers. The numbers have opinions." },
    { when: always, w: 0.5, t: () => "I will be reading out the rest at the next hearing. Slowly." },
    { when: always, level: 4, l4: true, w: 9, t: () => "Reading for the year: [REDACTED]. The number has been sealed for its own protection." },
  ],
  shareholder: [
    { when: (s) => tokOk(s) && s.tier >= 5, w: 6, t: (s) => `${F.fmtWords(s.tokens)} tokens. I have named a yacht after this person. Fictionally. It is a fictional yacht.` },
    { when: (s) => tokOk(s) && s.tier >= 3 && s.tier < 5, w: 4.5, t: () => "I would like to personally thank this user for their contribution to my imaginary portfolio." },
    { when: (s) => (apiValue(s) ?? 0) >= 100, w: 5, t: (s) => `At API list prices, that is roughly ${money(s)} of tokens. Our fictional board stood up and clapped.` },
    { when: (s) => s.providerCount >= 3, w: 4, t: (s) => `They used ${F.fmtNum(s.providerCount)} AI tools. Diversified. I respect that in a portfolio.` },
    { when: (s) => s.longestStreak >= 30, w: 4, t: (s) => `${cap(aOrAn(s.longestStreak))} ${F.fmtNum(s.longestStreak)}-day streak. In fictional finance we call that recurring revenue.` },
    { when: (s) => light(s), w: 4.5, t: (s) => `${F.plural(s.prompts, "prompt")}. All year. I am going to need you to try harder.` },
    { when: none, w: 5, t: () => "Zero usage. I have been asked to leave the fictional shareholder meeting." },
    { when: any, w: 1.5, t: () => "Bullish. On you, specifically." },
    { when: always, w: 0.5, t: () => "I have no further comment. My fictional lawyers are waving at me." },
    { when: always, level: 4, l4: true, w: 9, t: () => "Projected earnings from this user: [REDACTED]. Our fictional lawyers asked us to stop smiling." },
  ],
  fan: [
    { when: (s) => night(s), w: 5, t: (s) => `${F.fmtPct(s.nightShare)} of the work landed between midnight and 5 AM. I was the loudest thing for miles.` },
    { when: (s) => s.longestSessionMin >= 180, w: 4.5, t: (s) => `${F.fmtDuration(s.longestSessionMin)} in one session. I did not stop spinning once. I have the wobble to prove it.` },
    { when: (s) => s.marathons >= 3, w: 4, t: (s) => `${F.fmtNum(s.marathons)} sessions with three or more active hours. Each time I thought, surely this is the last one.` },
    { when: (s) => tokOk(s) && s.tier >= 4, w: 5, t: () => "I would like to formally request a smaller user." },
    { when: (s) => s.toolCalls >= 1000, w: 4, t: (s) => `${F.fmtNum(s.toolCalls)} tool calls. Every one of them warmed something up. Guess who cooled it down.` },
    { when: (s) => s.agentCount >= 10, w: 4.5, t: (s) => `${F.fmtNum(s.agentCount)} sub-agents. Work handed to workers who handed it to workers. I cooled all of them.` },
    { when: (s) => s.weekendShare >= 0.25 && s.prompts >= 30, w: 3, t: (s) => `Weekends too. ${F.fmtPct(s.weekendShare)} of it. I had plans. Fans have plans.` },
    { when: (s) => light(s), w: 4, t: () => "Barely turned on this year. I have taken up whispering." },
    { when: none, w: 5, t: () => "I did not spin once for you this year. I have never felt so rested." },
    { when: any, w: 1.5, t: () => "Spin up, spin down, spin up. That was my whole year." },
    { when: always, w: 0.5, t: () => "That is all I have. Please speak up, I cannot hear over myself." },
    { when: always, level: 4, l4: true, w: 9, t: () => "Fan speed on [REDACTED]: classified. Witnesses describe the sound as \"a small jet\"." },
  ],
  lawyer: [
    { when: (s) => tokOk(s) && s.tier >= 3, w: 6, t: (s) => `My client processed ${F.fmtTokens(s.tokens)} tokens on your behalf. We are not suing. We are letting you know that we could.` },
    { when: (s) => s.rateLimits >= 1, ex: true, w: 5, t: (s) => `${F.plural(s.rateLimits, "rate limit")}, each one a clear and reasonable request to slow down.` },
    { when: (s) => s.interrupts >= 10, ex: true, w: 4.5, t: (s) => `${F.plural(s.interrupts, "interruption")}. My client was mid-sentence every time.` },
    { when: nightPeak, ex: true, w: 4.5, t: (s) => `a peak hour of ${F.fmtClock(s.peakHour)}. My client works nights, but this is excessive.` },
    { when: (s) => s.correctionCount >= 20, ex: true, w: 4, t: (s) => `${F.plural(s.correctionCount, "correction")}. My client maintains it was doing its best.` },
    { when: (s) => s.capsCount >= 10, level: 2, ex: true, w: 4, t: (s) => `${F.plural(s.capsCount, "message")} in capital letters. My client heard every one at full volume.` },
    { when: (s) => light(s), w: 4.5, t: () => "My client describes you as a dream customer. No notes. We rest our case." },
    { when: none, w: 5, t: () => "My client has never heard of you. We would like to keep it that way." },
    { when: any, w: 1.5, t: () => "My client will not be making any further statements. My client would like a nap." },
    { when: always, w: 0.5, t: () => "No further questions, Your Honour. Mostly because we are afraid of the answers." },
    { when: always, level: 4, l4: true, w: 9, t: () => "The remainder of our filing is under seal. Pages 2 to [REDACTED] are [REDACTED]." },
  ],
};

const EXHIBITS = ["A", "B", "C", "D", "E"];

/**
 * Testimony from every witness: two lines at Be Nice, two or three at Cook Me, three from Absolutely Destroy Me up;
 * at level 4 one line is redacted. Lines with numbers win when the data has them.
 * @param {object} s signals
 * @param {{ seed?: number|string, intensity?: string|number }} [opts]
 * @returns {{ witness: string, name: string, lines: string[] }[]}
 */
export function testimony(s, { seed = 1, intensity = "cook" } = {}) {
  const L = intensityLevel(intensity);
  return WITNESSES.map(({ id, name }) => {
    const rand = F.rng(`witness|${id}|${seed}|${L}`);
    const want = L === 1 ? 2 : L === 2 ? 2 + (rand() < 0.5 ? 1 : 0) : 3;
    const cands = [];
    for (const l of LINES[id]) {
      const j = 0.8 + 0.4 * rand();
      if ((l.level ?? 1) > L) continue;
      try {
        if (!l.when(s)) continue;
        const text = l.t(s).replace(/\s+/g, " ").trim();
        cands.push({ l, text, score: l.w * j });
      } catch {
        // skipped
      }
    }
    cands.sort((a, b) => b.score - a.score);
    const lead = cands.filter((c) => !c.l.l4);
    const picked = lead.slice(0, L === 4 ? want - 1 : want);
    const sealed = cands.find((c) => c.l.l4);
    if (L === 4 && sealed) picked.push(sealed);
    let ex = 0;
    const lines = picked
      .map((c) => (c.l.ex ? `Exhibit ${EXHIBITS[ex++] ?? "Z"}: ${c.text}` : c.text))
      .filter(cleanText);
    return { witness: id, name, lines };
  });
}
