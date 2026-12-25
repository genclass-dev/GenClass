// The installer (src/install.ts) on a fake page: what it registers, what the init script carries, how the runtime's
// files are served (and what is refused), how chaos routes behave, and what finish() collects from the documents of a
// test, and how long it waits for them. No browser.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_URL, ASK_CAP_MS, BINDING, findRuntimeDir, initScriptContent, install, isAgentUrl, OldRuntimeError, resolveRuntimeDir, runtimeFile, type FrameLike, type OpenPageLike, type PageLike, type RequestLike, type RouteLike } from "../src/install.js";
import { RUNTIME_PATH, resolveChaos } from "../src/chaos.js";
import { BRIEF_MS } from "../src/loads.js";
import { here } from "./helpers.js";

type Handler = (route: RouteLike, request: RequestLike) => Promise<void> | void;

class FakePage implements PageLike {
  routes: { pattern: string; handler: Handler }[] = [];
  initScripts: string[] = [];
  exposed = new Map<string, (item: unknown) => unknown>();
  evaluateResult: unknown = null;
  evaluated: string[] = [];
  closed = false;
  async route(pattern: string, handler: Handler): Promise<void> {
    this.routes.push({ pattern, handler });
  }
  async addInitScript(s: { content: string }): Promise<void> {
    this.initScripts.push(s.content);
  }
  async exposeFunction(name: string, fn: (item: unknown) => unknown): Promise<void> {
    this.exposed.set(name, fn);
  }
  async evaluate(expression: string): Promise<unknown> {
    this.evaluated.push(expression);
    return this.evaluateResult;
  }
  isClosed(): boolean {
    return this.closed;
  }
  handler(pattern: string): Handler {
    const r = this.routes.find((x) => x.pattern === pattern);
    if (!r) throw new Error(`no route ${pattern}`);
    return r.handler;
  }
  push(item: unknown): void {
    this.exposed.get(BINDING)!(item);
  }
  /** The page asks for its recorder, as it does right after it has started. */
  async askForRecorder(): Promise<void> {
    await this.handler(`**${RUNTIME_PATH}**`)(new FakeRoute(), request(`http://app.test${RUNTIME_PATH}agent.js`, { resourceType: "script" }));
  }
}

class FakeRoute implements RouteLike {
  calls: string[] = [];
  fulfilled: Parameters<RouteLike["fulfill"]>[0] | null = null;
  at = -1;
  async fulfill(o: Parameters<RouteLike["fulfill"]>[0]): Promise<void> {
    this.calls.push("fulfill");
    this.fulfilled = o;
  }
  async fallback(): Promise<void> {
    this.calls.push("fallback");
    this.at = Date.now();
  }
  async abort(code?: string): Promise<void> {
    this.calls.push(`abort:${code ?? ""}`);
  }
}

const request = (url: string, o: { method?: string; resourceType?: string; frameUrl?: string; accept?: string; frame?: FrameLike } = {}): RequestLike => ({
  url: () => url,
  method: () => o.method ?? "GET",
  resourceType: () => o.resourceType ?? "fetch",
  headers: () => (o.accept ? { accept: o.accept } : {}),
  frame: () => o.frame ?? { url: () => o.frameUrl ?? "http://app.test/page" },
});

/** What a page says about itself: which document it is, and where. */
const doc = (id: string, origin = "http://app.test"): { doc: string; origin: string } => ({ doc: id, origin });
const OFF = { mode: "observe", model: { state: "off" } };
/** The answer of a page that is recorded, and of one whose recorder is still on its way. */
const OK = { ...OFF, agent: null, recorded: true, serviceWorker: false };
const LOADING = { ...OFF, agent: "not-loaded", recorded: false, serviceWorker: false };
const BLOCKED = "Failed to fetch dynamically imported module: http://app.test/__genclass__/agent.js";

let runtimeDir = "";
beforeEach(() => {
  runtimeDir = mkdtempSync(join(tmpdir(), "genclass-rt-"));
  writeFileSync(join(runtimeDir, "genclass.global.js"), "/* the script-tag build */ window.__fakeGlobalRan = true;\n");
  writeFileSync(join(runtimeDir, "agent.js"), "export function connectAgent() {}\n");
  mkdirSync(join(runtimeDir, "cdn"));
  writeFileSync(join(runtimeDir, "cdn", "worker.js"), "// worker\n");
});
afterEach(() => {
  rmSync(runtimeDir, { recursive: true, force: true });
});

describe("install: the runtime directory", () => {
  it("takes a given dist/ and refuses one without the script-tag build", () => {
    expect(resolveRuntimeDir(runtimeDir)).toBe(runtimeDir);
    const empty = mkdtempSync(join(tmpdir(), "genclass-empty-"));
    expect(() => resolveRuntimeDir(empty)).toThrow(/no genclass\.global\.js/);
    rmSync(empty, { recursive: true, force: true });
  });

  it("refuses a runtime from before the agent entry (0.2.x) wherever it comes from: given, or the project's own", () => {
    const project = mkdtempSync(join(tmpdir(), "genclass-old-"));
    try {
      const own = join(project, "node_modules", "@genclass", "runtime");
      const dist = join(own, "dist");
      mkdirSync(dist, { recursive: true });
      writeFileSync(join(own, "package.json"), JSON.stringify({ name: "@genclass/runtime", version: "0.2.3" }));
      writeFileSync(join(dist, "genclass.global.js"), "/* 0.2.3 */");
      const none = (): string => {
        throw new Error("@genclass/runtime is not installed");
      };
      const refused = (run: () => unknown): string => {
        try {
          run();
        } catch (e) {
          expect(e).toBeInstanceOf(OldRuntimeError);
          return (e as Error).message;
        }
        throw new Error("it was not refused");
      };
      const why = `@genclass/playwright: @genclass/runtime 0.2.3 (${dist}) is too old. This package needs 0.3.0-beta.1 or later: npm install @genclass/runtime@latest`;
      expect(refused(() => resolveRuntimeDir(dist))).toBe(why);
      expect(refused(() => findRuntimeDir(dist, project))).toBe(why);
      // the project's own, found from its directory when none is next to this package: its own fault is named, not "not installed"
      expect(refused(() => findRuntimeDir(undefined, project, none)).replace(/\(.*?node_modules/, "(node_modules")).toBe(why.replace(/\(.*?node_modules/, "(node_modules"));
      // a version that is none, or no package at all: what is missing instead
      for (const version of ["0.2.3 \u001b[31m", "x".repeat(65), 7, undefined]) {
        writeFileSync(join(own, "package.json"), JSON.stringify({ name: "@genclass/runtime", version }));
        const said = refused(() => resolveRuntimeDir(dist));
        if (version !== 7) expect(said).toBe(`@genclass/playwright: the @genclass/runtime in ${dist} is too old (it has no agent.js). This package needs 0.3.0-beta.1 or later: npm install @genclass/runtime@latest`);
      }
      writeFileSync(join(dist, "agent.js"), "export function connectAgent() {}\n");
      expect(findRuntimeDir(undefined, project, none).endsWith(join("@genclass", "runtime", "dist"))).toBe(true);
      // none anywhere: what is said is that there is none
      const empty = join(project, "elsewhere");
      mkdirSync(empty);
      rmSync(join(project, "node_modules"), { recursive: true, force: true });
      expect(() => findRuntimeDir(undefined, empty, none)).toThrow(/is not installed$/);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  const built = existsSync(join(here, "..", "..", "runtime", "dist", "genclass.global.js"));
  it.runIf(built)("by default finds the installed @genclass/runtime's dist/", () => {
    const dir = resolveRuntimeDir();
    expect(dir.endsWith(join("runtime", "dist"))).toBe(true);
    expect(existsSync(join(dir, "agent.js"))).toBe(true);
  });

  it("maps a request on the virtual path to a file inside dist/, and nothing else", () => {
    expect(runtimeFile(runtimeDir, `http://app.test${RUNTIME_PATH}genclass.global.js`)).toBe(join(runtimeDir, "genclass.global.js"));
    expect(runtimeFile(runtimeDir, `http://app.test${RUNTIME_PATH}cdn/worker.js?x=1`)).toBe(join(runtimeDir, "cdn", "worker.js"));
    expect(runtimeFile(runtimeDir, `http://app.test${RUNTIME_PATH}../package.json`)).toBeNull();
    expect(runtimeFile(runtimeDir, `http://app.test${RUNTIME_PATH}cdn/..%2F..%2Fetc/passwd`)).toBeNull();
    expect(runtimeFile(runtimeDir, `http://app.test${RUNTIME_PATH}`)).toBeNull();
    expect(runtimeFile(runtimeDir, `http://app.test${RUNTIME_PATH}a b.js`)).toBeNull();
    expect(runtimeFile(runtimeDir, "http://app.test/other/agent.js")).toBeNull();
    expect(runtimeFile(runtimeDir, "not a url")).toBeNull();
  });
});

describe("install: what goes on the page", () => {
  it("one exposed function, the runtime route, the agent abort route and one init script; no chaos route without chaos", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "skip", chaos: null });
    expect([...page.exposed.keys()]).toEqual([BINDING]);
    expect(page.routes.map((r) => r.pattern)).toEqual([`**${RUNTIME_PATH}**`, `${AGENT_URL}/**`]);
    expect(page.initScripts).toHaveLength(1);
    const script = page.initScripts[0];
    expect(script).toContain("/* the script-tag build */");
    expect(script).toContain(`"base":"${RUNTIME_PATH}"`);
    expect(script).toContain('"model":false');
    expect(script).toContain(`"agentUrl":"${AGENT_URL}"`);
    expect(script).toContain(`"binding":"${BINDING}"`);
    expect(script).toContain("__GENCLASS_PLAYWRIGHT__");
    expect(script).toContain('telemetry: false');
    expect(script).toContain('mode: "observe"');
    expect(script).toContain("hold: false");
    // the agent link gets a stand-in fetch for its own URL (no request, no console error), and no sink is configured
    expect(script).toContain("standIn");
    expect(script).not.toContain("sinks:");
    expect(script).toContain('"decide"');
    expect(script).toContain('setMode');
  });

  it("isAgentUrl: the agent's address only, not an app on 127.0.0.1:9xxx", () => {
    expect(isAgentUrl(AGENT_URL)).toBe(true);
    expect(isAgentUrl(`${AGENT_URL}/v1/hello`)).toBe(true);
    expect(isAgentUrl("http://127.0.0.1:9000/api/search")).toBe(false);
    expect(isAgentUrl("http://127.0.0.1:9323/")).toBe(false);
  });

  it("the init script is the page function applied to its config and the build, as plain JavaScript", () => {
    const content = initScriptContent(runtimeDir, { base: RUNTIME_PATH, model: { baseUrl: "/models/" }, agentUrl: AGENT_URL, binding: BINDING });
    expect(content.startsWith("(function genclassPageScript(cfg, runGlobal)")).toBe(true);
    expect(content).toContain('"model":{"baseUrl":"/models/"}');
    // it parses as a script (no TypeScript left in it)
    expect(() => new Function(content)).not.toThrow();
  });

  it("model load without a URL passes an empty model options object", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "load", chaos: null });
    expect(page.initScripts[0]).toContain('"model":{}');
  });

  it("serves the runtime's files from disk with the right content type, and 404 for anything else", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "skip", chaos: null });
    const serve = page.handler(`**${RUNTIME_PATH}**`);
    const ok = new FakeRoute();
    await serve(ok, request(`http://app.test${RUNTIME_PATH}genclass.global.js`, { resourceType: "script" }));
    expect(ok.calls).toEqual(["fulfill"]);
    expect(ok.fulfilled).toMatchObject({ status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
    expect(String(ok.fulfilled!.body)).toContain("the script-tag build");
    const worker = new FakeRoute();
    await serve(worker, request(`http://app.test${RUNTIME_PATH}cdn/worker.js`, { resourceType: "other" }));
    expect(worker.fulfilled).toMatchObject({ status: 200 });
    for (const u of [`http://app.test${RUNTIME_PATH}missing.js`, `http://app.test${RUNTIME_PATH}../package.json`]) {
      const r = new FakeRoute();
      await serve(r, request(u));
      expect(r.fulfilled, u).toMatchObject({ status: 404 });
    }
  });

  it("aborts the page's agent link so it never reaches a bridge", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "skip", chaos: null });
    const r = new FakeRoute();
    await page.handler(`${AGENT_URL}/**`)(r, request(`${AGENT_URL}/v1/hello`, { method: "POST" }));
    expect(r.calls).toEqual(["abort:connectionrefused"]);
  });
});

describe("install: chaos routes", () => {
  it("registers the chaos route first, so the runtime's files and the agent URL are matched before it", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [0, 0] }) });
    expect(page.routes.map((r) => r.pattern)).toEqual(["**/*", `**${RUNTIME_PATH}**`, `${AGENT_URL}/**`]);
  });

  it("leaves alone what is outside the filter: documents, scripts, cross-origin requests, the runtime's files, the agent URL", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [0, 0] }) });
    const chaos = page.handler("**/*");
    for (const [url, o] of [
      ["http://app.test/page", { resourceType: "document" }],
      ["http://app.test/app.js", { resourceType: "script" }],
      ["https://api.other.test/api/x", {}],
      [`http://app.test${RUNTIME_PATH}agent.js`, {}],
      [`${AGENT_URL}/v1/hello`, { method: "POST" }],
    ] as const) {
      const r = new FakeRoute();
      await chaos(r, request(url, o));
      expect(r.calls, url).toEqual(["fallback"]);
    }
  });

  it("holds a matched request for its planned time, then passes it on with fallback (never fetches it); unmatched ones go at once", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [40, 40] }) });
    const chaos = page.handler("**/*");
    const t0 = Date.now();
    const api = new FakeRoute();
    await chaos(api, request("http://app.test/api/items?page=2", { resourceType: "xhr" }));
    expect(api.calls).toEqual(["fallback"]);
    expect(api.at - t0).toBeGreaterThanOrEqual(35);
    const json = new FakeRoute();
    await chaos(json, request("http://app.test/graphql", { method: "POST", accept: "application/json" }));
    expect(json.calls).toEqual(["fallback"]);
    const t1 = Date.now();
    const stream = new FakeRoute();
    await chaos(stream, request("http://app.test/events", { accept: "text/event-stream" }));
    expect(stream.calls).toEqual(["fallback"]);
    expect(stream.at - t1).toBeLessThan(30);
    const c = await session.finish();
    expect(c.plans.map((p) => p.key)).toEqual(["GET /api/items#1", "POST /graphql#1"]);
    expect(c.plans.every((p) => p.delayMs === 40)).toBe(true);
  });

  it("keys requests in the order the page sent them, whatever order they are released in", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 7, delayMs: [0, 80] }) });
    const chaos = page.handler("**/*");
    const urls = ["a", "b", "c", "d"].map((q) => `http://app.test/api/search?q=${q}`);
    await Promise.all(urls.map((u) => chaos(new FakeRoute(), request(u))));
    const c = await session.finish();
    expect(c.plans.map((p) => p.key)).toEqual(["GET /api/search#1", "GET /api/search#2", "GET /api/search#3", "GET /api/search#4"]);
  });

  it("counts the held requests an iframe of the app's own sent: nothing is recorded in one", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [0, 0], match: ["/api", "https://pay.other.test/api"] }) });
    const chaos = page.handler("**/*");
    const top: FrameLike = { url: () => "http://app.test/page", parentFrame: () => null };
    const inside = (url: string, parent: FrameLike = top): FrameLike => ({ url: () => url, parentFrame: () => parent });
    const send = async (frame: FrameLike, url = "http://app.test/api/items"): Promise<number> => {
      await chaos(new FakeRoute(), request(url, { frame }));
      return session.snapshot().framed;
    };
    expect(await send(top)).toBe(0);
    expect(await send(inside("http://app.test/widget"))).toBe(1);
    // an iframe the page fills itself, and one inside another
    expect(await send(inside("about:srcdoc"))).toBe(2);
    expect(await send(inside("http://app.test/inner", inside("http://app.test/widget")))).toBe(3);
    // somebody else's iframe (a payment form) is no part of the app; one that chaos does not hold is not counted
    expect(await send(inside("https://pay.other.test/form"), "https://pay.other.test/api/x")).toBe(3);
    expect(await send(inside("http://app.test/widget"), "http://app.test/logo.png")).toBe(3);
    const c = await session.finish();
    expect([c.framed, c.plans.length]).toEqual([3, 5]);
  });

  it("a frame that is gone, or a Playwright without parentFrame(): the request is held as ever and not counted", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [0, 0], match: "/api" }) });
    const chaos = page.handler("**/*");
    await chaos(new FakeRoute(), request("http://app.test/api/a"));
    const detached = request("http://app.test/api/b", { accept: "application/json" });
    detached.frame = () => {
      throw new Error("Frame for this request is not available");
    };
    const r = new FakeRoute();
    await chaos(r, detached);
    expect(r.calls).toEqual(["fallback"]);
    expect(session.snapshot()).toMatchObject({ framed: 0 });
  });

  it("a page that closes while a request is held is not an error", async () => {
    const page = new FakePage();
    await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [0, 0] }) });
    const chaos = page.handler("**/*");
    const gone = new FakeRoute();
    gone.fallback = async () => {
      throw new Error("Target page, context or browser has been closed");
    };
    await expect(chaos(gone, request("http://app.test/api/x"))).resolves.toBeUndefined();
  });
});

describe("install: collecting", () => {
  it("keeps what the page pushes through the binding and what collect() returns at the end", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "status", ...doc("1"), mode: "observe", model: { state: "off", name: "none" } });
    page.push({ t: "record", record: { kind: "detection", diagnosis: "stale" } });
    page.push({ t: "witness", witness: { kind: "overwrote-newer" } });
    page.push({ t: "agent", ...doc("1"), reason: null, recorded: true });
    page.push({ t: "status", ...doc("1"), mode: "observe", model: { state: "off", name: "none" }, overridden: "heal" });
    page.push({ t: "nonsense" });
    page.push(null);
    page.evaluateResult = { ...OK, ...doc("1"), model: { state: "off", name: "none", version: "0" }, serviceWorker: true };
    const c = await session.finish();
    expect(page.evaluated).toHaveLength(1);
    const load = { origin: "http://app.test", mode: "observe", model: { state: "off", name: "none", version: "0" }, agent: null, recorded: true, from: expect.any(Number), to: expect.any(Number) };
    expect(c).toEqual({
      records: [{ kind: "detection", diagnosis: "stale" }],
      witnesses: [{ kind: "overwrote-newer" }],
      loads: [load],
      mode: "observe",
      model: { state: "off", name: "none", version: "0" },
      agent: null,
      recorded: 1,
      elsewhere: null,
      plans: [],
      framed: 0,
      serviceWorker: true,
      modeOverridden: "heal",
    });
  });

  it("what a document said is not taken back by the next one, and a service worker on any of them counts", async () => {
    for (const blockedFirst of [true, false]) {
      const page = new FakePage();
      const session = await install(page, { runtimeDir, model: "skip", chaos: null });
      const blocked = (id: string): void => {
        page.push({ t: "status", ...doc(id), ...OFF, serviceWorker: true });
        page.push({ t: "agent", ...doc(id), reason: BLOCKED, recorded: false });
      };
      if (blockedFirst) {
        blocked("1");
        page.evaluateResult = { ...OK, ...doc("2") };
      } else {
        page.push({ t: "status", ...doc("1"), ...OFF, serviceWorker: false });
        page.push({ t: "agent", ...doc("1"), reason: null, recorded: true });
        blocked("2");
        page.evaluateResult = { ...LOADING, ...doc("2"), agent: BLOCKED };
      }
      const c = await session.finish();
      expect(c).toMatchObject({ agent: BLOCKED, recorded: 1, elsewhere: null, serviceWorker: true });
      expect(c.loads).toHaveLength(2);
    }
  });

  it("a page of another site that keeps the recorder out is named, by the baseURL when the test has one", async () => {
    for (const [baseURL, expected] of [
      ["http://app.test", { agent: null, elsewhere: "https://pay.other.test" }],
      // without one the app is where the test began, and that page could not be recorded
      [undefined, { agent: BLOCKED, elsewhere: null }],
    ] as const) {
      const page = new FakePage();
      const session = await install(page, { runtimeDir, model: "skip", chaos: null, baseURL });
      page.push({ t: "status", ...doc("1", "https://pay.other.test"), ...OFF });
      page.push({ t: "agent", ...doc("1", "https://pay.other.test"), reason: BLOCKED, recorded: false });
      // the clock has moved on by the time the next page starts
      await new Promise((r) => setTimeout(r, 2));
      page.evaluateResult = { ...OK, ...doc("2") };
      expect(await session.finish()).toMatchObject({ ...expected, recorded: 1 });
    }
  });

  it("a page that never started GenClass, or that is closed, or whose agent failed", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "status", ...doc("1"), mode: null, model: null });
    page.push({ t: "agent", ...doc("1"), reason: "not-dev-host", recorded: false });
    page.closed = true;
    const c = await session.finish();
    expect(page.evaluated).toEqual([]);
    expect(c).toMatchObject({ records: [], witnesses: [], mode: null, model: null, agent: "not-dev-host", recorded: 0 });
    const failing = new FakePage();
    const s2 = await install(failing, { runtimeDir, model: "skip", chaos: null });
    failing.evaluate = async () => {
      throw new Error("Execution context was destroyed");
    };
    await expect(s2.finish()).resolves.toMatchObject({ agent: "not-loaded", loads: [] });
  });

  it("a whole context: every page open now is asked, each for itself", async () => {
    const asked: string[] = [];
    const open = (id: string, answer: unknown): OpenPageLike => ({
      evaluate: async () => {
        asked.push(id);
        if (answer instanceof Error) throw answer;
        return answer;
      },
      isClosed: () => id === "closed",
    });
    const pages = [open("1", { ...OK, ...doc("1") }), open("gone", new Error("Target closed")), open("closed", null), open("2", { ...LOADING, ...doc("2"), agent: BLOCKED }), open("blank", null)];
    const target = Object.assign(new FakePage(), { pages: () => pages });
    const c = await (await install(target, { runtimeDir, model: "skip", chaos: null })).finish();
    expect(asked).toEqual(["1", "gone", "2", "blank"]);
    expect(target.evaluated).toEqual([]);
    expect(c).toMatchObject({ agent: BLOCKED, recorded: 1 });
    expect(c.loads).toHaveLength(2);
    // a context that is gone has no pages to ask
    const dead = Object.assign(new FakePage(), {
      pages: (): OpenPageLike[] => {
        throw new Error("Target page, context or browser has been closed");
      },
    });
    expect(await (await install(dead, { runtimeDir, model: "skip", chaos: null })).finish()).toMatchObject({ agent: "not-loaded", loads: [] });
  });
});

describe("install: a test that ends while its page is still loading the recorder", () => {
  /** A page that answers collect() with `first`, and settled() with what `later` gives. */
  const slow = (page: FakePage, first: unknown, later: () => unknown): void => {
    page.evaluate = async (expression) => {
      page.evaluated.push(expression);
      return expression.includes(".settled()") ? later() : first;
    };
  };

  it("is asked once more, when it has loaded or failed to", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "status", ...doc("1"), ...OFF });
    await page.askForRecorder();
    slow(page, { ...LOADING, ...doc("1") }, () => ({ ...OK, ...doc("1") }));
    expect(await session.finish()).toMatchObject({ mode: "observe", agent: null, recorded: 1 });
    expect(page.evaluated).toHaveLength(2);
    expect(page.evaluated[0]).toContain("a.collect()");

    // the page goes away meanwhile: the first answer stands
    const gone = new FakePage();
    const s2 = await install(gone, { runtimeDir, model: "skip", chaos: null });
    await gone.askForRecorder();
    slow(gone, { ...LOADING, ...doc("1"), serviceWorker: true }, () => {
      throw new Error("Execution context was destroyed");
    });
    expect(await s2.finish()).toMatchObject({ mode: "observe", agent: "not-loaded", recorded: 0, serviceWorker: true });

    // GenClass never started there: nothing to wait for
    const none = new FakePage();
    const s3 = await install(none, { runtimeDir, model: "skip", chaos: null });
    none.evaluateResult = { ...LOADING, ...doc("1"), mode: null, model: null, agent: "not-started" };
    expect(await s3.finish()).toMatchObject({ mode: null, agent: "not-started" });
    expect(none.evaluated).toHaveLength(1);
  });

  it("is not waited for when the request for the recorder never got here (a route of the test holds it): the end costs a moment, not two seconds", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    // the recorder of the page before this one: long ago, and not this one's
    await page.askForRecorder();
    await new Promise((r) => setTimeout(r, 450));
    page.push({ t: "status", ...doc("2"), ...OFF });
    slow(page, { ...LOADING, ...doc("2") }, () => new Promise(() => undefined));
    const t = performance.now();
    expect(await session.finish()).toMatchObject({ agent: "not-loaded", recorded: 0 });
    const took = performance.now() - t;
    expect(took).toBeGreaterThan(150);
    expect(took).toBeLessThan(1500);
    expect(page.evaluated).toHaveLength(1);

    // it comes a little later than the page's first word: waited for
    const late = new FakePage();
    const s2 = await install(late, { runtimeDir, model: "skip", chaos: null });
    late.push({ t: "status", ...doc("1"), ...OFF });
    slow(late, { ...LOADING, ...doc("1") }, () => ({ ...OK, ...doc("1") }));
    setTimeout(() => void late.askForRecorder(), 50);
    expect(await s2.finish()).toMatchObject({ agent: null, recorded: 1 });
    expect(late.evaluated).toHaveLength(2);
  });

  it("one that never answers is waited for ASK_CAP_MS in all, and what it was is a page open that long", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "status", ...doc("1"), ...OFF });
    await page.askForRecorder();
    slow(page, { ...LOADING, ...doc("1") }, () => new Promise(() => undefined));
    const t = performance.now();
    const c = await session.finish();
    expect(c).toMatchObject({ mode: "observe", agent: "not-loaded", recorded: 0 });
    expect(performance.now() - t).toBeGreaterThanOrEqual(ASK_CAP_MS - 50);
    expect(performance.now() - t).toBeLessThan(ASK_CAP_MS + 1000);
    expect(c.loads[0].to - c.loads[0].from).toBeGreaterThanOrEqual(BRIEF_MS - 50);
  });

  it("the contexts of a test share that time: the second is waited for with what the first left, and a moment at least", async () => {
    const patience = { ms: 400 };
    const hang = async (): Promise<number> => {
      const page = new FakePage();
      page.evaluate = () => new Promise(() => undefined);
      const session = await install(page, { runtimeDir, model: "skip", chaos: null, patience });
      const t = performance.now();
      await session.finish();
      return performance.now() - t;
    };
    const first = await hang();
    expect(first).toBeGreaterThan(350);
    expect(first).toBeLessThan(1500);
    expect(patience.ms).toBe(0);
    const second = await hang();
    expect(second).toBeGreaterThan(200);
    expect(second).toBeLessThan(1500);
  });
});
