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
//   4. hands every likely detection to Node from the runtime's "decide" event, synchronously (with the model's
//      diagnosis confidence and the console line the runtime printed);
//   5. loads the agent entry (dist/agent.js) and connects it with every hold off, so the runtime records the two
//      happens-before witnesses (overwrote-newer, identical-in-flight) that need no model, and hands each new one to
//      Node as it appears. connectAgent binds the page's fetch once, when it is called: for that call only, fetch is
//      a stand-in that answers the agent's own URL with "null" without a request (so the link stays unconnected and
//      sends nothing, no console error, no failed request, no CSP report) and passes every other call to the real one;
//   6. reports the runtime's mode and model status, at start, on every status change, when the page goes away, and
//      on request (window.__GENCLASS_PLAYWRIGHT__.collect(), which the fixture calls at the end of the test; settled()
//      gives the same once the agent entry has loaded or failed to), with whether a service worker controls the page
//      (page.route does not see what it handles);
//   7. says so when it cannot see which response wrote React's state, because something that was on the page first
//      holds the property React's hooks go through (an app that starts its own copy of GenClass, next to a runtime
//      here that cannot share it). Such a page must not read as a clean one. Said when it is first seen, not only at
//      the end: a test that closes its own page is never asked. The page's off switch (?genclass=off,
//      localStorage.genclass = "off") leaves a runtime that watches nothing, and is said the same way.
//
// A test goes through several documents, and this runs anew in each. What a document says about itself (6, 7, and
// whether the agent entry loaded) carries its id and its origin, so that Node keeps them apart (loads.ts): the next
// page never takes back what this one said.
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

/**
 * The page script. `runGlobal` is the runtime's script-tag build wrapped in a function (install.ts builds the
 * source text). Serialised with toString(): keep it free of imports, closures over module scope and TypeScript-only
 * runtime features.
 */
export function genclassPageScript(cfg: PageScriptConfig, runGlobal: () => void): void {
  const w = window as unknown as Record<string, unknown>;
  try {
    if (window.top !== window) return;
  } catch {
    return;
  }
  if (!/^https?:$/.test(location.protocol)) return;
  if (w.__GENCLASS_PLAYWRIGHT__) return;

  // nothing of an app runs here: there is nothing to record, and nothing to say about it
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

  const push = (item: Record<string, unknown>): void => {
    try {
      const f = w[cfg.binding];
      if (typeof f === "function") void (f as (x: unknown) => unknown)(item);
    } catch {
      /* never into the page */
    }
  };
  // this document, told from every other of the test
  let doc = "";
  try {
    doc = Array.from(crypto.getRandomValues(new Uint32Array(3))).join(".");
  } catch {
    /* without it the documents of a test count as one */
  }
  const here = { doc, origin: String(location.origin) };
  const tell = (item: Record<string, unknown>): void => push({ ...item, ...here });
  // what the agent entry could record here: null for everything, else why not (loads.ts has the words this script
  // uses, and what they mean); `recorded` false when it did not run at all
  let reason: string | null = "not-loaded";
  const tellAgent = (why: string | null, recorded: boolean): void => {
    reason = why;
    tell({ t: "agent", reason, recorded });
  };

  // 1. the runtime's configuration (read by the script-tag build at init, before the app's own scripts run)
  w.GENCLASS_CONFIG = { mode: "observe", telemetry: false, visual: false, analytics: false, devtools: false, report: "silent", model: cfg.model };

  // 2. the script-tag build, with a tag of its own to read data-base from
  let rt: Record<string, unknown> | null = null;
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
  } catch (e) {
    tellAgent(`not-started: ${String((e as Error)?.message ?? e)}`, false);
    return;
  }

  const status = (): Record<string, string> | null => {
    if (!rt) return null;
    const s = (rt.status ?? {}) as Record<string, unknown>;
    const m: Record<string, string> = { state: String(s.state ?? "off") };
    if (typeof s.model === "string") m.name = s.model;
    if (typeof s.version === "string") m.version = s.version;
    if (typeof s.device === "string") m.device = s.device;
    return m;
  };
  let overridden: string | null = null;
  const serviceWorker = (): boolean => {
    try {
      return !!(navigator.serviceWorker && navigator.serviceWorker.controller);
    } catch {
      return false;
    }
  };
  const report = (): void => tell({ t: "status", mode: rt ? String(rt.mode) : null, model: status(), serviceWorker: serviceWorker(), ...(overridden ? { overridden } : {}) });

  // 5. witnesses through the agent entry (hands each new one over as it appears)
  let conn: AgentConnection | null = null;

  // 7. the runtime found React and none of its renderers let it at their hooks, and one has an accessor there
  let tapped = false;
  const held = (): string | null => {
    if (tapped) return null;
    try {
      const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { renderers?: Map<unknown, { currentDispatcherRef?: object } | null> } | undefined;
      if (!hook || !hook.renderers || !hook.renderers.size) return null;
      const stats = rt && (rt.discoveryStats as (() => { react?: { renderers?: number; tapped?: number } | null } | null) | undefined);
      const react = stats ? stats.call(rt)?.react : null;
      if (!react || !react.renderers) return null;
      // nothing to ask any more: the runtime has React's hooks for as long as the page is there
      if (react.tapped) tapped = true;
      if (tapped) return null;
      for (const renderer of Array.from(hook.renderers.values())) {
        const ref = renderer ? renderer.currentDispatcherRef : null;
        // React 19 keeps them in H, 16.8 to 18 in current
        for (const key of ["H", "current"]) if (ref && Object.getOwnPropertyDescriptor(ref, key)?.get) return "hooks-held";
      }
    } catch {
      /* an older runtime, or a hook of another shape */
    }
    return null;
  };
  let recording = false;
  /** Says it again when it has changed since it was last said: the hooks can be taken, and given back, at any time. */
  const tellAgain = (): void => {
    if (!recording) return;
    const now = held();
    if (now !== reason) tellAgent(now, true);
  };

  let loaded: () => void = () => undefined;
  const entry = new Promise<void>((done) => (loaded = done));
  let handed = 0;
  let queued = false;
  const drain = (): void => {
    if (!conn) return;
    try {
      const list = conn.witnesses();
      for (; handed < list.length; handed++) push({ t: "witness", witness: list[handed] });
    } catch {
      /* ignore */
    }
  };
  const api = {
    collect(): Record<string, unknown> {
      drain();
      tellAgain();
      return { ...here, mode: rt ? String(rt.mode) : null, model: status(), agent: reason, recorded: recording, serviceWorker: serviceWorker() };
    },
    settled(): Promise<Record<string, unknown>> {
      return entry.then(() => api.collect());
    },
  };
  w.__GENCLASS_PLAYWRIGHT__ = api;
  if (!rt) {
    loaded();
    tellAgent("not-started", false);
    return;
  }
  // the page's off switch (?genclass=off, localStorage.genclass = "off"): the runtime is there and watches nothing
  try {
    if ((rt.telemetry as { reason?: unknown } | undefined)?.reason === "kill-switch") {
      loaded();
      report();
      tellAgent("switched-off", false);
      return;
    }
  } catch {
    /* ignore */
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
  report();
  const on = rt.on as ((type: string, fn: (v: unknown) => void) => () => void) | undefined;
  // 4. likely detections, with the model's diagnosis confidence (a sink record's `p` is the action's probability)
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
  try {
    on?.call(rt, "status", report);
    // a witness is computed inside the runtime's event dispatch: look after it, once per burst
    on?.call(rt, "event", () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        drain();
        tellAgain();
      });
    });
  } catch {
    /* an older runtime without these events */
  }
  try {
    void import(/* @vite-ignore */ /* webpackIgnore: true */ `${cfg.base}agent.js`).then(
      (m: { connectAgent?: (r: unknown, o: Record<string, unknown>) => AgentConnection }) => {
        // connectAgent binds the page's fetch now: a stand-in for this call answers the agent URL without a request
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
          conn = typeof m.connectAgent === "function" ? m.connectAgent(rt, { url: cfg.agentUrl, hold: false, anyHost: true, dom: false }) : null;
          recording = !!conn && conn.reason === null;
          tellAgent(conn ? (conn.reason ?? held()) : "no-connectAgent", recording);
          drain();
        } catch (e) {
          tellAgent(String((e as Error)?.message ?? e), false);
        } finally {
          if (w.fetch === standIn) w.fetch = realFetch;
        }
      },
      (e: unknown) => tellAgent(String((e as Error)?.message ?? e), false),
    ).then(loaded, loaded);
  } catch (e) {
    tellAgent(String((e as Error)?.message ?? e), false);
    loaded();
  }

  // 6. when the page goes away
  try {
    addEventListener("pagehide", () => {
      drain();
      report();
      tellAgain();
    });
  } catch {
    /* ignore */
  }
}
