// Page-speed arithmetic for the monitor chunk (part of src/monitor/index.ts): the rules web-vitals and the Chrome
// team document for LCP, CLS and INP, written against plain PerformanceEntry shapes so tests can feed them directly.
//
// - LCP parts (https://web.dev/articles/optimize-lcp): ttfb, then loadDelay (until the LCP resource's request starts),
//   loadTime (until its response ends), renderDelay (until the element painted); for a text element the resource
//   parts are zero. All relative to activationStart (prerendered pages).
// - CLS: shifts without recent input, in session windows (a gap under 1 s, a window under 5 s); the largest window.
// - INP: event timing entries grouped by interactionId, the longest duration per interaction; of all interactions,
//   the one at the 98th percentile, approximated as web-vitals does: the (count / 50)th longest of the 10 longest kept.
//   Its parts: inputDelay, processing, presentation.
// - Long animation frames (LoAF): the scripts that ran longest, at most 3.
//
// Invariants: no layout reads (entries carry their own times and nodes; nodes are only named, src/monitor/text.ts
// selectorOf). Bounded: at most INP_KEEP interactions and LOAF_KEEP frames are kept.

import { fileOf } from "./stack.js";

export interface EventEntryLike {
  name?: string;
  startTime: number;
  duration: number;
  processingStart?: number;
  processingEnd?: number;
  interactionId?: number;
  target?: unknown;
}

export interface ShiftEntryLike {
  startTime: number;
  value: number;
  hadRecentInput?: boolean;
  sources?: readonly { node?: unknown }[];
}

export interface ScriptLike {
  duration?: number;
  sourceURL?: string;
  sourceFunctionName?: string;
}

export interface LoafLike {
  startTime: number;
  duration: number;
  scripts?: readonly ScriptLike[];
}

/** Interactions kept for INP: the longest ones (web-vitals keeps 10). */
export const INP_KEEP = 10;
/** Long animation frames kept to explain an interaction. */
export const LOAF_KEEP = 50;

/** CLS as the largest session window of layout shifts. */
export class ClsWindows {
  value = 0;
  /** The entries of the largest window. */
  entries: ShiftEntryLike[] = [];
  private cur = 0;
  private curEntries: ShiftEntryLike[] = [];

  add(e: ShiftEntryLike): void {
    if (e.hadRecentInput || !(e.value >= 0)) return;
    const first = this.curEntries[0];
    const last = this.curEntries[this.curEntries.length - 1];
    if (first && last && e.startTime - last.startTime < 1000 && e.startTime - first.startTime < 5000) {
      this.cur += e.value;
      this.curEntries.push(e);
    } else {
      this.cur = e.value;
      this.curEntries = [e];
    }
    if (this.cur > this.value) {
      this.value = this.cur;
      this.entries = this.curEntries.slice(0, 50);
    }
  }

  /** The node that moved most in the largest shift of the largest window. */
  node(): unknown {
    let big: ShiftEntryLike | undefined;
    for (const e of this.entries) if (!big || e.value > big.value) big = e;
    const src = big?.sources;
    if (!src) return undefined;
    for (const s of src) if ((s?.node as { nodeType?: number } | undefined)?.nodeType === 1) return s.node;
    return src[0]?.node;
  }
}

export interface Interaction {
  id: number;
  /** The longest event duration of the interaction. */
  latency: number;
  entries: EventEntryLike[];
}

/** INP over the interactions since the last reset. */
export class InpTracker {
  /** The longest interactions, longest first, at most INP_KEEP. */
  longest: Interaction[] = [];
  private minId = Infinity;
  private maxId = 0;
  private base = 0;

  add(e: EventEntryLike): void {
    const id = e.interactionId;
    if (!id || !(e.duration >= 0)) return;
    this.minId = Math.min(this.minId, id);
    this.maxId = Math.max(this.maxId, id);
    const it = this.longest.find((x) => x.id === id);
    if (it) {
      it.entries.push(e);
      if (e.duration > it.latency) it.latency = e.duration;
    } else {
      const last = this.longest[this.longest.length - 1];
      if (this.longest.length >= INP_KEEP && last && e.duration <= last.latency) return;
      this.longest.push({ id, latency: e.duration, entries: [e] });
    }
    this.longest.sort((a, b) => b.latency - a.latency);
    if (this.longest.length > INP_KEEP) this.longest.length = INP_KEEP;
  }

  /**
   * Interactions on the page so far: performance.interactionCount where the browser has it, else estimated from the
   * ids seen (Chrome counts them up in steps of 7, as web-vitals' polyfill assumes).
   */
  total(native?: number): number {
    if (typeof native === "number" && native >= 0) return native;
    return this.maxId ? Math.round((this.maxId - this.minId) / 7) + 1 : 0;
  }

  /** The interaction INP reports, or undefined for none. `native`: performance.interactionCount. */
  pick(native?: number): Interaction | undefined {
    return inpPick(this.longest, Math.max(0, this.total(native) - this.base));
  }

  /** Start over (a soft navigation, a report): the count so far is the new base. */
  reset(native?: number): void {
    this.base = this.total(native);
    this.longest = [];
    if (typeof native !== "number") {
      // the estimate restarts from the next id seen
      this.base = 0;
      this.minId = Infinity;
      this.maxId = 0;
    }
  }
}

/** The 98th percentile rule: of `longest` (longest first), the (count / 50)th, or the last kept. */
export function inpPick(longest: readonly Interaction[], count: number): Interaction | undefined {
  if (!longest.length) return undefined;
  return longest[Math.min(longest.length - 1, Math.floor(count / 50))];
}

/** inputDelay, processing and presentation of an interaction (web-vitals' attribution, one frame). */
export function inpParts(it: Interaction): { inputDelay: number; processing: number; presentation: number } {
  let e0 = it.entries[0];
  for (const e of it.entries) if (e.duration > e0.duration) e0 = e;
  let ps = Infinity;
  let pe = 0;
  for (const e of it.entries) {
    if (typeof e.processingStart === "number") ps = Math.min(ps, e.processingStart);
    if (typeof e.processingEnd === "number") pe = Math.max(pe, e.processingEnd);
  }
  if (!Number.isFinite(ps)) ps = e0.startTime;
  if (!pe) pe = ps;
  const r = (x: number) => Math.max(0, Math.round(x * 10) / 10);
  return { inputDelay: r(ps - e0.startTime), processing: r(pe - ps), presentation: r(e0.startTime + e0.duration - pe) };
}

/** The element an interaction targeted: the first entry that names one. */
export function inpTarget(it: Interaction): unknown {
  for (const e of it.entries) if (e.target) return e.target;
  return undefined;
}

/**
 * LCP's parts in ms (web.dev "Optimize LCP", web-vitals attribution): they add up to the LCP value, so each boundary
 * is held at or before it (an image can paint before its last byte arrives). `resource`: the LCP image's resource
 * timing entry, if any.
 */
export function lcpParts(
  lcpStart: number,
  nav: { responseStart?: number; activationStart?: number } | undefined,
  resource?: { startTime?: number; requestStart?: number; responseEnd?: number },
): { ttfb: number; loadDelay: number; loadTime: number; renderDelay: number } {
  const act = nav?.activationStart ?? 0;
  const lcp = Math.max(0, lcpStart - act);
  const ttfb = Math.min(lcp, Math.max(0, (nav?.responseStart ?? 0) - act));
  const reqStart = Math.min(lcp, resource ? Math.max(ttfb, (resource.requestStart || resource.startTime || 0) - act) : ttfb);
  const resEnd = Math.min(lcp, resource ? Math.max(reqStart, (resource.responseEnd ?? 0) - act) : reqStart);
  const r = (x: number) => Math.round(x * 10) / 10;
  return { ttfb: r(ttfb), loadDelay: r(reqStart - ttfb), loadTime: r(resEnd - reqStart), renderDelay: r(lcp - resEnd) };
}

/** The scripts that ran longest in these frames, at most 3, longest first. */
export function topScripts(frames: readonly LoafLike[]): { file?: string; fn?: string; ms: number }[] {
  const all: ScriptLike[] = [];
  for (const f of frames) for (const s of f.scripts ?? []) if (all.length < 500) all.push(s);
  all.sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0));
  const out: { file?: string; fn?: string; ms: number }[] = [];
  for (const s of all) {
    if (out.length >= 3) break;
    const file = fileOf(typeof s.sourceURL === "string" ? s.sourceURL : undefined);
    const fn = typeof s.sourceFunctionName === "string" && s.sourceFunctionName ? s.sourceFunctionName.slice(0, 100) : undefined;
    if (!file && !fn) continue;
    out.push({ ...(file ? { file } : {}), ...(fn ? { fn } : {}), ms: Math.round(s.duration ?? 0) });
  }
  return out;
}

/** The frames that overlap [start, end]. */
export const framesIn = (frames: readonly LoafLike[], start: number, end: number): LoafLike[] => frames.filter((f) => f.startTime <= end && f.startTime + f.duration >= start);

/** Device class from the viewport width (CSS px) and whether the main pointer is coarse (touch). */
export function deviceOf(width: number | undefined, coarse: boolean): "mobile" | "tablet" | "desktop" {
  if (typeof width !== "number" || !(width > 0)) return coarse ? "mobile" : "desktop";
  if (width < 768) return "mobile";
  if (coarse && width < 1280) return "tablet";
  return "desktop";
}
