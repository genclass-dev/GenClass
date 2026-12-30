// Regression tests from findings (AGENT.md §5.3) and the text rules (§6).
import { describe, expect, it } from "vitest";
import { Store, replaySpecOf } from "../src/store.js";
import { actionLines, locator, parseTarget, regressionTest } from "../src/testgen.js";
import { clean, pathShape, q } from "../src/text.js";
import type { Finding, Run, Snapshot } from "../src/types.js";
import { act, hello, snap } from "./helpers.js";

function run(steps: Run["steps"], url = "http://localhost:5173/search?q=1&genclass-schedule=fifo#/tab"): Run {
  return { id: "r1", started: 0, lastSeen: 0, page: { url, route: "/search" }, schedule: null, steps, lost: 0, order: ["GET /api/search#2", "GET /api/search#1"], forced: 0, witnesses: [], errors: [], detections: [], interventions: [], checks: [], expectations: [], snapshots: 1, ended: false };
}

function finding(kind: Finding["kind"], evidence: Record<string, unknown>): Finding {
  return { id: "f1", key: "k", kind, title: "t", route: "/search", count: 1, runs: ["r1"], first: 0, last: 0, evidence, replays: [], run: "r1" };
}

/**
 * What a generated test says about a page: its assertions (everything after it read the page) run on a snapshot with
 * vitest's expect, which takes the same calls as Playwright's. Anything but a failed assertion is thrown on.
 */
function verdict(test: string, snapshot: Snapshot): "passes" | "fails" {
  const body = test.slice(test.indexOf("  void witnesses; void errors; void snap;"), test.lastIndexOf("});")).replace(/: (?:string|any)\b/g, "");
  try {
    new Function("expect", "snap", "witnesses", "errors", body)(expect, snapshot, [], []);
    return "passes";
  } catch (e) {
    if ((e as Error).name !== "AssertionError") throw e;
    return "fails";
  }
}

describe("testgen (AGENT.md §5.3)", () => {
  it("targets: the runtime's element descriptions become Playwright locators", () => {
    expect(parseTarget('button "Place order"')).toEqual({ role: "button", name: "Place order" });
    expect(locator('button "Place order"')).toBe('page.getByRole("button", { name: "Place order", exact: true }).or(page.locator("[name=\\"Place order\\"], [id=\\"Place order\\"]")).first()');
    const field = locator('input "q"');
    expect(field).toContain('page.getByLabel("q", { exact: true }).or(page.getByPlaceholder("q", { exact: true })).or(page.getByTitle("q", { exact: true }))');
    expect(field).toContain('page.locator("[name=\\"q\\"], [id=\\"q\\"]")');
    expect(locator('li "Milk"')).toBe('page.getByText("Milk", { exact: true }).first()');
    expect(locator(undefined)).toBe('page.locator("body").first()');
    expect(locator("range")).toBe('page.locator("input[type=\\"range\\"]").first()');
  });

  it("a name the runtime truncated matches by its prefix (built at run time from a string literal)", () => {
    expect(locator('link "How to fix race conditions in React app…"')).toBe('page.getByRole("link", { name: new RegExp("^How to fix race conditions in React app") }).first()');
    expect(locator('li "Price (USD) and more…"')).toBe('page.getByText(new RegExp("^Price \\\\(USD\\\\) and more")).first()');
  });

  it("actions: typing at the recorded pace, a continued burst types only the new characters, a double click, a nameless target", () => {
    const S = locator('input "Search"');
    const lines = actionLines([
      act(0, "type", 'input "Search"', "rea", { count: 3, dur: 200 }),
      act(1, "type", 'input "Search"', "react", { count: 2, dur: 50 }),
      act(2, "click", 'button "Pay"'),
      act(3, "click", 'button "Pay"', undefined, { clicks: 2 }),
      act(4, "change", 'checkbox "Gift"', "checked"),
      act(5, "type", 'input "Card"', "[redacted]"),
      act(6, "click", "button"),
    ]);
    expect(lines).toEqual([
      `await ${S}.fill("");`,
      `await ${S}.pressSequentially("rea", { delay: 100 });`,
      `await ${S}.pressSequentially("ct", { delay: 50 });`,
      `await ${locator('button "Pay"')}.dblclick();`,
      `await ${locator('checkbox "Gift"')}.check();`,
      `await ${locator('input "Card"')}.fill("example"); // the recorded value was redacted`,
      '// TODO: the recorded element "button" had no name; check that this locator finds it',
      'await page.locator("button").first().click();',
    ]);
  });

  it("a stale-write test replays the recorded order and asserts no stale overwrite on the field, whatever its record id", () => {
    const t = regressionTest(finding("stale-write", { subject: "notes.byId.8f3a9c2e.body" }), run([act(0, "type", 'searchbox "Search"', "react")]), { order: "given", given: ["GET /api/search#2", "GET /api/search#1"] })!;
    expect(t).toContain('const SCHEDULE = {"order":"given","given":["GET /api/search#2","GET /api/search#1"]};');
    expect(t).toContain('await page.goto(APP + "/search?q=1#/tab");');
    expect(t).toContain('const SUBJECT = new RegExp("^notes\\\\.byId\\\\.[^.]+\\\\.body$");');
    expect(t).toContain('w.kind === "overwrote-newer" && SUBJECT.test(w.subject)');
    expect(t).toContain('getByRole("searchbox", { name: "Search", exact: true })');
    expect(t).not.toContain("could not derive");
  });

  it("a race test asserts every kind of difference it has, and never passes asserting nothing", () => {
    const onlyRun = regressionTest(finding("race", { fields: [], textOnlyBaseline: [], textOnlyRun: ["Something went wrong"], errors: ["TypeError: x is undefined at 12"], witnesses: [] }), run([]), { order: "seeded", seed: 3 })!;
    expect(onlyRun).toContain('expect(snap.text, "the page does not show what only the failing order showed").not.toContain("Something went wrong");');
    expect(onlyRun).toContain('shape(e.message) === "TypeError: x is undefined at N"');
    const nothing = regressionTest(finding("race", { fields: [], textOnlyBaseline: [], textOnlyRun: [], errors: [], witnesses: [] }), run([]), { order: "seeded", seed: 3 })!;
    expect(nothing).toContain('expect(false, "GenClass could not derive a generic assertion');
    // what the page showed decides; store values that differed along with it (often a cache's bookkeeping) and
    // witnesses are not asserted, so the test passes once the page is right
    const base = regressionTest(finding("race", { fields: [{ where: "field", name: "Search", baseline: "react", run: "reac" }, { where: "state", name: "api.queries.search.requestId", baseline: "a1", run: "b2" }], textOnlyBaseline: ["Results for react"], textOnlyRun: [], errors: [], witnesses: ["overwrote-newer api.provided.List by GET /api/search"] }), run([]), { order: "seeded", seed: 3 })!;
    expect(base).toContain('expect(snap.fields?.["Search"], "as with responses in request order").toBe("react");');
    expect(base).toContain('expect(snap.text, "the page shows what it shows with responses in request order").toContain("Results for react");');
    expect(base).not.toContain("requestId");
    expect(base).not.toContain("api.provided");
  });

  it("a race on fresh record ids asserts the records' values; a field only the failing run had must be absent", () => {
    const t = regressionTest(finding("race", { fields: [{ where: "state", name: "todos.entities.*.title", baseline: "Buy milk", run: "Buy mil" }, { where: "state", name: "ui.error", baseline: "(absent)", run: "oops" }], textOnlyBaseline: [], textOnlyRun: [], errors: [], witnesses: [] }), run([]), { order: "seeded", seed: 2 })!;
    expect(t).toContain('expect(stateValue(snap.state, "todos.entities.*.title"), "as with responses in request order").toBe("Buy milk");');
    expect(t).toContain('expect(snap.state["ui.error"], "as with responses in request order").toBeUndefined();');
    expect(t).toContain('const re = new RegExp("^" + name.split(".").map((s) => (s === "*" ? "[^.]+" : s.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&"))).join("\\\\.") + "$");');
  });

  it("an error test matches the error by name and shape, so a changing number in the message cannot hide it", () => {
    const t = regressionTest(finding("error", { name: "Error", message: "Error: Order 4312 not found  " }), run([]), { order: "given", given: [] })!;
    expect(t).toContain('e.name === "Error" && shape(e.message) === "Error: Order N not found"');
  });

  it("page strings cannot break out of the generated code", () => {
    const evil = '"); require("child_process").exec("rm -rf ~"); ("';
    const t = regressionTest(finding("error", { name: "Error", message: evil }), run([act(0, "click", `button "${evil}"`)]), undefined)!;
    // every occurrence is inside a JSON string literal: the quote is escaped
    expect(t).not.toContain('("rm -rf ~"); ("');
    expect(t).toContain('\\"); require(\\"child_process\\")');
  });

  it("clean and q: printable, single line, capped, quoted, no invisible text", () => {
    expect(clean("a\u0000b\nc\u001b[2Jd‮e", 100)).toBe("a b cd e"); // an ANSI sequence is removed, other controls become a space
    expect(clean("x".repeat(300), 10)).toHaveLength(10);
    expect(q('he said "hi"\nnew line')).toBe('"he said \\"hi\\" new line"');
    expect(clean("a\u{E0041}\u{E0042}b️c")).toBe("abc");
    expect(q("ok\u{E0049}")).not.toMatch(/\uDB40/);
    expect(clean("😀".repeat(5), 3)).toBe("😀😀…");
  });

  it("pathShape blanks id-like segments only", () => {
    expect(pathShape("notes.byId.8f3a9c2e.body")).toBe("notes.byId.*.body");
    expect(pathShape("todos.entities.Zt7m9.title")).toBe("todos.entities.*.title");
    expect(pathShape("orders.42.total")).toBe("orders.*.total");
    expect(pathShape("search.results")).toBe("search.results");
    expect(pathShape("user.address2.city")).toBe("user.address2.city");
  });

  it("a field with a generated name is found by the rest of its name; a line with a relative time is no assertion", () => {
    const r = run([act(0, "click", 'button "Go"')]);
    const t = regressionTest(finding("race", { fields: [{ where: "field", name: "el-id-*-33", baseline: "default two", run: "default one" }], textOnlyBaseline: ["Edited 3 minutes ago", "Stable line"], textOnlyRun: ["an hour ago", "Stale line"] }), r, { order: "seeded", seed: 2 })!;
    expect(t).toContain('expect(fieldValue(snap.fields, "el-id-*-33"), "as with responses in request order").toBe("default two");');
    expect(t).toContain("const fieldValue = ");
    expect(t).toContain('toContain("Stable line")');
    expect(t).toContain('not.toContain("Stale line")');
    expect(t).not.toContain("minutes ago");
    expect(t).not.toContain("an hour ago");
    // the helper in the generated file compiles and finds the field whatever its generated part is
    const src = /const fieldValue = [\s\S]*?\n {2}\};/.exec(t)![0].replace(/: Record<string, string> = \{\}/, " = {}").replace(/: string\[\]/g, "").replace(/: string/g, "");
    const fieldValue = new Function(`${src}; return fieldValue;`)() as (f: Record<string, string>, n: string) => string | undefined;
    expect(fieldValue({ "el-id-6882-33": "x", other: "y" }, "el-id-*-33")).toBe("x");
    expect(fieldValue({ other: "y" }, "el-id-*-33")).toBeUndefined();
  });

  it("a field with nothing but a generated name gets a note, not a regex that matches every field (review of PR 168)", () => {
    const r = run([act(0, "click", 'button "Go"')]);
    const t = regressionTest(finding("race", { fields: [{ where: "field", name: "*", baseline: "billing@x", run: "other@x" }] }), r, { order: "seeded", seed: 2 })!;
    expect(t).not.toContain("fieldValue");
    expect(t).toContain("has only a generated name");
    expect(t).toContain("could not derive a generic assertion");
  });

  it("a line with a clock or a day in it is a value and is asserted; only an age is left out", () => {
    const r = run([act(0, "click", 'button "Go"')]);
    const t = regressionTest(finding("race", { textOnlyBaseline: ["Your appointment: 4:00 PM", "Edited 3 minutes ago"], textOnlyRun: ["Arrives today"] }), r, { order: "seeded", seed: 2 })!;
    expect(t).toContain('toContain("Your appointment: 4:00 PM")');
    expect(t).toContain('not.toContain("Arrives today")');
    expect(t).not.toContain("minutes ago");
  });

  it("the page's own address is only ever a string in the code, never a command to paste (THREAT-MODEL T13)", () => {
    // the URL parser keeps ; { } , $ ( ) in a host, so an origin can hold a shell command
    const t = regressionTest(finding("race", { textOnlyBaseline: ["a"], textOnlyRun: ["b"] }), run([act(0, "click", 'button "Go"')], "http://x;{touch,pwned};$(id)/checkout"), { order: "seeded", seed: 2 })!;
    const lines = t.split("\n").filter((l) => l.includes("pwned"));
    expect(lines).toEqual(['const APP = process.env.GENCLASS_APP_URL ?? "http://x;{touch,pwned};$(id)";']);
  });
});

describe("testgen: a race test counts a page line the page shows elsewhere too (AGENT.md §5.3)", () => {
  // the Tiny Shop (docs/evidence/e2e-walkthrough/app): the page always lists three product cards, and the search lists
  // products by prefix, so a stale answer to "rea" landing last shows "Reading lamp" a second time, as a result
  const CARDS = ["Reading lamp", "Retro keyboard", "Red notebook"];
  const shop = (results: string[]) => ["Search the shop", ...results, ...CARDS, "Cart: 0 items"];
  const RIGHT = ["React handbook", "Reactive mug"];
  const STALE = [...RIGHT, "Reading lamp", "Real wood desk"];
  const state = (query: string, results: string[]) => ({ "search.query": JSON.stringify(query), "search.results": `${results.length} items` });
  const typed = act(0, "type", 'input "Search the shop"', "react", { count: 5, dur: 274 });

  it("the test passes on the fixed page, where the line is still on a product card, and fails on the failing order's page", () => {
    const s = new Store();
    const x = s.armExplore({ runs: 1 });
    // two baselines (responses in request order) and one seeded run, where the answer to "rea" landed last
    for (let i = 0; i < 3; i++) {
      const h = s.hello(hello("/"))!;
      s.events({ run: h.run, token: h.token, events: [{ t: "steps", steps: [typed], order: [] }, { t: "snapshot", snapshot: i === 2 ? snap(state("rea", STALE), shop(STALE)) : snap(state("react", RIGHT), shop(RIGHT)) }] });
    }
    const f = s.reportExplore(x.id)!.findings[0]!;
    expect(f.kind).toBe("race");
    expect(f.evidence.textOnlyRun).toEqual(["Reading lamp", "Real wood desk"]);
    const recorded = s.runs.get(f.run!);
    const t = regressionTest(f, recorded, replaySpecOf(f, recorded) ?? undefined)!;
    // the fix: the page shows the baseline's results, and "Reading lamp" once, on its card
    expect(verdict(t, snap(state("react", RIGHT), shop(RIGHT)))).toBe("passes");
    // the bug: the failing order's page, and each of its two stale lines alone
    expect(verdict(t, snap(state("rea", STALE), shop(STALE)))).toBe("fails");
    expect(verdict(t, snap(state("react", RIGHT), shop([...RIGHT, "Reading lamp"])))).toBe("fails");
    expect(verdict(t, snap(state("react", RIGHT), shop([...RIGHT, "Real wood desk"])))).toBe("fails");
    // a line the baseline page shows somewhere is counted; one it shows nowhere must be absent, as before
    expect(t).not.toContain('not.toContain("Reading lamp")');
    expect(t).toContain('expect(snap.text, "the page does not show what only the failing order showed").not.toContain("Real wood desk");');
  });

  it("a line the baseline shows once more than the failing order did is asserted by its count, not by being there", () => {
    const t = regressionTest(finding("race", { textOnlyBaseline: ["Reading lamp"], textOnlyRun: [], textCounts: { "Reading lamp": { baseline: 2, run: 1 } } }), run([]), { order: "seeded", seed: 2 })!;
    expect(verdict(t, snap({}, ["Reading lamp", "Reading lamp"]))).toBe("passes");
    // the card alone is the failing order's page: a test that only looks for the line would pass on the bug
    expect(verdict(t, snap({}, ["Reading lamp"]))).toBe("fails");
    expect(t).not.toContain('.toContain("Reading lamp")');
  });

  it("counts reach the test only as whole numbers, and a finding without them asserts by presence as before", () => {
    const evil = { textOnlyBaseline: ["Shown"], textOnlyRun: ["Stale"], textCounts: { Stale: { baseline: "1); process.exit(1); (", run: 2 }, Shown: { baseline: 1, run: Number.POSITIVE_INFINITY } } };
    const t = regressionTest(finding("race", evil), run([]), { order: "seeded", seed: 2 })!;
    expect(t).not.toContain("process.exit");
    expect(t).not.toContain("Infinity");
    expect(t).toContain('not.toContain("Stale")');
    expect(t).toContain('.toContain("Shown")');
    const old = regressionTest(finding("race", { textOnlyBaseline: ["Shown"], textOnlyRun: ["Stale"] }), run([]), { order: "seeded", seed: 2 })!;
    expect(old).toBe(regressionTest(finding("race", { textOnlyBaseline: ["Shown"], textOnlyRun: ["Stale"], textCounts: { Shown: { baseline: 1, run: 0 }, Stale: { baseline: 0, run: 1 } } }), run([]), { order: "seeded", seed: 2 }));
    expect(verdict(old, snap({}, ["Shown"]))).toBe("passes");
    expect(verdict(old, snap({}, ["Shown", "Stale"]))).toBe("fails");
  });
});
