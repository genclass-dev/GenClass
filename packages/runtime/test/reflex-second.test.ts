// @vitest-environment happy-dom
// The second press (src/reflex/second.ts), end to end on the real runtime: a real (happy-dom) page, a fake server, and a
// decider that skips whenever that is possible. It is about presses less than 0.3 s apart, and about later ones only while
// nothing seems to happen ("pressed again because nothing seems to happen"); every other later one is heard. Real
// browsers: test/browser/press/. Whole apps on which both presses are meant: test/reflex-meant.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { reflexFeatures } from "../src/reflex/features.js";
import { decide, load } from "../src/reflex/index.js";
import type { Second } from "../src/reflex/second.js";
import { SENSES } from "../src/reflex/senses.js";
import type { SitEnv, SubjectSpec } from "../src/situation/env.js";
import { actionsOf, PASSIVE } from "../src/situation/questions.js";
import type { OpRec } from "../src/trace/ops.js";
import type { Answer, DecisionProvider, EvaluateRequest, LiveTrace, ModelStatus } from "../src/types.js";
import { choice, setup, type Setup } from "./helpers.js";

type PressSpec = Extract<SubjectSpec, { trigger: "press" }>;
interface Asked {
  spec: PressSpec;
  /** Why it cannot be skipped (null: it can). */
  why: string | null;
  x: Record<string, number>;
}

/** Answers at once like Reflex, and skips every second press that can be skipped and that `want` wants skipped. */
class Skips implements DecisionProvider {
  status: ModelStatus = { state: "ready", model: "skips" };
  senses = true;
  asked: Asked[] = [];
  want: (a: Asked) => boolean = () => true;
  ready = (): Promise<void> => Promise.resolve();
  evaluate = (): Promise<Record<string, Answer>> => Promise.reject(new Error("asked for words"));
  now = (r: EvaluateRequest, l: LiveTrace): Record<string, Answer> => {
    const offered = Object.keys((r.questions.action as { criteria: object } | undefined)?.criteria ?? { [PASSIVE[r.trigger]]: 1 });
    const labels = Object.keys((r.questions.diagnosis as { criteria: object }).criteria);
    let act = PASSIVE[r.trigger];
    if (r.trigger === "press") {
      const spec = l.spec as PressSpec;
      const a = { spec, why: spec.can!.skip, x: reflexFeatures(l.env as SitEnv, spec) };
      this.asked.push(a);
      if (offered.includes("skip") && this.want(a)) act = "skip";
    }
    return { diagnosis: choice(act === "skip" ? "duplicate" : "expected", labels), action: choice(act, offered) };
  };
}

interface Page extends Setup {
  d: Skips;
}
let open: Page | undefined;
let undo: (() => void)[] = [];
afterEach(() => {
  open?.rt.destroy();
  for (const f of undo) f();
  undo = [];
});
const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const on = (t: EventTarget | string, type: string, f: (e: Event) => void, how?: AddEventListenerOptions) => {
  const el = typeof t === "string" ? $(t) : t;
  el.addEventListener(type, f, how);
  undo.push(() => el.removeEventListener(type, f, how));
};

let later = 0;
function page(html: string, o: Parameters<typeof setup>[0] = {}): Page {
  document.body.innerHTML = html;
  const d = new Skips();
  const s = setup({
    mode: "guard",
    decider: d,
    ...o,
    observe: { fetch: true, xhr: false, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false, ...o.observe },
    extraGlobal: { document, MutationObserver, Event, addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window), ...o.extraGlobal },
  });
  s.clock.t = later += 1_000_000; // (one document for all of them: what looking at it may cost is counted there)
  s.rt.useSenses(SENSES);
  for (const m of ["GET", "POST", "PUT", "DELETE", "PATCH"]) s.server.on(m, "/api/x", { body: { ok: true }, latency: 400 });
  return (open = { ...s, d });
}

const at = (el: Element | string, x = 50, y = 50) => {
  const t = typeof el === "string" ? $(el) : el;
  const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y };
  t.dispatchEvent(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "mouse" }));
  return t.dispatchEvent(new MouseEvent("click", { ...o, detail: 1 }));
};
/** Presses `gap` ms apart; which of them the page's own listener heard. */
async function presses(s: Page, sel: string, gaps: number[], heard: () => number, x = 50): Promise<boolean[]> {
  const out: boolean[] = [];
  for (const g of gaps) {
    await s.clock.advance(g);
    const n = heard();
    at(sel, x);
    out.push(heard() > n);
  }
  return out;
}
/** A page with one button that sends a write; `after` runs in its handler. */
function button(o: Parameters<typeof setup>[0] & { html?: string; after?: () => void; method?: string } = {}): { s: Page; n: () => number } {
  const s = page(o.html ?? `<main><button id="b">Save</button><p>text</p></main>`, o);
  let n = 0;
  on("#b", "click", () => {
    n++;
    s.fetch("/api/x", { method: o.method ?? "POST", body: "{}" }).catch(() => undefined);
    o.after?.();
  });
  return { s, n: () => n };
}

describe("a second press", () => {
  it("is kept from every listener of the app, and nothing is sent", async () => {
    const { s, n } = button();
    const all: string[] = [];
    on(document, "click", () => all.push("document"), { capture: true });
    on(window, "click", () => all.push("window"), { capture: true });
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, false]);
    expect(all).toEqual(["window", "document"]);
    await s.clock.advance(1000);
    expect(s.server.hits.get("POST /api/x")).toBe(1);
    expect(s.d.asked).toHaveLength(1);
  });

  it("ends the event's default action too", async () => {
    const { s } = button({ html: `<a id="b" href="#x">Save</a>` });
    await s.clock.advance(100);
    at("#b");
    await s.clock.advance(140);
    expect(at("#b")).toBe(false);
  });

  it("says what it is about, and what was done", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100, 140], n);
    const { spec, x } = s.d.asked[0];
    expect(spec).toMatchObject({ trigger: "press", press2: { same: "element", el: $("#b"), subject: 'second press of button "Save"' } });
    expect(spec.press2.sent.map((o) => o.name)).toEqual(["POST /api/x"]);
    expect(spec.press2.first.id).toBeLessThan(spec.op.id);
    expect(x).toMatchObject({ "k.gap": Math.log1p(140), "k.el": 1, "k.flying": 1, "k.writes": 1, "k.button": 1, "q.post": 1, "can.skip": 1 });
    const dec = s.rt.decisions().at(-1)!;
    expect(dec).toMatchObject({ trigger: "press", action: "skip", tier: "guard", executed: true, diagnosis: "duplicate" });
    expect(dec.subjectRef).toEqual({ kind: "press", op: spec.op.id, first: spec.press2.first.id });
    expect(s.rt.interventions().map((a) => a.changed)).toEqual(['Did not pass on the second press of button "Save" 140 ms after the first.']);
  });

  it("is over before the listener returns: the record is there in the same task", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100], n);
    await s.clock.advance(140);
    const seen: number[] = [];
    s.rt.on("act", () => seen.push(n()));
    at("#b");
    expect(seen).toEqual([1]);
    expect(s.rt.interventions()).toHaveLength(1);
  });

  it("is no user action to anyone", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100, 140], n);
    const { spec } = s.d.asked[0];
    expect(spec.op).toMatchObject({ skipped: true, genclass: true, kind: "genclass" });
    const log = s.rt.events.last(50);
    expect(log.filter((e) => e.kind === "user")).toHaveLength(1);
    expect(log.filter((e) => e.kind === "action").map((e) => e.name)).toEqual(["skip"]);
  });

  it("does nothing in observe mode, and says that it saw it", async () => {
    const { s, n } = button({ mode: "observe" });
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
    expect(s.rt.interventions()).toHaveLength(0);
    expect(s.rt.decisions().filter((d) => d.trigger === "press")).toMatchObject([{ action: "skip", executed: false, diagnosis: "duplicate" }]);
  });

  it("is heard when the model says so, denies it, or throws", async () => {
    for (const o of [{ want: () => false }, { deny: ["skip"] }, { want: () => { throw new Error("x"); } }] as { want?: () => boolean; deny?: string[] }[]) {
      const { s, n } = button(o.deny ? { policy: { deny: o.deny } } : {});
      if (o.want) s.d.want = o.want;
      expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
      s.rt.destroy();
    }
  });

  it("is heard when the app's own onBeforeAction says no", async () => {
    const { s, n } = button({ onBeforeAction: (r) => r.action !== "skip" });
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
  });
});

/** The questions so far: null where the press could be skipped, else why not. */
const why = (s: Page) => s.d.asked.map((a) => a.why);

describe("what is no second press: nothing is asked", () => {
  const twice = async (o: Parameters<typeof button>[0], between: (s: Page) => void | Promise<void>, gap = 140) => {
    const { s, n } = button(o);
    await presses(s, "#b", [100], n);
    await s.clock.advance(gap);
    await between(s);
    at("#b");
    expect(n()).toBe(2);
    expect(why(s)).toEqual([]);
    s.rt.destroy();
  };
  const HTML = `<main><button id="b">Save</button><button id="c">Other</button><input id="t"><input type="checkbox" id="k"><p>text</p></main>`;

  it("0.3 s later, when the first one is answered, also when the page was too busy to notice the time", async () => {
    await twice({}, () => undefined, 450);
    await twice({ after: () => ($("p").textContent += "!") }, (s) => void (s.clock.t += 160));
    // (just before that it is asked)
    const { s, n } = button();
    expect(await presses(s, "#b", [100, 299], n)).toEqual([true, false]);
    expect(why(s)).toEqual([null]);
  });
  it("after something else the visitor did", async () => {
    const type = () => {
      ($("#t") as HTMLInputElement).value = "x";
      $("#t").dispatchEvent(new Event("input", { bubbles: true }));
    };
    const key = (k: string) => () => void $("#t").dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    for (const f of [() => void at("#c", 90, 90), type, key("Escape"), key("Enter"), () => void at("#k", 9, 9)]) await twice({ html: HTML }, f);
  });
  const fire = (type: string, o: object = {}, el: EventTarget = $("#b")) => void el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: 50, clientY: 50, ...o }), { pointerType: "mouse" }));
  const press = (key: string, el = "body") => void $(el).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  it("after a part of the page was scrolled, a swipe, a drag, or another button or key", async () => {
    const between: Record<string, () => void> = {
      wheel: () => fire("wheel"),
      swipe: () => fire("pointercancel"),
      "right button": () => fire("pointerdown", { button: 2 }),
      "down and up elsewhere": () => fire("pointerdown", { clientX: 130 }, $("main")),
      drag: () => (fire("pointerdown"), fire("pointerup", { clientX: 70 })),
      letter: () => press("j"),
      "space in a field": () => press(" ", "#t"),
    };
    for (const [name, f] of Object.entries(between)) {
      const { s, n } = button({ html: HTML });
      await presses(s, "#b", [100], n);
      await s.clock.advance(140);
      f();
      at("#b");
      expect([name, n(), why(s)]).toEqual([name, 2, []]);
      s.rt.destroy();
    }
  });
  it("(but a hand that shakes, Shift, Space on a button, or an app that goes back as it hears the press change nothing)", async () => {
    const between: Record<string, () => void> = {
      "down and up nearby": () => (fire("pointerdown", { clientX: 54 }), fire("pointerup", { clientX: 57 })),
      shift: () => press("Shift"),
      space: () => press(" ", "#b"),
      "space on a box": () => press(" ", "#k"),
      "a field is left": () => void $("#t").dispatchEvent(new Event("blur")),
    };
    for (const [name, f] of Object.entries(between)) {
      const { s, n } = button({ html: HTML });
      await presses(s, "#b", [100], n);
      await s.clock.advance(50);
      f();
      await s.clock.advance(90);
      at("#b");
      expect([name, n(), why(s)]).toEqual([name, 1, [null]]);
      s.rt.destroy();
    }
    const { s, n } = button({ after: () => void window.dispatchEvent(new Event("popstate")) });
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, false]);
  });
  it("with a modifier key, or at the end of a drag", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100], n);
    await s.clock.advance(140);
    for (const m of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) $("#b").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX: 50, clientY: 50, [m]: true }));
    expect(n()).toBe(5);
    await presses(s, "#b", [400], n);
    await s.clock.advance(140);
    $("#b").dispatchEvent(Object.assign(new MouseEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 50 }), { pointerType: "mouse" }));
    $("#b").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX: 60, clientY: 50 }));
    expect(n()).toBe(7);
    expect(why(s)).toEqual([]);
  });
  it("when the first one sent nothing, whatever the page sends of its own just then", async () => {
    // (a film's player: "Ahead" only moves the film; how far it is, is told to the server as it plays)
    for (const plays of [false, true]) {
      const s = page(`<main><video></video><button id="b">Ahead</button></main>`);
      let n = 0;
      on("#b", "click", () => n++);
      on("video", "timeupdate", () => void s.fetch("/api/x", { method: "PUT", body: "{}" }));
      await presses(s, "#b", [100], () => n);
      await s.clock.advance(60);
      if (plays) $("video").dispatchEvent(new Event("timeupdate"));
      expect(await presses(s, "#b", [80], () => n)).toEqual([true]);
      expect([plays, why(s)]).toEqual([plays, []]);
      s.rt.destroy();
    }
  });
  it("when the first one only read something: next month, twice", async () => {
    const READS = { method: "GET" };
    for (const label of ["Next month", "Details", "›"]) await twice({ ...READS, html: `<button id="b">${label}</button>` }, () => undefined);
    // (an order may read the stock first, and so may what a form is sent for)
    for (const html of [`<button id="b" aria-label="Place order">→</button>`, `<form onsubmit="return false"><button id="b">Go</button></form>`]) {
      const { s, n } = button({ ...READS, html });
      await presses(s, "#b", [100, 140], n);
      expect(why(s), html).toEqual([null]);
      s.rt.destroy();
    }
  });
  it("when all it sent goes where GenClass may not act: another origin", async () => {
    const s = page(HTML);
    s.server.on("POST", "/log", { body: {} });
    let n = 0;
    on("#b", "click", () => void (n++, s.fetch("https://log.test/log", { method: "POST", body: "{}" })));
    expect(await presses(s, "#b", [100, 140], () => n)).toEqual([true, true]);
    expect(why(s)).toEqual([]);
  });
  it("in fields, sliders, editors, media and pictures", async () => {
    for (const html of [`<input id="b">`, `<input id="b" type="range">`, `<input id="b" type="file">`, `<textarea id="b"></textarea>`, `<select id="b"><option>1</option></select>`, `<div contenteditable="true"><b id="b">x</b></div>`, `<canvas id="b"></canvas>`, `<video id="b"></video>`, `<details><summary id="b">x</summary></details>`, `<div role="slider" id="b"></div>`, `<div role="textbox"><i id="b">x</i></div>`]) {
      const { s, n } = button({ html });
      expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
      expect(why(s), html).toEqual([]);
      s.rt.destroy();
    }
  });
  it("in a part of the page GenClass is to ignore", async () => {
    const { s, n } = button({ html: `<div data-genclass-ignore><button id="b">Save</button></div>` });
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
    expect(why(s)).toEqual([]);
  });
  it("without a model that answers at once", async () => {
    const { s, n } = button();
    (s.d as { now?: unknown }).now = undefined;
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
    expect(s.rt.decisions().filter((d) => d.trigger === "press")).toEqual([]);
  });
});

describe("one press, several events", () => {
  it("a label and its checkbox: two clicks and a change", async () => {
    for (const html of [`<label id="l"><input type="checkbox" id="b"><span id="s">Milk</span></label>`, `<input type="checkbox" id="b"><label for="b" id="l"><span id="s">Milk</span></label>`]) {
      const s = page(html);
      let n = 0;
      on("#b", "change", () => void (n++, s.fetch("/api/x", { method: "PUT", body: "{}" })));
      await presses(s, "#s", [100], () => n);
      expect(n).toBe(1);
      expect(why(s)).toEqual([]);
      expect(($("#b") as HTMLInputElement).checked).toBe(true);
      await presses(s, "#s", [140], () => n);
      expect(n).toBe(1);
      expect(($("#b") as HTMLInputElement).checked).toBe(true);
      expect(why(s)).toEqual([null]);
      // (once by its label, once itself: the same checkbox)
      await presses(s, "#b", [100], () => n);
      expect(n).toBe(1);
      expect(s.d.asked[1].x).toMatchObject({ "k.el": 1, "k.check": 1, "k.skips": 1 });
      s.rt.destroy();
    }
  });

  it("a label the app hears too, and its checkbox's click after it", async () => {
    const s = page(`<label id="l"><span id="s">Milk</span><input type="checkbox" id="b"></label>`);
    let n = 0;
    // (the click on the checkbox is sent below, once the label's is over, as the standard has it)
    on("#s", "click", (e) => void (e.preventDefault(), s.fetch("/api/x")));
    on("#b", "click", () => void (n++, s.fetch("/api/x", { method: "PUT", body: "{}" })));
    await s.clock.advance(100);
    at("#s");
    at("#b");
    expect(n).toBe(1);
    expect(why(s)).toEqual([]);
  });

  const form = (s: Page) => {
    let n = 0;
    on("#f", "submit", (e) => {
      e.preventDefault();
      n++;
      void s.fetch("/api/x", { method: "POST", body: "{}" });
    });
    return () => n;
  };
  const enter = (el: string, repeat = false) => {
    const t = $(el);
    if (!t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, composed: true, repeat }))) return;
    const f = (t as HTMLInputElement).form!;
    // (as browsers do: Enter in a field presses the form's button)
    const b = f.querySelector("button");
    if (b) b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 0 }));
    else f.requestSubmit();
  };

  it("a form's button: click and submit", async () => {
    const s = page(`<form id="f"><input id="t"><button id="b">Send</button></form>`);
    const n = form(s);
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, false]);
    expect(why(s)).toEqual([null]);
    expect(s.d.asked[0].x).toMatchObject({ "k.submit": 1, "k.key": 0 });
  });

  it("Enter in a field, with and without a button, and then the button", async () => {
    for (const html of [`<form id="f"><input id="t"><button id="b">Send</button></form>`, `<form id="f"><input id="t"></form>`]) {
      const s = page(html);
      const n = form(s);
      await s.clock.advance(100);
      enter("#t");
      expect(n()).toBe(1);
      await s.clock.advance(140);
      enter("#t");
      expect(n()).toBe(1);
      expect(why(s)).toEqual([null]);
      expect(s.d.asked[0].x).toMatchObject({ "k.key": 1, "k.enter": 1, "k.hold": 0, "k.gap": Math.log1p(140) });
      // neither of its ops is a user action any more
      expect([...s.rt.ops.byId.values()].filter((o) => o.kind === "user").length).toBe(html.includes("button") ? 3 : 2);
      if (html.includes("button")) expect(await presses(s, "#b", [100], n)).toEqual([false]);
      s.rt.destroy();
    }
  });

  it("a key held down: one decision for all it repeats", async () => {
    const s = page(`<form id="f"><input id="t"><button id="b">Send</button></form>`);
    const n = form(s);
    await s.clock.advance(100);
    enter("#t");
    for (let i = 0; i < 150; i++) {
      // (as the browser tells it: 500 ms until it repeats, then thirty times a second)
      await s.clock.advance(i ? 33 : 500);
      enter("#t", true);
    }
    expect(n()).toBe(1);
    expect(why(s)).toEqual([null]);
    expect(s.d.asked[0].x["k.hold"]).toBe(1);
    // released, and pressed again: that is meant
    await s.clock.advance(800);
    enter("#t");
    expect(n()).toBe(2);
  });

  it("a key held down on a stepper: heard each time", async () => {
    const s = page(`<form id="f"><input id="t"><button id="b">+</button></form>`);
    const n = form(s);
    s.d.want = () => false;
    await s.clock.advance(100);
    enter("#t");
    for (let i = 0; i < 10; i++) {
      await s.clock.advance(33);
      enter("#t", true);
    }
    expect(n()).toBe(11);
    expect(why(s)).toHaveLength(10);
  });

  it("what the app sends or clicks itself is none", async () => {
    const s = page(`<form id="f"><input id="t"><button id="b" type="button">Send</button><button id="c" type="button">x</button></form>`);
    s.server.on("GET", "/api/x", { body: {}, latency: 40 });
    const n = form(s);
    let clicks = 0;
    // (in the handler, and again once something was looked up)
    on("#b", "click", () => {
      $("#c").click();
      void s.fetch("/api/x").then(() => ($("#f") as HTMLFormElement).requestSubmit());
    });
    on("#c", "click", () => clicks++);
    await presses(s, "#b", [100], n);
    expect(clicks).toBe(1);
    await s.clock.advance(100);
    expect(n()).toBe(1);
    expect(why(s)).toEqual([]);
    // the press after it is asked about: the first one is still the button's
    await presses(s, "#b", [40], n);
    expect(why(s)).toEqual([null]);
    expect(s.d.asked[0].spec.press2).toMatchObject({ same: "element", el: $("#b") });
  });
});

describe("where a second press surely means something", () => {
  it("the first one failed", async () => {
    for (const r of [{ status: 500 }, { status: 409 }, { error: "network" as const }]) {
      const { s, n } = button();
      s.server.on("POST", "/api/x", { ...r, latency: 50 });
      expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
      expect(why(s)).toEqual(["the first press failed"]);
      s.rt.destroy();
    }
  });
  it("a request of it is protected", async () => {
    const { s, n } = button({ requests: { protect: ["/api/x"] } });
    expect(await presses(s, "#b", [100, 140], n)).toEqual([true, true]);
    expect(why(s)).toEqual(["protected"]);
  });
  it("the app has done it as the button went down", async () => {
    const s = page(`<button id="b">Save</button>`);
    let n = 0;
    const send = () => void s.fetch("/api/x", { method: "POST", body: "{}" });
    on("#b", "pointerdown", send);
    on("#b", "click", () => void (n++, send()));
    expect(await presses(s, "#b", [100, 140], () => n)).toEqual([true, true]);
    expect(why(s)).toEqual(["the app has acted on this press already"]);
  });
  it("the app has done it at the key", async () => {
    const s = page(`<form id="f"><input id="t"></form>`);
    let n = 0;
    on("#t", "keydown", () => void s.fetch("/api/x", { method: "POST", body: "{}" }));
    on("#f", "submit", (e) => void (n++, e.preventDefault()));
    for (const g of [100, 140]) {
      await s.clock.advance(g);
      $("#t").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      ($("#f") as HTMLFormElement).requestSubmit();
    }
    expect(n).toBe(2);
    expect(why(s)).toEqual(["the app has acted on this press already"]);
  });

  it("all its writes failed, whatever became of what it read", async () => {
    const s = page(`<button id="b">Save</button>`);
    s.server.on("POST", "/api/y", { status: 500, latency: 20 });
    s.server.on("GET", "/api/x", { body: {}, latency: 20 });
    let n = 0;
    on("#b", "click", () => void (n++, s.fetch("/api/x"), s.fetch("/api/y", { method: "POST", body: "{}" })));
    expect(await presses(s, "#b", [100, 140], () => n)).toEqual([true, true]);
    expect(why(s)).toEqual(["the first press failed"]);
  });
  it("the app has done it as the button went down, and it is taken for the press before", async () => {
    const s = page(`<button id="b">Menu</button>`);
    let n = 0;
    const send = () => void s.fetch("/api/x", { method: "POST", body: "{}" });
    on("#b", "click", () => void (n++, send()));
    await presses(s, "#b", [100], () => n);
    const first = (s.rt as unknown as { second: { last: { op: OpRec } } }).second.last.op;
    // (a busy page hears of both presses at once: what the second one does has the first one for a cause)
    on("#b", "pointerdown", () => {
      const from = (s.rt as unknown as { ops: { peekNextId: number; get(id: number): OpRec } }).ops;
      const id = from.peekNextId;
      send();
      for (let i = id; i < from.peekNextId; i++) if (from.get(i)?.method) from.get(i).cause = first.id;
    });
    expect(await presses(s, "#b", [140], () => n)).toEqual([true]);
    expect(why(s)).toEqual(["the app has acted on this press already"]);
  });
  it("a double click on what is no control: it may be what opens it", async () => {
    const OPENS = "a double click may open it";
    for (const [html, detail, no] of [[`<ul><li id="b">notes.txt</li></ul>`, 2, OPENS], [`<ul><li id="b">notes.txt</li></ul>`, 1, null], [`<ul><li><button id="b">Save</button></li></ul>`, 2, null], [`<div id="b" role="button">Save</div>`, 2, null], [`<label id="b">Save</label>`, 2, null], [`<div><div id="b">Plans</div></div>`, 2, OPENS], [`<div><div id="b">Plans</div></div>`, 1, null]] as const) {
      const { s, n } = button({ html });
      await presses(s, "#b", [100], n);
      await s.clock.advance(140);
      $("#b").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 50, detail }));
      expect(why(s), html).toEqual([no]);
      s.rt.destroy();
    }
  });
  it("it is a key of a keyboard on the page: the same letter or digit twice, however the text is drawn", async () => {
    const KEY = "it is a key";
    const keys = (all: string) => [...all].map((k) => `<i><button${k === "l" ? " id=b" : ""}>${k}</button></i>`).join("");
    for (const [html, no] of [
      [`<div><canvas></canvas><div>${keys("jkl")}</div></div>`, KEY],
      [`<div><button>1</button><button>2</button><button>3</button><p><button id="b">00</button></p></div>`, KEY],
      [`<div>${keys("kl")}</div>`, null],
      [`<div>${keys("xlxx")}</div>`, null], // (three rows with a cross)
      [`<div>${"<p>Tea <button>Add</button></p>".repeat(5)}<nav>${keys("123")}</nav><button id="b">Save</button></div>`, null], // (a list and its pages)
      [`<div>${keys("123456")}<button>Clear</button><button id="b">⌫</button></div>`, KEY],
      [`<div>${["qwert", "asdf"].map((r) => `<div>${[...r].map((k) => `<div${k === "s" ? " id=b" : ""}><span>${k}</span></div>`).join("")}</div>`).join("")}</div>`, KEY],
      [`<ul>${"<li>Tea <button>+</button></li>".repeat(4)}<li>Tea <button id="b">+</button></li></ul>`, null],
      [`<div>${[..."123456789"].map((k) => `<input type="button" value="${k}"${k === "7" ? " id=b" : ""}>`).join("")}</div>`, KEY],
    ] as const) {
      const { s } = button({ html });
      await presses(s, "#b", [100, 150], () => 0);
      expect(why(s), html).toEqual([no]);
      s.rt.destroy();
    }
  });
  it("a keyboard whose keys are web components (an inner <button> in an open shadow root: Shoelace, Material Web, Ionic)", async () => {
    if (!customElements.get("sl-button"))
      customElements.define("sl-button", class extends HTMLElement {
        connectedCallback() {
          this.shadowRoot ?? (this.attachShadow({ mode: "open" }).innerHTML = "<button><slot></slot></button>");
        }
      });
    for (const [words, no] of [["123456789", "it is a key"], [["Tea", "Milk", "Rice"], null]] as const) {
      const s = page(`<div id="pad">${[...words].map((k) => `<sl-button>${k}</sl-button>`).join("")}</div>`);
      let n = 0;
      on("#pad", "click", () => void (n++, s.fetch("/api/x", { method: "PUT", body: "{}" })));
      const inner = $("sl-button").shadowRoot!.querySelector("button")!;
      for (const g of [100, 150]) await s.clock.advance(g), at(inner);
      expect([words[0], why(s), n]).toEqual([words[0], [no], no ? 2 : 1]);
      s.rt.destroy();
    }
  });
  it("one of its writes failed", async () => {
    const s = page(`<button id="b">Order</button>`);
    s.server.on("POST", "/api/track", { status: 200, latency: 20 });
    s.server.on("POST", "/api/order", { status: 500, latency: 60 });
    let n = 0;
    on("#b", "click", () => void (n++, s.fetch("/api/track", { method: "POST", body: "{}" }), s.fetch("/api/order", { method: "POST", body: "{}" })));
    expect(await presses(s, "#b", [100, 140], () => n)).toEqual([true, true]);
    expect(why(s)).toEqual(["the first press failed"]);
  });
  it("something else was touched in between, and no click came of it", async () => {
    // (a stepper that works at the touch and prevents the click)
    const s = page(`<div><button id="b">Save</button><button id="c">+</button></div>`);
    let n = 0;
    on("#b", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" })));
    const touch = (el: string, x: number) => {
      const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: 50 };
      for (const type of ["pointerdown", "pointerup"]) $(el).dispatchEvent(Object.assign(new MouseEvent(type, o), { pointerType: "touch" }));
    };
    await presses(s, "#b", [100], () => n);
    await s.clock.advance(60);
    touch("#c", 90);
    expect(await presses(s, "#b", [80], () => n)).toEqual([true]);
    expect(why(s)).toEqual([]);
    // (the same button, touched and let go)
    touch("#b", 50);
    expect(await presses(s, "#b", [150], () => n)).toEqual([false]);
  });

});

// (a double click is asked about whatever the page shows by then: nobody has read it)
describe("whatever the page shows since: less than 0.3 s later it is asked about; any later press is heard and nothing is asked, unless nothing has changed", () => {
  const rows = ["Tea", "Milk"].map((x) => `<li>${x} <button class="b">Done</button></li>`).join("");
  const LATER: [string, string, () => void][] = [
    ["nothing", `<p>text</p><button class="b">Save</button>`, () => undefined],
    ["the button asks something", `<button class="b">Delete</button>`, () => ($(".b").textContent = "Sure?")],
    ["the button says that it is busy", `<button class="b">Save</button>`, () => ($(".b").textContent = "Saving…")],
    ["the next post stands beside it", `<p>A cat on the sofa</p><button class="b">Approve</button>`, () => ($("p").textContent = "Who wants my bicycle")],
    ["the next row stands there", `<ul>${rows}</ul>`, () => $("li").remove()],
    ["all of it is drawn anew", `<button class="b">Save</button>`, () => ($("main").innerHTML = `<button class="b">Save</button>`)],
  ];
  it.each(LATER)("%s", async (_name, html, after) => {
    for (const [gap, heard, asked] of [[140, 1, [null]], [299, 1, [null]], /nothing|anew/.test(_name) ? [300, 1, [null]] : [300, 2, []], [1500, 2, []]] as const) {
      const s = page(`<main>${html}</main>`);
      let n = 0;
      on("main", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" }), after()));
      await presses(s, ".b", [100, gap], () => n);
      expect([gap, n, why(s)]).toEqual([gap, heard, asked]);
      s.rt.destroy();
    }
  });
  it("a button that goes down 0.1 s later and is held: a menu, a selection", async () => {
    for (const [ms, heard, asked] of [[450, 2, []], [120, 1, [null]]] as const) {
      const { s, n } = button();
      await presses(s, "#b", [100], n);
      await s.clock.advance(100);
      const o = { bubbles: true, cancelable: true, clientX: 50, clientY: 50 };
      $("#b").dispatchEvent(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "touch" }));
      await s.clock.advance(ms);
      $("#b").dispatchEvent(new MouseEvent("click", { ...o, detail: 1 }));
      expect([ms, n(), why(s)]).toEqual([ms, heard, asked]);
      s.rt.destroy();
    }
  });
});

describe("pressed again because nothing seems to happen: 0.3 to 2.5 s later, while the first one is not answered", () => {
  /** A press, and another one `gap` ms later: how many the app heard, and what was asked. */
  async function again(gap: number, o: Parameters<typeof button>[0] & { latency?: number; reply?: object; between?: (s: Page) => void } = {}) {
    const { s, n } = button(o);
    for (const m of ["GET", "POST"]) s.server.on(m, "/api/x", { body: { ok: true }, latency: o.latency ?? 4000, ...o.reply });
    await presses(s, "#b", [100], n);
    await s.clock.advance(gap / 2);
    o.between?.(s);
    await presses(s, "#b", [gap - gap / 2], n);
    const out = [n(), why(s)];
    s.rt.destroy();
    return out;
  }
  const ASKED = [1, [null]];
  const HEARD = [2, []];

  it("it is asked about, and can be skipped", async () => {
    for (const gap of [300, 700, 1500, 2499]) expect([gap, await again(gap)]).toEqual([gap, ASKED]);
    for (const gap of [2500, 4000]) expect([gap, await again(gap, { latency: 9000 })]).toEqual([gap, HEARD]);
  });
  it("the model is told how long ago the first one was, and that it is still on its way", async () => {
    const { s, n } = button();
    s.server.on("POST", "/api/x", { body: {}, latency: 4000 });
    await presses(s, "#b", [100, 1200], n);
    expect(s.d.asked[0].x["k.gap"]).toBeCloseTo(Math.log1p(1200), 1);
    expect(s.d.asked[0].x["k.flying"]).toBe(1);
  });
  it("not when the first one is answered, or failed", async () => {
    expect(await again(900, { latency: 400 })).toEqual(HEARD);
    expect(await again(900, { latency: 400, reply: { status: 500, body: {} } })).toEqual(HEARD);
    expect(await again(900, { latency: 400, reply: { error: "network" } })).toEqual(HEARD);
  });
  it("but while the app still reads what it saved", async () => {
    const s = page(`<main><button id="b">Save</button><p>text</p></main>`);
    s.server.on("POST", "/api/x", { body: {}, latency: 200 });
    s.server.on("GET", "/api/list", { body: [], latency: 3000 });
    let n = 0;
    on("#b", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" }).then(() => s.fetch("/api/list"))));
    await presses(s, "#b", [100, 900], () => n);
    expect([n, why(s)]).toEqual(ASKED);
  });
  it("not when the first one only read something: it does nothing twice", async () => {
    expect(await again(900, { method: "GET" })).toEqual(HEARD);
  });
  it.each<[string, () => void]>([
    ["a text elsewhere on the page", () => ($("p").textContent = "Who wants my bicycle")],
    ["a message comes", () => $("main").insertAdjacentHTML("beforeend", `<div role="alert">Sorry</div>`)],
    ["a question comes", () => $("main").insertAdjacentHTML("beforeend", `<div role="dialog">Sure? <button>Yes</button></div>`)],
    ["the button says something else", () => ($("#b").textContent = "Saving…")],
    ["the button looks different", () => ($("#b").className = "on")],
    ["a part of the page opens", () => ($("p").hidden = true)],
    ["by its style", () => ($("p").style.color = "green")],
    ["it is marked as busy", () => $("main").setAttribute("aria-busy", "true")],
    ["a bar goes on", () => $("main").insertAdjacentHTML("beforeend", `<progress max="9" value="1"></progress>`)],
  ])("not when the visitor saw something change: %s", async (_name, f) => {
    // at once, as the app draws it, and later
    expect(await again(900, { after: f })).toEqual(HEARD);
    expect(await again(900, { between: f })).toEqual(HEARD);
  });
  it("not when the app emptied the field that was filled in: it has taken it", async () => {
    for (const after of [true, false]) {
      const { s, n } = button({ html: `<main><input id="t"><button id="b">Post</button></main>`, after: () => void (after && (($("#t") as HTMLInputElement).value = "")) });
      s.server.on("POST", "/api/x", { body: {}, latency: 4000 });
      ($("#t") as HTMLInputElement).value = "Hello";
      $("#t").dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      await presses(s, "#b", [600, 900], n);
      expect([after, n(), why(s)]).toEqual([after, ...(after ? HEARD : ASKED)]);
      s.rt.destroy();
    }
  });
  it("not where nobody can tell: a canvas, or a component with a shadow root of its own", async () => {
    expect(await again(900, { html: `<main><button id="b">Fire</button><canvas></canvas></main>` })).toEqual(HEARD);
    const { s, n } = button({ html: `<main><button id="b">Save</button><x-count></x-count></main>` });
    s.server.on("POST", "/api/x", { body: {}, latency: 4000 });
    $("x-count").attachShadow({ mode: "open" }).innerHTML = "<b>0</b>";
    await presses(s, "#b", [100, 900], n);
    expect([n(), why(s)]).toEqual(HEARD);
  });
  it("what the page did before the first press is no answer to it", async () => {
    const { s, n } = button();
    s.server.on("POST", "/api/x", { body: {}, latency: 4000 });
    $("p").textContent = "other";
    await presses(s, "#b", [100, 900], n);
    expect(why(s)).toEqual([null]);
  });
  it.each(["+", "+1", "−", "7", "Next", "Undo", "Weiter"])("not on a button that counts, goes on or takes back: %s", async (label) => {
    expect(await again(900, { html: `<main><button id="b">${label}</button><p>text</p></main>` })).toEqual(HEARD);
  });
  it.each(["Scan", "Re-run", "I'll bring it", "Done", "Add", "Add order", "Accept"])("not on a button that says neither that it is done once nor what it sends: %s", async (label) => {
    expect(await again(900, { html: `<main><button id="b">${label}</button><p>text</p></main>` })).toEqual(HEARD);
    // (a double click is asked about on any of them)
    expect(await again(140, { html: `<main><button id="b">${label}</button><p>text</p></main>` })).toEqual(ASKED);
  });
  it.each([
    ["Place order", `<button id="b">Place order</button>`, ASKED],
    ["the button that sends a form, whatever it says", `<form><input><button id="b">Go</button></form>`, ASKED],
    ["but not one that sends one more each time", `<form><input><button id="b">+1</button></form>`, HEARD],
  ])("%s", async (_name, html, was) => {
    on("main", "submit", (e) => e.preventDefault());
    expect(await again(900, { html: `<main>${html}<p>text</p></main>` })).toEqual(was);
  });
  it("the model is told that it came late, and nothing of the kind of a quick one", async () => {
    for (const [gap, slow] of [[140, undefined], [900, 1]] as const) {
      const { s, n } = button();
      s.server.on("POST", "/api/x", { body: {}, latency: 4000 });
      await presses(s, "#b", [100, gap], n);
      expect([gap, s.d.asked[0].x["k.slow"]]).toEqual([gap, slow]);
      s.rt.destroy();
    }
  });
  it("not on what is on or off", async () => {
    for (const html of [`<input type="checkbox" id="b">`, `<button id="b" role="switch" aria-checked="false">Wifi</button>`]) expect(await again(900, { html: `<main>${html}<p>text</p></main>` })).toEqual(HEARD);
  });
  it("not after something else the visitor did, nor on another button", async () => {
    expect(await again(900, { html: `<main><button id="b">Save</button><button id="c">Other</button><p>text</p></main>`, between: () => void at("#c") })).toEqual(HEARD);
  });
  it("once: whoever presses once more is heard, however soon it is answered", async () => {
    const { s, n } = button();
    s.server.on("POST", "/api/x", { body: {}, latency: 9000 });
    expect(await presses(s, "#b", [100, 800, 800, 800], n)).toEqual([true, false, true, true]);
    expect(why(s)).toEqual([null, "the visitor pressed again after an ignored press"]);
  });
  it("in observe mode it is seen, and changes nothing", async () => {
    const { s, n } = button({ mode: "observe" });
    s.server.on("POST", "/api/x", { body: {}, latency: 4000 });
    expect(await presses(s, "#b", [100, 900], n)).toEqual([true, true]);
  });
  it("nobody knows what the page showed (too much changed, or looking takes too long): it is heard", async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => `<li>${i}</li>`).join("");
    expect(await again(900, { after: () => ($("p").innerHTML = rows) })).toEqual(HEARD);
    // a page without MutationObserver
    expect(await again(900, { extraGlobal: { MutationObserver: undefined } })).toEqual(HEARD);
  });
});

describe("pressing again always works", () => {
  const MEANT = "the visitor pressed again after an ignored press";
  it("0.3 s after a skip it is heard without a question, and that control is left alone from then on", async () => {
    // (pressed again soon, or after a while)
    for (const again of [300, 900, 3100]) {
      const { s, n } = button();
      expect(await presses(s, "#b", [100, 140, again, 140, 3200, 140], n)).toEqual([true, false, true, true, true, true]);
      expect(why(s)).toEqual([null, MEANT, MEANT]);
      s.rt.destroy();
    }
  });
  it("also after a turn of the wheel or a way back in between", async () => {
    for (const [type, gaps] of [["wheel", [100, 140, 900]], ["popstate", [100, 200, 150]]] as const) {
      const { s, n } = button();
      await presses(s, "#b", gaps.slice(0, 2), n);
      await s.clock.advance(gaps[2]);
      window.dispatchEvent(new Event(type));
      expect([type, await presses(s, "#b", [100, 200], n)]).toEqual([type, [true, true]]);
      s.rt.destroy();
    }
  });
  it("two in a row are skipped at most", async () => {
    const { s, n } = button();
    expect(await presses(s, "#b", [100, 140, 140, 140, 140], n)).toEqual([true, false, false, true, true]);
    expect(why(s)).toEqual([null, null, MEANT]);
  });
  it("whatever its row says by then, on a page that is drawn anew at each press", async () => {
    const ROWS: ((k: number) => string)[] = [() => "Tea", (k) => `Apples ${k}`, (k) => `Piece ${"abcdefghijklmnopqrst"[k]} of ${k % 3 ? "wood" : "stone"}`];
    for (const says of ROWS) {
      let n = 0;
      const row = () => `<li>${says(n)} <button class="b">Take</button></li>`;
      const s = page(`<ul id="u">${row()}</ul>`);
      on("#u", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" }), ($("#u").innerHTML = row())));
      // (the first one, two that are skipped, and then every one)
      await presses(s, ".b", [100, ...Array.from({ length: 13 }, () => 200)], () => n);
      expect([says(1), n]).toEqual([says(1), 12]);
      s.rt.destroy();
    }
  });
  it("also after fifty controls of other names", async () => {
    for (const others of [10, 60]) {
      const s = page(`<main><button id="b">Add a guest</button><ul>${Array.from({ length: others }, (_, i) => `<li><button class="x" aria-label="Call ${String.fromCharCode(97 + (i % 26)).repeat(3 + i)}">Call</button></li>`).join("")}</ul></main>`);
      let n = 0;
      on("#b", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" })));
      expect(await presses(s, "#b", [100, 200, 900], () => n)).toEqual([true, false, true]);
      let x = 200;
      for (const b of document.querySelectorAll(".x")) await s.clock.advance(1000), at(b, (x += 100), 400);
      expect([others, await presses(s, "#b", [1000, 200], () => n)]).toEqual([others, [true, true]]);
      s.rt.destroy();
    }
  });
  it("another control is asked about all the same, one of the same name is not", async () => {
    const s = page(`<ul><li>Tea <button id="b">Add</button> <button id="a">Add</button></li><li>Milk <button id="c">Remove</button></li></ul>`);
    let n = 0;
    for (const b of ["#a", "#b", "#c"]) on(b, "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" })));
    await presses(s, "#b", [100, 140, 600], () => n);
    expect(await presses(s, "#c", [100, 140], () => n, 200)).toEqual([true, false]);
    expect(await presses(s, "#a", [100, 140], () => n, 400)).toEqual([true, true]);
  });
  it("whatever it says by then: a switch of two names", async () => {
    let on1 = false;
    const { s, n } = button({ html: `<p><button id="b">Follow</button></p>`, after: () => ($("#b").textContent = (on1 = !on1) ? "Unfollow" : "Follow") });
    expect(await presses(s, "#b", [100, 140, 600, 140, 140, 140, 3500, 140], n)).toEqual([true, false, true, true, true, true, true, true]);
  });
});

describe("the same control, or what stands in its place", () => {
  const LIST = (names: string[]) => names.map((x) => `<li>${x} <button class="d">Delete</button></li>`).join("");
  /** A list whose rows go at once; `keep`: the rows that stay are the same nodes. */
  const list = (names: string[], keep: boolean) => {
    const s = page(`<ul id="u">${LIST(names)}</ul>`);
    const gone: string[] = [];
    const drop = (li: Element) => {
      const name = li.firstChild!.textContent!.trim();
      gone.push(name);
      void s.fetch("/api/x", { method: "DELETE" });
      if (keep) li.remove();
      else $("#u").innerHTML = LIST((names = names.filter((x) => x !== name)));
    };
    on("#u", "click", (e) => drop((e.target as Element).closest("li")!));
    return { s, gone };
  };
  it("a dialog that reads first, and then stands under the pointer with a button that says the same", async () => {
    for (const left of [true, false]) {
      const s = page(`<div id="r"><button class="d">Delete</button></div>`);
      const did: string[] = [];
      on(".d", "click", () => {
        did.push("ask");
        void s.fetch("/api/x", { method: "GET" });
        const yes = document.createElement("button");
        (yes.className = "d"), (yes.textContent = "Delete");
        yes.addEventListener("click", () => did.push("deleted"));
        if (left) $("#r").replaceChildren(yes);
        else $("#r").prepend(yes);
      });
      await presses(s, ".d", [100, 140], () => did.length);
      expect(did).toEqual(["ask"]);
      expect(s.d.asked.map((a) => a.spec.press2.same)).toEqual(["place"]);
      s.rt.destroy();
    }
  });
  it("a row that moved up under the pointer", async () => {
    for (const keep of [true, false]) {
      const { s, gone } = list(["Item 1", "Item 2", "Item 3"], keep);
      await presses(s, ".d", [100, 140], () => gone.length);
      expect(gone).toEqual(["Item 1"]);
      expect(s.d.asked[0].spec.press2.same).toBe("place");
      expect(s.d.asked[0].x).toMatchObject({ "k.el": 0, "k.row": 1, "k.moved": 0 });
      expect(s.rt.interventions()[0].changed).toBe('Did not pass on a press of button "Delete" 140 ms after the press of button "Delete", whose place it had taken.');
      s.rt.destroy();
    }
  });
  it("a row that the page took back data for: one node, another row's words", async () => {
    const s = page(`<ul id="u">${LIST(["Tea", "Milk"])}</ul>`);
    let n = 0;
    on("#u", "click", () => {
      n++;
      void s.fetch("/api/x", { method: "DELETE" });
      $("li").firstChild!.textContent = "Milk ";
      $("#u").lastElementChild!.remove();
    });
    await presses(s, ".d", [100, 140], () => n);
    expect(n).toBe(1);
    expect(s.d.asked[0].x).toMatchObject({ "k.el": 1, "k.row": 1 });
  });
  it("not the row above or below it, when the pointer has moved", async () => {
    const { s, gone } = list(["Tea", "Milk", "Rice"], true);
    await s.clock.advance(100);
    at(".d", 50, 50);
    await s.clock.advance(140);
    at(".d", 50, 70);
    expect(gone).toEqual(["Tea", "Milk"]);
    expect(why(s)).toEqual([]);
  });
  it("not when the page was scrolled in between", async () => {
    const { s, gone } = list(["Tea", "Milk", "Rice"], true);
    await presses(s, ".d", [100], () => gone.length);
    s.g.scrollY = 80;
    await presses(s, ".d", [140], () => gone.length);
    expect(gone).toEqual(["Tea", "Milk"]);
    expect(why(s)).toEqual([]);
  });
  it("not the button beside it: minus and plus, a few pixels apart", async () => {
    const s = page(`<div><button id="b">−</button><button id="c">+</button></div>`);
    const box = (id: string, left: number) => ($(id).getBoundingClientRect = () => ({ left, right: left + 10, top: 40, bottom: 60 }) as DOMRect);
    box("#b", 40);
    box("#c", 50);
    let n = 0;
    for (const b of ["#b", "#c"]) on(b, "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" })));
    await s.clock.advance(100);
    at("#b", 46);
    await s.clock.advance(140);
    at("#c", 54);
    expect(n).toBe(2);
    expect(why(s)).toEqual([]);
    // the minus went away, and the plus took its place
    await s.clock.advance(100);
    at("#b", 46);
    await s.clock.advance(140);
    box("#b", 400);
    box("#c", 40);
    at("#c", 46);
    expect(n).toBe(3);
    expect(s.d.asked[0].spec.press2.same).toBe("place");
  });
  it("one that is drawn anew: only where the pointer still is, not the one beside it", async () => {
    const html = `<button class="b">Add</button><button class="b">Add</button>`;
    for (const [sel, x, right] of [[".b", 50, ["place"]], [".b", 60, ["place"]], [".b", 80, []], [".b + .b", 90, []]] as const) {
      const s = page(`<main id="u">${html}</main>`);
      let n = 0;
      on("#u", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" }), ($("#u").innerHTML = html)));
      await presses(s, ".b", [100], () => n);
      await presses(s, sel, [140], () => n, x);
      expect([sel, x, s.d.asked.map((a) => a.spec.press2.same), n]).toEqual([sel, x, right, right.length ? 1 : 2]);
      s.rt.destroy();
    }
  });
  it("a drawing, a map or a card is as many things as it has places; a button is one", async () => {
    const svg = (tag: string) => `<div id="b"><${tag}><circle id="p"></circle><circle id="q"></circle></${tag}></div>`;
    for (const [html, one, two, x, asked] of [
      [svg("svg"), "#p", "#q", 350, []],
      [svg("svg"), "#p", "#p", 55, [null]],
      [`<a id="b" href="#x"><i id="p">heart</i><i id="q">basket</i></a>`, "#p", "#q", 150, []],
      [`<a id="b" href="#x"><i id="p">heart</i><i id="q">basket</i></a>`, "#p", "#p", 150, [null]],
      [`<button id="b"><i id="p">Save</i><i id="q">now</i></button>`, "#p", "#q", 100, [null]],
    ] as const) {
      const { s, n } = button({ html });
      on("#b", "click", (e) => e.preventDefault());
      await presses(s, one, [100], n);
      await s.clock.advance(140);
      // (without the button going down there, which says it too)
      $(two).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: 50, detail: 1 }));
      expect(why(s), `${html} ${two}`).toEqual(asked);
      s.rt.destroy();
    }
  });
});

describe("what the model is told (k.)", () => {
  const last = (s: Page) => s.d.asked.at(-1)!.x;
  it("a stepper: how it is pressed, and that both writes went through", async () => {
    const s = page(`<div><button id="b">−</button><i id="n">1</i><button id="c">+</button></div>`);
    s.d.want = () => false;
    let n = 1;
    on("#c", "click", () => void (($("#n").textContent = String(++n)), s.fetch("/api/x", { method: "POST", body: JSON.stringify({ delta: 1 }) })));
    await presses(s, "#c", [100, 200, 200, 200], () => n);
    expect(n).toBe(5);
    expect(last(s)).toMatchObject({ "k.plus": 1, "k.minus": 0, "k.mute": 1, "k.num": 0, "k.text": 0, "k.by": 1, "k.nth": 4, "k.run": 3, "k.kept": 1, "k.mid": Math.log1p(200) });
    // answered by now: the repeats before are known to have been kept
    await presses(s, "#c", [2000, 200], () => n);
    expect(last(s)["k.kept"]).toBe(3);
  });
  it("what the control itself says now, not what stands beside it", async () => {
    for (const [from, to, want] of [
      ["Save", "Save", { "k.text": 0, "k.num": 0, "k.busy": 0 }],
      ["Save", "Saving…", { "k.text": 1, "k.num": 0, "k.busy": 1 }],
      ["Follow", "Following", { "k.text": 1, "k.num": 0, "k.busy": 0 }],
      ["Like 12", "Liked 13", { "k.text": 1, "k.num": 1, "k.busy": 0 }],
      ["count is 1", "count is 2", { "k.text": 1, "k.num": 1, "k.busy": 0 }],
    ] as const) {
      const { s, n } = button({ html: `<p><b>1</b> <button id="b">${from}</button></p>`, after: () => (($("b").textContent = "2"), ($("#b").textContent = to)) });
      expect(await presses(s, "#b", [100, 200], n), to).toEqual([true, false]);
      expect(last(s), to).toMatchObject(want);
      s.rt.destroy();
    }
  });
  it("its state, its look, and that a part of the page is busy", async () => {
    const set = (k: string, v: string) => () => $("#b").setAttribute(k, v);
    const CASES: [string, (() => void) | undefined, object][] = [
      [`<input type="checkbox" id="b">`, undefined, { "k.on": 1, "k.check": 1 }],
      [`<input type="radio" id="b">`, undefined, { "k.on": 1, "k.pick": 1 }],
      [`<div role="checkbox" id="b" aria-checked="false"></div>`, set("aria-checked", "true"), { "k.on": 1, "k.check": 1 }],
      [`<button id="b" aria-pressed="false">Like</button>`, set("aria-pressed", "true"), { "k.on": 1, "k.button": 1, "k.check": 0 }],
      [`<button id="b">Like</button>`, set("class", "on"), { "k.on": 0, "k.look": 1 }],
      [`<button id="b">Save</button>`, () => $("p").setAttribute("aria-busy", "true"), { "k.on": 0, "k.look": 0, "k.busy": 1 }],
      [`<button id="b">Save</button>`, undefined, { "k.on": 0, "k.look": 0, "k.busy": 0 }],
    ];
    for (const [html, after, want] of CASES) {
      const { s, n } = button({ html: `<p>${html}</p>`, after });
      await presses(s, "#b", [100, 190], n);
      expect(last(s), html).toMatchObject(want);
      s.rt.destroy();
    }
  });
  it("whether it is answered, and how long ago", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100, 200], n);
    expect(last(s)).toMatchObject({ "k.flying": 1, "k.failed": 0 });
    expect(last(s)["k.done"]).toBeUndefined();
    expect(last(s)["k.saved"]).toBeUndefined();
    s.server.on("POST", "/api/x", { body: {}, latency: 50 });
    await presses(s, "#b", [3100, 250], n);
    expect(last(s)).toMatchObject({ "k.flying": 0, "k.saved": 1 });
    expect(last(s)["k.done"]).toBeCloseTo(Math.log1p(200), 1);
  });
  it("one of two requests failed", async () => {
    const s = page(`<button id="b">Save</button>`);
    s.server.on("POST", "/api/x", { body: {}, latency: 50 });
    s.server.on("POST", "/api/y", { status: 500, latency: 20 });
    let n = 0;
    on("#b", "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" }), s.fetch("/api/y", { method: "POST", body: "{}" })));
    await presses(s, "#b", [100, 200], () => n);
    expect(last(s)).toMatchObject({ "k.sent": 2, "k.writes": 2, "k.failed": 1, "k.saved": 1 });
  });
  it("nothing is said that is not known: no pointer", async () => {
    const { s, n } = button();
    await s.clock.advance(100);
    const press = () => $("#b").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    press();
    await s.clock.advance(140);
    press();
    expect(n()).toBe(1);
    const x = last(s);
    for (const k of ["moved", "touch", "clicks"]) expect(x[`k.${k}`], k).toBeUndefined();
    expect(x["k.key"]).toBe(1);
  });
  it("whether this one keeps the pace of the ones before", async () => {
    const { s, n } = button();
    s.d.want = () => false;
    await presses(s, "#b", [100, 120], n);
    expect(last(s)["k.beat"]).toBeUndefined();
    await presses(s, "#b", [120], n);
    expect(last(s)["k.beat"]).toBe(0);
    await presses(s, "#b", [240], n);
    expect(last(s)["k.beat"]).toBeCloseTo(Math.log(2));
    // (the next one starts anew)
    await presses(s, "#b", [4000, 200], n);
    expect(last(s)["k.beat"]).toBeUndefined();
  });
  it("whether this visitor presses other controls twice: who counts on one does not, and what was skipped counts", async () => {
    const s = page(`<button id="a">Save</button><button id="b">Send</button><button id="c">+</button>`);
    let n = 0;
    for (const x of ["#a", "#b", "#c"]) on(x, "click", () => void (n++, s.fetch("/api/x", { method: "POST", body: "{}" })));
    s.d.want = () => false;
    await presses(s, "#c", [100, 200, 200], () => n);
    await presses(s, "#a", [4000, 150], () => n);
    // (three quick ones of "+" are counted, not pressed twice)
    expect(last(s)["k.twice"]).toBe(0);
    s.d.want = () => true;
    await presses(s, "#b", [4000, 150], () => n);
    // one of the five of other controls, and three to begin with
    expect(last(s)["k.twice"]).toBeCloseTo(1 / 8);
    await presses(s, "#c", [4000, 150], () => n);
    // (heard: two of "Save" and one of "Send")
    expect(last(s)["k.twice"]).toBeCloseTo(2 / 6);
    // its own do not count, nor does one that comes later than a double click
    s.d.want = () => false;
    await presses(s, "#c", [4000, 400], () => n);
    await presses(s, "#a", [4000, 150], () => n);
    expect(last(s)["k.twice"]).toBeCloseTo(2 / 10);
  });
  it("words in some languages: a step, an undo", async () => {
    for (const [label, step, undo] of [["Next page", 1, 0], ["Load more", 1, 0], ["Weiter", 1, 0], ["下一页", 1, 0], ["Undo", 0, 1], ["Annuler", 0, 1], ["Nextcloud", 0, 0], ["Order", 0, 0]] as const) {
      const { s, n } = button({ html: `<button id="b">${label}</button>` });
      await presses(s, "#b", [100, 140], n);
      expect([last(s)["k.step"], last(s)["k.undo"]], label).toEqual([step, undo]);
      s.rt.destroy();
    }
  });
  it("words in some languages: what is done once, and what is pressed again and again", async () => {
    for (const [label, once, count] of [["Place order", 1, 0], ["Send", 1, 0], ["Log in", 1, 0], ["Jetzt bezahlen", 1, 0], ["Réserver", 1, 0], ["提交订单", 1, 0], ["Оплатить", 1, 0], ["Add to cart", 0, 1], ["Vote 12", 0, 1], ["Hinzufügen", 0, 1], ["▲", 0, 1], ["増やす", 0, 1], ["Playlist", 0, 0], ["Bookmarks", 0, 0], ["Address", 0, 0]] as const) {
      const { s, n } = button({ html: `<button id="b">${label}</button>` });
      await presses(s, "#b", [100, 140], n);
      expect([last(s)["k.once"], last(s)["k.count"]], label).toEqual([once, count]);
      s.rt.destroy();
    }
  });
  it("a number that goes as the button says that it works is no count", async () => {
    const { s, n } = button({ html: `<button id="b">Pay $9</button>`, after: () => ($("#b").textContent = "Paying") });
    await presses(s, "#b", [100, 200], n);
    expect(last(s)).toMatchObject({ "k.text": 1, "k.num": 0 });
  });
  it("no name, address or text of the page: only numbers", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100, 140], n);
    for (const v of Object.values(last(s))) expect(typeof v).toBe("number");
  });
});

describe("the sense itself", () => {
  const second = (s: Page) => (s.rt as unknown as { second: Second | null }).second;
  it("a switch flicked on, off and on again: asked for less than 0.2 s only", async () => {
    for (const [gap, asked] of [[140, 1], [190, 1], [210, 0], [280, 0]]) {
      const { s, n } = button({ html: `<button id="b" role="switch" aria-checked="false">Dark</button>` });
      await presses(s, "#b", [100, gap], n);
      expect([gap, s.rt.decisions().filter((d) => d.trigger === "press").length]).toEqual([gap, asked]);
      s.rt.destroy();
    }
  });
  it("a fault in it switches it off, and every press is heard", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100], n);
    let tried = 0;
    (second(s) as unknown as { where: () => never }).where = () => {
      tried++;
      throw new Error("x");
    };
    expect(await presses(s, "#b", [140, 140, 140], n)).toEqual([true, true, true]);
    expect(tried).toBe(1);
    expect(why(s)).toEqual([]);
  });
  it("also a fault while it only listens: the page never sees an error of it", async () => {
    const { s, n } = button();
    const seen: unknown[] = [];
    on(window, "error", (e) => void (seen.push(e), e.preventDefault()));
    await presses(s, "#b", [100], n);
    let tried = 0;
    Object.assign(second(s) as unknown as object, {
      other: () => {
        tried++;
        throw new Error("x");
      },
    });
    window.dispatchEvent(new Event("wheel"));
    expect([tried, seen]).toEqual([1, []]);
    s.rt.destroy();
    // (an event on the window itself is none)
    const t = button();
    await presses(t.s, "#b", [100], t.n);
    window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 400 }));
    expect(await presses(t.s, "#b", [100, 100], t.n)).toEqual([true, false]);
  });
  it("a destroyed runtime leaves nothing behind", async () => {
    const heard: string[] = [];
    const count = (how: "addEventListener" | "removeEventListener") => (t: string, ...a: unknown[]) => {
      heard.push(`${how === "addEventListener" ? "+" : "-"}${t}`);
      (window[how] as (...x: unknown[]) => void)(t, ...a);
    };
    const { s, n } = button({ extraGlobal: { addEventListener: count("addEventListener"), removeEventListener: count("removeEventListener") } });
    await presses(s, "#b", [100], n);
    s.rt.destroy();
    for (const t of ["pointerdown", "pointerup", "pointercancel", "wheel", "keydown", "popstate", "blur"]) expect(heard.filter((x) => x === `-${t}`).length, t).toBe(heard.filter((x) => x === `+${t}`).length);
    expect(await presses(s, "#b", [140], n)).toEqual([true]);
  });
  it("keeps nothing of a press for longer than it is of use", async () => {
    const { s, n } = button();
    await presses(s, "#b", [100], n);
    const x = second(s) as unknown as { last: unknown };
    expect(x.last).not.toBeNull();
    await s.clock.advance(2501);
    expect(x.last).toBeNull();
  });
  it("on by keyboard to the next control: Tab and Enter are two presses", async () => {
    const s = page(`<ul id="u"><li>Tea <button class="b">Delete</button></li><li>Milk <button class="b">Delete</button></li></ul>`);
    const gone: string[] = [];
    on("#u", "click", (e) => {
      const li = (e.target as Element).closest("li")!;
      gone.push(li.firstChild!.textContent!.trim());
      li.remove();
      void s.fetch("/api/x", { method: "DELETE" });
    });
    const press = () => $(".b").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
    await s.clock.advance(100);
    press();
    await s.clock.advance(140);
    $(".b").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    press();
    expect(gone).toEqual(["Tea", "Milk"]);
    expect(why(s)).toEqual([]);
  });
});
