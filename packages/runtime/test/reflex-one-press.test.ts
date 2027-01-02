// @vitest-environment happy-dom
// A press is judged once, at the press (src/reflex/second.ts): one that is heard goes on as if nobody had asked, and its
// request is judged like any other; one that is skipped is gone, whatever becomes of the first write. One mistake, one
// report. And what the model is told of two presses says nothing about how fast the device is (src/trace/acts.ts). What
// the sense tells and allows by itself: test/reflex-second.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { reflexFeatures } from "../src/reflex/features.js";
import { SENSES } from "../src/reflex/senses.js";
import type { SitEnv, SubjectSpec } from "../src/situation/env.js";
import type { OpRec } from "../src/trace/ops.js";
import type { Answer, DecisionProvider, EvaluateRequest, LiveTrace, ModelStatus, ReportEvent } from "../src/types.js";
import { choice, drain, setup, type Setup } from "./helpers.js";

type Says = "skip" | "hear" | null;

/** Answers at once. `press`: what it says of a second press (null: it does not know the question); `block`: whether a write that is a repeat is kept back (where that is offered: in heal). */
class Both implements DecisionProvider {
  status: ModelStatus = { state: "ready", model: "both", gate: { report: 0.6, guard: 0.9, heal: 0.8, profiles: { cautious: { report: 0.7 }, balanced: { report: 0.6 }, eager: { report: 0.4 } } } };
  senses = true;
  asked: string[] = [];
  /** What it was told, each time. */
  told: [string, Record<string, number>][] = [];
  /** How sure it is that a second press, and its write, is one too many. */
  sure = { press: 0.97, request: 0.97 };
  press: Says | ((nth: number) => Says) = "skip";
  block = false;
  private n = 0;
  ready = (): Promise<void> => Promise.resolve();
  evaluate = (): Promise<Record<string, Answer>> => Promise.reject(new Error("asked for words"));
  now = (r: EvaluateRequest, l: LiveTrace): Record<string, Answer> | null => {
    const all = (q: string) => Object.keys((r.questions[q] as { criteria?: object } | undefined)?.criteria ?? {});
    const [offered, labels] = [all("action"), all("diagnosis")];
    const spec = l.spec as SubjectSpec;
    let act = offered[0];
    this.told.push([r.trigger, reflexFeatures(l.env as SitEnv, spec) as Record<string, number>]);
    if (r.trigger === "press") {
      const says = typeof this.press === "function" ? this.press(++this.n) : this.press;
      this.asked.push("press");
      if (says === null) return null;
      act = says === "skip" && offered.includes("skip") ? "skip" : "hear";
    } else if (this.told.at(-1)![1]["t.repeat"]) {
      this.asked.push("repeat");
      if (this.block && offered.includes("block")) act = "block";
    }
    const p = this.sure[r.trigger === "press" ? "press" : "request"];
    return { diagnosis: choice(labels.includes("duplicate") && p ? "duplicate" : "expected", labels, p || 0.97), action: choice(act, offered) };
  };
}

interface Page extends Setup {
  d: Both;
  reports: ReportEvent[];
  /** What the app heard, in order. */
  heard: string[];
  /** The site's own switch says off. */
  off(): void;
  /** Writes that reached the server. */
  sent(): number;
}
let open: Page | undefined;
let undo: (() => void)[] = [];
let later = 0;
afterEach(() => {
  open?.rt.destroy();
  for (const f of undo) f();
  undo = [];
});
const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const on = (t: EventTarget | string, type: string, f: (e: Event) => void) => {
  const el = typeof t === "string" ? $(t) : t;
  el.addEventListener(type, f);
  undo.push(() => el.removeEventListener(type, f));
};

const LIST = `<main><button id="b">Add</button><button id="c">Pay</button><input id="t" value="Milk"><ul id="u"></ul></main>`;
/** A page whose button (or form) sends one write and adds a row by hand once it is answered. */
function page(o: { html?: string; press?: Both["press"]; block?: boolean; sure?: Both["sure"]; status?: number; method?: string; latency?: number; first?: () => void; body?: () => string } & Parameters<typeof setup>[0] = {}): Page {
  let flag: (on: boolean) => void = () => undefined;
  const { html = LIST, press = "skip", block = false, sure = { press: 0.97, request: 0.97 }, status = 201, method = "POST", latency = 400, first, body = () => `{"name":"${($("#t") as HTMLInputElement | null)?.value}"}`, ...rest } = o;
  document.body.innerHTML = html;
  const d = Object.assign(new Both(), { press, block, sure });
  const s = setup({
    mode: "guard",
    decider: d,
    enabled: { get: () => true, subscribe: (f) => ((flag = f), () => undefined) },
    ...rest,
    observe: { fetch: true, xhr: false, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false },
    extraGlobal: { crypto: globalThis.crypto, document, MutationObserver, Event, addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window) },
  });
  s.clock.t = later += 1_000_000; // (one document for all of them: what looking at it may cost is counted there)
  s.rt.useSenses(SENSES);
  let n = 0;
  s.server.on(method, "/api/x", () => ({ body: { ok: true }, status: ++n === 1 ? status : 201, latency: n === 1 ? latency : 100 }));
  const reports: ReportEvent[] = [];
  s.rt.on("report", (r) => reports.push(r));
  const p: Page = { ...s, d, reports, heard: [], off: () => flag(false), sent: () => s.server.hits.get(`${method} /api/x`) ?? 0 };
  const go = (what: string) => () => {
    p.heard.push(what);
    first?.();
    void s.fetch("/api/x", { method, body: body() }).then((r) => r.ok && $("#u").insertAdjacentHTML("beforeend", "<li>Milk</li>"), () => undefined);
  };
  if ($("form")) {
    on("#b", "click", () => p.heard.push("click"));
    on("form", "submit", (e) => (e.preventDefault(), go("submit")()));
  } else on("#b", "click", go("click"));
  return (open = p);
}
const at = (sel = "#b", more: object = {}) => {
  const o = { bubbles: true, cancelable: true, composed: true, clientX: 50, clientY: 50, ...more };
  $(sel).dispatchEvent(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "mouse" }));
  $(sel).dispatchEvent(new MouseEvent("click", { ...o, detail: 1 }));
};
async function presses(p: Page, gaps: number[], ms = 0): Promise<void> {
  for (const g of gaps) {
    await p.clock.advance(g);
    at();
  }
  if (ms) await p.clock.advance(ms);
}
const rows = () => $("#u").children.length;
const acts = (p: Page) => p.rt.interventions().map((a) => a.action);
/** What was decided about the second press and what it sent. */
const decided = (p: Page) => p.rt.decisions().map((d) => `${d.trigger} ${d.ran}`);
const second = (p: Page) => (p.rt as unknown as { second: { last: { skips: { n: number } | null } | null; dead: boolean } }).second;
const FORM = `<form><input id="t" value="Milk"><button id="b">Add</button></form><ul id="u"></ul>`;

describe("a press is judged once", () => {
  it("each pair of answers: what the app hears, what was asked, decided, done and reported", async () => {
    const CASES: [Says, boolean, object][] = [
      ["skip", true, { heard: 1, asked: ["press"], decided: ["press skip"], acts: ["skip"], reports: ["intervene"], sent: 1, rows: 1 }],
      ["skip", false, { heard: 1, asked: ["press"], decided: ["press skip"], acts: ["skip"], reports: ["intervene"], sent: 1, rows: 1 }],
      // (heard: its request is one like any other. An app that adds its row at each answer has it twice)
      ["hear", true, { heard: 2, asked: ["press", "repeat"], decided: ["press hear", "request block"], acts: ["block"], reports: ["intervene"], sent: 1, rows: 1 }],
      ["hear", false, { heard: 2, asked: ["press", "repeat"], decided: ["press hear", "request send"], acts: [], reports: ["detect"], sent: 2, rows: 2 }],
      // (the weights do not know the question)
      [null, true, { heard: 2, asked: ["press", "repeat"], decided: ["request block"], acts: ["block"], reports: ["intervene"], sent: 1, rows: 1 }],
      [null, false, { heard: 2, asked: ["press", "repeat"], decided: ["request send"], acts: [], reports: ["detect"], sent: 2, rows: 2 }],
    ];
    for (const [press, block, want] of CASES) {
      const p = page({ press, block, mode: block ? "heal" : "guard" });
      await presses(p, [100, 140], 2000);
      expect([press, block, { heard: p.heard.length, asked: p.d.asked, decided: decided(p), acts: acts(p), reports: p.reports.map((r) => r.kind), sent: p.sent(), rows: rows() }]).toEqual([press, block, want]);
      expect(p.rt.summary().model.decisions).toBe(p.rt.decisions().length);
      p.rt.destroy();
    }
  });

  it("a skipped one is no user action to anyone, and counts as one press that was kept", async () => {
    const p = page();
    await presses(p, [100, 140]);
    expect(p.rt.events.last(50).filter((e) => e.kind === "user")).toHaveLength(1);
    const ops = [...p.rt.ops.byId.values()];
    expect(ops.filter((o) => o.kind === "user")).toHaveLength(1);
    expect(ops.filter((o) => o.skipped).map((o) => [o.kind, o.name])).toEqual([["genclass", 'ignored click button "Add"']]);
    expect(second(p).last!.skips).toEqual({ at: later + 240, n: 1 });
  });

  it("a skipped one is gone, whatever becomes of the first write: GenClass presses nothing", async () => {
    for (const html of [LIST, FORM]) for (const method of ["POST", "PUT"]) for (const status of [201, 422, 500, 503]) for (const latency of [400, 60_000]) {
      const p = page({ html, method, status, latency, mode: "heal" });
      let clicks = 0;
      const own = HTMLElement.prototype.click;
      HTMLElement.prototype.click = () => void clicks++;
      undo.push(() => (HTMLElement.prototype.click = own));
      await presses(p, [100, 140], 90_000);
      expect([html[1], method, status, latency, p.heard.filter((x) => x === "click").length, clicks, p.sent()]).toEqual([html[1], method, status, latency, 1, 0, 1]);
      p.rt.destroy();
    }
  });

  it("the visitor can press again: heard 0.3 s after the skipped one, and at once when the first write failed", async () => {
    for (const [status, latency, gap, heard] of [
      [201, 900, 280, 1],
      [201, 900, 300, 2],
      [503, 200, 100, 2],
    ] as const) {
      const p = page({ status, latency });
      await presses(p, [100, 140, gap], 2000);
      expect([gap, p.heard.length]).toEqual([gap, heard]);
      // (from then on this button is left alone)
      if (gap === 300) {
        await presses(p, [100, 140], 0);
        expect(p.heard.length).toBe(4);
      }
      p.rt.destroy();
    }
  });

  it("the app's veto, a policy, observe", async () => {
    for (const [o, want] of [
      [{ onBeforeAction: (r: { action: string }) => r.action !== "skip" }, ["press hear", "request send"]],
      [{ onBeforeAction: () => false }, ["press hear", "request send"]],
      [{ policy: { deny: ["skip"] } }, ["press hear", "request send"]],
      [{ policy: { deny: ["coalesce"] } }, ["press skip"]],
      [{ mode: "observe" }, ["press hear", "request send"]],
    ] as const) {
      const p = page(o as Parameters<typeof page>[0]);
      await presses(p, [100, 140], 2000);
      expect([JSON.stringify(o), decided(p)]).toEqual([JSON.stringify(o), want]);
      p.rt.destroy();
    }
  });

  it("a form's button: the click and what it sends are one press, and so is Enter, also when it is held down", async () => {
    const p = page({ html: FORM, latency: 3000 });
    await presses(p, [100, 140]);
    expect([p.heard, p.d.asked, acts(p).length]).toEqual([["click", "submit"], ["press"], 1]);
    p.rt.destroy();
    const q = page({ html: FORM, latency: 3000 });
    await q.clock.advance(100);
    enter(false);
    for (let i = 0; i < 60; i++) {
      await q.clock.advance(33);
      enter(true);
    }
    expect([q.heard, acts(q).length, q.sent()]).toEqual([["click", "submit"], 1, 1]);
  });
});
const enter = (repeat: boolean) => {
  if ($("#t").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, composed: true, repeat }))) $("#b").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 0 }));
};

describe("one mistake, one report", () => {
  /** [what was reported (and whether as likely), the "detect" events, the decisions that say so] */
  const said = (p: Page) => [
    p.reports.map((r) => `${r.kind} ${r.decision?.trigger ?? ""} ${r.decision?.detection ?? ""}`.trim()),
    p.rt.decisions().filter((d) => d.detection).map((d) => `${d.trigger} ${d.detection}`),
  ];
  it("in observe, the surer finding, about the press or about its request", async () => {
    // (a possible one is heard of only where it was asked for)
    const [LIKELY, POSSIBLE, NONE] = [0.97, 0.5, 0];
    for (const later of [0, 100]) for (const [press, request, want] of [
      [POSSIBLE, LIKELY, "request likely"],
      [LIKELY, POSSIBLE, "press likely"],
      [LIKELY, LIKELY, "press likely"],
      [LIKELY, NONE, "press likely"],
      [NONE, LIKELY, "request likely"],
      [POSSIBLE, POSSIBLE, "press possible"],
      [POSSIBLE, NONE, "press possible"],
      [NONE, NONE, null],
    ] as const) {
      // (a gate with profiles has a lower one for possible findings)
      const p = page({ mode: "observe", detect: "possible", press: "hear", sure: { press, request }, latency: 1500 });
      // (an app that has much to do before it sends)
      on("#c", "click", () => p.clock.setTimeout(() => void p.fetch("/api/x", { method: "POST", body: "{}" }), later));
      const heard: string[] = [];
      p.rt.on("detect", (d) => heard.push(`${d.trigger} ${d.detection}`));
      await p.clock.advance(100);
      at("#c");
      await p.clock.advance(140 + later);
      at("#c");
      await p.clock.advance(3000);
      const all = want ? [want] : [];
      expect([later, press, request, ...said(p), heard]).toEqual([later, press, request, all.map((x) => `detect ${x}`), all, all]);
      p.rt.destroy();
    }
  });
  it("one for each press that was one too many, also when each press sends twice", async () => {
    for (const more of [1, 2, 3]) {
      const p = page({ mode: "observe", press: "hear" });
      p.server.on("POST", "/api/track", { body: {}, latency: 300 });
      p.server.on("POST", "/api/order", { body: {}, latency: 400 });
      const send = (path: string) => p.fetch(path, { method: "POST", body: "{}" });
      on("#c", "click", () => void send("/api/track").then(() => send("/api/order")));
      for (let i = 0; i <= more; i++) {
        await p.clock.advance(140);
        at("#c");
      }
      await p.clock.advance(5000);
      expect([more, said(p)[0]]).toEqual([more, Array(more).fill("detect press likely")]);
      p.rt.destroy();
    }
  });
  /** Pages that are right: one press sends one order, however often the button is pressed. */
  const RIGHT: [string, (p: Page) => string][] = [
    ["the button waits for the answer", (p) => {
      let busy = false;
      on("#c", "click", () => {
        if (busy) return;
        busy = true;
        void p.fetch("/api/x", { method: "POST", body: "{}" }).then(() => (busy = false));
      });
      return "#c";
    }],
    ["a spinner has taken its place", (p) => {
      on("#c", "click", () => {
        $("#c").outerHTML = `<div id="c">Paying</div>`;
        void p.fetch("/api/x", { method: "POST", body: "{}" });
      });
      return "#c";
    }],
  ];
  it.each(RIGHT)("a second press that nothing comes of is a possible one, and says so: %s", async (_, press) => {
    const p = page({ mode: "observe", detect: "possible", press: "hear", latency: 1500 });
    const sel = press(p);
    await p.clock.advance(100);
    at(sel);
    await p.clock.advance(140);
    at(sel);
    await p.clock.advance(3000);
    expect(p.sent()).toBe(1);
    expect(said(p)).toEqual([["detect press possible"], ["press possible"]]);
    expect(p.rt.decisions().at(-1)!.wroteNothing).toBe(true);
    expect(p.reports[0].message).toContain("The page wrote nothing from this press.");
    expect(p.rt.summary().detections).toEqual({});
  });
  it("(but what it sends or changes is a finding, and so is one that cannot be followed up)", async () => {
    const cases: [string, (p: Page) => void, (p: Page) => Promise<void> | void][] = [
      ["sends something else", (p) => {
        let n = 0;
        on("#c", "click", () => void p.fetch(n++ ? "/api/other" : "/api/x", { method: "POST", body: "{}" }));
      }, (p) => p.clock.advance(3000)],
      ["only changes the state back", (p) => {
        const like = p.rt.atom("like", { on: false });
        on("#c", "click", () => {
          if (!like.get().on) void p.fetch("/api/x", { method: "POST", body: "{}" });
          like.set({ on: !like.get().on });
        });
      }, (p) => p.clock.advance(3000)],
      ["the page is left", (p) => void RIGHT[0][1](p), () => void window.dispatchEvent(new Event("pagehide"))],
    ];
    for (const [what, app, then] of cases) {
      const p = page({ mode: "observe", press: "hear", latency: 1500 });
      p.server.on("POST", "/api/other", { body: {}, latency: 100 });
      app(p);
      await p.clock.advance(100);
      at("#c");
      await p.clock.advance(140);
      at("#c");
      await then(p);
      expect([what, said(p)[0]]).toEqual([what, ["detect press likely"]]);
      p.rt.destroy();
    }
  });
  it("told before the page goes, when it goes at the answer", async () => {
    const p = page({ mode: "observe", press: "hear", latency: 300 });
    await presses(p, [100, 140], 300);
    expect(p.reports).toHaveLength(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(said(p)[0]).toEqual(["detect press likely"]);
    await p.clock.advance(5000);
    expect(p.reports).toHaveLength(1);
  });
  it("what is done about the request is the report", async () => {
    for (const sure of [{ press: 0.97, request: 0.97 }, { press: 0.7, request: 0.97 }]) {
      const p = page({ mode: "heal", press: "hear", sure, block: true });
      await presses(p, [100, 140], 2000);
      expect(p.reports.map((r) => [r.kind, r.decision?.trigger])).toEqual([["intervene", "request"]]);
      p.rt.destroy();
    }
  });
});

describe("after pause(), observe, disable(), destroy() and enabled: off nothing of a press is under way", () => {
  const ENDS: Record<string, (p: Page) => void> = {
    pause: (p) => p.rt.pause(),
    observe: (p) => p.rt.setMode("observe"),
    off: (p) => p.off(),
    disable: (p) => p.rt.disable(),
    destroy: (p) => p.rt.destroy(),
  };
  it("a press that was skipped stays skipped, no press comes later, and the next ones are heard", async () => {
    for (const [name, end] of Object.entries(ENDS)) for (const status of [201, 503]) {
      const p = page({ status });
      await presses(p, [100, 140]);
      end(p);
      const before = p.reports.length;
      await p.clock.advance(20_000);
      expect([name, status, p.heard.length, p.sent(), p.reports.slice(before).filter((r) => r.decision?.trigger === "press").length]).toEqual([name, status, 1, 1, 0]);
      await presses(p, [100, 140, 140], 1000);
      expect([name, status, p.heard.length]).toEqual([name, status, 4]);
      p.rt.destroy();
    }
  });
  it("a finding that waited to be told is told then, not later", async () => {
    for (const [name, end] of Object.entries(ENDS)) {
      const p = page({ press: "hear", sure: { press: 0.97, request: 0 }, latency: 3000 });
      await presses(p, [100, 140]);
      expect(p.reports).toHaveLength(0);
      end(p);
      const at = p.reports.filter((r) => r.kind === "detect").length;
      expect([name, at]).toEqual([name, 1]);
      await p.clock.advance(5000);
      expect([name, p.reports.filter((r) => r.kind === "detect").length]).toEqual([name, at]);
      p.rt.destroy();
    }
  });
  it("a key that is still held down belongs to the app again", async () => {
    for (const [name, end] of Object.entries(ENDS)) {
      const p = page({ html: FORM, latency: 9000 });
      await p.clock.advance(100);
      enter(false);
      for (let i = 0; i < 10; i++) {
        await p.clock.advance(33);
        enter(true);
      }
      expect([name, p.heard]).toEqual([name, ["click", "submit"]]);
      end(p);
      await p.clock.advance(33);
      enter(true);
      expect([name, p.heard.length]).toEqual([name, 4]);
      p.rt.destroy();
    }
  });
});

describe("a slow device: what is told is when the visitor pressed", () => {
  /** A press as the browser tells it: at `t`, or as soon as the page has time for it. Then only promises ran in between. */
  const press = async (p: Page, t: number, sel = "#b", key = false) => {
    await (p.clock.t < t ? p.clock.advance(t - p.clock.t) : drain());
    const tell = (e: Event, when: number) => $(sel).dispatchEvent(Object.defineProperties(e, { isTrusted: { value: true }, timeStamp: { value: when } }));
    const o = { bubbles: true, cancelable: true, composed: true, clientX: 50, clientY: 50 };
    if (key) tell(new KeyboardEvent("keydown", { ...o, key: "Enter" }), t);
    else tell(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "mouse" }), t - 0.5);
    tell(new MouseEvent("click", { ...o, detail: key ? 0 : 1 }), t);
  };
  const near = (a: Record<string, number>, b: Record<string, number>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !(Math.abs((a[k] ?? NaN) - (b[k] ?? NaN)) < 0.01));

  it("the same numbers about the press and about its request, however long the app's code runs", async () => {
    for (const html of [LIST, FORM]) for (const key of [false, true]) for (const gaps of [[140], [250], [2000, 140]]) {
      const told = [];
      for (const w of [0, 40, 240]) {
        const p = page({ html, press: "hear", latency: 600, first: () => ((p.clock.t += w), $("#c")?.setAttribute("class", `n${p.heard.length}`)) });
        p.server.on("POST", "/api/x", () => ({ body: { ok: true }, status: 201, latency: 600 }));
        // (known for a while: what the endpoint usually takes, and when it last answered)
        let t = later + 100;
        ($("#t") as HTMLInputElement).value = "Eggs";
        await press(p, t, "#b", key);
        t += 5000;
        ($("#t") as HTMLInputElement).value = "Milk";
        for (const g of [0, ...gaps]) await press(p, (t += g), "#b", key);
        await p.clock.advance(3000);
        told.push(p.d.told);
        p.rt.destroy();
      }
      const what = [html[1], key, gaps];
      expect([what, told[0].map((x) => x[0]).includes("press"), told[0].map((x) => x[0]).includes("request")]).toEqual([what, true, true]);
      for (const x of told.slice(1)) {
        expect([what, x.map((y) => y[0])]).toEqual([what, told[0].map((y) => y[0])]);
        x.forEach((y, i) => expect([what, y[0], near(y[1], told[0][i][1])]).toEqual([what, y[0], []]));
      }
    }
  });
  it("a write that leaves in a task of its own, long after the press", async () => {
    // (the app's code runs for 400 ms, and what it sends goes out when the framework has drawn)
    const p = page({ press: null });
    on("#c", "click", () => {
      p.clock.t += 400;
      p.clock.setTimeout(() => void p.fetch("/api/x", { method: "POST", body: "{}" }), 0);
    });
    await p.clock.advance(100);
    at("#c");
    await p.clock.advance(100);
    const s = (p.rt as unknown as { second: { last: never; sentBy(h: never): OpRec[] } }).second;
    expect(s.sentBy(s.last).map((o) => o.name)).toEqual(["POST /api/x"]);
  });
});

describe("one double press is one finding, wherever it is counted", () => {
  // [mode, how sure of the press, how sure of its request, whether the request is acted on, the page is left at once: likely, possible, actions]
  it.each([
    ["observe", 0.5, 0.97, false, false, [1, 0, 0]],
    ["observe", 0.97, 0.97, false, false, [1, 0, 0]],
    ["observe", 0.5, 0.5, false, false, [0, 1, 0]],
    ["observe", 0.97, 0.97, false, true, [1, 0, 0]],
    ["guard", 0.5, 0.97, false, false, [1, 0, 0]],
    ["guard", 0.97, 0.97, false, false, [1, 0, 0]],
    ["heal", 0.97, 0.97, true, false, [0, 0, 1]],
    ["heal", 0.7, 0.97, true, false, [0, 0, 1]],
    ["heal", 0.97, 0.97, true, true, [0, 0, 1]],
  ] as const)("%s, press %d, request %d, acts: %s, left: %s", async (mode, press, request, block, left, count) => {
    const sent: { events: Record<string, unknown>[] }[] = [];
    const p = page({ mode, press: "hear", block, sure: { press, request }, telemetry: { transport: { send: (_u: string, body: string) => (sent.push(JSON.parse(body) as never), Promise.resolve()) } } } as never);
    const heard: string[] = [];
    p.rt.on("decide", (d) => heard.push(`${d.trigger}${d.detection ? ` ${d.detection}` : ""}`));
    await presses(p, [100, 140], left ? 0 : 3000);
    window.dispatchEvent(new Event("pagehide"));
    await p.clock.advance(3000);
    const n = (x: Record<string, number>) => Object.values(x).reduce((a, b) => a + b, 0);
    const sum = p.rt.summary();
    expect([n(sum.detections), n(sum.possibleDetections), n(sum.interventions)]).toEqual(count);
    // telemetry, the devtools and the coding agent count from "decide"
    const ev = sent.flatMap((b) => b.events);
    const c = (ev.filter((e) => e.t === "summary").at(-1) as { counts: Record<string, number> }).counts;
    expect([c.detections, c.possibleDetections, c.acted]).toEqual(count);
    expect(ev.filter((e) => e.t === "detect")).toHaveLength(count[0] + count[1]);
    expect(p.rt.decisions().filter((d) => d.detection)).toHaveLength(count[0] + count[1]);
    // each of the two decisions is told of once
    expect(heard.map((x) => x.split(" ")[0]).sort()).toEqual(["press", "request"]);
  });
});
