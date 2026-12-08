// The loading screen's lines: generic openers while nothing is known yet, then lines that react to what the
// collectors have really found so far (which tool is being read, how many files, tokens and messages), getting more
// concerned as the numbers grow.
//
// Invariants:
// - A reactive line only states numbers that are in `progress`; nothing is estimated or invented.
// - Deterministic: the same progress and seed give the same line. Lines rotate every few seconds of elapsed time, so
//   a screen that polls sees variety without randomness.
// - No em dashes, no emoji.

import * as F from "./format.mjs";
import { providerInfo } from "./providers.mjs";

/** Lines for the start, before anything has been found. */
export const OPENERS = [
  "Contacting the International Token Authority...",
  "Checking whether your GPU qualifies for overtime...",
  "Calculating the environmental consequences of \"one more change\"...",
  "Reviewing your questionable relationship with autocomplete...",
  "Determining whether you have ever written code yourself...",
  "Searching for evidence of a healthy sleep schedule...",
  "Reconstructing your digital crime scene...",
  "Counting the number of times you blamed the AI...",
  "Assessing the emotional damage inflicted on your coding assistant...",
  "Your data center has requested legal representation...",
  "This is taking longer than expected. What have you been doing?",
  "Interviewing your context window. It is not cooperating...",
  "Locating every time you said \"just a quick question\"...",
  "Cross-referencing your bedtime with your commit history...",
  "Asking your AI how it is really doing...",
  "Measuring the distance between \"small change\" and \"rewrite\"...",
  "Counting exclamation marks. Please hold...",
  "Dusting the keyboard for fingerprints...",
  "Checking how many tabs you left open. Emotionally...",
  "Translating \"make it better\" into a specification. This may take forever...",
  "Notifying the cooling fans...",
  "Reading the terms of service you did not read...",
  "Estimating how many times you said \"no, the other one\"...",
  "Looking for the bug you fixed more than once...",
  "Polishing the trophies for the awards ceremony...",
  "Briefing the jury. They have questions already...",
  "Warming up the roast. Medium rare, or classified?",
  "Calibrating the Department of Questionable Decisions...",
  "Opening the file marked \"do not open\"...",
  "Checking whether \"you decide\" counts as management...",
  "Asking the electricity meter for a statement...",
  "Searching for the last time you read an error message all the way through...",
  "Following a trail of \"continue\"s...",
  "Sorting your prompts into \"reasonable\" and \"the rest\"...",
  "Preparing a safe space for your AI to testify...",
  "Reviewing security footage from 3 AM...",
  "Contacting your second-favourite model for comment...",
  "Measuring the blast radius of \"refactor everything\"...",
  "Checking if your streak is a habit or a cry for help...",
  "Unfolding a very long receipt...",
  "Locating your sense of scope...",
  "Asking the token counter to sit down before we show it this...",
  "Rehearsing the closing statement...",
];

/** Concern, 0 (nothing yet) to 5 (geological), from what has been found so far. */
export function concernLevel(progress) {
  const tok = num(progress?.tokens);
  const pr = num(progress?.prompts);
  if (tok >= 5e9 || pr >= 50_000) return 5;
  if (tok >= 1e9 || pr >= 20_000) return 4;
  if (tok >= 3e8 || pr >= 5000) return 3;
  if (tok >= 5e7 || pr >= 1000) return 2;
  if (tok >= 1e6 || pr >= 100) return 1;
  return 0;
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Bytes as people read them: "812 KB", "3.4 GB". */
function fmtBytes(b) {
  if (b >= 1e9) return `${F.fmtNum(b / 1e9, 1)} GB`;
  if (b >= 1e6) return `${F.fmtNum(b / 1e6, 1)} MB`;
  if (b >= 1e3) return `${F.fmtNum(b / 1e3)} KB`;
  return `${F.fmtNum(b)} bytes`;
}

/** Lines by what is known. Each `when` reads only `progress`; each `t` states only numbers from it. */
const LINES = [
  // which tool is being read
  { when: (p) => p.phase === "discover" && !p.provider, t: () => "Looking for AI tools on this machine..." },
  { when: (p) => p.phase === "discover" && !p.provider, t: () => "Checking the usual hiding places for AI history..." },
  { when: (p) => p.phase === "discover" && p.provider, t: (p) => `Found ${name(p)}. Knocking politely...` },
  { when: (p) => p.phase === "discover" && p.provider, t: (p) => `${name(p)} is here. Of course it is.` },
  { when: (p) => p.phase === "read" && p.provider, t: (p) => `Opening ${name(p)}'s filing cabinet...` },
  { when: (p) => p.phase === "read" && p.provider, t: (p) => `Reading ${name(p)}'s side of the story...` },
  { when: (p) => p.phase === "read" && p.provider, t: (p) => `Interviewing ${name(p)}. It has a lot to say...` },
  { when: (p) => p.phase === "read" && p.provider === "claude-code", t: () => "Opening Claude Code's filing cabinet. It is a very large cabinet..." },
  { when: (p) => p.phase === "read" && p.provider === "codex", t: () => "Unrolling the Codex scrolls..." },
  { when: (p) => p.phase === "read" && p.provider === "cursor", t: () => "Asking Cursor what it saw..." },
  { when: (p) => p.phase === "read" && (p.provider === "chatgpt" || p.provider === "claude-ai"), t: (p) => `Reading your ${name(p)} export. Every last chat...` },
  { when: (p) => p.phase === "read" && p.provider && /^(ollama|lm-studio|jan)$/.test(p.provider), t: (p) => `${name(p)} lives on this machine. Checking under the fan...` },
  // files and bytes
  { when: (p) => num(p.files) >= 50, t: (p) => `${F.fmtNum(p.files)} files read so far. The paper trail is long.` },
  { when: (p) => num(p.files) >= 1000, t: (p) => `${F.fmtNum(p.files)} files. This is not a history. This is an archive.` },
  { when: (p) => num(p.bytes) >= 1e8, t: (p) => `${fmtBytes(p.bytes)} of AI history so far. We may need a bigger table.` },
  { when: (p) => num(p.bytes) >= 1e9, t: (p) => `${fmtBytes(p.bytes)} of conversations. Some people keep diaries. You kept this.` },
  // tokens, by concern
  { when: (p) => num(p.tokens) > 0 && num(p.tokens) < 1e6, t: (p) => `${F.fmtTokens(p.tokens)} tokens so far. Promising, in a quiet way.` },
  { when: (p) => num(p.tokens) >= 1e6 && num(p.tokens) < 5e7, t: (p) => `${F.fmtTokens(p.tokens)} tokens so far. Warming up.` },
  { when: (p) => num(p.tokens) >= 5e7 && num(p.tokens) < 3e8, t: (p) => `${F.fmtTokens(p.tokens)} tokens so far. Checking whether this is one person.` },
  { when: (p) => num(p.tokens) >= 5e7 && num(p.tokens) < 3e8, t: (p) => `${F.fmtTokens(p.tokens)} tokens and counting. The counter has started sweating.` },
  { when: (p) => num(p.tokens) >= 3e8 && num(p.tokens) < 1e9, t: (p) => `${F.fmtWords(p.tokens)} tokens so far. Notifying the cooling fans...` },
  { when: (p) => num(p.tokens) >= 3e8 && num(p.tokens) < 1e9, t: (p) => `${F.fmtWords(p.tokens)} tokens. We are going to need a bigger chart.` },
  { when: (p) => num(p.tokens) >= 1e9 && num(p.tokens) < 5e9, t: (p) => `${F.fmtWords(p.tokens)} tokens so far. Alerting the grid operator...` },
  { when: (p) => num(p.tokens) >= 1e9 && num(p.tokens) < 5e9, t: (p) => `${F.fmtWords(p.tokens)} tokens. Please remain calm. We are not.` },
  { when: (p) => num(p.tokens) >= 5e9, t: (p) => `${F.fmtWords(p.tokens)} tokens so far. Seismologists have been notified.` },
  { when: (p) => num(p.tokens) >= 5e9, t: (p) => `${F.fmtWords(p.tokens)} tokens. This is no longer a Wrapped. It is a geological survey.` },
  // messages
  { when: (p) => num(p.prompts) >= 1 && num(p.prompts) < 100, t: (p) => `${F.plural(p.prompts, "message")} found so far. Lovely. Manageable. Suspicious.` },
  { when: (p) => num(p.prompts) >= 1000, t: (p) => `${F.fmtNum(p.prompts)} messages so far. You type a lot for someone who uses AI to type.` },
  { when: (p) => num(p.prompts) >= 5000, t: (p) => `${F.fmtNum(p.prompts)} messages. Our readers have asked for a break.` },
  { when: (p) => num(p.prompts) >= 20_000, t: (p) => `${F.fmtNum(p.prompts)} messages. At this point the AI should be asking you for help.` },
  { when: (p) => num(p.replies) >= 10_000, t: (p) => `${F.fmtNum(p.replies)} replies so far. Your AI has been busy. Very busy.` },
  { when: (p) => num(p.replies) > 0 && num(p.prompts) > 0 && num(p.replies) / num(p.prompts) >= 8, t: (p) => `${F.fmtNum(p.replies / p.prompts)} AI replies per message so far. Your agents do laps.` },
  // time
  { when: (p) => num(p.elapsedMs) >= 20_000, t: () => "This is taking longer than expected. What have you been doing?" },
  { when: (p) => num(p.elapsedMs) >= 40_000, t: () => "Still reading. You have had a very, very full year." },
  // analysis and done
  { when: (p) => p.phase === "analyze", t: () => "Analysing. The comedians are sharpening their pencils..." },
  { when: (p) => p.phase === "analyze", t: () => "Crunching the numbers. Some of them are crunching back..." },
  { when: (p) => p.phase === "analyze" && num(p.tokens) >= 1e9, t: (p) => `Analysing ${F.fmtWords(p.tokens)} tokens. The jury has been told to bring snacks.` },
  { when: (p) => p.phase === "analyze" && num(p.prompts) > 0 && num(p.prompts) < 100, t: () => "Analysing. This will not take long. You have been very restrained." },
  { when: (p) => p.phase === "done", t: () => "Done. Brace yourself." },
  { when: (p) => p.phase === "done" && num(p.tokens) >= 1e9, t: () => "Done. We are sorry for what you are about to see." },
  { when: (p) => p.phase === "done" && num(p.prompts) === 0 && num(p.replies) === 0, t: () => "Done. We found almost nothing. That is a story too." },
];

function name(p) {
  return providerInfo(p.provider).name;
}

/**
 * A loading line that reacts to what has really been found so far. Lines about bigger numbers win as concern grows;
 * the line rotates with elapsed time (about every 2.5 seconds) and the seed.
 * @param {{ provider?: string|null, files?: number, bytes?: number, tokens?: number, prompts?: number, replies?: number, elapsedMs?: number, phase?: "discover"|"read"|"analyze"|"done" }} progress
 * @param {number|string} [seed]
 */
export function reactiveLine(progress, seed = 1) {
  const p = progress ?? {};
  const tick = Math.floor(num(p.elapsedMs) / 2500);
  const rand = F.rng(`load|${seed}|${tick}|${p.phase ?? ""}|${p.provider ?? ""}`);
  const lines = [];
  for (const l of LINES) {
    try {
      if (l.when(p)) lines.push(l.t(p));
    } catch {
      // skipped
    }
  }
  const level = concernLevel(p);
  // the most concerned lines lead once the numbers are big; otherwise mix in an opener now and then
  const big = lines.filter((t) => /tokens|messages|replies|files|of AI history|of conversations/.test(t));
  if (p.phase === "done" || p.phase === "analyze") {
    const own = lines.filter((t) => /^(Done|Analys|Crunching)/.test(t));
    if (own.length) return own[Math.floor(rand() * own.length) % own.length];
  }
  if (level >= 2 && big.length && rand() < 0.75) return big[Math.floor(rand() * big.length) % big.length];
  if (lines.length && (level >= 1 || rand() < 0.6)) return lines[Math.floor(rand() * lines.length) % lines.length];
  return OPENERS[Math.floor(rand() * OPENERS.length) % OPENERS.length];
}
