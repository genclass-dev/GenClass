// Which problems come first (src/impact.ts): every kind has a group, and the groups agree with the report's own rules.
import { describe, expect, it } from "vitest";
import { byImpact, errorImpact, IMPACT, impactOf, impactRank, IMPACTS } from "../src/impact.js";
import { appItems, CHECK_KINDS, KINDS } from "../src/report.js";
import { fakeApp, fakeStats, NOW } from "./report-helpers.js";

describe("impact: what a problem does to a visitor", () => {
  it("every problem kind and every measured check has a group", () => {
    const without = [...Object.keys(KINDS), ...Object.keys(CHECK_KINDS)].filter((k) => !IMPACTS.includes(IMPACT[k]!));
    expect(without).toEqual([]);
  });

  it("names no kind that does not exist", () => {
    const seen = new Set([...Object.keys(KINDS), ...Object.keys(CHECK_KINDS), "js-error", "rage-click", "dead-click"]);
    expect(Object.keys(IMPACT).filter((k) => !seen.has(k))).toEqual([]);
  });

  it("no check the report calls critical or important is cosmetic", () => {
    const s = fakeStats({ checks: Object.keys(CHECK_KINDS).map((k) => [k, "/a", 5] as [string, string, number]) });
    const items = appItems(fakeApp(s), s, null, "https://genclass.dev", NOW).filter((i) => i.rule.startsWith("check:") && i.p < 2);
    expect(items.length).toBeGreaterThan(8);
    expect(items.map((i) => i.rule.slice(6)).filter((k) => impactOf(k) === "cosmetic")).toEqual([]);
  });

  it("a kind it does not know is neither first nor folded away", () => {
    expect(impactOf("something-new")).toBe("slows");
    expect(impactOf("constructor")).toBe("slows");
    expect(IMPACTS.map(impactRank)).toEqual([0, 1, 2]);
  });

  it("a JavaScript error breaks, but for the ones that stop no code or say nothing", () => {
    expect(errorImpact("TypeError: Cannot read properties of undefined (reading 'price')")).toBe("breaks");
    expect(errorImpact("TimeoutError: signal timed out")).toBe("breaks");
    expect(errorImpact("ResizeObserver loop completed with undelivered notifications.")).toBe("cosmetic");
    expect(errorImpact("Error: ResizeObserver loop limit exceeded")).toBe("cosmetic");
    expect(errorImpact("AbortError: The user aborted a request.")).toBe("cosmetic");
    expect(errorImpact("Script error.")).toBe("slows");
    expect(errorImpact("")).toBe("slows");
  });

  it("orders by group, then by how much there is, then as it came", () => {
    const list = [["layout-shift", 900], ["slow", 3], ["stale", 1], ["failing", 7], ["conflict", 7]] as [string, number][];
    expect(byImpact(list, (x) => x[0], (x) => x[1]).map((x) => x[0])).toEqual(["failing", "conflict", "stale", "slow", "layout-shift"]);
  });
});
