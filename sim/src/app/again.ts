// A control pressed again: what people do on purpose. (By accident: double clicks and impatience, UserModel.click and
// realapps/src/harness/scenario.ts.) Without these a network would learn that every second press is a mistake.
//
// The times, and where they are from:
// - at most 5 to 7 presses a second, 150 to 200 ms apart, is what a finger can do (Oulasvirta et al., Impact Activation
//   Improves Rapid Button Pressing, CHI 2018, doi 10.1145/3173574.3174145); who counts along takes about twice as long;
// - systems take two clicks for a double click up to 500 ms (Windows' default), two touches from 40 to 300 ms after the
//   finger was lifted (Android's ViewConfiguration). So a quick press on purpose looks like a double click, and only
//   what is pressed and what the page did tell them apart;
// - a wait is noticed after about a second (Nielsen, Response Time Limits, 1993): people press again from then on, those
//   whose press failed as well as those whose press is on its way;
// - double clicks where one would do are common: 15 of 26 people of 40 to 60 did it all the time (Baymard, 2010).

import type { Rng } from "../rng.js";
import type { UserStep } from "./feature.js";

/** count: a stepper, "next", "add another". clear: the same button of the row that moved up. back: on, and off again.
 * more: anything else that can be done twice. retry: the press before it failed, or nothing came of it. */
export type AgainHow = "count" | "clear" | "back" | "more" | "retry";

const COUNT = /^(inc|dec|plus|minus|more|less|fewer|up|down|next|prev|previous|older|newer|later|earlier|left|right|forward|undo|redo|longer|shorter|nudge|add|bid|clap|cheer|share|goal|bump|step|grow|advance|in|out|hop|page|buy|sell)$/;
const CLEAR = /^(remove|delete|dismiss|archive|ack|cancel|drop|discard|release|reject|unpick|unassign)$/;
const BACK = /^(toggle|flip|like|fav|favorite|favourite|star|heart|pin|follow|watch|mute|pause|lock|power|open|tick|pick|select|queue|hold|thank)$/;
// done once, and nobody means it twice in a second
const ONCE = /^(pay|order|checkout|book|reserve|submit|send|post|publish|confirm|sign|signin|signup|login|upload|import|save|place|commit|create|refund|request|report|apply|enroll|register|finalize|close|refresh|reload|read|clear)$/;

/** What pressing this again on purpose would be, by the words of its name ("addToCart", "li.task button.remove"): the
 * first that says something. `row`: there is one of it in every row. */
export function againHow(name: string, o: { box?: boolean; row?: boolean } = {}): AgainHow | null {
  if (o.box) return "back";
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/);
  for (const w of words) {
    if (ONCE.test(w)) return null;
    if (COUNT.test(w)) return "count";
    if (CLEAR.test(w)) return o.row ? "clear" : null;
    if (BACK.test(w)) return "back";
  }
  return "more";
}

/** How often. `eager`: some people press again more than others (eagerness). */
const P: Record<AgainHow, number> = { count: 0.14, clear: 0.12, back: 0.08, more: 0.05, retry: 0.6 };
/** An affordance made for it (manifest `burst`): how often it is pressed in a row, and not once. */
export const BURST = 0.45;
export const eagerness = (rng: Rng): number => rng.weighted([[0.4, 3], [1, 4], [1.8, 2]] as const);

/** VISITOR_PACE=3: who presses again and again on purpose takes three times as long between the presses, so that a slow press
 * is no sign of impatience by itself. 1, the usual pace, leaves every session as it was. */
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
export const PACE = Number(env.VISITOR_PACE) || 1;
/** VISITOR_HASTE=3: three times as many second presses, those that are meant and (realapps) the impatient ones alike: for rows about them. */
export const HASTE = Number(env.VISITOR_HASTE) || 1;

/** No finger presses the same thing twice on purpose in less. */
const FAST_MS = 130;
const within = (lo: number, hi: number, x: number): number => Math.min(hi, Math.max(lo, x));
/** A time between the two: drawn anew until it is, for times pushed to a limit would all be the same one. */
function time(rng: Rng, lo: number, hi: number, draw: (r: Rng) => number): number {
  const first = draw(rng);
  let x = first;
  for (let i = 0; i < 50 && (x < lo || x > hi); i++) x = draw(rng.fork("time", first, i));
  return within(lo, hi, x);
}

/** Between the two clicks of a double click: 152 ms on average for younger people, 234 ms for older ones (Hollinworth,
 * University of Reading: centaur.reading.ac.uk/1118), never over 500 ms, the usual limit of a double click. */
export const doubleClick = (rng: Rng, slow: boolean): number => time(rng, 45, 500, (r) => r.lognormal(slow ? 215 : 145, 0.4));
/** A key that is held down: the first repeat comes after half a second, the next ones at 30 a second (the defaults of
 * Windows and macOS are near that). */
const HOLD_MS = 500;
const HELD_MS = 33;
const HELD = 0.04;

/** The times of the presses that follow one, each after the press before it. Empty: this time there are none. */
export function gapsAgain(rng: Rng, how: AgainHow, eager = 1): number[] {
  if (!rng.bool(Math.min(0.9, P[how] * (how === "retry" ? 1 : eager * HASTE)))) return [];
  if (how === "retry") return [time(rng, 900, 6000, (r) => r.lognormal(2000, 0.5))];
  if (how === "back") return [time(rng, 250, 2000, (r) => r.lognormal(850, 0.45))];
  if (how === "more") return [PACE * time(rng, FAST_MS, 900, (r) => r.lognormal(420, 0.4))];
  if (how === "clear") return Array.from({ length: rng.weighted([[1, 5], [2, 3], [3, 1]] as const) }, () => time(rng, 280, 1500, (r) => r.lognormal(560, 0.35)));
  // one person keeps one pace
  const pace = time(rng, FAST_MS, 900, (r) => r.lognormal(290, 0.4));
  return Array.from({ length: rng.weighted([[1, 5], [2, 4], [3, 2], [4, 1]] as const) }, () => PACE * time(rng, FAST_MS, 900, (r) => r.lognormal(pace, 0.18)));
}

/** What a control says it is for: "button "Add tea"" without the role. */
export const labelOf = (target: string): string => target.replace(/^\S+\s+/, "");

/**
 * Where a press lands on a control of this size, its middle at (x, y). `last`: where the press before it was, `gap` ms
 * ago, when that was here and nothing else was done since. The hand has not moved then: a mouse lies still but for a
 * pixel or two (Windows takes two clicks more than 4 px apart for two), a finger comes down anew. The longer ago, the
 * more often it is aimed at anew. This is all it goes by: whether the press was meant shows in the time and on the page,
 * not in the hand, or a network would only learn how this file draws it.
 */
export function landing(rng: Rng, touch: boolean, box: { x: number; y: number; w: number; h: number }, last?: { x: number; y: number } | null, gap = Infinity): { x: number; y: number } {
  if (last && !rng.bool(0.4 * within(0, 1, (gap - 300) / 1700))) {
    const off = () => (touch ? Math.round(rng.normal() * 4) : rng.bool(0.6) ? 0 : rng.int(-2, 2));
    return { x: last.x + off(), y: last.y + off() };
  }
  const off = (size: number) => Math.round(within(-0.4, 0.4, rng.normal() * 0.18) * Math.min(160, size));
  return { x: box.x + off(box.w), y: box.y + off(box.h) };
}

/** Nobody makes up his mind to do the same thing anew, and does it, in less time. */
export const ANEW_MS = 400;

/** A session of the sim with the presses that are done again on purpose, from streams of their own: what was there stays,
 * but for a second errand to the same control that comes sooner than anyone can decide on it. */
export function pressedAgain(steps: readonly UserStep[], rng: Rng): UserStep[] {
  const out: UserStep[] = [];
  const eager = eagerness(rng.fork("eager"));
  const by = new Map<string, UserStep[]>();
  for (const s of steps) (by.get(s.feature) ?? by.set(s.feature, []).get(s.feature)!).push(s);
  for (const [f, mine] of by) {
    mine.sort((a, b) => a.t - b.t);
    const last = new Map<string, { t: number; dropped: boolean }>();
    mine.forEach((s, i) => {
      const box = s.ui.kind === "change" && /^(checkbox|switch|radio)\b/.test(s.ui.target);
      const press = box || s.ui.kind === "click" || s.ui.kind === "submit";
      const before = last.get(s.ui.target);
      if (s.intent.accidental) return void (before?.dropped || out.push(s));
      const how = press ? againHow(`${s.action} ${labelOf(s.ui.target)}`, { box, row: s.args?.item !== undefined }) : null;
      const dropped = press && how !== "count" && !!before && s.t - before.t < ANEW_MS;
      last.set(s.ui.target, { t: dropped ? before!.t : s.t, dropped });
      if (dropped) return;
      out.push(s);
      // on to something else of this part of the app: that is not interrupted
      const next = mine[i + 1]?.t ?? Infinity;
      const r = rng.fork(f, i);
      if (s.ui.kind === "key" && s.ui.value === "Enter" && s.ui.target.startsWith("button") && r.fork("held").bool(HELD)) {
        // (who holds a stepper's key means each step of it)
        const count = againHow(`${s.action} ${labelOf(s.ui.target)}`) === "count";
        for (let k = r.int(1, 6), t = s.t + HOLD_MS; k-- && t < next - 100; t += HELD_MS) out.push({ ...s, t, held: true, ...(count ? { again: "count" } : { intent: { ...s.intent, accidental: true }, repeatOf: -1 }) });
      }
      if (!press) return;
      let t = s.t;
      // (no "clear": a control here is a name, and no other row moves up under the pointer)
      if (how && how !== "clear" && s.ui.kind !== "submit")
        for (const gap of gapsAgain(r, how, eager)) {
          if (t + gap > next - (how !== "count" && mine[i + 1]?.ui.target === s.ui.target ? ANEW_MS : 100)) break;
          out.push({ ...s, t: (t += gap), again: how });
        }
      const [gap] = t === s.t ? gapsAgain(r.fork("retry"), "retry") : [];
      // (who presses it again anyway a moment later needs no other press)
      const room = next - (mine[i + 1]?.ui.target === s.ui.target ? 1000 : 150);
      if (gap && s.t + 900 <= room) out.push({ ...s, t: Math.min(room, s.t + gap), when: "failed", again: "retry" });
    });
  }
  // one control has one hand, whichever part of the app each press is for, and whether by mouse or key
  const last = new Map<string, number>();
  return out
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.t - b.s.t || a.i - b.i)
    .filter(({ s }) => {
      if (s.ui.kind === "type" || s.ui.value === "scroll" || s.held) return true;
      const least = s.again || againHow(`${s.action} ${labelOf(s.ui.target)}`) === "count" ? FAST_MS : ANEW_MS;
      if (!s.intent.accidental && s.t - (last.get(s.ui.target) ?? -Infinity) < least) return false;
      last.set(s.ui.target, s.t);
      return true;
    })
    .sort((a, b) => a.i - b.i)
    .map(({ s }) => s);
}

/** Who waits for the page before the next press: to clear a row or to take something back, one looks first. */
export const looks = (how: AgainHow): boolean => how === "clear" || how === "back";
