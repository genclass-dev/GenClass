// @genclass/runtime public facade (CONTRACT §2).
//
//   import { GenClass } from "@genclass/runtime";
//   GenClass.init();

import type { Clock, CreateOptions, DecisionProvider, InitOptions, Mode, ModelOptions, ModelStatus, ObserverName, Runtime } from "./types.js";
import { RuntimeImpl } from "./runtime.js";
import { TextProvider, textCode } from "./model/start.js";
import { ReflexProvider } from "./reflex/start.js";
import { situationCode, type SituationCode } from "./situation/index.js";
import { deviceEnv, evalLoadIf } from "./model/device.js";
import { startTelemetry } from "./telemetry/index.js";
import { telemetryOff, type TelemetryClient } from "./telemetry/client.js";
import { resolveToken } from "./token.js";
import { protect, setProtectResolver } from "./protect.js";
import { devHost } from "./devhost.js";
import { late } from "./late.js";
import { startVisual } from "./visual/start.js";
import { startAnalytics } from "./analytics/start.js";
import { startWatch } from "./watch/start.js";

export * from "./types.js";
export { browserClock } from "./clock.js";
export { GenClassUnavailableError } from "./errors.js";
export { createModelHost, DEFAULT_MODEL_BASE_URL } from "./model/start.js";
export type { ModelHost, ModelHostOptions, ModelHostStatus, ModelHostStats, ModelEvaluateRequest } from "./model/host.js";
export {
  GenClassModelError,
  ModelNotReadyError,
  MaxTokensExceededError,
  ModelInputError,
  ModelUnsupportedError,
  ModelTimeoutError,
  ModelAbortedError,
  ModelBusyError,
  ModelDisposedError,
  ModelLoadError,
  ModelIntegrityError,
  ModelInferenceError,
} from "./model/error-types.js";
export type { ModelErrorCode, LoadAttempt } from "./model/error-types.js";
export { stateText, stateChars, sectionLimits, STATE_CHAR_BUDGET, COMPACT_BUDGET } from "./situation/serialize.js";
export { BUILTIN_ACTIONS, TRIGGER_ACTIONS, REFLEX_ACTIONS, PASSIVE, DEFAULT_DIAGNOSES } from "./situation/questions.js";
export { describeElement } from "./observe/dom-user.js";
export { RuntimeImpl } from "./runtime.js";
export { DEFAULT_TELEMETRY_ENDPOINT, TELEMETRY_SCHEMA, TELEMETRY_NOTICE } from "./telemetry/index.js";
export { RUNTIME_VERSION } from "./version.js";
export { PROTECT_PRESETS, PRESET_PREFIX, protectPreset } from "./presets.js";
export type { ProtectPresetName } from "./presets.js";
export { AUDIT_SCHEMA } from "./decide/audit.js";
export { protect } from "./protect.js";
export { TOKEN_PATTERN, isValidToken } from "./token.js";

/** fetch as it was when this module loaded: the model host downloads with it, so GenClass never observes itself. */
const NATIVE_FETCH: typeof fetch | undefined =
  typeof (globalThis as { fetch?: unknown }).fetch === "function" ? (globalThis.fetch as typeof fetch).bind(globalThis) : undefined;

function failedProvider(message: string): DecisionProvider {
  const err = new Error(message);
  const status: ModelStatus = { state: "error", error: message };
  return {
    status,
    ready: () => Promise.reject(err),
    evaluate: () => Promise.reject(err),
  };
}

function skippedProvider(reason: string): DecisionProvider {
  const err = new Error(`model skipped: ${reason}`);
  return { status: { state: "skipped", reason }, ready: () => Promise.reject(err), evaluate: () => Promise.reject(err) };
}

export { deviceEnv, evalLoadIf, DEFAULT_LOAD_IF } from "./model/device.js";

function makeHost(m: ModelOptions, fetchFn: typeof fetch | undefined, clock: Clock | undefined, g: Record<string, unknown> = globalThis as never): DecisionProvider {
  try {
    const env = deviceEnv(g);
    const warn = (s: string) => (g.console as Console | undefined)?.warn?.(`[GenClass] ${s}`);
    const li = evalLoadIf(m, env, warn);
    if (typeof li === "object") return skippedProvider(li.skip);
    const mo: ModelOptions = li === "lazy" ? { ...m, preload: "lazy" } : m;
    return new TextProvider(() => textCode().then((x) => x.createText(mo, env, fetchFn, clock)), mo.preload === "lazy");
  } catch (e) {
    return failedProvider(`model host unavailable: ${(e as Error)?.message ?? e}`);
  }
}

/**
 * Advanced/headless runtime (sim, tests, SSR). No model unless `model` options or a `decider` are given. No
 * telemetry unless `telemetry` is set (GenClass.init turns it on by default in a browser).
 */
export function createRuntime(options: CreateOptions = {}): Runtime {
  // decides from its first moment: it brings along what GenClass.init() loads after an app's first load
  return buildRuntime(options, false, situationCode);
}

/** The valid token each runtime started with (GenClass.init's "already running" warning compares against it). */
const tokenOf = new WeakMap<Runtime, string>();

/**
 * createRuntime, with `telemetryDefaultOn` for GenClass.init in a browser: an unset `telemetry` option then means
 * "on, except where the default stays off" (local and private hosts, see resolveTelemetry). Passing `telemetry: true`
 * instead would read as an explicit opt-in and send from localhost too.
 */
function buildRuntime(options: CreateOptions, telemetryDefaultOn: boolean, code?: SituationCode): Runtime {
  const { reflex, ...d } = makeDecider(options);
  const rt = new RuntimeImpl({ ...options, ...d, ...(code ? { situationCode: code } : {}) });
  if (reflex) reflex.rt = rt;
  startParts(rt, options, telemetryDefaultOn);
  return rt;
}

/** The model these options ask for. */
function makeDecider(options: CreateOptions): { decider: DecisionProvider | null; ownsDecider: boolean; reflex?: ReflexProvider } {
  let decider: DecisionProvider | null | undefined = options.decider;
  let owns = false;
  let reflex: ReflexProvider | undefined;
  if (decider === undefined && options.model && typeof options.model === "object") {
    owns = true;
    const g = (options.global ?? globalThis) as { fetch?: typeof fetch };
    const nf = options.global ? (typeof g.fetch === "function" ? g.fetch.bind(g) : undefined) : NATIVE_FETCH;
    const m = options.model;
    const text = (o: ModelOptions = m) => makeHost(o, nf, options.clock, (options.global ?? globalThis) as never);
    // reworded or added answers are words: only the text model can read them
    const v = options.vocabulary;
    reflex = m.engine !== "text" && !v?.diagnoses && !v?.actions ? new ReflexProvider(() => text({ ...m, preload: "lazy" }), m.preload === "lazy") : undefined;
    decider = reflex ?? text();
  }
  return { decider: decider ?? null, ownsDecider: owns, reflex };
}

/** What runs next to the runtime and hears from it: visual checks, diagnostics, analytics, Live Watch. */
function startParts(rt: RuntimeImpl, options: CreateOptions, telemetryDefaultOn: boolean): void {
  const con = () => (rt.global.console as Console | undefined) ?? (globalThis as { console?: Console }).console;
  const token = resolveToken(options.token, (m) => con()?.warn?.(`[GenClass] ${m}`));
  if (token) tokenOf.set(rt, token);
  if (options.enabled === false) rt.telemetry = telemetryOff("disabled");
  else {
    // measured visual checks (docs/runtime/VISUAL.md): "local" by default with GenClass.init() in a browser
    rt.vis = startVisual(rt, options.visual, telemetryDefaultOn);
    rt.telemetry = startTelemetry(
      rt,
      options.telemetry,
      telemetryDefaultOn,
      {
        model: rt.modelKind,
        ...(options.triage ? { triage: options.triage } : {}),
        ...(options.shadow ? { shadow: options.shadow } : {}),
        ...(options.policy?.holdWrites ? { holdWrites: true } : {}),
      },
      token,
    );
  }
  // interaction analytics (docs/runtime/ANALYTICS.md): off unless the app turns them on; they need telemetry and a token
  rt.analytics = startAnalytics(rt, options.analytics);
  // Live Watch and recordings (docs/runtime/LIVE-WATCH.md, beta): off unless the app turns it on; telemetry and a token
  rt.watch = startWatch(rt, options.watch);
  // a token with telemetry off: say so once in debug; on a local host always (a developer trying the dashboard from
  // localhost would otherwise wait for data that never comes)
  const why = rt.telemetry.reason;
  if (token && !rt.telemetry.enabled && (options.debug || why === "local"))
    import("./sentences.js").then((m) => con()?.info?.(`[GenClass] ${m.unfed(why)}`)).catch(() => undefined);
}

const MODES: readonly Mode[] = ["observe", "guard", "heal"];
const ALL_OFF: Record<ObserverName, boolean> = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };

/** `?genclass=off|observe|guard|heal` in the URL, or localStorage.genclass. */
function killSwitch(g: Record<string, unknown>): string | null {
  let v: string | null = null;
  try {
    const loc = g.location as { search?: string } | undefined;
    if (loc?.search) v = new URLSearchParams(loc.search).get("genclass");
  } catch {
    /* ignore */
  }
  if (!v) {
    try {
      const ls = g.localStorage as Storage | undefined;
      v = ls?.getItem("genclass") ?? null;
    } catch {
      /* ignore */
    }
  }
  return v ? v.trim().toLowerCase() : null;
}

/** A runtime that watches nothing and asks nobody. */
const inert = (): Runtime => buildRuntime({ observe: ALL_OFF, decider: null, report: "silent", mode: "observe", telemetry: false }, false);

let current: Runtime | null = null;
let warnedIgnored: Runtime | null = null;

export const GenClass = {
  /**
   * Install GenClass (idempotent: a second call returns the same runtime and ignores its options, except
   * `telemetry: false`, which turns the diagnostics off from then on; asking for another mode then logs one warning).
   * Never throws.
   */
  init(options: InitOptions = {}): Runtime {
    if (current) {
      try {
        if (options.telemetry === false) endTelemetry(current as RuntimeImpl);
        if (warnedIgnored !== current) warnIgnored(current, options);
      } catch {
        /* neither breaks the app */
      }
      return current;
    }
    try {
      return initUnsafe(options);
    } catch (e) {
      const g = globalThis as unknown as Record<string, unknown>;
      (g.console as Console | undefined)?.warn?.(`[GenClass] Could not start (${(e as Error)?.message ?? e}); running without it.`);
      current = inert();
      return current;
    }
  },
  get runtime(): Runtime | null {
    return current;
  },
  /** Uninstall observers, terminate the model worker. */
  destroy(): void {
    const r = current;
    current = null;
    r?.destroy();
  },
  /** The same as the named export protect(): wrap a function so GenClass tracks and protects each call. */
  protect,
};

setProtectResolver(() => (current instanceof RuntimeImpl ? current : null));

/**
 * GenClass.init({ telemetry: false }) on a running runtime (the zero-code entries start it before app code runs):
 * nothing more is sent, what was waiting is dropped, and what needs telemetry (analytics, Live Watch) stops with it.
 */
function endTelemetry(rt: RuntimeImpl): void {
  const t = rt.telemetry;
  if (!t?.enabled) return;
  rt.telemetry = telemetryOff("option");
  (t as TelemetryClient).stop(true);
  rt.watch?.stop();
  rt.analytics?.stop();
  console.info("[GenClass] Diagnostics are off.");
}

/**
 * GenClass.init on a running runtime ignores its other options: one console warning per runtime when the call asks for a
 * different mode, token or scope, saying where each can be set instead (the zero-code entries start GenClass before
 * app code runs, so a later GenClass.init({ token, scope }) cannot reach them). The sentences are a file of their own
 * (sentences.ts), loaded when there is something to say.
 */
function warnIgnored(rt: Runtime, o: InitOptions): void {
  const mode = !!o.mode && o.mode !== rt.mode;
  const token = typeof o.token === "string" && o.token.trim() !== "" && o.token.trim() !== (tokenOf.get(rt) ?? "");
  const scope = (o.scope === "app" || o.scope === "functions") && o.scope !== ((rt as unknown as { scope?: string }).scope ?? "app");
  if (!mode && !token && !scope) return;
  warnedIgnored = rt;
  const say = (m: string) => console.warn(`[GenClass] Already running in ${was} mode${m}`);
  const was = rt.mode;
  import("./sentences.js").then(
    (m) => say(m.ignored(o, mode, token, scope)),
    () => say(": this call's options are ignored."),
  );
}

/** The app's options with the page's own switch applied; null: the switch says off. */
function settled(options: InitOptions, g: Record<string, unknown>): CreateOptions | null {
  const ks = killSwitch(g);
  if (ks === "off") return null;
  // The URL / localStorage switch may only lower the app's mode (OPTIONS-SPEC §3; observe when the app sets none),
  // so a crafted link cannot raise a production site to guard or heal. `debug` changes nothing here (it is console
  // logging only). It may raise only on a development host (src/devhost.ts: a dev server's port on a loopback name,
  // or *.test), never on hosts that only look local (Capacitor, Tauri, Electron, intranet names, private addresses).
  const rank = (m: string | undefined) => (m === "heal" ? 2 : m === "guard" ? 1 : 0);
  const base = options.mode ?? "observe";
  let dev = false;
  try {
    dev = devHost(g.location as Parameters<typeof devHost>[0]);
  } catch {
    /* no location */
  }
  const mode = ks && (MODES as readonly string[]).includes(ks) && (dev || rank(ks) <= rank(base)) ? (ks as Mode) : options.mode;
  const o: CreateOptions = { ...options };
  if (mode) o.mode = mode;
  // anonymous diagnostics: on by default in a browser (TELEMETRY.md), off by default on local and private hosts;
  // opt-outs are checked in resolveTelemetry. An unset option stays unset (an explicit `true` would send from
  // localhost too).
  if (inBrowser(g) && options.decider === undefined && options.model !== false && options.enabled !== false) {
    o.model = options.model ?? {};
    // a dynamic enabled source: never download before it says on
    if (typeof options.enabled === "function" || (typeof options.enabled === "object" && options.enabled)) o.model = { ...o.model, preload: "lazy" };
  }
  return o;
}

const inBrowser = (g: Record<string, unknown>) => typeof g.window === "object" && typeof g.document === "object";

function initUnsafe(options: InitOptions): Runtime {
  const g = globalThis as unknown as Record<string, unknown>;
  const o = settled(options, g);
  if (!o) {
    (g.console as Console | undefined)?.info?.('[GenClass] Disabled by ?genclass=off or localStorage.genclass = "off": nothing is installed.');
    current = inert();
    (current as RuntimeImpl).telemetry = telemetryOff("kill-switch");
    return current;
  }
  // Not a browser (SSR, Node, workers): never instrument a server's fetch or load the model there.
  current = inBrowser(g) ? buildRuntime(o, true) : buildRuntime({ ...o, observe: ALL_OFF, model: false, decider: options.decider ?? null, report: options.report ?? "silent" }, false);
  return current;
}

// The page's settings came right after the zero-code entry had started `rt` (cdn/auto-start.ts): the same runtime takes
// them. A new one would not see what packages already hold on to (a kept fetch or WebSocket, React's hook).
late.apply = (rt, options) => {
  if (current !== rt) return;
  const o = settled(options, globalThis as unknown as Record<string, unknown>);
  if (!o) return;
  const r = rt as RuntimeImpl;
  (r.telemetry as TelemetryClient).stop?.(true);
  r.vis?.off();
  r.analytics?.stop();
  r.watch?.stop();
  // the model stays unless the settings say something about it; what is let go here has not begun to download
  const { reflex, ...d } = options.model !== undefined || options.decider !== undefined || options.vocabulary || options.enabled !== undefined ? makeDecider(o) : ({} as Partial<ReturnType<typeof makeDecider>>);
  if (reflex) reflex.rt = r;
  r.configure({ ...o, ...d }, true);
  startParts(r, o, true);
};

export default GenClass;
