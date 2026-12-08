// What a shared Wrapped may contain, and the one function that builds it. The person picks elements in the sharing
// studio; buildPublic() copies exactly those, already rendered as numbers and short strings, into a small JSON object.
// That object is the whole public artifact: the share page's HTML, its metadata, its image and its API serve it and
// nothing else, so anything not selected never leaves the person's browser.
//
// Invariants:
// - buildPublic(view, selection) reads only what the selection names. There is no "include everything" path.
// - Personal conversation insights (quotes, topics, phrases, projects, conversation awards, the Wall of Shame) are off
//   by default and in every preset but The Absolute Menace, which turns on only the Wall of Shame; a quote appears only
//   if the person approved that exact text, and it is redacted again here.
// - validatePublic() is the server's whitelist: unknown keys are dropped, every string is length-capped and every
//   number range-checked, the total is size-capped. The client and the server run the same code.
// - No ranking, percentile or comparison with other people is part of the payload.

import { redact, looksSensitive } from "./text.mjs";

export const PUBLIC_VERSION = 1;
export const MAX_PUBLIC_BYTES = 24_000;

/** Card themes (colourways) and backgrounds the renderer knows. */
export const THEMES = ["arcade", "tabloid", "dossier", "midnight", "riso", "paper"];
export const BACKGROUNDS = ["burst", "grid", "halftone", "stars", "plain"];
export const FORMATS = ["story", "square", "portrait", "landscape", "poster", "print"];
export const CHAR_POSITIONS = ["hero", "left", "right", "hidden"];

/**
 * Every shareable stat: key, label, the group it is listed under, whether it is on by default, and how to read it
 * from the view (a number, or a short string). A stat with a null value cannot be selected.
 */
export const STATS = [
  { key: "tokens", label: "Total tokens", def: true, get: (v) => num(v.s.tokens) },
  { key: "conversations", label: "Conversations", def: true, get: (v) => num(v.s.conversations) },
  { key: "prompts", label: "Messages you typed", def: true, get: (v) => num(v.s.prompts) },
  { key: "favouriteProvider", label: "Favourite AI tool", def: true, get: (v) => str(v.s.topProviderName, 40) },
  { key: "favouriteModel", label: "Favourite model", def: true, get: (v) => str(v.s.topModelName, 40) },
  { key: "peakHour", label: "Peak hour", def: true, get: (v) => (Number.isInteger(v.s.peakHour) ? v.s.peakHour : null) },
  { key: "mostActiveMonth", label: "Most active month", def: true, get: (v) => str(v.s.peakMonthName, 12) },
  { key: "longestStreak", label: "Longest streak (days)", def: true, get: (v) => (v.s.longestStreak > 1 ? v.s.longestStreak : null) },
  { key: "activeDays", label: "Days with AI", def: false, get: (v) => num(v.s.activeDays) },
  { key: "longestSession", label: "Longest session (minutes)", def: false, get: (v) => num(v.s.longestSessionMin) },
  { key: "toolCalls", label: "Tool calls", def: false, get: (v) => num(v.s.toolCalls) },
  { key: "replies", label: "AI replies", def: false, get: (v) => num(v.s.replies) },
  { key: "providerCount", label: "AI tools used", def: false, get: (v) => num(v.s.providerCount) },
  { key: "modelCount", label: "Models used", def: false, get: (v) => num(v.s.modelCount) },
  { key: "lateShare", label: "Share after 10 PM", def: false, get: (v) => (typeof v.s.lateShare === "number" ? Math.round(v.s.lateShare * 100) : null) },
  { key: "outputTokens", label: "Tokens the AI wrote", def: false, get: (v) => num((v.s.output ?? 0) + (v.s.reasoning ?? 0)) },
];
const STAT_BY_KEY = Object.fromEntries(STATS.map((s) => [s.key, s]));

/** Money and the environment: estimates, each with its range. */
export const IMPACT = [
  { key: "cost", label: "API-equivalent cost", def: true, get: (v) => (v.money?.ok ? round(v.money.usd) : null) },
  { key: "water", label: "Estimated water", def: true, get: (v) => (v.env?.ok ? v.env.waterL : null) },
  { key: "energy", label: "Estimated electricity", def: false, get: (v) => (v.env?.ok ? v.env.kWh : null) },
  { key: "carbon", label: "Estimated carbon", def: false, get: (v) => (v.env?.ok ? v.env.co2Kg : null) },
];

/** The character's parts. */
export const CHARACTER_PARTS = [
  { key: "art", label: "Illustration", def: true },
  { key: "name", label: "Character name", def: true },
  { key: "title", label: "Your title", def: true },
  { key: "rarity", label: "Rarity", def: true },
  { key: "origin", label: "Origin story", def: false },
  { key: "stats", label: "Attributes", def: false },
  { key: "catchphrase", label: "Catchphrase", def: false },
];

/** Personal conversation insights: never on by default. */
export const INSIGHTS = [
  { key: "quotes", label: "Your funniest messages (approved only)" },
  { key: "topics", label: "What you talked about" },
  { key: "phrases", label: "Your favourite phrases" },
  { key: "projects", label: "Project names" },
  { key: "awards", label: "Conversation awards" },
  { key: "shame", label: "Wall of Shame" },
];

/**
 * The default selection for a view: the usage stats, the character, one achievement, the funniest roast that is not
 * about the person's messages, the cost and the water when they can be estimated. Nothing personal.
 */
export function defaultSelection(view) {
  const roast = (view.roasts ?? []).find((r) => !r.personal);
  return {
    v: PUBLIC_VERSION,
    preset: "classic",
    anonymous: false,
    name: "",
    theme: "arcade",
    bg: "burst",
    charPos: "hero",
    format: "story",
    stats: STATS.filter((s) => s.def && s.get(view) !== null).map((s) => s.key),
    impact: IMPACT.filter((i) => i.def && i.get(view) !== null).map((i) => i.key),
    character: CHARACTER_PARTS.filter((p) => p.def).map((p) => p.key),
    achievements: (view.achievements ?? []).slice(0, 1).map((a) => a.id),
    roasts: roast ? [roast.id] : [],
    verdict: false,
    insights: { quotes: [], topics: false, phrases: false, projects: false, awards: [], shame: [] },
  };
}

const available = (view, list) => list.filter((x) => x.get(view) !== null).map((x) => x.key);
const safeRoasts = (view, n) => (view.roasts ?? []).filter((r) => !r.personal).slice(0, n).map((r) => r.id);

/** Presets: each returns a full selection. "custom" is whatever the person ends up with. */
export const PRESETS = {
  classic: { label: "The Classic", blurb: "The stats everyone compares", make: (v) => defaultSelection(v) },
  flex: {
    label: "The Flex",
    blurb: "Every number, maximum swagger",
    make: (v) => ({ ...defaultSelection(v), preset: "flex", theme: "arcade", bg: "stars", stats: available(v, STATS).slice(0, 12), impact: available(v, IMPACT), character: CHARACTER_PARTS.map((p) => p.key), achievements: (v.achievements ?? []).slice(0, 3).map((a) => a.id), roasts: safeRoasts(v, 1) }),
  },
  environmental: {
    label: "The Environmental Disaster",
    blurb: "The invoice, itemised",
    make: (v) => ({ ...defaultSelection(v), preset: "environmental", theme: "dossier", bg: "halftone", stats: available(v, STATS).filter((k) => ["tokens", "outputTokens", "favouriteModel", "conversations"].includes(k)), impact: available(v, IMPACT), character: ["art", "name", "title"], achievements: [], roasts: (v.roasts ?? []).filter((r) => !r.personal && /water|energy|carbon|planet|electric|gpu|server|cost|\$/i.test(r.text)).slice(0, 1).map((r) => r.id) }),
  },
  professional: {
    label: "The Professional",
    blurb: "LinkedIn-safe. Mostly.",
    make: (v) => ({ ...defaultSelection(v), preset: "professional", theme: "paper", bg: "plain", charPos: "right", stats: available(v, STATS).filter((k) => ["tokens", "conversations", "prompts", "favouriteModel", "activeDays", "longestStreak", "toolCalls", "providerCount"].includes(k)), impact: available(v, IMPACT).filter((k) => k === "cost"), character: ["art", "name"], achievements: (v.achievements ?? []).slice(0, 1).map((a) => a.id), roasts: [], verdict: false }),
  },
  menace: {
    label: "The Absolute Menace",
    blurb: "Roasts first, dignity later",
    make: (v) => ({ ...defaultSelection(v), preset: "menace", theme: "tabloid", bg: "burst", stats: available(v, STATS).filter((k) => ["tokens", "peakHour", "longestSession", "lateShare", "longestStreak"].includes(k)), impact: available(v, IMPACT).filter((k) => k !== "carbon"), character: CHARACTER_PARTS.map((p) => p.key), achievements: (v.achievements ?? []).slice(0, 2).map((a) => a.id), roasts: safeRoasts(v, 3), verdict: true, insights: { quotes: [], topics: false, phrases: false, projects: false, awards: [], shame: (v.shame ?? []).filter((x) => !x.personal).slice(0, 3).map((x) => x.id) } }),
  },
  minimal: {
    label: "The Minimalist",
    blurb: "One number. One character.",
    make: (v) => ({ ...defaultSelection(v), preset: "minimal", theme: "midnight", bg: "plain", stats: available(v, STATS).filter((k) => k === "tokens"), impact: [], character: ["art", "name"], achievements: [], roasts: [] }),
  },
};

/**
 * The public artifact: exactly the selected elements, rendered. `view` is buildWrapped()'s result; `approvedQuotes`
 * is the set of quote ids whose exact text the person approved.
 */
export function buildPublic(view, sel, { approvedQuotes = [] } = {}) {
  const out = { v: PUBLIC_VERSION, year: view.s?.year ?? view.data?.year ?? null };
  out.name = sel.anonymous ? null : str(sel.name, 40) || null;
  out.theme = THEMES.includes(sel.theme) ? sel.theme : THEMES[0];
  out.bg = BACKGROUNDS.includes(sel.bg) ? sel.bg : BACKGROUNDS[0];
  out.charPos = CHAR_POSITIONS.includes(sel.charPos) ? sel.charPos : CHAR_POSITIONS[0];
  out.format = FORMATS.includes(sel.format) ? sel.format : FORMATS[0];

  const stats = {};
  for (const k of sel.stats ?? []) {
    const def = STAT_BY_KEY[k];
    const val = def?.get(view);
    if (val !== null && val !== undefined) stats[k] = val;
  }
  if (Object.keys(stats).length) out.stats = stats;

  const impact = {};
  for (const k of sel.impact ?? []) {
    const def = IMPACT.find((i) => i.key === k);
    const val = def?.get(view);
    if (val !== null && val !== undefined) impact[k] = val;
  }
  if (Object.keys(impact).length) out.impact = impact;

  const c = view.character;
  const parts = new Set(sel.character ?? []);
  if (c && parts.size && sel.charPos !== "hidden") {
    const ch = { id: str(c.id, 60) };
    if (parts.has("art")) ch.art = true;
    if (parts.has("name")) ch.name = str(c.name, 60);
    if (parts.has("title")) ch.title = str(c.title, 120);
    if (parts.has("rarity")) ch.rarity = str(c.rarity, 20);
    if (parts.has("origin")) ch.origin = str(c.origin, 360);
    if (parts.has("catchphrase")) ch.catchphrase = str(c.catchphrase, 140);
    if (parts.has("stats") && Array.isArray(c.stats)) ch.stats = c.stats.filter((x) => typeof x.value === "number").slice(0, 8).map((x) => ({ label: str(x.label, 24), value: x.value }));
    if (Object.keys(ch).length > 1) out.character = ch;
  }

  const pickById = (list, ids, map) => {
    const want = new Set(ids ?? []);
    return (list ?? []).filter((x) => want.has(x.id)).slice(0, 8).map(map);
  };
  const ach = pickById(view.achievements, sel.achievements, (a) => ({ id: str(a.id, 60), title: str(a.title, 80), text: str(a.text, 200) }));
  if (ach.length) out.achievements = ach;
  // a roast about the person's own messages is a personal insight: it can be selected, but only explicitly
  const roasts = pickById(view.roasts, sel.roasts, (r) => ({ id: str(r.id, 80), text: str(r.text, 280) }));
  if (roasts.length) out.roasts = roasts;
  if (sel.verdict && view.verdict) out.verdict = str(view.verdict, 280);

  const ins = sel.insights ?? {};
  const insights = {};
  const approved = new Set(approvedQuotes);
  const quotes = (view.quotes ?? []).filter((q) => (ins.quotes ?? []).includes(q.id) && approved.has(q.id)).slice(0, 5).map((q) => ({ text: str(redact(q.text), 280) })).filter((q) => q.text && !looksSensitive(q.text));
  if (quotes.length) insights.quotes = quotes;
  if (ins.topics && view.s?.topics?.length) insights.topics = view.s.topics.slice(0, 6).map((t) => str(t.k, 40));
  if (ins.phrases && view.s?.topPhrases?.length) insights.phrases = view.s.topPhrases.slice(0, 6).map(([p]) => str(redact(p), 60)).filter((p) => p && !looksSensitive(p));
  if (ins.projects && view.s?.projects?.length) insights.projects = view.s.projects.slice(0, 5).map((p) => str(p.name, 60));
  const awards = pickById(view.awards, ins.awards, (a) => ({ title: str(a.title, 80), text: str(a.text, 200) }));
  if (awards.length) insights.awards = awards;
  const shame = pickById(view.shame, ins.shame, (x) => ({ title: str(x.title, 80), text: str(x.text, 280) }));
  if (shame.length) insights.shame = shame;
  if (Object.keys(insights).length) out.insights = insights;
  return out;
}

/**
 * The server's check of a public artifact: returns { ok: true, value } with only known keys, capped strings and
 * checked numbers, or { ok: false, error }.
 */
export function validatePublic(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "not an object" };
  const raw = JSON.stringify(input);
  if (raw.length > MAX_PUBLIC_BYTES) return { ok: false, error: "too large" };
  if (input.v !== PUBLIC_VERSION) return { ok: false, error: "unknown version" };
  const year = Number(input.year);
  if (!Number.isInteger(year) || year < 2022 || year > 2100) return { ok: false, error: "bad year" };
  const out = { v: PUBLIC_VERSION, year };
  out.name = input.name == null ? null : str(input.name, 40) || null;
  out.theme = THEMES.includes(input.theme) ? input.theme : THEMES[0];
  out.bg = BACKGROUNDS.includes(input.bg) ? input.bg : BACKGROUNDS[0];
  out.charPos = CHAR_POSITIONS.includes(input.charPos) ? input.charPos : CHAR_POSITIONS[0];
  out.format = FORMATS.includes(input.format) ? input.format : FORMATS[0];
  if (isObj(input.stats)) {
    const stats = {};
    for (const [k, v] of Object.entries(input.stats)) {
      if (!STAT_BY_KEY[k]) continue;
      if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e16) stats[k] = v;
      else if (typeof v === "string" && v.length <= 40) stats[k] = str(v, 40);
    }
    if (Object.keys(stats).length) out.stats = stats;
  }
  if (isObj(input.impact)) {
    const impact = {};
    for (const [k, v] of Object.entries(input.impact)) {
      if (!IMPACT.some((i) => i.key === k)) continue;
      if (k === "cost") {
        if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e9) impact.cost = round(v);
      } else if (isObj(v) && ["low", "mid", "high"].every((x) => typeof v[x] === "number" && Number.isFinite(v[x]) && v[x] >= 0 && v[x] < 1e12)) {
        impact[k] = { low: v.low, mid: v.mid, high: v.high };
      }
    }
    if (Object.keys(impact).length) out.impact = impact;
  }
  if (isObj(input.character) && typeof input.character.id === "string") {
    const c = input.character;
    const ch = { id: str(c.id, 60).replace(/[^a-z0-9-]/g, "") };
    if (c.art === true) ch.art = true;
    for (const [k, n] of [["name", 60], ["title", 120], ["rarity", 20], ["origin", 360], ["catchphrase", 140]]) if (typeof c[k] === "string") ch[k] = str(c[k], n);
    if (Array.isArray(c.stats)) ch.stats = c.stats.filter(isObj).slice(0, 8).filter((x) => typeof x.value === "number" && x.value >= 0 && x.value <= 100).map((x) => ({ label: str(x.label, 24), value: Math.round(x.value) }));
    out.character = ch;
  }
  const list = (arr, n, fields) => (Array.isArray(arr) ? arr.filter(isObj).slice(0, n).map((x) => Object.fromEntries(fields.map(([k, len]) => [k, str(x[k], len)]))).filter((x) => Object.values(x).some(Boolean)) : []);
  const ach = list(input.achievements, 8, [["id", 60], ["title", 80], ["text", 200]]);
  if (ach.length) out.achievements = ach;
  const roasts = list(input.roasts, 8, [["id", 80], ["text", 280]]);
  if (roasts.length) out.roasts = roasts;
  if (typeof input.verdict === "string" && input.verdict) out.verdict = str(input.verdict, 280);
  if (isObj(input.insights)) {
    const i = input.insights;
    const insights = {};
    const quotes = list(i.quotes, 5, [["text", 280]]).map((q) => ({ text: redact(q.text) })).filter((q) => q.text && !looksSensitive(q.text));
    if (quotes.length) insights.quotes = quotes;
    for (const [k, n, len] of [["topics", 6, 40], ["phrases", 6, 60], ["projects", 5, 60]]) {
      if (Array.isArray(i[k])) {
        const v = i[k].filter((x) => typeof x === "string").slice(0, n).map((x) => str(redact(x), len)).filter((x) => x && !looksSensitive(x));
        if (v.length) insights[k] = v;
      }
    }
    const awards = list(i.awards, 8, [["title", 80], ["text", 200]]);
    if (awards.length) insights.awards = awards;
    const shame = list(i.shame, 8, [["title", 80], ["text", 280]]);
    if (shame.length) insights.shame = shame;
    if (Object.keys(insights).length) out.insights = insights;
  }
  return { ok: true, value: out };
}

/** One-line description of a public artifact for link previews, from its own fields only. */
export function describePublic(p) {
  const who = p.name ? `${p.name}'s` : "An anonymous";
  const bits = [];
  if (p.character?.name) bits.push(p.character.name);
  if (typeof p.stats?.tokens === "number") bits.push(`${compact(p.stats.tokens)} tokens`);
  if (p.stats?.favouriteModel) bits.push(`favourite model ${p.stats.favouriteModel}`);
  return { title: `${who} AI Wrapped ${p.year}`, text: bits.length ? bits.join(" · ") : "An AI year, documented." };
}

function compact(n) {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function round(v) {
  return Math.round(v * 100) / 100;
}

function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** A string, single-line control characters removed, trimmed and capped; "" for anything else. */
function str(v, max) {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, "").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
