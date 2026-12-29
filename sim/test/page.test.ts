// The page the senses read (src/run/dom.ts, src/run/page.ts): it behaves as a browser's where they look, it says what
// the runtime was always told the page says, and a visit in which nobody looks is the visit it was without a page.

import { describe, expect, it } from "vitest";
import { AppEnv, PlainBackend, type SimGlobal } from "../src/app/env.js";
import type { UserStep } from "../src/app/feature.js";
import { PAGE_WEIGHTS } from "../src/app/features/index.js";
import { VirtualLoop } from "../src/loop.js";
import { Knowledge } from "../src/oracle/knowledge.js";
import { Rng } from "../src/rng.js";
import { observerClass, VDocument, VElement, VText, type Rec } from "../src/run/dom.js";
import { h, Page, type Doing, type Style, type View } from "../src/run/page.js";
import { runScenario } from "../src/run/runner.js";
import { renderPage } from "../src/run/sight.js";
import { buildScenario, PAGE_SEEDS, splitOf } from "../src/world/scenario.js";
import { testFactory } from "./helpers.js";

type Obs = { observe(n: unknown, o: MutationObserverInit): void; disconnect(): void; takeRecords(): Rec[] };
const tick = () => new Promise<void>((r) => queueMicrotask(r));
const watch = (doc: VDocument, fn: (rs: Rec[]) => void): Obs => new (observerClass(doc) as new (f: (rs: Rec[]) => void) => Obs)(fn);
const ALL = { subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true, attributeOldValue: true };

function el(doc: VDocument, tag: string, at: Record<string, string> = {}, ...kids: (VElement | string)[]): VElement {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(at)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

describe("dom", () => {
  const doc = new VDocument("t");
  const input = el(doc, "input", { type: "checkbox", name: "a" });
  const row = el(doc, "li", { class: "row on", "data-state": "open" }, el(doc, "span", {}, "Ann"), input);
  const list = el(doc, "ul", { id: "list" }, row, el(doc, "li", { class: "row" }, "Bob"));
  doc.body.append(el(doc, "form", { "aria-live": "polite" }, list));

  it("finds elements by the selectors the senses use", () => {
    expect(doc.querySelectorAll("li").length).toBe(2);
    expect(doc.querySelectorAll("ul > .row.on")).toEqual([row]);
    expect(doc.querySelectorAll('li:not(.on), [type="checkbox"], #list').length).toBe(3);
    expect(input.closest("[role=alert],[aria-live],dialog")?.nodeName).toBe("FORM");
    expect(row.matches("[data-state^=op]")).toBe(true);
    expect(() => doc.querySelector("li:nth-child(2)")).toThrow(/not modelled/); // never a silent "nothing found"
  });

  it("knows places, texts and sameness", () => {
    expect(row.nextSibling?.textContent).toBe("Bob");
    expect(list.contains(input) && input.isConnected && input.form?.nodeName).toBe("FORM");
    expect(input.checked).toBe(false);
    const twin = el(doc, "li", { "data-state": "open", class: "row on" }, el(doc, "span", {}, "Ann"), el(doc, "input", { type: "checkbox", name: "a" }));
    expect(row.isEqualNode(twin)).toBe(true);
    twin.querySelector("span")!.textContent = "Eve";
    expect(row.isEqualNode(twin)).toBe(false);
    expect(twin.isConnected).toBe(false);
  });

  it("tells observers in a microtask, with old values, and hands over what is taken", async () => {
    const got: Rec[] = [];
    const mo = watch(doc, (rs) => got.push(...rs));
    mo.observe(doc.body, ALL);
    row.setAttribute("class", "row");
    (row.firstChild!.firstChild as VText).data = "Anna";
    const tail = el(doc, "li", {}, "Cy");
    list.append(tail);
    expect(got.length).toBe(0);
    await tick();
    expect(got.map((r) => [r.type, r.oldValue, r.addedNodes.length])).toEqual([["attributes", "row on", 0], ["characterData", "Ann", 0], ["childList", null, 1]]);
    tail.remove();
    expect(mo.takeRecords().map((r) => r.removedNodes[0])).toEqual([tail]);
    mo.disconnect();
    row.setAttribute("class", "row on");
    await tick();
    expect(got.length).toBe(3);
  });

  it("sends events down and up, with the app's own handler in between", () => {
    const seen: string[] = [];
    const say = (s: string) => () => void seen.push(s);
    doc.window.add("click", say("window down"), true);
    doc.window.add("click", say("window up"));
    list.addEventListener("click", say("list up"));
    doc.addEventListener("click", (e: Event) => seen.push(`document ${(e.composedPath()[0] as VElement).nodeName} ${(e.target as VElement).nodeName}`));
    doc.send(input, new Event("click", { bubbles: true }), say("app"));
    expect(seen).toEqual(["window down", "app", "list up", "document INPUT INPUT", "window up"]);
    list.addEventListener("click", (e: Event) => e.stopPropagation());
    seen.length = 0;
    doc.send(input, new Event("click", { bubbles: true }));
    expect(seen).toEqual(["window down", "list up"]);
    list.addEventListener("click", (e: Event) => e.stopImmediatePropagation(), true);
    list.addEventListener("click", say("never"), true);
    seen.length = 0;
    doc.send(input, new Event("click", { bubbles: true }), say("app"));
    expect(seen).toEqual(["window down"]);
  });

  it("takes the focus from what leaves the page", () => {
    input.focus();
    expect(doc.activeElement).toBe(input);
    row.remove();
    expect(doc.activeElement).toBe(doc.body);
  });
});

interface World {
  doc: VDocument;
  env: AppEnv;
  loop: VirtualLoop;
  page: Page;
  set(v: Record<string, unknown>): void;
}
function world(seed: number, init: Record<string, unknown>, style: Partial<Style> = {}, views: Record<string, View> = {}, steps: UserStep[] = []): World {
  const loop = new VirtualLoop();
  const know = new Knowledge();
  const env = new AppEnv(false, {} as SimGlobal, new PlainBackend(), know, new Rng(1), () => () => undefined, () => loop.now());
  const S = env.store<Record<string, unknown>>("s", "f0", init);
  const doc = new VDocument("t");
  const page = new Page(doc, env, seed, loop, style);
  page.ready(views, steps);
  return { doc, env, loop, page, set: (v) => S.set(v, { feature: "f0", role: "data" }) };
}
const words = (s: string | null) => (s ?? "").replace(/\s+/g, "");
const people = (...names: string[]) => names.map((name, i) => ({ id: `u${name}`, name, age: 1000 * (i + 1), likes: name.length > 3, tags: ["x", name] }));

describe("seeds", () => {
  it("below PAGE_SEEDS are the programs they always were; from there on every one has a new part, and no part is held out alone", () => {
    const kinds = (seed: number) => buildScenario(seed).features.map((f) => f.kind);
    for (let seed = 1; seed <= 300; seed++) for (const k of kinds(seed)) expect(Object.keys(PAGE_WEIGHTS)).not.toContain(k);
    const seen = new Map<string, Set<string>>();
    for (let seed = PAGE_SEEDS; seed < PAGE_SEEDS + 400; seed++) {
      const scn = buildScenario(seed);
      const own = scn.features.filter((f) => f.kind in PAGE_WEIGHTS);
      expect(own.length).toBeGreaterThan(0);
      for (const f of own) seen.set(f.kind, (seen.get(f.kind) ?? new Set()).add(splitOf(scn)));
    }
    for (const k of Object.keys(PAGE_WEIGHTS)) expect([k, seen.get(k)?.has("train")]).toEqual([k, true]);
  });
});

describe("page", () => {
  it("says word for word what the page's text always said, however it is drawn", async () => {
    const states = [
      { items: people("ann", "bob"), total: 2, title: "Team", open: true },
      { items: people("ann", "bob", "carla"), total: 3, title: "Team", open: false },
      { items: people("carla", "ann"), total: 2, title: "", open: false, by: { ann: 3, bob: 1200 } },
      { items: [], total: 0, title: "Nobody", open: false },
      { items: people("dora", "ann", "bob"), total: 3, title: "Team", open: false },
    ];
    for (let seed = 1; seed <= 60; seed++)
      for (const way of ["keyed", "index", "append", "rebuild"] as const) {
        const w = world(seed, states[0]!, { way });
        for (const s of states) {
          w.set(s);
          await tick();
          await w.loop.runUntil(w.loop.now() + 10);
          expect(words(w.doc.body.textContent)).toBe(words(renderPage(w.env, seed)));
        }
      }
  });

  it("changes only what changed when it is keyed, and everything when it is made anew", async () => {
    const kinds = async (way: Style["way"]) => {
      const w = world(3, { items: people("ann", "bob") }, { way, later: 0, blank: false, rows: ["ul", "li", "span"] });
      const seen: Rec[] = [];
      watch(w.doc, (rs) => seen.push(...rs)).observe(w.doc.body, ALL);
      const first = w.doc.querySelector("li");
      w.set({ items: [...people("ann", "bob"), { id: "z", name: "zed" }] });
      await tick();
      await tick();
      await tick();
      return { came: seen.reduce((n, r) => n + r.addedNodes.length, 0), kept: w.doc.querySelector("li") === first };
    };
    // (the rows are new objects each time: a page that keeps its rows still has the first one)
    expect(await kinds("keyed")).toEqual({ came: 1, kept: true });
    expect((await kinds("rebuild")).kept).toBe(false);
  });

  it("draws a change that no press made a moment later in apps that do so, and at once for a press", async () => {
    const st: UserStep = { t: 0, feature: "f0", action: "go", ui: { kind: "click", target: 'button "Go"' }, intent: { kind: "go", key: "k", mode: "accumulate", accidental: false } };
    const w = world(3, { title: "one" }, { later: 2, blank: false }, { s: (p: { title: string }) => h("p", null, p.title) }, [st]);
    const seen: string[] = [];
    watch(w.doc, () => seen.push(`${Math.round(w.loop.now())} ${w.doc.querySelector("p")!.textContent}`)).observe(w.doc.body, ALL);
    w.set({ title: "two" });
    await tick();
    expect(seen).toEqual([]);
    await w.loop.runUntil(5);
    expect(seen).toEqual(["2 two"]);
    w.page.act(st, 1, (f) => f(), () => w.set({ title: "three" }));
    await tick();
    await tick();
    await tick();
    expect(seen.at(-1)).toBe("5 three");
  });

  it("lets a press be seen on its way: the control, its row, the window", () => {
    const st: UserStep = { t: 0, feature: "f0", action: "go", ui: { kind: "click", target: 'button "Like bob"' }, intent: { kind: "go", key: "k", mode: "accumulate", accidental: false } };
    const view: View = () => h("ul", null, h("li", { key: "b" }, h("b", null, "bob"), h("button", { ui: 'button "Like bob"' }, "Like")));
    const w = world(3, {}, { blank: false }, { s: view }, [st]);
    const seen: string[] = [];
    for (const t of ["pointerdown", "pointerup", "click", "keydown"]) w.doc.window.add(t, (e: Event) => seen.push(`${t} ${(e.composedPath() as VElement[]).slice(0, 3).map((n) => n.nodeName).join("<")} ${e.isTrusted}${"clientX" in e ? ` ${(e as MouseEvent).clientX - (e as MouseEvent).clientX}` : ""}`), true);
    w.page.act(st, 1, (f) => f(), () => seen.push("app"));
    expect(seen).toEqual(["pointerdown BUTTON<LI<UL true 0", "pointerup BUTTON<LI<UL true 0", "click BUTTON<LI<UL true 0", "app"]);
  });

  it("by keyboard one gets to another button with Tab, and stays there", () => {
    const st = (target: string): UserStep => ({ t: 0, feature: "f0", action: "go", ui: { kind: "key", target, value: "Enter" }, intent: { kind: "go", key: target, mode: "accumulate", accidental: false } });
    const steps = [st('button "Go"'), st('button "Save"')];
    const w = world(3, {}, { blank: false }, {}, steps);
    const seen: string[] = [];
    w.doc.window.add("keydown", (e: Event) => seen.push(`${(e as KeyboardEvent).key} on ${(e.target as unknown as VElement).getAttribute("aria-label") ?? "the page"}`), true);
    for (const s of [steps[0]!, steps[0]!, steps[1]!]) w.page.act(s, 0, (f) => f(), () => undefined, false, true);
    expect(seen).toEqual(["Tab on the page", "Enter on Go", "Enter on Go", "Tab on Go", "Enter on Save"]);
  });

  it("a click that is stopped on its way presses, sends and ticks nothing", () => {
    const st = (kind: UserStep["ui"]["kind"], target: string): UserStep => ({ t: 0, feature: "f0", action: "go", ui: { kind, target }, intent: { kind: "go", key: target, mode: "accumulate", accidental: false } });
    const steps = [st("click", 'button "Go"'), st("submit", 'button "Save"'), st("change", 'checkbox "Done"')];
    for (const apart of [false, true]) {
      const w = world(3, {}, { blank: false }, {}, steps);
      const seen: string[] = [];
      let stop = false;
      // (as the runtime does it: in the user operation, before the events are on their way)
      const user = (body: () => void, by?: Doing) => {
        seen.push(by ? `${by.kind}${by.clicks ? ` ${by.clicks}` : ""}` : "step");
        if (by && stop) return by.e.preventDefault();
        body();
      };
      if (!apart)
        w.doc.addEventListener("click", (e) => {
          if (!stop) return;
          e.stopImmediatePropagation();
          e.preventDefault();
        }, true);
      const box = w.doc.querySelector("[type=checkbox]")!;
      const all = () => {
        seen.length = 0;
        for (const s of steps) w.page.act(s, 2, user, () => seen.push(`app ${s.ui.kind}`), true, apart);
        return [seen.join(", "), box.checked];
      };
      expect(all()).toEqual([apart ? "click 2, app click, click 2, submit, app submit, click 2, change, app change" : "step, app click, step, app submit, step, app change", true]);
      stop = true;
      expect(all()).toEqual([apart ? "click 2, click 2, click 2" : "step, step, step", true]);
    }
  });

  it("a switch that is a button is clicked, Enter is an operation before its click, and what sends no form says so", () => {
    const st = (kind: UserStep["ui"]["kind"], target: string, more: Partial<UserStep> = {}): UserStep => ({ t: 0, feature: "f0", action: "go", ui: { kind, target, ...(kind === "key" ? { value: "Enter" } : {}) }, intent: { kind: "go", key: target, mode: "accumulate", accidental: false }, ...more });
    const steps = [st("change", 'switch "Mute"'), st("key", 'button "More"'), st("key", 'button "More"', { held: true }), st("submit", 'button "Save"')];
    const w = world(3, {}, { blank: false }, {}, steps);
    const seen: string[] = [];
    const user = (body: () => void, by?: Doing) => {
      const e = by!.e as KeyboardEvent & SubmitEvent;
      seen.push(`${by!.kind} on ${(e.target as unknown as VElement).nodeName}${by!.key ? ` ${e.key} ${e.repeat}` : ""}${e.submitter ? ` by ${(e.submitter as unknown as VElement).type}` : ""}, ${by!.el.type}`);
      body();
    };
    for (const s of steps) w.page.act(s, 1, user, () => seen.push("app"), false, true);
    expect(seen).toEqual(["click on BUTTON, button", "app", "key on BUTTON Enter false, button", "click on BUTTON, button", "app", "key on BUTTON Enter true, button", "click on BUTTON, button", "app", "click on BUTTON, submit", "submit on FORM by submit, undefined", "app"]);
  });

  // A sense that misses something switches itself off without a word (it must never break an app), and then a whole
  // batch is made without its questions. This is what they used when this was written.
  it("has every part of a browser's page that the senses use", async () => {
    const { factory } = await testFactory();
    let G: Record<string, unknown> = {};
    const scn = buildScenario(1);
    await runScenario({ ...scn, steps: [], external: [], tEnd: 10 }, { ideal: false, factory: (o) => ((G = o.global as unknown as typeof G), factory(o)) });
    for (const k of ["Event", "MessageEvent", "MutationObserver", "WebSocket", "EventSource"]) expect([k, typeof G[k]]).toEqual([k, "function"]);
    for (const k of ["document", "location", "navigator"]) expect([k, typeof G[k]]).toEqual([k, "object"]);
    const doc = G.document as VDocument;
    for (const k of ["body", "documentElement", "title", "activeElement", "visibilityState", "querySelector", "querySelectorAll", "createTreeWalker", "createElement", "addEventListener", "dispatchEvent"]) expect([k, k in doc]).toEqual([k, true]);
    for (const k of ["nodeType", "nodeName", "parentNode", "parentElement", "firstChild", "nextSibling", "childNodes", "isConnected", "textContent", "contains", "isEqualNode"]) for (const n of [doc.body, new VText(doc, "x")]) expect([k, k in n]).toEqual([k, true]);
    for (const k of ["attributes", "classList", "getAttribute", "hasAttribute", "closest", "matches", "querySelector", "firstElementChild", "children", "tagName", "shadowRoot", "isContentEditable", "value", "checked", "type", "form", "id", "className", "getBoundingClientRect"]) expect([k, k in doc.body]).toEqual([k, true]);
  });

  it("is not drawn while nobody looks", async () => {
    const w = world(3, { title: "a" }, { blank: false, later: 0 });
    const n = w.page.draws;
    for (let i = 0; i < 50; i++) {
      w.set({ title: `t${i}` });
      await tick();
    }
    expect(w.page.draws).toBe(n);
    expect(w.doc.body.textContent).toContain("t49");
    expect(w.page.draws).toBe(n + 1);
  });
});
