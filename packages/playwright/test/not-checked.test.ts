// A run GenClass could not check must not read as a clean one: what counts as not checked (buildSummary), and what the
// report and the command's summary say about it, as exact text. Nothing here is about what GenClass found: a file that
// flagged something was checked, whatever else did not work in it.

import { describe, expect, it } from "vitest";
import { runSummary } from "../src/run.js";
import { buildSummary, summarize } from "../src/summarize.js";
import type { GenClassRacesFile, RaceSignature, RacesFileInput } from "../src/types.js";

const NOT_STARTED = "GenClass did not start in the page (it starts on http and https pages only)";
const NOT_LET_IN = "witnesses not recorded: GenClass's recorder could not load in the page (a Content-Security-Policy, a route of the test or a service worker kept /__genclass__/agent.js from it)";
const GONE = "witnesses not recorded: the page was gone before GenClass's recorder had loaded";
const HOOKS = "something else on the page holds React's hooks, so this runtime cannot tell which response wrote React's state (if the app starts GenClass itself, update the @genclass/runtime these tests use)";

const ok = { model: "skip" as const, agent: null, chaosApplied: 2, serviceWorker: false };
const stale: RaceSignature = { sig: "witness|overwrote-newer|GET /api/search", trigger: "witness", diagnosis: "overwrote-newer", op: "GET /api/search", confidence: 1, evidence: "e", seeds: [] };
let n = 0;
/** A file as the fixture writes it; `fixture` is laid over a page that was checked. */
function file(test: string, seed: number, fixture: Partial<NonNullable<GenClassRacesFile["fixture"]>> = {}, extra: Partial<GenClassRacesFile> = {}): RacesFileInput {
  return { name: `${String(n++).padStart(3, "0")}.json`, content: { schema: "genclass-races/1", test, seed, signatures: [], mode: "observe", model: { state: "off" }, fixture: { ...ok, ...fixture }, ...extra } };
}
const csp = (port: number) => ({ agent: `Failed to fetch dynamically imported module: http://127.0.0.1:${port}/__genclass__/agent.js` });
const never = { mode: undefined, model: null };

describe("not checked: which files, and why", () => {
  it("a clean run has none, and its totals are what they were", () => {
    const s = buildSummary([file("a", 1), file("a", 2), file("b", 1, { chaosApplied: null })]);
    expect(s.notChecked).toEqual({ files: 0, tests: 0, partly: 0, reasons: [] });
    expect(s.chaosIdle).toBe(false);
    expect(s.tests.map((t) => t.notChecked)).toEqual([0, 0]);
  });

  it("GenClass never started, could not load, was gone too early, or cannot see React's state: each file once, the most frequent reason first", () => {
    const s = buildSummary([
      file("set content", 1, { agent: "not-loaded" }, never),
      file("nonce", 1, csp(40001)),
      file("nonce", 2, csp(40002)),
      file("firefox", 1, { agent: "error loading dynamically imported module: http://127.0.0.1:3000/__genclass__/agent.js" }),
      file("webkit", 1, { agent: "Importing a module script failed." }),
      file("popup", 1, { agent: "not-loaded" }),
      file("own copy", 1, { agent: HOOKS }),
      file("other", 1, { agent: "no-connectAgent" }),
      file("fine", 1),
    ]);
    expect(s.notChecked).toEqual({
      files: 8,
      tests: 7,
      // double submits are still recorded where only React's state is out of sight
      partly: 1,
      reasons: [
        { why: NOT_LET_IN, files: 4 },
        { why: NOT_STARTED, files: 1 },
        { why: "witnesses not recorded: no-connectAgent", files: 1 },
        { why: `witnesses not recorded: ${HOOKS}`, files: 1 },
        { why: GONE, files: 1 },
      ],
    });
    const of = (name: string) => s.tests.find((t) => t.test === name)!;
    expect(of("set content")).toMatchObject({ notChecked: 1, unchecked: { files: 1, reasons: [NOT_STARTED] }, modelNotReady: { files: 0, states: [] } });
    expect(of("nonce")).toMatchObject({ files: 2, notChecked: 2, unchecked: { files: 2, reasons: [NOT_LET_IN] } });
    expect(of("fine").notChecked).toBe(0);
  });

  it("a file that flagged something was checked, whatever its record says", () => {
    const s = buildSummary([file("a", 1, csp(1), { signatures: [stale] }), file("a", 2, csp(1))]);
    expect(s.notChecked).toMatchObject({ files: 1, tests: 0 });
    // what the fixture left out of a file was flagged too
    expect(buildSummary([file("a", 1, csp(1), { dropped: 3 })]).notChecked).toMatchObject({ files: 0, tests: 0 });
  });

  it("a test counts as not checked when none of its files was: one checked seed is a check", () => {
    const s = buildSummary([file("half", 1), file("half", 2, { agent: "not-loaded" }), file("none", 1, { agent: "not-loaded" }), file("none", 2, { agent: "not-loaded" })]);
    expect(s.notChecked).toMatchObject({ files: 3, tests: 1 });
  });

  it("the model, when it was asked for: not ready is not checked in full, because the witnesses were recorded; off by choice is fine", () => {
    const s = buildSummary([
      file("a", 1, { model: "load" }, { model: { state: "loading" } }),
      file("b", 1, { model: "load" }, { model: { state: "ready" } }),
      file("c", 1, { model: "load", agent: "not-loaded" }, { model: { state: "loading" } }),
      // the other way round: the model ran, the witnesses were not recorded
      file("d", 1, { model: "load", ...csp(1) }, { model: { state: "ready" } }),
      file("e", 1),
    ]);
    expect(s.notChecked).toEqual({ files: 3, tests: 3, partly: 2, reasons: [{ why: "the model was not ready (loading)", files: 2 }, { why: NOT_LET_IN, files: 1 }, { why: GONE, files: 1 }] });
    // files that are not the fixture's carry the model's state alone
    const other = (model: GenClassRacesFile["model"]): RacesFileInput => ({ name: "x.json", content: { schema: "genclass-races/1", test: "t", seed: 1, signatures: [], ...(model === undefined ? {} : { model }) } });
    expect(buildSummary([other({ state: "ready" })]).notChecked.files).toBe(0);
    expect(buildSummary([other(undefined)]).notChecked.files).toBe(0);
    expect(buildSummary([other(null)]).notChecked).toEqual({ files: 1, tests: 1, partly: 0, reasons: [{ why: "the model was not ready (not started)", files: 1 }] });
  });

  it("a service worker in control does not make a page unchecked: the page's own requests are recorded all the same", () => {
    const s = buildSummary([file("pwa", 1, { serviceWorker: true }), file("pwa", 2, { serviceWorker: true, chaosApplied: 0 }), file("no chaos", 1, { serviceWorker: true, chaosApplied: null })]);
    expect(s.notChecked.files).toBe(0);
    expect(s.tests.find((t) => t.test === "pwa")).toMatchObject({ serviceWorker: 2, chaosIdle: 1 });
    // it only takes requests away from chaos: without chaos there is nothing to say
    expect(s.tests.find((t) => t.test === "no chaos")!.serviceWorker).toBe(0);
  });

  it("chaosIdle: chaos was on and held nothing in any file that was checked", () => {
    expect(buildSummary([file("a", 1, { chaosApplied: 0 }), file("b", 1, { chaosApplied: 0 })]).chaosIdle).toBe(true);
    expect(buildSummary([file("a", 1, { chaosApplied: 0 }), file("b", 1, { chaosApplied: 1 })]).chaosIdle).toBe(false);
    expect(buildSummary([file("a", 1, { chaosApplied: null })]).chaosIdle).toBe(false);
    expect(buildSummary([file("a", 1, { chaosApplied: 0, agent: "not-loaded" }, never)]).chaosIdle).toBe(false);
  });
});

describe("not checked: the report", () => {
  it("nothing could be checked: it does not say 'Nothing flagged', and says why where it is seen", () => {
    expect(summarize([file("a", 1, csp(1)), file("a", 2, csp(2)), file("b", 1, { agent: "not-loaded" }, never)], { sources: ["test-results/genclass"] })).toBe(
      [
        "<!-- genclass-report -->",
        "## GenClass race report",
        "",
        "**No test could be checked** · 3 files read in `test-results/genclass` · mode observe",
        "",
        "Not checked: 3 of 3 files. That nothing was flagged in them says nothing about the app.",
        "",
        "- 2 files: witnesses not recorded: GenClass's recorder could not load in the page (a Content-Security-Policy, a route of the test or a service worker kept /\\_\\_genclass\\_\\_/agent.js from it)",
        "- 1 file: GenClass did not start in the page (it starts on http and https pages only)",
        "",
        "<details><summary>2 tests not checked</summary>",
        "",
        "- a (2 seeds: 1, 2; not checked in 2 of 2 files (witnesses not recorded: GenClass's recorder could not load in the page (a Content-Security-Policy, a route of the test or a service worker kept /\\_\\_genclass\\_\\_/agent.js from it)))",
        "- b (1 seed: 1; not checked in 1 of 1 file (GenClass did not start in the page (it starts on http and https pages only)))",
        "",
        "</details>",
        "",
      ].join("\n"),
    );
  });

  it("some could not: 'Nothing flagged' counts only the tests that were checked, and the others have a list of their own", () => {
    const md = summarize([file("checked", 1), file("half", 1), file("half", 2, { agent: "not-loaded" }), file("none", 1, { agent: "not-loaded" }, never)]);
    expect(md).toContain("**Nothing flagged** in 2 tests, 1 not checked · 4 files read · mode observe\n");
    expect(md).toContain("\nNot checked: 2 of 4 files. That nothing was flagged in them says nothing about the app.\n");
    expect(md).toContain("<details><summary>1 test not checked</summary>\n\n- none (1 seed: 1; not checked in 1 of 1 file (");
    expect(md).toContain(`<details><summary>2 tests with nothing flagged</summary>\n\n- checked (1 seed: 1)\n- half (2 seeds: 1, 2; not checked in 1 of 2 files (${GONE}))\n\n</details>`);
  });

  it("every test was checked in at least one seed: the first line is what it was, and the note says which files were not", () => {
    const md = summarize([file("half", 1), file("half", 2, { agent: "not-loaded" })]);
    expect(md).toContain("**Nothing flagged** in 1 test · 2 files read · mode observe\n\nNot checked: 1 of 2 files. That nothing was flagged in it says nothing about the app.\n\n- 1 file: witnesses not recorded: ");
    expect(md).not.toContain("tests not checked</summary>");
  });

  it("with findings: they stay first, and the tests that could not be checked are counted next to them", () => {
    const md = summarize([file("found", 1, {}, { signatures: [stale] }), file("none", 1, { agent: "not-loaded" })]);
    expect(md).toContain("**1 signature** in 1 test, **0 reproducible** (flagged in 2 or more seeds of the same test) · 1 test not checked · 2 files read · mode observe\n");
    expect(md).toContain("\nNot checked: 1 of 2 files. ");
    expect(md.indexOf("### found")).toBeLessThan(md.indexOf("<details><summary>1 test not checked</summary>"));
  });

  it("'in full' where something else did work there", () => {
    const md = summarize([file("a", 1, { model: "load" }, { model: { state: "loading" } })]);
    expect(md).toContain("**No test could be checked in full** · 1 file read");
    expect(md).toContain("\nNot checked in full: 1 of 1 file. ");
    expect(md).toContain("<details><summary>1 test not checked in full</summary>");
  });

  it("three reasons at most, then how many more", () => {
    const md = summarize(["a", "b", "c", "d", "e"].map((x) => file(x, 1, { agent: `reason ${x}` })));
    expect(md).toContain("- 1 file: witnesses not recorded: reason c\n- and 2 more reasons\n");
    expect(summarize(["a", "b", "c", "d"].map((x) => file(x, 1, { agent: `reason ${x}` })))).toContain("- 1 file: witnesses not recorded: reason d\n\n");
  });

  it("chaos that held nothing at all is said once, above; a service worker is named per test", () => {
    const md = summarize([file("a", 1, { chaosApplied: 0, serviceWorker: true }), file("b", 1, { chaosApplied: 0 })]);
    expect(md).toContain("\n\nChaos was on but held no request in any file: nothing matched its filter, or a route of the test or a service worker answered first. Every test ran in the order its responses came.\n\n");
    expect(md).toContain("- a (1 seed: 1; a service worker controlled the page in 1 of 1 file; chaos held no request in 1 of 1 file)\n");
    expect(summarize([file("a", 1)])).not.toContain("Chaos");
  });

  it("maxChars: entries of the list of tests that could not be checked are left out like the others, and counted", () => {
    const many = Array.from({ length: 300 }, (_, i) => file(`tests/some/long/path/number-${i}.spec.ts > a test`, 1, { agent: "not-loaded" }));
    const md = summarize(many, { maxChars: 5000 });
    expect(md.length).toBeLessThanOrEqual(5000);
    expect(md).toContain("**No test could be checked**");
    expect(md).toMatch(/_Shortened to fit 5000 characters: \d+ list entries not shown\./);
    expect(md).toMatch(/- …and \d+ more\n\n<\/details>/);
    // both lists are cut, and the count is of both
    const both = summarize([...many, ...Array.from({ length: 300 }, (_, i) => file(`tests/some/long/path/quiet-${i}.spec.ts > a test`, 1))], { maxChars: 5000 });
    expect(both.length).toBeLessThanOrEqual(5000);
    const shown = both.split("\n").filter((l) => l.startsWith("- tests/")).length;
    expect(Number(/: (\d+) list entries not shown/.exec(both)![1])).toBe(600 - shown);
  });
});

describe("not checked: what the command prints", () => {
  const report = "node report.mjs races --out -";
  const print = (inputs: RacesFileInput[]): string => runSummary({ inputs, dir: "races", notes: [], report });

  it("nothing could be checked: the first line says so, not '0 signatures'", () => {
    expect(print([file("a", 1, csp(1)), file("a", 2, csp(2)), file("b", 1, { agent: "not-loaded" }, never)])).toBe(
      ["GenClass: 3 race files in races (2 tests), but no test could be checked:", `  - 2 files: ${NOT_LET_IN}`, `  - 1 file: ${NOT_STARTED}`, `  The report: ${report}`, ""].join("\n"),
    );
    expect(print([file("a", 1, { model: "load" }, { model: { state: "loading" } })])).toContain("GenClass: 1 race file in races (1 test), but no test could be checked in full:\n  - 1 file: the model was not ready (loading)\n");
  });

  it("some could not: the first line is what it was, and one more says how many and why", () => {
    expect(print([file("a", 1), file("a", 2, { agent: "not-loaded" }), file("b", 1, { agent: "not-loaded" }, never)])).toBe(
      [
        "GenClass: 3 race files in races (2 tests): 0 signatures in 0 tests, 0 reproducible (flagged in 2 or more seeds of the same test).",
        "  Not checked: 2 of 3 files, 1 test in none of its seeds:",
        `    - 1 file: ${NOT_STARTED}`,
        `    - 1 file: ${GONE}`,
        `  The report: ${report}`,
        "",
      ].join("\n"),
    );
    expect(print([file("a", 1), file("a", 2, { agent: "not-loaded" })])).toContain("\n  Not checked: 1 of 2 files:\n");
    expect(print([file("a", 1), file("b", 1, { agent: "not-loaded" }), file("c", 1, { agent: "not-loaded" })])).toContain("\n  Not checked: 2 of 3 files, 2 tests in none of their seeds:\n");
  });

  it("chaos that held nothing at all", () => {
    expect(print([file("a", 1, { chaosApplied: 0 })])).toContain("\n  Chaos was on but held no request: nothing matched its filter (GENCLASS_CHAOS_MATCH), or a route of the tests or a service worker answered first.\n");
    expect(print([file("a", 1)])).not.toContain("Chaos");
  });
});
