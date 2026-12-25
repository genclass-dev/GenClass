// What the fixture and the register entry share (src/session.ts): the plan of a run from the options, the one file
// per test, which baseURL a test has, and how several contexts of a test become one record. The names, the places and
// the location are tested through the fixture (fixture.test.ts), which re-exports them.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nothingCollected, type Collected } from "../src/install.js";
import { recorderOf, type PageLoad } from "../src/loads.js";
import { parseRaces } from "../src/schema.js";
import { baseURLOf, mergeCollected, planRun, racesFileOf, writeRun } from "../src/session.js";
import { APP, fakeTestInfo } from "./helpers.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "genclass-session-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

let clock = 0;
/** A page that was recorded; the next one came later. */
const load = (over: Partial<PageLoad> = {}): PageLoad => ({ origin: APP, mode: "observe", model: { state: "off" }, agent: null, recorded: true, from: ++clock, to: clock, ...over });
/** What a context with these pages collected (one recorded page when none are given). */
const collected = (over: Partial<Collected> = {}, loads: PageLoad[] = [load()]): Collected => ({ ...nothingCollected(), loads, ...recorderOf(loads), ...over });

describe("session: the plan of a run", () => {
  it("no chaos: seed 1 plus the repeat index, the model skipped", () => {
    expect(planRun({}, fakeTestInfo(root))).toEqual({ chaos: null, seed: 1, model: "skip" });
    expect(planRun({ chaos: false, model: "load" }, fakeTestInfo(root, { repeatEachIndex: 3 }))).toEqual({ chaos: null, seed: 4, model: "load" });
  });

  it("chaos: its seed plus the repeat index is the run's seed", () => {
    expect(planRun({ chaos: true }, fakeTestInfo(root, { repeatEachIndex: 1 }))).toEqual({ chaos: { seed: 2, delayMs: [0, 600], reorder: true, match: undefined }, seed: 2, model: "skip" });
    expect(planRun({ chaos: { seed: 40, reorder: false } }, fakeTestInfo(root, { repeatEachIndex: 2 }))).toMatchObject({ chaos: { seed: 42, reorder: false }, seed: 42 });
  });

  it("refuses a mode other than observe and a model it does not know", () => {
    expect(() => planRun({ mode: "heal" as unknown as "observe" }, fakeTestInfo(root))).toThrow(/must be "observe"/);
    expect(() => planRun({ model: "cdn" as unknown as "skip" }, fakeTestInfo(root))).toThrow(/must be "skip" or "load"/);
  });
});

describe("session: a test's baseURL", () => {
  it("the context's own, else the project's, else the one Playwright makes of its web server's port; none for anything else", () => {
    const before = process.env.PLAYWRIGHT_TEST_BASE_URL;
    try {
      delete process.env.PLAYWRIGHT_TEST_BASE_URL;
      const info = fakeTestInfo(root);
      expect(baseURLOf(info)).toBeUndefined();
      expect(baseURLOf(info, "")).toBeUndefined();
      expect(baseURLOf(info, 7)).toBeUndefined();
      process.env.PLAYWRIGHT_TEST_BASE_URL = "http://localhost:3000";
      expect(baseURLOf(info)).toBe("http://localhost:3000");
      const own = fakeTestInfo(root, { project: { ...info.project, use: { baseURL: "http://project.test" } } });
      expect(baseURLOf(own)).toBe("http://project.test");
      expect(baseURLOf(own, "http://context.test")).toBe("http://context.test");
    } finally {
      if (before === undefined) delete process.env.PLAYWRIGHT_TEST_BASE_URL;
      else process.env.PLAYWRIGHT_TEST_BASE_URL = before;
    }
  });
});

describe("session: several contexts of one test, as one", () => {
  it("detections, witnesses, pages and chaos plans are kept in order; a service worker on any counts, iframe requests are added up", () => {
    const [one, two] = [load(), load()];
    const a = collected({ records: [{ n: 1 }], witnesses: [{ kind: "overwrote-newer" }], plans: [{ key: "GET /api/a#1", delayMs: 10 }], framed: 1 }, [one]);
    const b = collected({ records: [{ n: 2 }], witnesses: [{ kind: "identical-in-flight" }], plans: [{ key: "GET /api/a#1", delayMs: 10 }], framed: 2, serviceWorker: true, modeOverridden: "heal" }, [two]);
    expect(mergeCollected([a, b])).toEqual({
      records: [{ n: 1 }, { n: 2 }],
      witnesses: [{ kind: "overwrote-newer" }, { kind: "identical-in-flight" }],
      loads: [one, two],
      mode: "observe",
      model: { state: "off" },
      agent: null,
      recorded: 2,
      elsewhere: null,
      plans: [
        { key: "GET /api/a#1", delayMs: 10 },
        { key: "GET /api/a#1", delayMs: 10 },
      ],
      framed: 3,
      serviceWorker: true,
      modeOverridden: "heal",
    });
    // the parts are not changed
    expect(a.records).toEqual([{ n: 1 }]);
    expect(a.loads).toEqual([one]);
  });

  it("the answer is worked out from the pages of all of them: a context that opened none hides nothing, one that was not recorded is not hidden", () => {
    const never = collected({}, []);
    expect(mergeCollected([])).toEqual(nothingCollected());
    expect(mergeCollected([never])).toMatchObject({ mode: null, model: null, agent: "not-loaded", recorded: 0 });
    expect(mergeCollected([never, collected()])).toMatchObject({ mode: "observe", model: { state: "off" }, agent: null, recorded: 1 });
    const refused = collected({}, [load({ agent: "not-dev-host", recorded: false })]);
    for (const parts of [[collected(), refused], [refused, collected()]]) expect(mergeCollected(parts)).toMatchObject({ agent: "not-dev-host", recorded: 1 });
    // another site in a context of its own: the baseURL says which is the app
    const pay = collected({}, [load({ origin: "https://pay.other.test", agent: "blocked", recorded: false })]);
    expect(mergeCollected([pay, collected()], APP)).toMatchObject({ agent: null, recorded: 1, elsewhere: "https://pay.other.test" });
  });
});

describe("session: the file of a test", () => {
  it("is the same for one page and for several merged into one record; a skipped test has none", () => {
    const info = fakeTestInfo(root, { line: undefined });
    const plan = planRun({ chaos: { seed: 3, delayMs: [10, 20] } }, info);
    const one = collected({ witnesses: [{ kind: "identical-in-flight", by: "POST /api/orders#2", over: "POST /api/orders#1", gapMs: 30 }], plans: [{ key: "POST /api/orders#1", delayMs: 12 }] });
    expect(racesFileOf(info, plan, one)).toEqual({
      schema: "genclass-races/1",
      test: "[chromium] checkout.spec.ts > checkout > places one order",
      seed: 3,
      signatures: [{ sig: "witness|identical-in-flight|POST /api/orders", trigger: "witness", diagnosis: "identical-in-flight", op: "POST /api/orders", confidence: 1, evidence: "POST /api/orders#2 was sent while the identical POST /api/orders#1 was still in flight (0.03s earlier), from a separate user action.", seeds: [3] }],
      mode: "observe",
      model: { state: "off" },
      chaos: { latencyMs: [10, 20], reorder: true, routes: ["same-origin /api* or Accept: json"] },
      fixture: { model: "skip", agent: null, chaosApplied: 1, serviceWorker: false, recorded: 1 },
    });
    expect(racesFileOf(info, plan, mergeCollected([one, collected({}, [])]))).toEqual(racesFileOf(info, plan, one));
    const written = writeRun(info, join(root, "races"), plan, one);
    expect(written.path).toBe(join(root, "races", "chromium-checkout-spec-ts-checkout-places-one-order-a1b2c3-d4e5f6-s3.json"));
    const parsed = parseRaces(readFileSync(written.path!, "utf8"));
    expect(parsed.ok && parsed.file).toEqual(written.file);
    expect(writeRun(fakeTestInfo(root, { status: "skipped", testId: "skipped" }), join(root, "races"), plan, one)).toEqual({ file: null, path: null });
    expect(readdirSync(join(root, "races"))).toHaveLength(1);
  });

  it("carries what could not be recorded: why, on how many pages it could, another site's page and requests from an iframe, each only when there is one", () => {
    const info = fakeTestInfo(root);
    const plan = planRun({ chaos: true }, info);
    const long = `https://${"x".repeat(700)}.test`;
    const some = collected({ framed: 2, serviceWorker: true, modeOverridden: "guard" }, [load(), load({ agent: "hooks-held" }), load({ origin: long, agent: "blocked", recorded: false })]);
    const { fixture } = racesFileOf(info, plan, some);
    expect(fixture).toEqual({ model: "skip", agent: "hooks-held", chaosApplied: 0, serviceWorker: true, modeOverridden: "guard", recorded: 2, elsewhere: expect.stringMatching(/^https:\/\/x+…$/), framed: 2 });
    // cut to what the format takes, so the file is read again
    expect(parseRaces(JSON.stringify(racesFileOf(info, plan, some)))).toMatchObject({ ok: true, file: { fixture } });
    expect(racesFileOf(info, plan, collected({}, [])).fixture).toEqual({ model: "skip", agent: "not-loaded", chaosApplied: 0, serviceWorker: false, recorded: 0 });
  });
});
