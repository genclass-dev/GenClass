// The year in numbers. Collectors (src/collect/providers/*, and the browser's export reader) feed one accumulator with
// what each tool recorded: messages the person typed, the assistant's replies with their token counts, tool calls,
// errors, bare activity. finish() turns it into WrappedData: plain JSON, a few tens of kilobytes, which is everything
// the story, the roasts and the card are made from.
//
// Invariants:
// - No message text is kept, except quote candidates: redacted (text.mjs redact), clipped, never from a message that
//   looksSensitive(), at most a few per category. Everything else is counts.
// - Every record outside the chosen year is ignored (and counted as such). Times are the machine's local time.
// - The same record seen twice (a resumed session copies its history, a tool writes one reply in several lines) counts
//   once: callers pass an `id`, or a prompt's (provider, session, time, text) is its key.
// - Memory stays bounded however large the history: maps that grow with the data are pruned.
// - Numbers a tool did not record are never made up here: a reply without token counts is `estimated` only when the
//   collector estimated it, and finish() says which providers' tokens are recorded, estimated or missing.

import { priceOf, priceReply } from "./pricing.mjs";
import { analyzePrompt, clip, hash52, isInterrupt, isTyped, looksSensitive, normalizeForRepeat, phrases, PROMPT_FLAGS, topics } from "./text.mjs";

const DAY = 86_400_000;
const MAX_PHRASES = 60_000;
const MAX_REPEATS = 40_000;
const QUOTES_PER_CAT = 8;
/** Gap after which two events of one session are two stretches of work, not one (for active time). */
const ACTIVE_GAP = 15 * 60_000;

/** The categories a quote candidate can be filed under, and what earns a message a place in each. */
export const QUOTE_CATS = ["first", "unhinged", "ambitious", "tinyBig", "correction", "threat", "doubt", "late", "longest", "yolo", "polite", "chaos", "question"];

/**
 * A fresh accumulator for `year` (local calendar year). Collectors call its methods; finish() returns WrappedData.
 * `now` bounds the year (records "from the future" are clock skew and are dropped).
 */
export function createAccumulator({ year = new Date().getFullYear(), now = Date.now(), quotes = true } = {}) {
  const mid = new Array(368);
  for (let d = 0; d < 368; d++) mid[d] = new Date(year, 0, 1 + d).getTime();
  const yearStart = mid[0];
  const yearEnd = new Date(year + 1, 0, 1).getTime();
  const days = Math.round((yearEnd - yearStart) / DAY);
  const jan1Dow = new Date(year, 0, 1).getDay();
  const limit = Math.min(yearEnd, now + DAY);

  const dTokens = new Float64Array(days);
  const dOutput = new Float64Array(days);
  const dPrompts = new Uint32Array(days);
  const dReplies = new Uint32Array(days);
  const week = new Uint32Array(168);
  const weekReplies = new Uint32Array(168);
  const hourTokens = new Float64Array(24);
  const minutes = new Uint8Array(Math.ceil((days * 1440) / 8));

  const providers = new Map();
  const models = new Map();
  const sessions = new Map();
  const projects = new Map();
  const tools = new Map();
  const phraseCounts = new Map();
  const repeats = new Map();
  const topicCounts = Object.create(null);
  const flagCounts = Object.fromEntries(PROMPT_FLAGS.map((f) => [f, 0]));
  const seen = new Set();
  const prices = new Map();
  const quotePool = Object.fromEntries(QUOTE_CATS.map((c) => [c, []]));
  const errors = { api: 0, interrupt: 0, rejected: 0, abort: 0, tool: 0, rateLimit: 0 };
  const sources = [];
  const notes = [];
  const lengthBuckets = new Uint32Array(7);
  const prompt = { count: 0, chars: 0, words: 0, maxChars: 0, first: null, last: null, chainMax: 0, chains3: 0 };
  let outside = 0;
  let duplicates = 0;
  let quoteId = 0;

  /** Day index (0-based) of a local time in the year, or -1. */
  function dayOf(ts) {
    if (!(ts >= yearStart && ts < limit)) return -1;
    let lo = 0;
    let hi = days - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (mid[m] <= ts) lo = m;
      else hi = m - 1;
    }
    return lo;
  }

  function prov(id) {
    let p = providers.get(id);
    if (!p) {
      p = { id, prompts: 0, replies: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, costed: 0, api: 0, apiReplies: 0, unpriced: 0, estimated: 0, recorded: 0, first: Infinity, last: -Infinity, days: new Uint8Array(Math.ceil(days / 8)), tools: 0, months: new Float64Array(12), monthPrompts: new Uint32Array(12) };
      providers.set(id, p);
    }
    return p;
  }

  function sess(provider, id, ts) {
    const key = `${provider}\u0000${id ?? "?"}`;
    let s = sessions.get(key);
    if (!s) {
      s = { provider, start: ts, end: ts, last: -Infinity, active: 0, prompts: 0, replies: 0, tokens: 0, project: null, model: null, switches: 0, fixRun: 0 };
      sessions.set(key, s);
    }
    return s;
  }

  function markMinutes(d, ts, s) {
    const m0 = Math.floor((ts - yearStart) / 60_000);
    const gap = ts - s.last;
    if (gap > 0 && gap < ACTIVE_GAP) {
      s.active += gap;
      const from = Math.floor((s.last - yearStart) / 60_000);
      for (let m = Math.max(0, from); m <= m0; m++) minutes[m >> 3] |= 1 << (m & 7);
    } else if (m0 >= 0) minutes[m0 >> 3] |= 1 << (m0 & 7);
    if (ts > s.last) s.last = ts;
    if (ts < s.start) s.start = ts;
    if (ts > s.end) s.end = ts;
  }

  /** Common bookkeeping for any timed event; returns its day index or -1 (outside the year). */
  function touch(provider, session, ts, project) {
    const d = dayOf(ts);
    if (d < 0) {
      outside++;
      return { d: -1 };
    }
    const p = prov(provider);
    if (ts < p.first) p.first = ts;
    if (ts > p.last) p.last = ts;
    p.days[d >> 3] |= 1 << (d & 7);
    const s = sess(provider, session, ts);
    if (project && !s.project) s.project = project;
    markMinutes(d, ts, s);
    const hour = Math.min(23, Math.max(0, Math.floor((ts - mid[d]) / 3_600_000)));
    const dow = (jan1Dow + d) % 7;
    const month = new Date(ts).getMonth();
    return { d, p, s, hour, dow, month };
  }

  function offerQuote(cat, text, ts, provider, score) {
    const pool = quotePool[cat];
    if (pool.length >= QUOTES_PER_CAT && pool[pool.length - 1].score >= score) return;
    const t = clip(text, cat === "longest" ? 260 : 220);
    if (t.length < 3 || pool.some((q) => q.text === t)) return;
    pool.push({ id: `q${++quoteId}`, cat, text: t, ts, provider, score });
    pool.sort((a, b) => b.score - a.score);
    if (pool.length > QUOTES_PER_CAT) pool.length = QUOTES_PER_CAT;
  }

  function prune(map, keep) {
    if (map.size <= keep) return;
    const arr = [...map.entries()].sort((a, b) => (b[1].n ?? b[1]) - (a[1].n ?? a[1]));
    map.clear();
    for (const [k, v] of arr.slice(0, Math.floor(keep / 2))) map.set(k, v);
  }

  const acc = {
    year,
    yearStart,

    /**
     * A message the person typed. `text` is read for counters and quote candidates and then dropped. Messages a tool
     * logged as the user's but the person did not type (command output, interrupt notes) are recognised here.
     * Returns false when the record was a duplicate, outside the year, or not typed.
     */
    prompt({ provider, session, ts, text, project = null, id = null }) {
      if (typeof text !== "string") return false;
      if (isInterrupt(text)) {
        acc.error({ provider, session, ts, kind: "interrupt" });
        return false;
      }
      if (!isTyped(text)) return false;
      const key = hash52(`${provider}|p|${id ?? `${session}|${ts}|${text.slice(0, 200)}`}`);
      if (seen.has(key)) {
        duplicates++;
        return false;
      }
      seen.add(key);
      const t = touch(provider, session, ts, project);
      if (t.d < 0) return false;
      const { d, p, s, hour, dow, month } = t;
      p.prompts++;
      p.monthPrompts[month]++;
      s.prompts++;
      dPrompts[d]++;
      week[dow * 24 + hour]++;
      prompt.count++;
      const a = analyzePrompt(text, hour);
      prompt.chars += a.chars;
      prompt.words += a.words;
      if (a.chars > prompt.maxChars) prompt.maxChars = a.chars;
      lengthBuckets[a.chars < 10 ? 0 : a.chars < 30 ? 1 : a.chars < 80 ? 2 : a.chars < 200 ? 3 : a.chars < 500 ? 4 : a.chars < 2000 ? 5 : 6]++;
      for (const f of a.flags) flagCounts[f]++;
      // "fix the fix that fixed the fix": a run of prompts in one session that each ask for a fix or say it is broken
      if (a.flags.includes("fix") || a.flags.includes("stillBroken")) {
        s.fixRun++;
        if (s.fixRun > prompt.chainMax) prompt.chainMax = s.fixRun;
        if (s.fixRun === 3) prompt.chains3++;
      } else s.fixRun = 0;
      for (const tp of topics(text)) topicCounts[tp] = (topicCounts[tp] ?? 0) + 1;
      if (project) {
        const pr = projects.get(project) ?? { n: 0, prompts: 0, tokens: 0, days: new Set(), sessions: new Set() };
        pr.prompts++;
        pr.n++;
        pr.days.add(d);
        pr.sessions.add(`${provider}|${session}`);
        projects.set(project, pr);
      }
      if (a.chars <= 400) {
        for (const ph of phrases(text)) phraseCounts.set(ph, (phraseCounts.get(ph) ?? 0) + 1);
        if (phraseCounts.size > MAX_PHRASES) prune(phraseCounts, MAX_PHRASES);
        const norm = normalizeForRepeat(text);
        if (norm.length >= 4 && a.words <= 24) {
          const r = repeats.get(norm);
          if (r) r.n++;
          else repeats.set(norm, { n: 1 });
          if (repeats.size > MAX_REPEATS) prune(repeats, MAX_REPEATS);
        }
      }
      if (!prompt.first || ts < prompt.first.ts) prompt.first = { ts, provider, ok: quotes && !looksSensitive(text) && a.words >= 2, text: quotes ? clip(text, 220) : "" };
      if (!prompt.last || ts > prompt.last.ts) prompt.last = { ts, provider };
      if (quotes && a.words >= 2 && !looksSensitive(text)) {
        const f = new Set(a.flags);
        const caps = a.upperShare;
        if (f.has("allCaps") || f.has("shout") || f.has("swear") || (f.has("exclaim") && f.has("stillBroken"))) offerQuote("unhinged", text, ts, provider, caps * 3 + (f.has("swear") ? 2 : 0) + (f.has("exclaim") ? 1 : 0) + Math.min(1, a.words / 20));
        if (f.has("ambition") || (f.has("everything") && f.has("build"))) offerQuote("ambitious", text, ts, provider, (f.has("ambition") ? 2 : 1) + Math.min(2, a.words / 30));
        if (f.has("tinyBig")) offerQuote("tinyBig", text, ts, provider, 10 - a.words);
        if (f.has("correction") && a.words <= 30) offerQuote("correction", text, ts, provider, 2 + (f.has("stillBroken") ? 1 : 0) + caps);
        if (f.has("threat")) offerQuote("threat", text, ts, provider, 3 + caps);
        if (f.has("doubt")) offerQuote("doubt", text, ts, provider, 2 + Math.min(1, a.words / 15));
        if (f.has("late") && a.words >= 3 && a.words <= 40) offerQuote("late", text, ts, provider, (5 - hour) + (f.has("stillBroken") ? 2 : 0) + (f.has("urgent") ? 1 : 0));
        if (f.has("yolo") || f.has("shipIt")) offerQuote("yolo", text, ts, provider, 2 + (f.has("urgent") ? 1 : 0));
        if (f.has("please") && f.has("thanks") && a.words <= 40) offerQuote("polite", text, ts, provider, 1 + (f.has("sorry") ? 1 : 0));
        if (f.has("rewrite") || f.has("oneMore")) offerQuote("chaos", text, ts, provider, (f.has("rewrite") ? 2 : 1) + (f.has("everything") ? 1 : 0));
        if (f.has("question") && a.words >= 4 && a.words <= 25 && topics(text).length === 0) offerQuote("question", text, ts, provider, 1 + a.words / 100);
        if (a.chars >= 1500) offerQuote("longest", text, ts, provider, a.chars);
      }
      return true;
    },

    /**
     * One reply of the assistant (one API response). Token fields are the tool's own record; `estimated` marks counts
     * the collector worked out from text length. `cost` is a cost the tool itself recorded (USD), if any.
     */
    reply({ provider, session, ts, model = null, input = 0, output = 0, reasoning = 0, cacheRead = 0, cacheWrite = 0, cacheWrite1h = 0, speed = null, geo = null, cost = null, estimated = false, id = null, tools: toolNames = null, project = null }) {
      if (id !== null) {
        const key = hash52(`${provider}|r|${id}`);
        if (seen.has(key)) {
          duplicates++;
          return false;
        }
        seen.add(key);
      }
      const t = touch(provider, session, ts, project);
      if (t.d < 0) return false;
      const { d, p, s, hour, dow, month } = t;
      input = num(input);
      output = num(output);
      reasoning = num(reasoning);
      cacheRead = num(cacheRead);
      cacheWrite = num(cacheWrite);
      const total = input + output + reasoning + cacheRead + cacheWrite;
      p.replies++;
      p.input += input;
      p.output += output;
      p.reasoning += reasoning;
      p.cacheRead += cacheRead;
      p.cacheWrite += cacheWrite;
      p.months[month] += total;
      if (estimated) p.estimated++;
      else if (total > 0) p.recorded++;
      // API-equivalent: the tool's own recorded cost when it kept one, else list price; unknown models stay unpriced
      const recordedCost = typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null;
      let price = prices.get(model);
      if (price === undefined) prices.set(model, (price = model ? priceOf(model) : null));
      let api = recordedCost;
      if (recordedCost !== null) {
        p.cost += recordedCost;
        p.costed++;
      } else if (total > 0) {
        api = priceReply(price, { input, output, reasoning, cacheRead, cacheWrite, cacheWrite1h: num(cacheWrite1h), speed, geo });
      }
      if (api !== null) {
        p.api += api;
        p.apiReplies++;
      } else p.unpriced += total;
      if (speed === "fast") p.fast = (p.fast ?? 0) + 1;
      s.replies++;
      s.tokens += total;
      if (model) {
        if (s.model && s.model !== model) s.switches++;
        s.model = model;
        const mk = `${provider}\u0000${model}`;
        let m = models.get(mk);
        if (!m) {
          const pr = price;
          m = { provider, model, replies: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, api: 0, unpriced: 0, price: pr ? { key: pr.key, exact: pr.exact, retired: !!pr.retired } : null, first: ts, last: ts };
          models.set(mk, m);
        }
        m.replies++;
        m.input += input;
        m.output += output;
        m.reasoning += reasoning;
        m.cacheRead += cacheRead;
        m.cacheWrite += cacheWrite;
        if (recordedCost !== null) m.cost += recordedCost;
        if (api !== null) m.api += api;
        else m.unpriced += total;
        if (ts < m.first) m.first = ts;
        if (ts > m.last) m.last = ts;
      }
      dTokens[d] += total;
      dOutput[d] += output + reasoning;
      dReplies[d]++;
      weekReplies[dow * 24 + hour]++;
      hourTokens[hour] += total;
      if (s.project) {
        const pr = projects.get(s.project);
        if (pr) pr.tokens += total;
      }
      if (toolNames) for (const n of toolNames) acc.tool({ provider, session, ts, name: n, _counted: true });
      return true;
    },

    /** A tool call the assistant made (Bash, Edit, a web search, an MCP tool...). */
    tool({ provider, session, ts, name, _counted = false }) {
      if (!_counted) {
        const t = touch(provider, session, ts, null);
        if (t.d < 0) return false;
      }
      const n = toolName(name);
      tools.set(n, (tools.get(n) ?? 0) + 1);
      prov(provider).tools++;
      return true;
    },

    /** Something that went wrong: kind "api" (an error answer), "rateLimit", "interrupt" (the person stopped it), "rejected" (a tool call they refused), "abort", "tool". */
    error({ provider, session, ts, kind }) {
      if (ts && dayOf(ts) < 0) return false;
      if (kind in errors) errors[kind]++;
      else errors.tool++;
      if (ts && session) touch(provider, session, ts, null);
      return true;
    },

    /** A moment of use with nothing else known (a session file of a tool whose history cannot be read). */
    activity({ provider, session, ts, project = null }) {
      return touch(provider, session, ts, project).d >= 0;
    },

    /** What a session is known to be about, when the tool says so outside its messages. */
    session({ provider, session, ts = null, project = null }) {
      const s = sessions.get(`${provider}\u0000${session ?? "?"}`);
      if (s && project && !s.project) s.project = project;
      if (!s && ts) touch(provider, session, ts, project);
    },

    /** A place that was read (or could not be): shown on the "where this came from" screen. */
    source(src) {
      sources.push({ provider: src.provider, label: src.label ?? null, path: src.path ?? null, files: src.files ?? 0, bytes: src.bytes ?? 0, status: src.status ?? "read", note: src.note ?? null });
    },

    /** A number this tool does not record (tokens, models...), with the reason, so the story never pretends. */
    note(provider, metric, reason) {
      if (!notes.some((n) => n.provider === provider && n.metric === metric)) notes.push({ provider, metric, reason });
    },

    /** True the first time a key is seen, false after: for collectors' own de-duplication (a tool call per line). */
    once(key) {
      const h = hash52(`once|${key}`);
      if (seen.has(h)) return false;
      seen.add(h);
      return true;
    },

    /** The year's first moment (ms): a file last changed before it holds nothing of this year. */
    since: null,

    /** How many records were ignored as duplicates or outside the year (for the collector's own summary). */
    get counts() {
      return { duplicates, outside, prompts: prompt.count, replies: [...providers.values()].reduce((s, p) => s + p.replies, 0), tokens: dTokens.reduce((a, b) => a + b, 0) };
    },

    finish() {
      return finish();
    },
  };

  function finish() {
    const provList = [...providers.values()].map((p) => {
      const tokens = { input: p.input, output: p.output, reasoning: p.reasoning, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite };
      tokens.total = tokens.input + tokens.output + tokens.reasoning + tokens.cacheRead + tokens.cacheWrite;
      let conv = 0;
      for (const s of sessions.values()) if (s.provider === p.id && (s.prompts > 0 || s.replies > 0)) conv++;
      const tokenSource = p.recorded > 0 ? (p.estimated > p.recorded ? "estimated" : "recorded") : p.estimated > 0 ? "estimated" : "none";
      const mods = [...models.values()].filter((m) => m.provider === p.id).sort((a, b) => b.replies - a.replies).map((m) => m.model);
      return {
        id: p.id, prompts: p.prompts, replies: p.replies, conversations: conv, tokens, cost: p.costed ? round2(p.cost) : null,
        api: { usd: round2(p.api), replies: p.apiReplies, recorded: p.costed, unpricedTokens: p.unpriced, fast: p.fast ?? 0 },
        tokenSource, first: Number.isFinite(p.first) ? p.first : null, last: Number.isFinite(p.last) ? p.last : null,
        activeDays: popcount(p.days), tools: p.tools, models: mods.slice(0, 6), months: [...p.months], monthPrompts: [...p.monthPrompts],
      };
    }).filter((p) => p.prompts || p.replies || p.conversations || p.activeDays).sort((a, b) => b.tokens.total - a.tokens.total || b.prompts - a.prompts);

    const totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    let replies = 0;
    let conversations = 0;
    let toolCalls = 0;
    for (const p of provList) {
      for (const k in totals) totals[k] += p.tokens[k];
      replies += p.replies;
      conversations += p.conversations;
      toolCalls += p.tools;
    }
    const sessArr = [...sessions.values()].filter((s) => s.prompts > 0 || s.replies > 0);
    let longest = null;
    let mostPrompts = null;
    let over3h = 0;
    let over8h = 0;
    let activeSum = 0;
    let switches = 0;
    for (const s of sessArr) {
      activeSum += s.active;
      switches += s.switches;
      if (s.active >= 3 * 3_600_000) over3h++;
      if (s.active >= 8 * 3_600_000) over8h++;
      if (!longest || s.active > longest.active) longest = s;
      if (!mostPrompts || s.prompts > mostPrompts.prompts) mostPrompts = s;
    }
    const activeMinutes = popcount(minutes);
    const activeDays = [...dPrompts].reduce((n, v, i) => n + (v > 0 || dReplies[i] > 0 ? 1 : 0), 0);

    const modelList = [...models.values()].map((m) => ({ provider: m.provider, id: m.model, replies: m.replies, tokens: { input: m.input, output: m.output, reasoning: m.reasoning, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, total: m.input + m.output + m.reasoning + m.cacheRead + m.cacheWrite }, cost: m.cost ? round2(m.cost) : null, api: round2(m.api), unpriced: m.unpriced, price: m.price, first: m.first, last: m.last }))
      .sort((a, b) => b.tokens.total - a.tokens.total || b.replies - a.replies).slice(0, 40);

    const top = (map, n, min = 2) => [...map.entries()].map(([k, v]) => [k, typeof v === "number" ? v : v.n]).filter(([, v]) => v >= min).sort((a, b) => b[1] - a[1]).slice(0, n);
    const quotesOut = [];
    if (quotes && prompt.first?.ok && prompt.first.text) quotesOut.push({ id: "q0", cat: "first", text: prompt.first.text, ts: prompt.first.ts, provider: prompt.first.provider, score: 1 });
    for (const c of QUOTE_CATS) for (const q of quotePool[c]) quotesOut.push({ ...q, score: round2(q.score) });
    const repeatList = top(repeats, 15, 3).map(([text, n]) => ({ text: clip(text, 120), n, ok: !looksSensitive(text) })).filter((r) => r.ok).map(({ text, n }) => ({ text, n }));
    const projList = [...projects.entries()].map(([name, v]) => ({ name, prompts: v.prompts, tokens: v.tokens, days: v.days.size, sessions: v.sessions.size })).sort((a, b) => b.prompts - a.prompts).slice(0, 20);

    return {
      v: 1,
      year,
      generated: new Date().toISOString(),
      tz: safeTz(),
      days,
      range: { first: minOrNull(provList.map((p) => p.first)), last: maxOrNull(provList.map((p) => p.last)) },
      totals: { tokens: totals, prompts: prompt.count, replies, conversations, toolCalls, activeDays, activeMinutes, recordedCost: round2(provList.reduce((s, p) => s + (p.cost ?? 0), 0)) || null, apiCost: round2(provList.reduce((s, p) => s + p.api.usd, 0)), unpricedTokens: provList.reduce((s, p) => s + p.api.unpricedTokens, 0) },
      providers: provList,
      models: modelList,
      daily: { tokens: trimZeros([...dTokens]), output: trimZeros([...dOutput]), prompts: trimZeros([...dPrompts]), replies: trimZeros([...dReplies]) },
      week: { prompts: [...week], replies: [...weekReplies] },
      hours: { tokens: [...hourTokens] },
      sessions: {
        count: sessArr.length,
        activeMinutes: Math.round(activeSum / 60_000),
        over3h,
        over8h,
        modelSwitches: switches,
        longest: longest && longest.active > 0 ? { minutes: Math.round(longest.active / 60_000), provider: longest.provider, start: longest.start, end: longest.end, prompts: longest.prompts, replies: longest.replies, tokens: longest.tokens, project: longest.project } : null,
        mostPrompts: mostPrompts && mostPrompts.prompts > 0 ? { prompts: mostPrompts.prompts, provider: mostPrompts.provider, start: mostPrompts.start, minutes: Math.round(mostPrompts.active / 60_000), project: mostPrompts.project } : null,
      },
      prompts: {
        count: prompt.count, chars: prompt.chars, words: prompt.words, maxChars: prompt.maxChars, lengths: [...lengthBuckets], flags: flagCounts,
        topics: Object.entries(topicCounts).sort((a, b) => b[1] - a[1]),
        phrases: top(phraseCounts, 40, 3).filter(([p]) => !looksSensitive(p)),
        repeats: repeatList,
        first: prompt.first ? { ts: prompt.first.ts, provider: prompt.first.provider } : null,
        last: prompt.last,
        fixChainMax: prompt.chainMax, fixChains3: prompt.chains3,
      },
      tools: top(tools, 25, 1),
      errors,
      projects: projList,
      quotes: quotesOut,
      sources,
      notes,
      ignored: { duplicates, outside },
    };
  }

  return acc;
}

/** Tool names as one family: Claude Code's "Bash" and Codex's "shell" and "exec_command" are the same habit. */
export function toolName(name) {
  const n = String(name ?? "tool");
  const mcp = n.match(/^mcp__([^_]+(?:_[^_]+)*?)__/);
  if (mcp) return `mcp:${mcp[1].replace(/^claude_ai_|^plugin_/, "")}`;
  const l = n.toLowerCase();
  if (/^(bash|shell|exec|exec_command|run_shell_command|run_command|execute_command|local_shell|terminal|run_terminal_cmd|bash_output|killshell|write_stdin)$/.test(l)) return "Shell";
  if (/^(edit|multiedit|apply_patch|str_replace\w*|replace|edit_file|search_replace|write_to_file|replace_in_file|patch)$/.test(l)) return "Edit";
  if (/^(write|write_file|create_file)$/.test(l)) return "Write";
  if (/^(read|read_file|view|cat|read_many_files|notebookread)$/.test(l)) return "Read";
  if (/^(grep|glob|search|ls|list_dir|list_files|codebase_search|file_search|grep_search|find|search_files|list_directory)$/.test(l)) return "Search";
  if (/^(webfetch|web_fetch|fetch|websearch|web_search|google_web_search|browse)$/.test(l)) return "Web";
  if (/^(task|agent|spawn_agent|subagent|dispatch_agent)$/.test(l)) return "Agent";
  if (/^(todowrite|todo_write|update_plan|todoread)$/.test(l)) return "Plan";
  return n.length > 40 ? n.slice(0, 40) : n;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function popcount(bytes) {
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    let b = bytes[i];
    while (b) {
      n += b & 1;
      b >>= 1;
    }
  }
  return n;
}

function trimZeros(arr) {
  let end = arr.length;
  while (end > 0 && !arr[end - 1]) end--;
  return arr.slice(0, end).map((v) => (v % 1 ? Math.round(v) : v));
}

function minOrNull(a) {
  const v = a.filter((x) => x != null);
  return v.length ? Math.min(...v) : null;
}

function maxOrNull(a) {
  const v = a.filter((x) => x != null);
  return v.length ? Math.max(...v) : null;
}

function safeTz() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}
