// What recordings show about each problem (src/evidence.ts): visits that met it, and what they did next.
import { describe, expect, it } from "vitest";
import { errorMessage, evidenceLine, evidenceOf, evidenceTitle, type EvidenceRow } from "../src/evidence.js";
import { storyOf } from "../src/watch-story.js";

const page = (route: string, i: number, t: number) => ({ i, t, ms: 0, c: 0, sc: 0, route, load: 1, dev: "desktop", w: 1400, h: 800, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, depth: 800 });
const click = (t: number, p: number, l: string, extra: Record<string, unknown> = {}) => ({ t, p, x: 1, y: 1, w: 1400, k: `k:${l}`, g: "button", l, ...extra });
const error = (t: number, p: number, r: string, s: string, n = 1) => ({ t, p, r, k: "error", s, n });
const finding = (t: number, p: number, r: string, d: string, s: string) => ({ t, p, r, k: "finding", s, d, n: 1 });
const visit = (rec: string, ms: number, o: { pages: ReturnType<typeof page>[]; clicks?: unknown[]; steps?: unknown[]; problems?: unknown[] }): EvidenceRow => ({
  rec,
  story: JSON.stringify({ v: 2, chunks: 1, ms, steps: [], clicks: [], problems: [], ...o }),
});

const MSG = "TypeError: Cannot read properties of undefined (reading 'price')";

describe("evidence: JavaScript errors", () => {
  const rows: EvidenceRow[] = [
    // left 8 s after the error
    visit("left", 20_000, { pages: [page("/", 0, 0), page("/checkout", 1, 5000)], clicks: [click(11_000, 1, "Pay")], problems: [error(12_000, 1, "/checkout", `${MSG} (app-1a2b.js:120)`)] }),
    // clicked Pay again 4 s later, then went on
    visit("again", 90_000, { pages: [page("/checkout", 0, 0), page("/done", 1, 60_000)], clicks: [click(10_000, 0, "Pay"), click(15_000, 0, "Pay")], problems: [error(11_000, 0, "/checkout", `${MSG} (app-9f8e.js:88)`)] }),
    // stayed for minutes on the page
    visit("stayed", 300_000, { pages: [page("/checkout", 0, 0)], problems: [error(5000, 0, "/checkout", MSG, 3)] }),
    visit("fine", 60_000, { pages: [page("/checkout", 0, 0)] }),
    { rec: "bad", story: "{not json" },
  ];

  it("groups by message and page whatever the build's file is called, and counts what visitors did next", () => {
    const [e, ...rest] = evidenceOf(rows);
    expect(rest).toEqual([]);
    expect(e).toMatchObject({ kind: "js-error", what: MSG, page: "/checkout", impact: "breaks", visits: 3, of: 4, times: 5, left: 1, again: 1, on: 1 });
    expect(e!.recs).toEqual([{ rec: "left", at: 12_000 }, { rec: "again", at: 11_000 }, { rec: "stayed", at: 5000 }]);
    expect(evidenceLine(e!)).toBe("3 of 4 visits, 1 left right after, 1 tried again");
    expect(evidenceTitle(e!)).toBe(MSG);
  });

  it("is the same list for the same rows", () => {
    expect(JSON.stringify(evidenceOf(rows))).toBe(JSON.stringify(evidenceOf(rows)));
  });

  it("keeps a message's own brackets, and one key for messages that differ in an id", () => {
    expect(errorMessage("TypeError: undefined is not an object (evaluating 'a.b')")).toBe("TypeError: undefined is not an object (evaluating 'a.b')");
    expect(errorMessage("Error: no (unhandledrejection)")).toBe("Error: no");
    const chunk = (rec: string, n: string) => visit(rec, 60_000, { pages: [page("/", 0, 0)], problems: [error(1000, 0, "/", `ChunkLoadError: Loading chunk ${n} failed.`)] });
    const got = evidenceOf([chunk("a", "12"), chunk("b", "417")]);
    expect(got).toHaveLength(1);
    expect(got[0]!.visits).toBe(2);
  });

  it("an error that stops no code comes last, one with no message is named as such", () => {
    const got = evidenceOf([visit("a", 60_000, { pages: [page("/", 0, 0)], problems: [error(1, 0, "/", "ResizeObserver loop limit exceeded"), error(2, 0, "/", ""), error(3, 0, "/", MSG)] })]);
    expect(got.map((e) => [e.impact, evidenceTitle(e)])).toEqual([["breaks", MSG], ["slows", "JavaScript error with no message"], ["cosmetic", "ResizeObserver loop limit exceeded"]]);
  });

  it("the last time counts: met again 40 s later, then left", () => {
    const steps = [{ t: 1000, k: "error", s: `JavaScript error: ${MSG}` }, { t: 41_000, k: "error", s: `JavaScript error: ${MSG}` }];
    const [e] = evidenceOf([visit("a", 60_000, { pages: [page("/", 0, 0)], steps, problems: [error(1000, 0, "/", MSG, 2)] })]);
    expect(e).toMatchObject({ left: 1, times: 2, recs: [{ rec: "a", at: 41_000 }] });
  });

  it("a visit that may still go on has not left", () => {
    const row = { ...visit("a", 10_000, { pages: [page("/", 0, 0)], problems: [error(9000, 0, "/", MSG)] }), last_at: "2026-12-22T12:00:00.000Z" };
    expect(evidenceOf([row], new Date("2026-12-22T12:01:00Z"))[0]!.left).toBe(0);
    expect(evidenceOf([row], new Date("2026-12-22T12:30:00Z"))[0]!.left).toBe(1);
  });
});

describe("evidence: findings and clicks", () => {
  it("counts a finding by its diagnosis and page; a possible or expected one is left out", () => {
    const got = evidenceOf([
      visit("a", 200_000, { pages: [page("/cart", 0, 0)], clicks: [click(1000, 0, "Pay"), click(1400, 0, "Pay")], problems: [finding(1500, 0, "/cart", "duplicate", "Double submit: POST /api/orders"), finding(3000, 0, "/cart", "stale", "Possible stale response: GET /api/x"), finding(4000, 0, "/cart", "expected", "Expected")] }),
      visit("b", 200_000, { pages: [page("/cart", 0, 0), page("/", 1, 90_000)], clicks: [click(1000, 0, "Pay"), click(6000, 0, "Pay")], problems: [finding(1500, 0, "/cart", "duplicate", "Double submit: POST /api/pay")] }),
    ]);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ key: "duplicate|/cart|", kind: "duplicate", what: "", page: "/cart", impact: "breaks", visits: 2, of: 2, left: 0, again: 1, on: 1 });
    expect(evidenceTitle(got[0]!)).toBe("");
  });

  it("a dead click and a rage click on one element are one problem; an element with no words is none", () => {
    const got = evidenceOf([
      visit("a", 12_000, { pages: [page("/cart", 0, 0)], clicks: [click(1000, 0, "Estimate", { d: 1 }), click(1500, 0, "Estimate"), click(1900, 0, "Estimate", { r: 1 }), click(4000, 0, "", { d: 1 })] }),
      visit("b", 200_000, { pages: [page("/cart", 0, 0)], clicks: [click(1000, 0, "Estimate", { d: 1 })] }),
    ]);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: "rage-click", what: "Estimate", impact: "slows", visits: 2, left: 1, again: 1 });
    expect(evidenceTitle(got[0]!)).toBe("Rage clicks on “Estimate”");
  });

  it("reads what the recorder really writes", () => {
    const s = storyOf([{ s: 0, ev: [["S", 0, { route: "/checkout", w: 1400, h: 800, load: 1, dev: "desktop" }, [], [0, 0]], ["F", 2000, "error", { m: MSG, s: "app.js:12" }], ["F", 9000, "error", { m: MSG, s: "app.js:12" }], ["X", 15_000]] }]);
    const [e] = evidenceOf([{ rec: "a", story: JSON.stringify(s) }]);
    expect(e).toMatchObject({ what: MSG, page: "/checkout", visits: 1, times: 2, left: 1, recs: [{ rec: "a", at: 9000 }] });
  });
});
