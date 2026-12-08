// The comedy engine's contract: every persona, from barely-there to billions of tokens, gets enough clean, true,
// distinct roasts at every intensity; nothing private or made up reaches the text; the same seed gives the same show.
import { describe, expect, it } from "vitest";
import { computeSignals } from "../src/core/signals.mjs";
import { ROASTS, genericText } from "../src/core/roasts.mjs";
import { INTENSITIES, eligibleRoasts, finalVerdict, funniestRoast, intensityLevel, openingRoast, roastAll, wallTitle } from "../src/core/roast-engine.mjs";
import { awards, signatureAchievement } from "../src/core/awards.mjs";
import { OPENERS, concernLevel, reactiveLine } from "../src/core/loading.mjs";
import { captions } from "../src/core/captions.mjs";
import { WITNESSES, testimony } from "../src/core/witnesses.mjs";
import { PERSONAS, persona } from "./personas.mjs";

const REQUIRED = ["barely", "heavy", "billions", "claudeOnly", "codexOnly", "multi", "chatgptNontechnical", "nightOwl", "partial", "sensitive"];
const LEVELS = INTENSITIES.map((i) => i.id);
const BAD = /undefined|NaN|\bnull\b|\[object|Infinity|—|–|AI-generated/;
const EMOJI = /\p{Extended_Pictographic}/u;
const WALL_TITLES = ["The Wall of Shame", "The Token Tribunal", "The AI Crimes Report", "The Department of Questionable Decisions", "The Official Investigation", "The Annual Damage Assessment", "The Court of Computational Misconduct"];

const cache = new Map<string, { data: any; s: any }>();
function load(name: string) {
  if (!cache.has(name)) {
    const data = persona(name);
    cache.set(name, { data, s: computeSignals(data) });
  }
  return cache.get(name)!;
}

function expectClean(text: unknown, where: string) {
  expect(typeof text, where).toBe("string");
  const t = text as string;
  expect(t.trim().length, where).toBeGreaterThan(0);
  expect(BAD.test(t), `${where}: ${t}`).toBe(false);
  expect(EMOJI.test(t), `${where}: ${t}`).toBe(false);
}

/** Every text a persona can see, for privacy checks. */
function allTexts(name: string) {
  const { data, s } = load(name);
  const out: string[] = [];
  for (const intensity of LEVELS) {
    for (const r of roastAll(s, { intensity, seed: 3 })) out.push(r.text, r.stat ?? "");
    const v = finalVerdict(s, { intensity, seed: 3 });
    out.push(v.verdict, v.sentence, v.closing, ...v.charges.flatMap((c: any) => [c.charge, c.evidence]));
    out.push(...captions(s, { intensity, seed: 3 }).map((c: any) => c.text));
    out.push(...testimony(s, { intensity, seed: 3 }).flatMap((w: any) => w.lines));
    out.push(openingRoast(s, { intensity, seed: 3 }));
  }
  for (const a of awards(s, data, { seed: 3 })) out.push(a.title, a.winner, a.blurb, a.stat);
  const sig = signatureAchievement(s);
  out.push(sig.title, sig.text);
  return out.filter(Boolean);
}

describe("personas (fixture sanity)", () => {
  it("builds every persona the tests need", () => {
    for (const name of [...REQUIRED, "empty"]) expect(PERSONAS).toContain(name);
    expect(load("barely").s.tier).toBeLessThanOrEqual(1);
    expect(load("billions").s.tokens).toBeGreaterThanOrEqual(1e9);
    expect(load("nightOwl").s.nightShare).toBeGreaterThan(0.3);
    expect(load("claudeOnly").s.nightShare).toBe(0);
    expect(load("partial").s.tokensMissing).toBeTruthy();
    expect(load("sensitive").data.quotes.length).toBe(0);
    expect(load("empty").s.prompts).toBe(0);
  });
});

describe("templates", () => {
  it("has 400 or more templates, unique ids, valid levels and categories", () => {
    expect(ROASTS.length).toBeGreaterThanOrEqual(400);
    const ids = new Set(ROASTS.map((r: any) => r.id));
    expect(ids.size).toBe(ROASTS.length);
    for (const r of ROASTS as any[]) {
      expect([1, 2, 3, 4], r.id).toContain(r.level);
      expect(typeof r.cat, r.id).toBe("string");
      expect(typeof r.when, r.id).toBe("function");
      expect(typeof r.t, r.id).toBe("function");
    }
  });

  it("runs every template's when, w, t and stat on every persona without throwing", async () => {
    const F = await import("../src/core/format.mjs");
    for (const name of PERSONAS) {
      const { s } = load(name);
      for (const r of ROASTS as any[]) {
        let ok = false;
        expect(() => {
          ok = !!r.when(s);
        }, `${r.id} when on ${name}`).not.toThrow();
        if (!ok) continue;
        if (r.w) expect(() => r.w(s), `${r.id} w on ${name}`).not.toThrow();
        expect(() => r.t(s, F), `${r.id} t on ${name}`).not.toThrow();
        if (r.stat) expect(() => r.stat(s, F), `${r.id} stat on ${name}`).not.toThrow();
      }
    }
  });

  it("every eligible template renders clean text on every persona", () => {
    for (const name of PERSONAS) {
      for (const r of eligibleRoasts(load(name).s, 4)) expectClean(r.text, `${r.id} on ${name}`);
    }
  });
});

describe("roastAll", () => {
  for (const name of REQUIRED) {
    it(`${name}: enough clean, distinct roasts at every intensity`, () => {
      const { s } = load(name);
      const min = name === "barely" ? 12 : 25;
      for (const intensity of LEVELS) {
        const rs = roastAll(s, { intensity, seed: 1 });
        expect(rs.length, `${name} at ${intensity}`).toBeGreaterThanOrEqual(min);
        const texts = rs.map((r: any) => r.text);
        expect(new Set(texts).size, `${name} at ${intensity}: duplicates`).toBe(texts.length);
        for (const r of rs) {
          expectClean(r.text, `${r.id} on ${name}`);
          if (r.stat) expectClean(r.stat, `${r.id} stat on ${name}`);
          expect(r.text.length, `${r.id}: ${r.text}`).toBeLessThanOrEqual(240);
          if (r.form === "headline") expect(r.text.length, `${r.id} headline`).toBeLessThanOrEqual(90);
        }
        const short = rs.filter((r: any) => r.text.length <= 160).length;
        expect(short / rs.length, `${name} at ${intensity}: mostly under 160 characters`).toBeGreaterThanOrEqual(0.8);
      }
    });
  }

  it("empty data still gets a show", () => {
    const { s } = load("empty");
    for (const intensity of LEVELS) {
      const rs = roastAll(s, { intensity, seed: 1 });
      expect(rs.length).toBeGreaterThanOrEqual(6);
      for (const r of rs) expectClean(r.text, r.id);
    }
  });

  it("filters by level: nothing above the intensity, and the top level shows up when chosen", () => {
    for (const name of REQUIRED) {
      const { s } = load(name);
      for (const intensity of LEVELS) {
        const L = intensityLevel(intensity);
        for (const r of roastAll(s, { intensity, seed: 2 })) expect(r.level, `${r.id} at ${intensity}`).toBeLessThanOrEqual(L);
      }
      const nice = roastAll(s, { intensity: "nice", seed: 2 });
      expect(nice.every((r: any) => r.level === 1)).toBe(true);
    }
    const heavy = load("heavy").s;
    expect(roastAll(heavy, { intensity: "classified", seed: 2 }).some((r: any) => r.level === 4)).toBe(true);
    expect(roastAll(heavy, { intensity: "destroy", seed: 2 }).some((r: any) => r.level === 3)).toBe(true);
  });

  it("is deterministic for a seed and varies across seeds", () => {
    for (const name of ["heavy", "multi", "nightOwl", "barely"]) {
      const { s } = load(name);
      const a = roastAll(s, { intensity: "cook", seed: 11 });
      const b = roastAll(s, { intensity: "cook", seed: 11 });
      expect(a).toEqual(b);
      const c = roastAll(s, { intensity: "cook", seed: 12 });
      expect(c.map((r: any) => r.id).join("|"), name).not.toBe(a.map((r: any) => r.id).join("|"));
    }
  });

  it("never makes night jokes for someone who never prompted at night", () => {
    for (const name of PERSONAS) {
      const { s } = load(name);
      if (s.nightShare) continue;
      for (const intensity of LEVELS) {
        const rs = roastAll(s, { intensity, seed: 4 });
        expect(rs.filter((r: any) => r.cat === "night").map((r: any) => r.id), name).toEqual([]);
      }
      const seen = [
        ...captions(s, { intensity: "classified", seed: 4 }).map((c: any) => c.text),
        ...testimony(s, { intensity: "classified", seed: 4 }).flatMap((w: any) => w.lines),
      ];
      for (const t of seen) expect(/midnight|sleep schedule|\b[1-4] AM\b/.test(t), `${name}: ${t}`).toBe(false);
    }
  });

  it("calls non-coders' work something other than code", () => {
    const { s } = load("chatgptNontechnical");
    const rs = roastAll(s, { intensity: "classified", seed: 5, count: 80 });
    for (const r of rs) expect(/codebase|\bbugs?\b|refactor|architecture|\bcommits?\b/i.test(r.text), `${r.id}: ${r.text}`).toBe(false);
  });

  it("funniestRoast, openingRoast and wallTitle work for every persona", () => {
    for (const name of PERSONAS) {
      const { s } = load(name);
      for (const intensity of LEVELS) {
        const rs = roastAll(s, { intensity, seed: 1 });
        const f = funniestRoast(rs);
        expect(f, name).toBeTruthy();
        expectClean(f.text, `funniest on ${name}`);
        expectClean(openingRoast(s, { intensity, seed: 1 }), `opening on ${name}`);
      }
      expect(WALL_TITLES).toContain(wallTitle(s, 1));
    }
    expect(funniestRoast([])).toBeNull();
  });
});

describe("privacy", () => {
  it("quotes repeated messages and phrases only when they are everyday wording", () => {
    expect(genericText("continue")).toBe(true);
    expect(genericText("make it better")).toBe(true);
    expect(genericText("fix the login bug")).toBe(false);
    expect(genericText("ask Priya about the Acme invoice")).toBe(false);
    expect(genericText("")).toBe(false);
    expect(genericText(null)).toBe(false);
  });

  it("never puts project names or quote texts in any text", () => {
    for (const name of PERSONAS) {
      const { data, s } = load(name);
      const secrets = [s.topProject, ...(s.projects ?? []).map((p: any) => (typeof p === "string" ? p : p?.name))]
        .filter((x): x is string => typeof x === "string" && x.length >= 4);
      // everyday wording ("make it better", "continue") may appear; anything more specific may not
      const quotes = (data.quotes ?? []).map((q: any) => q.text).filter((t: string) => t.length >= 16 && !genericText(t));
      for (const t of allTexts(name)) {
        for (const p of secrets) expect(t.includes(p), `${name}: project "${p}" in ${t}`).toBe(false);
        for (const q of quotes) expect(t.includes(q), `${name}: quote in ${t}`).toBe(false);
      }
    }
  });
});

describe("finalVerdict", () => {
  it("rules on every persona at every intensity with real charges", () => {
    for (const name of PERSONAS) {
      const { s } = load(name);
      for (const intensity of LEVELS) {
        const v = finalVerdict(s, { intensity, seed: 1, characterName: "The Midnight Refactorer" });
        expectClean(v.verdict, `verdict ${name}`);
        expectClean(v.sentence, `sentence ${name}`);
        expectClean(v.closing, `closing ${name}`);
        expect(v.charges.length, name).toBeGreaterThanOrEqual(name === "empty" ? 1 : 3);
        expect(v.charges.length, name).toBeLessThanOrEqual(5);
        for (const c of v.charges) {
          expectClean(c.charge, `charge ${name}`);
          expectClean(c.evidence, `evidence ${name}`);
        }
      }
      expect(finalVerdict(s, { intensity: "classified", seed: 9 })).toEqual(finalVerdict(s, { intensity: "classified", seed: 9 }));
    }
  });
});

describe("awards", () => {
  it("gives 8 to 14 clean awards, citing only real quotes by id", () => {
    for (const name of PERSONAS) {
      const { data, s } = load(name);
      const ids = new Set((data.quotes ?? []).map((q: any) => q.id));
      const list = awards(s, data, { seed: 1 });
      expect(list.length, name).toBeGreaterThanOrEqual(8);
      expect(list.length, name).toBeLessThanOrEqual(14);
      const titles = list.map((a: any) => a.title);
      expect(new Set(titles).size, `${name}: duplicate titles`).toBe(titles.length);
      const quoted = list.filter((a: any) => a.quoteId).map((a: any) => a.quoteId);
      expect(new Set(quoted).size, `${name}: a quote used twice`).toBe(quoted.length);
      for (const a of list) {
        for (const k of ["title", "winner", "blurb", "stat"]) expectClean(a[k], `${a.id}.${k} on ${name}`);
        if (a.quoteId !== undefined) expect(ids.has(a.quoteId), `${a.id} cites ${a.quoteId} on ${name}`).toBe(true);
        expect(a.quote, "awards carry ids, never quote objects").toBeUndefined();
      }
      if (ids.size === 0) expect(quoted).toEqual([]);
      expect(awards(s, data, { seed: 1 })).toEqual(list);
      const sig = signatureAchievement(s);
      expectClean(sig.title, `achievement ${name}`);
      expectClean(sig.text, `achievement ${name}`);
    }
  });

  it("respects the count bounds", () => {
    const { data, s } = load("heavy");
    expect(awards(s, data, { count: 2 }).length).toBe(8);
    expect(awards(s, data, { count: 40 }).length).toBeLessThanOrEqual(14);
  });
});

describe("captions", () => {
  it("gives 6 to 10 captions with a professional one, no links, for every persona", () => {
    for (const name of PERSONAS) {
      const { s } = load(name);
      for (const intensity of LEVELS) {
        const cs = captions(s, { character: { name: "The Midnight Refactorer" }, intensity, seed: 1 });
        expect(cs.length, `${name} at ${intensity}`).toBeGreaterThanOrEqual(6);
        expect(cs.length, `${name} at ${intensity}`).toBeLessThanOrEqual(10);
        expect(cs.some((c: any) => c.tone === "pro"), `${name} at ${intensity}: no pro caption`).toBe(true);
        if (intensity === "nice") expect(cs.some((c: any) => c.tone === "unhinged"), name).toBe(false);
        const texts = cs.map((c: any) => c.text);
        expect(new Set(texts).size, name).toBe(texts.length);
        for (const c of cs) {
          expect(["pro", "fun", "unhinged"]).toContain(c.tone);
          expectClean(c.text, `caption on ${name}`);
          expect(/https?:|genclass\.dev|www\.|#\w/.test(c.text), c.text).toBe(false);
        }
      }
    }
  });

  it("accepts the character as a string or an object, and is deterministic", () => {
    const { s } = load("heavy");
    const a = captions(s, { character: "The Token Tycoon", intensity: "nice", seed: 2 });
    const b = captions(s, { character: { name: "The Token Tycoon" }, intensity: "nice", seed: 2 });
    expect(a).toEqual(b);
    expect(captions(s, { intensity: "cook", seed: 3 })).toEqual(captions(s, { intensity: "cook", seed: 3 }));
  });
});

describe("witnesses", () => {
  it("has the nine witnesses, all fictional", () => {
    expect(WITNESSES.map((w: any) => w.id)).toEqual(["gpu", "rack", "droplet", "context", "therapist", "meter", "shareholder", "fan", "lawyer"]);
    expect(WITNESSES.find((w: any) => w.id === "shareholder").name).toBe("A Fictional Chip Shareholder");
  });

  it("every witness testifies 2 to 3 clean lines for every persona", () => {
    for (const name of PERSONAS) {
      const { s } = load(name);
      for (const intensity of LEVELS) {
        const t = testimony(s, { intensity, seed: 1 });
        expect(t.map((w: any) => w.witness)).toEqual(WITNESSES.map((w: any) => w.id));
        for (const w of t) {
          expect(w.lines.length, `${w.witness} on ${name} at ${intensity}`).toBeGreaterThanOrEqual(2);
          expect(w.lines.length, `${w.witness} on ${name} at ${intensity}`).toBeLessThanOrEqual(3);
          expect(new Set(w.lines).size).toBe(w.lines.length);
          for (const l of w.lines) {
            expectClean(l, `${w.witness} on ${name}`);
            expect(/nvidia/i.test(l), l).toBe(false);
          }
          if (intensity === "classified") expect(w.lines.some((l: string) => l.includes("[REDACTED]")), `${w.witness} on ${name}`).toBe(true);
        }
      }
      expect(testimony(s, { intensity: "destroy", seed: 5 })).toEqual(testimony(s, { intensity: "destroy", seed: 5 }));
    }
  });
});

describe("loading lines", () => {
  it("keeps the client's openers and adds at least 30 more", () => {
    expect(OPENERS.length).toBeGreaterThanOrEqual(41);
    expect(OPENERS).toContain("Contacting the International Token Authority...");
    for (const o of OPENERS) expectClean(o, "opener");
  });

  it("grows more concerned as the numbers grow", () => {
    const steps = [{}, { tokens: 2e6 }, { tokens: 1e8 }, { tokens: 5e8 }, { tokens: 2e9 }, { tokens: 8e9 }];
    const levels = steps.map((p) => concernLevel(p));
    expect(levels).toEqual([0, 1, 2, 3, 4, 5]);
    expect(concernLevel(null)).toBe(0);
    expect(concernLevel({ tokens: NaN, prompts: -3 })).toBe(0);
  });

  it("reacts to progress with clean lines that only state numbers it was given", () => {
    const progresses = [
      {},
      { phase: "discover" },
      { phase: "discover", provider: "claude-code" },
      { phase: "read", provider: "codex", files: 120, bytes: 3.4e8, tokens: 4.1e8, prompts: 5200, replies: 61000, elapsedMs: 9000 },
      { phase: "read", provider: "chatgpt", files: 1, tokens: 0, prompts: 12, elapsedMs: 3000 },
      { phase: "read", provider: "ollama", tokens: 6.2e9, prompts: 70000, elapsedMs: 45000 },
      { phase: "analyze", tokens: 2e9, prompts: 30000 },
      { phase: "done", tokens: 0, prompts: 0, replies: 0 },
    ];
    for (const p of progresses) {
      for (let seed = 1; seed <= 6; seed++) {
        const line = reactiveLine(p as any, seed);
        expectClean(line, JSON.stringify(p));
        expect(reactiveLine(p as any, seed)).toBe(line);
      }
    }
    const big = { phase: "read", provider: "codex", tokens: 6.2e9, prompts: 70000, elapsedMs: 5000 };
    const seen = new Set(Array.from({ length: 30 }, (_, i) => reactiveLine({ ...big, elapsedMs: i * 2500 }, 1)));
    expect(seen.size).toBeGreaterThan(2);
    for (const l of seen) expect(/\d/.test(l) ? /6\.2|70,000|Codex/.test(l) : true, l).toBe(true);
  });
});
