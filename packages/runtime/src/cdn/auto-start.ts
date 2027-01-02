// The zero-code start shared by @genclass/runtime/auto and /auto/{observe,guard,heal}. Owner: INSTALL.

import { registerDiscovery } from "../discover/index.js";
import { browserClock } from "../clock.js";
import { GenClass } from "../index.js";
import { late } from "../late.js";
import type { InitOptions, Runtime } from "../types.js";
import { devtoolsOptions, isKilled, mergeConfig, readMetaConfig, readWindowConfig, splitConfig, whenBody } from "./config.js";
import { applySinks, type SinkResolver } from "./sinks.js";

/** What the zero-code entries add to GenClass.init()'s defaults. */
export const AUTO_DEFAULTS: InitOptions = { autoState: true };

/** Sink names → their adapters, through a lazy chunk of this entry (cdn/sinks-load.ts: never in the first load). */
export const resolveSinks: SinkResolver = (names, warn) => import("./sinks-load.js").then((m) => m.resolve(names, warn));

/**
 * GenClass.init() with `defaults`, overridden by <meta name="genclass"> and window.GENCLASS_CONFIG; mounts the
 * devtools overlay when the page config asks for it. Outside a browser: GenClass.init()'s inert runtime.
 */
export function startAuto(defaults: InitOptions = {}): Runtime {
  // automatic state discovery (autoState): registered before GenClass.init runs
  registerDiscovery();
  const g = globalThis as unknown as { window?: unknown; document?: unknown; location?: Location; localStorage?: Storage; console?: Console };
  if (typeof g.window !== "object" || typeof g.document !== "object" || !g.document) return GenClass.init(defaults);
  const doc = g.document as Document;
  const win = g.window as Record<string, unknown>;
  const warn = (m: string) => g.console?.warn?.(m);
  let dt: ReturnType<typeof devtoolsOptions>;
  let mounting = false;
  // automatic state discovery is on by default here (installed now, before the framework's modules run)
  const start = (rt?: Runtime): Runtime => {
    const { init, devtools, sinks } = splitConfig(mergeConfig(AUTO_DEFAULTS, defaults, readMetaConfig(doc, { location: g.location, warn: rt ? undefined : warn }), readWindowConfig(win, warn)));
    // sinks by name (meta tag, window.GENCLASS_CONFIG) become one lazy proxy; a webhook URL joins requests.ignore
    const o = applySinks(init, sinks, resolveSinks, (m) => warn(`[GenClass] ${m}`), globalThis as unknown as Record<string, unknown>);
    if (rt) late.apply!(rt, o);
    else rt = GenClass.init(o);
    dt = devtoolsOptions(devtools, g.location);
    if (dt && !mounting && !isKilled(g)) {
      mounting = true;
      whenBody(doc, () => {
        import("../devtools/index.js").then(
          (m) => dt && m.mountDevtools(rt!, dt),
          (e: unknown) => warn(`[GenClass] Could not load the devtools overlay: ${e}`),
        );
      });
    }
    return rt;
  };
  if (GenClass.runtime || win[KEY] !== undefined) return start();
  // A build that puts node_modules in a chunk of its own runs this module before the app's genclass.config, which the
  // app imports first: the settings are taken the moment they are set, in the same run, before the app's own code.
  late.said = [];
  const rt = start();
  const over = () => {
    late.said?.forEach((f) => f());
    late.said = null;
  };
  try {
    Object.defineProperty(win, KEY, {
      configurable: true,
      get: () => undefined,
      set(value: unknown) {
        delete win[KEY];
        win[KEY] = value;
        try {
          start(rt);
        } catch (e) {
          warn(`[GenClass] GENCLASS_CONFIG: ${e}`);
        }
        over();
      },
    });
  } catch {
    /* a page that does not let it: as before, the settings have to be there first */
  }
  browserClock.setTimeout(() => {
    if (Object.getOwnPropertyDescriptor(win, KEY)?.set) delete win[KEY];
    over();
  }, 0);
  return rt;
}

const KEY = "GENCLASS_CONFIG";
