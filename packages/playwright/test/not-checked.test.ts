// A run GenClass could not check must not read as a clean one: how much of a file and of a test counts as checked
// (buildSummary), and what the report and the command's summary say about the rest, as exact text. Nothing here is
// about what GenClass found: a file that flagged something was checked, whatever else did not work in it. And the
// other way round: nothing counts against a test whose pages were all recorded, or that opened none.

import { describe, expect, it } from "vitest";
import { AGENT } from "../src/loads.js";
import { runSummary } from "../src/run.js";
import { buildSummary, checkedTests, noneChecked, notCheckedLines, pagelessTests, summarize, uncheckedTests } from "../src/summarize.js";
import type { GenClassRacesFile, RaceSignature, RacesFileInput } from "../src/types.js";
import { Z } from "./helpers.js";

const LOAD_WHY = "a Content-Security-Policy, a route of the test or a service worker kept /__genclass__/agent.js from it";
const LOAD_WHY_MD = LOAD_WHY.replace(/_/g, "\\_");
const NOT_STARTED = "GenClass did not start in the page";
const BLANK = "it starts on http and https pages, not on a blank page the test fills";
const NOT_LOADED = "the test ended before GenClass's recorder had loaded";
const HOOKS = "something else in one of the test's pages holds React's hooks, so GenClass cannot tell which response wrote React's state";
const HOOKS_DO = "if the app starts GenClass itself, update the @genclass/runtime these tests use";
const IFRAME = "every request chaos held came from an iframe, where GenClass does not record";

const ok = { model: "skip" as const, agent: null, chaosApplied: 2, serviceWorker: false, recorded: 1 };
const stale: RaceSignature = { sig: "witness|overwrote-newer|GET /api/search", trigger: "witness", diagnosis: "overwrote-newer", op: "GET /api/search", confidence: 1, evidence: "e", seeds: [] };
let n = 0;
/** A file as the fixture writes it; `fixture` is laid over a test with one page, recorded, whose requests chaos held. */
function file(test: string, seed: number, fixture: Partial<NonNullable<GenClassRacesFile["fixture"]>> = {}, extra: Partial<GenClassRacesFile> = {}): RacesFileInput {
  return { name: `${String(n++).padStart(3, "0")}.json`, content: { schema: "genclass-races/1", test, seed, signatures: [], mode: "observe", model: { state: "off" }, fixture: { ...ok, ...fixture }, ...extra } };
}
/** The recorder kept out of the only page, as Chromium says it: the port is another one in each run. */
const csp = (port: number) => ({ agent: `Failed to fetch dynamically imported module: http://127.0.0.1:${port}/__genclass__/agent.js`, recorded: 0 });
/** The test ended (or left its page) while the recorder was on its way. */
const early = { agent: AGENT.notLoaded, recorded: 0 };
/** No page of the test started GenClass. */
const never = { mode: undefined, model: null };
const none = { files: 0, tests: 0 };

describe("not checked: how much of a test was checked", () => {
  it("everything: a page recorded in full, whatever chaos did, and another site's page that was not", () => {
    const s = buildSummary([file("a", 1), file("a", 2, { recorded: 3 }), file("b", 1, { chaosApplied: null }), file("c", 1, { elsewhere: "https://docs.other.test" }), file("d", 1, { framed: 1 })]);
    expect(s.notChecked).toEqual({ none, part: none, noPage: none, reasons: [] });
    expect(s.tests.map((t) => t.coverage)).toEqual(["checked", "checked", "checked", "checked"]);
    expect([checkedTests(s), uncheckedTests(s), pagelessTests(s), notCheckedLines(s)]).toEqual([4, [], [], []]);
    expect(s.chaosIdle).toBe(false);
  });

  it("nothing: the recorder never ran in a page of the app; each file once, the most frequent reason first", () => {
    const s = buildSummary([
      file("blank page, but a request was held", 1, { agent: AGENT.notLoaded, recorded: 0 }, never),
      file("nonce", 1, csp(40001)),
      file("nonce", 2, csp(40002)),
      file("firefox", 1, { agent: "error loading dynamically imported module: http://127.0.0.1:3000/__genclass__/agent.js", recorded: 0 }),
      file("webkit", 1, { agent: "Importing a module script failed.", recorded: 0 }),
      file("quick", 1, early),
      file("off", 1, { agent: AGENT.switchedOff, recorded: 0 }),
      file("broken", 1, { agent: AGENT.notStarted, recorded: 0 }, never),
      file("threw", 1, { agent: `${AGENT.notStarted}: Unexpected token '<'`, recorded: 0 }, never),
      file("refused", 1, { agent: "not-dev-host", recorded: 0 }),
      file("fine", 1),
    ]);
    expect(s.notChecked).toEqual({
      none: { files: 10, tests: 9 },
      part: none,
      noPage: none,
      reasons: [
        { why: "GenClass's recorder could not load in the page", detail: LOAD_WHY, files: 4 },
        { why: "GenClass could not start in the page", files: 1 },
        { why: "GenClass could not start in the page", said: "Unexpected token '<'", files: 1 },
        { why: NOT_STARTED, detail: BLANK, files: 1 },
        { why: "GenClass is switched off in the page", detail: '?genclass=off in its address, or localStorage.genclass = "off"', files: 1 },
        { why: "GenClass's recorder could not run in the page", said: "not-dev-host", files: 1 },
        { why: NOT_LOADED, files: 1 },
      ],
    });
    const of = (name: string) => s.tests.find((t) => t.test === name)!;
    expect(of("nonce")).toMatchObject({ coverage: "none", files: 2, none: { files: 2, reasons: [{ why: "GenClass's recorder could not load in the page" }] }, part: { files: 0, reasons: [] } });
    // kept for whoever reads the summary: the same as plain text
    expect(of("nonce").unchecked).toEqual({ files: 2, reasons: [`GenClass's recorder could not load in the page (${LOAD_WHY})`] });
    expect(of("threw").unchecked.reasons).toEqual([`GenClass could not start in the page: "Unexpected token '<'"`]);
    expect(of("fine")).toMatchObject({ coverage: "checked", unchecked: { files: 0, reasons: [] } });
    expect([checkedTests(s), uncheckedTests(s), noneChecked(s)]).toEqual([1, ["9 tests not checked"], "No test could be checked"]);
  });

  it("a part: another page of the test was recorded, React's state was out of sight, or all of chaos's requests came from an iframe", () => {
    const s = buildSummary([
      file("a page of several", 1, { ...csp(1), recorded: 1 }),
      file("left early", 1, { ...early, recorded: 2 }),
      file("own copy", 1, { agent: AGENT.hooksHeld }),
      file("widget", 1, { framed: 2 }),
      file("off on one", 1, { agent: AGENT.switchedOff }),
      file("threw on one", 1, { agent: `${AGENT.notStarted}: boom` }),
      file("fine", 1),
    ]);
    expect(s.notChecked).toMatchObject({ none, part: { files: 6, tests: 6 }, noPage: none });
    expect(s.notChecked.reasons).toEqual([
      { why: "GenClass could not start in one of the test's pages", said: "boom", files: 1 },
      { why: "GenClass is switched off in one of the test's pages", detail: '?genclass=off in its address, or localStorage.genclass = "off"', files: 1 },
      { why: "GenClass's recorder could not load in one of the test's pages", detail: LOAD_WHY, files: 1 },
      { why: "GenClass's recorder had not loaded in one of the test's pages when the test left it", files: 1 },
      { why: IFRAME, files: 1 },
      { why: HOOKS, detail: HOOKS_DO, files: 1 },
    ]);
    expect([checkedTests(s), uncheckedTests(s), noneChecked(s)]).toEqual([1, ["6 tests not checked in full"], "No test could be checked in full"]);
  });

  it("no page: the test called an API, filled a blank page, opened a feed or turned JavaScript off; that is no failure to check", () => {
    const apiOnly = { agent: AGENT.notLoaded, recorded: 0, chaosApplied: 0 };
    const s = buildSummary([file("api", 1, apiOnly, never), file("api", 2, { ...apiOnly, chaosApplied: null }, never), file("fine", 1)]);
    expect(s.notChecked).toEqual({ none, part: none, noPage: { files: 2, tests: 1 }, reasons: [] });
    expect(s.tests.find((t) => t.test === "api")).toMatchObject({ coverage: "no-page", chaosIdle: 0, unchecked: { files: 0 }, none: { files: 0 }, part: { files: 0 } });
    expect([checkedTests(s), uncheckedTests(s), pagelessTests(s)]).toEqual([1, [], ["1 test opened no page GenClass could run on"]]);
    // chaos that held a request there says a page was open: then it is one that was not checked
    expect(buildSummary([file("api", 1, { ...apiOnly, chaosApplied: 1 }, never)]).notChecked).toMatchObject({ none: { files: 1, tests: 1 }, noPage: none });
  });

  it("a file that flagged something was checked, whatever its record says", () => {
    const s = buildSummary([file("a", 1, csp(1), { signatures: [stale] }), file("a", 2, csp(1))]);
    expect(s.notChecked).toMatchObject({ none: { files: 1, tests: 0 } });
    expect(s.tests[0].coverage).toBe("checked");
    // what the fixture left out of a file was flagged too
    expect(buildSummary([file("a", 1, csp(1), { dropped: 3 })])).toMatchObject({ notChecked: { none, part: none }, tests: [{ coverage: "checked" }] });
    // "expected" is no detection
    expect(buildSummary([file("a", 1, csp(1), { signatures: [{ ...stale, trigger: "delivery", diagnosis: "expected" }] })]).tests[0].coverage).toBe("none");
  });

  it("a test counts by the best of its files: one checked seed is a check, one in part is better than none", () => {
    const s = buildSummary([file("half", 1), file("half", 2, early), file("none", 1, early), file("none", 2, early), file("part", 1, early), file("part", 2, { agent: AGENT.hooksHeld }), file("page or not", 1, early), file("page or not", 2, { ...early, chaosApplied: 0 }, never)]);
    expect(s.notChecked).toMatchObject({ none: { files: 5, tests: 2 }, part: { files: 1, tests: 1 }, noPage: { files: 1, tests: 0 } });
    expect(Object.fromEntries(s.tests.map((t) => [t.test, t.coverage]))).toEqual({ half: "checked", none: "none", part: "part", "page or not": "none" });
  });

  it("the model, when it was asked for: not ready is a part, because the witnesses were recorded; off by choice is fine", () => {
    const load = { model: "load" as const };
    const s = buildSummary([
      file("a", 1, load, { model: { state: "loading" } }),
      file("b", 1, load, { model: { state: "ready" } }),
      // neither
      file("c", 1, { ...load, ...early }, { model: { state: "loading" } }),
      // the other way round: the model ran, the witnesses were not recorded
      file("d", 1, { ...load, ...csp(1) }, { model: { state: "ready" } }),
      file("e", 1),
    ]);
    expect(Object.fromEntries(s.tests.map((t) => [t.test, t.coverage]))).toEqual({ a: "part", b: "checked", c: "none", d: "part", e: "checked" });
    expect(s.notChecked.reasons).toEqual([
      { why: "the model was not ready", said: "loading", files: 2 },
      { why: "GenClass's recorder could not load in the page", detail: LOAD_WHY, files: 1 },
      { why: NOT_LOADED, files: 1 },
    ]);
    // a file with both counts once
    expect(s.tests.find((t) => t.test === "c")).toMatchObject({ none: { files: 1, reasons: [{ why: "the model was not ready" }, { why: NOT_LOADED }] }, modelNotReady: { files: 1, states: ["loading"] } });
  });

  it("files that are not the fixture's carry the model's state alone", () => {
    const other = (model: GenClassRacesFile["model"]): RacesFileInput => ({ name: "x.json", content: { schema: "genclass-races/1", test: "t", seed: 1, signatures: [], ...(model === undefined ? {} : { model }) } });
    expect(buildSummary([other({ state: "ready" })]).tests[0].coverage).toBe("checked");
    expect(buildSummary([other(undefined)]).tests[0].coverage).toBe("checked");
    expect(buildSummary([other(null)]).notChecked).toEqual({ none: { files: 1, tests: 1 }, part: none, noPage: none, reasons: [{ why: "the model was not ready", said: "not started", files: 1 }] });
  });

  it("files of an earlier version say how the test's last page was, and are read as that", () => {
    const old = (test: string, fixture: Record<string, unknown>, extra: Partial<GenClassRacesFile> = {}): RacesFileInput => {
      const { recorded: _, ...before } = ok;
      void _;
      return file(test, 1, { ...before, recorded: undefined, ...fixture }, extra);
    };
    const s = buildSummary([old("fine", {}), old("last page", { agent: csp(1).agent }), old("early", { agent: AGENT.notLoaded }), old("no page", { agent: AGENT.notLoaded, chaosApplied: 0 }, never), old("threw", { agent: "boom" }, never)]);
    expect(Object.fromEntries(s.tests.map((t) => [t.test, t.coverage]))).toEqual({ fine: "checked", "last page": "part", early: "part", "no page": "no-page", threw: "none" });
    expect(s.notChecked.reasons.map((r) => r.why)).toEqual(["GenClass's recorder could not load in the page the test ended on", "GenClass's recorder could not run in the page the test ended on", NOT_LOADED]);
    // there JavaScript turned off looked like a policy
    expect(s.notChecked.reasons[0].detail).toBe(`${LOAD_WHY}, or JavaScript is turned off there`);
  });

  it("a service worker in control does not make a page unchecked: the page's own requests are recorded all the same", () => {
    const s = buildSummary([file("pwa", 1, { serviceWorker: true }), file("pwa", 2, { serviceWorker: true, chaosApplied: 0 }), file("no chaos", 1, { serviceWorker: true, chaosApplied: null }), file("found", 1, { serviceWorker: true }, { signatures: [stale] })]);
    expect(s.notChecked).toMatchObject({ none, part: none });
    const of = (name: string) => s.tests.find((t) => t.test === name)!;
    expect(of("pwa")).toMatchObject({ serviceWorker: 2, chaosIdle: 1 });
    // it only takes requests away from chaos: nothing to say without chaos, or of a file that flagged something
    expect([of("no chaos").serviceWorker, of("found").serviceWorker]).toEqual([0, 0]);
  });

  it("chaosIdle: chaos was on in a file that was checked, and held nothing in any file", () => {
    const idle = { chaosApplied: 0 };
    expect(buildSummary([file("a", 1, idle), file("b", 1, idle)]).chaosIdle).toBe(true);
    expect(buildSummary([file("a", 1, idle), file("b", 1, { ...idle, ...csp(1) })]).chaosIdle).toBe(true);
    expect(buildSummary([file("a", 1, idle), file("b", 1)]).chaosIdle).toBe(false);
    // it did hold some, in a file that was not checked
    expect(buildSummary([file("a", 1, idle), file("b", 1, csp(1))]).chaosIdle).toBe(false);
    expect(buildSummary([file("a", 1, { chaosApplied: null })]).chaosIdle).toBe(false);
    // no file that was checked: what is said is that, and only that
    expect(buildSummary([file("a", 1, { ...idle, ...csp(1) }), file("b", 1, { ...idle, ...early }, never)]).chaosIdle).toBe(false);
  });
});

describe("not checked: the report", () => {
  it("nothing could be checked: it does not say 'Nothing flagged', and says why where it is seen", () => {
    expect(summarize([file("a", 1, csp(1)), file("a", 2, csp(2)), file("b", 1, early)], { sources: ["test-results/genclass"] })).toBe(
      [
        "<!-- genclass-report -->",
        "## GenClass race report",
        "",
        "**No test could be checked** · 2 tests not checked · 3 files read in `test-results/genclass` · mode observe",
        "",
        "Not checked: 3 of 3 files. That nothing was flagged in them says nothing about the app.",
        "",
        `- 2 files: GenClass's recorder could not load in the page (${LOAD_WHY_MD})`,
        "- 1 file: the test ended before GenClass's recorder had loaded",
        "",
        "<details><summary>2 tests not checked</summary>",
        "",
        "- a (2 seeds: 1, 2; not checked in 2 of 2 files (GenClass's recorder could not load in the page))",
        "- b (1 seed: 1; not checked in 1 of 1 file (the test ended before GenClass's recorder had loaded))",
        "",
        "</details>",
        "",
      ].join("\n"),
    );
  });

  it("some could not: 'Nothing flagged' counts only the tests that were checked, and each kind has a list of its own", () => {
    const md = summarize([file("checked", 1), file("half", 1), file("half", 2, early), file("not", 1, early), file("some", 1, { agent: AGENT.hooksHeld }), file("api", 1, { agent: AGENT.notLoaded, recorded: 0, chaosApplied: 0 }, never)]);
    expect(md).toContain("**Nothing flagged** in 2 tests · 1 test not checked · 1 test not checked in full · 1 test opened no page GenClass could run on · 6 files read · mode observe\n");
    expect(md).toContain("\nNot checked: 2 of 6 files. That nothing was flagged in them says nothing about the app. Not checked in full: 1 of 6 files. Nothing was flagged in it, but a part of the check did not run.\n");
    expect(md).toContain(`\n- 2 files: ${NOT_LOADED}\n- 1 file: ${HOOKS} (${HOOKS_DO.replace("@", `@${Z}`)})\n`);
    expect(md).toContain(`<details><summary>1 test not checked</summary>\n\n- not (1 seed: 1; not checked in 1 of 1 file (${NOT_LOADED}))\n\n</details>`);
    expect(md).toContain(`<details><summary>1 test not checked in full</summary>\n\n- some (1 seed: 1; not checked in full in 1 of 1 file (${HOOKS}))\n\n</details>`);
    expect(md).toContain("<details><summary>1 test opened no page GenClass could run on</summary>\n\n- api (1 seed: 1)\n\n</details>");
    expect(md).toContain(`<details><summary>2 tests with nothing flagged</summary>\n\n- checked (1 seed: 1)\n- half (2 seeds: 1, 2; not checked in 1 of 2 files (${NOT_LOADED}))\n\n</details>`);
    // in that order: what was not checked before what was
    const at = ["1 test not checked<", "1 test not checked in full<", "1 test opened no page GenClass could run on<", "2 tests with nothing flagged<"].map((x) => md.indexOf(x));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(Math.min(...at)).toBeGreaterThan(0);
  });

  it("every test was checked in at least one seed: the first line is what it was, and the note says which files were not", () => {
    const md = summarize([file("half", 1), file("half", 2, early)]);
    expect(md).toContain("**Nothing flagged** in 1 test · 2 files read · mode observe\n\nNot checked: 1 of 2 files. That nothing was flagged in it says nothing about the app.\n\n- 1 file: the test ended before ");
    expect(md).not.toContain("not checked</summary>");
    // the run's only reason is said once, above, and not again for each test
    expect(md).toContain("- half (2 seeds: 1, 2; not checked in 1 of 2 files)\n");
  });

  it("with findings: they stay first, and the tests that could not be checked are counted next to them", () => {
    const md = summarize([file("found", 1, {}, { signatures: [stale] }), file("found", 2, csp(1)), file("not", 1, early)]);
    expect(md).toContain("**1 signature** in 1 test, **0 reproducible** (flagged in 2 or more seeds of the same test) · 1 test not checked · 3 files read · mode observe\n");
    expect(md).toContain("\nNot checked: 2 of 3 files. ");
    expect(md).toContain(`Note: in 1 of 2 files for this test nothing was flagged and the fixture could not check the page (GenClass's recorder could not load in the page (${LOAD_WHY_MD})), so those runs may not have been checked.\n`);
    expect(md.indexOf("### found")).toBeLessThan(md.indexOf("<details><summary>1 test not checked</summary>"));
  });

  it("nothing was checked in full: said in the first line; with only tests that opened no page there is nothing to excuse", () => {
    expect(summarize([file("a", 1, { model: "load" }, { model: { state: "loading" } })])).toContain("**No test could be checked in full** · 1 test not checked in full · 1 file read");
    const md = summarize([file("api", 1, { agent: AGENT.notLoaded, recorded: 0, chaosApplied: 0 }, never)]);
    expect(md).toContain("**No test could be checked** · 1 test opened no page GenClass could run on · 1 file read\n\n<details>");
    expect(md).not.toContain("Not checked");
  });

  it("three reasons at most, then how many more; one more is listed, because the line would not be shorter", () => {
    const with_ = (names: string): string => summarize([...names].map((x) => file(x, 1, { agent: `reason ${x}`, recorded: 0 })));
    expect(with_("abcde")).toContain("- 1 file: GenClass's recorder could not run in the page: `reason c`\n- and 2 more reasons\n");
    expect(with_("abcd")).toContain("- 1 file: GenClass's recorder could not run in the page: `reason d`\n\n");
  });

  it("what a page or a browser said is a quote: inline code, on one line, cut at 300 characters, and no markup of the report's", () => {
    const said = "a `tick` **bold** <img src=x>\n\n## heading\u001b[31m [link](https://evil.example) @team #1";
    const quoted = "``a `tick` **bold** <img src=x> ## heading [31m [link](https://evil.example) @team #1``";
    const md = summarize([file("a", 1, { agent: said, recorded: 0 }), file("b", 1, { model: "load", agent: "x".repeat(600), recorded: 0 }, { model: { state: "`ready`" } })]);
    expect(md).toContain(`- 1 file: GenClass's recorder could not run in the page: ${quoted}\n`);
    expect(md).toContain(`- 1 file: GenClass's recorder could not run in the page: \`${"x".repeat(299)}…\`\n`);
    expect(md).toContain("- 1 file: the model was not ready: `` `ready` ``\n");
    expect(md).not.toContain("x".repeat(300));
    expect(md.split("\n").filter((l) => l.startsWith("## "))).toEqual(["## GenClass race report"]);
    // the same as plain text, in quotes
    expect(notCheckedLines(buildSummary([file("a", 1, { agent: said, recorded: 0 })]))).toEqual([`1 file: GenClass's recorder could not run in the page: "${quoted.slice(2, -2)}"`]);
  });

  it("chaos that held nothing at all is said once, above; a service worker, an iframe and other sites are named per test", () => {
    const md = summarize([
      file("a", 1, { chaosApplied: 0, serviceWorker: true }),
      file("b", 1, { chaosApplied: 0, elsewhere: "https://docs.other.test" }),
      file("c", 1, { chaosApplied: 0, elsewhere: "https://1.test" }),
      ...["https://2.test", "https://3.test", "https://4.test`x`"].map((elsewhere, i) => file("c", 2 + i, { chaosApplied: 0, elsewhere })),
    ]);
    expect(md).toContain("\n\nChaos was on but held no request in any file: nothing matched its filter, or a route of the test or a service worker answered first. So no answer was delayed, and no slow-network order was tried.\n\n");
    expect(md).toContain("- a (1 seed: 1; a service worker controlled the page in 1 of 1 file; chaos held no request in 1 of 1 file)\n");
    expect(md).toContain("- b (1 seed: 1; chaos held no request in 1 of 1 file; a page of another site not recorded: `https://docs.other.test`)\n");
    expect(md).toContain("- c (4 seeds: 1, 2, 3, 4; chaos held no request in 4 of 4 files; pages of other sites not recorded: `https://1.test`, `https://2.test`, `https://3.test` and 1 more)\n");
    const framed = summarize([file("a", 1, { framed: 1 }), file("a", 2)]);
    expect(framed).toContain("**Nothing flagged** in 1 test · 2 files read");
    expect(framed).toContain("- a (2 seeds: 1, 2; an iframe, where GenClass does not record, sent some of the requests chaos held in 1 of 2 files)\n");
    expect(framed).not.toContain("Chaos");
    expect(summarize([file("a", 1)])).not.toContain("Chaos");
  });

  it("maxChars: entries of every list of tests are left out alike, and counted", () => {
    const many = (what: string, fixture: Partial<NonNullable<GenClassRacesFile["fixture"]>>, extra: Partial<GenClassRacesFile> = {}): RacesFileInput[] => Array.from({ length: 300 }, (_, i) => file(`tests/some/long/path/${what}-${i}.spec.ts > a test`, 1, fixture, extra));
    const md = summarize(many("not", early), { maxChars: 5000 });
    expect(md.length).toBeLessThanOrEqual(5000);
    expect(md).toContain("**No test could be checked**");
    expect(md).toMatch(/_Shortened to fit 5000 characters: \d+ list entries not shown\./);
    expect(md).toMatch(/- …and \d+ more\n\n<\/details>/);
    // all four lists are cut, and the count is of all of them
    const all = summarize([...many("not", early), ...many("part", { agent: AGENT.hooksHeld }), ...many("api", { agent: AGENT.notLoaded, recorded: 0, chaosApplied: 0 }, never), ...many("quiet", {})], { maxChars: 6000 });
    expect(all.length).toBeLessThanOrEqual(6000);
    const shown = all.split("\n").filter((l) => l.startsWith("- tests/")).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown % 4).toBe(0);
    expect(Number(/: (\d+) list entries not shown/.exec(all)![1])).toBe(1200 - shown);
  });
});

describe("not checked: what the command prints", () => {
  const report = "node report.mjs races --out -";
  const print = (inputs: RacesFileInput[]): string => runSummary({ inputs, dir: "races", notes: [], report });

  it("nothing could be checked: the first line says so, not '0 signatures'", () => {
    expect(print([file("a", 1, csp(1)), file("a", 2, csp(2)), file("b", 1, early)])).toBe(
      ["GenClass: 3 race files in races (2 tests), but no test could be checked:", `  - 2 files: GenClass's recorder could not load in the page (${LOAD_WHY})`, `  - 1 file: ${NOT_LOADED}`, `  The report: ${report}`, ""].join("\n"),
    );
    expect(print([file("a", 1, { model: "load" }, { model: { state: "loading" } })])).toContain('GenClass: 1 race file in races (1 test), but no test could be checked in full:\n  - 1 file: the model was not ready: "loading"\n');
    expect(print([file("api", 1, { agent: AGENT.notLoaded, recorded: 0, chaosApplied: 0 }, never)])).toBe(["GenClass: 1 race file in races (1 test), but no test could be checked:", "  - 1 test opened no page GenClass could run on", `  The report: ${report}`, ""].join("\n"));
  });

  it("some could not: the first line is what it was, and the next say how many and why", () => {
    const api = file("api", 1, { agent: AGENT.notLoaded, recorded: 0, chaosApplied: 0 }, never);
    expect(print([file("a", 1), file("a", 2, early), file("b", 1, csp(1)), file("c", 1, { agent: AGENT.hooksHeld }), api])).toBe(
      [
        "GenClass: 5 race files in races (4 tests): 0 signatures in 0 tests, 0 reproducible (flagged in 2 or more seeds of the same test).",
        "  Not checked: 2 of 5 files (1 test in every seed)",
        "  Not checked in full: 1 of 5 files (1 test in every seed)",
        `    - 1 file: GenClass's recorder could not load in the page (${LOAD_WHY})`,
        `    - 1 file: ${HOOKS} (${HOOKS_DO})`,
        `    - 1 file: ${NOT_LOADED}`,
        "  1 test opened no page GenClass could run on",
        `  The report: ${report}`,
        "",
      ].join("\n"),
    );
    expect(print([file("a", 1), file("a", 2, early)])).toContain("\n  Not checked: 1 of 2 files\n    - ");
    expect(print([file("a", 1), file("b", 1, early), file("c", 1, early)])).toContain("\n  Not checked: 2 of 3 files (2 tests in every seed)\n");
    // what was found is said before what was not checked
    const found = print([file("a", 1, {}, { signatures: [stale] }), file("b", 1, early)]);
    expect(found.indexOf("witness:overwrote-newer")).toBeLessThan(found.indexOf("Not checked: 1 of 2 files"));
  });

  it("chaos that held nothing at all", () => {
    expect(print([file("a", 1, { chaosApplied: 0 })])).toContain("\n  Chaos was on but held no request: nothing matched its filter (GENCLASS_CHAOS_MATCH), or a route of the tests or a service worker answered first.\n");
    expect(print([file("a", 1)])).not.toContain("Chaos");
  });
});
