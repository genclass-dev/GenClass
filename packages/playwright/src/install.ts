// Puts GenClass on a Playwright page without touching the app under test, and collects what it saw. Node only, but
// Playwright-agnostic: it takes the few page methods it uses as an interface (PageLike), so unit tests drive it with
// a fake page and the fixture (fixture.ts) passes the real one.
//
// What it does to the page:
//   - serves @genclass/runtime's dist/ (resolved from the installed package, or `runtimeDir`) on the virtual
//     same-origin path RUNTIME_PATH ("/__genclass__/") with page.route, so the script-tag build, the agent entry and
//     anything the runtime loads later come from disk, never from a CDN;
//   - adds one init script (page.addInitScript): the page-side function of page.ts plus the script-tag build, so the
//     runtime starts before the app's first script, in observe mode with telemetry off and the model as chosen;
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
// worked out into one answer for the test by loads.ts, so the page a test ends on does not decide for the others.
//
// An install belongs to one test. The fixture finishes it with that test. The register entry installs on a browser
// context, which can stay open after its test: it passes `live` (asked before anything is taken or held) and calls
// release(), so that from the moment the test is over nothing is recorded and no request is held. The runtime's files
// are still served after that: the init script stays on the context, and a page that asks for them must get them.

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { ChaosScheduler, RUNTIME_PATH, isCandidate, isRuntimeUrl, type ResolvedChaos } from "./chaos.js";
import { AGENT, originOf, recorderOf, type ModelInfo, type PageLoad } from "./loads.js";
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

/** The page methods the installer uses (a subset of Playwright's Page, by shape). */
export interface PageLike extends Target, OpenPageLike {}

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
  /** Playwright's baseURL, when the test has one: it says which pages are the app's (loads.ts). */
  baseURL?: string;
  /** How long the test's pages may still be waited for when it ends: one for all of a test's contexts. Default: ASK_CAP_MS, for this install alone. */
  patience?: Patience;
}

/** What is left of the time the pages of one test are waited for at its end, in ms. */
export interface Patience {
  ms: number;
}

/** What one test collected. */
export interface Collected {
  /** Sink records of kind "detection" (likely tier), as the runtime sent them. */
  records: unknown[];
  /** The agent entry's witnesses, in order of appearance. */
  witnesses: unknown[];
  /** Every document of the test that told about itself. The five fields below are worked out from them (loads.ts). */
  loads: PageLoad[];
  /** The runtime's mode (null: it started on no page). */
  mode: string | null;
  /** Its model status (null: it started on no page). */
  model: ModelInfo | null;
  /** Null: its agent entry recorded the witnesses on every page of the app. Else why it did not on one (a word of AGENT, an error message). */
  agent: string | null;
  /** On how many page loads the agent entry ran. */
  recorded: number;
  /** The origin of a page of another site it could not record, when `agent` does not speak of it. */
  elsewhere: string | null;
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
/** The longest the pages of a test are asked and waited for at its end, in ms, all together. */
export const ASK_CAP_MS = 2000;
/** What the pages of a context get all the same when that time is used up. */
const MIN_ASK_MS = 250;
/** How long the request for the recorder may take to get here: one that a route of the test holds never comes. */
const GRACE_MS = 200;
/** The runtime's agent entry, in dist/: the recorder a page loads. */
const RECORDER_FILE = "agent.js";

const require = createRequire(import.meta.url);
const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};
const fileCache = new Map<string, Buffer>();

/** The runtime found is from before the agent entry (0.2.x). It would run in the page and record nothing: every test would look clean. */
export class OldRuntimeError extends Error {
  constructor(dir: string) {
    let version = "";
    try {
      version = String((JSON.parse(readFileSync(join(dir, "..", "package.json"), "utf8")) as { version?: unknown }).version ?? "");
    } catch {
      /* a dist/ on its own */
    }
    const what = /^[0-9A-Za-z.+-]{1,64}$/.test(version) ? `@genclass/runtime ${version} (${dir}) is too old` : `the @genclass/runtime in ${dir} is too old (it has no ${RECORDER_FILE})`;
    super(`@genclass/playwright: ${what}. This package needs 0.3.0-beta.1 or later: npm install @genclass/runtime@latest`);
  }
}

/** `dir` when it is the dist/ of a runtime this package can use. Throws with what is wrong with it, `noBuild` when it has no script-tag build. */
function usable(dir: string, noBuild: string): string {
  if (!existsSync(join(dir, "genclass.global.js"))) throw new Error(`@genclass/playwright: ${noBuild}`);
  if (!existsSync(join(dir, RECORDER_FILE))) throw new OldRuntimeError(dir);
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

/** The init script's source: the page function applied to its config and to the script-tag build wrapped in a function. */
export function initScriptContent(runtimeDir: string, cfg: PageScriptConfig): string {
  const global = readCached(join(runtimeDir, "genclass.global.js")).toString("utf8");
  return `(${genclassPageScript.toString()})(${JSON.stringify(cfg)}, function () {\n${global}\n});\n`;
}

/** A URL on the agent link's address (not merely one whose port starts with the same digits). */
export function isAgentUrl(url: string): boolean {
  return url === AGENT_URL || url.startsWith(`${AGENT_URL}/`);
}

/** The request came from an iframe that shows the app: one of the page's own origin, or a blank one the page fills. */
function inOwnIframe(frame: FrameLike): boolean {
  let top = frame;
  for (let i = 0, up = frame.parentFrame?.(); up && i < 32; i++, up = up.parentFrame?.()) top = up;
  if (top === frame) return false;
  const origin = originOf(frame.url());
  return origin === null || origin === "null" || origin === originOf(top.url());
}

/** `p`, or null when it has not settled by `until` (performance.now()). */
function by<T>(p: Promise<T>, until: number): Promise<T | null> {
  return new Promise((done, fail) => {
    const timer = setTimeout(() => done(null), Math.max(0, until - performance.now()));
    timer.unref?.();
    p.then(done, fail).finally(() => clearTimeout(timer));
  });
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
  return { records: [], witnesses: [], loads: [], mode: null, model: null, agent: AGENT.notLoaded, recorded: 0, elsewhere: null, plans: [], framed: 0, serviceWorker: false, modeOverridden: null };
}

/**
 * Installs GenClass on the page and returns the session to finish at the end of the test. Throws only before touching
 * the page (a runtime that cannot be found); everything after that is best effort.
 */
export async function install(page: PageLike | PagesLike, o: InstallOptions): Promise<Session> {
  const runtimeDir = resolveRuntimeDir(o.runtimeDir);
  const collected = nothingCollected();
  const loads = new Map<string, PageLoad>();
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

  /** The document `x` is from, heard from now. */
  const heard = (x: Record<string, unknown>): PageLoad => {
    const id = String(x.doc ?? "");
    const now = performance.now();
    let load = loads.get(id);
    if (!load) loads.set(id, (load = { origin: String(x.origin ?? ""), mode: null, model: null, agent: AGENT.notLoaded, recorded: false, from: now, to: now }));
    load.to = now;
    return load;
  };
  const readStatus = (load: PageLoad, x: Record<string, unknown>): void => {
    load.mode = typeof x.mode === "string" ? x.mode : null;
    load.model = x.model && typeof x.model === "object" ? (x.model as ModelInfo) : null;
    if (x.serviceWorker === true) collected.serviceWorker = true;
  };
  const readAgent = (load: PageLoad, reason: unknown, recorded: unknown): void => {
    load.agent = reason === null ? null : String(reason ?? "unknown");
    if (recorded === true) load.recorded = true;
  };
  const take = (item: unknown): void => {
    if (!live()) return;
    if (!item || typeof item !== "object") return;
    const x = item as Record<string, unknown>;
    if (x.t === "record" && x.record) collected.records.push(x.record);
    else if (x.t === "witness" && x.witness) collected.witnesses.push(x.witness);
    else if (x.t === "status") {
      readStatus(heard(x), x);
      if (typeof x.overridden === "string") collected.modeOverridden = x.overridden;
    } else if (x.t === "agent") readAgent(heard(x), x.reason, x.recorded);
  };
  await page.exposeFunction(binding, take);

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

  // when a page last asked for its recorder, and who waits for that
  let asked = -Infinity;
  let waiting: (() => void)[] = [];
  /** The request for the recorder of a page first heard from at `since` got here, or does within GRACE_MS. */
  const arrives = async (since: number): Promise<boolean> => {
    // a page says its first word before it asks, but the two come here by different ways
    const after = since - GRACE_MS;
    if (asked < after) await by(new Promise<void>((done) => waiting.push(done)), performance.now() + GRACE_MS);
    return asked >= after;
  };

  // the runtime's files, from disk
  await page.route(`**${RUNTIME_PATH}**`, async (route, request) => {
    try {
      const file = runtimeFile(runtimeDir, request.url());
      if (file === join(runtimeDir, RECORDER_FILE)) {
        asked = performance.now();
        for (const done of waiting) done();
        waiting = [];
      }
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

  /** Asks one open page what it has not said yet. It is gone, or never answers: what it said so far is what there is. */
  const ask = async (open: OpenPageLike, until: number): Promise<void> => {
    const question = async (what: string): Promise<PageLoad | null> => {
      if (open.isClosed?.()) return null;
      const r = await by(open.evaluate(`(function () { var a = window.__GENCLASS_PLAYWRIGHT__; return a ? ${what} : null; })()`), until);
      if (!r || typeof r !== "object") return null;
      const x = r as Record<string, unknown>;
      const load = heard(x);
      readStatus(load, x);
      readAgent(load, x.agent, x.recorded);
      return load;
    };
    let load: PageLoad | null = null;
    try {
      load = await question("a.collect()");
      // a test that ends as soon as its page has answered: GenClass runs there and its recorder is on its way. Asked
      // once more when that has loaded or failed to, so the file does not say "not loaded" of a page it checked
      if (load && load.mode !== null && load.agent === AGENT.notLoaded && (await arrives(load.from))) await question("a.settled()");
    } catch {
      /* the page went away meanwhile */
    }
    // it was open all that time
    if (load) load.to = performance.now();
  };
  const snapshot = (): Collected => {
    const list = [...loads.values()].map((l) => ({ ...l }));
    return { ...collected, records: collected.records.slice(), witnesses: collected.witnesses.slice(), loads: list, ...recorderOf(list, o.baseURL), plans: scheduler ? scheduler.plans.slice() : [] };
  };

  return {
    async finish(): Promise<Collected> {
      if (!released) {
        const patience = o.patience ?? { ms: ASK_CAP_MS };
        const start = performance.now();
        const until = start + Math.max(MIN_ASK_MS, patience.ms);
        let open: readonly OpenPageLike[] = [];
        try {
          open = "pages" in page ? page.pages() : [page];
        } catch {
          /* the context is gone */
        }
        await Promise.all(open.map((p) => ask(p, until)));
        patience.ms = Math.max(0, patience.ms - (performance.now() - start));
      }
      scheduler?.dispose();
      return snapshot();
    },
    snapshot,
    release(): void {
      released = true;
      scheduler?.dispose();
    },
  };
}
