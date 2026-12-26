// @vitest-environment happy-dom
// Random sessions of an app (fetch, XHR, a socket, timers, presses, typing) with everything GenClass can go through in a
// page's life: the chunk comes, the weights come (or neither), pause, resume, modes, the site's switch, a hidden tab,
// the page kept for "back", destroy. What must hold in every one of them:
//   same     in observe, and in every mode until the engine is there, the app and its server see the very same as without GenClass
//   settles  nothing the app waits for is lost, nothing is thrown at it
//   off      once GenClass is off, what the server has answered reaches the app at once, and nothing is sent that the app did not send
//   gone     after destroy no timer, listener or observer of GenClass's is left
import { afterEach, describe, expect, it, vi } from "vitest";
import * as chunk from "../src/reflex/index.js";
import { ReflexProvider, reflexRegistry, type ReflexChunk } from "../src/reflex/start.js";
import { RuntimeImpl, situationRegistry } from "../src/runtime.js";
import { createRuntime } from "../src/index.js";
import * as situation from "../src/situation/index.js";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { choice, FakeClock, ScriptedDecider } from "./helpers.js";
import { makeXHR, Progress } from "./fake-xhr.js";

const RUNS = +(process.env.RUNS ?? 20);
const FIRST = +(process.env.FIRST ?? 1);

function rng(seed: number): () => number {
  let a = seed * 2654435761;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Step = { t: number; do: string; k: number };
const APP = ["type", "type", "type", "save", "save", "save", "again", "like", "like", "put", "del", "get", "get", "xget", "xpost", "poll", "push", "push", "abort", "text", "pair"];
const LIFE = ["pause", "resume", "observe", "guard", "heal", "off", "on", "hide", "show", "pagehide", "pageshow", "situation", "second"];

interface Plan {
  mode: "observe" | "guard" | "heal";
  app: Step[];
  life: Step[];
  chunk: number;
  /** Which file is blocked. */
  fails?: "chunk" | "weights" | undefined;
  weights: number;
  destroy: number;
  seed: number;
}
function plan(seed: number, kind: "observe" | "loading" | "off" | "any" | "blocked"): Plan {
  const r = rng(seed);
  const app: Step[] = [];
  let t = 5;
  for (let i = 0; i < 40; i++) {
    t += [0, 20, 60, 140, 200, 420, 900][Math.floor(r() * 7)];
    app.push({ t, do: APP[Math.floor(r() * APP.length)], k: Math.floor(r() * 3) });
  }
  const life: Step[] = [];
  const names = kind === "observe" ? LIFE.filter((x) => x !== "guard" && x !== "heal") : LIFE;
  if (kind !== "off") for (let i = 0; i < 8; i++) life.push({ t: Math.floor(r() * t), do: names[Math.floor(r() * names.length)], k: 0 });
  else life.push({ t: Math.floor(t * (0.3 + 0.6 * r())), do: ["pause", "observe", "off", "destroy"][Math.floor(r() * 4)], k: 0 });
  const c = Math.floor(r() * t * 0.4);
  return { mode: kind === "observe" ? "observe" : r() < 0.5 ? "guard" : "heal", app, life, fails: kind === "blocked" ? (r() < 0.5 ? "chunk" : "weights") : undefined, chunk: kind === "off" ? 0 : c, weights: kind === "loading" ? Infinity : kind === "off" ? 1 : c + Math.floor(r() * 1500), destroy: r() < 0.5 ? Math.floor(t * (0.5 + 0.5 * r())) : Infinity, seed };
}

interface Out {
  /** What reached the server, and what the app heard. */
  net: string[];
  app: string[];
  open: number;
  errors: string[];
  left: string[];
  late: string[];
  acts: string[];
  rt?: RuntimeImpl | undefined;
}

async function run(p: Plan, withGenClass: boolean): Promise<Out> {
  const clock = new FakeClock();
  clock.t = 1_000_000 * (p.seed + 1);
  const T0 = clock.t;
  const at = () => clock.t - T0;
  const out: Out = { net: [], app: [], open: 0, errors: [], left: [], late: [], acts: [] };
  // ------------------------------------------------------------------------------------------------ the server
  const hits = new Map<string, number>();
  /** Answers that are at the browser: when; until the app has them. */
  const here = new Map<string, number>();
  const rand = (key: string, n: number) => rng([...`${p.seed} ${key} ${n}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7))();
  function serve(method: string, url: string, body: string | null, signal: AbortSignal | undefined): Promise<Response> {
    const a = reply(method, url, body, "fetch");
    const id = `${method} ${url} ${body ?? ""}`;
    return new Promise((res, rej) => {
      if (signal?.aborted) return rej(signal.reason);
      const timer = clock.setTimeout(() => {
        here.set(id, clock.t);
        if (a.lost) return rej(new TypeError("Failed to fetch"));
        res(new Response(a.body, { status: a.status, headers: a.headers }));
      }, a.ms);
      signal?.addEventListener("abort", () => (clock.clearTimeout(timer), rej(signal.reason)));
    });
  }
  // ------------------------------------------------------------------------------------------------ the page
  document.body.innerHTML = `<main><input id="q"><ul id="r"></ul><button id="save">Save</button><button id="like">Like 1</button><ul id="l"></ul><p id="s"></p></main>`;
  const $ = (s: string) => document.querySelector(s) as HTMLElement;
  let vis = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => vis });
  const undo: (() => void)[] = [];
  // (GenClass's own clock, listeners and observers are counted)
  const timers = new Set<unknown>();
  const its = {
    now: () => clock.now(),
    setTimeout: (f: () => void, ms: number) => {
      const h: unknown = clock.setTimeout(() => (timers.delete(h), f()), ms);
      timers.add(h);
      return h;
    },
    clearTimeout: (h: unknown) => (timers.delete(h), clock.clearTimeout(h)),
    afterTask: (f: () => void) => clock.afterTask(f),
  };
  const ears = new Map<string, number>();
  const ear = (d: number, target: EventTarget, name: string) => (type: string, f: EventListener, o?: unknown) => {
    const cap = !!(typeof o === "object" ? (o as { capture?: boolean } | null)?.capture : o);
    ids.set(f, ids.get(f) ?? ids.size);
    const k = `${name} ${type} ${cap} f${ids.get(f)}`;
    if (d > 0) ears.set(k, 1);
    else ears.delete(k);
    if (d > 0) target.addEventListener(type, f, o as never);
    else target.removeEventListener(type, f, o as never);
  };
  const ids = new Map<unknown, number>();
  const obs = new Set<object>();
  class Obs extends MutationObserver {
    override observe(...a: Parameters<MutationObserver["observe"]>) {
      obs.add(this);
      super.observe(...a);
    }
    override disconnect() {
      obs.delete(this);
      super.disconnect();
    }
  }
  const socket: { fire(d: string): void } = { fire: () => undefined };
  class WS extends EventTarget {
    readyState = 1;
    constructor(public url: string) {
      super();
      socket.fire = (d) => this.dispatchEvent(new MessageEvent("message", { data: d }));
    }
    send() {}
    close() {}
  }
  /** The answer of a request as the server gives it. */
  function reply(method: string, url: string, body: string | null, by: string) {
    const u = new URL(url, "http://app.test/");
    const key = `${method} ${u.pathname}${u.search}`;
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    out.net.push(`${at()} ${by} ${key} ${body ?? ""}`);
    here.delete(`${key} ${body ?? ""}`); // (one like it is on its way: which of them the app waits for is not known here)
    const x = rand(key, n);
    const bad = rand(`${key}!`, n) < (method === "GET" ? 0.2 : 0.35);
    const q = u.searchParams.get("q");
    const list = q !== null ? { q, items: [`${q} one`, `${q} two`] } : { id: u.pathname.split("/").pop(), n: method === "GET" ? n : undefined, name: `item ${n}` };
    return { ms: 10 + Math.floor(x * x * 1500), lost: bad && x < 0.05, status: bad ? 503 : 200, body: JSON.stringify(bad ? { error: "busy" } : list), headers: { "content-type": "application/json", ...(bad ? { "retry-after": "0.2" } : {}) } };
  }
  const XHR = makeXHR({
    clock,
    sent: [],
    on: (s) => {
      const u = new URL(s.url);
      const a = reply(s.method, u.pathname + u.search, s.body as string | null, "xhr");
      const id = `${s.method} ${u.pathname}${u.search} ${(s.body as string | null) ?? ""}`;
      clock.setTimeout(() => here.set(id, clock.t), a.ms);
      return { status: a.status, body: a.body, headers: a.headers, latency: a.ms, ...(a.lost ? { error: "before" as const } : {}) };
    },
  });
  const g: Record<string, unknown> = {
    crypto: globalThis.crypto,
    Response,
    fetch: (u: string, i: RequestInit = {}) => serve((i.method ?? "GET").toUpperCase(), u, (i.body as string) ?? null, i.signal ?? undefined),
    XMLHttpRequest: XHR,
    WebSocket: WS,
    setTimeout: (f: () => void, ms: number) => clock.setTimeout(f, ms),
    clearTimeout: (h: unknown) => clock.clearTimeout(h),
    location: { href: "http://app.test/", pathname: "/", search: "" },
    ProgressEvent: Progress,
    MutationObserver: Obs,
    Event,
    document,
    addEventListener: ear(1, window, "window"),
    removeEventListener: ear(-1, window, "window"),
  };
  let flag: (on: boolean) => void = () => undefined;
  let comes!: () => void;
  let weighs!: () => void;
  const waits = [new Promise<void>((f) => (comes = f)), new Promise<void>((f) => (weighs = f))];
  const dice = rng(p.seed + 5);
  const decide = (seen: unknown, trigger: string, questions: EvaluateRequest["questions"]): Record<string, Answer> => {
    void seen;
    const all = (q: string) => Object.keys((questions[q] as { criteria?: object } | undefined)?.criteria ?? {});
    const acts = all("action").filter((a) => a !== "defer");
    const labels = all("diagnosis");
    void trigger;
    return { diagnosis: choice(labels[Math.floor(dice() * labels.length)], labels, 0.99), action: choice(acts[Math.floor(dice() * acts.length)], all("action"), 0.99) };
  };
  let rt: RuntimeImpl | undefined;
  let two: RuntimeImpl | undefined;
  const make = () => {
    const provider = new ReflexProvider(() => new ScriptedDecider((q) => decide(null, q.trigger, q.questions)));
    const x = (p.seed % 2 ? createRuntime : (o: never) => new RuntimeImpl(o))({
      clock: its, global: g, decider: provider, mode: p.mode, telemetry: false, triage: p.seed % 3 ? "salient" : "always", report: () => undefined,
      policy: { actionLimits: { perMinute: 1e6, perSubject: 1e6, perSession: 1e6 }, minGuardConfidence: 0.5, minHealConfidence: 0.5 },
      enabled: { get: () => true, subscribe: (f: (on: boolean) => void) => ((flag = f), () => undefined) },
      observe: { fetch: true, xhr: true, user: true, untrustedEvents: true, errors: true, nav: false, storage: false, perf: false, websocket: true, eventsource: false, timers: true },
    } as never) as RuntimeImpl;
    provider.rt = x;
    return x;
  };
  if (withGenClass) {
    reflexRegistry.loader = async () => {
      await waits[0];
      if (p.fails === "chunk") throw new Error("blocked");
      return { ...chunk, decide, load: async () => {
        await waits[1];
        if (p.fails) throw new Error("blocked");
        return { version: "x", gate: { report: 0.6, guard: 0.7, heal: 0.7 }, bytes: 1 };
      } } as unknown as ReflexChunk;
    };
    situationRegistry.loader = () => Promise.resolve(situation);
    rt = out.rt = make();
  }
  // ------------------------------------------------------------------------------------------------ the app
  let nth = 0;
  const said = (id: string, what: string) => (here.delete(id), void out.app.push(`${at()} ${what}`));
  const ask = (method: string, url: string, body: string | null, then: (b: { items?: string[]; name?: string; q?: string }) => void, more: RequestInit = {}) => {
    const id = `${method} ${url} ${body ?? ""}`;
    const i = ++nth;
    out.open++;
    let pr: Promise<Response>;
    try {
      pr = (g.fetch as typeof fetch)(url, { method, ...(body === null ? {} : { body }), ...more });
    } catch (e) {
      out.errors.push(`thrown: ${(e as Error).message}`);
      return;
    }
    pr.then(
      async (res) => {
        out.open--;
        said(id, `#${i} ${id} ${res.status}`);
        if (res.ok) then((await res.json()) as never);
        else $("#s").textContent = `${id} failed`;
      },
      (e: Error) => {
        out.open--;
        said(id, `#${i} ${id} ${e.name}`);
        $("#s").textContent = `${id} failed`;
      },
    );
  };
  const xask = (method: string, url: string, body: string | null) => {
    const id = `${method} ${url} ${body ?? ""}`;
    const i = ++nth;
    const x = new (g.XMLHttpRequest as typeof XMLHttpRequest)();
    out.open++;
    x.open(method, url);
    if (method === "POST") x.setRequestHeader("idempotency-key", `k${i}`);
    x.onloadend = () => (out.open--, said(id, `#${i} ${id} xhr ${x.status}`));
    x.send(body);
  };
  const on = (t: EventTarget, type: string, f: (e: Event) => void) => (t.addEventListener(type, f), undo.push(() => t.removeEventListener(type, f)));
  let saves = 0;
  let likes = 1;
  let last: AbortController | undefined;
  on($("#q"), "input", () => {
    const q = ($("#q") as HTMLInputElement).value;
    ask("GET", `/search?q=${q}`, null, (b) => ($("#r").innerHTML = b.items!.map((x) => `<li>${x}</li>`).join("")));
  });
  on($("#save"), "click", () => ask("POST", "/orders", `{"name":"order"}`, () => $("#l").insertAdjacentHTML("beforeend", `<li>order ${++saves}</li>`), { headers: { "idempotency-key": `s${saves}` } }));
  on($("#like"), "click", () => {
    $("#like").textContent = `Like ${++likes}`;
    ask("PUT", "/like", `{"likes":${likes}}`, () => undefined);
  });
  const ws = new (g.WebSocket as typeof WS)("ws://app.test/live");
  ws.addEventListener("message", (e) => {
    out.app.push(`${at()} message ${(e as MessageEvent).data}`);
    $("#s").textContent = `now ${(JSON.parse((e as MessageEvent).data as string) as { v: number }).v}`;
  });
  let word = "";
  let sent = 0;
  const press = (sel: string) => {
    const o = { bubbles: true, cancelable: true, composed: true, clientX: 50, clientY: 50, detail: 1 };
    for (const t of ["pointerdown", "pointerup"]) $(sel).dispatchEvent(Object.assign(new MouseEvent(t, o), { pointerType: "mouse" }));
    $(sel).dispatchEvent(new MouseEvent("click", o));
  };
  const act: Record<string, (k: number) => void> = {
    type: () => {
      word = word.length > 5 ? "a" : `${word}${"abcdef"[word.length]}`;
      ($("#q") as HTMLInputElement).value = word;
      $("#q").dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    },
    save: () => press("#save"),
    again: () => (press("#save"), press("#save")),
    like: () => press("#like"),
    put: (k) => ask("PUT", `/items/${k}`, `{"name":"n${nth}"}`, () => undefined),
    del: (k) => ask("DELETE", `/items/${k}`, null, () => undefined),
    get: (k) => ask("GET", `/items/${k}`, null, (b) => ($("#s").textContent = b.name!)),
    pair: (k) => (ask("GET", `/items/${k}`, null, (b) => ($("#s").textContent = b.name!)), ask("GET", `/items/${k}`, null, (b) => ($("#s").textContent = b.name!))),
    xget: (k) => xask("GET", `/x/${k}`, null),
    xpost: (k) => xask("POST", `/x/${k}`, `{"n":${nth}}`),
    poll: () => (g.setTimeout as typeof setTimeout)(() => ask("GET", "/items/1", null, (b) => ($("#s").textContent = b.name!)), 150),
    push: (k) => {
      const d = `{"v":${++sent},"ts":${1700000000000 + (sent - k) * 1000},"seq":${sent - k},"card":"c${k}"}`;
      socket.fire(d);
    },
    abort: (k) => {
      last?.abort();
      last = new AbortController();
      ask(k ? "GET" : "PUT", "/items/2", k ? null : `{"name":"z${nth}"}`, () => undefined, { signal: last.signal });
    },
    text: () => ($("#s").textContent = `at ${at()}`),
  };
  // ------------------------------------------------------------------------------------------------ its life
  let off = -1;
  let calls = 0;
  const turned = () => {
    off = clock.t;
    calls = out.net.length;
  };
  const life: Record<string, () => void> = {
    pause: () => (rt?.pause(), turned()),
    resume: () => rt?.resume(),
    observe: () => (rt?.setMode("observe"), turned()),
    guard: () => rt?.setMode("guard"),
    heal: () => rt?.setMode("heal"),
    off: () => (flag(false), turned()),
    on: () => flag(true),
    hide: () => ((vis = "hidden"), document.dispatchEvent(new Event("visibilitychange"))),
    show: () => ((vis = "visible"), document.dispatchEvent(new Event("visibilitychange"))),
    pagehide: () => window.dispatchEvent(new Event("pagehide")),
    pageshow: () => window.dispatchEvent(new Event("pageshow")),
    situation: () => void (rt && (rt.summary(), rt.status, rt.decisions(), rt.explain?.())),
    second: () => void (withGenClass && (two ??= make())),
    destroy: () => (rt?.destroy(), two?.destroy(), turned()),
    chunk: () => comes(),
    weights: () => weighs(),
  };
  const steps = [...p.app.map((s) => ({ ...s, app: true })), ...p.life.map((s) => ({ ...s, app: false })), { t: p.chunk, do: "chunk", k: 0, app: false }, ...(p.weights < Infinity ? [{ t: p.weights, do: "weights", k: 0, app: false }] : []), ...(p.destroy < Infinity ? [{ t: p.destroy, do: "destroy", k: 0, app: false }] : [])].sort((a, b) => a.t - b.t);
  const boom = (e: unknown) => out.errors.push(`unhandled: ${(e as Error)?.stack ?? e}`.slice(0, 600));
  process.on("unhandledRejection", boom);
  try {
    for (const s of steps) {
      await clock.advance(Math.max(0, s.t - at()));
      try {
        (s.app ? act[s.do] : life[s.do])!(s.k);
      } catch (e) {
        out.errors.push(`${s.do} threw: ${(e as Error).stack}`.slice(0, 600));
      }
      await clock.flush();
      if (off === clock.t && p.life.length === 1 && s.do === p.life[0].do) {
        // (what the app hears one after the other has 10 ms in between)
        const was = new Map(here);
        await clock.advance(60);
        for (const [id, t] of here) if (was.get(id) === t && t <= off) out.late.push(`${id} (here since ${t - T0}, off since ${off - T0})`);
      }
    }
    await clock.advance(30_000);
  } finally {
    rt?.destroy();
    two?.destroy();
    await clock.flush();
    if (withGenClass) {
      if (timers.size) out.left.push(`${timers.size} timers`);
      if (obs.size) out.left.push(`${obs.size} observers`);
      if (ears.size) out.left.push(`listeners: ${[...ears.keys()].join(", ")}`);
    }
    out.acts = rt ? rt.interventions().map((x) => x.action) : [];
    process.off("unhandledRejection", boom);
    undo.forEach((f) => f());
  }
  void calls;
  return out;
}

afterEach(() => {
  delete reflexRegistry.loader;
  delete situationRegistry.loader;
  vi.restoreAllMocks();
});

describe.each(["observe", "loading", "off", "any", "blocked"] as const)("%s", (kind) => {
  it(`${RUNS} sessions`, async () => {
    const bad: string[] = [];
    const acts = new Map<string, number>();
    for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
      const p = plan(seed, kind);
      const x = await run(p, true);
      for (const a of x.acts) acts.set(a, (acts.get(a) ?? 0) + 1);
      const say = (what: string) => bad.push(`seed ${seed} (${p.mode}): ${what}`);
      if (x.errors.length) say(x.errors.join(" | "));
      if (x.open) say(`${x.open} answers never came`);
      if (x.left.length) say(`left after destroy: ${x.left.join("; ")}`);
      if (x.late.length) say(`${p.life[0].do}: still kept from the app: ${x.late.join("; ")}`);
      if (kind !== "off" && kind !== "any" && kind !== "blocked") {
        const y = await run(p, false);
        const i = x.app.findIndex((l, n) => l !== y.app[n]);
        if (i >= 0 || x.app.length !== y.app.length) say(`the app heard ${x.app[i]} instead of ${y.app[i]}`);
        const j = x.net.findIndex((l, n) => l !== y.net[n]);
        if (j >= 0 || x.net.length !== y.net.length) say(`the server saw ${x.net[j]} instead of ${y.net[j]}`);
      }
    }
    process.stderr.write(`${kind}: ${bad.length} findings, actions ${JSON.stringify(Object.fromEntries(acts))}\n${bad.slice(0, 12).join("\n")}\n`);
    expect(bad).toEqual([]);
  }, 600_000);
});
