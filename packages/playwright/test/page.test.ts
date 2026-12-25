// The part of the fixture that runs in the page (src/page.ts), run here in Node with stand-ins for the few globals it
// reads: what it hands over about the agent entry, when it does, and when it says that it cannot see React's state.
// The real thing in a real page is test/e2e.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { genclassPageScript, type PageScriptConfig } from "../src/page.js";

type Item = Record<string, unknown>;
interface Api {
  collect(): Item;
  settled(): Promise<Item>;
}

const g = globalThis as unknown as Record<string, unknown>;
const NAMES = ["window", "document", "location", "addEventListener", "GENCLASS_CONFIG", "GenClass", "__GENCLASS_PLAYWRIGHT__", "__REACT_DEVTOOLS_GLOBAL_HOOK__", "__take"];
let saved: Record<string, PropertyDescriptor | undefined> = {};
let dir = "";
let items: Item[] = [];
let leave: (() => void)[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "genclass-page-"));
  writeFileSync(join(dir, "agent.js"), "export function connectAgent() { return { reason: null, witnesses: () => [] }; }\n");
  saved = Object.fromEntries(NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(g, n)]));
  items = [];
  leave = [];
  g.window = g;
  g.top = g;
  g.document = { createElement: () => ({ dataset: {} }) };
  g.location = { protocol: "http:" };
  g.addEventListener = (type: string, fn: () => void) => void (type === "pagehide" && leave.push(fn));
  g.__take = (item: Item) => void items.push(item);
});
afterEach(() => {
  delete g.top;
  for (const n of NAMES) {
    const d = saved[n];
    if (d) Object.defineProperty(g, n, d);
    else delete g[n];
  }
  rmSync(dir, { recursive: true, force: true });
});

/** The runtime's React discovery as `discoveryStats()` reports it, and the runtime around it. */
function runtime(react: { renderers: number; tapped: number } | null | undefined): Record<string, unknown> {
  const rt: Record<string, unknown> = { mode: "observe", status: { state: "off" }, on: () => () => undefined };
  if (react !== undefined) rt.discoveryStats = () => ({ react, redux: null });
  return rt;
}

function start(rt: Record<string, unknown> | null, base = `${pathToFileURL(dir).href}/`): Api {
  const cfg: PageScriptConfig = { base, model: false, agentUrl: "http://127.0.0.1:9", binding: "__take" };
  genclassPageScript(cfg, () => void (g.GenClass = { runtime: rt }));
  return g.__GENCLASS_PLAYWRIGHT__ as Api;
}

/** React's renderer as it reports itself to the DevTools hook: the property its hooks go through is `held` by an accessor or not. */
function hook(held: boolean, key: "H" | "current" = "H"): void {
  const ref = held ? Object.defineProperty({}, key, { configurable: true, get: () => null, set: () => undefined }) : { [key]: null };
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map([[1, { currentDispatcherRef: ref }]]) };
}

describe("page: the agent entry", () => {
  it("collect() answers at once, settled() when the entry has loaded", async () => {
    const api = start(runtime(null));
    expect(api.collect()).toMatchObject({ mode: "observe", agent: "not-loaded" });
    expect(await api.settled()).toMatchObject({ mode: "observe", agent: null });
    expect(items.filter((x) => x.t === "agent")).toEqual([{ t: "agent", ok: true, reason: null }]);
  });

  it("settled() answers when the entry could not be loaded, and at once when the runtime never started", async () => {
    const api = start(runtime(null), `${pathToFileURL(dir).href}/nowhere/`);
    await api.settled();
    expect(items.filter((x) => x.t === "agent")).toEqual([{ t: "agent", ok: false, reason: expect.stringContaining("agent.js") }]);
    delete g.__GENCLASS_PLAYWRIGHT__;
    expect(await start(null).settled()).toMatchObject({ mode: null, model: null, agent: "not-loaded" });
  });
});

describe("page: React's hooks held by something else", () => {
  const WHY = "something else on the page holds React's hooks, so this runtime cannot tell which response wrote React's state (if the app starts GenClass itself, update the @genclass/runtime these tests use)";

  it("a renderer this runtime could not tap, behind an accessor: said at the end and when the page goes away", async () => {
    for (const key of ["H", "current"] as const) {
      delete g.__GENCLASS_PLAYWRIGHT__;
      items = [];
      leave = [];
      hook(true, key);
      const api = start(runtime({ renderers: 1, tapped: 0 }));
      expect((await api.settled()).agent, key).toBe(WHY);
      for (const fn of leave) fn();
      expect(items.filter((x) => x.t === "agent"), key).toEqual([{ t: "agent", ok: true, reason: null }, { t: "agent", ok: false, reason: WHY }]);
    }
  });

  it("not said when the tap is in place, without React, for a React that has no such property, or for a runtime that does not tell", async () => {
    const cases: [string, Record<string, unknown>, () => void][] = [
      ["tapped", runtime({ renderers: 1, tapped: 1 }), () => hook(true)],
      ["no React on the page", runtime({ renderers: 0, tapped: 0 }), () => void 0],
      ["discovery is off", runtime(null), () => hook(true)],
      ["an older runtime", runtime(undefined), () => hook(true)],
      ["nobody holds it", runtime({ renderers: 1, tapped: 0 }), () => hook(false)],
      ["a renderer without the property", runtime({ renderers: 1, tapped: 0 }), () => void (g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map([[1, {}]]) })],
      ["no hook to read", runtime({ renderers: 1, tapped: 0 }), () => void 0],
    ];
    for (const [name, rt, set] of cases) {
      delete g.__GENCLASS_PLAYWRIGHT__;
      delete g.__REACT_DEVTOOLS_GLOBAL_HOOK__;
      items = [];
      leave = [];
      set();
      expect((await start(rt).settled()).agent, name).toBeNull();
      for (const fn of leave) fn();
      expect(items.filter((x) => x.t === "agent"), name).toEqual([{ t: "agent", ok: true, reason: null }]);
    }
  });
});
