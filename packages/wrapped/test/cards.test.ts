// Every persona's year, built and drawn in every format, theme and character position: no broken values on a card,
// honest estimates, a labelled sample that can be told apart from a real year.
import { describe, expect, it } from "vitest";
import { CHAPTERS, buildWrapped } from "../src/core/index.mjs";
import { INTENSITIES } from "../src/core/roast-engine.mjs";
import { CHAR_POSITIONS, FORMATS, IMPACT, PRESETS, STATS, THEMES, buildPublic, defaultSelection, validatePublic } from "../src/core/share.mjs";
import { SIZES, renderCard, renderSingle, renderVersus, stampSample } from "../src/core/cards.mjs";
import { environment, bill, ENERGY_WH, WATER_L_PER_KWH, CO2_KG_PER_KWH } from "../src/core/estimate.mjs";
import { PRICES_AS_OF, priceOf, priceReply } from "../src/core/pricing.mjs";
import { sampleData } from "../src/web/data.mjs";
import { PERSONAS, persona } from "./personas.mjs";

const BROKEN = /undefined|NaN|Infinity|\[object|—|–/;

/** Every string and number in a value: strings without broken values, numbers finite. */
function walk(x: unknown, path: string, out: string[] = []) {
  if (typeof x === "string") {
    if (BROKEN.test(x)) out.push(`${path}: ${x.slice(0, 120)}`);
  } else if (typeof x === "number") {
    if (!Number.isFinite(x)) out.push(`${path}: ${x}`);
  } else if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}[${i}]`, out));
  // the person's own words (quotes) may say "undefined": they are theirs, not a broken value
  else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) if (typeof v !== "function" && k !== "quotes") walk(v, `${path}.${k}`, out);
  return out;
}

function expectSvg(svg: string, where: string) {
  expect(svg.startsWith("<svg"), where).toBe(true);
  expect(svg.trimEnd().endsWith("</svg>"), where).toBe(true);
  const bad = BROKEN.exec(svg);
  expect(bad, `${where}: ${bad && svg.slice(Math.max(0, bad.index - 60), bad.index + 60)}`).toBeNull();
  // no unescaped text: every & starts an entity
  expect(/&(?!(amp|lt|gt|quot|#\d+|#x[0-9a-f]+);)/i.test(svg), where).toBe(false);
}

describe("buildWrapped across personas", () => {
  it.each(PERSONAS)("%s: every intensity builds a clean view", (name) => {
    for (const { id } of INTENSITIES) {
      const v = buildWrapped(persona(name), { intensity: id, seed: 3 });
      expect(walk({ ...v, data: undefined }, `${name}/${id}`)).toEqual([]);
      expect(v.character?.name, name).toBeTruthy();
      expect(typeof v.verdict).toBe("string");
      expect(v.roasts.length, name).toBeGreaterThan(0);
    }
  });

  it("thirteen chapters", () => {
    expect(CHAPTERS.length).toBe(13);
  });

  it("the same year and seed give the same view", () => {
    const a = buildWrapped(persona("multi"), { intensity: "destroy", seed: 11 });
    const b = buildWrapped(persona("multi"), { intensity: "destroy", seed: 11 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe("cards: every format, theme and character position", () => {
  const names = PERSONAS;
  it.each(names)("%s", (name) => {
    const v = buildWrapped(persona(name), { intensity: "cook", seed: 5 });
    const sels = [defaultSelection(v), ...Object.values(PRESETS).map((p) => p.make(v))];
    for (const sel of sels) {
      for (const format of FORMATS) {
        const pub = validatePublic(buildPublic(v, { ...sel, format })).value!;
        expectSvg(renderCard(pub, format), `${name}/${sel.preset}/${format}`);
      }
    }
    const pub = validatePublic(buildPublic(v, PRESETS.flex.make(v))).value!;
    for (const theme of THEMES) for (const charPos of CHAR_POSITIONS) for (const format of ["story", "square", "portrait", "landscape"]) {
      expectSvg(renderCard({ ...pub, theme, charPos }, format), `${name}/${theme}/${charPos}/${format}`);
    }
    if (pub.roasts?.length) expectSvg(renderSingle(pub, "roast", 0), `${name}/single roast`);
    if (pub.achievements?.length) expectSvg(renderSingle(pub, "achievement", 0), `${name}/single achievement`);
  });

  it("the first message the person shared goes on the story, square, portrait and print cards, whole", () => {
    // 211 characters, the length of a real report; plus markup that must come out escaped
    const long = "ok so the checkout total still shows the old price after I change the quantity and press back, and the <b>coupon</b> box clears itself when I tab out, can you please look at both before the demo tomorrow ok";
    for (const name of PERSONAS) {
      const v = buildWrapped(persona(name), { intensity: "cook", seed: 5 });
      const full = { ...defaultSelection(v), stats: STATS.map((x: any) => x.key), impact: IMPACT.map((x: any) => x.key) };
      for (const sel of [defaultSelection(v), full]) {
        const base = validatePublic(buildPublic(v, sel)).value!;
        expect(base.insights, name).toBeUndefined();
        const pub = validatePublic({ ...base, insights: { quotes: [{ text: long }, { text: "second one stays off the cards" }] } }).value!;
        for (const format of ["story", "square", "portrait"]) {
          const svg = renderCard(pub, format);
          expectSvg(svg, `${name}/${format}`);
          expect(svg, `${name}/${format}`).toContain('<g class="msg">');
          expect(svg).toContain("ACTUAL MESSAGE");
          expect(svg, `${name}/${format}: the last words are on the card`).toContain("demo tomorrow ok”");
          expect(svg).toContain("&lt;b&gt;coupon&lt;/b&gt;");
          expect(svg).not.toContain("second one stays off");
          // without a message there is no bubble
          expect(renderCard(base, format), `${name}/${format}`).not.toContain('class="msg"');
        }
      }
      // the printable report too, with every stat and cost ticked (the stats then go in a grid)
      for (const sel of [defaultSelection(v), full]) {
        const base = validatePublic(buildPublic(v, sel)).value!;
        const print = renderCard(validatePublic({ ...base, insights: { quotes: [{ text: long }] } }).value!, "print");
        expectSvg(print, `${name}/print`);
        expect(print, `${name}/print`).toContain("IN THEIR OWN WORDS");
        expect(print, `${name}/print`).toContain("demo tomorrow ok”");
        expect(renderCard(base, "print"), `${name}/print`).not.toContain("IN THEIR OWN WORDS");
      }
    }
    // the link preview and the character poster stay as they were
    const v = buildWrapped(persona("heavy"), { intensity: "cook", seed: 5 });
    const base = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    const pub = validatePublic({ ...base, insights: { quotes: [{ text: long }] } }).value!;
    for (const format of ["landscape", "poster"]) expect(renderCard(pub, format)).toBe(renderCard(base, format));
  });

  it("a message the person shared gets its own card", () => {
    const v = buildWrapped(persona("heavy"), { intensity: "cook", seed: 5 });
    const base = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    const pub = validatePublic({ ...base, insights: { quotes: [{ text: "please fix the <div> & make it pop" }] } }).value!;
    const svg = renderSingle(pub, "quote", 0)!;
    expectSvg(svg, "single quote");
    expect(svg).toContain("AN ACTUAL MESSAGE");
    expect(svg).toContain("&lt;div&gt;");
    expect(renderSingle(pub, "quote", 1)).toBeNull();
    expect(renderSingle(base, "quote", 0)).toBeNull();
  });

  it("an estimate's range that would run past its column goes on a line of its own, and stays on the card", () => {
    // the owner's electricity range ran past the story card's right edge (2026-12-06); measured in Chrome over every
    // persona, theme and format: 402 strip lines past their column before, 0 after
    const v = buildWrapped(persona("heavy"), { intensity: "cook", seed: 5 });
    const base = validatePublic(buildPublic(v, { ...defaultSelection(v), impact: IMPACT.map((x: any) => x.key) })).value!;
    const impact = { cost: 61.2, water: { low: 210, mid: 1100, high: 9800 }, energy: { low: 116, mid: 560, high: 2703 }, carbon: { low: 45, mid: 220, high: 1050 } };
    const pub = validatePublic({ ...base, impact }).value!;
    for (const theme of THEMES) {
      // story and portrait: three estimates a row, the electricity range on its own line
      for (const format of ["story", "portrait"]) {
        const svg = renderCard({ ...pub, theme }, format);
        expectSvg(svg, `${theme}/${format}`);
        expect(svg, `${theme}/${format}`).toContain(">ELECTRICITY (EST.)</text>");
        expect(svg, `${theme}/${format}`).toContain(">116 to 2,703 kWh</text>");
        expect(svg, `${theme}/${format}`).not.toContain("ELECTRICITY (EST.)  116");
      }
      // square: two estimates in wide columns, so the water range still fits next to its label, unchanged
      expect(renderCard({ ...pub, theme }, "square"), theme).toContain(">WATER (EST.)  210 to 9,800 L</text>");
    }
  });

  it("a card is drawn at its format's size", () => {
    const v = buildWrapped(persona("heavy"), { intensity: "cook", seed: 5 });
    const pub = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    for (const f of FORMATS) {
      const [w, h] = (SIZES as any)[f];
      expect(renderCard(pub, f)).toContain(`viewBox="0 0 ${w} ${h}"`);
    }
  });

  it("versus compares only what both chose to share", () => {
    const a = buildWrapped(persona("heavy"), { intensity: "cook", seed: 5 });
    const b = buildWrapped(persona("barely"), { intensity: "cook", seed: 5 });
    const pa = validatePublic(buildPublic(a, { ...defaultSelection(a), stats: ["tokens", "conversations"] })).value!;
    const pb = validatePublic(buildPublic(b, { ...defaultSelection(b), stats: ["tokens"] })).value!;
    const svg = renderVersus(pa, pb);
    expectSvg(svg, "versus");
    expect(svg.toUpperCase()).not.toContain("CONVERSATIONS");
    expect(svg).not.toMatch(/percentile|top \d+%|rank/i);
  });

  it("an empty year still draws, without made-up numbers", () => {
    const v = buildWrapped(persona("empty"), { intensity: "cook" });
    const pub = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    expect(pub.impact).toBeUndefined();
    for (const f of FORMATS) expectSvg(renderCard(pub, f), `empty/${f}`);
  });
});

describe("estimates", () => {
  it.each(PERSONAS)("%s: ranges in order, or an honest 'cannot estimate'", (name) => {
    const env = environment(persona(name));
    if (env.ok) {
      for (const k of ["kWh", "waterL", "co2Kg"] as const) {
        expect(env[k].low, `${name} ${k}`).toBeLessThanOrEqual(env[k].mid);
        expect(env[k].mid, `${name} ${k}`).toBeLessThanOrEqual(env[k].high);
        expect(env[k].low, `${name} ${k}`).toBeGreaterThan(0);
      }
      expect(env.sources.length).toBeGreaterThanOrEqual(5);
      expect(env.assumptions.length).toBeGreaterThan(0);
    } else {
      expect(env.reason, name).toMatch(/\w/);
      expect(env.kWh).toBeUndefined();
    }
  });

  it("no tokens, no estimate", () => {
    const env = environment(persona("empty"));
    expect(env.ok).toBe(false);
    expect(env.reason).toMatch(/nothing honest to estimate/);
    expect(bill(persona("empty")).ok).toBe(false);
  });

  it("the published constants are ordered ranges", () => {
    for (const r of [...Object.values(ENERGY_WH), WATER_L_PER_KWH, CO2_KG_PER_KWH] as number[][]) {
      expect(r.length).toBe(3);
      expect(r[0]).toBeLessThanOrEqual(r[1]);
      expect(r[1]).toBeLessThanOrEqual(r[2]);
    }
  });

  it("the bill names its date and what it could not price", () => {
    const b = bill(persona("heavy"));
    expect(b.ok).toBe(true);
    expect(b.pricesAsOf).toBe(PRICES_AS_OF);
    expect(b.notes[0]).toMatch(/pay-as-you-go API prices/);
  });

  it("pricing: list price arithmetic and unknown models", () => {
    const p = priceOf("claude-opus-5-5");
    expect(p).toBeTruthy();
    const usd = priceReply(p, { input: 1_000_000 });
    expect(usd).toBeCloseTo(p!.in, 6);
    expect(priceReply(p, { output: 1_000_000 })).toBeCloseTo(p!.out, 6);
    expect(priceOf("some-local-model:7b")).toBeNull();
    expect(priceReply(null, { input: 5 })).toBeNull();
  });
});

describe("the sample year", () => {
  it("is labelled, priced from known models and deterministic", () => {
    const a = sampleData(2026);
    expect(a.sample).toBe(true);
    const fixed = (d: any) => JSON.stringify({ ...d, generated: null });
    expect(fixed(sampleData(2026))).toBe(fixed(a));
    for (const m of a.models) expect(priceOf(m.id), m.id).toBeTruthy();
    const v = buildWrapped(a, { intensity: "cook" });
    expect(v.data.sample).toBe(true);
    expect(walk({ ...v, data: undefined }, "sample")).toEqual([]);
  });

  it("every picture of it carries the band", () => {
    const v = buildWrapped(sampleData(2026), { intensity: "cook" });
    const pub = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    for (const f of FORMATS) {
      const svg = stampSample(renderCard(pub, f));
      expectSvg(svg, `sample/${f}`);
      expect(svg).toContain("SAMPLE DATA · NOT A REAL YEAR");
    }
  });
});
