// The environmental invoice and the API-equivalent bill, from WrappedData. The jokes around these numbers can be as
// loud as they like; the numbers themselves are ranges with their assumptions and sources attached, and when the data
// cannot carry an estimate this says so instead of inventing one.
//
// Energy: no provider publishes the energy of a token for the models people use, so this is a range built from the
// published measurements that exist, per kind of token, scaled by model size:
// - Output (and reasoning) tokens are the expensive part: each one is a full pass through the model. Google measured
//   0.24 Wh for its median Gemini Apps text prompt in 2025, counting idle machines, host CPU and RAM and data-centre
//   overhead (Elsener et al. 2025); spread over a few hundred tokens that is about 0.0003 Wh a token, the low end.
//   Epoch AI's 2025 estimate for GPT-4o (about 0.3 Wh for 500 tokens) gives about 0.0006; the mid value doubles it for
//   the larger frontier and reasoning models most of these tokens come from, and the high end follows "How Hungry is
//   AI?" (Jegham et al. 2025), whose largest reasoning models used several Wh for long answers.
// - Uncached input (and writes to the prompt cache) go through the model once, in parallel, which costs far less per
//   token: Epoch AI puts 10,000 input tokens at up to about 2.5 Wh (0.00025 Wh a token, the high end).
// - Cache reads skip that work: the model reuses what it already computed. No one has published a measurement of
//   them, so they are put at the same fraction of uncached input that providers charge for them (2.5% to 10%).
// - Models are scaled by size class (large 1, medium 0.5, small 0.2), roughly in line with their list prices.
// - Models that run on the person's own computer (Ollama and other local models) are left out: their energy is on the
//   person's own electricity bill and nothing here can measure it.
// Water: litres per kWh, from on-site cooling only (Google 2025: 0.26 mL for 0.24 Wh, about 1.1 L/kWh) up to on-site
// plus the water used to generate the electricity (Li et al. 2023: about 3.1 L/kWh for US generation, plus on-site).
// Carbon: kg CO2e per kWh, from a data centre's market-based figure with clean-energy purchases (Google 2025: 0.03 g for
// 0.24 Wh) to the US grid average (EPA eGRID) and the world average (Ember 2024).
//
// Invariants: pure, deterministic; every number carries {low, mid, high}; `ok: false` with a reason when the data is
// too thin; no ranking, percentile or comparison with other people.

import { modelFamily, providerInfo } from "./providers.mjs";
import { PRICES_AS_OF, PRICE_SOURCES } from "./pricing.mjs";

/** Wh per token by kind, [low, mid, high], for a large model; see the header for where each comes from. */
export const ENERGY_WH = {
  output: [0.0003, 0.0012, 0.004],
  input: [0.00002, 0.0001, 0.00025],
  cacheRead: [0.0000005, 0.00001, 0.000025],
};
/** Litres of water per kWh: on-site only, on-site plus electricity generation (US), a hot-climate, water-heavy grid. */
export const WATER_L_PER_KWH = [1.1, 3.5, 5.5];
/** kg CO2e per kWh: market-based with clean-energy purchases, the US grid average, the world grid average. */
export const CO2_KG_PER_KWH = [0.125, 0.37, 0.48];

export const ENV_SOURCES = [
  { id: "google25", name: "Elsener et al. (Google), Measuring the environmental impact of delivering AI at Google scale, 2025", url: "https://arxiv.org/abs/2508.15734" },
  { id: "epoch25", name: "Epoch AI, How much energy does ChatGPT use?, 2025", url: "https://epoch.ai/gradient-updates/how-much-energy-does-chatgpt-use" },
  { id: "jegham25", name: "Jegham et al., How Hungry is AI? Benchmarking energy, water and carbon footprint of LLM inference, 2025", url: "https://arxiv.org/abs/2505.09598" },
  { id: "li23", name: "Li et al., Making AI Less \"Thirsty\": uncovering and addressing the secret water footprint of AI models, 2023", url: "https://arxiv.org/abs/2304.03271" },
  { id: "luccioni23", name: "Luccioni et al., Power Hungry Processing: watts driving the cost of AI deployment?, 2023", url: "https://arxiv.org/abs/2311.16863" },
  { id: "egrid", name: "US EPA, eGRID2022 summary tables (US average output emission rate)", url: "https://www.epa.gov/egrid/summary-data" },
  { id: "ember24", name: "Ember, Global Electricity Review 2024 (world average carbon intensity)", url: "https://ember-energy.org/latest-insights/global-electricity-review-2024/" },
];

export const ASSUMPTIONS = [
  "Energy per token is not published for these models; the range comes from published measurements of similar models (sources below).",
  "Output and reasoning tokens cost the most energy; reading from the prompt cache costs the least.",
  "Bigger models use more: small models are counted at a fifth of a large one, medium ones at half.",
  "Figures include the data centre's own overhead (cooling, idle machines), as Google's 2025 measurement does.",
  "Local models (run on your own computer) are left out: their electricity is on your own bill.",
  "Water counts cooling at the data centre and, at the higher end, the water used to make the electricity.",
];

const SIZE = { large: 1, medium: 0.5, small: 0.2 };

/** Size class of a model, for scaling energy. */
export function sizeClass(id) {
  const s = String(id ?? "").toLowerCase();
  if (/haiku|mini|nano|flash|lite|luna|hydrogen|small|-8b|-7b|-3b|-1b/.test(s)) return "small";
  if (/sonnet|terra|neon|sol|medium|minimax|qwen|deepseek|grok-code|-70b|-32b/.test(s)) return "medium";
  return "large";
}

// local: the tool runs models on the person's computer (an Ollama tag such as "llama3:8b" counts wherever it was seen)
const isLocal = (provider, id) => providerInfo(provider).kind === "local" || (id != null && /:\d|gguf|mlx/i.test(String(id)) && modelFamily(id) === "local");

/** Energy range (Wh) of one bucket of tokens for a model. */
function energyOf(tokens, id) {
  const k = SIZE[sizeClass(id)];
  const out = (tokens.output ?? 0) + (tokens.reasoning ?? 0);
  const inp = (tokens.input ?? 0) + (tokens.cacheWrite ?? 0);
  const read = tokens.cacheRead ?? 0;
  const wh = [0, 1, 2].map((i) => k * (out * ENERGY_WH.output[i] + inp * ENERGY_WH.input[i] + read * ENERGY_WH.cacheRead[i]));
  wh.kinds = { output: k * out * ENERGY_WH.output[1], input: k * inp * ENERGY_WH.input[1], cacheRead: k * read * ENERGY_WH.cacheRead[1] };
  return wh;
}

const range = (arr, f = (x) => x) => ({ low: f(arr[0]), mid: f(arr[1]), high: f(arr[2]) });
// below 1, two significant figures: a light year's low end is small, not zero
const r3 = (v) => (v >= 100 ? Math.round(v) : v >= 1 ? Math.round(v * 10) / 10 : v > 0 ? Number(v.toPrecision(2)) : 0);

/** Everyday things, for saying how big a number is. Each with its own source or plain arithmetic. */
export const EQUIVALENTS = {
  phoneCharge: { kWh: 0.019, label: "phone charges", note: "a 5,000 mAh phone battery is about 19 Wh" },
  ledHour: { kWh: 0.01, label: "hours of a 10 W LED bulb" },
  evKm: { kWh: 0.17, label: "km in an electric car", note: "about 17 kWh per 100 km" },
  homeDay: { kWh: 29, label: "days of an average US home's electricity", note: "EIA: about 10,500 kWh a year" },
  glass: { L: 0.25, label: "glasses of water" },
  shower: { L: 65, label: "8-minute showers", note: "about 8 L a minute" },
  bathtub: { L: 150, label: "bathtubs" },
  pool: { L: 2_500_000, label: "Olympic pools" },
  carKm: { kg: 0.25, label: "km in a petrol car", note: "EPA: about 400 g CO2 a mile" },
};

/** The largest everyday unit that this many kWh / L / kg is at least one of. */
export function equivalent(kind, value) {
  const list = Object.entries(EQUIVALENTS).filter(([, e]) => e[kind] !== undefined).sort((a, b) => b[1][kind] - a[1][kind]);
  for (const [id, e] of list) if (value >= e[kind]) return { id, n: value / e[kind], label: e.label, note: e.note ?? null };
  const [id, e] = list[list.length - 1];
  return { id, n: value / e[kind], label: e.label, note: e.note ?? null };
}

/**
 * The environmental estimate for a year. Returns { ok, reason?, kWh, waterL, co2Kg (each {low, mid, high}),
 * tokens: { covered, local, estimated }, equivalents, assumptions, sources }.
 */
export function environment(data) {
  const covered = { output: 0, input: 0, cacheRead: 0, total: 0 };
  let local = 0;
  let wh = [0, 0, 0];
  const kinds = { output: 0, input: 0, cacheRead: 0 };
  const addKinds = (e) => {
    for (const k in kinds) kinds[k] += e.kinds[k];
  };
  const seen = new Set();
  for (const m of data.models ?? []) {
    seen.add(`${m.provider}\u0000${m.id}`);
    if (isLocal(m.provider, m.id)) {
      local += m.tokens.total;
      continue;
    }
    const e = energyOf(m.tokens, m.id);
    wh = wh.map((v, i) => v + e[i]);
    addKinds(e);
    covered.output += m.tokens.output + m.tokens.reasoning;
    covered.input += m.tokens.input + m.tokens.cacheWrite;
    covered.cacheRead += m.tokens.cacheRead;
    covered.total += m.tokens.total;
  }
  // tokens of replies with no model name (rare): counted at a large model's rate, so the estimate does not shrink
  for (const p of data.providers ?? []) {
    const inModels = (data.models ?? []).filter((m) => m.provider === p.id).reduce((s, m) => s + m.tokens.total, 0);
    const rest = Math.max(0, p.tokens.total - inModels);
    if (!rest || isLocal(p.id, null)) {
      if (isLocal(p.id, null)) local += rest;
      continue;
    }
    const share = (k) => (p.tokens.total ? p.tokens[k] * (rest / p.tokens.total) : 0);
    const t = { output: share("output"), reasoning: share("reasoning"), input: share("input"), cacheWrite: share("cacheWrite"), cacheRead: share("cacheRead") };
    const e = energyOf(t, "large");
    wh = wh.map((v, i) => v + e[i]);
    addKinds(e);
    covered.output += t.output + t.reasoning;
    covered.input += t.input + t.cacheWrite;
    covered.cacheRead += t.cacheRead;
    covered.total += rest;
  }
  for (const k in covered) covered[k] = Math.round(covered[k]);
  const estimatedTokens = (data.providers ?? []).filter((p) => p.tokenSource === "estimated").reduce((s, p) => s + p.tokens.total, 0);
  const base = { assumptions: ASSUMPTIONS, sources: ENV_SOURCES, tokens: { covered: covered.total, local, estimated: estimatedTokens, byKind: covered } };
  if (covered.total < 10_000 || covered.output + covered.input < 2_000) {
    return {
      ok: false,
      reason: covered.total === 0
        ? local > 0 ? "Everything ran on your own computer, so there is no data centre to bill. Your electricity company already did." : "No token counts were found, so there is nothing honest to estimate."
        : "Too few tokens to say anything meaningful: the estimate would be smaller than its own error bars.",
      ...base,
    };
  }
  const kWh = wh.map((v) => v / 1000);
  const waterL = kWh.map((v, i) => v * WATER_L_PER_KWH[i]);
  const co2Kg = kWh.map((v, i) => v * CO2_KG_PER_KWH[i]);
  return {
    ok: true,
    ...base,
    kWh: range(kWh, r3),
    waterL: range(waterL, r3),
    co2Kg: range(co2Kg, r3),
    equivalents: {
      energy: equivalent("kWh", kWh[1]),
      water: equivalent("L", waterL[1]),
      carbon: equivalent("kg", co2Kg[1]),
      phoneCharges: Math.round(kWh[1] / EQUIVALENTS.phoneCharge.kWh),
      showers: Math.round(waterL[1] / EQUIVALENTS.shower.L),
      carKm: Math.round(co2Kg[1] / EQUIVALENTS.carKm.kg),
    },
    // energy by kind of token (mid), for "where it went"
    split: { output: r3(kinds.output / 1000), input: r3(kinds.input / 1000), cacheRead: r3(kinds.cacheRead / 1000) },
  };
}

/**
 * The API-equivalent bill: what the year's tokens cost at list prices (or what the tool recorded), by model.
 * Returns { ok, usd, recordedUsd, byModel, unpricedTokens, unpricedModels, fastReplies, pricesAsOf, sources, note }.
 */
export function bill(data) {
  const byModel = (data.models ?? [])
    .filter((m) => m.api > 0 || m.cost)
    .map((m) => ({ provider: m.provider, id: m.id, usd: m.api, recorded: m.cost ?? null, price: m.price ?? null, tokens: m.tokens.total }))
    .sort((a, b) => b.usd - a.usd);
  const unpricedModels = (data.models ?? []).filter((m) => m.unpriced > 0 && !isLocal(m.provider, m.id)).map((m) => ({ provider: m.provider, id: m.id, tokens: m.unpriced })).sort((a, b) => b.tokens - a.tokens);
  const usd = data.totals?.apiCost ?? byModel.reduce((s, m) => s + m.usd, 0);
  const fastReplies = (data.providers ?? []).reduce((s, p) => s + (p.api?.fast ?? 0), 0);
  const assumedModels = byModel.filter((m) => m.price && (!m.price.exact || m.price.retired)).map((m) => m.id);
  const notes = [];
  notes.push("What these tokens would cost at pay-as-you-go API prices. Subscriptions charge a flat fee instead, so this measures use, not what you paid.");
  if (fastReplies) notes.push(`${fastReplies.toLocaleString("en-US")} replies ran in fast mode and are priced at fast-mode rates.`);
  if (assumedModels.length) notes.push(`Priced as the closest listed model: ${assumedModels.slice(0, 4).join(", ")}${assumedModels.length > 4 ? " and more" : ""}.`);
  if (unpricedModels.length) notes.push(`No list price for ${unpricedModels.slice(0, 3).map((m) => m.id).join(", ")}${unpricedModels.length > 3 ? " and others" : ""}: those tokens are not in the total.`);
  if (data.totals?.recordedCost) notes.push("Where a tool recorded its own cost (OpenCode does), that number is used.");
  return {
    ok: usd > 0,
    usd,
    recordedUsd: data.totals?.recordedCost ?? null,
    byModel: byModel.slice(0, 12),
    unpricedTokens: data.totals?.unpricedTokens ?? 0,
    unpricedModels: unpricedModels.slice(0, 8),
    localTokens: (data.models ?? []).filter((m) => isLocal(m.provider, m.id)).reduce((s, m) => s + m.tokens.total, 0),
    fastReplies,
    pricesAsOf: PRICES_AS_OF,
    sources: PRICE_SOURCES,
    notes,
  };
}
