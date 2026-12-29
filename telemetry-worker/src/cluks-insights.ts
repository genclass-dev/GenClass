// Cluks's suggestions from recordings: an agent reads a project's recent recordings (their stories, src/watch-story.ts)
// and says what visitors have to do today that they should not have to, with the fix and the recordings that show it.
//
// How: `insightDigest` adds the stories up (pages, paths, the shop funnel, what is clicked, clicks with no response,
// rage clicks, errors, typing, leaving, paint times), each signal with up to three recordings that show it, and picks a
// dozen telling visits as text. The model gets only that, and must ground every suggestion in it: numbers, the page,
// the element, and recording ids from the digest (any other id is dropped).
// Invariants: the digest is a pure function of its rows (same rows, same digest); stories carry no typed text
// (the recorder masks it), so neither does the digest; the result is kept per project (table cluks_insights, migration
// 0034); a new run happens at most once an hour on request and by itself once a day; an app with fewer than
// MIN_VISITS recordings asks no model. Anyone who may read the app sees it. Never throws into the caller.
// A run is the dearest thing a reader can start with one GET, so before one starts: the asker's budget a minute
// (AUTH_LIMIT, bucket "insights"), one run at a time per app (holdRun, which the cron takes too) and none for RETRY_MS
// after one that failed, one of the asker's INSIGHTS_PER_DAY, and the server's ceiling (src/model-budget.ts). Past any of
// them the reader gets the kept suggestions, or a plain sentence when there are none.
// A run holds its app for HOLD_MS and renews that while it works, so a run that is cut off frees the app in under a
// minute: Workers cancel a request whose reader has left the page, after the half minute that waitUntil gives it to
// finish. The counts are rows of suggest_usage: "insights:<account id>" and what else runKeys names (or
// "insights:shop:<store>"), "insights-run:", "insights-wait:" and "insights-tries:<app key>". They go after 3 days, the
// one under the account's id with the account too, and a store's with its data (src/shopify/routes.ts redactShop).
// A Shopify store's app (a row in shopify_shops, src/shopify/) gets the same agent with Shopify's rules added
// (src/shopify/guide.ts): its fixes name the theme editor, the theme's files and the apps, and its checkout is Shopify's.
// The same run checks the problems the recordings show (src/cluks-problems.ts): one more list in the question and in the
// answer, kept in the same row as `checked`. insightsFor leaves it out of what it answers; the dashboard's Problems and
// the email report read it through recordedFor, which adds the evidence of their own period and drops the fixes on a
// plan that does not show how to fix problems.
// The store's own admin reads them through /shopify/api/cluks/insights (src/shopify/cluks.ts), the account through the
// route below; both are insightsFor.
import { authenticate, fail, lockedJson, readableProject, type C } from "./auth.js";
import { overBudget } from "./billing.js";
import { workingAccess } from "./cli.js";
import { CHECKED_RULES, CHECKED_SCHEMA, candidates, parseChecked, problemsToCheck, readChecked, recordedProblems, type Checked, type Recorded } from "./cluks-problems.js";
import type { Env } from "./collector.js";
import type { D1Like, Range } from "./dashboard.js";
import { evidenceOf } from "./evidence.js";
import { json } from "./http.js";
import { backgroundShare, fitting, personShare, type ModelCaller, type ModelShare } from "./model-budget.js";
import { plainText, quotedText } from "./names.mjs";
import { hasDashboard, hasProblems, hasPrompts, pays, projectAccess, RANGE_DAYS } from "./plans.js";
import { claimRun, giveBackRun, hasModel, modelResponse, runKeys, type ModelEnv, type RunNames } from "./suggest.js";
import { SHOPIFY_INSIGHT_RULES } from "./shopify/guide.js";
import { LABEL, storyText, tidyStory, type Story } from "./watch-story.js";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const INSIGHT_RECORDINGS = 400;
export const INSIGHT_DAYS = 30;
const SAMPLES = 12;
const SAMPLE_CHARS = 1800;
const STALE_MS = 24 * 3.6e6;
/** Bumped when the agent changes: kept suggestions from an older agent are made again. */
export const INSIGHT_VERSION = 3;
const MIN_GAP_MS = 60 * 60e3;
/** A verdict older than this is not shown: the site and its visitors have moved on since. */
const CHECKED_MS = 7 * 864e5;
/** Below this many recordings there is no pattern to find: no model is asked. */
export const MIN_VISITS = 10;
/** New runs one account (or one store) may start in a UTC day, over all its apps. */
export const INSIGHTS_PER_DAY = 40;
const RUN_TIMEOUT_MS = 150_000;
/** How long a run holds its app unless it says it is still going, and how often it says so. */
export const HOLD_MS = 45e3;
export const RENEW_MS = 15e3;
/** How long an app waits after a run that failed began: shorter than the time to the cron's next sweep. */
export const RETRY_MS = 12 * 60e3;
/** How often the cron tries one app in a UTC day when its runs fail. */
export const SWEEP_TRIES = 3;

export interface InsightRow {
  rec: string;
  started: string;
  device: string | null;
  country: string | null;
  dur_ms: number;
  pages: number;
  clicks: number;
  story: string;
  /** when it was last heard from (ISO): a visit that may still go on has not left yet (src/evidence.ts) */
  last_at?: string | null;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const pct = (n: number, d: number): number => (d ? Math.round((n / d) * 100) : 0);
const STAGES: [string, RegExp][] = [
  ["product", /\/(products?|items?|p|shop|listing)\/[^/]+|\/products?\/:id/i],
  ["cart", /\/(cart|bag|basket)\b/i],
  ["checkout", /\/(checkout|payment|pay)\b/i],
  ["done", /\/(success|thank|thanks|confirmation|order-complete|receipt)\b/i],
];

const ORDER = ["product", "add_to_cart", "cart", "checkout", "done"];
const STEP: Record<string, string> = { product: "saw a product", add_to_cart: "clicked add to cart", cart: "opened the cart", checkout: "started checkout", done: "finished the order" };

/**
 * Whether the visitor pressed something that says it buys, read from the story as it was kept: tidyStory empties the
 * words of an older story's links and divs, and many shops' "Add to cart" is one. Only the yes or no is used.
 */
const pressedBuy = (kept: Story): boolean => (Array.isArray(kept.clicks) ? kept.clicks : []).some((c) => /add to (cart|bag|basket)|buy now/i.test(plainText(c.l, LABEL)));

class Tally {
  private m = new Map<string, { sessions: Set<string>; n: number; recs: string[]; extra: Record<string, number> }>();
  hit(key: string, rec: string, extra: Record<string, number> = {}): void {
    let e = this.m.get(key);
    if (!e) this.m.set(key, (e = { sessions: new Set(), n: 0, recs: [], extra: {} }));
    e.n++;
    if (!e.sessions.has(rec)) {
      e.sessions.add(rec);
      if (e.recs.length < 3) e.recs.push(rec);
    }
    for (const [k, v] of Object.entries(extra)) e.extra[k] = (e.extra[k] ?? 0) + v;
  }
  top(n: number, min = 1): { key: string; sessions: number; times: number; recs: string[]; [k: string]: unknown }[] {
    return [...this.m.entries()]
      .map(([key, e]) => ({ key, sessions: e.sessions.size, times: e.n, recs: e.recs, ...e.extra }))
      .filter((x) => x.sessions >= min)
      .sort((a, b) => b.sessions - a.sessions || b.times - a.times || a.key.localeCompare(b.key))
      .slice(0, n);
  }
}

/** The stories added up, and the visits worth reading in full. Pure. */
export function insightDigest(rows: InsightRow[]): { digest: Record<string, unknown>; samples: { rec: string; text: string }[]; recs: Set<string> } {
  const stories: { r: InsightRow; s: Story; buys: boolean }[] = [];
  for (const r of rows) {
    try {
      const s = JSON.parse(r.story) as Story;
      if (s && Array.isArray(s.pages) && s.pages.length) stories.push({ r, s: tidyStory(s), buys: pressedBuy(s) });
    } catch {
      // a damaged story: left out
    }
  }
  const entries = new Tally(), exits = new Tally(), paths = new Tally(), clicks = new Tally(), dead = new Tally(), rage = new Tally();
  const errors = new Tally(), findings = new Tally(), typing = new Tally(), away = new Tally(), loops = new Tally();
  const entryTime = new Map<string, number[]>(), exitTime = new Map<string, number[]>(), depth = new Map<string, number[]>();
  const paint = new Map<string, number[]>();
  const visit = new Map<string, { secs: Record<string, number>; last: string }>();
  const stage: Record<string, Set<string>> = { product: new Set(), cart: new Set(), checkout: new Set(), done: new Set(), add_to_cart: new Set() };
  const byDev: Record<string, { n: number; one: number; cart: number; done: number; dur: number[] }> = {};
  let onePage = 0, idle = 0;
  const durs: number[] = [];
  const devices: Record<string, number> = {}, countries: Record<string, number> = {};
  for (const { r, s, buys } of stories) {
    const dev = r.device ?? s.pages[0]!.dev ?? "unknown";
    devices[dev] = (devices[dev] ?? 0) + 1;
    if (r.country) countries[r.country] = (countries[r.country] ?? 0) + 1;
    durs.push(r.dur_ms);
    const routes = s.pages.map((p) => p.route);
    const one = routes.length === 1;
    if (one) onePage++;
    const scrolled = s.steps.some((x) => x.k === "scroll");
    if (one && !s.clicks.length && !scrolled) idle++;
    const d = (byDev[dev] ??= { n: 0, one: 0, cart: 0, done: 0, dur: [] });
    d.n++;
    d.dur.push(r.dur_ms);
    if (one) d.one++;
    entries.hit(routes[0]!, r.rec, { left_after_one_page: one ? 1 : 0 });
    (entryTime.get(routes[0]!) ?? entryTime.set(routes[0]!, []).get(routes[0]!)!).push(s.pages[0]!.ms);
    const last = s.pages[s.pages.length - 1]!;
    exits.hit(last.route, r.rec);
    (exitTime.get(last.route) ?? exitTime.set(last.route, []).get(last.route)!).push(last.ms);
    paths.hit(routes.slice(0, 5).join(" > "), r.rec);
    for (let i = 2; i < routes.length; i++) if (routes[i] === routes[i - 2] && routes[i] !== routes[i - 1]) loops.hit(`${routes[i - 2]} <-> ${routes[i - 1]}`, r.rec);
    for (const p of s.pages) {
      if (p.h > 0) (depth.get(p.route) ?? depth.set(p.route, []).get(p.route)!).push(Math.round((p.depth / p.h) * 10) / 10);
      if (p.lcp !== undefined) (paint.get(`${p.route} | ${p.dev}`) ?? paint.set(`${p.route} | ${p.dev}`, []).get(`${p.route} | ${p.dev}`)!).push(p.lcp);
    }
    for (const [name, re] of STAGES) if (routes.some((x) => re.test(x))) stage[name]!.add(r.rec);
    if (buys) stage.add_to_cart!.add(r.rec);
    const secs: Record<string, number> = {};
    for (const p of s.pages) for (const [name, re] of STAGES) if (re.test(p.route)) secs[name] = (secs[name] ?? 0) + p.ms;
    secs.add_to_cart = secs.product ?? 0;
    visit.set(r.rec, { secs, last: last.route });
    if (stage.cart!.has(r.rec)) d.cart++;
    if (stage.done!.has(r.rec)) d.done++;
    for (const c of s.clicks) {
      const page = s.pages[c.p]?.route ?? "?";
      const key = `${page} | ${c.g} ${quotedText(c.l, LABEL)}`;
      clicks.hit(key, r.rec, { no_response: c.d ? 1 : 0, rage: c.r ? 1 : 0 });
      if (c.d) dead.hit(key, r.rec);
      if (c.r) rage.hit(key, r.rec);
    }
    for (const pr of s.problems) {
      if (pr.k === "error") errors.hit(`${pr.r} | ${pr.s || "(no message)"}`, r.rec);
      else if (pr.k === "finding") findings.hit(`${pr.r} | ${pr.d ?? ""} ${pr.s}`.trim(), r.rec);
    }
    for (const st of s.steps) {
      const p = [...s.pages].reverse().find((x) => x.t <= st.t) ?? s.pages[0]!;
      if (st.k === "type") typing.hit(`${p.route} | ${st.s.replace(/"[^"]*"/g, '"…"').slice(0, 90)}`, r.rec);
      if (st.k === "away") away.hit(p.route, r.rec);
    }
  }
  const n = stories.length;
  const med = (m: Map<string, number[]>, k: string) => median(m.get(k) ?? []);
  const digest = {
    visits: n,
    from: stories.length ? stories[stories.length - 1]!.r.started.slice(0, 10) : null,
    to: stories.length ? stories[0]!.r.started.slice(0, 10) : null,
    devices,
    countries: Object.fromEntries(Object.entries(countries).sort((a, b) => b[1] - a[1]).slice(0, 6)),
    median_visit_seconds: Math.round(median(durs) / 1000),
    one_page_visits_pct: pct(onePage, n),
    no_click_no_scroll_one_page_pct: pct(idle, n),
    by_device: Object.fromEntries(Object.entries(byDev).map(([k, v]) => [k, { visits: v.n, one_page_pct: pct(v.one, v.n), reached_cart_pct: pct(v.cart, v.n), reached_done_pct: pct(v.done, v.n), median_seconds: Math.round(median(v.dur) / 1000) }])),
    shop_funnel: { visits: n, saw_a_product: stage.product!.size, clicked_add_to_cart: stage.add_to_cart!.size, reached_cart: stage.cart!.size, reached_checkout: stage.checkout!.size, reached_order_done: stage.done!.size },
    entry_pages: entries.top(10, 2).map((x) => ({ page: x.key, visits: x.sessions, left_after_this_page_pct: pct(Number(x.left_after_one_page ?? 0), x.sessions), median_seconds_on_it: Math.round(med(entryTime, x.key) / 1000), screens_seen_median: median(depth.get(x.key) ?? []), recordings: x.recs })),
    exit_pages: exits.top(10, 2).map((x) => ({ page: x.key, visits_ending_here: x.sessions, median_seconds_before_leaving: Math.round(med(exitTime, x.key) / 1000), recordings: x.recs })),
    common_paths: paths.top(12, 2).map((x) => ({ path: x.key, visits: x.sessions })),
    back_and_forth: loops.top(8, 2).map((x) => ({ pages: x.key, visits: x.sessions, recordings: x.recs })),
    most_clicked: clicks.top(25, 2).map((x) => ({ element: x.key, visits: x.sessions, clicks: x.times, with_no_response: x.no_response, rage: x.rage, recordings: x.recs })),
    clicks_with_no_response: dead.top(15, 1).map((x) => ({ element: x.key, visits: x.sessions, clicks: x.times, recordings: x.recs })),
    drop_offs: ORDER.slice(0, -1).flatMap((a, i) => {
      const b = ORDER[i + 1]!, reached = [...stage[a]!], left = reached.filter((x) => !stage[b]!.has(x) && !stage.done!.has(x));
      if (reached.length < 3) return [];
      const ends = new Map<string, number>();
      for (const x of left) ends.set(visit.get(x)!.last, (ends.get(visit.get(x)!.last) ?? 0) + 1);
      const longest = [...left].sort((x, y) => (visit.get(y)!.secs[a] ?? 0) - (visit.get(x)!.secs[a] ?? 0) || x.localeCompare(y));
      return [{ step: `${STEP[a]} -> ${STEP[b]}`, reached: reached.length, went_on: reached.length - left.length, stopped: left.length, stopped_pct: pct(left.length, reached.length), median_seconds_at_this_step_before_stopping: Math.round(median(left.map((x) => visit.get(x)!.secs[a] ?? 0)) / 1000), where_they_ended: [...ends.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([page, visits]) => ({ page, visits })), recordings: longest.slice(0, 3) }];
    }),
    rage_clicks: rage.top(10, 1).map((x) => ({ element: x.key, visits: x.sessions, recordings: x.recs })),
    javascript_errors: errors.top(10, 1).map((x) => ({ error: x.key, visits: x.sessions, recordings: x.recs })),
    genclass_findings: findings.top(8, 1).map((x) => ({ finding: x.key, visits: x.sessions, recordings: x.recs })),
    typing: typing.top(12, 2).map((x) => ({ field: x.key, visits: x.sessions, recordings: x.recs })),
    switched_tab_away_on: away.top(8, 3).map((x) => ({ page: x.key, visits: x.sessions })),
    largest_paint_ms_median: [...paint.entries()].filter(([, v]) => v.length >= 5).map(([k, v]) => ({ page_and_device: k, visits: v.length, median_ms: Math.round(median(v)) })).sort((a, b) => b.visits - a.visits).slice(0, 10),
  };
  // the visits worth reading in full: trouble first, then carts that did not finish, then the longest engaged visits
  const score = ({ r, s }: { r: InsightRow; s: Story }) =>
    s.problems.reduce((a, p) => a + (p.k === "rage" ? 6 : p.k === "error" ? 5 : 3) * Math.min(p.n, 3), 0) +
    s.clicks.filter((c) => c.d).length * 2 +
    (stage.cart!.has(r.rec) && !stage.done!.has(r.rec) ? 8 : 0) +
    (stage.done!.has(r.rec) ? 4 : 0) +
    Math.min(s.pages.length, 6) + Math.min(s.clicks.length, 10) / 2;
  const picked = [...stories].filter(({ s }) => s.clicks.length || s.pages.length > 1).sort((a, b) => score(b) - score(a) || a.r.rec.localeCompare(b.r.rec)).slice(0, SAMPLES);
  const samples = picked.map(({ r, s }) => {
    const text = storyText(s, [`Recording ${r.rec}: ${r.device ?? "?"}, ${r.country ?? "?"}, ${Math.round(r.dur_ms / 1000)} s, ${s.pages.length} page${s.pages.length === 1 ? "" : "s"}`]);
    return { rec: r.rec, text: text.length > SAMPLE_CHARS ? `${text.slice(0, SAMPLE_CHARS)}\n  (cut)` : text };
  });
  return { digest, samples, recs: new Set(stories.map((x) => x.r.rec)) };
}

export interface Suggestion {
  title: string;
  page: string;
  now: string;
  fix: string;
  evidence: string;
  impact: "high" | "medium" | "low";
  recordings: string[];
  /** At most two visits that show it, each with the moment to open it at (ms from the visit's start) and what happens there. */
  examples?: Example[];
}
export interface Example {
  rec: string;
  at: number;
  what: string;
}
export interface Insights {
  headline: string;
  intro: string;
  suggestions: Suggestion[];
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "intro", "suggestions", "checked"],
  properties: {
    checked: CHECKED_SCHEMA,
    headline: { type: "string" },
    intro: { type: "string" },
    suggestions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "page", "now", "fix", "evidence", "impact", "recordings", "examples"],
        properties: {
          title: { type: "string" },
          page: { type: "string" },
          now: { type: "string" },
          fix: { type: "string" },
          evidence: { type: "string" },
          impact: { type: "string", enum: ["high", "medium", "low"] },
          recordings: { type: "array", items: { type: "string" } },
          examples: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["recording", "second", "what"],
              properties: { recording: { type: "string" }, second: { type: "number" }, what: { type: "string" } },
            },
          },
        },
      },
    },
  },
};

const SYSTEM = `You are Cluks, the analyst inside GenClass. You have just gone through a website's recent visitor recordings: you get them as a digest (every visit added up) and a dozen full visit stories. Your job: tell the owner the 3 to 5 changes that would most improve the site for real visitors (more orders or sign-ups, less confusion, fewer support questions), from what the recordings show.

Rules:
- Every suggestion must come from the data. Quote the numbers (visits, shares, seconds) and name the exact page and element as the digest names them. If the data does not show it, do not say it.
- Rank by reach: how many visits it touches, and how close those visitors were to buying or signing up. Start from drop_offs (the step that loses the most visitors, and how long they stayed before giving up) and exit_pages; a step where people spend minutes and then leave is a strong sign something there is hard or broken. Then entry pages most visits leave from.
- A suggestion must rest on at least 3 visits, unless it is a clear bug (a JavaScript error, a duplicate request, clicks with no response on something that looks clickable); then say how many visits showed it. Never build one on a single visitor's habits.
- "evidence" says it as "N of M visits" where you can.
- A visit that ends on a checkout or payment page may have gone on to an outside payment page (Stripe, PayPal, Shopify), which recordings cannot follow: say that this is possible instead of calling it a bug, and suggest what to check.
- "now": what visitors have to do today, step by step, in plain words, as you saw it in the recordings.
- "fix": a concrete change a developer can make this week on that page (what to show, move, link, remove or make clickable). No generic advice: never "improve UX", "A/B test", "add analytics", "optimize performance" without saying exactly what.
- Clicks with no response on an element that looks clickable, rage clicks and JavaScript errors are likely bugs: say so plainly.
- Pages are shown with :id for any product or order; route names are the site's own.
- Typed text is hidden in recordings: never guess what anyone typed.
- Some visits are quick bounces or bots: do not build a suggestion on visits with no clicks.
- "recordings": up to 3 recording ids copied from the digest or stories that show the problem best.
- "examples": the one or two visits the owner should watch to see it with their own eyes, best first: "recording" (an id from the digest or stories), "second" (the second of that visit where it happens, from the story's clock; 0 when you only know the visit from the digest), and "what" (one short line, at most 90 characters, of what the visitor does at that moment, as you saw it, e.g. "Taps Add to cart 3 times; the cart still says 1").
- "impact": high when it touches the buying or sign-up steps, or 5% of visits or more; low when it rests on fewer than 3 visits.
- "headline": one sentence with the single most important thing. "intro": one or two sentences, first person, saying how many visits you went through and the dates, and what stood out.
- Plain, short sentences. No em dashes, no hype, no emojis. Order suggestions by impact.

${CHECKED_RULES}`;

type InsightResult = Insights & { v?: number; few?: boolean; visits: number; from: string | null; to: string | null; checked?: Checked[] };

/** What a run sends for these rows, or the answer that needs no model (`few`: under MIN_VISITS recordings). Pure. */
function questionOf(rows: InsightRow[], now?: Date) {
  const { digest, samples, recs } = insightDigest(rows);
  if (Number(digest.visits) < MIN_VISITS) {
    const few: InsightResult = { headline: "", intro: "", suggestions: [], v: INSIGHT_VERSION, few: true, visits: Number(digest.visits), from: null, to: null };
    return { few };
  }
  const asked = candidates(evidenceOf(rows, now));
  return { few: null, digest, samples, recs, asked, problems: problemsToCheck(asked, storiesOf(rows)) };
}
type InsightQuestion = Extract<ReturnType<typeof questionOf>, { few: null }>;

/**
 * One run: the digest and the samples to the model, its answer checked. Null when the model is unavailable or the day's
 * calls are used up (`who.busy`). `shopify`: the site is a Shopify store.
 */
async function askInsights(env: ModelEnv, f: Fetch, rows: InsightRow[], q: InsightQuestion, who: ModelCaller, shopify: boolean): Promise<InsightResult | null> {
  const body = (model: string, samples: InsightQuestion["samples"]): Record<string, unknown> => ({
    model,
    input: [
      { role: "system", content: shopify ? `${SYSTEM}\n\nThis site is a Shopify store:\n${SHOPIFY_INSIGHT_RULES}` : SYSTEM },
      { role: "user", content: `The digest (data):\n${JSON.stringify(q.digest)}\n\nproblems_to_check (data):\n${JSON.stringify(q.problems)}\n\nFull visit stories (data):\n\n${samples.map((x) => x.text).join("\n\n---\n\n")}` },
    ],
    text: { format: { type: "json_schema", name: "cluks_insights", strict: true, schema: SCHEMA } },
    reasoning: { effort: "medium" },
    max_output_tokens: 14000,
  });
  // a very busy site in a script of three bytes a letter can be more than one request holds (MAX_REQUEST_BYTES): the
  // stories are the most telling first, so the last ones stay out
  const samples = fitting(q.samples, (some) => body("", some));
  const msg = await modelResponse(env, f, who, "cluks-insights", (model) => body(model, samples), RUN_TIMEOUT_MS);
  const got = parseInsights(msg?.content ?? null, q.recs);
  if (!got) return null;
  withMoments(got.suggestions, rows);
  return { ...got, v: INSIGHT_VERSION, visits: Number(q.digest.visits), from: q.digest.from as string | null, to: q.digest.to as string | null, checked: parseChecked(checkedOf(msg?.content ?? null), q.asked) };
}

/** questionOf and askInsights in one: the suggestions for these rows, with no model asked for too few. */
export async function runInsights(env: ModelEnv, f: Fetch, rows: InsightRow[], who: ModelCaller, o: { shopify?: boolean; now?: Date } = {}): Promise<InsightResult | null> {
  const q = questionOf(rows, o.now);
  return q.few ?? askInsights(env, f, rows, q, who, !!o.shopify);
}

/** The answer's own `checked` list, not yet checked: parseInsights has already read the same text as JSON. */
function checkedOf(text: string | null): unknown {
  try {
    return (JSON.parse(text ?? "") as { checked?: unknown }).checked;
  } catch {
    return null;
  }
}

/** The rows' stories by recording, the damaged ones left out. */
function storiesOf(rows: InsightRow[]): Map<string, Story> {
  const stories = new Map<string, Story>();
  for (const r of rows) {
    try {
      const st = JSON.parse(r.story) as Story;
      if (st && Array.isArray(st.pages)) stories.set(r.rec, tidyStory(st));
    } catch {
      /* a damaged story */
    }
  }
  return stories;
}

/** The model's answer, checked: strings cut, at most 5 suggestions, recording ids only from these recordings. */
export function parseInsights(text: string | null, recs: Set<string>): Insights | null {
  if (!text) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s*—\s*/g, ", ").trim().slice(0, max) : "");
  const list = Array.isArray(j.suggestions) ? (j.suggestions as Record<string, unknown>[]) : [];
  const suggestions = list.slice(0, 5).map((s) => ({
    title: str(s.title, 140), page: str(s.page, 120), now: str(s.now, 700), fix: str(s.fix, 700), evidence: str(s.evidence, 400),
    impact: (["high", "medium", "low"].includes(String(s.impact)) ? s.impact : "medium") as Suggestion["impact"],
    recordings: (Array.isArray(s.recordings) ? s.recordings : []).map(String).filter((r) => recs.has(r)).slice(0, 3),
    examples: examplesOf(s.examples, recs, str),
  })).filter((s) => s.title && s.fix);
  for (const x of suggestions) if (!x.examples.length) x.examples = x.recordings.slice(0, 2).map((rec) => ({ rec, at: 0, what: "" }));
  return { headline: str(j.headline, 240), intro: str(j.intro, 500), suggestions };
}

/** The model's examples, checked: known recordings only, each once, at most two. Pure. */
function examplesOf(v: unknown, recs: Set<string>, str: (v: unknown, max: number) => string): Example[] {
  const out: Example[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const rec = String(e.recording ?? "");
    if (!recs.has(rec) || out.some((x) => x.rec === rec)) continue;
    const sec = Number(e.second);
    out.push({ rec, at: Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0, what: str(e.what, 120) });
    if (out.length === 2) break;
  }
  return out;
}

const routeOf = (r: string): string => r.trim().toLowerCase().replace(/\/+$/, "") || "/";

/**
 * Each example's moment, from its story when the model gave none or one past the visit's end: the first problem on the
 * suggestion's page (a rage click, an error, a finding), else its first click with no response, else the moment the
 * visitor opened that page. Changes `list` in place.
 */
export function withMoments(list: Suggestion[], rows: InsightRow[]): void {
  const stories = storiesOf(rows);
  for (const x of list) {
    for (const e of x.examples ?? []) {
      const st = stories.get(e.rec);
      if (!st) continue;
      if (e.at > 0 && e.at <= (st.ms || Infinity)) continue;
      const want = routeOf(x.page);
      const pages = st.pages.filter((p) => routeOf(p.route) === want);
      const on = new Set(pages.map((p) => p.i));
      const problem = (st.problems ?? []).find((p) => on.has(p.p));
      const dead = (st.clicks ?? []).find((c) => on.has(c.p) && (c.d || c.r));
      e.at = Math.max(0, problem?.t ?? dead?.t ?? pages[0]?.t ?? 0);
    }
  }
}

// ------------------------------------------------------------------------------------------------------- route

async function recentRows(db: D1Like, token: string, now: Date, days = INSIGHT_DAYS): Promise<InsightRow[]> {
  const since = new Date(now.getTime() - days * 864e5).toISOString();
  const r = await db
    .prepare(`SELECT r.rec AS rec, r.started AS started, r.device AS device, r.country AS country, r.dur_ms AS dur_ms, r.pages AS pages, r.clicks AS clicks, r.last_at AS last_at, s.story AS story FROM watch_recordings r JOIN watch_stories s ON s.token = r.token AND s.rec = r.rec WHERE r.token = ? AND r.last_at >= ? ORDER BY r.last_at DESC LIMIT ${INSIGHT_RECORDINGS}`)
    .bind(token, since)
    .all<InsightRow>();
  return r.results ?? [];
}

/** Whether a project is a Shopify store's app (src/shopify/): its suggestions get Shopify's rules. False before migration 0042. */
export async function isShopifyStore(db: D1Like, token: string): Promise<boolean> {
  try {
    return !!(await db.prepare("SELECT 1 AS x FROM shopify_shops WHERE token = ?").bind(token).first<{ x: number }>());
  } catch {
    return false;
  }
}

/** Kept or new suggestions as a reader gets them: without the problems' verdicts, which have their own readers (recordedFor). */
function shown(result: object): object {
  const { checked: _checked, ...rest } = result as { checked?: unknown };
  return rest;
}

/**
 * The problems the recordings of the last `days` show (30 at most), each with what visitors did next, and Cluks's
 * verdict on those the last run checked. Asks no model: an app whose recordings Cluks has not gone through has the
 * evidence and no verdict. `fix`: whether the reader's plan shows how to fix problems. Throws when the recordings
 * cannot be read.
 */
export async function recordedFor(db: D1Like, now: Date, token: string, days: number, o: { fix: boolean }): Promise<{ visits: number; days: number; checkedAt: string | null; problems: Recorded[]; more: number }> {
  const span = Math.min(Math.max(1, days), INSIGHT_DAYS);
  const rows = await recentRows(db, token, now, span);
  const list = evidenceOf(rows, now);
  let checked: Checked[] = [];
  let checkedAt: string | null = null;
  if (list.length) {
    try {
      const kept = await db.prepare("SELECT made, result FROM cluks_insights WHERE token = ?").bind(token).first<{ made: string; result: string }>();
      if (kept && now.getTime() - Date.parse(kept.made) < CHECKED_MS) {
        checked = readChecked((JSON.parse(kept.result) as { checked?: unknown }).checked);
        checkedAt = checked.length ? kept.made : null;
      }
    } catch {
      // before migration 0034, or a damaged copy: the evidence alone
    }
  }
  return { visits: list[0]?.of ?? rows.length, days: span, checkedAt, ...recordedProblems(list, checked, { fix: o.fix, kept: new Set(rows.map((r) => r.rec)) }) };
}

const RUN_KEY = "insights-run";
const WAIT_KEY = "insights-wait";
const TRIES_KEY = "insights-tries";
const COULD_NOT = "Cluks could not finish this time. Try again in a few minutes.";
const GOING = "Cluks is going through your recordings now. Look again in a minute.";

/** An app a run holds: the row's day and the time the hold ends (ms), which only the run that wrote it may move. */
interface Hold {
  token: string;
  day: string;
  until: number;
}

/**
 * Takes the app for one run: null while another run has it, and for RETRY_MS from the start of one that failed, so two
 * requests at the same moment make one call and a run that failed is not repeated by every page that opens. One
 * statement; the row holds the time the hold ends (ms). Null too when it cannot be kept: no hold, no run.
 */
async function holdRun(db: D1Like, token: string, now: Date): Promise<Hold | null> {
  const hold = { token, day: now.toISOString().slice(0, 10), until: now.getTime() + HOLD_MS };
  try {
    const r = await db
      .prepare("INSERT INTO suggest_usage (account_id, day, runs) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM suggest_usage WHERE account_id IN (?, ?) AND runs > ?) ON CONFLICT (account_id, day) DO UPDATE SET runs = excluded.runs RETURNING runs")
      .bind(`${RUN_KEY}:${token}`, hold.day, hold.until, `${RUN_KEY}:${token}`, `${WAIT_KEY}:${token}`, now.getTime())
      .first<{ runs: number }>();
    return r ? hold : null;
  } catch {
    return null;
  }
}

/** Whether a run has the app now, for the reader it turned away (else the app waits after one that failed). */
async function runGoing(db: D1Like, token: string, now: Date): Promise<boolean> {
  const r = await db.prepare("SELECT 1 AS x FROM suggest_usage WHERE account_id = ? AND runs > ?").bind(`${RUN_KEY}:${token}`, now.getTime()).first<{ x: number }>().catch(() => null);
  return !!r;
}

/**
 * Does a run's work while its hold is renewed every RENEW_MS. When the work is cut off so is the renewing, and the app
 * is free HOLD_MS after the last one. A hold that lapsed and was taken by another run is not taken back. `now` is the
 * time the hold was taken; the time since is the machine's, because it is how long the work has really gone on.
 */
async function whileHeld<T>(db: D1Like, hold: Hold, now: Date, work: () => Promise<T>): Promise<T> {
  const began = Date.now();
  let last: Promise<unknown> = Promise.resolve();
  const renew = async (): Promise<void> => {
    const until = now.getTime() + (Date.now() - began) + HOLD_MS;
    const r = await db.prepare("UPDATE suggest_usage SET runs = ? WHERE account_id = ? AND day = ? AND runs = ? RETURNING runs").bind(until, `${RUN_KEY}:${hold.token}`, hold.day, hold.until).first<{ runs: number }>();
    if (r) hold.until = until;
  };
  const timer = setInterval(() => (last = last.then(renew).catch(() => undefined)), RENEW_MS);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    await last;
  }
}

/** Lets the app go. `failed`: a model was asked and there is nothing to show, so the app waits until RETRY_MS from `now`. */
async function endRun(db: D1Like, hold: Hold, now: Date, failed: boolean): Promise<void> {
  if (failed) {
    await db
      .prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, ?) ON CONFLICT (account_id, day) DO UPDATE SET runs = excluded.runs")
      .bind(`${WAIT_KEY}:${hold.token}`, hold.day, now.getTime() + RETRY_MS)
      .run()
      .catch(() => undefined);
  }
  await db.prepare("DELETE FROM suggest_usage WHERE account_id = ? AND day = ? AND runs = ?").bind(`${RUN_KEY}:${hold.token}`, hold.day, hold.until).run().catch(() => undefined);
}

interface Kept {
  made: string;
  result: string;
}
async function keptRun(db: D1Like, token: string): Promise<Kept | null> {
  try {
    return await db.prepare("SELECT made, result FROM cluks_insights WHERE token = ?").bind(token).first<Kept>();
  } catch {
    return null; // before migration 0034
  }
}

/** Who asks for suggestions. */
export interface InsightsAsker {
  /** An account id, or "shop:<store>": for the budget a minute. */
  id: string;
  /** What its runs of the day are counted under (src/suggest.ts runKeys). */
  runs: RunNames;
  /** Its share of the server's day. */
  share: ModelShare;
  /** ctx.waitUntil: gives the run a moment to finish when the reader leaves the page. */
  waitUntil?: (p: Promise<unknown>) => void;
}

/**
 * The project's suggestions as its readers get them: the kept ones, or a new run when there are none or they are a
 * day old; `refresh` runs again (at most once an hour). Past a limit (the header has them) the kept ones, whatever their
 * age, or a sentence that says when to look again. A JSON body for the route that asked.
 */
export async function insightsFor(db: D1Like, env: ModelEnv & Pick<Env, "AUTH_LIMIT">, f: Fetch, now: Date, token: string, refresh: boolean, asker: InsightsAsker): Promise<Record<string, unknown>> {
  const bodyOf = (k: Kept, more: object = {}): Record<string, unknown> | null => {
    try {
      return { ok: true, made: k.made, kept: true, ...more, ...shown(JSON.parse(k.result) as object) };
    } catch {
      return null; // a damaged copy
    }
  };
  /** The kept ones when they are new enough for this request. */
  const newEnough = (k: Kept | null): Record<string, unknown> | null => {
    const age = k ? now.getTime() - Date.parse(k.made) : Infinity;
    return k && (age < MIN_GAP_MS || (!refresh && age < STALE_MS && k.result.includes(`"v":${INSIGHT_VERSION},`))) ? bodyOf(k) : null;
  };
  const kept = await keptRun(db, token);
  const good = newEnough(kept);
  if (good) return good;
  /** No new run: the last one's suggestions, or why there are none. */
  const instead = (error: string): Record<string, unknown> => (kept && bodyOf(kept, { stale: true })) || { ok: false, error };

  if (await overBudget(env.AUTH_LIMIT, "insights", asker.id)) return instead("That was a lot of apps in a minute. Look again in a moment.");
  let rows: InsightRow[] = [];
  try {
    rows = await recentRows(db, token, now);
  } catch {
    return { ok: false, error: "could not read the recordings" };
  }
  const q = questionOf(rows, now);
  if (q.few) return { ok: true, made: now.toISOString(), kept: false, ...q.few }; // nothing to keep
  if (!hasModel(env)) return instead(COULD_NOT);
  const run = async (): Promise<Record<string, unknown>> => {
    const hold = await holdRun(db, token, now);
    // another run has the app, or one failed a moment ago: its suggestions when it has just kept them
    if (!hold) return newEnough(await keptRun(db, token)) ?? instead((await runGoing(db, token, now)) ? GOING : COULD_NOT);
    if ((await claimRun(db, asker.runs, now, INSIGHTS_PER_DAY)) === null) {
      await endRun(db, hold, now, false);
      return instead("Cluks has gone through your recordings as often as it can today. Look again tomorrow.");
    }
    const who: ModelCaller = { db, now, share: asker.share };
    const result = await whileHeld(db, hold, now, async () => askInsights(env, f, rows, q, who, await isShopifyStore(db, token))).catch(() => null);
    if (!result) {
      await endRun(db, hold, now, !who.busy);
      if (!who.busy) return instead(COULD_NOT);
      // the server's model calls for the day are used up: nothing was asked, so nothing is counted
      await giveBackRun(db, asker.runs, now);
      return instead("Cluks is busy today. Look again tomorrow.");
    }
    const made = now.toISOString();
    // what could not be kept is shown to this reader only, and must not be made again for each of the next ones
    await endRun(db, hold, now, !(await keep(db, token, made, result)));
    return { ok: true, made, kept: false, ...shown(result) };
  };
  const done = run();
  asker.waitUntil?.(done.catch(() => undefined));
  return done;
}

/**
 * For anyone who may read the app (its owner, its team):
 * GET /api/account/projects/<id>/cluks/insights: insightsFor.
 * GET /api/account/projects/<id>/cluks/problems?range=: recordedFor, for the dashboard's Problems. A plan without the
 * problems gets none, and one without how to fix them gets no fix.
 */
export async function routeInsights(c: C | null, request: Request, path: string, f: Fetch): Promise<Response | null> {
  const m = /^\/api\/account\/projects\/([^/]+)\/cluks\/(insights|problems)$/.exec(path);
  if (!m || !c) return null;
  if (request.method !== "GET") return fail(405, "method not allowed");
  const a = await authenticate(c);
  if (!a) return fail(401, "not signed in");
  const p = await readableProject(c, a.account.id, m[1]!);
  if (!p || !p.token) return fail(404, "not found");
  // an app its account's plan does not cover shows no dashboard, and asks no model either
  const access = await projectAccess(c.db, p, c.env, c.now);
  if (!hasDashboard(access)) return lockedJson(c, access, p.id);
  if (m[2] === "problems") {
    if (!hasProblems(access)) return json(200, { ok: true, visits: 0, days: 0, checkedAt: null, problems: [], more: 0 });
    const range = c.url.searchParams.get("range") ?? "";
    const days = Object.prototype.hasOwnProperty.call(RANGE_DAYS, range) ? RANGE_DAYS[range as Range] : INSIGHT_DAYS;
    try {
      return json(200, { ok: true, ...(await recordedFor(c.db, c.now, p.token, days, { fix: hasPrompts(access) })) });
    } catch {
      return fail(500, "could not read the recordings");
    }
  }
  const share = await personShare(a.account, async () => pays(access) || (await workingAccess(c, a.account.id)).paying);
  const asker: InsightsAsker = { id: a.account.id, runs: await runKeys(a.account, c.now, "insights:"), share, waitUntil: c.opts.waitUntil };
  const body = await insightsFor(c.db, c.env, f, c.now, p.token, c.url.searchParams.get("refresh") === "1", asker);
  if (body.ok === false && body.error === "could not read the recordings") return fail(500, "could not read the recordings");
  return json(200, body);
}

/** Keeps a run's suggestions for the app's readers; false when it could not (before migration 0034: shown, not kept). */
async function keep(db: D1Like, token: string, made: string, result: { visits: number }): Promise<boolean> {
  try {
    await db.prepare("INSERT INTO cluks_insights (token, made, visits, result) VALUES (?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET made = excluded.made, visits = excluded.visits, result = excluded.result").bind(token, made, result.visits, JSON.stringify(result)).run();
    return true;
  } catch {
    return false;
  }
}

/**
 * Made ahead (the 20-minute cron), so the side panel opens with the suggestions ready: apps in an account, and Shopify
 * stores' apps (which have none), with MIN_VISITS recordings or more in INSIGHT_DAYS and no suggestions from the last
 * day (or from an older agent), two per sweep. An app whose run fails is tried SWEEP_TRIES times a day at most, after
 * every app that was tried less, so apps that keep failing never hold up the others. The calls are the background's
 * share of the server's day (src/model-budget.ts).
 */
export async function insightSweep(env: Env, f: Fetch, now: Date): Promise<number> {
  const db = env.DB;
  if (!db || !hasModel(env)) return 0;
  const owedSql = (who: string) =>
    `SELECT p.token AS token, p.id AS id, p.account_id AS account_id, COALESCE((SELECT t.runs FROM suggest_usage t WHERE t.account_id = '${TRIES_KEY}:' || p.token AND t.day = ?), 0) AS tries ` +
    `FROM projects p WHERE ${who} AND tries < ? AND (SELECT count(*) FROM watch_stories s WHERE s.token = p.token AND s.last_at >= ?) >= ? AND NOT EXISTS (SELECT 1 FROM cluks_insights i WHERE i.token = p.token AND i.made > ? AND instr(i.result, ?) > 0) ` +
    `AND NOT EXISTS (SELECT 1 FROM suggest_usage h WHERE h.account_id IN ('${RUN_KEY}:' || p.token, '${WAIT_KEY}:' || p.token) AND h.runs > ?) ORDER BY tries LIMIT 2`;
  const binds = [now.toISOString().slice(0, 10), SWEEP_TRIES, new Date(now.getTime() - INSIGHT_DAYS * 864e5).toISOString(), MIN_VISITS, new Date(now.getTime() - STALE_MS).toISOString(), `"v":${INSIGHT_VERSION},`, now.getTime()];
  type Owed = { token: string; id: string | null; account_id: string | null };
  let owed: { results?: Owed[] };
  try {
    owed = await db.prepare(owedSql("(p.account_id IS NOT NULL OR EXISTS (SELECT 1 FROM shopify_shops sh WHERE sh.token = p.token AND sh.uninstalled IS NULL))")).bind(...binds).all<Owed>();
  } catch {
    owed = await db.prepare(owedSql("p.account_id IS NOT NULL")).bind(...binds).all<Owed>(); // before migration 0042
  }
  let made = 0;
  const began = Date.now();
  for (const p of owed.results ?? []) {
    // the first app's run can take minutes: a hold runs from the time it is taken
    const at = new Date(now.getTime() + (Date.now() - began));
    // null: a reader's run took the app since the query
    const hold = await holdRun(db, p.token, at);
    if (!hold) continue;
    let failed = true;
    try {
      // the try counts even when the day's calls turn it away: the apps behind it get their turn
      if ((await claimRun(db, `${TRIES_KEY}:${p.token}`, now, SWEEP_TRIES)) === null) {
        failed = false;
        continue;
      }
      const who: ModelCaller = { db, now, share: await backgroundShare(db, p.account_id, pays(await projectAccess(db, p, env, now))) };
      const result = await whileHeld(db, hold, at, async () => runInsights(env, f, await recentRows(db, p.token, now), who, { shopify: await isShopifyStore(db, p.token), now }));
      if (result) {
        failed = !(await keep(db, p.token, now.toISOString(), result));
        made++;
      } else if (who.busy) failed = false;
    } catch {
      console.log("cluks-insights: one app's run did not finish; the others go on");
    } finally {
      await endRun(db, hold, at, failed);
    }
  }
  return made;
}
