// Signals: every number the roasts, the characters, the awards and the story read, derived once from WrappedData
// (model.mjs). Roasts never read WrappedData directly, so a joke can only ever be about something measured here.
//
// Invariants:
// - Pure. Same data, same signals.
// - A signal that the data cannot support is null (never 0 pretending to be a measurement): templates check for null.
// - Shares are 0..1; counts are whole numbers; tokens are raw counts (format.mjs makes them readable).

import { modelName, providerInfo } from "./providers.mjs";

const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Token tiers, by total tokens in the year: the roasts' and characters' main dial. */
export const TIERS = [
  { tier: 0, min: 0, name: "Bystander" },
  { tier: 1, min: 100_000, name: "Dabbler" },
  { tier: 2, min: 5_000_000, name: "Regular" },
  { tier: 3, min: 50_000_000, name: "Power user" },
  { tier: 4, min: 300_000_000, name: "Industrial" },
  { tier: 5, min: 1_000_000_000, name: "Billionaire" },
  { tier: 6, min: 5_000_000_000, name: "Geological event" },
];

/**
 * Every signal, from WrappedData. Field meanings are documented inline; a template or a character reads only these.
 * @param {object} data WrappedData from model.mjs finish()
 */
export function computeSignals(data) {
  const t = data.totals ?? {};
  const tok = t.tokens ?? { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const providers = data.providers ?? [];
  const models = data.models ?? [];
  const prompts = data.prompts ?? { count: 0, flags: {} };
  const flags = prompts.flags ?? {};
  const daysTokens = data.daily?.tokens ?? [];
  const daysPrompts = data.daily?.prompts ?? [];
  const daysReplies = data.daily?.replies ?? [];
  const week = data.week?.prompts ?? new Array(168).fill(0);
  const weekR = data.week?.replies ?? new Array(168).fill(0);
  const year = data.year ?? new Date().getFullYear();
  const P = prompts.count ?? 0;
  const share = (n) => (P > 0 ? (n ?? 0) / P : 0);

  // hours: prompts by hour (replies where a tool records no prompts)
  const hours = new Array(24).fill(0);
  const dows = new Array(7).fill(0);
  let weekTotal = 0;
  for (let i = 0; i < 168; i++) {
    const v = (week[i] ?? 0) + (P === 0 ? weekR[i] ?? 0 : 0);
    hours[i % 24] += v;
    dows[Math.floor(i / 24)] += v;
    weekTotal += v;
  }
  const peakHour = weekTotal ? hours.indexOf(Math.max(...hours)) : null;
  const peakDow = weekTotal ? dows.indexOf(Math.max(...dows)) : null;
  const nightCount = hours.slice(0, 5).reduce((a, b) => a + b, 0);
  const lateCount = hours.slice(22).reduce((a, b) => a + b, 0) + nightCount;
  const morningCount = hours.slice(5, 9).reduce((a, b) => a + b, 0);
  const workCount = hours.slice(9, 18).reduce((a, b) => a + b, 0);
  const weekendCount = dows[0] + dows[6];

  // months
  const months = new Array(12).fill(0);
  const monthPrompts = new Array(12).fill(0);
  for (const p of providers) {
    (p.months ?? []).forEach((v, i) => (months[i] += v));
    (p.monthPrompts ?? []).forEach((v, i) => (monthPrompts[i] += v));
  }
  const monthScore = months.some((v) => v > 0) ? months : monthPrompts;
  const peakMonth = monthScore.some((v) => v > 0) ? monthScore.indexOf(Math.max(...monthScore)) : null;
  const activeMonths = monthScore.filter((v) => v > 0).length;

  // days and streaks
  const nDays = data.days ?? 365;
  const active = new Array(nDays).fill(false);
  for (let d = 0; d < nDays; d++) active[d] = (daysPrompts[d] ?? 0) > 0 || (daysReplies[d] ?? 0) > 0;
  let best = 0;
  let bestEnd = -1;
  let run = 0;
  for (let d = 0; d < nDays; d++) {
    run = active[d] ? run + 1 : 0;
    if (run > best) {
      best = run;
      bestEnd = d;
    }
  }
  const dayDate = (d) => new Date(year, 0, 1 + d);
  let busiestDay = null;
  for (let d = 0; d < daysTokens.length; d++) if (daysTokens[d] > 0 && (busiestDay === null || daysTokens[d] > daysTokens[busiestDay])) busiestDay = d;
  let busiestPromptDay = null;
  for (let d = 0; d < daysPrompts.length; d++) if (daysPrompts[d] > 0 && (busiestPromptDay === null || daysPrompts[d] > daysPrompts[busiestPromptDay])) busiestPromptDay = d;
  const activeDays = t.activeDays ?? active.filter(Boolean).length;

  // providers and models
  const topProvider = providers[0] ?? null;
  const provTotal = providers.reduce((s, p) => s + (p.tokens.total || p.prompts), 0);
  const topProviderShare = topProvider && provTotal ? (topProvider.tokens.total || topProvider.prompts) / provTotal : null;
  const usedProviders = providers.filter((p) => p.prompts + p.replies > 0);
  const topModel = models[0] ?? null;
  const modelTotal = models.reduce((s, m) => s + (m.tokens.total || m.replies), 0);
  const topModelShare = topModel && modelTotal ? (topModel.tokens.total || topModel.replies) / modelTotal : null;
  const modelFamilies = new Set(models.map((m) => modelName(m.id).split(" ").slice(0, 2).join(" ")));
  const localShare = provTotal ? providers.filter((p) => providerInfo(p.id).kind === "local").reduce((s, p) => s + (p.tokens.total || p.prompts), 0) / provTotal : 0;
  const chatShare = provTotal ? providers.filter((p) => providerInfo(p.id).kind === "chat").reduce((s, p) => s + (p.tokens.total || p.prompts), 0) / provTotal : 0;
  const tokenSources = new Set(providers.map((p) => p.tokenSource));

  const tier = TIERS.filter((x) => tok.total >= x.min).pop();
  const sessions = data.sessions ?? {};
  const tools = data.tools ?? [];
  const toolTotal = tools.reduce((s, [, n]) => s + n, 0);
  const errors = data.errors ?? {};
  const cacheShare = tok.total ? tok.cacheRead / tok.total : null;
  const outShare = tok.total ? (tok.output + tok.reasoning) / tok.total : null;
  const avgChars = P ? prompts.chars / P : null;
  const lengths = prompts.lengths ?? [];
  const quotes = data.quotes ?? [];

  return {
    year,
    // volume
    tokens: tok.total,
    input: tok.input,
    output: tok.output,
    reasoning: tok.reasoning,
    cacheRead: tok.cacheRead,
    cacheWrite: tok.cacheWrite,
    cacheShare, // share of all tokens that were cache reads (agents re-reading the whole context)
    outShare, // share that the model wrote (output + reasoning)
    tier: tier?.tier ?? 0,
    tierName: tier?.name ?? "Bystander",
    prompts: P,
    replies: t.replies ?? 0,
    conversations: t.conversations ?? 0,
    toolCalls: t.toolCalls ?? toolTotal,
    activeDays,
    activeHours: t.activeMinutes ? Math.round(t.activeMinutes / 6) / 10 : 0,
    tokensPerPrompt: P ? tok.total / P : null,
    tokensPerDay: activeDays ? tok.total / activeDays : null,
    promptsPerDay: activeDays ? P / activeDays : null,
    repliesPerPrompt: P ? (t.replies ?? 0) / P : null, // > 10: an agent doing laps on every message
    // time
    peakHour,
    peakDow,
    peakDowName: peakDow === null ? null : DOW[peakDow],
    hours,
    dows,
    nightShare: weekTotal ? nightCount / weekTotal : null, // 00:00 to 04:59
    lateShare: weekTotal ? lateCount / weekTotal : null, // 22:00 to 04:59
    morningShare: weekTotal ? morningCount / weekTotal : null, // 05:00 to 08:59
    workShare: weekTotal ? workCount / weekTotal : null, // 09:00 to 17:59
    weekendShare: weekTotal ? weekendCount / weekTotal : null,
    months,
    monthPrompts,
    peakMonth,
    peakMonthName: peakMonth === null ? null : MONTHS[peakMonth],
    activeMonths,
    longestStreak: best,
    streakStart: best ? dayDate(bestEnd - best + 1).getTime() : null,
    streakEnd: best ? dayDate(bestEnd).getTime() : null,
    busiestDay: busiestDay === null ? null : { ts: dayDate(busiestDay).getTime(), tokens: daysTokens[busiestDay], prompts: daysPrompts[busiestDay] ?? 0 },
    busiestPromptDay: busiestPromptDay === null ? null : { ts: dayDate(busiestPromptDay).getTime(), prompts: daysPrompts[busiestPromptDay] },
    firstTs: data.range?.first ?? null,
    lastTs: data.range?.last ?? null,
    // sessions
    sessions: sessions.count ?? 0,
    longestSessionMin: sessions.longest?.minutes ?? null,
    longestSession: sessions.longest ?? null,
    mostPromptsSession: sessions.mostPrompts ?? null,
    marathons: sessions.over3h ?? 0, // sessions with 3+ active hours
    ultraMarathons: sessions.over8h ?? 0,
    avgSessionMin: sessions.count ? Math.round((sessions.activeMinutes ?? 0) / sessions.count) : null,
    modelSwitches: sessions.modelSwitches ?? 0,
    // providers and models
    providers: usedProviders.map((p) => p.id),
    providerCount: usedProviders.length,
    topProvider: topProvider?.id ?? null,
    topProviderName: topProvider ? providerInfo(topProvider.id).name : null,
    topProviderShare, // loyalty: share of all use in the top provider
    topModel: topModel?.id ?? null,
    topModelName: topModel ? modelName(topModel.id) : null,
    topModelShare,
    modelCount: models.length,
    modelFamilyCount: modelFamilies.size,
    localShare,
    chatShare,
    tokensEstimated: tokenSources.has("estimated") && !tokenSources.has("recorded"),
    tokensPartlyEstimated: tokenSources.has("estimated"),
    tokensMissing: providers.length > 0 && providers.every((p) => p.tokenSource === "none"),
    // prompts: shares are of all typed messages
    avgPromptChars: avgChars,
    maxPromptChars: prompts.maxChars ?? 0,
    tinyShare: share(flags.tiny), // 1 to 4 words
    wallCount: flags.wall ?? 0, // 2,000+ characters
    longShare: P ? ((lengths[5] ?? 0) + (lengths[6] ?? 0)) / P : 0, // 500+ characters
    capsCount: (flags.allCaps ?? 0) + (flags.shout ?? 0),
    capsShare: share((flags.allCaps ?? 0) + (flags.shout ?? 0)),
    betterCount: flags.better ?? 0, // "make it better", "improve it", "more polished"
    fixCount: flags.fix ?? 0,
    fixShare: share(flags.fix),
    stillBrokenCount: flags.stillBroken ?? 0,
    correctionCount: flags.correction ?? 0, // "no", "wrong", "I said", "why did you"
    correctionShare: share(flags.correction),
    againCount: flags.again ?? 0,
    oneMoreCount: flags.oneMore ?? 0,
    rewriteCount: flags.rewrite ?? 0,
    ambitionCount: flags.ambition ?? 0,
    urgentCount: flags.urgent ?? 0,
    pleaseCount: flags.please ?? 0,
    pleaseShare: share(flags.please),
    thanksCount: flags.thanks ?? 0,
    thanksShare: share(flags.thanks),
    sorryCount: flags.sorry ?? 0,
    swearCount: flags.swear ?? 0,
    swearShare: share(flags.swear),
    threatCount: flags.threat ?? 0,
    doubtCount: flags.doubt ?? 0,
    questionShare: share(flags.question),
    yoloCount: flags.yolo ?? 0,
    shipItCount: flags.shipIt ?? 0,
    everythingCount: flags.everything ?? 0,
    tinyBigCount: flags.tinyBig ?? 0, // "build me a startup" in 8 words or fewer
    emojiCount: flags.emoji ?? 0,
    exclaimCount: flags.exclaim ?? 0,
    lateCount: flags.late ?? 0, // typed between midnight and 5am
    fixChainMax: prompts.fixChainMax ?? 0, // longest run of fix / still-broken messages in one session
    fixChains3: prompts.fixChains3 ?? 0, // runs of 3 or more
    topRepeat: prompts.repeats?.[0] ?? null, // { text, n }: the message sent most often, word for word
    repeatCount: (prompts.repeats ?? []).reduce((s, r) => s + r.n, 0),
    topPhrases: prompts.phrases ?? [],
    topics: (prompts.topics ?? []).map(([k, n]) => ({ k, n })),
    topTopic: prompts.topics?.[0]?.[0] ?? null,
    // tools and errors
    tools: tools.map(([name, n]) => ({ name, n })),
    topTool: tools[0]?.[0] ?? null,
    topToolCount: tools[0]?.[1] ?? 0,
    shellShare: toolTotal ? (tools.find(([n]) => n === "Shell")?.[1] ?? 0) / toolTotal : null,
    editCount: tools.filter(([n]) => n === "Edit" || n === "Write").reduce((s, [, n]) => s + n, 0),
    mcpCount: tools.filter(([n]) => n.startsWith("mcp:")).reduce((s, [, n]) => s + n, 0),
    agentCount: tools.find(([n]) => n === "Agent")?.[1] ?? 0,
    apiErrors: (errors.api ?? 0) + (errors.rateLimit ?? 0),
    rateLimits: errors.rateLimit ?? 0,
    interrupts: errors.interrupt ?? 0, // times they stopped the assistant mid-answer
    rejected: errors.rejected ?? 0,
    // projects (private by default)
    projectCount: data.projects?.length ?? 0,
    topProject: data.projects?.[0]?.name ?? null,
    projects: data.projects ?? [],
    // quotes on file (private until approved)
    quoteCount: quotes.length,
    // where the data came from
    sourceCount: (data.sources ?? []).filter((s) => s.status === "read" || s.status === "partial").length,
    notes: data.notes ?? [],
  };
}

export { DOW, MONTHS };
