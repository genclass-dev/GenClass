// The part of the fixture that runs in the page (src/page.ts), run here in Node with stand-ins for the few globals it
// reads: what it hands over about the page it is in and its recorder (the agent entry), when it does, where it leaves
// without a word, and when it says that it cannot see React's state. The real thing in a real page is test/e2e.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT } from "../src/loads.js";
import { genclassPageScript, type PageScriptConfig } from "../src/page.js";

type Item = Record<string, unknown>;
interface Api {
  collect(): Item;
  settled(): Promise<Item>;
}

const g = globalThis as unknown as Record<string, unknown>;
const NAMES = ["window", "document", "location", "navigator", "addEventListener", "EventTarget", "GENCLASS_CONFIG", "GenClass", "__GENCLASS_PLAYWRIGHT__", "__REACT_DEVTOOLS_GLOBAL_HOOK__", "__take"];
let saved: Record<string, PropertyDescriptor | undefined> = {};
let dir = "";
let items: Item[] = [];
let leave: (() => void)[] = [];
/** The runtime's listeners, by event: what the page script subscribed to. */
let listeners: Record<string, ((v?: unknown) => void)[]> = {};
const put = (name: string, value: unknown): void => void Object.defineProperty(g, name, { configurable: true, writable: true, value });

/** A directory with an agent entry of its own, as the base the page script loads it from. */
function entryAt(name: string, source: string): string {
  mkdirSync(join(dir, name));
  writeFileSync(join(dir, name, "agent.js"), source);
  return `${pathToFileURL(join(dir, name)).href}/`;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "genclass-page-"));
  writeFileSync(join(dir, "agent.js"), "export function connectAgent() { return { reason: null, witnesses: () => [] }; }\n");
  saved = Object.fromEntries(NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(g, n)]));
  items = [];
  leave = [];
  g.window = g;
  g.top = g;
  g.document = { createElement: () => ({ dataset: {} }) };
  g.location = { protocol: "http:", origin: "http://app.test" };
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
function runtime(react: { renderers: number; tapped: number } | null | undefined, over: Record<string, unknown> = {}): Record<string, unknown> {
  listeners = {};
  const rt: Record<string, unknown> = {
    mode: "observe",
    status: { state: "off" },
    on: (type: string, fn: () => void) => {
      (listeners[type] ??= []).push(fn);
      return () => undefined;
    },
    ...over,
  };
  if (react !== undefined) rt.discoveryStats = () => ({ react, redux: null });
  return rt;
}

function start(rt: Record<string, unknown> | null, base = `${pathToFileURL(dir).href}/`): Api {
  const cfg: PageScriptConfig = { base, model: false, agentUrl: "http://127.0.0.1:9", binding: "__take" };
  genclassPageScript(cfg, () => void (g.GenClass = { runtime: rt }));
  return g.__GENCLASS_PLAYWRIGHT__ as Api;
}

/** Another document: what the browser gives anew at a navigation. */
function navigate(): void {
  delete g.__GENCLASS_PLAYWRIGHT__;
  delete g.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  items = [];
  leave = [];
}

/** React's renderer as it reports itself to the DevTools hook: the property its hooks go through is `held` by an accessor or not. */
function hook(held: boolean, key: "H" | "current" = "H"): void {
  const ref = held ? Object.defineProperty({}, key, { configurable: true, get: () => null, set: () => undefined }) : { [key]: null };
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map([[1, { currentDispatcherRef: ref }]]) };
}

/** What was said about the recorder, without the document it is about. */
const said = (): Item[] => items.filter((x) => x.t === "agent").map(({ reason, recorded }) => ({ reason, recorded }));
const microtasks = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe("page: what a page says about itself", () => {
  it("carries its document and its origin, the same in every item and other than the next document's", async () => {
    const api = start(runtime(null));
    const end = await api.settled();
    const own = items.filter((x) => x.t === "status" || x.t === "agent");
    expect(own.length).toBeGreaterThanOrEqual(2);
    expect(end.doc).toMatch(/^\d+\.\d+\.\d+$/);
    for (const x of own) expect(x).toMatchObject({ doc: end.doc, origin: "http://app.test" });
    expect(end).toMatchObject({ origin: "http://app.test", mode: "observe", model: { state: "off" }, agent: null, recorded: true, serviceWorker: false });
    navigate();
    expect((await start(runtime(null)).settled()).doc).not.toBe(end.doc);
  });

  it("the mode, the model's state and whether a service worker controls it: at the start, on every change and when it goes away", async () => {
    const status = (): Item[] => items.filter((x) => x.t === "status");
    put("navigator", { serviceWorker: { controller: {} } });
    const rt = runtime(null, { status: { state: "loading", model: "rt", version: "2", device: "wasm", other: 1 } });
    const api = start(rt);
    expect(status()).toEqual([expect.objectContaining({ mode: "observe", model: { state: "loading", name: "rt", version: "2", device: "wasm" }, serviceWorker: true })]);
    await api.settled();
    rt.status = { state: "ready" };
    for (const fn of listeners.status) fn();
    for (const fn of leave) fn();
    const ready = expect.objectContaining({ model: { state: "ready" }, serviceWorker: true });
    expect(status().slice(1)).toEqual([ready, ready]);
    // a page that may not even be asked about its workers says there is none
    navigate();
    put("navigator", {
      get serviceWorker() {
        throw new Error("The operation is insecure.");
      },
    });
    expect(await start(runtime(null)).settled()).toMatchObject({ serviceWorker: false });
    expect(status()[0]).toMatchObject({ serviceWorker: false });
  });
});

describe("page: where it leaves without a word", () => {
  const quiet = (name: string): void => {
    expect(start(runtime(null)), name).toBeUndefined();
    expect(items, name).toEqual([]);
    expect(g.GENCLASS_CONFIG, name).toBeUndefined();
  };

  it("in an iframe, on a page that is not http(s), and where another install already is", () => {
    g.top = {};
    quiet("iframe");
    g.top = g;
    for (const protocol of ["about:", "data:", "file:", "chrome-extension:"]) {
      g.location = { protocol, origin: "null" };
      quiet(protocol);
    }
    g.location = { protocol: "https:", origin: "https://app.test" };
    const there = {};
    g.__GENCLASS_PLAYWRIGHT__ = there;
    start(runtime(null));
    expect(g.__GENCLASS_PLAYWRIGHT__).toBe(there);
    expect(items).toEqual([]);
  });

  it("in a document that is not HTML: no element of an XML feed or an SVG image has a dataset, and some cannot be made at all", () => {
    g.document = { createElement: () => ({}) };
    quiet("an element without a dataset");
    g.document = {
      createElement: () => {
        throw new Error("InvalidCharacterError");
      },
    };
    quiet("no element");
  });

  it("with JavaScript turned off: this script still runs, and no listener is ever called", () => {
    put(
      "EventTarget",
      class {
        addEventListener(): void {}
        dispatchEvent(): boolean {
          return true;
        }
      },
    );
    quiet("no listener is called");
  });
});

describe("page: the agent entry", () => {
  it("collect() answers at once, settled() when the entry has loaded", async () => {
    const api = start(runtime(null));
    expect(api.collect()).toMatchObject({ mode: "observe", agent: AGENT.notLoaded, recorded: false });
    expect(await api.settled()).toMatchObject({ mode: "observe", agent: null, recorded: true });
    expect(said()).toEqual([{ reason: null, recorded: true }]);
  });

  it("settled() answers when the entry could not be loaded, could not connect or threw, with the reason", async () => {
    const cases: [string, string, unknown][] = [
      ["nowhere", `${pathToFileURL(dir).href}/nowhere/`, expect.stringContaining("agent.js")],
      ["another file", entryAt("other", "export const nothing = 1;\n"), "no-connectAgent"],
      ["refused", entryAt("refused", "export function connectAgent() { return { reason: 'not-dev-host', witnesses: () => [] }; }\n"), "not-dev-host"],
      ["thrown", entryAt("thrown", "export function connectAgent() { throw new Error('boom'); }\n"), "boom"],
    ];
    for (const [name, base, reason] of cases) {
      navigate();
      expect(await start(runtime(null), base).settled(), name).toMatchObject({ mode: "observe", agent: reason, recorded: false });
      expect(said(), name).toEqual([{ reason, recorded: false }]);
    }
  });

  it("a runtime that never started, or threw: said at once, with its message", async () => {
    expect(await start(null).settled()).toMatchObject({ mode: null, model: null, agent: AGENT.notStarted, recorded: false });
    expect(said()).toEqual([{ reason: AGENT.notStarted, recorded: false }]);
    navigate();
    genclassPageScript({ base: "/x/", model: false, agentUrl: "http://127.0.0.1:9", binding: "__take" }, () => {
      throw new Error("Unexpected token");
    });
    expect(g.__GENCLASS_PLAYWRIGHT__).toBeUndefined();
    expect(said()).toEqual([{ reason: `${AGENT.notStarted}: Unexpected token`, recorded: false }]);
  });

  it("the page's own off switch: the runtime is there and watches nothing", async () => {
    const api = start(runtime(null, { telemetry: { reason: "kill-switch" } }));
    expect(await api.settled()).toMatchObject({ mode: "observe", model: { state: "off" }, agent: AGENT.switchedOff, recorded: false });
    expect(items.map((x) => x.t)).toEqual(["status", "agent"]);
    expect(said()).toEqual([{ reason: AGENT.switchedOff, recorded: false }]);
    // telemetry that is off for another reason (the fixture always turns it off) is no off switch
    navigate();
    expect(await start(runtime(null, { telemetry: { reason: "option" } })).settled()).toMatchObject({ agent: null, recorded: true });
  });
});

describe("page: React's hooks held by something else", () => {
  it("a renderer this runtime could not tap, behind an accessor: said as soon as it is seen, once", async () => {
    for (const key of ["H", "current"] as const) {
      navigate();
      hook(true, key);
      const api = start(runtime({ renderers: 1, tapped: 0 }));
      expect(await api.settled(), key).toMatchObject({ agent: AGENT.hooksHeld, recorded: true });
      for (const fn of leave) fn();
      api.collect();
      expect(said(), key).toEqual([{ reason: AGENT.hooksHeld, recorded: true }]);
    }
  });

  it("React comes later than the recorder: said after the runtime's next event, so a page the test closes itself has said it", async () => {
    const react = { renderers: 0, tapped: 0 };
    const api = start(runtime(react));
    await api.settled();
    expect(said()).toEqual([{ reason: null, recorded: true }]);
    react.renderers = 1;
    hook(true);
    // a burst of events is one look
    for (let i = 0; i < 3; i++) for (const fn of listeners.event) fn();
    await microtasks();
    // nobody asked the page, and it is not going away
    expect(said()).toEqual([{ reason: null, recorded: true }, { reason: AGENT.hooksHeld, recorded: true }]);
    // what held them lets go and this runtime gets them: said too, and from then on there is nothing left to ask
    react.tapped = 1;
    for (const fn of listeners.event) fn();
    await microtasks();
    react.tapped = 0;
    for (const fn of leave) fn();
    expect(said().slice(2)).toEqual([{ reason: null, recorded: true }]);
    expect(api.collect()).toMatchObject({ agent: null, recorded: true });
  });

  it("an entry that did not load keeps its own reason, whatever holds React's hooks", async () => {
    hook(true);
    const api = start(runtime({ renderers: 1, tapped: 0 }), `${pathToFileURL(dir).href}/nowhere/`);
    await api.settled();
    for (const fn of leave) fn();
    expect(said()).toEqual([{ reason: expect.stringContaining("agent.js"), recorded: false }]);
  });

  it("not said when the tap is in place, without React, for a React that has no such property, or for a runtime that does not tell", async () => {
    const cases: [string, Record<string, unknown>, () => void][] = [
      ["tapped", runtime({ renderers: 1, tapped: 1 }), () => hook(true)],
      ["no React on the page", runtime({ renderers: 0, tapped: 0 }), () => void 0],
      ["discovery is off", runtime(null), () => hook(true)],
      ["an older runtime", runtime(undefined), () => hook(true)],
      ["nobody holds it", runtime({ renderers: 1, tapped: 0 }), () => hook(false)],
      ["renderers without the property", runtime({ renderers: 2, tapped: 0 }), () => void (g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map([[1, {}], [2, null]]) })],
      ["no hook to read", runtime({ renderers: 1, tapped: 0 }), () => void 0],
      ["a hook of another shape", runtime({ renderers: 1, tapped: 0 }), () => void (g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: { size: 1 } })],
    ];
    for (const [name, rt, setUp] of cases) {
      navigate();
      setUp();
      expect((await start(rt).settled()).agent, name).toBeNull();
      for (const fn of leave) fn();
      expect(said(), name).toEqual([{ reason: null, recorded: true }]);
    }
  });
});
