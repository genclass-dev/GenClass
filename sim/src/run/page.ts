// Draws the app's stores as a page (run/dom.ts) and lets the visitor act on it.
//
// What is shown is what `renderPage` (sight.ts) shows, word for word: strings and numbers as text, lists as rows. New
// here is how: yes and no show as attributes (aria-pressed, a class, data-state), and a change reaches the page the way
// frameworks do it. `keyed` changes what changed and keeps the rest; `index` does so by position; `append` adds what is
// new at the end or the start and makes a list anew otherwise; `rebuild` makes the whole part anew (innerHTML).
// A feature that wants its own words for its state brings a view (`FeatureClient.views`).

import type { AppEnv } from "../app/env.js";
import { landing } from "../app/again.js";
import type { UserStep } from "../app/feature.js";
import { hashAll, Rng } from "../rng.js";
import { UserEvent, VDocument, VElement, VText, type VNode } from "./dom.js";
import { HIDDEN_FIELD, pct } from "./sight.js";

/** What an element should look like: the same object means that nothing in it changed. */
export interface V {
  tag: string;
  key?: string;
  at?: Record<string, string>;
  /** The control a step of the visitor names (`UserStep.ui.target`). */
  ui?: string;
  /** Its children are rows: how they change is the page's way. */
  list?: boolean;
  /** A video or a sound that does not play (a property, which no observer hears of). */
  paused?: boolean;
  kids: (V | string)[];
}
export type View = (state: never) => V | null;

/** Short for a V: h("button", { class: "on" }, "Follow"); `key`, `ui` and `list` in the attributes are its own. */
export function h(tag: string, at?: Record<string, string | number | boolean | null | undefined> | null, ...kids: (V | string | number | null | false | undefined)[]): V {
  const v: V = { tag, kids: [] };
  for (const [k, x] of Object.entries(at ?? {})) {
    if (x === null || x === undefined || x === false) continue;
    if (k === "key") v.key = String(x);
    else if (k === "ui") v.ui = String(x);
    else if (k === "list") v.list = true;
    else if (k === "paused") v.paused = x === true || x === "true";
    else (v.at ??= {})[k] = x === true ? "" : String(x);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false && k !== "") v.kids.push(typeof k === "number" ? String(k) : k);
  return v;
}

/** What the visitor does in the runtime's eyes, where that is not the step itself, and its event. */
export interface Doing {
  kind: string;
  target: string;
  clicks?: number;
  value?: string;
  key?: string;
  e: Event;
  el: VElement;
}

export type Way = "keyed" | "index" | "append" | "rebuild";
export interface Style {
  way: Way;
  /** A changed text: the text node gets other data (React, Svelte), or a new text node (Vue, textContent). */
  text: "data" | "node";
  /** ms until a change that no press made is drawn; 0: in a microtask of the same task (Vue, Svelte, Solid, a press in React). */
  later: number;
  rows: [string, string, string];
  /** Nothing readable: a canvas, a virtual list. */
  blank: boolean;
}

export function styleOf(seed: number): Style {
  const w = pct(seed, "way");
  return {
    way: w < 550 ? "keyed" : w < 700 ? "index" : w < 850 ? "append" : "rebuild",
    text: pct(seed, "text") < 650 ? "data" : "node",
    later: pct(seed, "later") < 300 ? 0.2 + pct(seed, "later-ms") / 300 : 0,
    rows: ([["ul", "li", "span"], ["div", "div", "span"], ["tbody", "tr", "td"], ["div", "article", "p"]] as [string, string, string][])[pct(seed, "rows") % 4]!,
    blank: pct(seed, "page") < 80,
  };
}

const ID = ["id", "_id", "uuid", "key", "clientId", "slug"];
const DEEP = 4;
const ROWS = 25;

interface Part {
  el: VElement;
  v: V;
  value: unknown;
}

export class Page {
  readonly style: Style;
  /** The control a step names. */
  private readonly controls = new Map<string, VElement>();
  private readonly parts: (Part | null)[] = [];
  private readonly views: Record<string, View> = {};
  private readonly memo = new Map<string, WeakMap<object, V>>();
  private readonly shown = new Map<string, boolean>();
  /** Since when what the state says now has been due: a microtask of its task has run, or its time has come. */
  private ripe = false;
  private at = 0;
  private acting = false;
  private task: unknown = null;
  /** Drawings so far (tests, timings). */
  draws = 0;

  constructor(
    readonly doc: VDocument,
    readonly env: AppEnv,
    readonly seed: number,
    private readonly loop: { now(): number; schedule(ms: number, fn: () => void, owner: "sim"): unknown },
    style: Partial<Style> = {},
  ) {
    this.style = { ...styleOf(seed), ...style };
    doc.stale = true;
    this.ripe = true;
    doc.draw = () => this.draw();
    doc.onWatched = () => this.arm();
    env.onChange = () => this.changed();
  }

  /** The app is there: its own views, and controls for the steps of the visitor that no view draws. */
  ready(views: Record<string, View>, steps: UserStep[]): void {
    Object.assign(this.views, views);
    this.doc.stale = true;
    this.ripe = true;
    this.draw();
    for (const st of steps) if (!this.controls.has(st.ui.target)) this.control(st);
  }

  // ---------------------------------------------------------------------------------------------- when

  private changed(): void {
    if (this.doc.stale && !(this.at && this.acting)) return; // (what a press changed is drawn at once)
    this.doc.stale = true;
    this.ripe = false;
    this.at = this.style.later && !this.acting ? this.loop.now() + this.style.later : 0;
    if (!this.at) {
      queueMicrotask(() => {
        this.ripe = true;
        if (this.doc.observers.size) this.draw();
      });
    } else if (this.doc.observers.size) this.arm();
  }
  /** Somebody observes: draw as soon as it is due. */
  private arm(): void {
    if (!this.at || this.task) return;
    this.task = this.loop.schedule(this.at - this.loop.now(), () => {
      this.task = null;
      this.draw();
    }, "sim");
  }

  draw(): void {
    if (!this.doc.stale || !(this.ripe || (this.at && this.loop.now() >= this.at))) return;
    this.doc.stale = false;
    this.at = 0;
    if (this.style.blank) return;
    this.draws++;
    this.env.stores.forEach((s, i) => {
      const value = s.atom.get();
      const old = this.parts[i];
      if (old && Object.is(old.value, value)) return;
      const view = this.views[s.name];
      const v = (view ? view(value as never) : this.plain(value, s.name, 0)) ?? h("section");
      if (old) {
        this.patch(old.el, old.v, v, true);
        old.v = v;
        old.value = value;
      } else {
        const el = this.make(v);
        this.parts[i] = { el, v, value };
        this.doc.body.insertBefore(el, this.parts.slice(i + 1).find((p) => p)?.el ?? this.bar);
      }
    });
  }

  // ---------------------------------------------------------------------------------------------- what

  private visible(p: string, first: boolean): boolean {
    const k = first ? `${p}\n` : p;
    let v = this.shown.get(k);
    if (v === undefined) this.shown.set(k, (v = pct(this.seed, p, "shown") < (first ? 940 : 700)));
    return v;
  }

  /** `show` of sight.ts, as elements. */
  private plain(v: unknown, path: string, depth: number, key?: string): V | null {
    if (v === null || v === undefined) return null;
    const [ul, li, span] = this.style.rows;
    const own = (tag: string, kids: (V | string)[]): V => ({ tag, kids, ...(key === undefined ? {} : { key }) });
    if (typeof v === "string") return v.trim() ? own(span, [v]) : null;
    if (typeof v === "number") return own(span, [pct(this.seed, path.replace(/\d+/g, "#"), "fmt") < 350 ? v.toLocaleString("en-US") : String(v)]);
    if (typeof v !== "object" || (!Array.isArray(v) && depth >= DEEP)) return null;
    let memo = this.memo.get(`${path}|${depth}`);
    if (!memo) this.memo.set(`${path}|${depth}`, (memo = new WeakMap()));
    const had = memo.get(v);
    if (had && had.key === key) return had;
    const out = own(depth === 0 ? "section" : Array.isArray(v) ? ul : depth === 1 ? "div" : li, []);
    if (Array.isArray(v)) {
      out.list = true;
      for (let i = 0; i < Math.min(v.length, ROWS); i++) {
        const id = v[i] && typeof v[i] === "object" ? ID.map((k) => (v[i] as Record<string, unknown>)[k]).find((x) => typeof x === "string" || typeof x === "number") : undefined;
        const row = this.plain(v[i], `${path}.#`, depth + 1, id === undefined ? undefined : String(id));
        if (row) out.kids.push(row);
      }
    } else {
      let n = 0;
      for (const [k, x] of Object.entries(v)) {
        const p = /^\d+$|^[0-9a-f-]{8,}$/.test(k) || depth === 2 ? `${path}.#${k.length < 20 && depth < 2 ? k : ""}` : `${path}.${k}`;
        if (HIDDEN_FIELD.test(k)) continue;
        if (!this.visible(p, n++ === 0)) continue;
        if (typeof x === "boolean") this.mark(out, k, p, x);
        else {
          const kid = this.plain(x, p, depth + 1, k);
          if (kid) out.kids.push(kid);
        }
      }
    }
    memo.set(v, out);
    return out;
  }

  /** Yes and no: an attribute or a class of the row (or nothing: three in ten do not show). */
  private mark(v: V, name: string, path: string, on: boolean): void {
    const at = (v.at ??= {});
    const x = pct(this.seed, path.replace(/\d+/g, "#"), name, "mark");
    if (x < 250) at.class = [at.class, on ? `is-${name}` : ""].filter(Boolean).join(" ");
    else if (x < 450) at["aria-pressed"] = String(on);
    else if (x < 550) at["aria-checked"] = String(on);
    else if (x < 700) at["data-state"] = on ? "on" : "off";
  }

  // ---------------------------------------------------------------------------------------------- how

  private make(v: V): VElement {
    const el = this.doc.createElement(v.tag);
    for (const [k, x] of Object.entries(v.at ?? {})) el.attrs.set(k, x);
    if (v.ui !== undefined) this.controls.set(v.ui, el);
    if (v.paused !== undefined) el.paused = v.paused;
    for (const k of v.kids) {
      const n = this.node(k);
      n.up = el;
      el.kids.push(n);
    }
    return el;
  }
  private node(k: V | string): VNode {
    return typeof k === "string" ? new VText(this.doc, k) : this.make(k);
  }

  private patch(el: VElement, a: V, b: V, top = false): void {
    if (a === b) return;
    for (const [k, x] of Object.entries(b.at ?? {})) if (a.at?.[k] !== x) el.setAttribute(k, x);
    for (const k of Object.keys(a.at ?? {})) if (b.at?.[k] === undefined) el.removeAttribute(k);
    if (b.ui !== undefined) this.controls.set(b.ui, el);
    if (b.paused !== undefined) el.paused = b.paused;
    const { way, text } = this.style;
    const [x, y] = [a.kids, b.kids];
    if (x.length === 1 && y.length === 1 && typeof x[0] === "string" && typeof y[0] === "string") {
      if (x[0] === y[0]) return;
      if (text === "data") (el.kids[0] as VText).data = y[0];
      else el.textContent = y[0];
      return;
    }
    if (way === "rebuild" && !top) {
      if (!same(a, b)) el.replaceChildren(...y.map((k) => this.node(k)));
      return;
    }
    if (b.list && way === "append") {
      const [n, m] = [x.length, y.length];
      if (m >= n && x.every((k, i) => same(k, y[i]!))) return el.splice(n, 0, ...y.slice(n).map((k) => this.node(k)));
      if (m >= n && x.every((k, i) => same(k, y[m - n + i]!))) return el.splice(0, 0, ...y.slice(0, m - n).map((k) => this.node(k)));
      return el.replaceChildren(...y.map((k) => this.node(k)));
    }
    const names = (ks: (V | string)[]): string[] => {
      const used = new Map<string, number>();
      return ks.map((k, i) => {
        const id = typeof k === "string" ? `"${i}` : `${k.tag}:${k.key === undefined || (b.list && way === "index") ? i : k.key}`;
        const n = used.get(id) ?? 0; // the same row twice (a message shown twice) is two rows
        used.set(id, n + 1);
        return n ? `${id}~${n}` : id;
      });
    };
    const [p, q] = [names(x), names(y)];
    const was = new Map(p.map((id, i) => [id, { v: x[i]!, n: el.kids[i]! }]));
    const stays = new Set(q);
    for (let i = p.length - 1; i >= 0; i--) if (!stays.has(p[i]!)) el.splice(i, 1);
    q.forEach((id, i) => {
      const k = y[i]!;
      const o = was.get(id);
      if (!o) return el.splice(i, 0, this.node(k));
      if (el.kids[i] !== o.n) el.insertBefore(o.n, el.kids[i] ?? null);
      if (typeof k === "string") {
        if (k !== o.v) (o.n as VText).data = k;
      } else this.patch(o.n as VElement, o.v as V, k);
    });
  }

  // ---------------------------------------------------------------------------------------------- the visitor

  /** Controls that no view draws: one bar at the end of the page, without words (their names are labels). */
  private bar: VElement | null = null;
  private control(st: UserStep): VElement {
    const { kind, target } = st.ui;
    const had = this.controls.get(target);
    if (had) return had;
    if (!this.bar) this.doc.body.appendChild((this.bar = this.doc.createElement("form")));
    const [, role = "button", label = target] = /^(\S+) "?(.*?)"?$/.exec(target) ?? [];
    const field = role === "textarea" || role === "select" ? role : role === "input" || role === "checkbox" || role === "radio" || kind === "type" ? "input" : null;
    const el = this.doc.createElement(field ?? (role === "link" ? "a" : "button"));
    el.attrs.set("aria-label", label);
    if (role === "checkbox" || role === "radio") el.attrs.set("type", role);
    else if (!field && role !== "button" && role !== "link") el.attrs.set("role", role);
    this.bar.appendChild(el);
    this.controls.set(target, el);
    return el;
  }

  /** Tabs, filters and links of the bar: the one pressed last is the marked one, as soon as the page is drawn. */
  private readonly marked = new Map<string, VElement>();
  private tab(el: VElement, action: string): void {
    if (el.up !== this.bar || !(el.localName === "a" || /^(tab|tablist|radio|option)$/.test(el.attrs.get("role") ?? ""))) return;
    queueMicrotask(() => {
      const x = pct(this.seed, action, "tab");
      const [name, on] = x < 400 ? ["aria-selected", "true"] : x < 700 ? ["class", "active"] : x < 850 ? ["data-state", "active"] : ["", ""];
      const old = this.marked.get(action);
      if (!name || old === el) return;
      old?.removeAttribute(name);
      el.setAttribute(name, on!);
      this.marked.set(action, el);
    });
  }

  /** Where the last press was. */
  private hand: { on: string; x: number; y: number; t: number } | null = null;
  /**
   * One step of the visitor: its events, and `run` (the app's handler) where the app would listen. `user` makes the
   * runtime's user operation around it, as its own listener, the first on the window, does in a browser. `touch`: by
   * finger. A click that was stopped on its way submits and ticks nothing, as in a browser. `apart`: as there, a click
   * and what the browser makes of it (submit, change) are two operations, each with its event, and so are Enter and the
   * click that comes of it.
   */
  act(st: UserStep, clicks: number, user: (body: () => void, by?: Doing) => void, run: () => void, touch = false, apart = false): void {
    const { doc } = this;
    const { kind, value } = st.ui;
    doc.fresh();
    const el = this.control(st);
    const send = (type: string, more?: Record<string, unknown>, at?: () => void, to = el): boolean => {
      if (doc.hears(type)) return doc.send(to, new UserEvent(type, true, this.loop.now(), more) as unknown as Event, at);
      at?.();
      return true;
    };
    // (every control has a place of its own)
    el.spot = { x: 40 + pct(this.seed, st.ui.target, "x"), y: 40 + pct(this.seed, st.ui.target, "y") };
    const now = this.loop.now();
    const last = this.hand?.on === st.ui.target ? this.hand : null;
    const p = landing(new Rng(hashAll("hand", this.seed, st.ui.target, st.t)), touch, { ...el.spot, w: 60, h: 20 }, last, now - (last?.t ?? 0));
    if (kind !== "key" && kind !== "type") this.hand = { on: st.ui.target, ...p, t: now };
    // (a button that sends no form says so, or everything here would look like one that does)
    if (el.localName === "button" && kind !== "type")
      if (kind === "submit") el.attrs.delete("type");
      else el.attrs.set("type", "button");
    const event = (type: string, more: Record<string, unknown>, target = el) => new UserEvent(type, true, now, { ...more, target }) as unknown as Event;
    const at = { button: 0, clientX: p.x, clientY: p.y };
    const by = touch ? "touch" : "mouse";
    /** The click of a press: the runtime may keep it from the app (true: it did not). */
    const click = (detail: number, pointerType: string, then?: () => void): boolean => {
      const e = event("click", { ...at, detail, pointerType });
      const go = () => {
        if (doc.hears("click")) doc.send(el, e, then);
        else then?.();
      };
      if (apart) user(go, { kind: "click", target: st.ui.target, clicks: detail, e, el });
      else go();
      return !e.defaultPrevented;
    };
    this.acting = true;
    try {
      const field = el.value !== undefined && el.localName !== "button";
      if (kind === "type" || (kind === "key" && value !== "scroll")) {
        // (by keyboard one gets to a button with Tab)
        if (el.localName === "button" && doc.activeElement !== el) {
          send("keydown", { key: "Tab", metaKey: false, ctrlKey: false, altKey: false, isComposing: false }, undefined, doc.activeElement);
          el.focus();
        }
        const last = value ?? "";
        const key = kind === "key" ? last.split("+").at(-1)! : last.length < (el.value ?? "").length ? "Backspace" : last.slice(-1);
        if (field) el.focus();
        const more = { key: key === "Space" ? " " : key, metaKey: last.startsWith("Meta+"), ctrlKey: false, altKey: false, isComposing: false };
        if (kind === "key" && !(el.localName === "button" && /^(Enter|Space)$/.test(last))) return user(() => send("keydown", more, run));
        if (apart && key === "Enter") {
          const e = event("keydown", { ...more, repeat: !!st.held });
          user(() => void doc.send(el, e), { kind: "key", key, target: st.ui.target, e, el });
          if (e.defaultPrevented) return;
        } else send("keydown", more);
      } else if (kind !== "change" || el.type === "checkbox" || el.type === "radio" || (apart && el.localName === "button")) {
        send("pointerdown", { ...at, pointerType: by });
        el.focus();
        send("pointerup", { ...at, pointerType: by });
      }
      const twice = Math.max(1, clicks);
      const box = kind === "change" && el.localName === "input" && (el.type === "checkbox" || el.type === "radio");
      if (apart && (box || kind === "submit")) {
        if (box) el.checked = !el.checked;
        if (!click(twice, by)) return void (box && (el.checked = !el.checked));
        const to = box ? el : el.closest("form") ?? el;
        const e = event(kind, box ? {} : { submitter: el }, to);
        return user(
          () => {
            if (box) send("input");
            if (doc.hears(kind)) doc.send(to, e, run);
            else run();
          },
          { kind, target: st.ui.target, ...(value === undefined ? {} : { value }), e, el: to },
        );
      }
      // (a switch that is a button is pressed, and nothing changes but by the app)
      if (apart && (kind === "click" || kind === "key" || (kind === "change" && el.localName === "button")) && value !== "scroll") {
        this.tab(el, `${st.feature} ${st.action}`);
        return void click(kind === "key" ? 0 : twice, kind === "key" ? "" : by, run);
      }
      user(() => {
        if (kind === "type") {
          const more = { inputType: (value ?? "").length < (el.value ?? "").length ? "deleteContentBackward" : "insertText", data: (value ?? "").slice(-1) };
          el.value = value ?? "";
          send("input", more, run);
        } else if (kind === "change") {
          el.focus();
          if (!box) el.value = value ?? "";
          else if (!apart) {
            el.checked = !el.checked;
            if (!click(twice, by)) return void (el.checked = !el.checked);
          }
          send("input");
          send("change", undefined, run);
        } else if (kind === "submit") {
          if (!apart && !click(twice, by)) return;
          send("submit", { submitter: el }, run, el.closest("form") ?? el);
        } else if (value === "scroll") send("scroll", undefined, run);
        else {
          this.tab(el, `${st.feature} ${st.action}`);
          click(kind === "key" ? 0 : clicks, kind === "key" ? "" : by, run);
        }
      });
    } finally {
      this.acting = false;
    }
  }
}

function same(a: V | string, b: V | string): boolean {
  if (a === b) return true;
  if (typeof a === "string" || typeof b === "string") return false;
  if (a.tag !== b.tag || a.key !== b.key || a.ui !== b.ui || a.paused !== b.paused || a.kids.length !== b.kids.length) return false;
  const [x, y] = [a.at ?? {}, b.at ?? {}];
  const k = Object.keys(x);
  return k.length === Object.keys(y).length && k.every((n) => x[n] === y[n]) && a.kids.every((n, i) => same(n, b.kids[i]!));
}
