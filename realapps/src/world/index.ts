// Entry of the in-page world (bundled as an IIFE and injected with page.addInitScript before any page script).
// Reads window.__RW_CFG (RunConfig), virtualises time and the network, prepares the runtime's init options
// (window.__GENCLASS_INIT__, read by the app's one-line integration) and exposes window.__RW.start(), which runs
// the session on virtual time and resolves with the RunResult as a JSON string.

import type { RunConfig, RunResult, Way } from "../shared/types.js";
import { installTime } from "./loop.js";
import { Network } from "./net.js";
import { installNetApi } from "./netapi.js";
import { Probe } from "./probe.js";
import { hashAll, MockServer } from "./server.js";
import { controlOf, UserDriver } from "./user.js";

declare global {
  interface Window {
    __RW_CFG?: RunConfig;
    __RW?: { start(): Promise<string>; probe: Probe };
    __GENCLASS_INIT__?: Record<string, unknown>;
    __RW_VARIANT?: Record<string, unknown>;
    /** How the page is to run (apps/_shared/way.ts); `ran` is the bundle's answer. */
    __RW_WAY__?: { sight: Way; devtools: boolean; own: Probe["own"]; ran?: Way };
  }
}

/** Where the runtime keeps its evidence about overlapping requests (runtime.ts, lateKeep). */
const EVIDENCE_KEY = "genclass:learn:late";

/** Most clocks are right to a second; some are not, by seconds or by minutes. */
function skewOf(seed: number): number {
  const r = (k: string) => (hashAll(seed, k) % 10_000) / 10_000;
  const by = r("skew");
  return Math.round((2 * r("skew-by") - 1) * (by < 0.8 ? 800 : by < 0.9 ? 30_000 : 600_000));
}

(function main() {
  const w = window as Window & typeof globalThis;
  const cfg = w.__RW_CFG;
  if (!cfg) return;
  const realNow = performance.now.bind(performance);
  const realStart = realNow();
  const loop = installTime(w, { epoch: cfg.epoch, skew: skewOf(cfg.seed), randomSeed: hashAll(cfg.seed, "page-random") });
  // a fresh browser profile per run: storage and (script-visible) cookies cleared, then the app's preloads
  try {
    for (const c of w.document.cookie.split(";")) {
      const name = c.split("=")[0]!.trim();
      if (name) w.document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
    const ck = cfg.variant.__cookies as Record<string, string> | undefined;
    if (ck) for (const [k, v] of Object.entries(ck)) w.document.cookie = `${k}=${encodeURIComponent(v)}; path=/`;
  } catch {
    /* cookies unavailable */
  }
  try {
    w.localStorage.clear();
    w.sessionStorage.clear();
    if (cfg.learned) w.sessionStorage.setItem(EVIDENCE_KEY, cfg.learned);
    const pre = cfg.variant.__localStorage as Record<string, string> | undefined;
    if (pre) for (const [k, v] of Object.entries(pre)) w.localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
  const server = new MockServer(cfg.server, `srv-${cfg.app}`);
  server.now = () => loop.now;
  server.epoch = cfg.epoch;
  const net = new Network(loop, server, cfg.net, cfg.seed, cfg.ideal, w.location.origin);
  if (net.streams && cfg.visit?.without) net.streams.without = cfg.visit.without;
  const netApi = installNetApi(w, net);
  if (cfg.net.offline?.length) Object.defineProperty(w.navigator, "onLine", { configurable: true, get: () => !net.offline });
  const probe = new Probe(w, cfg, loop, net, netApi, server);
  net.onSend = (rec, ctx) => probe.onSend(rec, ctx);
  net.onSettle = (rec) => probe.onSettle(rec);
  net.onWsMessage = (m) => {
    probe.currentWs = m;
    if (m) probe.wsMessages++;
    if (!m?.facts) return;
    const h = (probe.heard ??= { copy: 0, older: 0, held: 0 });
    for (const k of ["copy", "older", "held"] as const) if (m.facts[k]) h[k]++;
  };

  const ALL_OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };
  w.__GENCLASS_INIT__ = cfg.ideal
    ? { mode: "observe", model: false, decider: null, report: "silent", telemetry: false, observe: ALL_OFF, hooks: probe.hooks(), plugins: [probe.plugin()] }
    : cfg.visit
    ? {
        mode: cfg.visit.mode,
        ...(cfg.visit.model === "none" ? { model: false, decider: null } : cfg.visit.model === "remote" ? { decider: probe.remoteDecider(cfg.visit) } : {}),
        report: "silent",
        telemetry: false,
        observe: cfg.visit.off ? ALL_OFF : cfg.observe,
        ...cfg.visit.init,
        hooks: probe.hooks(),
        plugins: [probe.plugin()],
      }
    : {
        mode: cfg.mode ?? "heal",
        decider: probe.decider(),
        report: "silent",
        // harness runs are synthetic: never send them to the telemetry collector
        telemetry: false,
        triage: "salient",
        observe: cfg.observe,
        // labels force actions on purpose: a tripped breaker or an action limit would silently skip them (as in the sim)
        breaker: false,
        policy: { thresholds: { report: 0, guard: 0.5, heal: 0.5 }, holdBudgetMs: cfg.holdMs, actionLimits: { perMinute: 1e9, perSubject: 1e9, perSession: 1e9 }, requireDiagnosis: false },
        historySize: 500,
        situation: { budget: cfg.budget },
        hooks: probe.hooks(),
        plugins: [probe.plugin()],
        ...(cfg.vocab ? { vocabulary: cfg.vocab } : {}),
      };
  // a library that is to see nothing does not look for the app's state either
  if (cfg.sight && (cfg.ideal || cfg.visit?.off)) w.__GENCLASS_INIT__.autoState = false;
  const way = (w.__RW_WAY__ = { sight: cfg.sight ?? "wired", devtools: cfg.devtools ?? true, own: probe.own } as NonNullable<Window["__RW_WAY__"]>);
  // GenClass takes its session id from the page's random numbers. Without it they would all be other ones: the ids the app
  // makes, the spread of its retries
  if (cfg.sight === "bare") w.crypto.randomUUID();
  const came = new Set<string>();
  const variant: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cfg.variant)) if (!k.startsWith("__")) variant[k] = v;
  w.__RW_VARIANT = variant;

  // uncaught errors (the browser's own reporting path)
  const errLog: string[] = [];
  w.addEventListener("error", (e) => {
    if (!(e instanceof ErrorEvent)) return; // resource load errors (img/script) are not uncaught exceptions
    probe.uncaught.push(loop.now);
    if (errLog.length < 6) errLog.push(`uncaught@${Math.round(loop.now)}: ${String((e as ErrorEvent).error?.stack ?? (e as ErrorEvent).message).slice(0, 400)}`);
  }, true);
  w.addEventListener("unhandledrejection", (e) => {
    probe.uncaught.push(loop.now);
    const r = (e as PromiseRejectionEvent).reason;
    if (errLog.length < 6) errLog.push(`rejection@${Math.round(loop.now)}: ${String(r?.stack ?? r).slice(0, 400)}`);
  }, true);
  loop.onTaskError = (e) => {
    try {
      w.reportError(e);
    } catch {
      probe.uncaught.push(loop.now);
    }
  };
  loop.onTaskEnd = () => probe.taskEnd();
  // never let a click or submit navigate the page away (SPAs prevent these themselves)
  let navAttempts = 0;
  w.addEventListener("click", (e) => {
    if (e.defaultPrevented) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (a && !a.getAttribute("href")!.startsWith("#")) {
      e.preventDefault();
      navAttempts++;
    }
  });
  w.addEventListener("submit", (e) => {
    if (!e.defaultPrevented) {
      e.preventDefault();
      navAttempts++;
    }
  });
  let unloading = false;
  w.addEventListener("beforeunload", () => (unloading = true));
  const attributeFilter = ["hidden", "class", "style", "open", "disabled", "value", ...(cfg.marks ? ["aria-pressed", "aria-checked", "aria-selected", "aria-current"] : [])];
  const startObserver = () => {
    // the callback runs in a microtask and consumes the records, so it only marks the DOM dirty
    probe.mo = new MutationObserver(() => {
      probe.domDirty = true;
    });
    probe.mo.observe(w.document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter });
  };
  if (w.document.documentElement) startObserver();
  if (cfg.marks) w.addEventListener("change", () => (probe.domDirty = true), true);
  // shadow roots (Lit, Stencil, ...): observe their mutations too, and make text snapshots walk into them
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit): ShadowRoot {
    const sr = attach.call(this, init);
    probe.hasShadow = true;
    probe.domDirty = true;
    const obs = new MutationObserver(() => {
      probe.domDirty = true;
    });
    obs.observe(sr, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter });
    return sr;
  };

  w.__RW = {
    probe,
    async start(): Promise<string> {
      if (!probe.mo) startObserver();
      cfg.external.forEach((ev, i) => {
        let t = ev.t;
        if (cfg.future && t > cfg.future.t) t += (hashAll("ext-jitter", cfg.future.salt, i) / 4294967296) * 600;
        loop.at(t, () => server.external(ev.kind, ev.target, ev.index, ev.data, ev.verb, ev.by, ev.where), "ext");
      });
      for (const d of cfg.net.wsDrops) if (!cfg.ideal) loop.at(d.t, () => net.dropSockets(d.downMs), "ws-drop");
      for (const t of cfg.net.revoke ?? []) loop.at(t, () => server.revoke(), "revoke");
      if (!cfg.ideal) {
        for (const t of cfg.net.stream?.restarts ?? [])
          loop.at(t, () => {
            net.streams?.restart();
            net.dropSockets(300 + (hashAll(cfg.seed, "restart", t) % 2500));
          }, "ws-drop");
        for (const x of cfg.net.offline ?? []) {
          loop.at(x.start, () => {
            net.setOffline(true);
            w.dispatchEvent(new Event("offline"));
            net.dropSockets(x.end - x.start);
          }, "offline");
          loop.at(x.end, () => {
            net.setOffline(false);
            w.dispatchEvent(new Event("online"));
          }, "offline");
        }
      }
      let driver: UserDriver;
      const skipWhy: Record<string, number> = {};
      const stepLog: string[] = [];
      // developer-question probes (side-effect free: runtime.situation() consumes no ids)
      const asks: NonNullable<RunResult["asks"]> = [];
      // probes run in every real run of a trajectory (base and counterfactuals), so a probe can never make a
      // counterfactual prefix differ; only the base run (record) keeps them
      if (!cfg.ideal)
        for (const at of cfg.askTimes ?? [])
          loop.at(at, () => {
            if (!probe.rt) return;
            try {
              const now = loop.now;
              const sit = probe.rt.situation("ask");
              const inflight = net.log.filter((r) => r.td === undefined && r.outcome !== "aborted").map((r) => ({ sig: r.sig, method: r.method, age: now - r.t0, write: r.method !== "GET", feature: "" }));
              const recent = net.log.filter((r) => r.td !== undefined && r.td >= now - 15000).map((r) => ({ sig: r.sig, method: r.method, ...(r.status !== undefined ? { status: r.status } : {}), outcome: r.outcome, t: r.t0, td: r.td! }));
              const pendingUser = net.log.filter((r) => r.td === undefined && r.step !== undefined);
              const stores: Record<string, unknown> = {};
              if (cfg.record) asks.push({
                t: now,
                state: sit.state,
                facts: { now, inflight, recent, lastUserAt: probe.stepsRan.length ? probe.stepsRan[probe.stepsRan.length - 1]!.t : -1, userWaitingMs: pendingUser.length ? Math.max(...pendingUser.map((r) => now - r.t0)) : 0, stores, errorsShown: probe.errorWrites.length + probe.errorEpisodes.length, route: w.location.pathname },
              });
            } catch (e) {
              loop.internalErrors.push(`ask probe: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
            }
          }, "ask");
      driver = new UserDriver(w, loop, cfg.steps, cfg.ideal, {
        begin: (st, sub) => {
          probe.current = { step: st, sub };
          probe.actualSteps.set(st.i, st);
          probe.subTimes.set(`${st.i}:${sub}`, loop.now);
          net.lastStepT = loop.now;
        },
        end: () => {
          probe.current = null;
        },
        inflight: () => net.inflight(),
        skipped: (st, why) => {
          if (why !== "not-failed") probe.stepsSkipped++;
          if (stepLog.length < 400) stepLog.push(`${st.i}@${Math.round(loop.now)} SKIP ${why} ${st.intent.affordance}`);
          skipWhy[why] = (skipWhy[why] ?? 0) + 1;
          if (why === "missing") probe.skippedAt.push(loop.now);
        },
        failed: (of, tries) => {
          const key = `${of}@${loop.now}`; // (he may look again: the app tries once more by itself)
          const nothing = cfg.came ? cfg.came.includes(key) : probe.cameToNothing(tries);
          if (nothing) came.add(key);
          return nothing;
        },
        ran: (st, el, again) => {
          probe.stepsRan.push({ i: st.i, t: loop.now });
          if (el && again) probe.again.push({ step: st.i, t: loop.now, how: st.again?.how ?? (st.when === "inflight" ? "impatient" : "double"), gap: Math.round(again.gap), on: controlOf(el), sent: probe.sentFor(st), ...(again.moved ? { moved: true } : {}), ...(again.off ? { off: true } : {}) });
          if (el && stepLog.length < 400) stepLog.push(`${st.i}@${Math.round(loop.now)} ${st.intent.affordance} ${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""} "${((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 30)}"`);
        },
      });
      driver.pins = cfg.pins;
      driver.recover = cfg.recover ?? [];
      driver.altPicks = cfg.altPicks;
      driver.touch = !!cfg.touch;
      driver.keys = !!cfg.keys;
      driver.start();
      probe.markAllDirty();
      // the page is looked at after its first task, and that is now: on a page where nothing else happens for a while, a
      // wired one had GenClass's first settling (60 ms) and another would have counted as empty until its first answer
      loop.at(loop.now, () => {}, "look");
      let error: string | undefined;
      try {
        await loop.runUntil(cfg.tStop);
      } catch (e) {
        error = String((e as Error)?.stack ?? e).slice(0, 500);
      }
      if (unloading) error = "page tried to unload";
      probe.markAllDirty();
      probe.taskEnd();
      const userOps: [number, number | null][] = [];
      for (const r of net.log) if (r.step !== undefined) userOps.push([r.t0, r.td ?? null]);
      let learned: string | null = null;
      try {
        learned = w.sessionStorage.getItem(EVIDENCE_KEY);
      } catch {
        /* storage unavailable */
      }
      const res: RunResult = {
        runId: cfg.runId,
        ok: !error && !loop.internalErrors.length,
        ...(error ? { error } : loop.internalErrors.length ? { error: loop.internalErrors[0] } : {}),
        tStop: cfg.tStop,
        tasks: loop.tasksRun,
        realMs: Math.round(realNow() - realStart),
        decisions: probe.decisions,
        snapshots: probe.snapshots,
        initial: probe.initial,
        net: net.log,
        server: server.snapshot(),
        ...(cfg.ideal || cfg.record ? { serverTimeline: probe.serverTimeline } : {}),
        errorEpisodes: probe.errorEpisodes,
        errorWrites: probe.errorWrites,
        skippedAt: probe.skippedAt,
        uncaught: probe.uncaught,
        userOps,
        stepsRun: probe.stepsRan.length,
        stepsSkipped: probe.stepsSkipped,
        skipWhy,
        stepLog,
        internalErrors: [...loop.internalErrors, ...(navAttempts ? [`nav-prevented:${navAttempts}`] : []), ...errLog],
        wsMessages: probe.wsMessages,
        ...(probe.again.length ? { again: probe.againWithLater() } : {}),
        ...(probe.heard ? { heard: probe.heard } : {}),
        ...(cfg.visit && net.streams?.odd.length ? { odd: net.streams.odd } : {}),
        ...(asks.length ? { asks } : {}),
        ...(cfg.visit ? { decided: probe.decided } : {}),
        ...(cfg.sight ? { sight: way.ran ?? "wired", came: [...came], found: probe.found() } : {}),
        ...(learned ? { learned } : {}),
        ...(cfg.ideal ? { pins: driver.recorded, altPicks: driver.picked } : {}),
      };
      return JSON.stringify(res);
    },
  };
})();
