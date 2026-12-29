// Characters: the cast's fields, the art (every SVG well formed and self-contained), the assignment (deterministic,
// spread across many characters for different people) and the RPG stats (0..100 or null).

import { describe, expect, it } from "vitest";
import { computeSignals } from "../src/core/signals.mjs";
import { CHARACTERS, CHARACTER_BY_ID, RARITY, assignCharacter, rpgStats } from "../src/core/characters.mjs";
import { characterBadge, characterSvg } from "../src/core/art/characters.mjs";
import { WITNESSES, witnessSvg } from "../src/core/art/witnesses.mjs";
import { PERSONAS, persona } from "./char-personas.mjs";

const ENTRANCES = ["slam", "glitch", "rise", "smoke", "spin", "drop", "zoom", "curtain", "lightning", "pixel"];
const HEX = /^#[0-9A-Fa-f]{6}$/;

/** Checks that every tag closes in order; returns the first problem or null. */
function tagProblem(svg: string): string | null {
  const stack: string[] = [];
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(svg))) {
    const between = svg.slice(consumed, m.index);
    if (between.includes("<") || between.includes(">")) return `stray bracket near ${m.index}`;
    consumed = m.index + m[0].length;
    const [, close, name, , self] = m;
    if (self) continue;
    if (close) {
      const top = stack.pop();
      if (top !== name) return `</${name}> closes <${top}>`;
    } else stack.push(name);
  }
  if (svg.slice(consumed).trim()) return "trailing text";
  return stack.length ? `unclosed <${stack.join("><")}>` : null;
}

/** Ids defined in an SVG, and every #id it references. */
function refs(svg: string) {
  const defined = [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const used = [...svg.matchAll(/(?:url\(#([^)]+)\)|href="#([^"]+)")/g)].map((m) => m[1] ?? m[2]);
  return { defined, used };
}

function checkSvg(svg: string, viewBox: string) {
  expect(svg.startsWith("<svg")).toBe(true);
  expect(svg).toContain(`viewBox="${viewBox}"`);
  expect(svg).not.toMatch(/undefined|NaN|null|\[object/);
  expect(svg).not.toMatch(/<script|<image|xlink:href="http|href="http|<foreignObject|<text|@import|filter=/i);
  expect(tagProblem(svg)).toBeNull();
  const { defined, used } = refs(svg);
  expect(new Set(defined).size).toBe(defined.length);
  for (const u of used) expect(defined).toContain(u);
}

describe("characters: the cast", () => {
  it("has at least 32 characters with unique ids and names", () => {
    expect(CHARACTERS.length).toBeGreaterThanOrEqual(32);
    expect(new Set(CHARACTERS.map((c) => c.id)).size).toBe(CHARACTERS.length);
    expect(new Set(CHARACTERS.map((c) => c.name)).size).toBe(CHARACTERS.length);
    expect(CHARACTERS.some((c) => c.id === "suspiciously-normal-human")).toBe(true);
  });

  it("gives every character every field", () => {
    const s = computeSignals(PERSONAS.hundredsOfMillions.data);
    for (const c of CHARACTERS) {
      for (const k of ["id", "name", "class", "rarityRule", "silhouette", "lore", "origin", "catchphrase", "weakness", "habitat", "wantedFor", "nemesis"]) {
        expect(typeof (c as any)[k], `${c.id}.${k}`).toBe("string");
        expect((c as any)[k].length, `${c.id}.${k}`).toBeGreaterThan(2);
      }
      expect(Object.keys(RARITY)).toContain(c.rarity);
      expect(ENTRANCES).toContain(c.entrance);
      for (const k of ["bg", "bg2", "primary", "secondary", "accent", "skin", "ink", "glow"]) expect(c.palette[k], `${c.id}.palette.${k}`).toMatch(HEX);
      for (const k of ["special", "passive"]) {
        expect(typeof c[k].name).toBe("string");
        expect(typeof c[k].text).toBe("string");
      }
      expect(typeof c.score).toBe("function");
      expect(typeof c.title).toBe("function");
      expect(typeof c.traits).toBe("function");
      expect(Number.isFinite(c.score(s))).toBe(true);
      expect(CHARACTERS.map((o) => o.name)).toContain(c.nemesis);
      expect(c.nemesis).not.toBe(c.name);
      expect(c.rarityRule).not.toMatch(/percentile|top \d+%|than (?:most|other)/i);
    }
  });

  it("writes titles and 3 to 5 traits with no missing numbers, for every persona", () => {
    for (const p of Object.values(PERSONAS)) {
      const s = computeSignals(p.data);
      for (const c of CHARACTERS) {
        const title = c.title(s);
        const traits = c.traits(s);
        expect(typeof title).toBe("string");
        expect(title).not.toMatch(/undefined|NaN|null/);
        if (c.score(s) > 0) expect(title, `${c.id} title`).not.toMatch(/\?/);
        expect(traits.length).toBeGreaterThanOrEqual(3);
        expect(traits.length).toBeLessThanOrEqual(5);
        for (const t of traits) expect(t).not.toMatch(/undefined|NaN|null/);
      }
    }
  });

  it("has a rarity table with a label and a colour per rarity", () => {
    for (const k of ["common", "uncommon", "rare", "epic", "legendary", "mythic"]) {
      expect(RARITY[k].label.length).toBeGreaterThan(2);
      expect(RARITY[k].color).toMatch(HEX);
    }
  });
});

describe("characters: art", () => {
  it("draws every character in full, silhouette and badge form", () => {
    for (const c of CHARACTERS) {
      const full = characterSvg(c.id);
      const sil = characterSvg(c.id, { mode: "silhouette", size: 120 });
      const badge = characterBadge(c.id);
      checkSvg(full, "0 0 400 500");
      checkSvg(sil, "0 0 400 500");
      checkSvg(badge, "0 0 200 200");
      expect(full.length, c.id).toBeLessThan(13 * 1024);
      for (const cls of ["cg-bg", "cg-body", "cg-head", "cg-eyes"]) expect(full, `${c.id} ${cls}`).toContain(`class="${cls}"`);
      expect(full).toMatch(/class="cg-arm-[lr]"/);
      expect(sil).not.toContain(c.palette.skin);
    }
  });

  it("is deterministic and keeps ids apart between kinds, modes and uids", () => {
    const id = CHARACTERS[0].id;
    expect(characterSvg(id)).toBe(characterSvg(id));
    const a = refs(characterSvg(id)).defined;
    const b = refs(characterBadge(id)).defined;
    const c = refs(characterBadge(id, { uid: "2" })).defined;
    const d = refs(characterSvg(id, { mode: "silhouette" })).defined;
    const all = [...a, ...b, ...c, ...d];
    expect(new Set(all).size).toBe(all.length);
  });

  it("draws an unknown id as someone", () => {
    checkSvg(characterSvg("nobody-at-all"), "0 0 400 500");
    checkSvg(characterBadge("nobody-at-all"), "0 0 200 200");
  });

  it("draws every witness", () => {
    expect(WITNESSES.map((w) => w.id).sort()).toEqual(["context", "droplet", "fan", "gpu", "lawyer", "meter", "rack", "shareholder", "therapist"]);
    for (const w of WITNESSES) {
      const svg = witnessSvg(w.id);
      checkSvg(svg, "0 0 240 240");
      checkSvg(witnessSvg(w.id, { mode: "silhouette" }), "0 0 240 240");
      expect(svg).toContain('class="cg-body"');
    }
    for (const id of ["gpu", "fan", "meter"]) expect(witnessSvg(id)).toContain('class="cg-spin"');
  });
});

describe("characters: assignment", () => {
  it("gives each persona its character and spreads people across at least 8 characters", () => {
    const got: Record<string, string> = {};
    for (const [k, p] of Object.entries(PERSONAS)) {
      const r = assignCharacter(computeSignals(p.data), k);
      got[k] = r.character.id;
      expect(r.character.id, k).toBe(p.expect);
      expect(r.score).toBeGreaterThan(0);
    }
    expect(new Set(Object.values(got)).size).toBeGreaterThanOrEqual(8);
  });

  it("is deterministic and returns two runners-up, a title, traits and stats", () => {
    const s = computeSignals(PERSONAS.fiveBillion.data);
    const a = assignCharacter(s, "seed");
    const b = assignCharacter(s, "seed");
    expect(a.character.id).toBe(b.character.id);
    expect(a.runnersUp).toEqual(b.runnersUp);
    expect(a.title).toBe(b.title);
    expect(a.runnersUp).toHaveLength(2);
    expect(a.runnersUp).not.toContain(a.character.id);
    for (const id of a.runnersUp) expect(CHARACTER_BY_ID[id]).toBeTruthy();
    expect(a.traits.length).toBeGreaterThanOrEqual(3);
    expect(a.stats.length).toBeGreaterThanOrEqual(6);
  });

  it("always returns someone, even for empty data", () => {
    const empty = assignCharacter(computeSignals({ year: 2026 }), 1);
    expect(empty.character.id).toBe("suspiciously-normal-human");
    expect(empty.runnersUp).toHaveLength(2);
    expect(empty.title).not.toMatch(/undefined|NaN/);
    const quiet = assignCharacter(computeSignals(persona({ prompts: 3, tokens: 0, activeDays: 1, streak: 1 })), 2);
    expect(quiet.character.id).toBe("suspiciously-normal-human");
  });

  it("breaks ties with the seed only", () => {
    const s = computeSignals(PERSONAS.nightOwl.data);
    const ids = new Set(["a", "b", "c", "d"].map((seed) => assignCharacter(s, seed).character.id));
    expect(ids.size).toBe(1);
  });
});

describe("characters: RPG stats", () => {
  it("keeps every value within 0..100 or null with a display line", () => {
    const cases = [...Object.values(PERSONAS).map((p) => p.data), { year: 2026 }, persona({ prompts: 5, tokens: 0 })];
    for (const d of cases) {
      const stats = rpgStats(computeSignals(d));
      expect(stats.length).toBeGreaterThanOrEqual(6);
      expect(stats.length).toBeLessThanOrEqual(8);
      for (const st of stats) {
        expect(typeof st.key).toBe("string");
        expect(typeof st.label).toBe("string");
        expect(st.basis.length).toBeGreaterThan(10);
        if (st.value === null) expect(typeof st.display).toBe("string");
        else {
          expect(Number.isInteger(st.value)).toBe(true);
          expect(st.value).toBeGreaterThanOrEqual(0);
          expect(st.value).toBeLessThanOrEqual(100);
        }
      }
    }
  });

  it("reads the stats from the numbers they name", () => {
    const night = Object.fromEntries(rpgStats(computeSignals(PERSONAS.nightOwl.data)).map((s) => [s.key, s.value]));
    const polite = Object.fromEntries(rpgStats(computeSignals(PERSONAS.politeOne.data)).map((s) => [s.key, s.value]));
    const loyal = Object.fromEntries(rpgStats(computeSignals(PERSONAS.claudeLoyalist.data)).map((s) => [s.key, s.value]));
    expect(night.sleep).toBeLessThan(20);
    expect(polite.politeness).toBe(100);
    expect(loyal.loyalty).toBe(100);
    const empty = rpgStats(computeSignals({ year: 2026 }));
    expect(empty.every((s) => s.value === null)).toBe(true);
  });
});
