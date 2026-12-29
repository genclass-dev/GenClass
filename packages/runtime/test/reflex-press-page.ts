// The page that test/reflex-press-*.test.ts press buttons on: a real (happy-dom) page, a fake server, and a decider that
// skips every second press that can be skipped.
import { reflexFeatures } from "../src/reflex/features.js";
import { SENSES } from "../src/reflex/senses.js";
import type { SitEnv, SubjectSpec } from "../src/situation/env.js";
import { PASSIVE } from "../src/situation/questions.js";
import type { Answer, DecisionProvider, EvaluateRequest, LiveTrace, ModelStatus, ReportEvent } from "../src/types.js";
import { choice, setup, type Setup } from "./helpers.js";

export type PressSpec = Extract<SubjectSpec, { trigger: "press" }>;
export interface Asked { spec: PressSpec; why: string | null; x: Record<string, number> }

/** Answers at once like Reflex, and skips every second press that can be skipped. `merge`: and answers every request that may share an answer with that one. `repeats`: whether each request was a repeat, as far as GenClass can tell. */
export class Skips implements DecisionProvider {
  status: ModelStatus = { state: "ready", model: "skips", gate: { report: 0.6, guard: 0.9, heal: 0.8, profiles: { cautious: { report: 0.7 }, balanced: { report: 0.6 }, eager: { report: 0.4 } } } };
  senses = true;
  asked: Asked[] = [];
  press = true;
  merge = false;
  repeats: boolean[] = [];
  ready = (): Promise<void> => Promise.resolve();
  evaluate = (): Promise<Record<string, Answer>> => Promise.reject(new Error("asked for words"));
  now = (r: EvaluateRequest, l: LiveTrace): Record<string, Answer> => {
    const offered = Object.keys((r.questions.action as { criteria: object } | undefined)?.criteria ?? { [PASSIVE[r.trigger]]: 1 });
    const labels = Object.keys((r.questions.diagnosis as { criteria: object }).criteria);
    let act: string = PASSIVE[r.trigger];
    let dup = false;
    if (r.trigger === "press") {
      const spec = l.spec as PressSpec;
      this.asked.push({ spec, why: spec.can!.skip as string | null, x: reflexFeatures(l.env as SitEnv, spec) as Record<string, number> });
      dup = true;
      if (offered.includes("skip") && this.press) act = "skip";
    } else if (r.trigger === "request") {
      this.repeats.push(!!(reflexFeatures(l.env as SitEnv, l.spec as SubjectSpec) as Record<string, number>)["t.repeat"]);
      if (this.merge && offered.includes("coalesce")) (act = "coalesce"), (dup = true);
    }
    return { diagnosis: choice(dup ? "duplicate" : "expected", labels), action: choice(act, offered) };
  };
}

export interface Page extends Setup { d: Skips; reports: ReportEvent[] }
let open: Page | undefined;
let undo: (() => void)[] = [];
let later = 0;
export function done(): void {
  open?.rt.destroy();
  open = undefined;
  for (const f of undo) f();
  undo = [];
}
export const $ = (sel: string, e: ParentNode = document) => e.querySelector(sel) as HTMLElement;
export const on = (t: EventTarget | string, type: string, f: (e: Event) => void, how?: AddEventListenerOptions) => {
  const el = typeof t === "string" ? $(t) : t;
  el.addEventListener(type, f, how);
  undo.push(() => el.removeEventListener(type, f, how));
};
export function page(html: string, o: Parameters<typeof setup>[0] & { latency?: number } = {}): Page {
  const { latency = 9000, ...rest } = o;
  document.body.innerHTML = html;
  const d = new Skips();
  const s = setup({
    mode: "guard",
    decider: d,
    ...rest,
    observe: { fetch: true, xhr: false, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false, ...o.observe },
    extraGlobal: { crypto: globalThis.crypto, document, MutationObserver, Event, addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window), ...o.extraGlobal },
  } as never);
  s.clock.t = later += 1_000_000;
  s.rt.useSenses(SENSES);
  for (const m of ["GET", "POST", "PUT", "DELETE", "PATCH"]) s.server.on(m, "/api/x", { body: { ok: true }, latency });
  const reports: ReportEvent[] = [];
  s.rt.on("report", (r) => reports.push(r as ReportEvent));
  return (open = { ...s, d, reports });
}
export const at = (el: Element | string, x = 50, y = 50, more: object = {}) => {
  const t = typeof el === "string" ? $(el) : el;
  const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y };
  t.dispatchEvent(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "mouse" }));
  return t.dispatchEvent(new MouseEvent("click", { ...o, detail: 1, ...more }));
};
export const why = (s: Page) => s.d.asked.map((a) => a.why);
