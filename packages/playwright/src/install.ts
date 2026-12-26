// Puts GenClass on a Playwright page without touching the app under test, and collects what it saw. Node only, but
// Playwright-agnostic: it takes the few page methods it uses as an interface (PageLike), so unit tests drive it with
// a fake page and the fixture (fixture.ts) passes the real one.
//
// What it does to the page:
//   - serves @genclass/runtime's dist/ (resolved from the installed package, or `runtimeDir`) on the virtual
//     same-origin path RUNTIME_PATH ("/__genclass__/") with page.route, so anything the runtime loads later (its
//     model's worker) comes from disk, never from a CDN;
//   - adds one init script (page.addInitScript): the page-side function of page.ts plus the runtime's script-tag build
//     and its agent entry, so both start before the app's first script, in observe mode with telemetry off and the
//     model as chosen, whatever the page's Content-Security-Policy, the test's routes or a service worker allow it to
//     load;
//   - exposes one function (page.exposeFunction) the page pushes each finding through as it happens, so navigations
//     and an early page close lose nothing;
//   - with chaos, routes every request through the seeded scheduler (chaos.ts): a matched fetch/XHR request is held
//     for its planned time and then passed on with route.fallback(), so it still reaches the user's own routes
//     (context.route, routeFromHAR), the browser's network stack and its cache. Anything else is passed on at once.
// The page's agent link never sends a request (page.ts gives it a stand-in fetch); requests to its URL are aborted
// anyway as a safety net. Observe only: no hold on the page's side, no change to any request or response (chaos
// changes when a request leaves, never what it says). Every handler catches its own errors: a page that closes
// mid-test is not a failure.
//
// A test goes through several documents, and each tells about itself: what it says is kept with it (PageLoad) and
// worked out into one answer for the test by loads.ts, so the page a test ends on does not decide for the others. A
// page GenClass is not on cannot say so: the pages open at the end are asked, and an install on one page (the
// fixture's) looks at the others the test opens in that page's context.
//
// An install belongs to one test. The fixture finishes it with that test. The register entry installs on a browser
// context, which can stay open after its test: it passes `live` (asked before anything is taken or held) and calls
// release(), so that from the moment the test is over nothing is recorded and no request is held. The runtime's files
// are still served after that: the init script stays on the context, and a page that asks for them must get them.

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { Script } from "node:vm";
import { ChaosScheduler, RUNTIME_PATH, isCandidate, isRuntimeUrl, type ResolvedChaos } from "./chaos.js";
import { AGENT, recorderOf, type ModelInfo, type PageLoad, type Recorder } from "./loads.js";
import { genclassPageScript, type PageScriptConfig } from "./page.js";

export type { ModelInfo, PageLoad } from "./loads.js";

/** An open page, as far as it is asked at the end of a test (Playwright's Page, by shape). */
export interface OpenPageLike {
  evaluate(expression: string): Promise<unknown>;
  isClosed?(): boolean;
}

/** What the installer needs of what it installs on. */
interface Target {
  route(url: string, handler: (route: RouteLike, request: RequestLike) => Promise<void> | void): Promise<void>;
  addInitScript(script: { content: string }): Promise<void>;
  exposeFunction(name: string, fn: (item: unknown) => unknown): Promise<void>;
}

/** Something that tells of events (Playwright's BrowserContext and Page, by shape). */
interface Emitter {
  on(event: string, listener: (x: unknown) => void): unknown;
  off?(event: string, listener: (x: unknown) => void): unknown;
}

/** The page methods the installer uses (a subset of Playwright's Page, by shape). */
export interface PageLike extends Target, OpenPageLike {
  /** Its browser context, asked for the other pages the test opens. */
  context?(): object;
}

/** What stands for a whole browser context (wrap.ts): its routes, script and function cover every page it opens. */
export interface PagesLike extends Target {
  /** The pages open now. */
  pages(): readonly OpenPageLike[];
}

export interface RouteLike {
  fulfill(options: { status?: number; headers?: Record<string, string>; body?: string | Buffer; contentType?: string }): Promise<void>;
  fallback(): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

export interface RequestLike {
  url(): string;
  method(): string;
  resourceType(): string;
  headers(): Record<string, string>;
  frame(): FrameLike;
}

export interface FrameLike {
  url(): string;
  /** The frame this one is in (null: it is the page's main frame). */
  parentFrame?(): FrameLike | null;
}

export interface InstallOptions {
  /** The runtime's dist/ directory. Default: the installed @genclass/runtime package's. */
  runtimeDir?: string;
  /** "skip": no model (the file carries witnesses only). "load": the runtime loads its model. */
  model: "skip" | "load";
  /** With `model: "load"`: a model directory URL (the runtime's `model.baseUrl`). */
  modelUrl?: string;
  /** Resolved chaos, or null for none. */
  chaos: ResolvedChaos | null;
  /** The name of the function exposed for the page to hand items over through. Default BINDING. */
  binding?: string;
  /**
   * Asked each time the page hands something over and each time a request could be held: false when the test this
   * install belongs to is no longer the one running. The item is then dropped and the request passed on at once, so
   * nothing is filed under a test that did not see it. Default: always live (the fixture finishes with its test).
   */
  live?: () => boolean;
}

/** What one test collected. Its mode, model, agent and recorded are worked out from its `loads` (loads.ts). */
export interface Collected extends Recorder {
  /** Sink records of kind "detection" (likely tier), as the runtime sent them. */
  records: unknown[];
  /** The agent entry's witnesses, in order of appearance. */
  witnesses: unknown[];
  /** Every document of the test that told about itself, and those GenClass was not on, in the order they were heard of. */
  loads: PageLoad[];
  /** The chaos plans applied, in request order. */
  plans: { key: string; delayMs: number }[];
  /** Of the requests chaos held, those an iframe of the app's own sent: the runtime is in the top frame only. */
  framed: number;
  /** A service worker controlled the page when the fixture collected (page.route does not see what it handles). */
  serviceWorker: boolean;
  /** The URL or localStorage switch had put the runtime in another mode; the fixture set it back to observe. */
  modeOverridden: string | null;
}

export interface Session {
  /** Collect what the page still holds, release every chaos hold, and return everything seen. */
  finish(): Promise<Collected>;
  /**
   * What the page handed over so far, without asking it and without releasing anything: for a caller that cannot
   * wait (the process is exiting with the page still open). A copy; `finish()` stays the complete answer.
   */
  snapshot(): Collected;
  /**
   * Stops the install without asking the page: every held request leaves now, later ones are passed on at once, and
   * nothing the page hands over from here on is kept. For a page that is still open when its test is over.
   * `snapshot()` then gives what was handed over until this call; `finish()` no longer asks the page.
   */
  release(): void;
}

/** The name of the function the fixture exposes on a page. */
export const BINDING = "__genclassPlaywright";
/**
 * The name of the function the register entry exposes on a browser context. A name of its own: Playwright refuses a
 * page-level function whose name the page's context already has, so with one shared name a page-level install next to
 * a context-level one would throw into the test. With two names, the second init script to run stops at the first
 * one's window.__GENCLASS_PLAYWRIGHT__ and nothing is installed twice.
 */
export const CONTEXT_BINDING = "__genclassPlaywrightContext";
/** The loopback URL the page's agent link is pointed at; the fixture aborts every request to it. */
export const AGENT_URL = "http://127.0.0.1:9";
/** The longest the pages open at the end of a test are waited for, in ms: a page that is busy does not answer. */
export const ASK_CAP_MS = 2000;
/** The runtime's agent entry, in dist/: the recorder. */
const RECORDER_FILE = "agent.js";
/** Asks a page what it holds. A page GenClass is not on says that when it has scripts, so an app's; one where no script of an app can run says nothing. */
const ASK = `(function () {
  var a = window.__GENCLASS_PLAYWRIGHT__;
  if (a) return a.collect();
  return /^https?:$/.test(location.protocol) && /html/.test(document.contentType) && document.scripts.length ? { absent: true, origin: location.origin } : null;
})()`;

const require = createRequire(import.meta.url);
const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};
const fileCache = new Map<string, Buffer>();
const recorderCache = new Map<string, string>();

/** The runtime found is not one this package can use. In a page it would record nothing, and every test would look clean. */
export class RuntimeVersionError extends Error {
  constructor(dir: string, what: "old" | "unknown") {
    let version = "";
    try {
      version = String((JSON.parse(readFileSync(join(dir, "..", "package.json"), "utf8")) as { version?: unknown }).version ?? "");
    } catch {
      /* a dist/ on its own */
    }
    const which = /^[0-9A-Za-z.+-]{1,64}$/.test(version) ? `@genclass/runtime ${version} (${dir})` : `the @genclass/runtime in ${dir}`;
    super(
      `@genclass/playwright: ${which} ` +
        (what === "old"
          ? `is too old (it has no ${RECORDER_FILE}). This package needs 0.3.0-beta.1 or later: npm install @genclass/runtime@latest`
          : `has an ${RECORDER_FILE} this package cannot read. Update both: npm install @genclass/playwright@latest @genclass/runtime@latest`),
    );
  }
}

/** `dir` when it is the dist/ of a runtime this package can use. Throws with what is wrong with it, `noBuild` when it has no script-tag build. */
function usable(dir: string, noBuild: string): string {
  if (!existsSync(join(dir, "genclass.global.js"))) throw new Error(`@genclass/playwright: ${noBuild}`);
  if (!existsSync(join(dir, RECORDER_FILE))) throw new RuntimeVersionError(dir, "old");
  recorderBody(dir);
  return dir;
}

const noBuildIn = (dir: string): string => `${dir} has no genclass.global.js: the installed @genclass/runtime has no build`;

/** The installed @genclass/runtime's dist/ directory (its package.json export), or `given`. Throws when neither exists or it is a runtime this package cannot use. */
export function resolveRuntimeDir(given?: string): string {
  if (given) {
    const dir = resolve(given);
    return usable(dir, `runtimeDir ${dir} has no genclass.global.js (point it at @genclass/runtime's dist/)`);
  }
  let pkg: string;
  try {
    pkg = require.resolve("@genclass/runtime/package.json");
  } catch {
    throw new Error("@genclass/playwright: @genclass/runtime is not installed (npm install -D @genclass/runtime), or pass genclass.runtimeDir");
  }
  const dir = join(dirname(pkg), "dist");
  return usable(dir, noBuildIn(dir));
}

/**
 * The same for a suite that was not written for GenClass (the register entry and its command): the directory given,
 * else the package installed next to this one (`installed`), else the project's own, resolved from `cwd`. Throws
 * what is wrong with the one it ends at, or that there is none.
 */
export function findRuntimeDir(given: string | undefined, cwd: string, installed: () => string = () => resolveRuntimeDir()): string {
  if (given) return resolveRuntimeDir(given);
  let none: unknown;
  try {
    return installed();
  } catch (e) {
    none = e;
  }
  let own: string;
  try {
    own = join(dirname(createRequire(join(cwd, "noop.js")).resolve("@genclass/runtime/package.json")), "dist");
  } catch {
    throw none;
  }
  return usable(own, noBuildIn(own));
}

function readCached(path: string): Buffer {
  let b = fileCache.get(path);
  if (!b) {
    b = readFileSync(path);
    fileCache.set(path, b);
  }
  return b;
}

/**
 * The recorder as the body of a function that returns what its file exports, because an init script is no module. The
 * runtime keeps dist/agent.js one file without imports that ends in its one export statement (its test
 * agent-file.test.ts); a file of another shape is refused here, before it could keep the whole init script from running.
 */
function recorderBody(dir: string): string {
  const path = join(dir, RECORDER_FILE);
  let body = recorderCache.get(path);
  if (body === undefined) {
    const source = readCached(path).toString("utf8");
    const at = source.lastIndexOf("export");
    const names = at < 0 ? null : /^export\s*\{([\w$,\s]+)\}\s*;?\s*(?:\/\/.*\s*)*$/.exec(source.slice(at));
    if (!names) throw new RuntimeVersionError(dir, "unknown");
    const exported = names[1]
      .split(",")
      .map((x) => x.trim().split(/\s+as\s+/))
      .filter(([name]) => name)
      .map(([name, as]) => (as ? `${as}: ${name}` : name));
    body = `"use strict";\n${source.slice(0, at)}\nreturn { ${exported.join(", ")} };`;
    try {
      new Script(`(function () {\n${body}\n})`);
    } catch {
      throw new RuntimeVersionError(dir, "unknown");
    }
    recorderCache.set(path, body);
  }
  return body;
}

/** The init script's source: the page function applied to its config, and to the script-tag build and the recorder, each wrapped in a function. */
export function initScriptContent(runtimeDir: string, cfg: PageScriptConfig): string {
  const global = readCached(join(runtimeDir, "genclass.global.js")).toString("utf8");
  return `(${genclassPageScript.toString()})(${JSON.stringify(cfg)}, function () {\n${global}\n}, function () {\n${recorderBody(runtimeDir)}\n});\n`;
}

/** A URL on the agent link's address (not merely one whose port starts with the same digits). */
export function isAgentUrl(url: string): boolean {
  return url === AGENT_URL || url.startsWith(`${AGENT_URL}/`);
}

/** A part of an address, or null when it is none. */
function partOf(url: string, part: "origin" | "hostname"): string | null {
  try {
    return new URL(url)[part];
  } catch {
    return null;
  }
}

const originOf = (url: string): string | null => partOf(url, "origin");

/** The request came from an iframe that shows the app: one of the page's own origin, or a blank one the page fills. */
function inOwnIframe(frame: FrameLike): boolean {
  let top = frame;
  for (let i = 0, up = frame.parentFrame?.(); up && i < 32; i++, up = up.parentFrame?.()) top = up;
  if (top === frame) return false;
  const origin = originOf(frame.url());
  return origin === null || origin === "null" || origin === originOf(top.url());
}

/** What there is to say of a page GenClass was not on. */
const unrecorded = (origin: string, agent: string): PageLoad => ({ origin, mode: null, model: null, agent, recorded: false, sent: false });

/**
 * Calls `found` with the origin of each page of an app that loads in `page`'s browser context besides `page` and has
 * no GenClass. Returns how to stop. A context can be the user's own and stay open for the next test.
 */
function watchOthers(page: PageLike, found: (origin: string) => void): () => void {
  const stops: (() => void)[] = [];
  const listen = (to: Emitter, event: string, listener: (x: unknown) => void): void => {
    to.on(event, listener);
    stops.push(() => void to.off?.(event, listener));
  };
  const watch = (other: unknown): void => {
    if (other === page || typeof (other as Partial<Emitter> | null)?.on !== "function") return;
    const look = async (): Promise<void> => {
      try {
        const x = (await (other as OpenPageLike).evaluate(ASK)) as { absent?: unknown; origin?: unknown } | null;
        if (x?.absent === true) found(String(x.origin));
      } catch {
        /* it was closed, or went on */
      }
    };
    listen(other as Emitter, "domcontentloaded", () => void look());
    // a window the app opened is told of late: its document may have loaded already
    void look();
  };
  try {
    const context = page.context?.() as Emitter | undefined;
    if (typeof context?.on === "function") listen(context, "page", watch);
  } catch {
    /* a page of another shape */
  }
  return () => {
    for (const stop of stops.splice(0))
      try {
        stop();
      } catch {
        /* it is gone */
      }
  };
}

/** The file inside dist/ a request for RUNTIME_PATH names, or null when it is not a plain file path inside it. */
export function runtimeFile(runtimeDir: string, url: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  if (!pathname.startsWith(RUNTIME_PATH)) return null;
  const rel = pathname.slice(RUNTIME_PATH.length);
  if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(rel) || rel.split("/").some((s) => s === "." || s === "..")) return null;
  const abs = resolve(runtimeDir, ...rel.split("/"));
  if (!abs.startsWith(resolve(runtimeDir) + sep)) return null;
  return abs;
}

/** What nothing was collected of. */
export function nothingCollected(): Collected {
  return { records: [], witnesses: [], loads: [], plans: [], framed: 0, serviceWorker: false, modeOverridden: null, ...recorderOf([], 0) };
}

/** Who gets what a page hands over. Playwright exposes a function on a page once, and tests can share a page. */
const takers = new WeakMap<object, { take: (item: unknown) => void }>();

/**
 * Installs GenClass on the page and returns the session to finish at the end of the test. Throws only before touching
 * the page (a runtime that cannot be found); everything after that is best effort.
 */
export async function install(page: PageLike | PagesLike, o: InstallOptions): Promise<Session> {
  const runtimeDir = resolveRuntimeDir(o.runtimeDir);
  const collected = nothingCollected();
  const documents = new Map<string, PageLoad>();
  const scheduler = o.chaos ? new ChaosScheduler(o.chaos) : null;
  const binding = o.binding ?? BINDING;
  let released = false;
  // the test this install belongs to is still the one running (a `live` that throws counts as over: never misfile)
  const live = (): boolean => {
    if (released) return false;
    if (!o.live) return true;
    try {
      return o.live() !== false;
    } catch {
      return false;
    }
  };

  /** What a document says about itself. Its first word begins a new one: a test can stop the clock that tells them apart. */
  const hear = (x: Record<string, unknown>): void => {
    const id = String(x.doc);
    let load = x.first === true ? undefined : documents.get(id);
    if (!load) {
      load = unrecorded(String(x.origin ?? ""), "");
      documents.set(id, load);
      collected.loads.push(load);
    }
    load.mode = typeof x.mode === "string" ? x.mode : null;
    load.model = x.model && typeof x.model === "object" ? (x.model as ModelInfo) : null;
    load.agent = x.agent === null ? null : String(x.agent ?? "unknown");
    load.recorded = x.recorded === true;
    if (x.sent === true) load.sent = true;
    if (x.serviceWorker === true) collected.serviceWorker = true;
    if (typeof x.overridden === "string") collected.modeOverridden = x.overridden;
  };
  const take = (item: unknown): void => {
    if (!live()) return;
    if (!item || typeof item !== "object") return;
    const x = item as Record<string, unknown>;
    if (x.t === "record" && x.record) collected.records.push(x.record);
    else if (x.t === "witness" && x.witness) collected.witnesses.push(x.witness);
    else if (x.t === "page") hear(x);
  };
  // a page that several tests share has the function already: from now on it hands over to this test
  const taker = takers.get(page);
  if (taker) taker.take = take;
  else {
    const now = { take };
    await page.exposeFunction(binding, (item: unknown) => now.take(item));
    takers.set(page, now);
  }

  // chaos first: the routes below are matched before it (Playwright tries the last registered handler first)
  if (scheduler) {
    const chaos = scheduler.chaos;
    await page.route("**/*", async (route, request) => {
      try {
        const url = request.url();
        if (isRuntimeUrl(url) || isAgentUrl(url)) return await route.fallback();
        // the test is over (a context kept for later tests): its chaos is not theirs
        if (!live()) return await route.fallback();
        let frameUrl = "";
        let iframe = false;
        try {
          const frame = request.frame();
          frameUrl = frame.url();
          iframe = inOwnIframe(frame);
        } catch {
          /* a detached frame */
        }
        const origin = originOf(url);
        let accept = "";
        try {
          accept = request.headers()["accept"] ?? "";
        } catch {
          /* no headers */
        }
        const req = { url, method: request.method(), resourceType: request.resourceType(), sameOrigin: origin !== null && origin === originOf(frameUrl), accept };
        // planned now, in the order the page sent its requests; the request itself is only held, never fetched here
        if (isCandidate(req, chaos.match)) {
          if (iframe) collected.framed++;
          await scheduler.hold(scheduler.plan(req.method, req.url, req.sameOrigin));
        }
        await route.fallback();
      } catch {
        /* the page closed while the request was held */
      }
    });
  }

  // the runtime's files, from disk
  await page.route(`**${RUNTIME_PATH}**`, async (route, request) => {
    try {
      const file = runtimeFile(runtimeDir, request.url());
      if (!file || !existsSync(file)) return await route.fulfill({ status: 404, contentType: "text/plain", body: "not found" });
      await route.fulfill({ status: 200, headers: { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }, body: readCached(file) });
    } catch {
      /* the page closed */
    }
  });
  // the page's agent link sends nothing (page.ts gives it a stand-in fetch); should anything still ask, never let it
  // reach a bridge
  await page.route(`${AGENT_URL}/**`, (route) => route.abort("connectionrefused").catch(() => undefined));

  const cfg: PageScriptConfig = {
    base: RUNTIME_PATH,
    model: o.model === "load" ? (o.modelUrl ? { baseUrl: o.modelUrl } : {}) : false,
    agentUrl: AGENT_URL,
    binding,
  };
  await page.addInitScript({ content: initScriptContent(runtimeDir, cfg) });

  // the origins of the other pages of a test GenClass is not on, for an install on one page
  const others = new Set<string>();
  const unwatch = "pages" in page ? null : watchOthers(page, (origin) => live() && others.add(origin));

  /** Asks an open page what it has not said yet. One that is gone or does not answer has said what there is. */
  const ask = async (open: OpenPageLike): Promise<void> => {
    try {
      if (open.isClosed?.()) return;
      const x = (await open.evaluate(ASK)) as Record<string, unknown> | null;
      if (x?.absent === true) collected.loads.push(unrecorded(String(x.origin), AGENT.absent));
      else if (x && typeof x === "object") hear(x);
    } catch {
      /* the page went away meanwhile */
    }
  };
  const snapshot = (): Collected => {
    const loads = collected.loads.map((l) => ({ ...l }));
    // one of the app's: on a host the test's own page was on, or any when that was on none
    const hosts = new Set(loads.map((l) => partOf(l.origin, "hostname")));
    for (const origin of others) if (!hosts.size || hosts.has(partOf(origin, "hostname"))) loads.push(unrecorded(origin, AGENT.otherPage));
    const plans = scheduler ? scheduler.plans.slice() : [];
    return { ...collected, records: collected.records.slice(), witnesses: collected.witnesses.slice(), loads, plans, ...recorderOf(loads, plans.length) };
  };

  return {
    async finish(): Promise<Collected> {
      if (!released) {
        let open: readonly OpenPageLike[] = [];
        try {
          open = "pages" in page ? page.pages() : [page];
        } catch {
          /* the context is gone */
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(open.map(ask)), new Promise<void>((done) => void (timer = setTimeout(done, ASK_CAP_MS)))]);
        clearTimeout(timer);
      }
      unwatch?.();
      scheduler?.dispose();
      return snapshot();
    },
    snapshot,
    release(): void {
      released = true;
      unwatch?.();
      scheduler?.dispose();
    },
  };
}
