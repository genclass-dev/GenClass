// `@genclass/playwright/summarize`: "genclass-races/1" files -> one markdown report. Pure: no I/O, no clock, no
// randomness, so the same files always give the same bytes (the input order does not matter either), which is what
// lets a CI job post it as a sticky pull-request comment and a unit test assert it exactly.
//
// What the report says, and what it does not:
//   - per test, one line per signature ("trigger|diagnosis|op"), grouped as duplicate submits, stale responses,
//     failing endpoints and other detections, with the evidence line the runtime printed and the model's
//     confidence. The grouping is by the model's diagnosis label only; nothing here looks at facts or decides what
//     is a bug.
//   - signatures whose trigger is "witness" (the fixture's happens-before facts, computed by the runtime without the
//     model: overwrote-newer, identical-in-flight) get a group of their own, shown only when there are any, with no
//     confidence (a fact happened or not) and a footer sentence that says what they are. They are never counted as
//     duplicate submits or stale responses: whether one is a bug is for the reader.
//   - a signature flagged in at least `minSeeds` seeds of the same test (default 2, the fixture's 2-seed rule) is
//     marked reproducible; one seen in fewer may depend on that seed's timing.
//   - totals per group.
//   - a note under a test whose files say the fixture left signatures out to stay within the format's limits
//     (`dropped`): that test's list is not complete.
//   - what GenClass could not check, before anything reads as clean (Coverage): a file that flagged nothing in a page
//     where it did not start, or could not record all it records, is no result. "Nothing flagged" counts only tests
//     with a file that was checked, the others have lists of their own, and the lines under the first one say how many
//     files and why. Under a test with signatures a note says it: its list may not be complete. A test that opened no
//     page GenClass could run on is counted apart from both: nothing went wrong there, and nothing was checked. What a
//     page or a browser said is quoted, never put as this report's own words.
//   - nothing about interventions or false interventions: the files do not carry what an action did to the app, so
//     the report makes no claim either way.
//
// Made to be posted as a GitHub comment: text from the files (test names, evidence lines) is escaped so it cannot
// turn into markup, and "#123", "GH-123" and "@name" get a zero-width space so GitHub neither links the runtime's
// request ids to the repository's issues nor mentions anyone. "://" and "www." get one too: GitHub links a bare
// address wherever it stands, and the address of an issue or pull request in another repository also leaves a
// "mentioned this" entry there. The whole report is kept under `maxChars` (default 60000; GitHub rejects comment
// bodies over 65,536 characters) by leaving out the least important lines, with a note.

import { AGENT } from "./loads.js";
import { parseRaces, validateRaces } from "./schema.js";
import type { GenClassRacesFile, RacesFileInput, RacesFixtureInfo, RacesParseResult } from "./types.js";

/** The report groups, in report order. "witness" holds the fixture's model-less facts (trigger "witness"). */
export type RaceCategory = "duplicate" | "stale" | "failing" | "other" | "witness";

export const CATEGORIES: readonly RaceCategory[] = ["duplicate", "stale", "failing", "other", "witness"];

export const CATEGORY_TITLES: Readonly<Record<RaceCategory, string>> = {
  duplicate: "Duplicate submits",
  stale: "Stale responses",
  failing: "Failing endpoints",
  other: "Other detections",
  witness: "Witnesses (facts measured without the model)",
};

/** The trigger the fixture gives a witness signature. */
export const WITNESS_TRIGGER = "witness";

/** The default number of seeds a signature must be seen in to count as reproducible. */
export const DEFAULT_MIN_SEEDS = 2;
/** The marker the report starts with, so a CI step can find and update its own comment. */
export const REPORT_MARKER = "<!-- genclass-report -->";
/** The default report size limit, in characters (JavaScript string length): under GitHub's 65,536 per comment. */
export const DEFAULT_MAX_CHARS = 60000;
/** The smallest size limit: lower `maxChars` values count as this. */
export const MIN_MAX_CHARS = 1000;
/** How many reasons for files that could not be checked are listed, for each kind; the rest are counted. */
export const MAX_REASONS = 3;
/** The most of what a page or a browser said that a reason quotes, in characters. */
const MAX_SAID = 300;

/**
 * The group of a diagnosis label: "duplicate", "stale" and "failing" have their own; everything else (transient,
 * inconsistent, conflict, overload, slow, unusual, a plugin's own labels) is "other". "expected" is not a detection
 * and is left out of the report. With the trigger given, a witness (trigger "witness") is "witness" whatever its
 * label says.
 */
export function categoryOf(diagnosis: string, trigger?: string): RaceCategory {
  if (trigger === WITNESS_TRIGGER) return "witness";
  return diagnosis === "duplicate" || diagnosis === "stale" || diagnosis === "failing" ? diagnosis : "other";
}

export interface SummarizeOptions {
  /** Seeds a signature must be seen in to be marked reproducible. Default 2; values below 1 count as 1. */
  minSeeds?: number;
  /** The report's heading. Default "GenClass race report". */
  title?: string;
  /** Where the files were looked for (shown in the report, e.g. ["test-results/genclass"]). */
  sources?: string[];
  /** Evidence lines longer than this are cut (with "…"). Default 400. */
  maxEvidenceChars?: number;
  /**
   * The report is kept to at most this many characters (JavaScript string length), so that it fits in one GitHub
   * comment. Default 60000 (`DEFAULT_MAX_CHARS`); 0 or Infinity: no limit; other values below 1000 count as 1000.
   * Left out first: entries of the lists of tests without a signature and of "Files skipped", then the least important
   * signatures of each test (fewer seeds and lower confidence first), then whole tests from the end of the report. The
   * counts always include everything, and a note under the first line says what was left out.
   */
  maxChars?: number;
}

/**
 * How much of a file, or of a test over its files, was checked.
 * - "checked": GenClass recorded every page the test went through.
 * - "part": it recorded something, and something it records it could not.
 * - "none": it recorded nothing.
 * - "no-page": the test opened no page it could run on (it called an API, filled a blank page, opened a feed, turned
 *   JavaScript off): there was nothing to check, and nothing went wrong.
 */
export type Coverage = "checked" | "part" | "none" | "no-page";

/** Why a file was not checked, or not in full. */
export interface Reason {
  /** In this package's words. */
  why: string;
  /** What that means or what does it, for the one place each reason is explained. */
  detail?: string;
  /** What a browser, the page or the runtime said, as the file has it: anyone's text. */
  said?: string;
}

/** How many files that flagged nothing, and how many tests without a signature by the best of their files. */
export interface CoverageCount {
  files: number;
  tests: number;
  /** Why, the most frequent first; a file with two is in both. */
  reasons: (Reason & { files: number })[];
}

export interface SignatureSummary {
  sig: string;
  trigger: string;
  diagnosis: string;
  op: string;
  category: RaceCategory;
  /** Highest confidence over the seeds it was seen in. */
  confidence: number;
  /** The evidence line of the most confident occurrence (the earliest file by name on a tie). */
  evidence: string;
  /** The seeds it was seen in, sorted. */
  seeds: number[];
  reproducible: boolean;
}

export interface TestSummary {
  test: string;
  /** Every seed the test opened a page with, as far as the files tell (file seeds and signature seeds), sorted; of a test that opened none, every seed it ran with. */
  seeds: number[];
  /** Of them, those whose file GenClass checked in full, whether or not it flagged something. */
  checkedSeeds: number[];
  /** Files read for this test. */
  files: number;
  /** Signatures, in report order: by group, reproducible first, then more seeds, higher confidence, then by sig. */
  signatures: SignatureSummary[];
  /** Modes the files report (when they carry one), sorted. */
  modes: string[];
  /**
   * Files that flagged nothing and whose model was not "ready" when the fixture collected (null model in a file
   * without a `fixture`: "not started"), so those runs may not have been checked; and their states. Files with
   * detections are not counted, whatever the state (the runtime can unload an idle model after it ran), nor files
   * whose `fixture.model` is "skip" (no model by choice: `unchecked` covers those).
   */
  modelNotReady: { files: number; states: string[] };
  /** Files the fixture wrote in which a page of the test could not be recorded, or not in full, and why. */
  unchecked: { files: number; reasons: string[] };
  /** How much was checked: by the best of its files (one checked seed is a check). */
  coverage: Coverage;
  /** Files that were not checked, or not in full (a file that flagged something never is not), and why. */
  none: { files: number; reasons: Reason[] };
  part: { files: number; reasons: Reason[] };
  /** Files in which it opened no page GenClass could run on. */
  noPage: number;
  /** Files that were checked although an iframe sent some of the requests chaos held: nothing is recorded in one. */
  framed: number;
  /**
   * Files with chaos on that flagged nothing while a service worker controlled the page: chaos does not hold the
   * requests it handles. The page itself was watched as usual, so this alone does not make a file unchecked.
   */
  serviceWorker: number;
  /** Files whose chaos was on but held no request (nothing matched, or a user route or service worker answered first); not those of a test without a page. */
  chaosIdle: number;
  /**
   * Files in which the fixture left out signatures to keep the file within the format's limits (`dropped`), and how
   * many it left out over those files. The test's list is then not complete, and the report says so.
   */
  dropped: { files: number; signatures: number };
  /** The chaos of the first file (by name) that carries one. */
  chaos?: GenClassRacesFile["chaos"];
}

export interface CategoryTotals {
  signatures: number;
  reproducible: number;
}

export interface RaceSummary {
  minSeeds: number;
  /** Tests in report order: more reproducible signatures first, then more signatures, then by name. */
  tests: TestSummary[];
  /** Files that could not be read, with why (in name order). */
  skipped: { name: string; errors: string[] }[];
  /** Valid files read. */
  files: number;
  /** What was not checked, of what flagged nothing: files by their own coverage, tests by the best of their files. */
  notChecked: { none: CoverageCount; part: CoverageCount; noPage: CoverageCount };
  /** Chaos was on in files that were checked, and held no request in any file. */
  chaosIdle: boolean;
  sources: string[];
  totals: {
    tests: number;
    testsWithSignatures: number;
    signatures: number;
    reproducible: number;
    byCategory: Record<RaceCategory, CategoryTotals>;
  };
}

interface Acc {
  test: string;
  seeds: Set<number>;
  /** Of them, those with a page, and those checked in full. */
  paged: Set<number>;
  full: Set<number>;
  files: number;
  sigs: Map<string, SignatureSummary>;
  /** The seeds of each signature, by `sig`, while the files are read: added to, and made a sorted list once at the end. */
  sigSeeds: Map<string, Set<number>>;
  modes: Set<string>;
  notReady: number;
  states: Set<string>;
  unchecked: number;
  uncheckedWhy: Set<string>;
  /** Files by their coverage, and the reasons by their text. */
  by: Record<Coverage, number>;
  why: Record<Coverage, Map<string, Reason>>;
  framed: number;
  serviceWorker: number;
  chaosIdle: number;
  dropFiles: number;
  dropped: number;
  chaos?: GenClassRacesFile["chaos"];
}

const byCoverage = <T>(make: () => T): Record<Coverage, T> => ({ checked: make(), part: make(), none: make(), "no-page": make() });

function newAcc(test: string): Acc {
  return {
    test,
    seeds: new Set(),
    paged: new Set(),
    full: new Set(),
    files: 0,
    sigs: new Map(),
    sigSeeds: new Map(),
    modes: new Set(),
    notReady: 0,
    states: new Set(),
    unchecked: 0,
    uncheckedWhy: new Set(),
    by: byCoverage(() => 0),
    why: byCoverage(() => new Map<string, Reason>()),
    framed: 0,
    serviceWorker: 0,
    chaosIdle: 0,
    dropFiles: 0,
    dropped: 0,
  };
}

function byName(a: RacesFileInput, b: RacesFileInput): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Why a page was not recorded, or not in full, from the file's `fixture`. Anything that is no word of this package is a quote. */
function pageReason(fx: RacesFixtureInfo & { agent: string }, started: boolean): Reason {
  // a file without the number is an earlier version's: there the last page's state stood for the whole test
  const old = fx.recorded === undefined;
  const where = old ? "the page the test ended on" : fx.recorded ? "one of the test's pages" : "the page";
  const agent = fx.agent;
  switch (agent) {
    case AGENT.notLoaded:
      if (started) return { why: "the test ended before GenClass's recorder had loaded" };
      return { why: "GenClass did not start in the page", detail: "it starts on http and https pages, not on a blank page the test fills" };
    case AGENT.notStarted:
      return { why: `GenClass could not start in ${where}` };
    case AGENT.switchedOff:
      return { why: `GenClass is switched off in ${where}`, detail: '?genclass=off in its address, or localStorage.genclass = "off"' };
    case AGENT.absent:
      return { why: `GenClass was not on ${where}`, detail: "a page that was open before GenClass was put on it, or a window the app opened" };
    case AGENT.otherPage:
      return { why: "the test opened another page of the app, and GenClass's fixture covers only the test's own page", detail: "genclass-playwright-run covers every page" };
    case AGENT.hooksHeld:
      return { why: `something else in ${where} holds React's hooks, so GenClass cannot tell which response wrote React's state`, detail: "if the app starts GenClass itself, update the @genclass/runtime these tests use" };
    case AGENT.late:
      return { why: "GenClass may have started after the first script of a page in a window the app opened" };
    case AGENT.reactUnseen:
      return { why: `React's DevTools hook is switched off in ${where}, so GenClass could not see React's state`, detail: "leave it on in the build these tests run on" };
    case AGENT.notHandedOver:
      return { why: `something GenClass recorded in ${where} could not be passed to the test`, detail: "a script of the page changes how values are written as JSON" };
    case AGENT.rewritten:
      return { why: `${where} was written anew (page.setContent, document.write), and GenClass did not see clicks and typing after that` };
    case AGENT.unseen:
      return { why: "the requests chaos held came from an iframe or a web worker, where GenClass does not record" };
  }
  if (agent.startsWith(`${AGENT.notStarted}: `)) return { why: `GenClass could not start in ${where}`, said: agent.slice(AGENT.notStarted.length + 2) };
  // an earlier version's pages fetched the recorder. The browser's message holds the page's address (another port in
  // each run) and is worded differently in each browser, so it is told as what it means
  if (old && /dynamically imported module|importing a module script/i.test(agent))
    return {
      why: `GenClass's recorder could not load in ${where}`,
      detail: "a Content-Security-Policy, a route of the test or a service worker kept /__genclass__/agent.js from it, or JavaScript is turned off there; newer versions of @genclass/playwright do not load it that way",
    };
  return { why: `GenClass's recorder could not run in ${where}`, said: agent };
}

/**
 * How much of a file was checked, and why not all of it: the state of a model that was wanted, and what kept a page
 * from being recorded. A file that `flagged` something recorded something, and had its model (the runtime can unload
 * an idle one after it ran).
 */
function coverageOf(f: GenClassRacesFile, flagged: boolean): { coverage: Coverage; model: string | null; page: Reason | null } {
  const m = f.model;
  const fx = f.fixture;
  const notReady = flagged ? null : m === null ? "not started" : m && m.state !== undefined && m.state !== "ready" ? m.state : null;
  // not the fixture's: the model's state is all there is to go by
  if (!fx) return { coverage: notReady === null ? "checked" : "none", model: notReady, page: null };
  if (!flagged && fx.agent === AGENT.notLoaded && m === null && !fx.chaosApplied) return { coverage: "no-page", model: null, page: null };
  const page = fx.agent === null ? null : pageReason({ ...fx, agent: fx.agent }, m !== null);
  // skipped by choice, or in a page where nothing started: the page says why
  const model = fx.model === "skip" || (m === null && page !== null) ? null : notReady;
  if (page === null && model === null) return { coverage: "checked", model, page };
  // what an earlier version's file does not say it recorded, it may have
  const some = flagged || page === null || m?.state === "ready" || (fx.recorded === undefined ? m !== null : fx.recorded > 0);
  return { coverage: some ? "part" : "none", model, page };
}

const MODEL_NOT_READY = "the model was not ready";
const NO_PAGE = "opened no page GenClass could run on";

/** Validates the files and groups them by test and by signature. Pure; never throws. */
export function buildSummary(inputs: readonly RacesFileInput[], options: SummarizeOptions = {}): RaceSummary {
  const minSeeds = Math.max(1, Math.floor(typeof options.minSeeds === "number" && Number.isFinite(options.minSeeds) ? options.minSeeds : DEFAULT_MIN_SEEDS));
  const sorted = [...inputs].sort(byName);
  const skipped: RaceSummary["skipped"] = [];
  const tests = new Map<string, Acc>();
  let files = 0;
  const quiet = byCoverage(() => ({ files: 0, whys: new Map<string, Reason & { files: number }>() }));
  let chaosOn = 0;
  let chaosHeld = 0;
  for (const input of sorted) {
    const r: RacesParseResult = input.error ? { ok: false, errors: [input.error] } : typeof input.content === "string" ? parseRaces(input.content) : validateRaces(input.content);
    if (!r.ok) {
      skipped.push({ name: input.name, errors: r.errors });
      continue;
    }
    files++;
    const f = r.file;
    const t: Acc = tests.get(f.test) ?? newAcc(f.test);
    tests.set(f.test, t);
    t.files++;
    t.seeds.add(f.seed);
    if (f.mode) t.modes.add(f.mode);
    const fx = f.fixture;
    const left = f.dropped ?? 0;
    if (left > 0) {
      t.dropFiles++;
      t.dropped += left;
    }
    // signatures the fixture left out were flagged too: such a file is never one where "nothing was flagged"
    const flaggedHere = left > 0 || f.signatures.some((x) => x.diagnosis !== "expected");
    const { coverage, model, page } = coverageOf(f, flaggedHere);
    t.by[coverage]++;
    if (coverage !== "no-page") t.paged.add(f.seed);
    if (coverage === "checked") t.full.add(f.seed);
    const why: Reason[] = [];
    if (page !== null) {
      t.unchecked++;
      t.uncheckedWhy.add(reasonText(page));
      why.push(page);
    }
    if (model !== null) {
      t.notReady++;
      t.states.add(model);
      why.push({ why: MODEL_NOT_READY, said: model });
    }
    for (const w of why) t.why[coverage].set(reasonText(w), w);
    if (!flaggedHere) {
      const { whys } = quiet[coverage];
      quiet[coverage].files++;
      for (const w of why) {
        const all = whys.get(reasonText(w));
        if (all) all.files++;
        else whys.set(reasonText(w), { ...w, files: 1 });
      }
    }
    if (fx && fx.chaosApplied !== null && coverage !== "no-page") {
      if (coverage === "checked" || flaggedHere) chaosOn++;
      if (fx.chaosApplied > 0) chaosHeld++;
      else t.chaosIdle++;
      if (fx.serviceWorker && !flaggedHere) t.serviceWorker++;
      if (fx.framed && coverage === "checked" && !flaggedHere) t.framed++;
    }
    if (f.chaos && t.chaos === undefined) t.chaos = f.chaos;
    for (const s of f.signatures) {
      if (s.diagnosis === "expected") continue;
      const seeds = s.seeds.length ? s.seeds : [f.seed];
      for (const n of seeds) {
        t.seeds.add(n);
        t.paged.add(n);
      }
      const prev = t.sigs.get(s.sig);
      if (!prev) {
        t.sigs.set(s.sig, { sig: s.sig, trigger: s.trigger, diagnosis: s.diagnosis, op: s.op, category: categoryOf(s.diagnosis, s.trigger), confidence: s.confidence, evidence: s.evidence, seeds: [], reproducible: false });
        t.sigSeeds.set(s.sig, new Set(seeds));
        continue;
      }
      // one set per signature, added to: the work is the number of seeds read, however many files they come in
      const all = t.sigSeeds.get(s.sig)!;
      for (const n of seeds) all.add(n);
      if (s.confidence > prev.confidence) {
        prev.confidence = s.confidence;
        prev.evidence = s.evidence;
      }
    }
  }

  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, { signatures: 0, reproducible: 0 }])) as Record<RaceCategory, CategoryTotals>;
  let signatures = 0;
  let reproducible = 0;
  const out: TestSummary[] = [];
  for (const t of tests.values()) {
    const sigs = [...t.sigs.values()];
    for (const s of sigs) {
      s.seeds = [...(t.sigSeeds.get(s.sig) ?? [])].sort((a, b) => a - b);
      s.reproducible = s.seeds.length >= minSeeds;
      byCategory[s.category].signatures++;
      signatures++;
      if (s.reproducible) {
        byCategory[s.category].reproducible++;
        reproducible++;
      }
    }
    sigs.sort(
      (a, b) =>
        CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) ||
        Number(b.reproducible) - Number(a.reproducible) ||
        b.seeds.length - a.seeds.length ||
        b.confidence - a.confidence ||
        cmpStr(a.sig, b.sig),
    );
    const ts: TestSummary = {
      test: t.test,
      seeds: [...(t.paged.size ? t.paged : t.seeds)].sort((a, b) => a - b),
      checkedSeeds: [...t.full].sort((a, b) => a - b),
      files: t.files,
      signatures: sigs,
      modes: [...t.modes].sort(),
      modelNotReady: { files: t.notReady, states: [...t.states].sort() },
      unchecked: { files: t.unchecked, reasons: [...t.uncheckedWhy].sort() },
      coverage: t.by.checked ? "checked" : t.by.part ? "part" : t.by.none ? "none" : "no-page",
      none: { files: t.by.none, reasons: byKey(t.why.none) },
      part: { files: t.by.part, reasons: byKey(t.why.part) },
      noPage: t.by["no-page"],
      framed: t.framed,
      serviceWorker: t.serviceWorker,
      chaosIdle: t.chaosIdle,
      dropped: { files: t.dropFiles, signatures: t.dropped },
    };
    if (t.chaos !== undefined) ts.chaos = t.chaos;
    out.push(ts);
  }
  const rep = (t: TestSummary) => t.signatures.filter((s) => s.reproducible).length;
  const counted = (c: Coverage): CoverageCount => ({ files: quiet[c].files, tests: out.filter((t) => quietAs(t) === c).length, reasons: byKey(quiet[c].whys).sort((a, b) => b.files - a.files) });
  out.sort((a, b) => rep(b) - rep(a) || b.signatures.length - a.signatures.length || cmpStr(a.test, b.test));
  return {
    minSeeds,
    tests: out,
    skipped,
    files,
    notChecked: { none: counted("none"), part: counted("part"), noPage: counted("no-page") },
    chaosIdle: chaosOn > 0 && chaosHeld === 0,
    sources: options.sources ? [...options.sources] : [],
    totals: { tests: out.length, testsWithSignatures: out.filter((t) => t.signatures.length > 0).length, signatures, reproducible, byCategory },
  };
}

/** How much of a test without a signature was checked; null for one with. One whose signatures were all left out of its files was flagged too. */
function quietAs(t: TestSummary): Coverage | null {
  if (t.signatures.length) return null;
  return t.dropped.files ? "checked" : t.coverage;
}

/** How many tests have a result: something was flagged, or a file of theirs was checked. */
export function checkedTests(s: RaceSummary): number {
  const { none, part, noPage } = s.notChecked;
  return s.totals.tests - none.tests - part.tests - noPage.tests;
}

// ------------------------------------------------------------------------------------------------ rendering

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Text on one line: every run of whitespace and control characters is one space. */
function oneLine(s: string): string {
  // a mark that turns the direction of the text around could make a line read as another one
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "\ufffd").trim();
}

/** U+200B ZERO WIDTH SPACE: invisible, and enough to stop GitHub's issue references, @mentions and address links. */
export const ZERO_WIDTH_SPACE = "\u200B";

/**
 * Escapes text for one line of markdown prose (GitHub flavoured): inline markup (\ ` * _ [ ] < | ~), entity
 * references, and what would start a block at the beginning of the line (# + - = > and "1." / "1)"). Runs of
 * whitespace and control characters become one space. Then, so that a pull-request comment neither cross-links nor
 * notifies anyone, a zero-width space goes after "#" before a digit (the runtime's request ids, "#15", would link
 * issue #15, and "owner/repo#15" another repository's), after "GH-" before a digit, and after every "@" (a Playwright
 * tag in a test title, "@smoke", would mention a user or team, and "a@-b.example" or "a@_b.example" is an address
 * GitHub links, the second after it has resolved this function's own backslash before "_"). The same goes between ":"
 * and "//" and between "www" and "." (every one, whatever stands before it): GitHub's autolinks need "://" after a
 * scheme or the letters "www.", so no address in the text becomes a link, and the address of another repository's
 * issue or pull request leaves no reference there. The text reads the same; copied, it carries the invisible
 * character.
 */
export function escapeMarkdown(s: string): string {
  return oneLine(s)
    .replace(/([\\`*_[\]<|~])/g, "\\$1")
    .replace(/&(?=#?[A-Za-z0-9]+;)/g, "\\&")
    .replace(/^([#+\-=>])/, "\\$1")
    .replace(/^(\d+)([.)])/, "$1\\$2")
    .replace(/#(?=\d)/g, `#${ZERO_WIDTH_SPACE}`)
    .replace(/\b(GH)-(?=\d)/gi, `$1-${ZERO_WIDTH_SPACE}`)
    .replace(/@/g, `@${ZERO_WIDTH_SPACE}`)
    .replace(/:\/\//g, `:${ZERO_WIDTH_SPACE}//`)
    .replace(/(www)\./gi, `$1${ZERO_WIDTH_SPACE}.`);
}

/** Inline code that survives backticks in the text. */
function code(s: string): string {
  const t = oneLine(s) || " ";
  const run = Math.max(0, ...(t.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(run + 1);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

function clip(s: string, n: number): string {
  const t = oneLine(s);
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t;
}

/** A reason as plain text, with its detail. What anyone said is quoted. */
function reasonText(r: Reason): string {
  return `${r.why}${r.detail ? ` (${r.detail})` : ""}${r.said === undefined ? "" : `: "${clip(r.said, MAX_SAID)}"`}`;
}

/** The same as markdown: the quote is inline code. */
function reasonMarkdown(r: Reason, detail: boolean): string {
  return `${escapeMarkdown(r.why)}${detail && r.detail ? ` (${escapeMarkdown(r.detail)})` : ""}${r.said === undefined ? "" : `: ${code(clip(r.said, MAX_SAID))}`}`;
}

/** The values of a map in the order of its keys. */
function byKey<T>(map: ReadonlyMap<string, T>): T[] {
  return [...map].sort((a, b) => cmpStr(a[0], b[0])).map(([, v]) => v);
}

/** The most frequent reasons, MAX_REASONS of them, and how many more there are (one more is listed: the line would not be shorter). */
function reasonLines(c: CoverageCount, text: (r: Reason) => string): string[] {
  const shown = c.reasons.length <= MAX_REASONS + 1 ? c.reasons : c.reasons.slice(0, MAX_REASONS);
  const more = c.reasons.length - shown.length;
  return [...shown.map((r) => `${plural(r.files, "file")}: ${text(r)}`), ...(more ? [`and ${more} more reasons`] : [])];
}

/** Why files could not be checked, as plain lines ("4 files: GenClass could not start in the page"). */
export function notCheckedLines(c: CoverageCount): string[] {
  return reasonLines(c, reasonText);
}

/** The files and tests of one kind: "2 of 8 files", and "(1 test, in all its seeds)" where a test has no other. */
export function filesOf(c: CoverageCount, s: RaceSummary): string {
  return `${c.files} of ${plural(s.files, "file")}${c.tests ? ` (${plural(c.tests, "test")}, in all ${c.tests === 1 ? "its" : "their"} seeds)` : ""}`;
}

/** The tests that went unchecked, as parts of a first line: "1 test not checked", "2 tests not checked in full". */
export function uncheckedTests(s: RaceSummary): string[] {
  const { none, part } = s.notChecked;
  return [...(none.tests ? [`${plural(none.tests, "test")} not checked`] : []), ...(part.tests ? [`${plural(part.tests, "test")} not checked in full`] : [])];
}

/** The tests in which there was nothing to check, the same way: "3 tests opened no page GenClass could run on". */
export function pagelessTests(s: RaceSummary): string[] {
  const n = s.notChecked.noPage.tests;
  return n ? [`${plural(n, "test")} ${NO_PAGE}`] : [];
}

/** What a first line says when no test has a result: "No test could be checked", "in full" where a part was. */
export function noneChecked(s: RaceSummary): string {
  return `No test could be checked${s.notChecked.part.tests ? " in full" : ""}`;
}

/**
 * What a report says when files could not be checked: how many, what that means for "nothing flagged", and why. Lines
 * of markdown, each paragraph and list followed by an empty one; none when nothing went unchecked. The GitHub App
 * shows the same lines above its folded report.
 */
export function notCheckedMarkdown(s: RaceSummary): string[] {
  const { none, part } = s.notChecked;
  const block = (c: CoverageCount, what: string, means: (them: string) => string): string[] =>
    c.files ? [`${what}: ${c.files} of ${plural(s.files, "file")}. ${means(c.files === 1 ? "it" : "them")}`, "", ...reasonLines(c, (r) => reasonMarkdown(r, true)).map((line) => `- ${line}`), ""] : [];
  return [
    ...block(none, "Not checked", (them) => `That nothing was flagged in ${them} says nothing about the app.`),
    ...block(part, "Not checked in full", (them) => `Nothing was flagged in ${them}, but a part of the check did not run.`),
  ];
}

function seedList(seeds: readonly number[]): string {
  return seeds.join(", ");
}

function chaosText(c: NonNullable<GenClassRacesFile["chaos"]>): string {
  const parts: string[] = [];
  if (c.latencyMs) parts.push(c.latencyMs[0] === c.latencyMs[1] ? `latency ${c.latencyMs[0]} ms` : `latency ${c.latencyMs[0]}–${c.latencyMs[1]} ms`);
  if (c.reorder) parts.push("reorder");
  if (typeof c.failRate === "number" && c.failRate > 0) parts.push(`fail rate ${c.failRate}`);
  return parts.length ? parts.join(", ") : "none";
}

function signatureLines(s: SignatureSummary, t: TestSummary, maxEvidence: number): string[] {
  const seen = `${s.seeds.length} of ${plural(t.seeds.length, "seed")} (${seedList(s.seeds)})`;
  // a witness is a fact that happened: it has no confidence to show
  const conf = s.category === "witness" ? "" : ` · confidence ${s.confidence.toFixed(2)}`;
  const head = `${s.reproducible ? "**Reproducible**: " : ""}${seen} · ${code(s.op || s.sig)} · ${code(`${s.trigger}:${s.diagnosis}`)}${conf}`;
  const lines = [`- ${head}`];
  const ev = clip(s.evidence, maxEvidence);
  lines.push(ev ? `  > ${escapeMarkdown(ev)}` : "  > (no evidence line in the file)");
  return lines;
}

/** The notes under a flagged test about what the fixture could not do (none for files without a `fixture`). */
function fixtureNotes(t: TestSummary): string[] {
  const out: string[] = [];
  if (t.unchecked.files > 0)
    out.push(
      `Note: in ${t.unchecked.files} of ${plural(t.files, "file")} for this test GenClass could not record everything (${[...t.none.reasons, ...t.part.reasons].filter((r) => r.why !== MODEL_NOT_READY).map((r) => reasonMarkdown(r, true)).join("; ")}), so this list may not be complete.`,
    );
  if (t.noPage > 0) out.push(`Note: in ${t.noPage} of ${plural(t.files, "file")} this test ${NO_PAGE}.`);
  if (t.serviceWorker > 0) out.push(`Note: in ${t.serviceWorker} of ${plural(t.files, "file")} for this test a service worker controlled the page, and chaos does not hold the requests it handles.`);
  if (t.chaosIdle > 0)
    out.push(
      `Note: in ${t.chaosIdle} of ${plural(t.files, "file")} for this test chaos was on but held no request (nothing matched its filter, or a route of the test or a service worker answered first).`,
    );
  if (t.dropped.files > 0)
    out.push(
      `Note: in ${t.dropped.files} of ${plural(t.files, "file")} for this test the fixture left out ${plural(t.dropped.signatures, "signature")}, the least confident first, to keep the file within the format's limits, so this list is not complete.`,
    );
  return out;
}

/** How much of the report is shown: entries of each list (tests without a signature by their coverage, files skipped), signatures per test, tests. */
interface Limits {
  items: number;
  perTest: number;
  tests: number;
}

const NO_LIMITS: Limits = { items: Infinity, perTest: Infinity, tests: Infinity };

/** What to keep when a test has more signatures than fit: reproducible, more seeds, higher confidence first. */
function importance(a: SignatureSummary, b: SignatureSummary): number {
  return (
    Number(b.reproducible) - Number(a.reproducible) ||
    b.seeds.length - a.seeds.length ||
    b.confidence - a.confidence ||
    CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) ||
    cmpStr(a.sig, b.sig)
  );
}

/** The test's signatures that are shown under `perTest`, still in report order. */
function shownSignatures(t: TestSummary, perTest: number): SignatureSummary[] {
  if (t.signatures.length <= perTest) return t.signatures;
  const keep = new Set([...t.signatures].sort(importance).slice(0, perTest));
  return t.signatures.filter((x) => keep.has(x));
}

/** The words a file has for the runtime's mode and its model's state. */
const KNOWN = new Set(["observe", "guard", "heal", "off", "loading", "ready", "error", "skipped", "unloaded", "disabled", "not started"]);

/** The modes or states of a report's line, MAX_REASONS of them: any other word there is what a file says, so a quote. */
function words(list: readonly string[]): string {
  return [...list.slice(0, MAX_REASONS).map((x) => (KNOWN.has(x) ? x : code(clip(x, 40)))), ...(list.length > MAX_REASONS ? [`${list.length - MAX_REASONS} more`] : [])].join(", ");
}

function andList(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The size limit an option value means: Infinity for none. */
function resolveMaxChars(v: unknown): number {
  if (typeof v !== "number" || Number.isNaN(v)) return DEFAULT_MAX_CHARS;
  if (v === 0 || v === Infinity) return Infinity;
  return Math.max(MIN_MAX_CHARS, Math.floor(v));
}

/** The tests without a signature, each kind with a list of its own and what its heading says after the number. */
function quietLists(s: RaceSummary): { tests: TestSummary[]; what: string }[] {
  const of = (c: Coverage): TestSummary[] => s.tests.filter((t) => quietAs(t) === c);
  return [
    { tests: of("none"), what: "not checked" },
    { tests: of("part"), what: "not checked in full" },
    { tests: of("no-page"), what: NO_PAGE },
    { tests: of("checked"), what: "with nothing flagged" },
  ];
}

/** The note under the first line when `lim` leaves something out (null when nothing is left out). */
function cutNote(s: RaceSummary, lim: Limits, maxChars: number): string | null {
  const flagged = s.tests.filter((t) => t.signatures.length > 0);
  let signatures = 0;
  let tests = 0;
  flagged.forEach((t, i) => {
    if (i >= lim.tests) tests++;
    else signatures += Math.max(0, t.signatures.length - lim.perTest);
  });
  const items = [...quietLists(s).map((l) => l.tests.length), s.skipped.length].reduce((sum, n) => sum + Math.max(0, n - lim.items), 0);
  const parts: string[] = [];
  if (signatures) parts.push(`${plural(signatures, "signature")} of the tests below`);
  if (tests) parts.push(plural(tests, "more test") + " with signatures");
  if (items) parts.push(plural(items, "list entry", "list entries"));
  if (!parts.length) return null;
  return (
    `_Shortened to fit ${maxChars} characters: ${andList(parts)} not shown. The counts include everything; ` +
    "`npx -p @genclass/playwright genclass-playwright-report --max-chars 0` prints the whole report from the same files._"
  );
}

function render(s: RaceSummary, options: SummarizeOptions, lim: Limits, maxChars: number): string {
  const title = options.title?.trim() || "GenClass race report";
  const maxEvidence = typeof options.maxEvidenceChars === "number" && options.maxEvidenceChars > 0 ? Math.floor(options.maxEvidenceChars) : 400;
  const where = s.sources.length ? ` in ${s.sources.map(code).join(", ")}` : "";
  const L: string[] = [REPORT_MARKER, `## ${escapeMarkdown(title)}`, ""];

  if (s.files === 0 && s.skipped.length === 0) {
    L.push(`No GenClass race files were found${where}. This report reads the files the GenClass Playwright fixture writes (one per test, format \`genclass-races/1\`): is the fixture installed, and did the tests run?`);
    return L.join("\n") + "\n";
  }

  const T = s.totals;
  const checked = checkedTests(s);
  const rule = s.minSeeds === 1 ? "at least 1 seed" : `${s.minSeeds} or more seeds`;
  let head: string;
  if (s.files === 0) head = "**No race file could be read**";
  else if (T.signatures > 0) head = `**${plural(T.signatures, "signature")}** in ${plural(T.testsWithSignatures, "test")}, **${T.reproducible} reproducible** (flagged in ${rule} of the same test)`;
  else head = checked === 0 ? `**${noneChecked(s)}**` : `**Nothing flagged** in ${plural(checked, "test")}`;
  // in the first line, before anything can read as clean
  head = [head, ...uncheckedTests(s), ...pagelessTests(s)].join(" · ");
  const modes = [...new Set(s.tests.flatMap((t) => t.modes))].sort();
  const skipped = s.skipped.length ? `, ${s.skipped.length} skipped` : "";
  L.push(`${head} · ${plural(s.files, "file")} read${where}${skipped}${modes.length ? ` · mode ${words(modes)}` : ""}`);
  L.push("");
  const note = cutNote(s, lim, maxChars);
  if (note) L.push(note, "");
  L.push(...notCheckedMarkdown(s));
  if (s.chaosIdle) L.push("Chaos was on but held no request in any file: nothing matched its filter, or a route of the test or a service worker answered first. So no answer was delayed, and no slow-network order was tried.", "");

  const witnesses = T.byCategory.witness.signatures > 0;
  if (T.signatures > 0) {
    L.push("| | signatures | reproducible |");
    L.push("|---|---:|---:|");
    // the witness row only when there are any (a reporter-only setup never has them)
    for (const c of CATEGORIES) if (c !== "witness" || witnesses) L.push(`| ${CATEGORY_TITLES[c]} | ${T.byCategory[c].signatures} | ${T.byCategory[c].reproducible} |`);
    L.push("");
  }

  const flagged = s.tests.filter((t) => t.signatures.length > 0);
  for (const t of flagged.slice(0, lim.tests)) {
    L.push(`### ${escapeMarkdown(t.test)}`);
    L.push("");
    const meta = [`${plural(t.seeds.length, "seed")} (${seedList(t.seeds)})`, plural(t.signatures.length, "signature")];
    if (t.chaos) meta.push(`chaos: ${chaosText(t.chaos)}`);
    L.push(meta.join(" · "));
    L.push("");
    const shown = shownSignatures(t, lim.perTest);
    for (const c of CATEGORIES) {
      const list = shown.filter((x) => x.category === c);
      if (!list.length) continue;
      L.push(`**${CATEGORY_TITLES[c]}**`);
      L.push("");
      for (const x of list) L.push(...signatureLines(x, t, maxEvidence));
      L.push("");
    }
    if (shown.length < t.signatures.length) {
      L.push(`_…and ${plural(t.signatures.length - shown.length, "more signature")} in this test, not shown._`);
      L.push("");
    }
    if (t.modelNotReady.files > 0) {
      L.push(
        `Note: in ${t.modelNotReady.files} of ${plural(t.files, "file")} for this test nothing was flagged and the model was not ready when the fixture collected (${words(t.modelNotReady.states)}), so those runs may not have been checked.`,
      );
      L.push("");
    }
    for (const n of fixtureNotes(t)) L.push(n, "");
  }
  if (flagged.length > lim.tests) {
    L.push(`_…and ${plural(flagged.length - lim.tests, "more test")} with signatures, not shown._`);
    L.push("");
  }

  for (const { tests, what } of quietLists(s)) {
    if (!tests.length) continue;
    L.push(`<details><summary>${plural(tests.length, "test")} ${what}</summary>`);
    L.push("");
    for (const t of tests.slice(0, lim.items)) {
      const of = plural(t.files, "file");
      // which reason was this test's; when the run has only one, it stands above and is not said again
      const why = (reasons: readonly Reason[]): string => (s.notChecked.none.reasons.length + s.notChecked.part.reasons.length > 1 ? ` (${reasons.map((r) => reasonMarkdown(r, false)).join("; ")})` : "");
      const facts = [`${plural(t.seeds.length, "seed")}: ${seedList(t.seeds)}`];
      if (t.none.files) facts.push(`not checked in ${t.none.files} of ${of}${why(t.none.reasons)}`);
      if (t.part.files) facts.push(`not checked in full in ${t.part.files} of ${of}${why(t.part.reasons)}`);
      if (t.serviceWorker > 0) facts.push(`a service worker controlled the page in ${t.serviceWorker} of ${of}`);
      if (t.chaosIdle > 0) facts.push(`chaos held no request in ${t.chaosIdle} of ${of}`);
      if (t.framed > 0) facts.push(`an iframe, where GenClass does not record, sent some of the requests chaos held in ${t.framed} of ${of}`);
      if (t.noPage > 0 && t.coverage !== "no-page") facts.push(`${NO_PAGE} in ${t.noPage} of ${of}`);
      if (t.dropped.files > 0) facts.push(`the fixture left out ${plural(t.dropped.signatures, "signature")} in ${t.dropped.files} of ${of}`);
      L.push(`- ${escapeMarkdown(t.test)} (${facts.join("; ")})`);
    }
    if (tests.length > lim.items) L.push(`- …and ${tests.length - lim.items} more`);
    L.push("");
    L.push("</details>");
    L.push("");
  }

  if (s.skipped.length) {
    L.push(`### Files skipped (${s.skipped.length})`);
    L.push("");
    for (const k of s.skipped.slice(0, lim.items)) L.push(`- ${code(k.name)}: ${k.errors.map(code).join("; ")}`);
    if (s.skipped.length > lim.items) L.push(`- …and ${s.skipped.length - lim.items} more`);
    L.push("");
  }

  if (T.signatures > 0) {
    L.push("---");
    L.push("");
    const parts: string[] = [];
    if (T.signatures > T.byCategory.witness.signatures) {
      parts.push(
        `Each line is a diagnosis by GenClass's on-device model in the page under test, one per signature (trigger, diagnosis, operation). ` +
          `Reproducible: flagged in ${rule} of the same test. ` +
          `A signature seen in fewer seeds may depend on that seed's timing: re-run with more seeds before acting on it. ` +
          `Confidence is the model's probability for the diagnosis (the highest over the seeds), and the quoted evidence line is from that seed.`,
      );
    }
    if (witnesses) {
      parts.push(
        `Lines under "${CATEGORY_TITLES.witness}" are happens-before facts the runtime measured in the page without the model, one per signature (witness kind, operation): ` +
          `overwrote-newer, a response wrote a field over what a newer request or the user had written since the request started; ` +
          `identical-in-flight, two identical requests in flight together from separate user actions. ` +
          `They carry no confidence: a fact is listed when it happened. Reproducible: seen in ${rule} of the same test. ` +
          `Whether a fact is a bug is for you to decide (some overwrites are intended; many are repaired a moment later).`,
      );
    }
    L.push(parts.join("\n\n"));
  }
  while (L.length && L[L.length - 1] === "") L.pop();
  return L.join("\n") + "\n";
}

/** The largest n in [lo, hi] with ok(n), assuming ok is true up to some n and false after; null when ok(lo) is false. */
function largest(lo: number, hi: number, ok: (n: number) => boolean): number | null {
  if (!ok(lo)) return null;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Renders a summary as markdown (what the reporter writes to genclass-report.md and a CI step posts on the PR),
 * kept within `maxChars`: it leaves out list entries first, then the least important signatures of each test, then
 * whole tests from the end, each step as little as fits; as a last resort it cuts at a line.
 */
export function renderMarkdown(s: RaceSummary, options: SummarizeOptions = {}): string {
  const max = resolveMaxChars(options.maxChars);
  const full = render(s, options, NO_LIMITS, max);
  if (full.length <= max) return full;
  const fits = (lim: Limits) => render(s, options, lim, max).length <= max;
  const flagged = s.tests.filter((t) => t.signatures.length > 0);
  const maxItems = Math.max(...quietLists(s).map((l) => l.tests.length), s.skipped.length);
  const maxPerTest = flagged.reduce((m, t) => Math.max(m, t.signatures.length), 1);

  const items = largest(0, maxItems, (n) => fits({ ...NO_LIMITS, items: n }));
  if (items !== null) return render(s, options, { ...NO_LIMITS, items }, max);
  const perTest = largest(1, maxPerTest, (n) => fits({ ...NO_LIMITS, items: 0, perTest: n }));
  if (perTest !== null) return render(s, options, { ...NO_LIMITS, items: 0, perTest }, max);
  const tests = largest(0, flagged.length, (n) => fits({ items: 0, perTest: 1, tests: n }));
  if (tests !== null) return render(s, options, { items: 0, perTest: 1, tests }, max);

  const text = render(s, options, { items: 0, perTest: 1, tests: 0 }, max);
  const tail = `\n_…cut at ${max} characters._\n`;
  const cut = text.slice(0, max - tail.length);
  const nl = cut.lastIndexOf("\n");
  return (nl > 0 ? cut.slice(0, nl) : cut) + tail;
}

/** Files -> markdown: buildSummary + renderMarkdown. Pure; never throws on bad input (bad files are listed as skipped). */
export function summarize(inputs: readonly RacesFileInput[], options: SummarizeOptions = {}): string {
  return renderMarkdown(buildSummary(inputs, options), options);
}

// The format and its validator, so this entry alone is enough for a CI script.
export { RACES_LIMITS, RACES_SCHEMA } from "./types.js";
export type { GenClassRacesFile, RaceSignature, RacesFileInput, RacesLocation, RacesParseResult } from "./types.js";
export { parseRaces, validateRaces, MAX_ERRORS } from "./schema.js";
