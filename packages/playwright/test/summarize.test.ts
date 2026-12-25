// The summariser: genclass-races/1 files -> markdown, asserted byte for byte on the fixture in test/fixtures/races
// (two tests, two seeds each; one signature flagged in both seeds of its test, one in a single seed).

import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSummary, categoryOf, escapeMarkdown, summarize, DEFAULT_MAX_CHARS, REPORT_MARKER, ZERO_WIDTH_SPACE } from "../src/summarize.js";
import type { GenClassRacesFile, RaceSignature, RacesFileInput } from "../src/types.js";
import { FIXTURE_REPORT, fixtureInputs, Z } from "./helpers.js";

function sig(p: Partial<RaceSignature> & Pick<RaceSignature, "trigger" | "diagnosis" | "op">): RaceSignature {
  return { sig: `${p.trigger}|${p.diagnosis}|${p.op}`, confidence: 0.9, evidence: `evidence for ${p.op}`, seeds: [], ...p };
}

function file(test: string, seed: number, signatures: RaceSignature[], extra: Partial<GenClassRacesFile> = {}): GenClassRacesFile {
  return { schema: "genclass-races/1", test, seed, signatures, shadow: "guard", ...extra };
}

describe("summarize: the fixture (two tests, two seeds)", () => {
  it("renders the exact report", () => {
    expect(summarize(fixtureInputs(), { sources: ["test-results/genclass"] })).toBe(FIXTURE_REPORT);
  });

  it("does not depend on the order the files come in", () => {
    expect(summarize(fixtureInputs().reverse(), { sources: ["test-results/genclass"] })).toBe(FIXTURE_REPORT);
  });

  it("accepts parsed values as well as JSON text", () => {
    const parsed = fixtureInputs().map((f) => ({ name: f.name, content: JSON.parse(f.content as string) as unknown }));
    expect(summarize(parsed, { sources: ["test-results/genclass"] })).toBe(FIXTURE_REPORT);
  });

  it("groups by test and by signature: seeds are merged, the most confident evidence is kept", () => {
    const s = buildSummary(fixtureInputs());
    expect(s.files).toBe(4);
    expect(s.skipped).toEqual([]);
    expect(s.tests.map((t) => [t.test, t.seeds, t.files])).toEqual([
      ["checkout.spec.ts > checkout > places one order", [1, 2], 2],
      ["search.spec.ts > search > shows the results of the last query", [1, 2], 2],
    ]);
    const [checkout, search] = s.tests;
    expect(checkout.signatures).toHaveLength(1);
    expect(checkout.signatures[0]).toMatchObject({ sig: "request|duplicate|POST /api/orders", category: "duplicate", confidence: 0.97, seeds: [1, 2], reproducible: true });
    expect(checkout.signatures[0].evidence).toContain("#15");
    expect(search.signatures[0]).toMatchObject({ sig: "delivery|stale|GET /api/search", category: "stale", seeds: [2], reproducible: false });
    expect(s.totals).toEqual({
      tests: 2,
      testsWithSignatures: 2,
      signatures: 2,
      reproducible: 1,
      byCategory: { duplicate: { signatures: 1, reproducible: 1 }, stale: { signatures: 1, reproducible: 0 }, failing: { signatures: 0, reproducible: 0 }, other: { signatures: 0, reproducible: 0 }, witness: { signatures: 0, reproducible: 0 } },
    });
  });

  it("entry: which entry ran a test, when its files say so; the one that needs the command wins", () => {
    const fixture = { model: "skip" as const, agent: null, chaosApplied: 1, serviceWorker: false };
    const s = buildSummary([
      { name: "1.json", content: file("a", 1, [], { fixture: { ...fixture, entry: "fixture" } }) },
      { name: "2.json", content: file("b", 1, [], { fixture: { ...fixture, entry: "fixture" } }) },
      { name: "3.json", content: file("b", 2, [], { fixture: { ...fixture, entry: "register" } }) },
      { name: "4.json", content: file("b", 3, [], { fixture: { ...fixture, entry: "fixture" } }) },
      { name: "5.json", content: file("c", 1, [], { fixture }) },
      { name: "6.json", content: file("d", 1, []) },
    ]);
    expect(s.tests.map((t) => [t.test, t.entry])).toEqual([["a", "fixture"], ["b", "register"], ["c", undefined], ["d", undefined]]);
    expect("entry" in s.tests[2]).toBe(false);
  });

  it("minSeeds changes what counts as reproducible", () => {
    expect(buildSummary(fixtureInputs(), { minSeeds: 3 }).totals.reproducible).toBe(0);
    expect(buildSummary(fixtureInputs(), { minSeeds: 1 }).totals.reproducible).toBe(2);
    expect(buildSummary(fixtureInputs(), { minSeeds: 0 }).minSeeds).toBe(1);
    expect(buildSummary(fixtureInputs(), { minSeeds: Number.NaN }).minSeeds).toBe(2);
    const md = summarize(fixtureInputs(), { minSeeds: 3 });
    expect(md).toContain("**0 reproducible** (flagged in 3 or more seeds of the same test)");
    expect(md).not.toContain("**Reproducible**");
  });
});

describe("summarize: groups, ordering and the other sections", () => {
  it("puts each diagnosis in its group; expected is not a detection", () => {
    expect(["duplicate", "stale", "failing", "transient", "inconsistent", "overload", "my-plugin-label"].map(categoryOf)).toEqual(["duplicate", "stale", "failing", "other", "other", "other", "other"]);
    const md = summarize([
      {
        name: "a.json",
        content: file("orders > retries", 1, [
          sig({ trigger: "failure", diagnosis: "failing", op: "GET /api/status", confidence: 0.88, evidence: "This is the 3rd GET /api/status failure in a row.", seeds: [1] }),
          sig({ trigger: "failure", diagnosis: "transient", op: "POST /api/orders", confidence: 0.8, seeds: [1] }),
          sig({ trigger: "delivery", diagnosis: "expected", op: "GET /api/items", seeds: [1] }),
        ]),
      },
    ]);
    expect(md).toContain("**Failing endpoints**\n\n- 1 of 1 seed (1) · `GET /api/status` · `failure:failing` · confidence 0.88\n  > This is the 3rd GET /api/status failure in a row.\n");
    expect(md).toContain("**Other detections**\n\n- 1 of 1 seed (1) · `POST /api/orders` · `failure:transient` · confidence 0.80\n");
    expect(md).not.toContain("GET /api/items");
    expect(md).toContain("**2 signatures** in 1 test, **0 reproducible**");
  });

  it("orders tests with reproducible signatures first and lists quiet tests in a collapsed section", () => {
    const md = summarize([
      { name: "1.json", content: file("a quiet test", 1, []) },
      { name: "2.json", content: file("b one seed", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /b", seeds: [1] })]) },
      { name: "3.json", content: file("c two seeds", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /c", seeds: [1, 2] })]) },
    ]);
    expect(md.indexOf("### c two seeds")).toBeGreaterThan(0);
    expect(md.indexOf("### c two seeds")).toBeLessThan(md.indexOf("### b one seed"));
    expect(md).not.toContain("### a quiet test");
    expect(md).toContain("<details><summary>1 test with nothing flagged</summary>\n\n- a quiet test (1 seed: 1)\n\n</details>");
  });

  it("uses the file's seed when a signature lists no seeds, and merges duplicates within a file", () => {
    const s = buildSummary([
      { name: "a.json", content: file("t", 7, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", confidence: 0.5 }), sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", confidence: 0.6, evidence: "second" })]) },
    ]);
    expect(s.tests[0].signatures).toHaveLength(1);
    expect(s.tests[0].signatures[0]).toMatchObject({ seeds: [7], confidence: 0.6, evidence: "second", reproducible: false });
  });

  it("one file per test that lists the seeds of each signature works the same as one file per seed", () => {
    const s = buildSummary([{ name: "a.json", content: file("t", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", seeds: [1, 3] }), sig({ trigger: "delivery", diagnosis: "stale", op: "GET /q", seeds: [2] })]) }]);
    expect(s.tests[0].seeds).toEqual([1, 2, 3]);
    expect(s.tests[0].signatures.map((x) => [x.sig, x.reproducible])).toEqual([
      ["request|duplicate|POST /x", true],
      ["delivery|stale|GET /q", false],
    ]);
  });

  it("notes files that flagged nothing while the model was not ready, and shows mode and chaos when the files carry them", () => {
    const md = summarize([
      { name: "a.json", content: file("t", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", seeds: [1] })], { mode: "observe", model: { state: "ready" }, chaos: { latencyMs: [0, 600], reorder: true, failRate: 0.05 } }) },
      { name: "b.json", content: file("t", 2, [], { mode: "observe", model: { state: "loading" } }) },
      { name: "c.json", content: file("u", 1, [], { mode: "observe", model: null }) },
    ]);
    expect(md).toContain(" · 3 files read · mode observe\n");
    expect(md).toContain("2 seeds (1, 2) · 1 signature · chaos: latency 0–600 ms, reorder, fail rate 0.05\n");
    expect(md).toContain("Note: in 1 of 2 files for this test nothing was flagged and the model was not ready when the fixture collected (loading), so those runs may not have been checked.\n");
    expect(md).toContain("- u (1 seed: 1; model not ready in 1 of 1 file (not started))");
    expect(md).not.toContain("could not flag");
  });

  it("a file with detections is not called unchecked, whatever its model state (an idle model can be unloaded after it ran)", () => {
    const s = buildSummary([
      { name: "a.json", content: file("t", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", seeds: [1] })], { model: { state: "unloaded" } }) },
      { name: "b.json", content: file("t", 2, [sig({ trigger: "delivery", diagnosis: "expected", op: "GET /y", seeds: [2] })], { model: { state: "unloaded" } }) },
    ]);
    // a.json flagged something, so it is not counted; b.json flagged only "expected", which is not a detection
    expect(s.tests[0].modelNotReady).toEqual({ files: 1, states: ["unloaded"] });
    const only = summarize([{ name: "a.json", content: file("t", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", seeds: [1] })], { model: { state: "unloaded" } }) }]);
    expect(only).not.toContain("Note:");
    expect(only).not.toContain("not ready");
  });

  it("escapes mode values like any other text from the files", () => {
    const md = summarize([{ name: "a.json", content: file("t", 1, [], { mode: "observe *x* @team" }) }]);
    expect(md).toContain(` · mode observe \\*x\\* @${Z}team\n`);
  });

  it("escapes markdown in test names and evidence, and keeps backticks inside code spans", () => {
    const md = summarize([
      { name: "a.json", content: file("form <b>*bold*</b> | x", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /api/`q`", evidence: "# not a heading: [link](x) _y_ &amp; <img src=x>", seeds: [1] })]) },
    ]);
    expect(md).toContain("### form \\<b>\\*bold\\*\\</b> \\| x\n");
    expect(md).toContain("`` POST /api/`q` ``");
    expect(md).toContain("  > \\# not a heading: \\[link\\](x) \\_y\\_ \\&amp; \\<img src=x>\n");
    expect(escapeMarkdown("1. first")).toBe("1\\. first");
    expect(escapeMarkdown("- item")).toBe("\\- item");
    expect(escapeMarkdown("> quote")).toBe("\\> quote");
    expect(escapeMarkdown("a\n\n  b")).toBe("a b");
  });

  it("cuts long evidence lines", () => {
    const long = "x".repeat(500);
    const md = summarize([{ name: "a.json", content: file("t", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", evidence: long, seeds: [1] })]) }], { maxEvidenceChars: 50 });
    expect(md).toContain(`  > ${"x".repeat(49)}…\n`);
  });

  it("uses the title option", () => {
    expect(summarize([{ name: "a.json", content: file("t", 1, []) }], { title: "Races on PR #12" })).toContain(`## Races on PR #${Z}12\n`);
  });
});

describe("summarize: nothing in the comment links an issue or mentions anyone on GitHub", () => {
  it("puts a zero-width space after # before a digit, GH- before a digit and @ before a name, in test names, evidence and the title", () => {
    expect(Z).toBe(ZERO_WIDTH_SPACE);
    expect(Z.codePointAt(0)).toBe(0x200b);
    const md = summarize(
      [
        {
          name: "a.json",
          content: file("checkout > places one order @smoke (GH-12)", 1, [
            sig({ trigger: "request", diagnosis: "duplicate", op: "POST /api/orders", evidence: "1 identical POST /api/orders request (#15, 0.03s earlier); see owner/repo#7, gh-8 and @octo-org/team or a@b.co", seeds: [1] }),
          ]),
        },
        { name: "b.json", content: file("search #3 @slow", 1, []) },
      ],
      { title: "Races for #12" },
    );
    expect(md).toContain(`## Races for #${Z}12\n`);
    expect(md).toContain(`### checkout > places one order @${Z}smoke (GH-${Z}12)\n`);
    expect(md).toContain(`  > 1 identical POST /api/orders request (#${Z}15, 0.03s earlier); see owner/repo#${Z}7, gh-${Z}8 and @${Z}octo-org/team or a@${Z}b.co\n`);
    expect(md).toContain(`- search #${Z}3 @${Z}slow (1 seed: 1)\n`);
    // nowhere in the report: GitHub's issue references (#1, GH-1) or mentions (@name)
    expect(md).not.toMatch(/#\d|\bGH-\d|@[A-Za-z0-9]/i);
  });

  it("leaves code spans alone (GitHub links nothing inside them) and a # not followed by a digit", () => {
    const md = summarize([{ name: "a.json", content: file("t # x @ y", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /api/#1 @x", seeds: [1] })]) }]);
    expect(md).toContain("`POST /api/#1 @x`");
    expect(md).toContain(`### t # x @${Z} y\n`);
    expect(escapeMarkdown("#12 and @x")).toBe(`\\#${Z}12 and @${Z}x`);
  });

  it("breaks every @, whatever follows it: an address whose host starts with - or _ is not linked either", () => {
    // GitHub links "a@-b.example" as mail, and "a@_b.example" too: the backslash put before "_" is resolved first
    expect(escapeMarkdown("mail a@-b.example or a@_b.example, a@b.co, @-team and x@")).toBe(`mail a@${Z}-b.example or a@${Z}\\_b.example, a@${Z}b.co, @${Z}-team and x@${Z}`);
    const md = summarize([{ name: "a.json", content: file("t a@-b.example", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /a", evidence: "sent to a@_b.example", seeds: [1] })]) }]);
    expect(md).toContain(`### t a@${Z}-b.example\n`);
    expect(md).toContain(`  > sent to a@${Z}\\_b.example\n`);
    // no "@" is left with anything but the invisible break after it, outside code
    expect(md.replace(/`[^`\n]*`/g, "")).not.toMatch(/@(?!\u200B)/);
  });

  it("puts a zero-width space in :// and in www., so no address in the files becomes a link or a reference on another repository", () => {
    // GitHub links a scheme followed by "://" wherever it stands; the address of an issue also leaves a "mentioned this" there
    expect(escapeMarkdown("see https://github.com/some-org/some-repo/issues/1")).toBe(`see https:${Z}//github.com/some-org/some-repo/issues/1`);
    expect(escapeMarkdown("http://a.example ftp://b.example HTTPS://C.EXAMPLE")).toBe(`http:${Z}//a.example ftp:${Z}//b.example HTTPS:${Z}//C.EXAMPLE`);
    // and "www." after a space, "(", "*", "_" or "~": every one is broken, whatever stands before it
    expect(escapeMarkdown("www.a.example (www.b.example) _www.c.example ~www.d.example WWW.E.EXAMPLE xwww.f.example")).toBe(
      `www${Z}.a.example (www${Z}.b.example) \\_www${Z}.c.example \\~www${Z}.d.example WWW${Z}.E.EXAMPLE xwww${Z}.f.example`,
    );
    // the bracket form is escaped as before, and what is left of it is no address either
    expect(escapeMarkdown("[x](https://evil.example)")).toBe(`\\[x\\](https:${Z}//evil.example)`);
    expect(escapeMarkdown("a :/ b :// c ://// www")).toBe(`a :/ b :${Z}// c :${Z}//// www`);
    const md = summarize(
      [
        {
          name: "a.json",
          content: file(
            "cart.spec.ts > regression https://github.com/vercel/next.js/issues/1 www.evil.example",
            1,
            [sig({ trigger: "request", diagnosis: "duplicate", op: "GET https://api.example/items", evidence: "(http://evil.example/login) and [x](https://evil.example) or www.evil.example/path", seeds: [1] })],
            { mode: "observe http://evil.example" },
          ),
        },
        { name: "b.json", content: file("quiet www.evil.example https://evil.example", 1, [], { fixture: { model: "skip", agent: "see https://evil.example/agent", chaosApplied: null, serviceWorker: false } }) },
      ],
      { title: "Races https://evil.example" },
    );
    expect(md).toContain(`## Races https:${Z}//evil.example\n`);
    expect(md).toContain(`### cart.spec.ts > regression https:${Z}//github.com/vercel/next.js/issues/1 www${Z}.evil.example\n`);
    expect(md).toContain(`  > (http:${Z}//evil.example/login) and \\[x\\](https:${Z}//evil.example) or www${Z}.evil.example/path\n`);
    expect(md).toContain(` · mode observe http:${Z}//evil.example\n`);
    expect(md).toContain(`(witnesses not recorded: see https:${Z}//evil.example/agent)`);
    // the operation is shown as code, as it was written: GitHub links nothing inside a code span
    expect(md).toContain("`GET https://api.example/items`");
    // nowhere else in the report: a scheme followed by "://", or "www."
    expect(md.replace(/`[^`\n]*`/g, "")).not.toMatch(/:\/\/|www\./i);
  });
});

describe("summarize: many files of one test (a reader that takes files from anyone)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("600 files of distinct seeds for one test and signature: the seeds are merged in work that grows with the seeds, not with their square", () => {
    const SEEDS = 64;
    const FILES = 600;
    const inputs: RacesFileInput[] = Array.from({ length: FILES }, (_, f) => ({
      name: `f${String(f).padStart(3, "0")}.json`,
      content: JSON.stringify(file("t.spec.ts > t", f * SEEDS, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /a", confidence: 0.5 + f / 2000, evidence: `file ${f}`, seeds: Array.from({ length: SEEDS }, (_, i) => f * SEEDS + i) })])),
    }));
    // every element put into any Set while the summary is built, through the constructor or add()
    let added = 0;
    class CountingSet<T> extends Set<T> {
      add(v: T): this {
        added++;
        return super.add(v);
      }
    }
    vi.stubGlobal("Set", CountingSet);
    const s = buildSummary([...inputs].reverse());
    vi.unstubAllGlobals();
    expect(s.files).toBe(FILES);
    expect(s.tests).toHaveLength(1);
    const [only] = s.tests[0]!.signatures;
    expect(s.tests[0]!.signatures).toHaveLength(1);
    // all 38,400 seeds, once each, in order; the evidence is the most confident file's
    expect(only!.seeds).toHaveLength(FILES * SEEDS);
    expect(only!.seeds.every((n, i) => n === i)).toBe(true);
    expect(s.tests[0]!.seeds).toHaveLength(FILES * SEEDS);
    expect(only).toMatchObject({ reproducible: true, evidence: `file ${FILES - 1}`, confidence: 0.5 + (FILES - 1) / 2000 });
    // A few sets see each seed once (the validator's, the test's, the signature's). Merging by building a new set
    // from everything so far for every file would add each seed once per later file: over 11 million times.
    expect(added).toBeGreaterThan(FILES * SEEDS);
    expect(added).toBeLessThan(FILES * SEEDS * 6);
  });

  it("the same seeds in many files are one list, and a signature that lists no seeds takes its file's", () => {
    const again = Array.from({ length: 50 }, (_, f) => ({ name: `g${f}.json`, content: file("t", 3, [sig({ trigger: "request", diagnosis: "stale", op: "GET /a", seeds: f % 2 ? [] : [9, 3, 9] })]) }));
    const s = buildSummary(again);
    expect(s.tests[0]!.signatures[0]!.seeds).toEqual([3, 9]);
    expect(s.tests[0]!.seeds).toEqual([3, 9]);
  });
});

describe("summarize: signatures the fixture left out of a file", () => {
  it("says under the test that its list is not complete, and nothing for files without `dropped`", () => {
    const one = (seed: number) => [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", seeds: [seed] })];
    const inputs = [
      { name: "a.json", content: file("t", 1, one(1), { dropped: 12 }) },
      { name: "b.json", content: file("t", 2, one(2)) },
      // every signature of this file was left out: the test is not one where nothing was flagged
      { name: "c.json", content: file("u", 1, [], { dropped: 3, model: { state: "loading" } }) },
    ];
    const s = buildSummary(inputs);
    expect(s.tests.map((t) => [t.test, t.dropped])).toEqual([
      ["t", { files: 1, signatures: 12 }],
      ["u", { files: 1, signatures: 3 }],
    ]);
    expect(s.tests[1].modelNotReady.files).toBe(0);
    const md = summarize(inputs);
    expect(md).toContain("Note: in 1 of 2 files for this test the fixture left out 12 signatures, the least confident first, to keep the file within the format's limits, so this list is not complete.\n");
    expect(md).toContain("- u (1 seed: 1; the fixture left out 3 signatures in 1 of 1 file)\n");
    expect(summarize(fixtureInputs())).not.toContain("left out");
    expect(buildSummary(fixtureInputs()).tests.every((t) => t.dropped.files === 0 && t.dropped.signatures === 0)).toBe(true);
  });
});

describe("summarize: maxChars keeps the report within one GitHub comment", () => {
  const long = (i: number) => `evidence ${i}: ${"word ".repeat(70).trim()}`;

  it("the default is 60000 characters; 0 turns the limit off", () => {
    expect(DEFAULT_MAX_CHARS).toBe(60000);
    const inputs: RacesFileInput[] = [];
    for (let i = 0; i < 300; i++) {
      const name = `t${String(i).padStart(3, "0")}`;
      inputs.push({
        name: `${name}.json`,
        content: file(name, 1, [
          sig({ trigger: "request", diagnosis: "duplicate", op: `POST /${name}`, confidence: 0.95, evidence: long(i), seeds: [1, 2] }),
          sig({ trigger: "delivery", diagnosis: "stale", op: `GET /${name}`, confidence: 0.91, evidence: long(i), seeds: [1] }),
          sig({ trigger: "failure", diagnosis: "failing", op: `GET /${name}/status`, confidence: 0.9, evidence: long(i), seeds: [2] }),
        ]),
      });
    }
    const full = summarize(inputs, { maxChars: 0 });
    expect(full.length).toBeGreaterThan(200000);
    expect(full).not.toContain("Shortened");

    const md = summarize(inputs);
    expect(md.length).toBeLessThanOrEqual(60000);
    // the counts still include everything
    expect(md).toContain("**900 signatures** in 300 tests, **300 reproducible**");
    expect(md).toContain("| Duplicate submits | 300 | 300 |");
    // one signature per shown test (the reproducible one), then whole tests left out from the end
    const shownTests = md.match(/^### t\d{3}$/gm) ?? [];
    expect(shownTests.length).toBeGreaterThan(10);
    expect(shownTests.length).toBeLessThan(300);
    expect(shownTests[0]).toBe("### t000");
    const hiddenTests = 300 - shownTests.length;
    expect(md).toContain(`_Shortened to fit 60000 characters: ${2 * shownTests.length} signatures of the tests below and ${hiddenTests} more tests with signatures not shown. The counts include everything; \`npx -p @genclass/playwright genclass-playwright-report --max-chars 0\` prints the whole report from the same files._\n`);
    expect(md).toContain(`_…and ${hiddenTests} more tests with signatures, not shown._`);
    expect((md.match(/^- \*\*Reproducible\*\*: /gm) ?? []).length).toBe(shownTests.length);
    expect(md).not.toContain("`delivery:stale`");
    expect(md.match(/_…and 2 more signatures in this test, not shown\._/g)?.length).toBe(shownTests.length);
  });

  it("within a test it keeps the most important signatures (reproducible, more seeds, higher confidence), still in report order", () => {
    const sigs = [
      sig({ trigger: "failure", diagnosis: "transient", op: "POST /a", confidence: 0.99, evidence: long(1), seeds: [1] }),
      sig({ trigger: "delivery", diagnosis: "stale", op: "GET /b", confidence: 0.6, evidence: long(2), seeds: [1] }),
      sig({ trigger: "request", diagnosis: "duplicate", op: "POST /c", confidence: 0.5, evidence: long(3), seeds: [1, 2] }),
      sig({ trigger: "failure", diagnosis: "failing", op: "GET /d", confidence: 0.7, evidence: long(4), seeds: [2] }),
      sig({ trigger: "delivery", diagnosis: "stale", op: "GET /e", confidence: 0.95, evidence: long(5), seeds: [2] }),
      sig({ trigger: "request", diagnosis: "duplicate", op: "POST /f", confidence: 0.8, evidence: long(6), seeds: [1] }),
    ];
    const md = summarize([{ name: "a.json", content: file("t", 1, sigs) }], { maxChars: 2700 });
    expect(md.length).toBeLessThanOrEqual(2700);
    const shown = (md.match(/^- .* · `([A-Z]+ \/[a-f])` · /gm) ?? []).map((l) => /`([A-Z]+ \/[a-f])`/.exec(l)?.[1]);
    expect(shown.length).toBeGreaterThanOrEqual(1);
    expect(shown.length).toBeLessThan(6);
    // by importance: POST /c (reproducible), then single-seed by confidence: POST /a .99, GET /e .95, POST /f .8, GET /d .7, GET /b .6
    const byImportance = ["POST /c", "POST /a", "GET /e", "POST /f", "GET /d", "GET /b"];
    const kept = byImportance.slice(0, shown.length);
    // report order: by group (duplicate, stale, failing, other), reproducible first, then seeds, confidence
    const reportOrder = ["POST /c", "POST /f", "GET /e", "GET /b", "GET /d", "POST /a"].filter((op) => kept.includes(op));
    expect(shown).toEqual(reportOrder);
    const hidden = 6 - shown.length;
    expect(md).toContain(`_…and ${hidden} more signature${hidden === 1 ? "" : "s"} in this test, not shown._`);
    expect(md).toContain(`_Shortened to fit 2700 characters: ${hidden} signature${hidden === 1 ? "" : "s"} of the tests below not shown.`);
    expect(md).toContain("**6 signatures** in 1 test, **1 reproducible**");
  });

  it("leaves out entries of the nothing-flagged list before any signature", () => {
    const inputs: RacesFileInput[] = [{ name: "a.json", content: file("flaky", 1, [sig({ trigger: "request", diagnosis: "duplicate", op: "POST /x", evidence: "the evidence line", seeds: [1, 2] })]) }];
    for (let i = 0; i < 2000; i++) inputs.push({ name: `q${i}.json`, content: file(`quiet test number ${String(i).padStart(4, "0")} of the suite`, 1, []) });
    const md = summarize(inputs);
    expect(md.length).toBeLessThanOrEqual(60000);
    expect(md).toContain("### flaky\n");
    expect(md).toContain("  > the evidence line\n");
    expect(md).toContain("<details><summary>2000 tests with nothing flagged</summary>");
    const listed = (md.match(/^- quiet test number \d{4} of the suite /gm) ?? []).length;
    expect(listed).toBeGreaterThan(100);
    expect(listed).toBeLessThan(2000);
    expect(md).toContain(`- …and ${2000 - listed} more\n`);
    expect(md).toContain(`_Shortened to fit 60000 characters: ${2000 - listed} list entries not shown.`);
    expect(md).not.toContain("more signature");
  });

  it("as a last resort cuts at a line, and values below 1000 count as 1000", () => {
    const md = summarize([{ name: "a.json", content: file("t", 1, []) }], { title: "x".repeat(3000), maxChars: 10 });
    expect(md).toBe(`${REPORT_MARKER}\n_…cut at 1000 characters._\n`);
  });

  it("a report that fits is not changed by the limit", () => {
    expect(summarize(fixtureInputs(), { sources: ["test-results/genclass"], maxChars: 1000 + FIXTURE_REPORT.length })).toBe(FIXTURE_REPORT);
    expect(summarize(fixtureInputs(), { sources: ["test-results/genclass"], maxChars: Infinity })).toBe(FIXTURE_REPORT);
  });
});

describe("summarize: nothing to report", () => {
  it("no files at all: says where it looked and what it reads", () => {
    expect(summarize([], { sources: ["test-results/genclass"] })).toBe(
      [
        REPORT_MARKER,
        "## GenClass race report",
        "",
        "No GenClass race files were found in `test-results/genclass`. This report reads the files the GenClass Playwright fixture writes (one per test, format `genclass-races/1`): is the fixture installed, and did the tests run?",
        "",
      ].join("\n"),
    );
  });

  it("files with nothing flagged", () => {
    expect(summarize([{ name: "a.json", content: file("t", 1, []) }, { name: "b.json", content: file("t", 2, []) }])).toBe(
      [REPORT_MARKER, "## GenClass race report", "", "**Nothing flagged** in 1 test · 2 files read", "", "<details><summary>1 test with nothing flagged</summary>", "", "- t (2 seeds: 1, 2)", "", "</details>", ""].join("\n"),
    );
  });

  it("only invalid files: lists each with why, and claims nothing else", () => {
    expect(
      summarize(
        [
          { name: "test-results/genclass/old.json", content: '{"format":"genclass-races/1","test":"t","seed":1,"signatures":["request|duplicate|POST /a"]}' },
          { name: "test-results/genclass/next.json", content: '{"schema":"genclass-races/2"}' },
          { name: "test-results/genclass/locked.json", content: null, error: "could not be read (EACCES)" },
        ],
        { sources: ["test-results/genclass"] },
      ),
    ).toBe(
      [
        REPORT_MARKER,
        "## GenClass race report",
        "",
        "**No race file could be read** · 0 files read in `test-results/genclass`, 3 skipped",
        "",
        "### Files skipped (3)",
        "",
        "- `test-results/genclass/locked.json`: `could not be read (EACCES)`",
        '- `test-results/genclass/next.json`: `schema: expected "genclass-races/1", got "genclass-races/2"`',
        '- `test-results/genclass/old.json`: `schema: missing, expected "genclass-races/1" (the file has "format": "genclass-races/1"; the field is named "schema")`',
        "",
      ].join("\n"),
    );
  });

  it("valid and invalid files together: the valid ones are reported, the others listed", () => {
    const md = summarize([...fixtureInputs(), { name: "test-results/genclass/zz.json", content: "{" }], { sources: ["test-results/genclass"] });
    expect(md).toContain("· 4 files read in `test-results/genclass`, 1 skipped\n");
    expect(md).toMatch(/### Files skipped \(1\)\n\n- `test-results\/genclass\/zz\.json`: `not valid JSON \(.+\)`\n/);
  });
});
