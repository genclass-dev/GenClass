// Hand-made WrappedData (the shape model.mjs finish() returns) for character tests: one builder and a dozen people
// with very different years, from someone who barely touched AI to a geological event of tokens.
//
// Invariants: pure and deterministic; every field computeSignals() reads is present; nothing here is real data.

import { PROMPT_FLAGS } from "../src/core/text.mjs";

const DAYS = 365;

/** Hour weights for an ordinary working day (index = hour 0..23). */
const WORK_HOURS = [0.02, 0.01, 0.01, 0.01, 0.01, 0.02, 0.05, 0.2, 0.5, 1, 1, 1, 0.8, 1, 1, 1, 0.9, 0.8, 0.5, 0.4, 0.5, 0.5, 0.3, 0.1];

/**
 * One persona's WrappedData.
 * @param {object} o
 * @param {number} [o.prompts] typed prompts in the year
 * @param {number} [o.tokens] total tokens (0 for none)
 * @param {number} [o.cacheShare] share of tokens that are cache reads
 * @param {number} [o.reasoning] reasoning tokens
 * @param {[string, number][]} [o.providers] [id, share] pairs
 * @param {string[]} [o.models] model ids, biggest first
 * @param {number} [o.activeDays] days with any activity
 * @param {number} [o.streak] longest run of consecutive active days
 * @param {number} [o.startDay] first active day of the year (0-based)
 * @param {number} [o.nightShare] share of prompts between midnight and 5 AM
 * @param {number} [o.weekendShare] share of prompts on Saturday and Sunday
 * @param {object} [o.flags] prompt flag counts (see text.mjs PROMPT_FLAGS)
 * @param {[string, number][]} [o.tools] tool calls by family
 * @param {object} [o.sessions] { count, over3h, over8h, modelSwitches, longestMin }
 * @param {object} [o.errors] { interrupt, rateLimit, api, rejected }
 * @param {number} [o.projects] number of projects
 * @param {number} [o.avgChars] average prompt length in characters
 * @param {number} [o.busiestDayTokens] tokens on the busiest day
 * @param {number} [o.busiestDayPrompts] prompts on the busiest day
 * @param {number} [o.fixChainMax] longest fix chain
 * @param {string[]} [o.topics] topic keys, most common first
 */
export function persona(o = {}) {
  const year = 2026;
  const P = o.prompts ?? 1000;
  const T = o.tokens ?? 10_000_000;
  const cacheShare = o.cacheShare ?? 0.8;
  const reasoning = o.reasoning ?? 0;
  const output = Math.round(T * 0.03);
  const cacheRead = Math.round(Math.max(0, T - reasoning - output) * cacheShare);
  const input = Math.max(0, T - reasoning - output - cacheRead);
  const providers = o.providers ?? [["claude-code", 1]];
  const models = o.models ?? ["claude-sonnet-4-5"];

  // active days: one streak, then every other day
  const activeDays = Math.min(DAYS, o.activeDays ?? 120);
  const streak = Math.min(activeDays, o.streak ?? 10);
  const start = o.startDay ?? 0;
  const act = [];
  for (let d = start; act.length < streak && d < DAYS; d++) act.push(d);
  for (let d = start + streak + 1; act.length < activeDays && d < DAYS; d += 2) act.push(d);
  for (let d = 0; act.length < activeDays && d < DAYS; d++) if (!act.includes(d) && !act.includes(d - 1) && !act.includes(d + 1)) act.push(d);
  act.sort((a, b) => a - b);
  const last = act[act.length - 1] ?? 0;
  const dPrompts = new Array(last + 1).fill(0);
  const dTokens = new Array(last + 1).fill(0);
  const dReplies = new Array(last + 1).fill(0);
  act.forEach((d, i) => {
    dPrompts[d] = Math.floor(P / act.length) + (i < P % act.length ? 1 : 0);
    dTokens[d] = Math.round(T / act.length);
    dReplies[d] = dPrompts[d] * 3;
  });
  if (o.busiestDayTokens && act.length) dTokens[act[Math.floor(act.length / 2)]] = o.busiestDayTokens;
  if (o.busiestDayPrompts && act.length) dPrompts[act[Math.floor(act.length / 3)]] = o.busiestDayPrompts;

  // the week: hours x days of the week
  const hours = [...WORK_HOURS];
  if (o.nightShare !== undefined) {
    const day = hours.reduce((a, v, h) => a + (h < 5 ? 0 : v), 0);
    const night = (o.nightShare * day) / (1 - o.nightShare);
    for (let h = 0; h < 5; h++) hours[h] = night / 5;
  }
  const hSum = hours.reduce((a, b) => a + b, 0);
  const ws = o.weekendShare ?? 2 / 7;
  const dows = [ws / 2, ...new Array(5).fill((1 - ws) / 5), ws / 2];
  const week = new Array(168).fill(0);
  for (let dw = 0; dw < 7; dw++) for (let h = 0; h < 24; h++) week[dw * 24 + h] = Math.round((P * dows[dw] * hours[h]) / hSum);
  const replyWeek = week.map((v) => v * 3);

  const flags = Object.fromEntries(PROMPT_FLAGS.map((f) => [f, 0]));
  Object.assign(flags, o.flags ?? {});
  if (o.nightShare !== undefined) flags.late = Math.round(P * o.nightShare);

  const share = (s) => ({ input: Math.round(input * s), output: Math.round(output * s), reasoning: Math.round(reasoning * s), cacheRead: Math.round(cacheRead * s), cacheWrite: 0 });
  const months = (total) => {
    const m = new Array(12).fill(0);
    const ms = [...new Set(act.map((d) => new Date(year, 0, 1 + d).getMonth()))];
    for (const i of ms) m[i] = total / ms.length;
    return m;
  };
  const tools = o.tools ?? [];
  const toolTotal = tools.reduce((a, [, n]) => a + n, 0);
  const provList = providers.map(([id, s]) => {
    const tk = share(s);
    tk.total = tk.input + tk.output + tk.reasoning + tk.cacheRead + tk.cacheWrite;
    return {
      id, prompts: Math.round(P * s), replies: Math.round(P * s * 3), conversations: Math.max(1, Math.round((P * s) / 12)), tokens: tk, cost: null,
      tokenSource: T > 0 ? "recorded" : "none", first: new Date(year, 0, 1 + act[0]).getTime(), last: new Date(year, 0, 1 + last).getTime(),
      activeDays: act.length, tools: Math.round(toolTotal * s), models: models.slice(0, 2), months: months(tk.total), monthPrompts: months(Math.round(P * s)).map(Math.round),
    };
  }).sort((a, b) => b.tokens.total - a.tokens.total || b.prompts - a.prompts);
  const modelList = models.map((id, i) => {
    const s = i === 0 ? 0.6 : 0.4 / Math.max(1, models.length - 1);
    const tk = share(s);
    tk.total = tk.input + tk.output + tk.reasoning + tk.cacheRead + tk.cacheWrite;
    return { provider: providers[0][0], id, replies: Math.round(P * 3 * s), tokens: tk, cost: null, first: null, last: null };
  });
  const sess = o.sessions ?? {};
  const avgChars = o.avgChars ?? 140;
  const lengths = [0, 0, 0, 0, 0, 0, 0];
  lengths[3] = P;

  return {
    v: 1,
    year,
    generated: "2026-12-05T00:00:00.000Z",
    tz: "UTC",
    days: DAYS,
    range: { first: provList[0]?.first ?? null, last: provList[0]?.last ?? null },
    totals: { tokens: { input, output, reasoning, cacheRead, cacheWrite: 0, total: T }, prompts: P, replies: P * 3, conversations: Math.max(1, Math.round(P / 12)), toolCalls: toolTotal, activeDays: act.length, activeMinutes: act.length * 90, recordedCost: null },
    providers: provList,
    models: modelList,
    daily: { tokens: dTokens, output: dTokens.map((v) => Math.round(v * 0.03)), prompts: dPrompts, replies: dReplies },
    week: { prompts: week, replies: replyWeek },
    hours: { tokens: new Array(24).fill(0) },
    sessions: {
      count: sess.count ?? Math.max(1, Math.round(P / 12)),
      activeMinutes: act.length * 90,
      over3h: sess.over3h ?? 0,
      over8h: sess.over8h ?? 0,
      modelSwitches: sess.modelSwitches ?? 0,
      longest: { minutes: sess.longestMin ?? 95, provider: providers[0][0], start: null, end: null, prompts: 20, replies: 60, tokens: 0, project: null },
      mostPrompts: { prompts: 40, provider: providers[0][0], start: null, minutes: 80, project: null },
    },
    prompts: {
      count: P, chars: P * avgChars, words: Math.round((P * avgChars) / 5), maxChars: o.maxChars ?? avgChars * 6, lengths, flags,
      topics: (o.topics ?? ["react"]).map((k, i) => [k, Math.max(1, Math.round(P / (4 + i)))]),
      phrases: [], repeats: [], first: null, last: null, fixChainMax: o.fixChainMax ?? 2, fixChains3: 0,
    },
    tools,
    errors: { api: 0, interrupt: 0, rejected: 0, abort: 0, tool: 0, rateLimit: 0, ...(o.errors ?? {}) },
    projects: Array.from({ length: o.projects ?? 3 }, (_, i) => ({ name: `project-${i + 1}`, prompts: 10, tokens: 0, days: 3, sessions: 2 })),
    quotes: [],
    sources: providers.map(([id]) => ({ provider: id, label: null, path: null, files: 1, bytes: 0, status: "read", note: null })),
    notes: [],
    ignored: { duplicates: 0, outside: 0 },
  };
}

/** A dozen people with very different years, and the character each one should get. */
export const PERSONAS = {
  barelyUsesAI: { expect: "suspiciously-normal-human", data: persona({ prompts: 12, tokens: 40_000, providers: [["chatgpt", 1]], models: ["gpt-5"], activeDays: 5, streak: 2 }) },
  hundredsOfMillions: {
    expect: "compute-overlord",
    data: persona({ prompts: 3000, tokens: 420_000_000, cacheShare: 0.85, providers: [["claude-code", 0.7], ["cursor", 0.3]], models: ["claude-sonnet-4-5", "claude-opus-4-5"], activeDays: 140, streak: 20, tools: [["Edit", 3000], ["Read", 2500], ["Shell", 2000]], projects: 6 }),
  },
  fiveBillion: {
    expect: "silicon-emperor",
    data: persona({ prompts: 12_000, tokens: 6_200_000_000, cacheShare: 0.93, providers: [["claude-code", 0.8], ["codex", 0.2]], models: ["claude-opus-4-5", "claude-sonnet-4-5", "gpt-5-codex"], activeDays: 230, streak: 45, tools: [["Edit", 30_000], ["Read", 25_000], ["Shell", 20_000], ["Agent", 60]], projects: 9, sessions: { over3h: 10 } }),
  },
  claudeLoyalist: { expect: "knight-of-one-tool", data: persona({ prompts: 1800, tokens: 60_000_000, providers: [["claude-code", 1]], models: ["claude-sonnet-4-5", "claude-opus-4-5"], activeDays: 120, streak: 25, tools: [["Edit", 2000], ["Read", 1600], ["Shell", 1200]] }) },
  codexOnly: { expect: "gpu-whisperer", data: persona({ prompts: 900, tokens: 120_000_000, cacheShare: 0.6, reasoning: 25_000_000, providers: [["codex", 1]], models: ["gpt-5-codex", "gpt-5"], activeDays: 90, tools: [["Shell", 900], ["Edit", 1400], ["Read", 700]] }) },
  multiProvider: {
    expect: "subscription-maximalist",
    data: persona({ prompts: 2500, tokens: 200_000_000, cacheShare: 0.8, providers: [["claude-code", 0.35], ["codex", 0.2], ["cursor", 0.2], ["copilot", 0.1], ["gemini-cli", 0.1], ["chatgpt", 0.05]], models: ["claude-sonnet-4-5", "gpt-5-codex", "gemini-2.5-pro", "claude-opus-4-5", "gpt-5"], activeDays: 130, tools: [["Edit", 2000], ["Read", 1800], ["Shell", 1000]] }),
  },
  chatgptWriter: { expect: "chat-window-philosopher", data: persona({ prompts: 600, tokens: 3_000_000, cacheShare: 0, providers: [["chatgpt", 1]], models: ["gpt-5"], activeDays: 80, topics: ["writing"], flags: { question: 300, please: 40 } }) },
  nightOwl: { expect: "midnight-menace", data: persona({ prompts: 2000, tokens: 30_000_000, providers: [["claude-code", 0.6], ["cursor", 0.4]], nightShare: 0.6, activeDays: 100, tools: [["Edit", 1200], ["Read", 900], ["Shell", 600]] }) },
  incompleteHistory: { expect: "prompt-goblin", data: persona({ prompts: 400, tokens: 8_000_000, providers: [["claude-code", 0.7], ["cursor", 0.3]], activeDays: 50, streak: 12, startDay: 274, flags: { tiny: 150, fix: 30 } }) },
  politeOne: { expect: "polite-hostage-negotiator", data: persona({ prompts: 800, tokens: 12_000_000, providers: [["claude-ai", 0.6], ["claude-code", 0.4]], models: ["claude-sonnet-4-5"], activeDays: 110, flags: { please: 320, thanks: 120 } }) },
  rewriteAddict: { expect: "architectural-arsonist", data: persona({ prompts: 1500, tokens: 40_000_000, providers: [["cursor", 0.6], ["claude-code", 0.4]], activeDays: 100, flags: { rewrite: 60, everything: 30 }, tools: [["Edit", 2500], ["Shell", 400]] }) },
  localOnly: { expect: "local-model-hermit", data: persona({ prompts: 700, tokens: 5_000_000, cacheShare: 0, providers: [["ollama", 0.7], ["lm-studio", 0.3]], models: ["llama3.1:8b", "qwen2.5-coder:7b"], activeDays: 90 }) },
};
