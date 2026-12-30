// @vitest-environment happy-dom
// The measured visual checks' repairs hold for the whole page (docs/runtime/VISUAL.md 3.8, 3.20, 8 step 6, 11.2;
// src/visual/engine.ts and fix.ts), end to end on the injected FakeClock with a small made-up layout: elements with
// `data-y` are 20 px high boxes that move with the scroll position, and the last one in the document is on top.
// A colour fix covers every element measured unreadable with the finding's selector, on the first screen and further
// down after a scroll, and never one that reads fine; it comes off as soon as the background it was made for is gone,
// also where nobody can see the text; what a dialog covered is measured once the dialog is gone; a scroll lock held
// since the page loaded is not removed.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CheckFinding, ModeOrOff } from "../src/types.js";
import { KINDS, Visual } from "../src/visual/engine.js";
import type { FixPlan } from "../src/visual/draft.js";
import { Fixer } from "../src/visual/fix.js";
import type { VisualHost } from "../src/visual/host.js";
import { FakeClock } from "./helpers.js";

const WHITE = "rgb(255, 255, 255)";
const OFF_WHITE = "rgb(249, 250, 251)";
const DARK = "rgb(20, 20, 20)";
/** The dark theme's text colour, left on light cards: 1.19:1 on white. */
const CREAM = "rgb(239, 234, 227)";
/** A background the dark theme's text reads on (4:1) and the fix's grey does not (1:1). */
const GREY = "rgb(115, 115, 115)";
const VIEW = 200;
/** The checks these tests are about; the others read things happy-dom does not have. */
const checks = Object.fromEntries(KINDS.map((k) => [k, k === "text-invisible" || k === "scroll-lock-stuck"]));

type Doc = Document & { elementsFromPoint?: unknown; elementFromPoint?: unknown };
const real = { rect: Element.prototype.getBoundingClientRect, ranges: Range.prototype.getClientRects, height: window.innerHeight, style: window.getComputedStyle };
let scrolled = 0;

const box = (top: number, height: number, width = 300): DOMRect => ({ x: 0, y: top, left: 0, top, width, height, right: width, bottom: top + height, toJSON: () => ({}) }) as DOMRect;

function rectOf(el: Element): DOMRect {
  if (el === document.documentElement) return box(0, VIEW, 1024);
  if (el === document.body) return box(-scrolled, 2000, 1024);
  const at = el.closest("[data-y]") as HTMLElement | null;
  if (!at) return box(-scrolled, 2000);
  return box(Number(at.dataset.y) - (at.closest("[data-fixed]") ? 0 : scrolled), Number(at.dataset.h ?? 20));
}

function stack(x: number, y: number): Element[] {
  const hit = [...document.querySelectorAll("[data-y], [data-y] *")].filter((e) => {
    const r = rectOf(e);
    return !e.hasAttribute("hidden") && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  });
  return [...hit.reverse(), document.body, document.documentElement];
}

const row = (y: number, bg = WHITE, color = CREAM, text = `Lamp ${y}`): string =>
  `<li data-y="${y}" style="background-color: ${bg}"><span class="name" style="color: ${color}; font-size: 16px; background-color: rgba(0, 0, 0, 0)">${text}</span></li>`;
const rows = (n: number): string => `<ul style="background-color: ${WHITE}">${Array.from({ length: n }, (_, i) => row(i * 20)).join("")}</ul>`;
const names = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".name")];
const fixed = (el: Element): boolean => el.hasAttribute("data-genclass-fix");
const paint = (els: Iterable<Element>, bg: string): void => {
  for (const el of els) (el as HTMLElement).style.backgroundColor = bg;
};

function engine(o: { mode?: ModeOrOff; html: string }) {
  document.body.innerHTML = o.html;
  const clock = new FakeClock();
  const mode = { m: o.mode ?? ("guard" as ModeOrOff) };
  const reports: CheckFinding[] = [];
  const audits: string[] = [];
  const host: VisualHost = {
    clock,
    global: window as unknown as Record<string, unknown>,
    seed: "s",
    mode: () => mode.m,
    sampled: () => true,
    active: () => true,
    inflight: () => 0,
    errors: () => 0,
    describe: (el) => `text "${(el.textContent ?? "").trim()}"`,
    route: () => "/",
    report: (f) => void reports.push(f),
    note: () => undefined,
    audit: (a) => void audits.push(a.what),
  };
  const v = new Visual(host, { on: true, fix: true, checks });
  const scroll = async (y: number, target: EventTarget = document): Promise<void> => {
    scrolled = y;
    target.dispatchEvent(new Event("scroll"));
    await clock.advance(4000);
  };
  const unreadable = (): CheckFinding[] => reports.filter((f) => f.kind === "text-invisible");
  return { v, clock, mode, reports, audits, scroll, unreadable };
}

beforeEach(() => {
  scrolled = 0;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return rectOf(this);
  };
  Range.prototype.getClientRects = (() => []) as unknown as typeof real.ranges;
  (document as Doc).elementsFromPoint = stack;
  (document as Doc).elementFromPoint = (x: number, y: number) => stack(x, y)[0];
  Object.defineProperty(window, "innerHeight", { value: VIEW, configurable: true, writable: true });
  // happy-dom answers a pseudo-element's style with the element's own
  window.getComputedStyle = ((el: Element, pseudo?: string) => (pseudo ? { content: "none" } : real.style.call(window, el))) as unknown as typeof real.style;
  document.body.style.backgroundColor = WHITE;
  document.documentElement.style.backgroundColor = WHITE;
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = real.rect;
  Range.prototype.getClientRects = real.ranges;
  delete (document as Doc).elementsFromPoint;
  delete (document as Doc).elementFromPoint;
  window.innerHeight = real.height;
  window.getComputedStyle = real.style;
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  document.documentElement.removeAttribute("style");
});

describe("text-invisible: the fix covers the whole page (VISUAL.md 3.8, 11.2)", () => {
  it("every unreadable element on the first screen gets it, then those further down once they are in view", async () => {
    const { v, clock, reports, audits, scroll, unreadable } = engine({ html: rows(30) });
    await clock.advance(4000);
    expect(unreadable().length).toBe(1);
    expect(unreadable()[0].fix?.applied).toBe(true);
    expect(names().map(fixed)).toEqual(names().map((_, i) => i < 10)); // the 200 px of the first screen
    await scroll(200);
    expect(names().map(fixed)).toEqual(names().map((_, i) => i < 20));
    await scroll(400);
    expect(names().every(fixed)).toBe(true);
    for (const el of names()) expect(getComputedStyle(el).color).not.toBe(CREAM);
    expect(reports.length).toBe(1); // one finding and one fix, however many elements
    expect(audits).toEqual(["apply"]);
    expect(v.summary()?.visual.fixes).toEqual({ applied: 1, undone: 0 });
    await clock.advance(20_000); // the periodic re-measures keep it
    expect(names().every(fixed)).toBe(true);
    v.stop();
    expect(names().some(fixed)).toBe(false);
    for (const el of names()) expect(getComputedStyle(el).color).toBe(CREAM);
  });

  it("elements with the same selector that read fine are never touched, above or below the fold", async () => {
    const html = `<ul style="background-color: ${WHITE}">${row(0)}${row(20, DARK)}${row(40, WHITE, DARK)}${row(300, DARK)}${row(320)}${row(340, WHITE, DARK)}</ul>`;
    const { v, clock, scroll } = engine({ html });
    await clock.advance(4000);
    await scroll(250);
    await clock.advance(10_000);
    expect(names().map(fixed)).toEqual([true, false, false, false, true, false]);
    v.stop();
  });

  it("striped rows: each background gets a colour that reaches 4.5:1 on it", async () => {
    const html = `<ul style="background-color: ${WHITE}">${[0, 20, 40, 60].map((y, i) => row(y, i % 2 ? OFF_WHITE : WHITE)).join("")}</ul>`;
    const { v, clock } = engine({ html });
    await clock.advance(8000);
    expect(names().every(fixed)).toBe(true);
    const colours = names().map((el) => getComputedStyle(el).color);
    expect(colours).not.toContain(CREAM);
    expect(colours[0]).toBe(colours[2]);
    expect(colours[1]).toBe(colours[3]);
    v.stop();
  });

  it("never writes into an editor or a code block, whatever the selector matches", async () => {
    const { v, clock, scroll } = engine({ html: `${rows(3)}<div class="editor">${row(300)}</div><pre>${row(320)}</pre>${row(340)}` });
    // happy-dom does not inherit isContentEditable
    for (const el of document.querySelectorAll(".editor, .editor *")) Object.defineProperty(el, "isContentEditable", { value: true });
    await clock.advance(4000);
    await scroll(250);
    expect(names().map(fixed)).toEqual([true, true, true, false, false, true]);
    v.stop();
  });

  it("text that read fine in the theme the page opened with is looked at again after a switch", async () => {
    const { v, clock, scroll } = engine({ html: rows(30).replaceAll(WHITE, DARK) });
    await clock.advance(4000);
    scrolled = 300;
    paint(document.querySelectorAll("ul, li"), WHITE);
    document.body.className = "light";
    await clock.advance(40_000);
    expect(names().map(fixed)).toEqual(names().map((_, i) => i >= 15 && i < 25));
    await scroll(0);
    expect(names().slice(0, 10).every(fixed)).toBe(true);
    v.stop();
  });

  it("a list that scrolls inside its own container counts as a scroll", async () => {
    const { v, clock, scroll } = engine({ html: `<div class="pane">${rows(20)}</div>` });
    await clock.advance(4000);
    expect(names().filter(fixed).length).toBe(10);
    await scroll(200, document.querySelector(".pane")!); // scroll events on elements do not bubble
    expect(names().every(fixed)).toBe(true);
    v.stop();
  });

  it("rows added later join the fix", async () => {
    const { v, clock, unreadable } = engine({ html: rows(4) });
    await clock.advance(4000);
    document.querySelector("ul")!.insertAdjacentHTML("beforeend", row(80) + row(100));
    await clock.advance(4000);
    expect(names().map(fixed)).toEqual([true, true, true, true, true, true]);
    expect(unreadable().length).toBe(1);
    v.stop();
  });

  it("observe reports and writes nothing, also after a scroll", async () => {
    const { v, clock, scroll, unreadable } = engine({ mode: "observe", html: rows(30) });
    await clock.advance(4000);
    expect(unreadable().length).toBe(1);
    const passes = v.summary()!.visual.passes;
    await scroll(200);
    expect(v.summary()!.visual.passes).toBe(passes); // nothing repaired, so nothing more to look for
    expect(document.querySelectorAll("[data-genclass-fix]").length).toBe(0);
    v.stop();
  });

  it("the developer's undo and a mode change take it off every element", async () => {
    const a = engine({ html: rows(30) });
    await a.clock.advance(4000);
    await a.scroll(200);
    expect(names().filter(fixed).length).toBe(20);
    expect(a.unreadable()[0].fix!.undo()).toBe(true);
    expect(names().some(fixed)).toBe(false);
    await a.scroll(400); // and the kind stays off
    expect(names().some(fixed)).toBe(false);
    a.v.stop();

    scrolled = 0;
    const b = engine({ html: rows(8) });
    await b.clock.advance(4000);
    expect(names().every(fixed)).toBe(true);
    b.mode.m = "observe";
    b.v.gateFixes();
    expect(names().some(fixed)).toBe(false);
    expect(b.unreadable()[0].fix?.applied).toBe(false);
    b.v.stop();
  });

  it("one element's background changing takes the fix off that element alone", async () => {
    const { v, clock, unreadable } = engine({ html: rows(8) });
    await clock.advance(4000);
    const li = document.querySelectorAll("li")[3];
    li.style.backgroundColor = DARK; // cream reads fine on it
    await clock.advance(4000);
    expect(names().map(fixed)).toEqual(names().map((_, i) => i !== 3));
    expect(getComputedStyle(names()[3]).color).toBe(CREAM);
    expect(unreadable()[0].fix?.applied).toBe(true);
    v.stop();
  });
});

describe("a fix on many elements stays cheap and fair (VISUAL.md 8, 11.2, 11.3)", () => {
  it("an element the app keeps writing to loses the fix, and after the second time keeps the app's colour", async () => {
    const { v, clock, unreadable } = engine({ html: rows(6) });
    await clock.advance(4000);
    const el = names()[2];
    const on: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      el.style.letterSpacing = `${i + 1}px`;
      await clock.advance(50);
      expect(fixed(el)).toBe(false); // the app's write wins
      await clock.advance(6000);
      on.push(fixed(el));
    }
    expect(on).toEqual([true, false, false]);
    expect(names().filter((x) => x !== el).every(fixed)).toBe(true);
    expect(unreadable().length).toBe(1);
    expect(unreadable()[0].fix?.applied).toBe(true);
    v.stop();
  });

  it("a theme change takes it off everywhere at once, also out of view: nobody scrolls back to unreadable text", async () => {
    const { v, clock, scroll } = engine({ html: rows(30) });
    await clock.advance(4000);
    await scroll(300);
    expect(names().filter(fixed).length).toBe(20);
    paint(document.querySelectorAll("li"), GREY);
    await clock.advance(500);
    expect(names().some(fixed)).toBe(false);
    v.stop();
  });

  it("a theme change under a settings dialog: it is off before the dialog closes", async () => {
    const { v, clock } = engine({ html: rows(8) });
    await clock.advance(4000);
    document.body.insertAdjacentHTML("beforeend", `<div data-y="0" data-h="${VIEW}" data-fixed role="dialog" style="background-color: ${DARK}">Theme</div>`);
    await clock.advance(3000);
    expect(names().every(fixed)).toBe(true);
    paint(document.querySelectorAll("li"), GREY);
    await clock.advance(500);
    expect(names().some(fixed)).toBe(false);
    v.stop();
  });

  it("a hovered row whose background changes loses it by the next periodic read, whichever row it is", async () => {
    for (const k of [0, 4, 9]) {
      const { v, clock } = engine({ html: rows(10) });
      await clock.advance(4000);
      // what a :hover rule does: the background changes and no mutation says so
      (v as unknown as { quietly(fn: () => void): void }).quietly(() => paint([document.querySelectorAll("li")[k]], GREY));
      await clock.advance(2100);
      expect(names().map(fixed)).toEqual(names().map((_, i) => i !== k));
      v.stop();
    }
  });

  it("an app that writes styles all the time: at most 5 elements are hit-tested each time", async () => {
    const { v, clock } = engine({ html: `${rows(10)}<div id="bar"></div>` });
    await clock.advance(4000);
    const i = v as unknown as { verifyFix(p: FixPlan, deep: boolean, full?: boolean): boolean | null };
    const real = i.verifyFix.bind(v);
    let n = 0;
    i.verifyFix = (p, deep, full = true) => {
      if (full) n++;
      return real(p, deep, full);
    };
    for (const under of [false, true]) {
      // the second time with a dialog on top of the rows
      if (under) document.body.insertAdjacentHTML("beforeend", `<div data-y="0" data-h="${VIEW}" data-fixed role="dialog" style="background-color: ${DARK}">Hi</div>`);
      n = 0;
      for (let k = 0; k < 20; k++) {
        document.getElementById("bar")!.style.width = `${k}px`;
        await clock.advance(500);
      }
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThanOrEqual((20 + 5) * 5); // 20 writes and 5 periodic reads
      expect(names().every(fixed)).toBe(true);
    }
    v.stop();
  });

  it("text that fades to the fix's colour (transition: color) keeps it", async () => {
    const { v, clock } = engine({ html: rows(3) });
    const since = new Map<Element, number>();
    const fading = (el: Element): boolean => {
      if (!fixed(el)) return false;
      if (!since.has(el)) since.set(el, clock.now());
      return clock.now() < since.get(el)! + 200;
    };
    const d = document as Document & { getAnimations?: unknown };
    const style = window.getComputedStyle;
    d.getAnimations = () => names().filter(fading).map((target) => ({ playState: "running", effect: { target } }));
    window.getComputedStyle = ((el: Element, pseudo?: string) => {
      const s = style.call(window, el, pseudo);
      const get = (_: unknown, k: string): unknown => (k === "color" ? CREAM : (s as unknown as Record<string, unknown>)[k]);
      return fading(el) ? new Proxy({}, { get }) : s;
    }) as typeof style;
    await clock.advance(10_000);
    delete d.getAnimations;
    expect(since.size).toBe(3);
    expect(names().every(fixed)).toBe(true);
    v.stop();
  });

  it("sorting a list moves its rows: they keep the fix, however often", async () => {
    const { v, clock } = engine({ html: rows(6) });
    await clock.advance(4000);
    const ul = document.querySelector("ul")!;
    for (let i = 0; i < 4; i++) {
      for (const li of [...ul.children].slice(0, 3)) ul.append(li);
      await clock.advance(5000);
      expect(names().map(fixed)).toEqual(names().map(() => true));
    }
    v.stop();
  });

  it("a list that is drawn again gets the fix again, once", async () => {
    const { v, clock, unreadable } = engine({ html: rows(4) });
    const on: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      await clock.advance(6000);
      on.push(names().every(fixed));
      document.querySelector("ul")!.innerHTML = [0, 20, 40, 60].map((y) => row(y)).join("");
    }
    expect(on).toEqual([true, true, false]);
    expect(unreadable().length).toBe(1);
    v.stop();
  });

  it("a re-measure hit-tests a few elements in turn, and all of them once one no longer fits", () => {
    const seen: string[] = [];
    const { v } = engine({ html: rows(12) });
    const fx = new Fixer({ win: window as never, clock: new FakeClock(), audit: () => undefined, note: () => undefined, warn: () => undefined, quietly: (fn) => fn() });
    const plan = (el: Element): FixPlan => ({ type: "color", kind: "text-invisible", el, color: "rgb(115, 115, 115)", fill: false, target: 4.5, bg: "#ffffff" });
    const gone = new Set<Element>();
    const fits = (p: FixPlan, full: boolean): boolean | null => {
      const n = names().indexOf(p.el as HTMLElement);
      if (!full || n >= 6) return null; // not this time, or out of view
      seen.push(String(n));
      return !gone.has(p.el);
    };
    const f = { id: "c1", kind: "text-invisible", selector: "span.name" } as CheckFinding;
    f.fix = fx.apply(plan(names()[0]), f, "k", fits, fits);
    fx.cover(f, names().map(plan));
    const run = (max?: number): string => {
      seen.length = 0;
      for (const _ of fx.reverify(max)) void _;
      return seen.join();
    };
    expect(names().every(fixed)).toBe(true);
    expect([run(4), run(4), run(4)]).toEqual(["0,1,2,3", "4,5,0,1", "2,3,4,5"]);
    expect(run()).toBe("0,1,2,3,4,5");
    gone.add(names()[0]);
    expect(run(2)).toBe("0,1,2,3,4,5"); // one no longer fits: look at all of them
    expect(names().map(fixed)).toEqual(names().map((_, i) => i !== 0));
    fx.undoAll("end");
    expect(names().some(fixed)).toBe(false);
    v.stop();
  });

  it("re-measures run in slices of budgetMs and to their end, also when a read is slow", async () => {
    const { v, clock } = engine({ html: "<p>Hi</p>" });
    await clock.advance(1000);
    const i = v as unknown as { slices(g: Generator<void>): Promise<void>; stats: { maxSliceMs: number }; slow: number };
    let n = 0;
    function* work(): Generator<void> {
      for (; n < 60; n++) {
        clock.t += n === 5 ? 20 : 3; // a pass would end at the 20 ms read, and at 100 ms in all
        yield;
      }
    }
    const done = i.slices(work());
    await clock.advance(500);
    await done;
    expect(n).toBe(60);
    expect(i.stats.maxSliceMs).toBeLessThanOrEqual(8 + 20);
    expect(i.slow).toBe(1);
    v.stop();
  });
});

describe("what a dialog covered is measured once the dialog is gone (VISUAL.md 8 step 6)", () => {
  const over = (inner: string): string => `<div class="back" data-y="0" data-h="${VIEW}" data-fixed style="background-color: ${DARK}">${inner}</div>`;
  const dialog = `<div role="dialog" style="background-color: ${WHITE}; color: ${DARK}; font-size: 16px">Offer</div>`;

  it("a dialog removed with its backdrop", async () => {
    const { v, clock, unreadable } = engine({ mode: "observe", html: rows(4) + over(dialog) });
    await clock.advance(4000);
    expect(unreadable()).toEqual([]); // covered: skipped, not judged
    document.querySelector(".back")!.remove();
    await clock.advance(3000); // well before the next full pass (30 s after the last)
    expect(unreadable().map((f) => f.count)).toEqual([4]);
    v.stop();
  });

  it("a dialog that is closed but stays in the document", async () => {
    const { v, clock, unreadable } = engine({ html: `${rows(4)}<dialog open data-y="0" data-h="${VIEW}" data-fixed style="background-color: ${DARK}">Offer</dialog>` });
    await clock.advance(4000);
    expect(unreadable()).toEqual([]);
    const d = document.querySelector("dialog")!;
    d.setAttribute("hidden", "");
    d.removeAttribute("open");
    await clock.advance(3000);
    expect(unreadable().length).toBe(1);
    expect(names().every(fixed)).toBe(true);
    v.stop();
  });

  it("a dialog opened over repaired text leaves the fix in place, however often", async () => {
    const { v, clock } = engine({ html: rows(8) });
    await clock.advance(4000);
    for (let i = 0; i < 3; i++) {
      document.body.insertAdjacentHTML("beforeend", over(dialog));
      await clock.advance(5000); // two periodic re-measures: nothing of the text can be hit
      expect(names().every(fixed)).toBe(true);
      document.querySelector(".back")!.remove();
      await clock.advance(5000);
      expect(names().every(fixed)).toBe(true);
    }
    v.stop();
  });

  it("removing something that is not a dialog measures nothing again", async () => {
    const { v, clock } = engine({ html: rows(4) + over("Saved") });
    await clock.advance(4000);
    const passes = v.summary()!.visual.passes;
    document.querySelector(".back")!.remove();
    await clock.advance(3000);
    expect(v.summary()!.visual.passes).toBe(passes);
    v.stop();
  });
});

describe("scroll-lock-stuck: a lock that was there when the page loaded (VISUAL.md 3.20)", () => {
  /** Lock the page, let the periodic read see it, and try to scroll until the check reports. */
  async function tryToScroll(o: { html: string; before?: (clock: FakeClock) => Promise<void> }): Promise<CheckFinding | undefined> {
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 2000, configurable: true });
    document.body.style.overflowY = "hidden";
    const { v, clock, reports } = engine({ html: o.html });
    await o.before?.(clock);
    await clock.advance(6000);
    for (let i = 0; i < 6; i++) {
      const w = new Event("wheel");
      Object.assign(w, { deltaX: 0, deltaY: 200 });
      window.dispatchEvent(w);
      await clock.advance(1000);
    }
    v.stop();
    delete (document.documentElement as unknown as { scrollHeight?: number }).scrollHeight;
    return reports.find((f) => f.kind === "scroll-lock-stuck");
  }

  it("with no dialog ever open it is the page's own design: no fix", async () => {
    const f = await tryToScroll({ html: "<p>Hi</p>" });
    expect(f).toBeDefined();
    expect(f!.fix).toBeUndefined();
    expect(document.body.style.overflowY).toBe("hidden");
  });

  it("a dialog that was closed all along and is taken out of the page changes nothing about that", async () => {
    const f = await tryToScroll({
      html: '<p>Hi</p><div class="settings"><dialog>Settings</dialog></div>',
      before: async (clock) => {
        await clock.advance(300);
        document.querySelector(".settings")!.remove(); // a framework renders the page again
      },
    });
    expect(f).toBeDefined();
    expect(f!.fix).toBeUndefined();
    expect(document.body.style.overflowY).toBe("hidden");
  });
});
