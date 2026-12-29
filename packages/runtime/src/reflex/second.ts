// The second press of a double click. It makes the app do everything twice: two orders, a like that is taken back, two
// rows. At the level of requests that is too late: the second one often asks for the opposite of the first, or comes when
// the first is already answered. So it is asked at the press itself, in the first listener of the window, before anything
// of the app hears of it:
//
//   skip    the event ends here, and its default action with it. No click handler of the app hears of it.
//
// It is asked only about a press less than 0.3 s after the one before, on the same control or on what stands in its place
// now (the row below moved up), with nothing else done in between, and only when that one made the app send something: a
// write, or, where the button sends a form or says that it orders, pays or sends, anything.
// Faster than that nobody has read what the page says since, so the second press can hardly be an answer to it; it may
// still be meant (+1, +1), and that is what the model weighs.
//
// A later press is asked about in one case only: nothing seems to happen, and the visitor presses again (docs/runtime/
// REFLEX-NEXT.md). That is less than 2.5 s after the first, while something it made the app send still has no answer (a
// write, or what the app reads after one) and none has failed, with nothing skipped since, and while nothing the visitor can
// see has changed since the first (press.ts): who sees the next post to approve, or "Listening…", presses for that. And only on
// a button that sends a form or says that it is done once: not on what is on or off, counts, steps, undoes, or says anything else. Any other later press is heard, whatever the first one does: somebody who
// presses "Pay" again when it has failed has a reason to. (Two equal writes of such presses are reported,
// src/observe/cache.ts, never held or merged.) A key that is held down is one press, however long.
//
// It is asked once: a press that is heard goes on as if nobody had asked, and one that is skipped is gone, whatever
// becomes of the first one. Nothing here ever presses anything. Pressing again always works: at most two presses in a row
// are skipped, and once the visitor pressed again after that, this control is left alone.
//
// What is known is told to the model as numbers (`k.`). Where a second press surely means something of its own, `can.skip`
// says why it cannot be skipped. The page around the control is not looked at: measured on 9,700 second presses it told
// the model nothing more. This file gathers numbers and carries out what the model chose. It decides nothing (AGENTS.md
// rule 2).
//
// One press tells several events: keydown, click and submit; a click on a label and one on its checkbox. They are one.
// Times are the visitor's (src/trace/acts.ts): a busy page hears of a press late, and that says nothing about the press.

import { opLabel } from "../situation/describe.js";
import type { SubjectSpec } from "../situation/env.js";
import type { OpRec } from "../trace/ops.js";
import type { UserAction } from "../types.js";
import { eventTime } from "../trace/acts.js";
import { around, counted, isKey, plain, ROW, SET, STATES, WAIT, wordsOn } from "./control.js";
import { words } from "./press.js";
import { guard, hit, isWrite, lg, type Put, type Sense, type SenseHost } from "./sense.js";

/** A press that may be the one before it once more. */
export interface SecondPress {
  /** The user op of the press before it, the last one the app heard. */
  first: OpRec;
  /** The requests that one has caused so far, answered or not. */
  sent: OpRec[];
  /** The user ops of this press; the form that its click sends comes later. */
  ids: Set<number>;
  /** On the same control, or on what stands in its place now: another one, or the same drawn anew. */
  same: "element" | "place";
  el: Element;
  event: Event;
  sentence: string;
  subject: string;
  /** (`k.` in the model's input; what is not known is left out) */
  numbers: Record<string, number | boolean | undefined>;
}

/** From here on it is a press of its own: nobody presses twice by accident so slowly, and there was time to look. */
const TWICE_MS = 300;
/** Up to here a press can be an impatient one: the first is still being worked on, and the page shows nothing of it. */
const SLOW_MS = 2500;
/** Sooner for what is on or off: people flick a switch and see it move, and a flick that is lost leaves it the wrong way round. */
const FLICK_MS = 200;
const FLICKS = "input[type=checkbox],[role=checkbox],[role=switch]";
/** So many presses in a row can be skipped. */
const SKIPS = 2;
/** Presses with less than this between them are one run: a stepper, a keypad. */
const RUN_MS = 900;
const PAUSE_MS = 5000;
/** A request that nobody caused belongs to the press this shortly before it (React may send it in a task of its own). */
const LOOSE_MS = 300;
/** A button that goes down for so long is held: a menu, a selection. */
const HELD_MS = 400;
/** The pointer has not moved (px); a finger never hits the same spot. */
const STILL = 12;
const TOUCH = 24;
const DRAG = 8;
/** A button that went down further away than this is about something else. */
const AIM = 60;
const MAX_IDS = 2000;
const MAX_KINDS = 50;
const MAX_PAIRS = 6;

/** Pressing these twice means something of its own, or nothing the app hears of. */
const UNFIT = "select,textarea,summary,canvas,video,audio,[contenteditable]:not([contenteditable=false]),[role=slider],[role=textbox],[role=spinbutton],[role=combobox]";
const PRESSED = /^(button|submit|reset|image|checkbox|radio)$/;
/** These do one thing, wherever they are hit; these too, but there may be something else in them (a card with a heart). */
const ONE = "button,label,input:not([type=image])";
const WHOLE = `a,[role=button],[role=link],[role=menuitem],${SET}`;
/** What goes on without the visitor: what the app sends as it hears of these, no press has asked for. */
const RUNS = ["timeupdate", "progress", "ended", "scroll", "resize"];
const HEARS = ["pointerdown", "pointerup", "pointercancel", "wheel", "keydown", "popstate", "blur", ...RUNS];
const ALONE = /^(Enter|Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn)$/;

/** What a label says, as flags for the model (never sent): one step further, or back. */
const STEP =
  /\b(next|prev(ious)?|more|another|forward|back|siguiente|anterior|m[aá]s|suivant|pr[eé]c[eé]dent|plus|weiter|zur[uü]ck|n[aä]chste[rs]?|vorherige[rs]?|mehr|pr[oó]xim[oa]|mais|successiv[oa]|precedente|altr[oi]|volgende|vorige|meer)\b|下一|上一|更多|次へ|前へ|もっと|다음|이전|더 ?보기|далее|назад|ещё|еще|التالي|السابق|المزيد|अगला|पिछला|और/i;
/** What nobody wants done twice in a row (an order, a message), and what is pressed again and again (one more of it). */
const ONCE =
  /\b(orders?|check ?out|pay|purchase|buy now|book|reserve|submit|send|post|publish|confirm|sign (in|up|out)|log ?(in|out)|upload|import|export|download|save|create|refund|request|report|apply|enrol+|register|finish|complete|refresh|reload|sync|print|subscribe|transfer|bestellen|(be)?zahlen|kaufen|senden|absenden|speichern|buchen|best[aä]tigen|anmelden|abmelden|hochladen|commander|payer|envoyer|enregistrer|r[eé]server|valider|confirmer|publier|actualiser|pedir|pagar|enviar|guardar|reservar|confirmar|comprar|publicar|actualizar|salvar|atualizar|ordina|paga|invia|salva|prenota|conferma|aggiorna|bestel|betaal|betalen|verstuur|opslaan|boeken|bevestig(en)?)\b|下单|下單|付款|支付|购买|購買|提交|发送|發送|保存|儲存|确认|確認|预订|刷新|注文|購入|送信|予約|更新|주문|결제|구매|보내기|저장|예약|확인|새로 ?고침|заказать|оплатить|купить|отправить|сохранить|подтвердить|обновить|اطلب|ادفع|إرسال|حفظ|تأكيد|भेजें|सहेजें|भुगतान|ऑर्डर/i;
const COUNT =
  /\b(add|one|inc(rease)?|dec(rease)?|plus|minus|raise|lower|up|down|left|right|higher|louder|quieter|faster|slower|longer|shorter|earlier|later|bid|(up|down)?vote|clap|cheer|bump|boost|nudge|advance|zoom|agregar|a[nñ]adir|sumar|subir|bajar|ajouter|augmenter|diminuer|hinzuf[uü]gen|erh[oö]hen|verringern|h[oö]her|niedriger|adicionar|aumentar|diminuir|aggiungi|aumenta|diminuisci|toevoegen|verhogen|verlagen)\b|[↑↓▲▼▴▾⬆⬇👏]|添加|增加|减少|減少|追加|増やす|減らす|추가|늘리기|줄이기|добавить|увеличить|уменьшить|إضافة|जोड़ें/iu;
const UNDO = /\b(undo|redo|deshacer|rehacer|annuler|r[eé]tablir|r[uü]ckg[aä]ngig|wiederholen|desfazer|refazer|annulla|ripeti|ongedaan|opnieuw)\b|撤[销銷]|重做|元に戻す|やり直|실행 ?취소|다시 ?실행|отменить|повторить|تراجع|पूर्ववत/i;
/** The button that sends a form. */
const sendsForm = (c: Element): boolean => /^(INPUT|BUTTON)$/.test(c.nodeName) && (c as HTMLButtonElement).type === "submit" && !!(c as HTMLButtonElement).form;

const good = (o: OpRec): boolean => o.end !== undefined && o.status === "ok" && !(typeof o.code === "number" && o.code >= 400);
const bad = (o: OpRec): boolean => o.end !== undefined && !good(o);
/** The label in `button "Save"`. */
export const labelOf = (target = ""): string => /"(.*)"$/s.exec(target)?.[1] ?? "";
const BUSY = "[aria-busy=true],[aria-disabled=true]";
/** On or off, before this press: a box is ticked by the time its own click is heard. */
const stateOf = (c: Element, own: boolean, again: boolean): string => {
  const { type, checked } = c as HTMLInputElement;
  const box = c.nodeName !== "INPUT" ? "" : type === "checkbox" ? checked !== own : type === "radio" && (own ? again : checked);
  return `${box}${STATES.map((k) => c.getAttribute(k) ?? "").join()}`;
};
const inside = (c: Element, x: number, y: number): boolean => {
  const r = c.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};

/** The request that says most about a press: its first write, else its first request. */
export const mainOf = (sent: OpRec[]): OpRec | undefined => sent.find(isWrite) ?? sent[0];

/** A press the app heard. */
interface Hit {
  /** When the visitor did it. */
  at: number;
  op: OpRec;
  /** Its events' user ops, and the first of them. */
  ids: Set<number>;
  from: number;
  ev: Event;
  /** What was pressed, and the control it stands for (a label's checkbox, a form's button). */
  el: Element;
  c: Element;
  /** The innermost part that was hit. */
  on: EventTarget | null;
  target: string;
  label: string;
  /** The words on it. */
  text: string;
  /** What it is called when it is counted. */
  name: string;
  state: string;
  look: string;
  key: boolean;
  touch: boolean;
  x: number;
  y: number;
  scroll: number;
  kind: Kind;
  submitted: boolean;
  /** Presses skipped since. */
  skips: { at: number; n: number } | null;
  sent?: OpRec[];
  /** The press it repeated. */
  prev?: OpRec[] | undefined;
}

/** All controls that say the same, on this page. */
interface Kind {
  n: number;
  at: number;
  run: number;
  most: number;
  gaps: number[];
  /** How often it was pressed twice at once, and no more than twice. */
  twice: number;
  /** The visitor pressed one again after a skip, and the app heard it. */
  meant?: boolean;
  /** Quick repeats the app heard: the requests of both. */
  pairs: [OpRec[], OpRec[]][];
}

export class Second implements Sense {
  private dead = false;
  private last: Hit | null = null;
  /** Enter went down, and what it does has not come yet. */
  private key: { op: OpRec; e: KeyboardEvent; on: EventTarget | null } | null = null;
  /** The button went down, and the operations from then on. */
  private down: { x: number; y: number; at: number; type: string; from: number; on: Node | null } | null = null;
  /** Since when the visitor is in a frame or in another window. */
  private away: number | null = null;
  /** The key that is held down belongs to a press that was skipped. */
  private held = false;
  private kept = false;
  /** The control whose press was skipped last, while the visitor has done nothing else: its next press is meant, whenever it comes. */
  private missed: Kind | null = null;
  /** The last of RUNS, and what the app sent as it heard of one. */
  private runs: Event | null = null;
  private readonly unasked = new WeakSet<OpRec>();
  private readonly offOps: () => void;
  private timer: unknown = null;
  private readonly kinds = new Map<string, Kind>();
  /** All presses so far, and how many of them came twice (some people double-click everything). */
  private all = 0;
  private twice = 0;

  /** `press`: knows whether the visitor saw anything change since a press. */
  constructor(readonly host: SenseHost, private readonly press?: { still(op: OpRec): boolean }) {
    const g = host.global as unknown as EventTarget;
    if (g.addEventListener) for (const t of HEARS) g.addEventListener(t, this.pointer, { capture: true, passive: true });
    this.offOps = host.env.events.onEvent((e) => {
      const o = e.kind === "op.start" && this.runs?.eventPhase ? host.env.ops.get(e.op!) : undefined;
      if (o) this.unasked.add(o);
    });
  }

  off(): void {
    this.dead = true;
    for (const t of HEARS) (this.host.global as unknown as EventTarget).removeEventListener?.(t, this.pointer, true);
    this.offOps();
    this.forget();
  }

  /** Nothing is kept from the app any more, not even what the same key still does (paused, observe). */
  release(): void {
    this.held = false;
  }

  /** When the visitor did it. */
  private when(e: Event): number {
    return eventTime(e, this.host.clock.now());
  }

  /** What else the visitor does: who has scrolled, dragged, gone back or typed in between presses anew. */
  private pointer = (e: Event): void => void guard(this, () => this.other(e));
  private other(e: Event): void {
    const h = this.last;
    const { type } = e;
    if (RUNS.includes(type)) {
      // (an event holds what it is about: a list that has long left the page)
      if (!this.runs) this.host.clock.afterTask(() => (this.runs = null));
      return void (this.runs = e);
    }
    // (a button went down somewhere else, and no click came of it: it did its work without one)
    if (/down$/.test(type) && this.down && h && !h.c.contains(this.down.on)) this.forget();
    // (the window's own: what an element loses comes by here too)
    if (type === "blur") return void ((e.target as Node | null)?.nodeType || (this.away ??= this.when(e)));
    // (apps close a dialog that way as they hear the press)
    if (type === "popstate") return void (h && this.ago(undefined, h.op) >= TWICE_MS && this.forget());
    if (type === "keydown") {
      const { key } = e as KeyboardEvent;
      const f = hit(e) as HTMLInputElement | null;
      const press = key === " " ? !f?.isContentEditable && (!/^(INPUT|TEXTAREA)$/.test(f?.nodeName ?? "") || PRESSED.test(f!.type)) : ALONE.test(key);
      return void (press || this.forget());
    }
    const p = e as PointerEvent;
    const off = (q: { x: number; y: number } | null) => (q ? Math.abs(p.clientX - q.x) + Math.abs(p.clientY - q.y) : 0);
    if (type === "pointerdown") {
      const on = hit(e) as Node | null;
      this.down = { x: p.clientX, y: p.clientY, at: this.when(e), type: p.pointerType, from: this.host.env.ops.peekNextId, on: on?.nodeType ? on : null };
      // (the right button; somewhere else)
      if (p.button > 0 || (h && off(h) > AIM && !h.c.contains(this.down.on))) this.forget();
    } else if (type !== "pointerup" || off(this.down) > DRAG) this.forget();
  }

  /** What comes next is no second press of the last one. */
  private forget(): void {
    this.settle();
    this.last = this.key = null;
    this.host.clock.clearTimeout(this.timer);
  }

  /** The visitor does something else now. */
  private leave(): void {
    this.missed = null;
    this.forget();
  }

  /** A repeat the app heard counts for its kind of control. */
  private settle(): void {
    const h = this.last;
    if (!h?.prev) return;
    h.kind.pairs = [...h.kind.pairs, [h.prev, (h.sent ??= this.sentBy(h))] as [OpRec[], OpRec[]]].slice(-MAX_PAIRS);
    h.prev = undefined;
  }

  /** The visitor did something, and the app has not heard of it yet. True: it never will. */
  heard(op: OpRec, a: UserAction, e: Event, el: Element | null | undefined): boolean {
    if (this.dead) return false;
    this.kept = false;
    guard(this, () => this.hear(op, a, e, el ?? null));
    return this.kept;
  }

  private hear(op: OpRec, a: UserAction, e: Event, el: Element | null): void {
    let h = this.last;
    if (a.kind === "key" && a.key === "Enter") {
      // (one that did nothing we know of was something else the visitor did)
      if (this.key) this.forget();
      this.key = { op, e: e as KeyboardEvent, on: hit(e) };
      if (!this.key.e.repeat) this.held = false;
      return;
    }
    if (a.kind === "change" && h && el && this.control(el) === h.c) return void h.ids.add(op.id);
    if ((a.kind !== "click" && a.kind !== "submit") || !el) return this.leave();
    if (h && this.part(h, a, e, el)) return void h.ids.add(op.id);
    const m = e as PointerEvent;
    // by keyboard: a click without a pointer, or a form that Enter sends
    const byKey = a.kind === "submit" || !(m.detail > 0);
    const typed = byKey ? this.key : null;
    const f = typed?.on as HTMLInputElement | null | undefined;
    // (Enter pressed on it, or in a field of its form)
    const key = f && (el.contains(f) || (f.form && f.form === (el as HTMLButtonElement).form)) ? typed : null;
    // the app sends the form itself
    if (a.kind === "submit" && !key) return;
    if (this.key && !key) {
      this.forget();
      h = null;
    }
    this.key = null;
    const down = byKey ? null : this.down;
    this.down = null;
    const at = this.host.env.when(key?.op ?? op);
    // (back from a frame or another window)
    if (h && this.away !== null && at - this.away >= TWICE_MS) {
      this.forget();
      h = null;
    }
    this.away = null;
    if (m.ctrlKey || m.metaKey || m.shiftKey || m.altKey || (down && Math.abs(m.clientX - down.x) + Math.abs(m.clientY - down.y) > DRAG)) return this.leave();
    const c = this.control(a.kind === "submit" ? submits(el as HTMLFormElement, e) : el);
    if (key?.e.repeat && this.held) return this.stop(e, [op, key.op]);
    if (around(c, UNFIT) || (c.nodeName === "INPUT" && !PRESSED.test((c as HTMLInputElement).type))) return this.leave();
    const target = a.kind === "submit" || !a.target ? `${c.nodeName.toLowerCase()} "${words(c).slice(0, 40)}"` : a.target;
    const label = labelOf(target);
    const name = plain(label) || target;
    const on = hit(e);
    const now: Hit = {
      at,
      op,
      ids: new Set(key ? [key.op.id, op.id] : [op.id]),
      from: key?.op.id ?? op.id,
      ev: e,
      el,
      c,
      on,
      target,
      label,
      text: wordsOn(c),
      name,
      state: stateOf(c, on === c, h?.c === c),
      look: c.getAttribute("class") ?? "",
      key: byKey,
      touch: /touch|pen/.test(down?.type || m.pointerType),
      x: byKey ? NaN : m.clientX,
      y: byKey ? NaN : m.clientY,
      scroll: Number(this.host.global.scrollY) || 0,
      kind: this.kindOf(name),
      submitted: a.kind === "submit",
      skips: null,
    };
    if (h) this.ask(h, now, key, down);
    if (this.kept) return;
    this.settle();
    const k = now.kind;
    // (whatever it says by then: its next name too)
    if (h && now.prev ? h.skips || h.kind.meant : this.missed === k) (h ?? now).kind.meant = k.meant = true;
    this.missed = null;
    const gap = at - k.at;
    k.n++;
    this.all++;
    k.run = gap <= RUN_MS ? k.run + 1 : 1;
    k.most = Math.max(k.most, k.run);
    if (k.run === 2 && gap <= TWICE_MS) this.double(k, 1);
    else if (k.run === 3 && k.gaps.at(-1)! <= TWICE_MS) this.double(k, -1); // (it is being counted)
    if (gap <= PAUSE_MS) k.gaps = [...k.gaps, gap].slice(-20);
    k.at = at;
    this.last = now;
    const { clock } = this.host;
    clock.clearTimeout(this.timer);
    this.timer = clock.setTimeout(() => this.last === now && this.forget(), SLOW_MS);
  }

  private double(k: Kind, n: number): void {
    k.twice += n;
    this.twice += n;
  }

  /** Another event of the press before: what its click sends, a label's click on its control, what the app clicks as it hears it. */
  private part(h: Hit, a: UserAction, e: Event, el: Element): boolean {
    if (a.kind === "click" && h.el.nodeName === "LABEL" && (h.el as HTMLLabelElement).control === el) return !!(h.el = el);
    // (the app is still hearing of it)
    if (h.ev.eventPhase) return true;
    if (a.kind === "click") return false;
    if (h.submitted || this.key) return false;
    const by = (e as SubmitEvent).submitter;
    return (h.submitted = by ? by === h.c : (h.c as HTMLButtonElement).form === el);
  }

  private control(el: Element): Element {
    return (el.nodeName === "LABEL" && (el as HTMLLabelElement).control) || el;
  }

  private kindOf(name: string): Kind {
    let k = this.kinds.get(name);
    if (!k) {
      // (what the visitor showed us he means is not forgotten)
      const old = this.kinds.size >= MAX_KINDS && [...this.kinds].find(([, x]) => !x.meant);
      if (old) this.kinds.delete(old[0]);
      this.kinds.set(name, (k = { n: 0, at: -Infinity, run: 0, most: 0, gaps: [], twice: 0, pairs: [] }));
    }
    return k;
  }

  private sentBy(h: Hit): OpRec[] {
    const { ops } = this.host.env;
    const out: OpRec[] = [];
    for (let id = h.from + 1, end = Math.min(ops.peekNextId, id + MAX_IDS); id < end; id++) {
      const o = ops.get(id);
      if (!o?.method || (o.genclass && !(o.attempt > 1)) || o.scope?.crossOrigin) continue;
      if (this.led(h, o)) out.push(o);
    }
    return out;
  }
  private led(h: Hit, o: OpRec): boolean {
    const u = this.host.env.ops.userOf(o);
    return u ? h.ids.has(u.id) : o.cause === undefined && !this.unasked.has(o) && this.ago(o, h.op) <= LOOSE_MS;
  }

  /** The user ops of the last press, when that is what made the app send this. */
  by(o: OpRec): Set<number> | undefined {
    const h = this.last;
    return h && this.led(h, o) ? h.ids : undefined;
  }

  /** The pointer has not moved. */
  private still(h: Hit, n: Hit): boolean {
    return h.key || n.key || Math.abs(n.x - h.x) + Math.abs(n.y - h.y) <= (n.touch ? TOUCH : STILL);
  }

  /** On one thing, if it is the same (a drawing, a map, a card with more in it: where it was hit says which). */
  private aimed(h: Hit, n: Hit): boolean {
    return this.still(h, n) || n.c.matches(ONE) || (n.on === h.on && n.c.matches(WHOLE));
  }

  /** The same control, or what stands in its place now; undefined: something else. */
  private where(h: Hit, n: Hit): SecondPress["same"] | undefined {
    if (n.c === h.c) return this.aimed(h, n) ? "element" : undefined;
    const left = !h.c.isConnected;
    if (h.key || n.key) return h.key && n.key && left ? "place" : undefined;
    if (!this.still(h, n) || Math.abs(n.scroll - h.scroll) > STILL) return undefined;
    // (the pointer went from one small button to the next)
    return !left && inside(h.c, h.x, h.y) && !inside(h.c, n.x, n.y) ? undefined : "place";
  }

  /** Why this press surely means something of its own, as far as the visitor's hand tells. */
  private own(h: Hit, n: Hit, key: Second["key"], down: Second["down"]): string | null {
    const { ops } = this.host.env;
    for (let id = down ? down.from : key ? key.op.id + 1 : n.op.id; id < n.op.id; id++) {
      const o = ops.get(id);
      if (o?.method && !o.genclass && (o.cause === undefined || o.cause === key?.op.id || h.ids.has(o.cause))) return "the app has acted on this press already";
    }
    if (down && n.at - down.at >= HELD_MS) return "it was held down";
    if (!n.key && (n.ev as MouseEvent).detail === 2 && !n.c.matches(`input,${ONE},${WHOLE}`)) return "a double click may open it";
    return isKey(n.c) ? "it is a key" : null;
  }

  private ask(h: Hit, n: Hit, key: Second["key"], down: Second["down"]): void {
    const { env } = this.host;
    const gap = n.at - h.at;
    const repeat = !!key?.e.repeat;
    if (gap < 0 || (!repeat && (h.skips?.n ?? 0) >= SKIPS)) return;
    const flick = n.c.matches(FLICKS);
    const slow = !repeat && n.at - (h.skips?.at ?? h.at) >= (flick ? FLICK_MS : TWICE_MS);
    if (slow && (flick || h.skips || gap >= SLOW_MS || n.state !== h.state || n.text !== h.text || n.label !== h.label || !settles(n))) return;
    const same = this.where(h, n);
    if (!same) return;
    const sent = (h.sent = this.sentBy(h));
    if (slow && !(sent.some(isWrite) && sent.some((o) => o.end === undefined) && !sent.some(bad) && this.press?.still(sent.find(isWrite)!))) return;
    const open = !!h.op.chainWrites && [...env.ops.inFlight].some((o) => h.ids.has(o.root!));
    if (!sent.length && !open) return;
    n.prev = sent;
    const words = h.label !== n.label || h.text !== n.text;
    const busy = (words && (WAIT.test(n.label) || WAIT.test(n.text))) || !!around(n.c, BUSY);
    const writes = sent.filter(isWrite);
    // ("Next month", twice: nothing is done twice. An order may well read something first, and so may a dialog that then
    // stands under the pointer with a button of its own)
    if (same === "element" && sent.length && !writes.length && !sendsForm(n.c) && !ONCE.test(n.label)) return;
    // what the visitor waits for
    const asked = writes.length ? writes : sent;
    const no = n.kind.meant || h.kind.meant
      ? "the visitor pressed again after an ignored press"
      : sent.some((o) => o.scope?.protected)
        ? "protected"
        : asked.some(bad)
          ? "the first press failed"
          : this.own(h, n, key, down);
    const main = mainOf(sent);
    const what = main ? `sent ${opLabel(main)}${sent.length > 1 ? ` and ${sent.length - 1} more` : ""}, ${main.end === undefined ? "still on its way" : bad(main) ? "which failed" : `answered ${Math.round(this.ago(n.op, main.end))} ms ago`}` : "is still being worked on";
    const press2: SecondPress = {
      first: h.op,
      sent,
      ids: n.ids,
      same,
      el: n.c,
      event: n.ev,
      subject: `second press of ${n.target}`,
      sentence: `The press of ${h.target} ${Math.round(gap)} ms before ${what}.`,
      numbers: this.numbers(h, n, { gap, slow, same, sent, writes, main, repeat, key: !!key, words, busy }),
    };
    const effect = same === "element" ? `Did not pass on the second press of ${n.target} ${Math.round(gap)} ms after the first` : `Did not pass on a press of ${n.target} ${Math.round(gap)} ms after the press of ${h.target}, whose place it had taken`;
    this.host.trigger?.(
      { trigger: "press", op: n.op, press2, can: { skip: no } },
      {
        passive: () => undefined,
        run: (action) => {
          if (action !== "skip") throw new Error(`unsupported action ${action}`);
          this.stop(n.ev, key ? [n.op, key.op] : [n.op]);
          this.held = !!key;
          h.skips = { at: h.skips?.at ?? n.at, n: (h.skips?.n ?? 0) + 1 };
          this.missed = n.kind;
          if (gap <= TWICE_MS && h.skips.n === 1) this.double(n.kind, 1);
          return { changed: `${effect}.` };
        },
      },
    );
  }

  /** The event ends here, and nobody takes its ops for something the visitor did. */
  private stop(e: Event, ops: OpRec[]): void {
    e.stopImmediatePropagation();
    e.preventDefault();
    this.kept = true;
    for (const o of ops) {
      o.kind = "genclass";
      o.genclass = o.skipped = true;
      o.name = `ignored ${o.name}`;
    }
  }

  /** How long before `y` something was, for the visitor. */
  private ago(y: OpRec | undefined, x: OpRec | number): number {
    const { env } = this.host;
    return Math.max(0, env.when(y) - env.when(x));
  }

  private numbers(
    h: Hit,
    n: Hit,
    x: { gap: number; slow: boolean; same: SecondPress["same"]; sent: OpRec[]; writes: OpRec[]; main: OpRec | undefined; repeat: boolean; key: boolean; words: boolean; busy: boolean },
  ): SecondPress["numbers"] {
    const { gap, sent, writes, main } = x;
    const { c, label } = n;
    const k = n.kind;
    const done = sent.filter((o) => o.end !== undefined);
    const mid = [...k.gaps].sort((a, b) => a - b)[k.gaps.length >> 1];
    const nth = n.at - k.at <= RUN_MS ? k.run + 1 : 1;
    const role = c.getAttribute("role") ?? "";
    const type = c.nodeName === "INPUT" || c.nodeName === "BUTTON" ? (c as HTMLInputElement).type : "";
    const says = main && writes.length ? this.host.says?.(main) : undefined;
    return {
      // the press
      gap: lg(gap),
      // (only then there at all: what is known of quick presses stays as it is)
      slow: x.slow || undefined,
      clicks: n.key ? undefined : (n.ev as MouseEvent).detail,
      key: n.key,
      enter: x.key,
      hold: x.repeat,
      touch: n.key ? undefined : n.touch,
      moved: n.key || h.key ? undefined : lg(Math.hypot(n.x - h.x, n.y - h.y)),
      el: x.same === "element",
      skips: h.skips?.n ?? 0,
      // what the first one sent
      sent: sent.length,
      writes: writes.length,
      flying: sent.length - done.length,
      failed: done.filter(bad).length,
      saved: main?.end === undefined ? undefined : good(main),
      done: done.length ? lg(this.ago(n.op, Math.max(...done.map((o) => o.end!)))) : undefined,
      by: says?.by,
      sets: says?.sets,
      wrote: lg(h.op.chainWrites ?? 0),
      // what it says and shows now that it did not at the first press
      num: counted(h.text, n.text),
      text: x.words,
      busy: x.busy,
      on: n.state !== h.state,
      look: n.look !== h.look,
      // how this control is used on this page
      n: lg(k.n),
      mid: mid === undefined ? undefined : lg(mid),
      run: k.most,
      nth,
      // (who counts keeps a pace)
      beat: nth > 2 ? Math.abs(Math.log(Math.max(1, gap) / Math.max(1, k.gaps.at(-1)!))) : undefined,
      kept: k.pairs.filter((p) => p.every((l) => l.length > 0 && l.every(good))).length,
      // how often this visitor presses other controls twice
      twice: (this.twice - k.twice) / (this.all - k.n + 3),
      // what it is
      submit: sendsForm(c),
      button: role === "button" || c.nodeName === "BUTTON" || (c.nodeName === "INPUT" && !/checkbox|radio/.test(type)),
      link: c.nodeName === "A",
      check: /checkbox|switch/.test(type + role),
      pick: /radio|option|tab|menuitem/.test(type + role),
      row: !!around(c, ROW),
      // what it says
      plus: /^\s*[+＋➕]/.test(label) || /^[+＋➕]/.test(n.text),
      minus: /^\s*[-−–➖]/.test(label) || /^[-−–➖]/.test(n.text),
      digit: /^\s*\p{Nd}{1,2}\s*$/u.test(label),
      step: STEP.test(label),
      undo: UNDO.test(label),
      once: ONCE.test(label),
      count: COUNT.test(label),
      mute: !/[\p{L}\p{N}]/u.test(label),
    };
  }

  features(s: SubjectSpec, _now: number, put: Put): void {
    if (s.trigger === "press") for (const k in s.press2.numbers) put(`k.${k}`, s.press2.numbers[k]);
  }
}

/**
 * It sends a form, or says that it is done once: an order, a message, not one more, a digit, a step or a step back. On
 * anything else ("Scan", "Re-run", "I'll bring it") slow presses are meant about as often as not, and nothing tells them apart.
 */
const settles = ({ c, label, text }: Hit): boolean =>
  (sendsForm(c) || (ONCE.test(label) && !COUNT.test(label))) && !(/^\s*([-+＋➕−–➖]|\p{Nd}{1,2}\s*$)/u.test(label) || /^[-+＋➕−–➖]/.test(text) || STEP.test(label) || UNDO.test(label));

/** The button a form is sent with, where Enter sends it: the browser's own choice, else its first one. */
function submits(form: HTMLFormElement, e: Event): Element {
  return (e as SubmitEvent).submitter ?? form.querySelector("button:not([type]),[type=submit],[type=image]") ?? form;
}
