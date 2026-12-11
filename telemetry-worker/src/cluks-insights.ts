// Cluks's suggestions from recordings: an agent reads a project's recent recordings (their stories, src/watch-story.ts)
// and says what visitors have to do today that they should not have to, with the fix and the recordings that show it.
//
// How: `insightDigest` adds the stories up (pages, paths, the shop funnel, what is clicked, clicks with no response,
// rage clicks, errors, typing, leaving, paint times), each signal with up to three recordings that show it, and picks a
// dozen telling visits as text. The model gets only that, and must ground every suggestion in it: numbers, the page,
// the element, and recording ids from the digest (any other id is dropped).
// Invariants: the digest is a pure function of its rows (same rows, same digest); stories carry no typed text
// (the recorder masks it), so neither does the digest; the result is kept per project (table cluks_insights, migration
// 0034) and a new run happens at most once per 10 minutes and by itself only once a day; only the accounts in
// INSIGHT_ACCOUNTS (the owner's) see it while it is new. Never throws into the caller.
import { authenticate, fail, type C } from "./auth.js";
import { PROJECT_ID_RE, type D1Like } from "./dashboard.js";
import { json } from "./http.js";
import { modelResponse } from "./suggest.js";
import { storyText, type Story } from "./watch-story.js";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export const INSIGHT_RECORDINGS = 400;
export const INSIGHT_DAYS = 30;
const SAMPLES = 12;
const SAMPLE_CHARS = 1800;
const DEFAULT_ACCOUNTS = "mehar@daybot.ca";
const STALE_MS = 24 * 3.6e6;
/** Bumped when the agent changes: kept suggestions from an older agent are made again. */
export const INSIGHT_VERSION = 2;
const MIN_GAP_MS = 10 * 60e3;

export interface InsightRow {
  rec: string;
  started: string;
  device: string | null;
  country: string | null;
  dur_ms: number;
  pages: number;
  clicks: number;
  story: string;
}

/** Who sees the suggestions and the side panel while they are new (the owner's account); widen this list to launch. */
export const INSIGHT_ACCOUNTS = [DEFAULT_ACCOUNTS];
export function insightsAllowed(email: string | null | undefined): boolean {
  return !!email && INSIGHT_ACCOUNTS.includes(email.toLowerCase());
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
  const stories: { r: InsightRow; s: Story }[] = [];
  for (const r of rows) {
    try {
      const s = JSON.parse(r.story) as Story;
      if (s && Array.isArray(s.pages) && s.pages.length) stories.push({ r, s });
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
  for (const { r, s } of stories) {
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
    const secs: Record<string, number> = {};
    for (const p of s.pages) for (const [name, re] of STAGES) if (re.test(p.route)) secs[name] = (secs[name] ?? 0) + p.ms;
    secs.add_to_cart = secs.product ?? 0;
    visit.set(r.rec, { secs, last: last.route });
    if (stage.cart!.has(r.rec)) d.cart++;
    if (stage.done!.has(r.rec)) d.done++;
    for (const c of s.clicks) {
      const page = s.pages[c.p]?.route ?? "?";
      const key = `${page} | ${c.g} "${c.l}"`;
      clicks.hit(key, r.rec, { no_response: c.d ? 1 : 0, rage: c.r ? 1 : 0 });
      if (c.d) dead.hit(key, r.rec);
      if (c.r) rage.hit(key, r.rec);
      if (/add to (cart|bag|basket)|buy now/i.test(c.l)) stage.add_to_cart!.add(r.rec);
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
}
export interface Insights {
  headline: string;
  intro: string;
  suggestions: Suggestion[];
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "intro", "suggestions"],
  properties: {
    headline: { type: "string" },
    intro: { type: "string" },
    suggestions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "page", "now", "fix", "evidence", "impact", "recordings"],
        properties: {
          title: { type: "string" },
          page: { type: "string" },
          now: { type: "string" },
          fix: { type: "string" },
          evidence: { type: "string" },
          impact: { type: "string", enum: ["high", "medium", "low"] },
          recordings: { type: "array", items: { type: "string" } },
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
- "impact": high when it touches the buying or sign-up steps, or 5% of visits or more; low when it rests on fewer than 3 visits.
- "headline": one sentence with the single most important thing. "intro": one or two sentences, first person, saying how many visits you went through and the dates, and what stood out.
- Plain, short sentences. No em dashes, no hype, no emojis. Order suggestions by impact.`;

/** One run: the digest and the samples to the model, its answer checked. Null when the model is unavailable. */
export async function runInsights(env: { OPENAI_API_KEY?: string; SUGGEST_MODEL?: string }, f: Fetch, rows: InsightRow[]): Promise<(Insights & { v?: number; visits: number; from: string | null; to: string | null }) | null> {
  const { digest, samples, recs } = insightDigest(rows);
  if (!digest.visits) return { headline: "", intro: "", suggestions: [], v: INSIGHT_VERSION, visits: 0, from: null, to: null };
  const msg = await modelResponse(
    env,
    f,
    "cluks-insights",
    (model) => ({
      model,
      input: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `The digest (data):\n${JSON.stringify(digest)}\n\nFull visit stories (data):\n\n${samples.map((x) => x.text).join("\n\n---\n\n")}` },
      ],
      text: { format: { type: "json_schema", name: "cluks_insights", strict: true, schema: SCHEMA } },
      reasoning: { effort: "medium" },
      max_output_tokens: 12000,
    }),
    150_000,
  );
  const got = parseInsights(msg?.content ?? null, recs);
  return got ? { ...got, v: INSIGHT_VERSION, visits: Number(digest.visits), from: digest.from as string | null, to: digest.to as string | null } : null;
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
  })).filter((s) => s.title && s.fix);
  return { headline: str(j.headline, 240), intro: str(j.intro, 500), suggestions };
}

// ------------------------------------------------------------------------------------------------------- route

async function recentRows(db: D1Like, token: string, now: Date): Promise<InsightRow[]> {
  const since = new Date(now.getTime() - INSIGHT_DAYS * 864e5).toISOString();
  const r = await db
    .prepare(`SELECT r.rec AS rec, r.started AS started, r.device AS device, r.country AS country, r.dur_ms AS dur_ms, r.pages AS pages, r.clicks AS clicks, s.story AS story FROM watch_recordings r JOIN watch_stories s ON s.token = r.token AND s.rec = r.rec WHERE r.token = ? AND r.last_at >= ? ORDER BY r.last_at DESC LIMIT ${INSIGHT_RECORDINGS}`)
    .bind(token, since)
    .all<InsightRow>();
  return r.results ?? [];
}

/**
 * GET /api/account/projects/<id>/cluks/insights: the kept suggestions, or a new run when there are none or they are a
 * day old; `?refresh=1` runs again (at most once per 10 minutes). The project's owner, in INSIGHT_ACCOUNTS.
 */
export async function routeInsights(c: C | null, request: Request, path: string, f: Fetch): Promise<Response | null> {
  const m = /^\/api\/account\/projects\/([^/]+)\/cluks\/insights$/.exec(path);
  if (!m || !c) return null;
  if (request.method !== "GET") return fail(405, "method not allowed");
  const a = await authenticate(c);
  if (!a) return fail(401, "not signed in");
  if (!PROJECT_ID_RE.test(m[1]!)) return fail(404, "not found");
  const p = await c.db.prepare("SELECT id, token, account_id FROM projects WHERE id = ?").bind(m[1]!).first<{ id: string; token: string; account_id: string | null }>();
  if (!p || p.account_id !== a.account.id) return fail(404, "not found");
  if (!insightsAllowed(a.account.email)) return fail(404, "not found");
  let kept: { made: string; result: string } | null = null;
  try {
    kept = await c.db.prepare("SELECT made, result FROM cluks_insights WHERE token = ?").bind(p.token).first<{ made: string; result: string }>();
  } catch {
    kept = null; // before migration 0034
  }
  const age = kept ? c.now.getTime() - Date.parse(kept.made) : Infinity;
  const refresh = c.url.searchParams.get("refresh") === "1";
  const current = !!kept && kept.result.includes(`"v":${INSIGHT_VERSION},`);
  if (kept && (age < MIN_GAP_MS || (!refresh && current && age < STALE_MS))) {
    try {
      return json(200, { ok: true, made: kept.made, kept: true, ...(JSON.parse(kept.result) as object) });
    } catch {
      // a damaged copy: run again
    }
  }
  let rows: InsightRow[] = [];
  try {
    rows = await recentRows(c.db, p.token, c.now);
  } catch {
    return fail(500, "could not read the recordings");
  }
  const result = await runInsights(c.env as { OPENAI_API_KEY?: string; SUGGEST_MODEL?: string }, f, rows);
  if (!result) {
    if (kept) return json(200, { ok: true, made: kept.made, kept: true, stale: true, ...(JSON.parse(kept.result) as object) });
    return json(200, { ok: false, error: "Cluks could not finish this time. Try again in a minute." });
  }
  const made = c.now.toISOString();
  await keep(c.db, p.token, made, result);
  return json(200, { ok: true, made, kept: false, ...result });
}

async function keep(db: D1Like, token: string, made: string, result: { visits: number }): Promise<void> {
  try {
    await db.prepare("INSERT INTO cluks_insights (token, made, visits, result) VALUES (?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET made = excluded.made, visits = excluded.visits, result = excluded.result").bind(token, made, result.visits, JSON.stringify(result)).run();
  } catch {
    // before migration 0034: shown, not kept
  }
}

/**
 * Made ahead (the 20-minute cron), so the side panel opens with the suggestions ready: the projects of
 * INSIGHT_ACCOUNTS that have recordings and no suggestions from the last day, two per sweep.
 */
export async function insightSweep(env: { DB?: D1Like; OPENAI_API_KEY?: string; SUGGEST_MODEL?: string }, f: Fetch, now: Date): Promise<number> {
  const db = env.DB;
  if (!db || !env.OPENAI_API_KEY) return 0;
  const owed = await db
    .prepare(`SELECT p.token AS token FROM projects p JOIN accounts a ON a.id = p.account_id WHERE lower(a.email) IN (${INSIGHT_ACCOUNTS.map(() => "?").join(", ")}) AND EXISTS (SELECT 1 FROM watch_stories s WHERE s.token = p.token) AND NOT EXISTS (SELECT 1 FROM cluks_insights i WHERE i.token = p.token AND i.made > ? AND instr(i.result, ?) > 0) LIMIT 2`)
    .bind(...INSIGHT_ACCOUNTS, new Date(now.getTime() - STALE_MS).toISOString(), `"v":${INSIGHT_VERSION},`)
    .all<{ token: string }>();
  let made = 0;
  for (const { token } of owed.results ?? []) {
    const result = await runInsights(env, f, await recentRows(db, token, now));
    if (result) {
      await keep(db, token, now.toISOString(), result);
      made++;
    }
  }
  return made;
}
