// The part of the fixture that runs in the page (src/page.ts), run here in Node with stand-ins for the few globals it
// reads: what it hands over about the page it is in and when it does, how it connects its recorder (the agent entry),
// where it leaves without a word, what it cannot see and says so, and how it starts in a window the app opened. The
// real thing in a real page is test/e2e.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT } from "../src/loads.js";
import { genclassPageScript, type PageScriptConfig, type RecorderExports } from "../src/page.js";

type Item = Record<string, unknown>;
interface Api {
  collect(): Item | null;
}

const g = globalThis as unknown as Record<string, unknown>;
const NAMES = ["window", "top", "document", "location", "navigator", "opener", "performance", "fetch", "addEventListener", "removeEventListener", "dispatchEvent", "EventTarget", "GENCLASS_CONFIG", "GenClass", "__GENCLASS_PLAYWRIGHT__", "__REACT_DEVTOOLS_GLOBAL_HOOK__", "__take"];
const AGENT_URL = "http://127.0.0.1:9";
const cfg: PageScriptConfig = { base: "/__genclass__/", model: false, agentUrl: AGENT_URL, binding: "__take" };
let saved: Record<string, PropertyDescriptor | undefined> = {};
let items: Item[] = [];
/** The page's listeners, by event. A document written anew has none left. */
let heard = new Map<string, ((e: unknown) => void)[]>();
/** The runtime's listeners, by event: what the page script subscribed to. */
let listeners: Record<string, ((v?: unknown) => void)[]> = {};
/** What the recorder saw so far. */
let witnesses: unknown[] = [];
const put = (name: string, value: unknown): void => void Object.defineProperty(g, name, { configurable: true, writable: true, value });

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(g, n)]));
  put("window", g);
  put("top", g);
  put("location", { protocol: "http:", origin: "http://app.test" });
  put("addEventListener", (type: string, fn: () => void) => void heard.set(type, [...(heard.get(type) ?? []), fn]));
  put("removeEventListener", (type: string, fn: () => void) => void heard.set(type, (heard.get(type) ?? []).filter((f) => f !== fn)));
  put("dispatchEvent", (e: Event) => {
    for (const fn of heard.get(e.type) ?? []) fn(e);
    return true;
  });
  put("__take", (item: Item) => void items.push(item));
  navigate();
});
afterEach(() => {
  vi.useRealTimers();
  for (const n of NAMES) {
    const d = saved[n];
    if (d) Object.defineProperty(g, n, d);
    else delete g[n];
  }
});

/** Another document: what the browser gives anew at a navigation. */
function navigate(): void {
  delete g.__GENCLASS_PLAYWRIGHT__;
  delete g.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  delete g.GENCLASS_CONFIG;
  put("document", { readyState: "loading", scripts: [], createElement: () => ({ dataset: {} }) });
  put("performance", { timeOrigin: 1000, getEntriesByName: (url: string) => (url.endsWith("/here.js") ? [{}] : []) });
  items = [];
  witnesses = [];
  heard = new Map();
}
const fire = (type: string): void => void (g.dispatchEvent as (e: Event) => boolean)(new Event(type));

/** The runtime, with its React discovery as `discoveryStats()` reports it. */
function runtime(react: { renderers: number; tapped: number } | null | undefined = null, over: Record<string, unknown> = {}): Record<string, unknown> {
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
const emit = (type: string, v?: unknown): void => {
  for (const fn of listeners[type] ?? []) fn(v);
};

const connected: RecorderExports["connectAgent"] = () => ({ reason: null, witnesses: () => witnesses });
function start(rt: Record<string, unknown> | null, connectAgent = connected): Api {
  genclassPageScript(cfg, () => void (g.GenClass = { runtime: rt }), () => ({ connectAgent }));
  return g.__GENCLASS_PLAYWRIGHT__ as Api;
}

/** React's renderer as it reports itself to the DevTools hook: the property its hooks go through is `held` by an accessor or not. */
function hook(held: boolean, key: "H" | "current" = "H"): void {
  const ref = held ? Object.defineProperty({}, key, { configurable: true, get: () => null, set: () => undefined }) : { [key]: null };
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { renderers: new Map([[1, { currentDispatcherRef: ref }]]) };
}

const pages = (): Item[] => items.filter((x) => x.t === "page");
/** What was said about the recording, without the document it is about. */
const said = (): Item[] => pages().map(({ agent, recorded }) => ({ agent, recorded }));
const microtasks = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

describe("page: what a page says about itself", () => {
  it("at the start, before a script of the app runs: its document and origin, the runtime and that everything is recorded", () => {
    const api = start(runtime());
    const state = { doc: "1000", origin: "http://app.test", mode: "observe", model: { state: "off" }, agent: null, recorded: true, sent: false, serviceWorker: false };
    expect(items).toEqual([{ t: "page", first: true, ...state }]);
    expect(api.collect()).toEqual(state);
    // the same document from then on, and only the first word is the first
    fire("pagehide");
    expect(items.slice(1)).toEqual([{ t: "page", first: false, ...state }]);
    navigate();
    put("performance", { timeOrigin: 2000 });
    expect(start(runtime()).collect()).toMatchObject({ doc: "2000" });
    // a test can take the clock away
    navigate();
    put("performance", undefined);
    expect(start(runtime()).collect()).toMatchObject({ doc: "", agent: null });
  });

  it("the runtime's configuration: observe, nothing sent, nothing shown, the model as chosen", () => {
    start(runtime());
    expect(g.GENCLASS_CONFIG).toEqual({ mode: "observe", telemetry: false, visual: false, analytics: false, devtools: false, report: "silent", model: false });
  });

  it("the runtime reads where its files are from a tag of its own, and the document has none afterwards", () => {
    let base: string | undefined;
    genclassPageScript(cfg, () => void ((base = (document.currentScript as HTMLScriptElement).dataset.base), (g.GenClass = { runtime: runtime() })), () => ({ connectAgent: connected }));
    expect(base).toBe("/__genclass__/");
    expect("currentScript" in document).toBe(false);
  });

  it("the model's state and whether a service worker controls it, on every change and when it goes away", () => {
    put("navigator", { serviceWorker: { controller: {} } });
    const rt = runtime(null, { status: { state: "loading", model: "rt", version: "2", device: "wasm", other: 1 } });
    start(rt);
    expect(pages()).toEqual([expect.objectContaining({ model: { state: "loading", name: "rt", version: "2", device: "wasm" }, serviceWorker: true })]);
    rt.status = { state: "ready" };
    emit("status");
    fire("pagehide");
    const ready = expect.objectContaining({ first: false, model: { state: "ready" }, serviceWorker: true });
    expect(pages().slice(1)).toEqual([ready, ready]);
    // a page that may not even be asked about its workers says there is none
    navigate();
    put("navigator", {
      get serviceWorker() {
        throw new Error("The operation is insecure.");
      },
    });
    expect(start(runtime()).collect()).toMatchObject({ serviceWorker: false });
  });

  it("the first request the runtime recorded, once: what else it records is none", () => {
    const api = start(runtime());
    for (const e of [{ kind: "op.end", data: { kind: "fetch" } }, { kind: "op.start", data: { kind: "ws" } }, { kind: "op.start" }, { kind: "action" }, null]) emit("event", e);
    expect(api.collect()).toMatchObject({ sent: false });
    expect(pages()).toHaveLength(1);
    emit("event", { kind: "op.start", data: { kind: "xhr" } });
    emit("event", { kind: "op.start", data: { kind: "fetch" } });
    expect(pages().slice(1)).toEqual([expect.objectContaining({ first: false, sent: true })]);
    navigate();
    start(runtime());
    emit("event", { kind: "op.start", data: { kind: "fetch" } });
    expect(pages()[1]).toMatchObject({ sent: true });
  });

  it("a mode the page's address asked for is set back to observe, and said", () => {
    const set: string[] = [];
    const rt = runtime(null, { mode: "heal", setMode: (m: string) => void (set.push(m), (rt.mode = m)) });
    start(rt);
    expect(set).toEqual(["observe"]);
    expect(pages()[0]).toMatchObject({ mode: "observe", overridden: "heal" });
    navigate();
    start(runtime(null, { setMode: () => expect.unreachable() }));
    expect(pages()[0]).not.toHaveProperty("overridden");
  });
});

describe("page: where it leaves without a word", () => {
  /** Nothing is started and nothing said. `answers`: it answers null when asked, so that nobody takes the page for one of the app's. */
  const quiet = (name: string, answers: boolean): void => {
    navigateKeepingDocument();
    const api = start(runtime());
    expect(api?.collect() ?? null, name).toBeNull();
    expect(api === undefined, name).toBe(!answers);
    expect(items, name).toEqual([]);
    expect(g.GENCLASS_CONFIG, name).toBeUndefined();
  };
  const navigateKeepingDocument = (): void => {
    const doc = g.document;
    navigate();
    put("document", doc);
  };

  it("in an iframe, on a page that is not http(s), and where another install already is", () => {
    put("top", {});
    quiet("iframe", false);
    Object.defineProperty(g, "top", {
      configurable: true,
      get() {
        throw new Error("Blocked a frame");
      },
    });
    quiet("a frame that may not look up", false);
    put("top", g);
    for (const protocol of ["about:", "data:", "file:", "chrome-extension:"]) {
      put("location", { protocol, origin: "null" });
      quiet(protocol, false);
    }
    put("location", { protocol: "https:", origin: "https://app.test" });
    const there = {};
    g.__GENCLASS_PLAYWRIGHT__ = there;
    start(runtime());
    expect(g.__GENCLASS_PLAYWRIGHT__).toBe(there);
    expect(items).toEqual([]);
  });

  it("in a document that is not HTML: no element of an XML feed or an SVG image has a dataset, and some cannot be made at all", () => {
    put("document", { createElement: () => ({}) });
    quiet("an element without a dataset", true);
    put("document", {
      createElement: () => {
        throw new Error("InvalidCharacterError");
      },
    });
    quiet("no element", true);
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
    quiet("no listener is called", true);
  });
});

describe("page: the recorder", () => {
  it("is connected with every hold off, and only its own address is answered in the page's place, for that call alone", async () => {
    const real = vi.fn(async (_u: unknown) => "the page's");
    put("fetch", real);
    let answers: Promise<unknown>[] = [];
    let options: unknown;
    const rt = runtime();
    start(rt, (given, o) => {
      expect(given).toBe(rt);
      options = o;
      const fetch = g.fetch as (u: unknown) => Promise<unknown>;
      answers = [fetch(`${AGENT_URL}/hello`), fetch(new URL(AGENT_URL)), fetch({ url: `${AGENT_URL}/x` }), fetch("/api"), fetch(`${AGENT_URL}99/other-port`)];
      return { reason: null, witnesses: () => [] };
    });
    expect(options).toEqual({ url: AGENT_URL, hold: false, anyHost: true, dom: false });
    expect(g.fetch).toBe(real);
    const [a, b, c, d, e] = await Promise.all(answers);
    for (const own of [a, b, c]) expect(await (own as Response).json()).toBeNull();
    expect([d, e]).toEqual(["the page's", "the page's"]);
    expect(real.mock.calls.map(([u]) => u)).toEqual(["/api", `${AGENT_URL}99/other-port`]);
  });

  it("one that could not run or connect: why, and that nothing was recorded; the page's fetch is its own again", () => {
    const real = (): void => undefined;
    put("fetch", real);
    const cases: [string, RecorderExports["connectAgent"], string][] = [
      ["refused", () => ({ reason: "not-dev-host", witnesses: () => [] }), "not-dev-host"],
      [
        "thrown",
        () => {
          throw new Error("boom");
        },
        "boom",
      ],
    ];
    for (const [name, connectAgent, agent] of cases) {
      navigate();
      const api = start(runtime(), connectAgent);
      expect(said(), name).toEqual([{ agent, recorded: false }]);
      hook(true);
      emit("event", null);
      fire("pagehide");
      expect(api.collect(), name).toMatchObject({ mode: "observe", agent, recorded: false });
      expect(g.fetch, name).toBe(real);
    }
  });

  it("a runtime that never started, or threw: said at once, with its message", () => {
    expect(start(null).collect()).toMatchObject({ mode: null, model: null, agent: AGENT.notStarted, recorded: false });
    expect(said()).toEqual([{ agent: AGENT.notStarted, recorded: false }]);
    navigate();
    delete g.GenClass;
    genclassPageScript(
      cfg,
      () => {
        throw new Error("Unexpected token");
      },
      () => expect.unreachable(),
    );
    expect(said()).toEqual([{ agent: `${AGENT.notStarted}: Unexpected token`, recorded: false }]);
    expect((g.__GENCLASS_PLAYWRIGHT__ as Api).collect()).toMatchObject({ mode: null, agent: `${AGENT.notStarted}: Unexpected token` });
  });

  it("the page's own off switch: the runtime is there and watches nothing", () => {
    const api = start(runtime(null, { telemetry: { reason: "kill-switch" } }), () => expect.unreachable());
    expect(api.collect()).toMatchObject({ mode: "observe", model: { state: "off" }, agent: AGENT.switchedOff, recorded: false });
    expect(said()).toEqual([{ agent: AGENT.switchedOff, recorded: false }]);
    // telemetry that is off for another reason (the fixture always turns it off) is no off switch
    navigate();
    expect(start(runtime(null, { telemetry: { reason: "option" } })).collect()).toMatchObject({ agent: null, recorded: true });
  });

  it("hands each witness over once: after the runtime's next event, when it is asked and when the page goes away", async () => {
    const api = start(runtime());
    const handed = (): unknown[] => items.filter((x) => x.t === "witness").map((x) => x.witness);
    witnesses.push("a");
    for (let i = 0; i < 3; i++) emit("event", null);
    expect(handed()).toEqual([]);
    await microtasks();
    expect(handed()).toEqual(["a"]);
    witnesses.push("b");
    api.collect();
    witnesses.push("c");
    fire("pagehide");
    api.collect();
    expect(handed()).toEqual(["a", "b", "c"]);
  });
});

describe("page: detections", () => {
  it("each likely one, with the diagnosis's confidence and the line the runtime printed", () => {
    start(runtime(null, { explain: (id: string) => (id === "s2" ? null : { message: `why ${id}` }) }));
    const d = { id: "s1", trigger: "delivery", diagnosis: "stale", diagnosisConfidence: 0.9, detection: "likely", subject: "GET /api" };
    for (const v of [d, { ...d, detection: "possible" }, { ...d, id: "s2" }, null]) emit("decide", v);
    const record = { kind: "detection", trigger: "delivery", diagnosis: "stale", p: 0.9, detection: "likely" };
    expect(items.filter((x) => x.t === "record").map((x) => x.record)).toEqual([
      { ...record, evidence: { message: "why s1", subject: "GET /api" } },
      { ...record, evidence: { message: "", subject: "GET /api" } },
    ]);
  });
});

describe("page: React's hooks held by something else", () => {
  it("a renderer this runtime could not tap, behind an accessor: said as soon as it is seen, once", () => {
    for (const key of ["H", "current"] as const) {
      navigate();
      hook(true, key);
      const api = start(runtime({ renderers: 1, tapped: 0 }));
      api.collect();
      expect(said(), key).toEqual([{ agent: AGENT.hooksHeld, recorded: true }]);
    }
  });

  it("React comes later than the recorder: said after the runtime's next event, so a page the test closes itself has said it", async () => {
    const react = { renderers: 0, tapped: 0 };
    const api = start(runtime(react));
    expect(said()).toEqual([{ agent: null, recorded: true }]);
    react.renderers = 1;
    hook(true);
    // a burst of events is one look
    for (let i = 0; i < 3; i++) emit("event");
    await microtasks();
    // nobody asked the page, and it is not going away
    expect(said()).toEqual([{ agent: null, recorded: true }, { agent: AGENT.hooksHeld, recorded: true }]);
    // what held them lets go and this runtime gets them: said too, and from then on there is nothing left to ask
    react.tapped = 1;
    emit("event");
    await microtasks();
    react.tapped = 0;
    expect(said().slice(2)).toEqual([{ agent: null, recorded: true }]);
    expect(api.collect()).toMatchObject({ agent: null, recorded: true });
  });

  it("not said when the tap is in place, without React, for a React that has no such property, or for a runtime that does not tell", () => {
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
      const api = start(rt);
      api.collect();
      expect(said(), name).toEqual([{ agent: null, recorded: true }]);
    }
  });
});

describe("page: a document written anew", () => {
  it("lost the runtime's listeners with every other: said at the next event or when it is asked, whatever else is wrong there", async () => {
    const api = start(runtime({ renderers: 1, tapped: 0 }));
    heard.clear();
    hook(true);
    emit("event");
    await microtasks();
    expect(said()).toEqual([{ agent: null, recorded: true }, { agent: AGENT.rewritten, recorded: true }]);
    expect(api.collect()).toMatchObject({ agent: AGENT.rewritten });
    expect(said()).toHaveLength(2);
    navigate();
    const asked = start(runtime());
    heard.clear();
    expect(asked.collect()).toMatchObject({ agent: AGENT.rewritten, recorded: true });
  });
});

describe("page: what would otherwise read as clean", () => {
  it("a page that replaced dispatchEvent has not lost its listeners", () => {
    const api = start(runtime());
    put("dispatchEvent", () => true);
    expect(api.collect()).toMatchObject({ agent: null });
  });

  it("something could not be handed over", async () => {
    const api = start(runtime());
    witnesses = [{ kind: "overwrote-newer" }];
    put("__take", () => Promise.reject(new Error("not serialisable")));
    api.collect();
    await microtasks();
    expect(api.collect()).toMatchObject({ agent: AGENT.notHandedOver, recorded: true });
  });

  it.each([
    ["React drew the page and no renderer was heard of", "__reactFiber$x1", { renderers: 0, tapped: 0 }, AGENT.reactUnseen],
    ["discovery is off with the hook", "__reactFiber$x1", null, AGENT.reactUnseen],
    ["React 16", "__reactInternalInstance$x1", null, AGENT.reactUnseen],
    ["a renderer whose commits never came", "__reactFiber$x1", { renderers: 1, tapped: 1, commits: 0 }, AGENT.reactUnseen],
    ["React as usual", "__reactFiber$x1", { renderers: 1, tapped: 1, commits: 3 }, null],
    ["a page without React", "other", { renderers: 0, tapped: 0 }, null],
  ])("React's DevTools hook switched off: %s", (_, key, react, agent) => {
    const api = start(runtime(react));
    Object.assign(g.document as object, { querySelectorAll: () => [{ [key]: {} }] });
    expect(api.collect()).toMatchObject({ agent, recorded: true });
    navigate();
    start(runtime(react));
    Object.assign(g.document as object, { querySelectorAll: () => [{ [key]: {} }] });
    fire("pagehide");
    expect(said().at(-1)).toEqual({ agent, recorded: true });
  });
});

describe("page: a window the app opened", () => {
  /** The blank window's script, and then the address it goes on to with what the page has by then. */
  const open = (doc: { readyState?: string; scripts?: Partial<HTMLScriptElement>[] }, after = 20): void => {
    navigate();
    put("location", { protocol: "about:", origin: "null" });
    put("opener", {});
    start(runtime());
    expect(g.__GENCLASS_PLAYWRIGHT__).toBeUndefined();
    vi.advanceTimersByTime(after);
    expect(items).toEqual([]);
    put("location", { protocol: "http:", origin: "http://app.test" });
    Object.assign(g.document as object, doc);
    vi.advanceTimersByTime(1);
  };
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }));

  it("starts when it has its address, and not again", () => {
    open({});
    expect(pages()).toEqual([expect.objectContaining({ first: true, origin: "http://app.test", agent: null, recorded: true })]);
    vi.advanceTimersByTime(50);
    expect(pages()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says so when a script of the page may have run before it", () => {
    const module = { type: "module", src: "/main.js" };
    const ran: [string, Parameters<typeof open>[0], boolean][] = [
      ["no script yet", { scripts: [] }, false],
      ["one that waits for the document", { scripts: [module] }, false],
      ["a deferred one, data and a fallback", { scripts: [{ type: "", src: "/a.js", defer: true }, { type: "application/json" }, { type: "importmap" }, { type: "", noModule: true, src: "/old.js" }] }, false],
      ["an inline one", { scripts: [{ type: "" }, module] }, true],
      ["an inline one that says defer, which does nothing", { scripts: [{ type: "", defer: true, src: "" }] }, true],
      ["an async one", { scripts: [{ ...module, async: true }] }, true],
      ["one from an address that arrived", { scripts: [{ type: "", src: "http://app.test/here.js" }] }, true],
      ["one from an address that has not arrived", { scripts: [{ type: "", src: "http://app.test/slow.js" }] }, false],
      ["the document is there", { readyState: "interactive", scripts: [module] }, true],
      ["a document without scripts", { readyState: "complete", scripts: [{ type: "application/ld+json" }] }, false],
    ];
    for (const [name, doc, late] of ran) {
      open(doc);
      expect(said(), name).toEqual([{ agent: late ? AGENT.late : null, recorded: true }]);
    }
  });

  it("waits a few seconds and no longer; a blank page nobody opened is not waited for", () => {
    open({}, 2600);
    expect(items).toEqual([]);
    navigate();
    delete g.opener;
    put("location", { protocol: "about:", origin: "null" });
    start(runtime());
    expect(vi.getTimerCount()).toBe(0);
  });
});
