// How often the guess about a page is right (src/win-guess.ts through guessWins): on the page lists of 110 made-up sites
// whose writers had not seen the rules. The first two sets were read while the rules were written; the third was measured
// once after they were done (2026-12-23: 96 of 100 found, 11 of 737 other pages asked about), so it is the honest one.
// The limits are those numbers: a change of the rules may better them, not worsen them.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guessWins } from "../src/wins.js";

interface Page {
  route: string;
  truth: string;
}
const sets: Page[][][] = readFileSync(new URL("./fixtures/win-pages.txt", import.meta.url), "utf8")
  .split(/^## .*\n/m)
  .slice(1)
  .map((set) =>
    set
      .trim()
      .split("\n")
      .map((site) => site.split(" ").map((x) => ({ route: x.split("=")[0]!, truth: x.split("=")[1] ?? "" }))),
  );

function measure(sites: Page[][]) {
  const m = { wins: 0, found: 0, wrongKind: 0, others: 0, wrong: 0, sites: 0, asked: 0, first: 0 };
  for (const site of sites) {
    const list = site.map((p, i) => ({ key: p.route, count: 100 - i }));
    const guesses = new Map(guessWins(list, { pages: [], no: [] }, 99).map((g) => [g.step, g.kind as string]));
    for (const p of site) {
      const g = guesses.get(p.route);
      if (!p.truth) {
        m.others++;
        if (g) m.wrong++;
        continue;
      }
      m.wins++;
      if (g) m.found++;
      if (g && g !== p.truth) m.wrongKind++;
    }
    const ask = guessWins(list, { pages: [], no: [] })[0];
    if (site.some((p) => p.truth)) m.sites++;
    if (ask) m.asked++;
    if (ask && site.find((p) => p.route === ask.step)?.truth === ask.kind) m.first++;
  }
  return m;
}

describe("guesses on sites whose writers had not seen the rules", () => {
  it.each([
    { set: 0, sites: 30, wins: 67, others: 431, found: 66, wrong: 2, first: 22 },
    { set: 1, sites: 30, wins: 58, others: 444, found: 57, wrong: 4, first: 25 },
    { set: 2, sites: 50, wins: 100, others: 737, found: 96, wrong: 11, first: 37 },
  ])("set $set: at least $found of $wins found, at most $wrong of $others asked about wrongly", (x) => {
    const m = measure(sets[x.set]!);
    expect([sets[x.set]!.length, m.wins, m.others]).toEqual([x.sites, x.wins, x.others]);
    expect(m.found).toBeGreaterThanOrEqual(x.found);
    expect(m.wrong).toBeLessThanOrEqual(x.wrong);
    // the one question the owner sees first names the right page and the right kind
    expect(m.first).toBeGreaterThanOrEqual(x.first);
  });
});
