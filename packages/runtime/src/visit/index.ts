// The checks of a visit: bugs that throw nothing and break no rule of the page's looks, but leave a fact that can be
// checked. A button did nothing because of a field nobody sees; what was typed is not what was sent; the page still waits
// for an answer it has had. Each check compares what the visitor did, what the app sent and what the page shows
// (src/visit/notes.ts), with fixed limits. The model is not asked and hears nothing of it, nothing is changed, and what
// somebody typed is never in a finding (docs/runtime/VISUAL.md, "Checks of a visit").
//
// They are part of the chunk that is loaded after the page's first load, and are on wherever `visual` is not off, also
// where the measured checks of the page's looks are left to development hosts: they cost next to nothing.

import { describeElement, ignoredEvent } from "../observe/dom-user.js";
import type { SenseHost } from "../reflex/sense.js";
import type { Read, Sent } from "../reflex/writes.js";
import { isRead, type OpRec } from "../trace/ops.js";
import type { CheckKind, UserAction, VisualOptions } from "../types.js";
import { normalizePath } from "../util.js";
import { hostFor } from "../visual/bridge.js";
import { selectorOf, type Win } from "../visual/measure.js";
import { toFinding } from "../visual/report.js";
import { pressCovered } from "./covered.js";
import { enterRemoves } from "./enter.js";
import { formRefused } from "./forms.js";
import { choiceIgnored } from "./ignored.js";
import { fieldsLinked } from "./linked.js";
import { requestMalformed } from "./malformed.js";
import { Notes, textOf, type Check, type Found, type Scope } from "./notes.js";
import { valueChanged } from "./sent.js";
import { oldChoiceSent } from "./stale.js";
import { sentAgain } from "./twice.js";
import { typing } from "./typing.js";
import { undoIgnored } from "./undone.js";

export const CHECKS: Check[] = [formRefused, pressCovered, undoIgnored, enterRemoves, sentAgain, requestMalformed, valueChanged, typing, fieldsLinked, oldChoiceSent, choiceIgnored];

/** Findings of one kind on a page load, and of all kinds. */
const OF_KIND = 5;
const IN_ALL = 30;
/** What most checks go by: it is there, or it is not. */
const NONE = { value: 0, unit: "cases", source: "facts" };

export class Visit {
  readonly notes: Notes;
  private stops: (() => void)[] = [];
  private told = new Set<string>();
  private of = new Map<CheckKind, number>();
  private n = 0;
  private readonly host;

  constructor(h: SenseHost, rt: unknown, private readonly o: VisualOptions = {}, checks = CHECKS) {
    this.notes = new Notes(h);
    this.host = hostFor(rt, describeElement, normalizePath);
    // what the page had asked for before this code was here; the good answers are kept for `serve_cached`
    for (const op of h.env.ops.byId.values())
      if (isRead(op.method!)) this.notes.sent({ op, req: op, text: () => textOf((rt as { cache: { peek(id?: string): { body?: unknown } | undefined } }).cache.peek(op.identity)?.body) } as unknown as Sent);
    for (const c of checks) if (c.kinds.some((k) => this.wants(k))) this.start(c);
  }

  private wants = (k: CheckKind): boolean => this.o.checks?.[k] !== false;

  private start(c: Check): void {
    const { notes } = this;
    const { clock } = notes.host;
    const mine: (() => void)[] = [];
    let dead = false;
    const end = (): void => {
      dead = true;
      for (const f of mine.splice(0)) f();
    };
    const safe =
      <A extends unknown[]>(f: (...a: A) => void) =>
      (...a: A): void => {
        if (dead) return;
        try {
          f(...a);
        } catch {
          end();
        }
      };
    const s: Scope = {
      notes,
      get now() {
        return clock.now();
      },
      on: (what, f) => void mine.push(notes.on(what, safe(f) as never)),
      listen: (type, f) => {
        const g = notes.host.global as unknown as EventTarget;
        const l = safe((e: Event) => void (ignoredEvent(e) || f(e)));
        g.addEventListener?.(type, l, { capture: true, passive: true });
        mine.push(() => g.removeEventListener?.(type, l, true));
      },
      after: (ms, f) => {
        const t = clock.setTimeout(safe(f), ms);
        return () => clock.clearTimeout(t);
      },
      during: (ms, f, near) => notes.during(ms, safe(f), near),
      tell: (f) => this.tell(f),
    };
    this.stops.push(end);
    safe(() => {
      const stop = c.start(s);
      if (stop) mine.push(stop);
    })();
  }

  private tell(f: Found): void {
    const { host } = this;
    const win = host.global as unknown as Win & Window;
    if (!this.wants(f.kind) || !host.active() || host.mode() === "off") return;
    const el = f.el?.isConnected ? f.el : null;
    const { selector, structural } = el ? selectorOf(el, win) : { selector: "page", structural: false };
    if (el && (this.o.ignore ?? []).some((q) => within(el, q))) return;
    const route = host.route();
    const key = `${f.kind}|${f.key ?? selector}|${route}`;
    const n = this.of.get(f.kind) ?? 0;
    if (this.told.has(key) || n >= OF_KIND || this.n >= IN_ALL) return;
    this.told.add(key);
    this.of.set(f.kind, n + 1);
    // (an app may write what somebody typed into a path or a label)
    const typed = [...this.notes.typed.values()].flatMap((x) => x.was).filter((v) => v.trim().length > 3).sort((a, b) => b.length - a.length);
    const clean = (t: string): string => typed.reduce((t, v) => t.replaceAll(v, "…").replaceAll(encodeURIComponent(v), "…"), t);
    const media = (q: string): boolean => !!(win as Window).matchMedia?.(q).matches;
    host.report(
      toFinding(
        { kind: f.kind, el, key, severity: f.severity ?? "high", measured: f.measured ?? {}, threshold: f.threshold ?? NONE, text: clean(f.text), ...(f.fix ? { fixText: f.fix } : {}), ...(f.details ? { details: f.details.map(clean) } : {}) },
        {
          id: `v${++this.n}`,
          at: host.clock.now(),
          route,
          scheme: media("(prefers-color-scheme: dark)") ? "dark" : "light",
          viewport: { w: win.innerWidth || 0, h: win.innerHeight || 0 },
          coarse: media("(pointer: coarse)"),
          tier: "full",
          target: el ? clean(describeElement(el)) : "page",
          selector,
          structural,
        },
      ),
      true,
    );
  }

  /** The visitor did something (the runtime tells before the app hears of it). */
  did(op: OpRec, a: UserAction, e?: Event, el?: Element | null): void {
    this.safe(() => this.notes.did(op, a, e, el));
  }
  sent(s: Sent | Read): void {
    this.safe(() => this.notes.sent(s));
  }
  failed(op: OpRec, answer: Response): void {
    this.safe(() => this.notes.failed(op, answer));
  }

  private safe(f: () => void): void {
    try {
      f();
    } catch {
      this.off();
    }
  }

  off(): void {
    for (const f of this.stops.splice(0)) f();
    this.notes.off();
  }
}

function within(el: Element, q: string): boolean {
  try {
    return !!el.closest(q);
  } catch {
    return false;
  }
}
