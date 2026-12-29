// The part of the fixture that runs inside the page (install.ts puts it in page.addInitScript, serialised with
// Function.prototype.toString, so this file imports nothing and the function below references only its parameters
// and the page's globals). What it does, before any script of the app runs:
//
//   1. sets window.GENCLASS_CONFIG: observe mode, telemetry off, no visual checks, no devtools, the model as the
//      fixture chose;
//   2. runs the runtime's script-tag build (dist/genclass.global.js) with a stand-in for `document.currentScript`
//      (an init script has no tag, and the build reads `data-base` from its own tag: the stand-in points it at the
//      fixture's virtual path, so everything it loads later comes from the same place);
//   3. holds the runtime to observe: if the URL or localStorage switch (?genclass=heal, localStorage.genclass) raised
//      the mode, it is set back with rt.setMode("observe") and the file says so;
//   4. runs the recorder (the runtime's agent entry, dist/agent.js) and connects it with every hold off, so the
//      runtime records the two happens-before witnesses (overwrote-newer, identical-in-flight) that need no model,
//      and hands each new one to Node as it appears. It is part of this script, as the runtime is: a page that had to
//      fetch it could be kept from it (a Content-Security-Policy, a route of the test, a service worker) or be left
//      before it came. connectAgent binds the page's fetch once, when it is called: for that call only, fetch is a
//      stand-in that answers the agent's own URL with "null" without a request (so the link stays unconnected and
//      sends nothing, no console error, no failed request, no CSP report) and passes every other call to the real one;
//   5. hands every likely detection to Node from the runtime's "decide" event, synchronously (with the model's
//      diagnosis confidence and the console line the runtime printed);
//   6. tells Node about its document: the runtime's mode and model status, whether a service worker controls the page
//      (page.route does not see what it handles), whether the runtime recorded a request the page sent, and why not
//      everything is recorded there, if so (loads.ts has the words). It does at the start, on every change, when the
//      page goes away, and on request (window.__GENCLASS_PLAYWRIGHT__.collect(), which install.ts calls at the end of
//      the test).
//
// What keeps something out of its sight, and is said: the runtime did not start, or the page's off switch
// (?genclass=off, localStorage.genclass = "off") left it watching nothing; something that was on the page first holds
// the property React's hooks go through (an app that starts its own copy of GenClass, next to a runtime here that
// cannot share it), so it cannot tell which response wrote React's state; the document was written anew
// (page.setContent, document.write), which takes every listener off the page, the runtime's included. Such a page must
// not read as a clean one.
//
// A test goes through several documents, and this runs anew in each: what a document says carries its id, so that the
// next one never takes it back. There is one exception. A window the app opens on an address of its own (window.open,
// a link with a target) shows a blank document first, and the app's document takes over that one's window: no init
// script runs again, and what this one has set stays. So in such a blank window it waits for the address and starts
// there, which is before the page's first script or, if not, is said.
//
// Observe only: nothing here holds, delays or changes anything in the page; the agent link is connected with
// `hold: false` and never reaches a bridge. Top frame only, and only on http(s) pages (about:blank and
// page.setContent get nothing). It leaves without a word where no script of an app can run: in a document that is not
// HTML (an XML feed, an SVG image) and on a page with JavaScript turned off. Never throws into the page.

/** What install.ts passes to the page script. */
export interface PageScriptConfig {
  /** The virtual path the runtime's dist/ is served on ("/__genclass__/"). */
  base: string;
  /** The runtime's `model` option: false (skip) or its options (load). */
  model: false | { baseUrl?: string };
  /** The loopback URL the agent link is pointed at (the fixture aborts requests to it). */
  agentUrl: string;
  /** The name of the function Node exposed (page.exposeFunction; context.exposeBinding for the register entry) that receives every item. */
  binding: string;
}

/** The agent entry's connection, as far as this script uses it. */
interface AgentConnection {
  reason: string | null;
  witnesses(): unknown[];
}

/** What the recorder's file exports, as far as this script uses it. */
export interface RecorderExports {
  connectAgent(rt: unknown, options: Record<string, unknown>): AgentConnection;
}

/**
 * The page script. `runGlobal` is the runtime's script-tag build wrapped in a function, `runRecorder` its agent entry
 * wrapped in one that returns what it exports (install.ts builds the source text). Serialised with toString(): keep
 * it free of imports, closures over module scope and TypeScript-only runtime features.
 */
export function genclassPageScript(cfg: PageScriptConfig, runGlobal: () => void, runRecorder: () => RecorderExports): void {
  const w = window as unknown as Record<string, unknown>;
  try {
    if (window.top !== window) return;
  } catch {
    return;
  }

  /** `late`: a script of the page may have run before this. */
  const start = (late: boolean): void => {
    if (w.__GENCLASS_PLAYWRIGHT__) return;
    // what a page where no script of an app can run answers when it is asked: nothing
    w.__GENCLASS_PLAYWRIGHT__ = { collect: () => null };
    let tag: HTMLScriptElement;
    try {
      // an element of an XML or SVG document is no script element
      tag = document.createElement("script");
      if (!tag.dataset) return;
      // with JavaScript turned off this script still runs, and no listener is ever called
      let runs = false;
      const probe = new EventTarget();
      probe.addEventListener("genclass", () => void (runs = true));
      probe.dispatchEvent(new Event("genclass"));
      if (!runs) return;
    } catch {
      return;
    }

    let rt: Record<string, unknown> | null = null;
    let conn: AgentConnection | null = null;
    // 6. why not everything is recorded here (a word of loads.ts, or a message); null: everything is
    let why: string | null = null;
    let recorded = false;
    let sent = false;
    let overridden: string | null = null;
    // something could not be handed over (a page that changes how arrays or objects are written as JSON)
    let lost = false;
    const push = (item: Record<string, unknown>): void => {
      try {
        const f = w[cfg.binding];
        if (typeof f === "function") Promise.resolve((f as (x: unknown) => unknown)(item)).catch(() => void (lost = true));
      } catch {
        lost = true;
      }
    };
    const status = (): Record<string, string> | null => {
      if (!rt) return null;
      const s = (rt.status ?? {}) as Record<string, unknown>;
      const m: Record<string, string> = { state: String(s.state ?? "off") };
      if (typeof s.model === "string") m.name = s.model;
      if (typeof s.version === "string") m.version = s.version;
      if (typeof s.device === "string") m.device = s.device;
      return m;
    };
    const serviceWorker = (): boolean => {
      try {
        return !!(navigator.serviceWorker && navigator.serviceWorker.controller);
      } catch {
        return false;
      }
    };
    // this document, told from the others of the test by something the page has anyway: a random value would be one
    // fewer for a page whose test has replaced them
    const here = { doc: "", origin: String(location.origin) };
    try {
      here.doc = String(performance.timeOrigin);
    } catch {
      /* the test took it away */
    }
    const state = (): Record<string, unknown> => ({ ...here, mode: rt ? String(rt.mode) : null, model: status(), agent: why, recorded, sent, serviceWorker: serviceWorker(), ...(overridden ? { overridden } : {}) });
    const tell = (first: boolean): void => push({ t: "page", first, ...state() });

    // 1. the runtime's configuration (read by the script-tag build at init, before the app's own scripts run)
    w.GENCLASS_CONFIG = { mode: "observe", telemetry: false, visual: false, analytics: false, devtools: false, report: "silent", model: cfg.model };

    // 2. the script-tag build, with a tag of its own to read data-base from
    try {
      tag.dataset.base = cfg.base;
      Object.defineProperty(document, "currentScript", { configurable: true, get: () => tag });
      try {
        runGlobal();
      } finally {
        delete (document as unknown as Record<string, unknown>).currentScript;
      }
      const g = w.GenClass as { runtime?: Record<string, unknown> | null } | undefined;
      rt = g && g.runtime ? g.runtime : null;
      if (!rt) why = "not-started";
      // the page's off switch: the runtime is there and watches nothing
      else if ((rt.telemetry as { reason?: unknown } | undefined)?.reason === "kill-switch") why = "switched-off";
    } catch (e) {
      why = `not-started: ${String((e as Error)?.message ?? e)}`;
    }
    if (!rt || why !== null) {
      w.__GENCLASS_PLAYWRIGHT__ = { collect: state };
      tell(true);
      return;
    }

    // 3. observe only, whatever a URL or localStorage switch asked for
    try {
      if (String(rt.mode) !== "observe" && typeof rt.setMode === "function") {
        overridden = String(rt.mode);
        (rt.setMode as (m: string) => void).call(rt, "observe");
      }
    } catch {
      /* ignore */
    }

    // 4. the recorder. connectAgent binds the page's fetch now: a stand-in for this call answers the agent URL
    const realFetch = w.fetch as ((u: unknown, i?: unknown) => Promise<unknown>) | undefined;
    const own = (u: unknown): boolean => {
      try {
        const s = typeof u === "string" ? u : u instanceof URL ? u.href : String((u as { url?: string })?.url ?? "");
        return s === cfg.agentUrl || s.indexOf(cfg.agentUrl + "/") === 0;
      } catch {
        return false;
      }
    };
    const standIn = function (this: unknown, u: unknown, i?: unknown): Promise<unknown> {
      if (own(u)) return Promise.resolve(new Response("null", { status: 200, headers: { "content-type": "application/json" } }));
      return (realFetch as (u: unknown, i?: unknown) => Promise<unknown>).call(this, u, i);
    };
    try {
      if (typeof realFetch === "function") w.fetch = standIn;
      conn = runRecorder().connectAgent(rt, { url: cfg.agentUrl, hold: false, anyHost: true, dom: false });
      why = conn.reason;
      recorded = why === null;
    } catch (e) {
      why = String((e as Error)?.message ?? e);
    } finally {
      if (w.fetch === standIn) w.fetch = realFetch;
    }
    let handed = 0;
    const drain = (): void => {
      if (!conn) return;
      try {
        const list = conn.witnesses();
        for (; handed < list.length; handed++) push({ t: "witness", witness: list[handed] });
      } catch {
        /* ignore */
      }
    };

    // the runtime found React and none of its renderers let it at their hooks, and one has an accessor there
    let tapped = false;
    const held = (): boolean => {
      if (tapped) return false;
      try {
        const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { renderers?: Map<unknown, { currentDispatcherRef?: object } | null> } | undefined;
        if (!hook || !hook.renderers || !hook.renderers.size) return false;
        const stats = rt!.discoveryStats as (() => { react?: { renderers?: number; tapped?: number } | null } | null) | undefined;
        const react = stats ? stats.call(rt)?.react : null;
        if (!react || !react.renderers) return false;
        // nothing to ask any more: the runtime has React's hooks for as long as the page is there
        if (react.tapped) tapped = true;
        if (tapped) return false;
        for (const renderer of Array.from(hook.renderers.values())) {
          const ref = renderer ? renderer.currentDispatcherRef : null;
          // React 19 keeps them in H, 16.8 to 18 in current
          for (const key of ["H", "current"]) if (ref && Object.getOwnPropertyDescriptor(ref, key)?.get) return true;
        }
      } catch {
        /* an older runtime, or a hook of another shape */
      }
      return false;
    };
    // a document written anew has lost every listener, this one with the runtime's
    let alive = true;
    const rewritten = (): boolean => {
      let heard = false;
      const now = (): void => void (heard = true);
      try {
        // one added just now must hear it: a page may have replaced dispatchEvent or addEventListener
        addEventListener("genclass-playwright", now);
        alive = false;
        dispatchEvent(new Event("genclass-playwright"));
        removeEventListener("genclass-playwright", now);
      } catch {
        return false;
      }
      return heard && !alive;
    };
    // React drew something here and the runtime heard of no renderer or no commit: the app switched React's DevTools
    // hook off, which is how the runtime sees React's state. Looked at when the page is asked and when it goes away.
    let deaf = false;
    const listenForReact = (): void => {
      try {
        if (typeof rt!.discoveryStats !== "function") return;
        const react = (rt!.discoveryStats as () => { react?: { renderers?: number; commits?: number } | null } | null)()?.react;
        deaf =
          !(react && react.renderers && react.commits !== 0) &&
          Array.from(document.querySelectorAll("body *"))
            .slice(0, 300)
            .some((el) => Object.keys(el).some((k) => /^__react(Fiber|InternalInstance)\$/.test(k)));
      } catch {
        /* a document of another shape */
      }
    };
    try {
      addEventListener("genclass-playwright", () => void (alive = true));
      addEventListener("pagehide", () => {
        drain();
        listenForReact();
        if (recorded) why = gap();
        tell(false);
      });
    } catch {
      /* ignore */
    }
    const gap = (): string | null => (rewritten() ? "rewritten" : lost ? "not-handed-over" : held() ? "hooks-held" : deaf ? "react-unseen" : late ? "started-late" : null);
    /** Says it when that has changed: the hooks can be taken, and given back, at any time. */
    const look = (): void => {
      if (!recorded) return;
      const now = gap();
      if (now === why) return;
      why = now;
      tell(false);
    };
    if (recorded) why = gap();
    w.__GENCLASS_PLAYWRIGHT__ = {
      collect(): Record<string, unknown> {
        drain();
        listenForReact();
        look();
        return state();
      },
    };
    tell(true);

    const on = rt.on as ((type: string, fn: (v: unknown) => void) => () => void) | undefined;
    // 5. likely detections, with the model's diagnosis confidence (a sink record's `p` is the action's probability)
    try {
      on?.call(rt, "decide", (v: unknown) => {
        try {
          const d = v as { id?: string; trigger?: string; diagnosis?: string; diagnosisConfidence?: number; detection?: string; subject?: string };
          if (!d || d.detection !== "likely") return;
          let message = "";
          try {
            const x = (rt!.explain as (id: string) => { message?: string } | null).call(rt, String(d.id));
            message = x && typeof x.message === "string" ? x.message : "";
          } catch {
            /* no explanation */
          }
          push({ t: "record", record: { kind: "detection", trigger: d.trigger, diagnosis: d.diagnosis, p: d.diagnosisConfidence, detection: d.detection, evidence: { message, subject: d.subject } } });
        } catch {
          /* never into the page */
        }
      });
    } catch {
      /* an older runtime without this event */
    }
    let queued = false;
    try {
      on?.call(rt, "status", () => tell(false));
      on?.call(rt, "event", (v: unknown) => {
        const e = v as { kind?: string; data?: { kind?: string } } | null;
        if (!sent && e?.kind === "op.start" && /^(fetch|xhr)$/.test(String(e.data?.kind))) {
          sent = true;
          tell(false);
        }
        // a witness is computed inside the runtime's event dispatch: look after it, once per burst
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          drain();
          look();
        });
      });
    } catch {
      /* an older runtime without these events */
    }
  };

  const web = (): boolean => /^https?:$/.test(location.protocol);
  if (web()) return start(false);
  // a blank window the app opened: its document may take this window over, and nothing says when
  if (!window.opener) return;
  /**
   * Whether a script of the page's may have run: while the document loads, one that waits for the whole of it has not,
   * and one from an address has not before it arrived.
   */
  const begun = (): boolean =>
    Array.from(document.scripts).some((s) => !(s.noModule || /json|importmap|speculationrules/.test(s.type) || (/^https?:/.test(s.src) && !performance.getEntriesByName(s.src).length)) && (document.readyState !== "loading" || s.async || !(s.type === "module" || (s.defer && s.src))));
  let rounds = 0;
  const timer = setInterval(() => {
    const there = web();
    if (!there && ++rounds < 2500) return;
    clearInterval(timer);
    if (there) start(begun());
  }, 1);
}
