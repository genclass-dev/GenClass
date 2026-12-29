// Looking at the page: all its text at one moment (`texts`, `whole`), or every change there was (`Watcher`, for what a
// press did). Shared by the senses, with one account of the time that looking takes. Texts stay in memory and are never
// sent.

import { allText } from "../observe/page.js";
import { pageText } from "./late.js";
import { observer, type SenseHost } from "./sense.js";

/** The share of the main thread that looking may take, all senses together: after t ms of it, the next look waits for 50 × t. */
const SPEND = 0.02;
/** What is needed for a decision may be looked at this many ms ahead of that. */
const AHEAD_MS = 20;
/** One reading of the page's text takes no longer. */
const READ_MS = 20;
/** A page that was too much to read is tried again after this long, then after twice as long each time; or once it says a tenth less. */
const BIG_MS = 1000;
const BIG_MAX_MS = 60_000;
/** More nodes than this and it is a new page, not a change. */
const MAX_NODES = 1000;

interface Page {
  /** Milliseconds spent that are not made up for yet, as of `at`. */
  owed: number;
  at: number;
  shot?: { text: string | null } | undefined;
  /** It was too much to read: how much it said then, when that is worth another try, and how long the next wait is. */
  big?: { size: number; next: number; wait: number } | undefined;
}

const pages = new WeakMap<object, Page>();
function pageOf(h: SenseHost): Page {
  const doc = (h.global.document as object | undefined) ?? h.global;
  let p = pages.get(doc);
  if (!p) pages.set(doc, (p = { owed: 0, at: 0 }));
  return p;
}

/** Milliseconds of looking that are not made up for yet. */
export function debt(h: SenseHost, now = h.clock.now()): number {
  const p = pageOf(h);
  return Math.max(0, p.owed - (now - p.at) * SPEND);
}
/** Work that counts as looking. */
export function paid<T>(h: SenseHost, f: () => T): T {
  const t = h.clock.now();
  try {
    return f();
  } finally {
    const now = h.clock.now();
    const p = pageOf(h);
    p.owed = debt(h, now) + now - t;
    p.at = now;
  }
}

/**
 * The page's text now (white space collapsed); null when there is no page, it is too much to read, or there is no time
 * for it: to `learn` nothing may be owed for earlier looks, for what is `need`ed a little, and a comparison that has
 * begun may `go on`. Everything in one run of code shares one reading.
 */
export function texts(h: SenseHost, why: "need" | "learn" | "go on"): string | null {
  const p = pageOf(h);
  if (!p.shot) {
    if (why !== "go on" && debt(h) > (why === "need" ? AHEAD_MS : 0)) return null;
    const t = h.clock.now();
    const { big } = p;
    // (the browser tells how much there is at once, reading it takes twenty times as long)
    const size = () => (h.global.document as Document | undefined)?.body?.textContent?.length ?? 0;
    if (big && t < big.next && paid(h, size) > 0.9 * big.size) return null;
    const shot = (p.shot = {
      text: paid(h, () => {
        try {
          return pageText(h.global, () => h.clock.now() - t > READ_MS);
        } catch {
          return null;
        }
      }),
    });
    const wait = Math.min(BIG_MAX_MS, big ? big.wait * 2 : BIG_MS);
    p.big = shot.text === null ? { size: size(), next: t + wait, wait } : undefined;
    void Promise.resolve().then(() => p.shot === shot && (p.shot = undefined));
  }
  return p.shot.text;
}

/** All the page says, to compare two moments (observe/page.ts `allText`), where `texts` would be read for what is `need`ed. */
export function whole(h: SenseHost): string | null {
  return debt(h) > AHEAD_MS ? null : paid(h, () => allText(h.global));
}

/** The app may have changed the page in this run of code: the next reading is a new one. */
export function fresh(h: SenseHost): void {
  pageOf(h).shot = undefined;
}

/** Writes down what changes in some parts of the page, or tells `see` as it comes, until `end` or until it is too much. */
export class Watcher {
  recs: MutationRecord[] = [];
  /** It was too much. */
  over = false;
  private n = 0;
  private readonly obs: MutationObserver | undefined;
  constructor(
    private readonly h: SenseHost,
    private readonly see = (rs: MutationRecord[]): void => void this.recs.push(...rs),
  ) {
    this.obs = observer(h.global, (rs) => this.add(rs));
  }
  /** Whether it can see anything. */
  get open(): boolean {
    return !!this.obs;
  }
  watch(what: MutationObserverInit, ...on: (Node | null | undefined)[]): void {
    for (const n of on) if (n) this.obs?.observe(n, what);
  }
  private add(rs: MutationRecord[]): void {
    if (this.over || !rs.length) return;
    for (const r of rs) this.n += 1 + r.addedNodes.length + r.removedNodes.length;
    paid(this.h, () => this.see(rs.slice(0, MAX_NODES)));
    if (this.n <= MAX_NODES) return;
    this.over = true;
    this.recs = [];
    this.obs!.disconnect();
  }
  /** Also what has just changed, in this run of code. */
  take(): void {
    this.add(this.obs?.takeRecords() ?? []);
  }
  end(): this {
    this.take();
    this.obs?.disconnect();
    return this;
  }
}
