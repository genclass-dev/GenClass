// What recordings show about each problem: how many visits met it, out of how many recorded, and what those visitors did
// next. Read from the stories (src/watch-story.ts), so every number is a count of visits someone can open and watch.
//
// Three things make a problem here: a JavaScript error (grouped by message and page), a GenClass finding (by diagnosis
// and page) and a click that did nothing or was a rage click (by the element's words and page).
//
// Invariants:
// - Pure: stories in, evidence out. No model, no storage, no clock (`asOf` is given); the same rows give the same list,
//   in the same order.
// - It counts visits and says what they did, never why. "Left" is "the visit ended on that page within LEFT_MS", not
//   "because of it".
// - A visit is one of `left` and `on` at most; a visitor who stayed on the page is neither.
// - No typed text: stories hold none (the recorder masks it), so neither does this.
// - Measured checks (layout, images, fonts, ...) are not in recordings, so they have no evidence here, and nothing may
//   say they were seen in one. A finding GenClass only calls possible, or judged expected, is left out.
import { errorImpact, impactOf, impactRank, type Impact } from "./impact.js";
import type { Story, StoryClick, StoryProblem } from "./watch-story.js";

/** A visit that ends on the page this soon after the problem counts as left. */
export const LEFT_MS = 30_000;
/** A click on the same element this soon after the problem counts as trying again. */
export const AGAIN_MS = 30_000;
/** An error or a finding is tied to the click before it, at most this long before. */
const CAUSE_MS = 10_000;
/** A visit heard from this recently may still go on: it is not counted as left yet. */
const LIVE_MS = 5 * 60_000;
const RECS = 3;

export interface EvidenceRow {
  rec: string;
  story: string;
  /** when the recording was last heard from (ISO), where known */
  last_at?: string | null;
}

/** What visits did after a problem: of `visits`, how many left, tried again and went on to another page. */
export interface Evidence {
  /** the same for the same problem in every run: kind, page and what it was */
  key: string;
  /** js-error, rage-click, dead-click, or a finding's diagnosis: a key of IMPACT (src/impact.ts) */
  kind: string;
  /** the error's message (no file, no line), the element's words; "" for a finding and for an error with no message */
  what: string;
  /** the page as a pattern (/products/:id) */
  page: string;
  impact: Impact;
  visits: number;
  /** visits recorded in all */
  of: number;
  times: number;
  left: number;
  again: number;
  on: number;
  /** up to three visits that show it, the most telling first, each with the ms to open it at */
  recs: { rec: string; at: number }[];
}

/** An error as a recording words it, without its place: "x is not a function (app.js:120)" is "x is not a function". */
export function errorMessage(s: string): string {
  return s.replace(/ \((?:unhandledrejection|[^()\s]*:\d+)\)$/, "").trim();
}

/** One key for messages that differ only in an id, a count or a build's hash ("Loading chunk 12 failed"). */
const same = (message: string): string => message.replace(/\b(?:\d+|(?=[0-9a-f]*\d)[0-9a-f]{6,})\b/gi, "#");

/** The stories that can be read, in the rows' order. */
function read(rows: readonly EvidenceRow[]): { row: EvidenceRow; s: Story }[] {
  const out: { row: EvidenceRow; s: Story }[] = [];
  for (const row of rows) {
    try {
      const s = JSON.parse(row.story) as Story;
      if (s && Array.isArray(s.pages) && s.pages.length) out.push({ row, s });
    } catch {
      // a damaged story: left out, and out of the count too
    }
  }
  return out;
}

/** One visit's meetings with one problem. */
interface Met {
  kind: string;
  what: string;
  page: string;
  /** the moments the story keeps, and how often it happened in all */
  at: number[];
  n: number;
  /** the elements a repeat click would be on */
  on: Set<string>;
}

const isClick = (kind: string): boolean => kind === "rage-click" || kind === "dead-click";

/** Every problem the recordings show, worst first: by group, then by visits. Pure. */
export function evidenceOf(rows: readonly EvidenceRow[], asOf?: Date): Evidence[] {
  const stories = read(rows);
  const all = new Map<string, Evidence & { told: { rec: string; at: number; w: number; i: number }[] }>();
  stories.forEach(({ row, s }, i) => {
    const clicks = Array.isArray(s.clicks) ? s.clicks : [];
    const steps = Array.isArray(s.steps) ? s.steps : [];
    const met = new Map<string, Met>();
    const meet = (kind: string, what: string, page: string, at: number[], n: number, on: string) => {
      const key = `${isClick(kind) ? "click" : kind}|${page}|${same(what)}`;
      let m = met.get(key);
      if (!m) met.set(key, (m = { kind, what, page, at: [], n: 0, on: new Set() }));
      m.at.push(...at);
      m.n += n;
      if (on) m.on.add(on);
      if (kind === "rage-click") m.kind = kind;
    };
    for (const p of Array.isArray(s.problems) ? s.problems : []) {
      const what = p.k === "error" ? errorMessage(p.s) : "";
      if (p.k === "error") meet("js-error", what, p.r, times(s, p, steps), p.n, before(clicks, p.t, p.p));
      else if (p.k === "finding" && p.d && p.d !== "expected" && !p.s.startsWith("Possible ")) meet(p.d, "", p.r, times(s, p, steps), p.n, before(clicks, p.t, p.p));
    }
    for (const c of clicks) {
      // an element with no words cannot be named to anyone, so it is not a problem anyone can act on
      if ((!c.d && !c.r) || !c.l) continue;
      const page = s.pages[c.p]?.route;
      if (page) meet(c.r ? "rage-click" : "dead-click", c.l, page, [c.t], 1, c.k);
    }
    const end = s.pages[s.pages.length - 1]!;
    const heard = asOf && row.last_at ? asOf.getTime() - Date.parse(row.last_at) : Infinity;
    for (const [key, m] of met) {
      const first = Math.min(...m.at), last = Math.max(...m.at);
      const left = end.route === m.page && s.ms - last <= LEFT_MS && !(heard < LIVE_MS);
      const on = !left && s.pages.some((p) => p.t > last && p.route !== m.page);
      const again = clicks.some((c) => s.pages[c.p]?.route === m.page && (m.on.has(c.k) || (!!c.r && !isClick(m.kind))) && m.at.some((t) => c.t > t && c.t - t <= AGAIN_MS));
      let e = all.get(key);
      if (!e) {
        const impact = m.kind === "js-error" ? errorImpact(m.what) : impactOf(m.kind);
        all.set(key, (e = { key, kind: m.kind, what: m.what, page: m.page, impact, visits: 0, of: stories.length, times: 0, left: 0, again: 0, on: 0, recs: [], told: [] }));
      }
      if (m.kind === "rage-click") e.kind = m.kind;
      e.visits++;
      e.times += m.n;
      if (left) e.left++;
      if (again) e.again++;
      if (on) e.on++;
      e.told.push({ rec: row.rec, at: Math.max(0, Math.round(left ? last : first)), w: (left ? 2 : 0) + (again ? 1 : 0), i });
    }
  });
  return [...all.values()]
    .map(({ told, ...e }) => ({ ...e, recs: told.sort((a, b) => b.w - a.w || a.i - b.i).slice(0, RECS).map(({ rec, at }) => ({ rec, at })) }))
    .sort(byEvidence);
}

/** Worst first: the group, then visits, then those who left, then how often; the key last, so ties never move. */
export function byEvidence(a: Evidence, b: Evidence): number {
  return impactRank(a.impact) - impactRank(b.impact) || b.visits - a.visits || b.left - a.left || b.times - a.times || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** When a problem happened on its page: a story keeps its first time, and a step for each time. */
function times(s: Story, p: StoryProblem, steps: Story["steps"]): number[] {
  const end = s.pages[p.p + 1]?.t ?? Infinity;
  const says = p.k === "error" ? (p.s ? `JavaScript error: ${p.s}` : "A JavaScript error happened on the page") : `GenClass finding: ${p.s}`;
  return [p.t, ...steps.filter((x) => x.k === p.k && x.s === says && x.t > p.t && x.t <= end).map((x) => x.t)];
}

/** The key of the element clicked just before `t` on that page, "" when there was none. */
function before(clicks: readonly StoryClick[], t: number, page: number): string {
  let k = "";
  for (const c of clicks) if (c.p === page && c.t <= t && t - c.t <= CAUSE_MS) k = c.k;
  return k;
}

/** "3 of 41 visits, 2 left right after": what recordings show, in one short line. */
export function evidenceLine(e: Pick<Evidence, "visits" | "of" | "left" | "again">): string {
  return [`${e.visits} of ${e.of} visit${e.of === 1 ? "" : "s"}`, e.left ? `${e.left} left right after` : "", e.again ? `${e.again} tried again` : ""].filter(Boolean).join(", ");
}

/** What a problem is called: an error by its message, a click by its element. "" for a finding (its kind has a name). */
export function evidenceTitle(e: Pick<Evidence, "kind" | "what">): string {
  if (e.kind === "js-error") return e.what || "JavaScript error with no message";
  if (e.kind === "rage-click") return `Rage clicks on “${e.what}”`;
  if (e.kind === "dead-click") return `Clicks on “${e.what}” do nothing`;
  return "";
}
