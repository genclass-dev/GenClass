// What GenClass could record of a test, worked out from the pages it went through (src/loads.ts): the last page never
// decides for the others, in either order; a page of another site is named and no more; a page that was only passed
// through says nothing.

import { describe, expect, it } from "vitest";
import { AGENT, BRIEF_MS, originOf, recorderOf, type PageLoad } from "../src/loads.js";

const APP = "http://app.test";
const DOCS = "https://docs.other.test";
const BLOCKED = "Failed to fetch dynamically imported module: http://app.test/__genclass__/agent.js";
/** A page that was recorded, open for 100 ms from `from`; `over` changes what it says. */
const page = (from: number, over: Partial<PageLoad> = {}): PageLoad => ({ origin: APP, mode: "observe", model: { state: "off" }, agent: null, recorded: true, from, to: from + 100, ...over });
const blocked = (from: number, over: Partial<PageLoad> = {}): PageLoad => page(from, { agent: BLOCKED, recorded: false, ...over });
/** The same whatever order the pages are given in: `from` says which came first. */
const both = (loads: PageLoad[], baseURL?: string): ReturnType<typeof recorderOf> => {
  const one = recorderOf(loads, baseURL);
  expect(recorderOf([...loads].reverse(), baseURL)).toEqual(one);
  return one;
};

describe("loads: one answer for the pages of a test", () => {
  it("no page at all: GenClass did not run", () => {
    expect(recorderOf([])).toEqual({ mode: null, model: null, agent: AGENT.notLoaded, recorded: 0, elsewhere: null });
  });

  it("every page recorded", () => {
    expect(both([page(0), page(200, { model: { state: "ready" } })])).toEqual({ mode: "observe", model: { state: "ready" }, agent: null, recorded: 2, elsewhere: null });
  });

  it("a page of the app that kept the recorder out is what it says, whether it came first or last", () => {
    for (const loads of [[blocked(0), page(200)], [page(0), blocked(200)], [page(0), blocked(200), page(400)]]) {
      expect(both(loads)).toMatchObject({ agent: BLOCKED, recorded: loads.length - 1, elsewhere: null });
    }
    // of several reasons, the first that says why
    expect(both([page(0), page(200, { agent: AGENT.notLoaded, recorded: false, to: 200 + BRIEF_MS }), blocked(5000), page(9000, { agent: AGENT.hooksHeld })]).agent).toBe(BLOCKED);
    expect(both([page(0, { agent: AGENT.hooksHeld }), blocked(200)])).toMatchObject({ agent: AGENT.hooksHeld, recorded: 1 });
  });

  it("nothing recorded anywhere: why, and 0", () => {
    expect(both([blocked(0), blocked(200, { origin: DOCS, agent: "other" })])).toEqual({ mode: "observe", model: { state: "off" }, agent: BLOCKED, recorded: 0, elsewhere: DOCS });
    // the one page is another site's, by the baseURL: there is nothing else to speak of
    expect(both([blocked(0, { origin: DOCS })], APP)).toMatchObject({ agent: BLOCKED, recorded: 0, elsewhere: null });
  });
});

describe("loads: a page of another site", () => {
  it("that kept the recorder out is named, and the app's pages stay checked", () => {
    expect(both([page(0), blocked(200, { origin: DOCS })])).toEqual({ mode: "observe", model: { state: "off" }, agent: null, recorded: 1, elsewhere: DOCS });
    // there and back: a payment page between two of the app's
    expect(both([page(0), blocked(200, { origin: DOCS }), page(400)])).toMatchObject({ agent: null, recorded: 2, elsewhere: DOCS });
    // the app's own fault comes first, and the other is still named
    expect(both([blocked(0), blocked(200, { origin: DOCS }), page(400)])).toMatchObject({ agent: BLOCKED, recorded: 1, elsewhere: DOCS });
  });

  it("the app is where the baseURL is when the test went there, else where it began, and wherever something was recorded", () => {
    // a sign-in page first, then the app
    const signIn = [blocked(0, { origin: DOCS }), page(200)];
    expect(both(signIn, `${APP}/shop/`)).toMatchObject({ agent: null, elsewhere: DOCS });
    expect(both(signIn)).toMatchObject({ agent: BLOCKED, elsewhere: null });
    // a baseURL the test never opened says nothing
    expect(both(signIn, "http://127.0.0.1:3000")).toMatchObject({ agent: BLOCKED, elsewhere: null });
    // recorded there once: a page of the app like the rest
    expect(both([page(0), page(200, { origin: DOCS }), blocked(400, { origin: DOCS })])).toMatchObject({ agent: BLOCKED, recorded: 2, elsewhere: null });
    // the origin is the whole of it: another port or scheme is another site
    expect(both([page(0), blocked(200, { origin: "http://app.test:8080" })])).toMatchObject({ agent: null, elsewhere: "http://app.test:8080" });
  });

  it("the mode and the model are the last of the app's own pages'", () => {
    expect(both([page(0, { model: { state: "ready" } }), page(200, { model: { state: "loading" } }), blocked(400, { origin: DOCS, model: { state: "failed" } })])).toMatchObject({ model: { state: "loading" } });
    // the page of the app on which the runtime did not start has none
    expect(both([page(0, { model: { state: "ready" } }), page(200, { mode: null, model: null, agent: AGENT.notStarted, recorded: false })])).toMatchObject({ mode: "observe", model: { state: "ready" }, agent: AGENT.notStarted });
  });

  it("one that did not say where it is has no name", () => {
    expect(both([page(0), blocked(200, { origin: "" })])).toMatchObject({ agent: null, elsewhere: null });
  });
});

describe("loads: a page left before its recorder had loaded", () => {
  const passed = (from: number, ms: number): PageLoad => page(from, { agent: AGENT.notLoaded, recorded: false, to: from + ms });

  it("a redirect or a click straight through says nothing; one that stayed open says it was not recorded", () => {
    expect(both([passed(0, 80), page(200)])).toMatchObject({ agent: null, recorded: 1 });
    expect(both([page(0), passed(200, BRIEF_MS - 1)])).toMatchObject({ agent: null, recorded: 1 });
    expect(both([page(0), passed(200, BRIEF_MS)])).toMatchObject({ agent: AGENT.notLoaded, recorded: 1 });
    expect(both([passed(0, BRIEF_MS), page(5000)])).toMatchObject({ agent: AGENT.notLoaded, recorded: 1 });
  });

  it("when it was all there was, nothing was recorded", () => {
    expect(both([passed(0, 10)])).toEqual({ mode: "observe", model: { state: "off" }, agent: AGENT.notLoaded, recorded: 0, elsewhere: null });
    expect(both([passed(0, 10), passed(50, 10)])).toMatchObject({ agent: AGENT.notLoaded, recorded: 0 });
  });
});

describe("loads: originOf", () => {
  it("an address's origin; null for none", () => {
    expect(originOf("http://App.test:80/a?b#c")).toBe("http://app.test");
    expect(originOf("https://app.test:8443/")).toBe("https://app.test:8443");
    expect(originOf("about:blank")).toBe("null");
    for (const none of ["", undefined, "/api", "nonsense"]) expect(originOf(none)).toBeNull();
  });
});
