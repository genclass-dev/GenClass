// What GenClass could record of a test, worked out from the pages it went through (src/loads.ts): the last page never
// decides for the others, in either order.

import { describe, expect, it } from "vitest";
import { AGENT, recorderOf, type PageLoad } from "../src/loads.js";

/** A page that was recorded and sent requests; `over` changes what it says. */
const page = (over: Partial<PageLoad> = {}): PageLoad => ({ origin: "http://app.test", mode: "observe", model: { state: "off" }, agent: null, recorded: true, sent: true, ...over });
const failed = (over: Partial<PageLoad> = {}): PageLoad => page({ agent: "boom", recorded: false, sent: false, ...over });
const never = failed({ mode: null, model: null, agent: AGENT.notStarted });

describe("loads: one answer for the pages of a test", () => {
  it("no page at all: GenClass did not run", () => {
    expect(recorderOf([], 0)).toEqual({ mode: null, model: null, agent: AGENT.notLoaded, recorded: 0 });
    // requests the test sent itself, or a page it could not run on: that is the reason, not who sent them
    expect(recorderOf([], 3)).toMatchObject({ agent: AGENT.notLoaded });
  });

  it("every page recorded", () => {
    expect(recorderOf([page(), page({ model: { state: "ready" } })], 4)).toEqual({ mode: "observe", model: { state: "ready" }, agent: null, recorded: 2 });
  });

  it("a page that could not be recorded is what it says, wherever it came, and the first of several reasons", () => {
    for (const loads of [[failed(), page()], [page(), failed()], [page(), failed(), page()]]) expect(recorderOf(loads, 1)).toMatchObject({ agent: "boom", recorded: loads.length - 1 });
    expect(recorderOf([page(), page({ agent: AGENT.hooksHeld }), failed()], 0)).toMatchObject({ agent: AGENT.hooksHeld, recorded: 2 });
    expect(recorderOf([failed()], 0)).toEqual({ mode: "observe", model: { state: "off" }, agent: "boom", recorded: 0 });
  });

  it("the mode and the model are the last started page's", () => {
    expect(recorderOf([page({ model: { state: "ready" } }), page({ mode: "guard", model: { state: "loading" } })], 0)).toMatchObject({ mode: "guard", model: { state: "loading" } });
    expect(recorderOf([page({ model: { state: "ready" } }), never], 0)).toMatchObject({ mode: "observe", model: { state: "ready" }, agent: AGENT.notStarted, recorded: 1 });
    expect(recorderOf([never], 0)).toMatchObject({ mode: null, model: null });
  });

  it("chaos held requests and no page recorded one: they came from where nothing is recorded; a page's own reason comes first", () => {
    const silent = page({ sent: false });
    expect(recorderOf([silent, silent], 2)).toMatchObject({ agent: AGENT.unseen, recorded: 2 });
    expect(recorderOf([silent, page()], 2)).toMatchObject({ agent: null });
    expect(recorderOf([silent], 0)).toMatchObject({ agent: null });
    expect(recorderOf([silent, failed()], 2)).toMatchObject({ agent: "boom" });
  });
});
