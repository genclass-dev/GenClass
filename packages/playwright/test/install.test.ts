// The installer (src/install.ts) on a fake page: what it registers, what the init script carries and runs, how the
// runtime's files are served (and what is refused), how chaos routes behave, and what finish() collects from the
// documents of a test and how long it waits for them, pages GenClass is not on included. No browser.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_URL, ASK_CAP_MS, BINDING, findRuntimeDir, initScriptContent, install, isAgentUrl, resolveRuntimeDir, runtimeFile, RuntimeVersionError, type FrameLike, type OpenPageLike, type PageLike, type RequestLike, type RouteLike } from "../src/install.js";
import { RUNTIME_PATH, resolveChaos } from "../src/chaos.js";
import { AGENT } from "../src/loads.js";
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
}

/** Something with Playwright's on() and off(). */
class Emitter {
  listeners: { event: string; fn: (x: unknown) => void }[] = [];
  on(event: string, fn: (x: unknown) => void): void {
    this.listeners.push({ event, fn });
  }
  off(event: string, fn: (x: unknown) => void): void {
    this.listeners = this.listeners.filter((l) => l.event !== event || l.fn !== fn);
  }
  emit(event: string, x?: unknown): void {
    for (const l of this.listeners.slice()) if (l.event === event) l.fn(x);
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

/** The answer of a page that is recorded, for the document `id`, and of one whose recorder could not run; `over` changes it. */
const ok = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ doc: id, origin: "http://app.test", mode: "observe", model: { state: "off" }, agent: null, recorded: true, sent: false, serviceWorker: false, ...over });
const failed = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ok(id, { agent: "boom", recorded: false, ...over });
/** The recorder's file, as the runtime builds it: one module that ends in its one export statement. */
const AGENT_JS = "// src/agent/index.ts\nfunction connectAgent() {\n  return connected;\n}\nvar connected = null;\nexport {\n  connectAgent\n};\n//# sourceMappingURL=agent.js.map\n";

let runtimeDir = "";
beforeEach(() => {
  runtimeDir = mkdtempSync(join(tmpdir(), "genclass-rt-"));
  writeFileSync(join(runtimeDir, "genclass.global.js"), "/* the script-tag build */ window.__fakeGlobalRan = true;\n");
  writeFileSync(join(runtimeDir, "agent.js"), AGENT_JS);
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
          expect(e).toBeInstanceOf(RuntimeVersionError);
          return (e as Error).message;
        }
        throw new Error("it was not refused");
      };
      const old = "is too old (it has no agent.js). This package needs 0.3.0-beta.1 or later: npm install @genclass/runtime@latest";
      const why = `@genclass/playwright: @genclass/runtime 0.2.3 (${dist}) ${old}`;
      expect(refused(() => resolveRuntimeDir(dist))).toBe(why);
      expect(refused(() => findRuntimeDir(dist, project))).toBe(why);
      // the project's own, found from its directory when none is next to this package: its own fault is named, not "not installed"
      expect(refused(() => findRuntimeDir(undefined, project, none)).replace(/\(.*?node_modules/, "(node_modules")).toBe(why.replace(/\(.*?node_modules/, "(node_modules"));
      // a version that is none, or no package at all: where it is instead
      for (const version of ["0.2.3 \u001b[31m", "x".repeat(65), undefined]) {
        writeFileSync(join(own, "package.json"), JSON.stringify({ name: "@genclass/runtime", version }));
        expect(refused(() => resolveRuntimeDir(dist))).toBe(`@genclass/playwright: the @genclass/runtime in ${dist} ${old}`);
      }
      writeFileSync(join(dist, "agent.js"), AGENT_JS);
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

  it("refuses a runtime whose agent entry it cannot run from a script, before a test does", () => {
    const shapes: [string, string][] = [
      ["no export statement", "function connectAgent() {}\n"],
      ["code after it", "function a() {}\nexport { a };\na();\n"],
      ["an import", 'import { x } from "./chunk.js";\nexport { x };\n'],
      ["another export before it", "export const a = 1;\nconst b = 2;\nexport { b };\n"],
      ["a default export", "export default 1;\n"],
      ["a syntax error", "function (\nexport { a };\n"],
    ];
    for (const [name, source] of shapes) {
      const dir = mkdtempSync(join(tmpdir(), "genclass-shape-"));
      writeFileSync(join(dir, "genclass.global.js"), "");
      writeFileSync(join(dir, "agent.js"), source);
      expect(() => resolveRuntimeDir(dir), name).toThrow(new RuntimeVersionError(dir, "unknown"));
      expect(() => resolveRuntimeDir(dir), name).toThrow("has an agent.js this package cannot read. Update both: npm install @genclass/playwright@latest @genclass/runtime@latest");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const built = existsSync(join(here, "..", "..", "runtime", "dist", "genclass.global.js"));
  it.runIf(built)("by default finds the installed @genclass/runtime's dist/, and its recorder is one it can run", () => {
    const dir = resolveRuntimeDir();
    expect(dir.endsWith(join("runtime", "dist"))).toBe(true);
    const content = initScriptContent(dir, { base: RUNTIME_PATH, model: false, agentUrl: AGENT_URL, binding: BINDING });
    expect(() => new Function(content)).not.toThrow();
    expect(/^return \{ .*\bconnectAgent\b.* \};$/m.test(content)).toBe(true);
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
    expect(content.startsWith("(function genclassPageScript(cfg, runGlobal, runRecorder)")).toBe(true);
    expect(content).toContain('"model":{"baseUrl":"/models/"}');
    // it parses as a script (no TypeScript left in it)
    expect(() => new Function(content)).not.toThrow();
  });

  it("the init script runs on its own: the build, then the recorder with what its file exports, renamed ones too", () => {
    writeFileSync(join(runtimeDir, "genclass.global.js"), 'window.ran = ["global"]; window.GenClass = { runtime: { mode: "observe", status: {}, on() {} } };');
    writeFileSync(join(runtimeDir, "agent.js"), 'var other = 1;\nfunction connect2(rt, o) {\n  window.ran.push(rt === window.GenClass.runtime, o.hold, (function () { return this; })());\n  return { reason: null, witnesses: () => [{ kind: "overwrote-newer" }] };\n}\nexport { other, connect2 as connectAgent, };\n//# sourceMappingURL=agent.js.map\n//# sourceMappingURL=agent.js.map');
    const said: unknown[] = [];
    const page: Record<string, unknown> = { location: { protocol: "https:", origin: "https://app.test" }, document: { createElement: () => ({ dataset: {} }) }, navigator: {}, performance: { timeOrigin: 5 }, addEventListener() {}, dispatchEvent() {}, EventTarget, Event, [BINDING]: (x: unknown) => said.push(x) };
    page.window = page.top = page;
    // a page of its own, with a directory read for the first time (the files are kept from then on)
    const dir = mkdtempSync(join(tmpdir(), "genclass-run-"));
    for (const f of ["genclass.global.js", "agent.js"]) writeFileSync(join(dir, f), readFileSync(join(runtimeDir, f)));
    runInNewContext(initScriptContent(dir, { base: RUNTIME_PATH, model: false, agentUrl: AGENT_URL, binding: BINDING }), page);
    rmSync(dir, { recursive: true, force: true });
    // strict, as a module is
    expect(page.ran).toEqual(["global", true, false, undefined]);
    expect(said).toEqual([expect.objectContaining({ t: "page", first: true, doc: "5", recorded: true })]);
    expect((page.__GENCLASS_PLAYWRIGHT__ as { collect(): unknown }).collect()).toMatchObject({ mode: "observe", recorded: true });
    expect(said[1]).toEqual({ t: "witness", witness: { kind: "overwrote-newer" } });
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
    const build = new FakeRoute();
    await serve(build, request(`http://app.test${RUNTIME_PATH}genclass.global.js`, { resourceType: "script" }));
    expect(build.calls).toEqual(["fulfill"]);
    expect(build.fulfilled).toMatchObject({ status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
    expect(String(build.fulfilled!.body)).toContain("the script-tag build");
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
    page.push({ t: "page", first: true, ...ok("1") });
    page.push({ t: "record", record: { kind: "detection", diagnosis: "stale" } });
    page.push({ t: "witness", witness: { kind: "overwrote-newer" } });
    page.push({ t: "page", first: false, ...ok("1", { sent: true, overridden: "heal" }) });
    for (const other of [{ t: "nonsense" }, { t: "record" }, { t: "witness", witness: null }, null, "page"]) page.push(other);
    page.evaluateResult = ok("1", { model: { state: "off", name: "none", version: "0" }, serviceWorker: true });
    const c = await session.finish();
    expect(page.evaluated).toHaveLength(1);
    expect(c).toEqual({
      records: [{ kind: "detection", diagnosis: "stale" }],
      witnesses: [{ kind: "overwrote-newer" }],
      loads: [{ origin: "http://app.test", mode: "observe", model: { state: "off", name: "none", version: "0" }, agent: null, recorded: true, sent: true }],
      mode: "observe",
      model: { state: "off", name: "none", version: "0" },
      agent: null,
      recorded: 1,
      plans: [],
      framed: 0,
      serviceWorker: true,
      modeOverridden: "heal",
    });
  });

  it("what a document said is not taken back by the next one, and a service worker on any of them counts", async () => {
    for (const failedFirst of [true, false]) {
      const page = new FakePage();
      const session = await install(page, { runtimeDir, model: "skip", chaos: null });
      page.push({ t: "page", first: true, ...(failedFirst ? failed("1", { serviceWorker: true }) : ok("1")) });
      page.push({ t: "page", first: true, ...(failedFirst ? ok("2") : failed("2", { serviceWorker: true })) });
      page.evaluateResult = failedFirst ? ok("2") : failed("2");
      const c = await session.finish();
      expect(c).toMatchObject({ agent: "boom", recorded: 1, serviceWorker: true });
      expect(c.loads).toHaveLength(2);
    }
  });

  it("a document's first word begins a new one, also when a stopped clock gives them all the same id", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "page", first: true, ...failed("0") });
    page.push({ t: "page", first: true, ...ok("0") });
    page.push({ t: "page", first: false, ...ok("0", { sent: true }) });
    page.evaluateResult = ok("0", { sent: true });
    const c = await session.finish();
    expect(c.loads.map((l) => [l.agent, l.sent])).toEqual([["boom", false], [null, true]]);
    expect(c).toMatchObject({ agent: "boom", recorded: 1 });
  });

  it("requests held of which no page recorded one: a worker's, or an iframe's of another site", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: resolveChaos({ seed: 1, delayMs: [0, 0] }) });
    page.push({ t: "page", first: true, ...ok("1") });
    expect(session.snapshot()).toMatchObject({ agent: null });
    await page.handler("**/*")(new FakeRoute(), request("http://app.test/api/x"));
    expect(session.snapshot()).toMatchObject({ agent: AGENT.unseen, recorded: 1 });
    page.push({ t: "page", first: false, ...ok("1", { sent: true }) });
    expect(await session.finish()).toMatchObject({ agent: null, recorded: 1 });
  });

  it("a page that never started GenClass, or that is closed, or that went away while it was asked", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "page", first: true, ...failed("1", { mode: null, model: null, agent: "not-started" }) });
    page.closed = true;
    const c = await session.finish();
    expect(page.evaluated).toEqual([]);
    expect(c).toMatchObject({ records: [], witnesses: [], mode: null, model: null, agent: "not-started", recorded: 0 });
    const gone = new FakePage();
    const s2 = await install(gone, { runtimeDir, model: "skip", chaos: null });
    gone.evaluate = async () => {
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
    const pages = [open("1", ok("1")), open("gone", new Error("Target closed")), open("closed", null), open("2", failed("2")), open("blank", null)];
    const target = Object.assign(new FakePage(), { pages: () => pages });
    const c = await (await install(target, { runtimeDir, model: "skip", chaos: null })).finish();
    expect(asked).toEqual(["1", "gone", "2", "blank"]);
    expect(target.evaluated).toEqual([]);
    expect(c).toMatchObject({ agent: "boom", recorded: 1 });
    expect(c.loads).toHaveLength(2);
    // a context that is gone has no pages to ask
    const dead = Object.assign(new FakePage(), {
      pages: (): OpenPageLike[] => {
        throw new Error("Target page, context or browser has been closed");
      },
    });
    expect(await (await install(dead, { runtimeDir, model: "skip", chaos: null })).finish()).toMatchObject({ agent: "not-loaded", loads: [] });
  });

  it("a page that does not answer is waited for ASK_CAP_MS, the others with it, and what it said before stands", async () => {
    const hangs: OpenPageLike = { evaluate: () => new Promise(() => undefined) };
    const page = Object.assign(new FakePage(), { pages: () => [hangs, { evaluate: async () => ok("2") }, hangs] });
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "page", first: true, ...ok("1") });
    page.push({ t: "witness", witness: 1 });
    const t = performance.now();
    expect(await session.finish()).toMatchObject({ agent: null, recorded: 2, witnesses: [1] });
    expect(performance.now() - t).toBeGreaterThanOrEqual(ASK_CAP_MS - 50);
    expect(performance.now() - t).toBeLessThan(ASK_CAP_MS + 1000);
  });

  it("once released it asks no page, and gives what was said until then", async () => {
    const page = new FakePage();
    let running = true;
    const session = await install(page, { runtimeDir, model: "skip", chaos: null, live: () => running });
    page.push({ t: "page", first: true, ...ok("1") });
    session.release();
    page.push({ t: "witness", witness: 1 });
    expect(await session.finish()).toMatchObject({ witnesses: [], recorded: 1 });
    expect(page.evaluated).toEqual([]);
    // the same for a test that is over, whatever becomes of the page
    const over = new FakePage();
    const s2 = await install(over, { runtimeDir, model: "skip", chaos: null, live: () => running });
    running = false;
    over.push({ t: "page", first: true, ...ok("1") });
    expect(s2.snapshot().loads).toEqual([]);
  });
});

describe("install: a page GenClass is not on", () => {
  /** What a page answers when it is asked, given its window, address and document. */
  const answer = (page: FakePage, w: Record<string, unknown>, location: Record<string, string>, document: Record<string, unknown>): unknown => new Function("window", "location", "document", `return ${page.evaluated[0]}`)(w, location, document);

  it("says so when an app's scripts are there: it was open before GenClass was put on the context, or the app opened it", async () => {
    const page = new FakePage();
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "page", first: true, ...ok("1") });
    page.evaluateResult = { absent: true, origin: "http://app.test" };
    const c = await session.finish();
    expect(c).toMatchObject({ agent: AGENT.absent, recorded: 1, mode: "observe" });
    expect(c.loads[1]).toEqual({ origin: "http://app.test", mode: null, model: null, agent: AGENT.absent, recorded: false, sent: false });
    const http = { protocol: "http:", origin: "http://app.test" };
    const html = { contentType: "text/html", scripts: [{}] };
    expect(answer(page, {}, http, html)).toEqual({ absent: true, origin: "http://app.test" });
    expect(answer(page, {}, http, { ...html, contentType: "application/xhtml+xml" })).toMatchObject({ absent: true });
    // the browser's own pages for a file or an address that is not there, a feed, an image, a page without scripts
    for (const [location, document] of [[http, { ...html, scripts: [] }], [http, { ...html, contentType: "image/svg+xml" }], [{ protocol: "about:", origin: "null" }, html], [{ protocol: "chrome-error:", origin: "null" }, html], [{ protocol: "file:", origin: "null" }, html]] as const) expect(answer(page, {}, location, document)).toBeNull();
    // one that has it answers for itself, also with nothing
    expect(answer(page, { __GENCLASS_PLAYWRIGHT__: { collect: () => "its own" } }, http, html)).toBe("its own");
    expect(answer(page, { __GENCLASS_PLAYWRIGHT__: { collect: () => null } }, http, html)).toBeNull();
  });

  /** An install on one page of a context, as the fixture's, and how another page of it is opened. */
  const fixture = async (): Promise<{ page: FakePage; context: Emitter; session: Awaited<ReturnType<typeof install>>; other(answers: unknown[]): Emitter }> => {
    const context = new Emitter();
    const page = Object.assign(new FakePage(), { context: () => context });
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    page.push({ t: "page", first: true, ...ok("1") });
    page.evaluateResult = ok("1");
    return { page, context, session, other: (answers) => Object.assign(new Emitter(), { evaluate: async () => (answers.length > 1 ? answers.shift() : answers[0]) }) };
  };
  const bare = (origin: string): Record<string, unknown> => ({ absent: true, origin });
  const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

  it("a page that two tests share hands over to the test that runs", async () => {
    const page = new FakePage();
    const real = page.exposeFunction.bind(page);
    // as Playwright: a function is exposed on a page once
    page.exposeFunction = async (name, fn) => {
      if (page.exposed.has(name)) throw new Error(`Function "${name}" has been already registered`);
      return real(name, fn);
    };
    const o = { runtimeDir, chaos: null, model: "skip" as const };
    const first = await install(page, o);
    page.push({ t: "witness", witness: 1 });
    expect((await first.finish()).witnesses).toEqual([1]);
    const second = await install(page, o);
    page.push({ t: "witness", witness: 2 });
    expect((await second.finish()).witnesses).toEqual([2]);
    expect(first.snapshot().witnesses).toEqual([1]);
  });

  it("the fixture's page has other pages next to it: one of the app's is said, wherever it was seen", async () => {
    const { page, context, session, other } = await fixture();
    // one that has loaded when Playwright tells of it, and one that gets its address later; the test's own page is told of too
    context.emit("page", page);
    const popup = other([bare("http://app.test")]);
    context.emit("page", popup);
    await settled();
    expect(session.snapshot()).toMatchObject({ agent: AGENT.otherPage, recorded: 1 });
    // the same origin again is no second page to tell of
    popup.emit("domcontentloaded");
    await settled();
    expect(session.snapshot().loads).toHaveLength(2);
    const late = other([null, bare("https://app.test:8443")]);
    context.emit("page", late);
    await settled();
    late.emit("domcontentloaded");
    await settled();
    const c = await session.finish();
    expect(c.loads.map((l) => [l.origin, l.agent])).toEqual([["http://app.test", null], ["http://app.test", AGENT.otherPage], ["https://app.test:8443", AGENT.otherPage]]);
    // the context may be the user's own and stay open: nothing listens to it any more
    expect([context.listeners, popup.listeners, late.listeners]).toEqual([[], [], []]);
  });

  it("not one of another site (a sign-in, a payment), one without scripts, one that has GenClass, or one that is gone", async () => {
    const { context, session, other } = await fixture();
    for (const answers of [[bare("https://login.other.test")], [null], [ok("9")]]) context.emit("page", other(answers));
    context.emit("page", Object.assign(new Emitter(), { evaluate: () => Promise.reject(new Error("Target closed")) }));
    context.emit("page", null);
    await settled();
    expect(await session.finish()).toMatchObject({ agent: null, recorded: 1 });
  });

  it("when the test's own page showed nothing, any other page is one of the app's", async () => {
    const context = new Emitter();
    const page = Object.assign(new FakePage(), { context: () => context });
    const session = await install(page, { runtimeDir, model: "skip", chaos: null });
    context.emit("page", Object.assign(new Emitter(), { evaluate: async () => bare("https://admin.test") }));
    await settled();
    expect(await session.finish()).toMatchObject({ mode: null, agent: AGENT.otherPage, recorded: 0 });
  });

  it("a page whose context cannot be asked is a page on its own; a whole context has no others", async () => {
    for (const context of [undefined, () => ({}), () => {
      throw new Error("gone");
    }]) {
      const session = await install(Object.assign(new FakePage(), { context }) as PageLike, { runtimeDir, model: "skip", chaos: null });
      expect(await session.finish()).toMatchObject({ agent: "not-loaded" });
    }
    const context = new Emitter();
    const whole = Object.assign(new FakePage(), { pages: () => [], context: () => context });
    await install(whole, { runtimeDir, model: "skip", chaos: null });
    expect(context.listeners).toEqual([]);
  });
});
