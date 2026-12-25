// The report's good half (src/report-email.ts, src/report.ts): "To fix" next to "Going well", the traffic that opens the
// lead, the goal in the subject, what is not said twice, traffic that jumped, what the summary's model is told, and the
// email for a first or a round number. The words are src/wins.ts's: these tests build them with its own goodNews.
import { describe, expect, it } from "vitest";
import type { Stats } from "../src/dashboard.js";
import { esc } from "../src/escape.js";
import { momentWords, type Moment } from "../src/milestones.js";
import { FREE, OPEN_ACCESS, type Access } from "../src/plans.js";
import { goodEmail, goodPicks, renderReport } from "../src/report-email.js";
import { appItems, appReport, byPriority, summaryDigest, type Report } from "../src/report.js";
import { goodNews, groupsOf, sourceName, whoOf, type WinKind } from "../src/wins.js";
import { fakeStats, NOW } from "./report-helpers.js";

const ORIGIN = "https://genclass.dev";
const ID = "0123456789abcdef", OTHER = "fedcba9876543210";
const REC = "ab".repeat(8);
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
/** A plan whose apps have no visitor analytics (versions 8 and 9's Free). */
const NO_VISITORS = { ...OPEN_ACCESS, plan: { ...FREE, entitlements: { ...FREE.entitlements, analytics: false } } } as Access;

interface Shape {
  id?: string;
  name?: string;
  loads?: number;
  prevLoads?: number;
  /** 0: visits are not counted. */
  visits?: number;
  prevVisits?: number;
  kinds?: [string, string, number][];
  checks?: [string, string, number][];
  /** What the app reported itself, through its Sentry SDK. */
  errors?: number;
  sources?: [string, number, number][];
  goals?: Partial<Record<WinKind, [number, number]>>;
  reached?: string[];
  latest?: { source: string | null; country: string | null; again: boolean | null; min: number; rec?: string };
  access?: Access;
  /** false: an older server's stats, without `good`. */
  good?: boolean;
  over?: Partial<Stats>;
}
const STEP: Record<string, string> = { purchase: "/thank-you", signup: "/welcome", form: "/sent" };

/** One app's stats with the good news src/wins.ts makes of them, and its part of a report. */
function app(o: Shape) {
  const visits = o.visits ?? 412, before = o.prevVisits ?? 298, views = visits * 3;
  const goals = Object.entries(o.goals ?? {}) as [WinKind, [number, number]][];
  const pages = goals.map(([kind]) => ({ kind, step: STEP[kind]! }));
  const s = fakeStats({
    name: o.name ?? "Shop",
    kinds: o.kinds ?? [],
    checks: o.checks ?? [],
    totals: { sessions: o.loads ?? 3120, detections: (o.kinds ?? []).reduce((n, k) => n + k[2], 0), checks: (o.checks ?? []).reduce((n, k) => n + k[2], 0), ...(o.errors ? { errors: o.errors } : {}), ...(visits ? { ix_sessions: visits, ix_views: views } : {}) },
    previous: { sessions: o.prevLoads ?? 2710, detections: 0, acted: 0, checks: 0, ix_views: 0, ix_sessions: before },
    breakdowns: visits ? { ix_views: [{ key: "/", count: views }], ix_ref: (o.sources ?? []).map(([key, count]) => ({ key, count })) } : {},
    ...o.over,
  } as Partial<Stats>);
  const l = o.latest;
  const latest = l && pages[0] ? { kind: pages[0].kind, name: null, step: pages[0].step, at: ago(l.min), source: l.source, country: l.country, again: l.again, who: whoOf(l), ...(l.rec ? { rec: l.rec } : {}) } : null;
  s.wins = {
    config: { pages, no: [] },
    guesses: [],
    counts: groupsOf(pages).map((g, i) => ({ ...g, count: o.goals![g.kind]![0], previous: o.goals![g.kind]![1], ...(latest && !i ? { latest } : {}) })),
    recent: latest ? [latest] : [],
    sources: (o.sources ?? []).flatMap(([key, count, wins]) => (sourceName(key) ? [{ ...sourceName(key)!, count, wins }] : [])),
    first: visits ? "2026-09-01T00:00:00.000Z" : null,
    comparable: true,
    before,
    capped: false,
    reached: o.reached ?? [],
  } as unknown as Stats["wins"];
  if (o.good !== false) s.good = goodNews(s);
  const id = o.id ?? ID;
  const a = appReport({ id, name: s.name, token: s.token, created: s.created, last_event: s.lastEvent } as never, o.access ?? OPEN_ACCESS, s, ORIGIN, "daily");
  return { app: a, stats: s, items: appItems(a, s, null, ORIGIN, NOW) };
}
type Made = ReturnType<typeof app>;

const LINKS = { origin: ORIGIN, settings: `${ORIGIN}/account/report/email?a=x&t=y`, unsubscribe: `${ORIGIN}/api/report/unsubscribe?a=x&t=y`, account: `${ORIGIN}/account/report`, promptBase: `${ORIGIN}/account/report/prompt` };
const ACCOUNT = { id: "x", email: "owner@example.com", verified: true };
function report(made: Made[], over: Partial<Report> = {}): Report {
  return {
    kind: "report", every: "daily", generated: NOW.toISOString(), account: ACCOUNT, apps: made.map((m) => m.app), items: byPriority(made.flatMap((m) => m.items)),
    summary: null, actionsHidden: 0, problemsHidden: [], promptsHidden: 0, suggestions: [], suggestionsHidden: 0, designs: [], designsHidden: 0, showcase: [], upgrade: null, links: LINKS, promptLinks: {}, ...over,
  };
}
const send = (made: Made[], over: Partial<Report> = {}) => renderReport(report(made, over));

/** The email's words, one line per element. */
const seen = (html: string): string[] =>
  html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<title>[\s\S]*?<\/title>/, "").replace(/<div style="display:none[\s\S]*?<\/div>/, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<\/?(?:p|h1|h2|h3|td|tr|table|div)\b[^>]*>/g, "\n").replace(/<br>/g, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").split("\n").map((l) => l.trim()).filter(Boolean);
/** The lines of one column of the HTML, its heading left out. */
function col(html: string, name: "To fix" | "Going well"): string[] {
  const parts = html.split('<div class="gc-col"').slice(1);
  const at = parts.find((p) => p.includes(`>${name}</h2>`));
  return at ? seen(`<div${at.slice(0, at.indexOf("</table></div>") + 14)}`).slice(1) : [];
}

const BUSY: Shape = {
  kinds: [["duplicate", "/checkout", 4], ["stale", "/search", 6], ["slow", "/products/:id", 12]],
  checks: [["text-invisible", "/pricing", 9], ["layout-shift", "/", 31]],
  sources: [["google.com", 120, 3], ["chatgpt.com", 34, 4]],
  goals: { purchase: [9, 6] },
  latest: { source: "chatgpt.com", country: "CA", again: false, min: 140, rec: REC },
};
const TINY: Shape = { name: "Side project", loads: 14, prevLoads: 9, visits: 6, prevVisits: 4, sources: [["reddit.com", 3, 0]] };

describe("a report's two sides: to fix, going well", () => {
  it("a busy app: traffic, then at most three problems next to at most two good things; critical comes first of all", () => {
    const m = send([app(BUSY)]);
    expect(m.subject).toBe("GenClass daily report, Shop: 1 critical, 2 important, 9 purchases");
    const lines = seen(m.html);
    expect(lines.slice(2, 4)).toEqual(["1 critical problem and 2 important ones", "412 visits, up 38%. GenClass found 22 problems in the last 24 hours, and its measured checks fired 40 times, 31 of them cosmetic. First: Double submits on a payment page (/checkout)."]);
    expect(col(m.html, "To fix")).toEqual(["Double submits on a payment page (/checkout)", "Stale responses on /search", "Invisible text on /pricing", "1 more below."]);
    expect(col(m.html, "Going well")).toEqual(["9 purchases, 3 more than the day before", "Latest: a new visitor from ChatGPT, in Canada, 2 hours ago. Watch", "34 visits came from ChatGPT", "4 of them made a purchase."]);
    expect(m.html).toContain(`href="${ORIGIN}/account/apps/${ID}?rec=${REC}#recordings"`);
    expect(m.text).toContain(["TO FIX", "- Double submits on a payment page (/checkout)", "- Stale responses on /search", "- Invisible text on /pricing", "1 more below.", "", "GOING WELL", "- 9 purchases, 3 more than the day before", "  Latest: a new visitor from ChatGPT, in Canada, 2 hours ago.", "- 34 visits came from ChatGPT", "  4 of them made a purchase.", ""].join("\n"));
  });

  it("the wider side is the problems', and the two stack on a phone", () => {
    const { html } = send([app(BUSY)]);
    const widths = [...html.matchAll(/class="gc-col" style="display:inline-block;width:100%;max-width:(\d+)px/g)].map((x) => Number(x[1]));
    expect(widths).toHaveLength(2);
    expect(widths[0]! + widths[1]!).toBe(600);
    expect(widths[0]! / 600).toBeCloseTo(0.58, 2);
    expect(html.indexOf(">To fix</h2>")).toBeLessThan(html.indexOf(">Going well</h2>"));
    expect(html).toContain("@media (max-width:639px){.gc-col{max-width:100%!important}}");
    // side by side in Outlook too, which knows no inline blocks
    expect(html).toContain(`<td width="${widths[0]}" valign="top"><![endif]-->`);
    expect(html).not.toMatch(/border-radius|text-transform|[—●→✓]/);
    expect(html.length).toBeLessThan(102_000);
  });

  it("nothing is said twice: no counts under the lead, no page loads next to visits, no visit total under Visitors", () => {
    const m = send([app(BUSY)]);
    const lines = seen(m.html);
    expect(m.html).not.toContain("1 critical · 2 important");
    expect(lines.filter((l) => /412 visits/.test(l))).toHaveLength(1);
    expect(lines[lines.indexOf("Visitors") + 1]).toMatch(/^1,236 page views/);
    expect(m.text).not.toContain("had 3,120 page loads");
    // the block names a problem, the section below explains it: once
    expect(lines.filter((l) => l.startsWith("4 times in the last 24 hours."))).toHaveLength(1);
  });

  it("all clear: one line for the empty side, the goal in the subject", () => {
    const m = send([app({ ...BUSY, kinds: [], checks: [] })]);
    expect(m.subject).toBe("GenClass daily report, Shop: 9 purchases, all clear");
    expect(seen(m.html).slice(2, 4)).toEqual(["All clear on Shop", "412 visits, up 38%. Nothing broke in the last 24 hours."]);
    expect(col(m.html, "To fix")).toEqual(["Nothing to fix."]);
    expect(m.text).toContain("TO FIX\nNothing to fix.\n\nGOING WELL\n- 9 purchases");
  });

  it("nothing good: the server's own line, never padded; no goal leaves the subject as it was", () => {
    const m = send([app({ visits: 412, prevVisits: 410, kinds: [["stale", "/search", 6]], loads: 40, goals: { purchase: [0, 2] } })]);
    expect(m.subject).toBe("GenClass daily report, Shop: 1 important");
    expect(col(m.html, "Going well")).toHaveLength(1);
    expect(col(m.html, "Going well")[0]).toBe("No purchases in the last 24 hours.");
    // visits not counted at all: the page loads stay in the lead, and the side says how to count
    const none = send([app({ visits: 0, prevVisits: 0, loads: 14, prevLoads: 9 })]);
    expect(seen(none.html)[3]).toBe("Shop had 14 page loads in the last 24 hours, 56% more than the 24 hours before. Nothing broke.");
    expect(col(none.html, "Going well")).toEqual(["Visits are not counted yet. Turn on visitor counting to see purchases, sign-ups and where people come from."]);
  });

  it("a tiny app: counts, no percentages, and one next step", () => {
    const m = send([app(TINY)]);
    expect(m.subject).toBe("GenClass daily report, Side project: all clear");
    expect(seen(m.html)[3]).toBe("6 visits, 2 more than the day before. Nothing broke in the last 24 hours.");
    const well = col(m.html, "Going well");
    expect(well.slice(0, 1)).toEqual(["3 visits came from Reddit"]);
    expect(well.at(-1)).toMatch(/^Next: .+\.$/);
    expect(well.join(" ")).not.toContain("%");
    expect(m.text).toMatch(/\nNext: .+\.\n/);
  });

  it("a first purchase is the subject's, in lower case", () => {
    const m = send([app({ ...TINY, goals: { purchase: [1, 0] }, reached: ["purchase:1"], latest: { source: "chatgpt.com", country: "CA", again: false, min: 0 } })]);
    expect(m.subject).toBe("GenClass daily report, Side project: first purchase, all clear");
    expect(col(m.html, "Going well").slice(0, 2)).toEqual(["Your first purchase", "Latest: a new visitor from ChatGPT, in Canada, just now."]);
  });

  it("the comma inside 1,234 is not where the subject's words end; a key feature is no goal there", () => {
    expect(send([app({ goals: { purchase: [1234, 900] } })]).subject).toBe("GenClass daily report, Shop: 1,234 purchases, all clear");
    expect(send([app({ goals: { signup: [2, 0] }, checks: [["layout-shift", "/", 4]] })]).subject).toBe("GenClass daily report, Shop: 2 sign-ups, only cosmetic issues");
    const key = app({});
    key.app.good = { ...key.app.good!, items: [{ key: "key", title: "12 visits reached Export", detail: "" }] };
    expect(send([key]).subject).toBe("GenClass daily report, Shop: all clear");
  });

  it("only small problems: the headline does not say all clear over a list of things to fix", () => {
    const m = send([app({ kinds: [["slow", "/", 3]] })]);
    expect(seen(m.html).slice(2, 4)).toEqual(["1 thing to fix on Shop", "412 visits, up 38%. GenClass found 3 problems in the last 24 hours. Nothing critical or important."]);
    expect(m.subject).toBe("GenClass daily report, Shop: 1 thing to fix");
    expect(col(m.html, "To fix")).toEqual(["Slow operations on /"]);
    // only cosmetic ones are nothing to fix here: their one line stays below
    const c = send([app({ checks: [["layout-shift", "/", 31]] })]);
    expect(seen(c.html)[2]).toBe("Only cosmetic issues on Shop");
    expect(col(c.html, "To fix")).toEqual(["Nothing to fix."]);
    expect(c.html.split("Layout shifts")).toHaveLength(2);
    expect(c.html).not.toMatch(/worth a look|need/i);
  });

  it("problems the plan counts and does not list are not 'nothing to fix'", () => {
    const a = app({});
    a.app.limit = { limit: 5000, held: 12, from: "2026-10-01" };
    const m = send([a]);
    expect(col(m.html, "To fix")).toEqual(["12 problems are counted, not listed."]);
    expect(seen(m.html)[2]).toBe("Problems found on Shop");
    expect(m.text).toContain("TO FIX\n12 problems are counted, not listed.");
  });

  it("errors the app reported itself are not 'all clear', 'nothing broke' or 'nothing to fix'", () => {
    const m = send([app({ errors: 500 })]);
    expect(m.subject).toBe("GenClass daily report, Shop: errors found");
    expect(seen(m.html).slice(2, 4)).toEqual(["Errors found on Shop", "412 visits, up 38%."]);
    expect(col(m.html, "To fix")).toEqual(["500 errors from your app, on the dashboard."]);
    expect(m.text).toContain("TO FIX\n500 errors from your app, on the dashboard.\n");
    for (const over of [{}, { checks: [["layout-shift", "/", 31]] as [string, string, number][] }, { visits: 0, prevVisits: 0, loads: 0, prevLoads: 0 }]) {
      const x = send([app({ errors: 1, ...over })]);
      expect(col(x.html, "To fix"), JSON.stringify(over)).toEqual(["1 error from your app, on the dashboard."]);
      expect(`${x.subject}${x.html}${x.text}`).not.toMatch(/all clear|nothing broke|nothing to fix|only cosmetic|everything found/i);
    }
    // several apps: whose they are, escaped like every name
    const two = send([app({ name: "A<b>", errors: 3 }), app({ id: OTHER, name: "Blog", errors: 2 })]);
    expect(two.html).toContain(esc("5 errors from A<b> and Blog, on the dashboard."));
    expect(two.html).not.toContain("A<b>");
    expect(two.text).toContain("TO FIX\n5 errors from A<b> and Blog, on the dashboard.\n");
    // with something to list, they stand under the list; the summary's model is told how many there were
    const busy = app({ ...BUSY, errors: 500 });
    expect(col(send([busy]).html, "To fix").slice(3)).toEqual(["1 more below.", "500 errors from your app, on the dashboard."]);
    expect(send([busy]).text).toContain("1 more below.\n500 errors from your app, on the dashboard.\n\nGOING WELL");
    const small = send([app({ kinds: [["slow", "/", 3]], errors: 8 })]);
    expect(col(small.html, "To fix")).toEqual(["Slow operations on /", "8 errors from your app, on the dashboard."]);
    expect(small.html).not.toContain("Nothing critical");
    expect((summaryDigest([busy], busy.items) as { apps: object[] }).apps[0]).toMatchObject({ errors_the_app_reported: 500 });
  });

  it("an app past the plan's apps: what it had is counted, and nothing is called clear", () => {
    const off = app({ id: OTHER, name: "Blog", kinds: [["failing", "/", 9]], checks: [["layout-shift", "/", 4], ["text-invisible", "/", 2]], access: { ...OPEN_ACCESS, locked: true } as Access });
    for (const m of [send([app({ goals: { purchase: [9, 6] } }), off]), send([off])]) expect(`${m.subject}${m.html}${m.text}`).not.toMatch(/all clear|nothing broke|nothing to fix/i);
    const m = send([app({}), off]);
    expect(col(m.html, "To fix")).toEqual(["11 problems are counted, not listed."]);
    expect(m.subject).toContain("problems found");
  });

  it("rage clicks and a site that went silent are listed, so nothing says that nothing broke", () => {
    const rage = app({ over: { totals: { sessions: 3120, ix_sessions: 412, ix_views: 1236, ix_rage: 9 }, breakdowns: { ix_views: [{ key: "/", count: 1236 }], ix_rage: [{ key: "/cart\tbutton#pay", count: 9 }] } } as unknown as Partial<Stats> });
    const m = send([rage]);
    expect(col(m.html, "To fix")).toEqual(["Visitors rage-clicked on /cart"]);
    expect(`${m.html}${m.text}`).not.toMatch(/nothing broke/i);
    const gone = send([app({ visits: 0, prevVisits: 40, loads: 0, prevLoads: 300, over: { lastEvent: new Date(NOW.getTime() - 5 * 86_400_000).toISOString() } })]);
    expect(col(gone.html, "To fix")).toEqual(["No data since 2026-10-08"]);
    expect(`${gone.html}${gone.text}`).not.toMatch(/nothing broke/i);
  });

  it("an app nothing arrived from is never called clear, and the item that already says so is not repeated", () => {
    const over = { silent: true, lastEvent: ago(30 * 60) } as unknown as Partial<Stats>;
    const none = { visits: 0, prevVisits: 4, loads: 0, prevLoads: 9, over };
    const one = send([app(none)]);
    expect(one.subject).toBe("GenClass daily report, Shop: nothing arrived");
    expect(seen(one.html)[2]).toBe("Nothing arrived from Shop");
    expect(col(one.html, "To fix")).toEqual(["Nothing arrived from Shop in the last 24 hours."]);
    expect(col(one.html, "Going well").join(" ")).toContain("Check that your site is up");
    // next to an app that is well
    const two = send([app({}), app({ ...none, id: OTHER, name: "Blog" })]);
    expect(two.subject).toBe("GenClass daily report, 2 apps: nothing arrived from Blog");
    expect(two.text).toContain("TO FIX\nNothing arrived from Blog in the last 24 hours.\n");
    for (const m of [one, two]) expect(`${m.subject}${m.html}${m.text}`).not.toMatch(/all clear|nothing broke|nothing to fix/i);
    // under what there is to fix, and not again when an item says it
    expect(col(send([app(BUSY), app({ ...none, id: OTHER, name: "Blog" })]).html, "To fix").pop()).toBe("Nothing arrived from Blog in the last 24 hours.");
    const gone = send([app({ ...none, over: { ...over, lastEvent: new Date(NOW.getTime() - 5 * 86_400_000).toISOString() } })]);
    expect(col(gone.html, "To fix")).toEqual(["No data since 2026-10-08"]);
  });

  it("errors that only recordings show count one by one, also the ones it has no room for", () => {
    const err = (i: number) => ({ key: `e${i}`, kind: "js-error", impact: "slows", title: "JavaScript error", what: `boom ${i}`, page: `/p${"abcdefgh"[i]}`, times: 2, visits: 1, of: 40, left: 0, again: 0, recs: [] });
    const a = app({});
    a.app.recorded = { visits: 40, problems: Array.from({ length: 5 }, (_, i) => err(i)), more: 7 } as never;
    const m = send([{ ...a, items: appItems(a.app, a.stats, null, ORIGIN, NOW) }]);
    const [, shown, rest] = /Recordings show (\d+) problems[\s\S]*?(\d+) more below/.exec(m.text)!;
    expect(Number(shown)).toBe(12);
    expect(Number(rest)).toBe(12 - 3);
    expect(m.subject).toBe("GenClass daily report, Shop: 12 things to fix");
  });

  it("the footer promises an email at once only to an account that gets them", () => {
    const says = "You also get an email as soon as GenClass sees something critical, and for a first purchase";
    expect(send([app(BUSY)]).html).toContain(says);
    expect(send([app(BUSY)], { alerts: true }).html).toContain(says);
    const off = send([app(BUSY)], { alerts: false }).html;
    expect(off).not.toMatch(/You also get|as soon as/);
    expect(off).toContain("Stop these emails");
  });

  it("the model's summary: the traffic opens it, and its steps follow the two lists under a heading", () => {
    const summary = { headline: "Payments can go out twice", text: "The same payment was sent twice 4 times.", actions: [{ title: "Stop the double payment", why: "It can charge a customer twice.", prompt: null }] };
    const m = send([app(BUSY)], { summary });
    const lines = seen(m.html);
    expect(lines.slice(2, 4)).toEqual(["Payments can go out twice", "412 visits, up 38%. The same payment was sent twice 4 times."]);
    expect(lines.indexOf("Going well")).toBeLessThan(lines.indexOf("What to do"));
    expect(lines.indexOf("What to do")).toBeLessThan(lines.indexOf("Stop the double payment"));
    expect(m.text).toMatch(/GOING WELL[\s\S]+WHAT TO DO\n1\. Stop the double payment/);
  });
});

describe("a report about several apps", () => {
  const BLOG: Shape = { id: OTHER, name: "Blog", loads: 90, prevLoads: 80, visits: 22, prevVisits: 15, kinds: [["stale", "/search", 3]], sources: [["reddit.com", 9, 2]], goals: { signup: [2, 1] } };

  it("each side names the app, the good side takes one from each, and the traffic stands over both", () => {
    const m = send([app(BUSY), app(BLOG)]);
    expect(m.subject).toBe("GenClass daily report, 2 apps: 1 critical, 3 important, 9 purchases on Shop");
    expect(seen(m.html)).toContain("Shop 412 visits, up 38%  ·  Blog 22 visits, 7 more than the day before");
    expect(col(m.html, "To fix").slice(0, 2)).toEqual(["Double submits on a payment page (/checkout) · Shop", "Stale responses on /search · Shop and Blog"]);
    expect(col(m.html, "Going well").filter((l) => !l.startsWith("Latest"))).toEqual(["9 purchases, 3 more than the day before · Shop", "2 sign-ups, 1 more than the day before · Blog"]);
    expect(m.text).toContain("Shop: 412 visits, up 38%\nBlog: 22 visits, 7 more than the day before\n\nTO FIX");
    expect(m.text).toContain("- 2 sign-ups, 1 more than the day before (Blog)");
    // one app is not small, so no next step
    expect(m.text).not.toContain("\nNext: ");
  });

  it("the second place goes back to the first app when no other has news, and a goal comes before a source", () => {
    const quiet = app({ id: OTHER, name: "Blog", loads: 40, visits: 30, prevVisits: 30 });
    expect(goodPicks(report([app(BUSY), quiet])).map((x) => [x.app.name, x.item.key])).toEqual([["Shop", "purchase"], ["Shop", "ai"]]);
    const source = app({ id: OTHER, name: "Blog", sources: [["reddit.com", 9, 0]] });
    expect(goodPicks(report([source, app(BUSY)])).map((x) => [x.app.name, x.item.key])).toEqual([["Shop", "purchase"], ["Blog", "source"]]);
  });

  it("an app without visits keeps the page loads in the lead", () => {
    const m = send([app(BUSY), app({ id: OTHER, name: "Blog", visits: 0, prevVisits: 0, loads: 14 })]);
    expect(seen(m.html)[3]).toContain("Your 2 apps had 3,134 page loads");
    expect(seen(m.html)).toContain("Shop 412 visits, up 38%");
  });
});

describe("no good news to read, and plans without visitors", () => {
  it("an older server's stats, the recorded demo, a locked app, an alert: no two lists, the lead as before", () => {
    const old = app({ ...BUSY, good: false });
    expect(old.app.good).toBeNull();
    const m = send([old]);
    expect(m.html).not.toContain("Going well");
    expect(m.text).not.toMatch(/TO FIX|GOING WELL/);
    expect(m.subject).toBe("GenClass daily report, Shop: 1 critical, 2 important");
    expect(m.text).toContain("Shop had 3,120 page loads in the last 24 hours, 15% more than the 24 hours before. GenClass found 22 problems, and its measured checks fired 40 times, 31 of them cosmetic.");
    expect(m.html).toContain("1 critical · 2 important");
    // hand-made or older reports without the field at all
    const { good: _, ...bare } = old.app;
    expect(renderReport({ ...report([old]), apps: [bare as typeof old.app] })).toEqual(m);
    expect(app({ ...BUSY, over: { demo: true } as Partial<Stats> }).app.good).toBeNull();
    expect(app({ ...BUSY, access: { ...OPEN_ACCESS, locked: true } as Access }).app.good).toBeNull();
    const r = report([app(BUSY)]);
    const alert = renderReport({ ...r, kind: "alert", items: r.items.filter((i) => i.p === 0) });
    expect(alert.html).not.toContain("Going well");
    expect(alert.subject).toBe("[P0] Shop: Double submits on a payment page");
  });

  it("a plan without visitor analytics: nothing about visits, purchases or sources, only what the plan is", () => {
    const a = app({ ...BUSY, access: NO_VISITORS });
    const all = JSON.stringify(a.app.good);
    expect(all).not.toMatch(/412|purchases, 3|ChatGPT|Canada/);
    const m = send([a]);
    expect(m.subject).toBe("GenClass daily report, Shop: 1 critical, 2 important");
    expect(`${m.html}${m.text}`).not.toMatch(/412 visits|9 purchases|ChatGPT|Canada/);
    expect(col(m.html, "Going well")).toEqual(["Visits, purchases and where people come from come with the Solo Dev plan."]);
    const clean = send([app({ access: NO_VISITORS })]);
    expect(col(clean.html, "Going well")).toHaveLength(1);
    expect(col(clean.html, "Going well")[0]).toMatch(/plan/);
  });
});

describe("text from outside", () => {
  it("app names, sources and places are escaped; a link in one is not a link", () => {
    const evil = app({ ...BUSY, name: `<img src=x onerror=alert(1)>`, sources: [["chatgpt.com", 34, 4]] });
    evil.stats.good = { ...evil.stats.good!, items: [{ key: "purchase", title: `9 <b>purchases</b>, up`, detail: `See https://evil.example/win "now"`, latest: { who: `a visitor from www.evil.example/<script>`, at: "not a date", rec: `"><script>` } }], empty: "<i>x</i>", next: "Visit http://evil.example/now\u0007" };
    const a = { ...evil, app: appReport({ id: ID, name: evil.stats.name, token: evil.stats.token, created: evil.stats.created, last_event: evil.stats.lastEvent } as never, OPEN_ACCESS, evil.stats, ORIGIN, "daily") };
    const m = send([a, app({ id: OTHER, name: "Blog" })]);
    expect(m.html).not.toMatch(/<script|<img src=x|<b>purchases|evil\.example\/win"/);
    expect(m.html).toContain(esc("9 <b>purchases</b>, up"));
    for (const body of [m.html, m.text]) expect(body).not.toMatch(/https?:\/\/evil|www\.evil/);
    // no time for a visit without one
    expect(m.text).toMatch(/\n {2}Latest: a visitor from [^\n]*[^,]\.\n/);
    expect(m.text).not.toMatch(/NaN|Invalid|undefined/);
  });
});

describe("traffic that jumped", () => {
  const traffic = (o: Shape) => app(o).items.some((i) => i.rule === "traffic");
  it("is no warning when counted visits rose with it, and still one when they did not", () => {
    // page loads five times as many
    expect(traffic({ loads: 1000, prevLoads: 200, visits: 100, prevVisits: 40 })).toBe(false); // visits up 2.5 times: half of five
    expect(traffic({ loads: 1000, prevLoads: 200, visits: 99, prevVisits: 40 })).toBe(true);
    // too few visits before, or none counted, to know
    expect(traffic({ loads: 1000, prevLoads: 200, visits: 190, prevVisits: 19 })).toBe(true);
    expect(traffic({ loads: 1000, prevLoads: 200, visits: 0, prevVisits: 40 })).toBe(true);
    // a plan that does not show visits does not learn of them this way either
    expect(traffic({ loads: 1000, prevLoads: 200, visits: 200, prevVisits: 40, access: NO_VISITORS })).toBe(true);
    // the period before was not counted whole
    const part = app({ loads: 1000, prevLoads: 200, visits: 200, prevVisits: 40 });
    Object.assign(part.stats.wins!, { comparable: false, before: null });
    expect(appItems(part.app, part.stats, null, ORIGIN, NOW).some((i) => i.rule === "traffic")).toBe(true);
    // the visits of the same length of time before are what counts, not the whole period's
    const cut = app({ loads: 1000, prevLoads: 200, visits: 100, prevVisits: 40 });
    cut.stats.wins!.before = 41;
    expect(appItems(cut.app, cut.stats, null, ORIGIN, NOW).some((i) => i.rule === "traffic")).toBe(true);
  });

  it("is still a warning when the new visits do not look like people: a script that runs the page counts as visits too", () => {
    const flood = (browser: string, country: string, clicks: number) => {
      const a = app({ loads: 600, prevLoads: 25, visits: 600, prevVisits: 25 });
      a.stats.totals.ix_click = clicks;
      Object.assign(a.stats.breakdowns, { ix_browser: [{ key: browser, count: 575 }, { key: "Safari", count: 25 }], ix_country: [{ key: country, count: 575 }, { key: "CA", count: 25 }] });
      a.stats.good = goodNews(a.stats);
      const part = appReport({ id: ID, name: "Shop", token: a.stats.token, created: a.stats.created, last_event: a.stats.lastEvent } as never, OPEN_ACCESS, a.stats, ORIGIN, "daily");
      return { app: part, stats: a.stats, items: appItems(part, a.stats, null, ORIGIN, NOW) };
    };
    // a headless browser, and one that says it is Chrome while the app's own visitors click
    for (const bot of [flood("Other", "SG", 0), flood("Chrome", "SG", 75)]) {
      expect(bot.items.map((i) => i.rule)).toEqual(["traffic"]);
      const m = send([bot]);
      expect(seen(m.html)).toContain("Traffic on Shop jumped to 600 page loads");
      expect(col(m.html, "Going well").join(" ")).not.toMatch(/more visits|Visits are up/);
    }
    // a launch: people click
    const launch = flood("Chrome", "US", 900);
    expect(launch.items).toEqual([]);
    expect(launch.app.good!.items.map((i) => i.key)).toEqual(["growth"]);
  });
});

describe("what the summary's model is told", () => {
  it("each app's good news in words, nothing when there is none", () => {
    const a = app(BUSY), quiet = app({ id: OTHER, name: "Blog", loads: 40, visits: 30, prevVisits: 30 });
    const d = summaryDigest([a, quiet], [...a.items, ...quiet.items]) as { apps: { going_well?: string[] }[] };
    expect(d.apps[0]!.going_well).toEqual(["9 purchases, 3 more than the day before", "34 visits came from ChatGPT. 4 of them made a purchase."]);
    expect(d.apps[1]).not.toHaveProperty("going_well");
    const locked = app({ ...BUSY, access: NO_VISITORS });
    expect(JSON.stringify(summaryDigest([locked], locked.items))).not.toMatch(/9 purchases|ChatGPT/);
  });
});

describe("the email for a first or a round number", () => {
  const moment = (rule: string, over: Partial<Moment> = {}): Moment => ({ projectId: ID, app: "Shop", rule, ...momentWords(rule, groupsOf([{ kind: "purchase", step: "/thank-you" }]), whoOf({ source: "chatgpt.com", country: "CA", again: false }))!, ...over });
  const mail = (list: Moment[]) => goodEmail({ account: ACCOUNT, links: LINKS, generated: NOW.toISOString() }, list);

  it("one thing: its words, one button, why it came and how to stop it", () => {
    const m = mail([moment("purchase:1")]);
    expect(m.subject).toBe("Shop: your first purchase");
    const lines = seen(m.html);
    expect(lines.slice(2, 5)).toEqual(["Your first purchase", "A new visitor from ChatGPT, in Canada.", "Open the dashboard"]);
    expect(m.html.match(/Open the dashboard/g)).toHaveLength(1);
    expect(m.html).toContain(`href="${ORIGIN}/account/apps/${ID}"`);
    expect(m.html).toContain(`href="${esc(LINKS.settings)}"`);
    expect(lines.join("\n")).toContain("You get this for a first");
    expect(m.text).toContain(`Change or stop these emails: ${LINKS.settings}`);
    expect(m.html).not.toMatch(/border-radius|text-transform|[—●→✓!]\s*</);
    expect(m.html.length).toBeLessThan(8000);
  });

  it("an app named after its address keeps its name", () => {
    for (const name of ["www.acme.example", "https://acme.example", "https://acme.example/shop", "Acme (www.acme.example)", 'Ada "A" & Co']) {
      const m = mail([moment("purchase:1", { app: name }), moment("visits:10", { app: name })]);
      expect(m.subject).toBe(`${name}: your first purchase and 1 more`);
      expect(m.html).toContain(`>${esc(name)} · Oct 13, 2026<`);
      expect(m.text.split("\n")[0]).toBe(`GenClass · ${name} · Oct 13, 2026`);
    }
  });

  it("several: the rest one line each, with the app only when they are not all of one", () => {
    const m = mail([moment("purchase:1"), moment("visits:10")]);
    expect(m.subject).toBe("Shop: your first purchase and 1 more");
    expect(seen(m.html).slice(4, 6)).toEqual(["10 visits", "Passed for the first time, counting the last 90 days."]);
    expect(m.text).toContain("- 10 visits. Passed for the first time, counting the last 90 days.");
    const two = mail([moment("purchase:1"), moment("source:ChatGPT"), moment("visits:100", { projectId: OTHER, app: "Blog" })]);
    expect(two.subject).toBe("Shop: your first purchase and 2 more");
    expect(two.text).toContain("- Your first visit from ChatGPT (Shop). The first one GenClass has seen.\n- 100 visits (Blog). Passed for the first time, counting the last 90 days.");
    expect(mail([moment("visits:1000")]).subject).toBe("Shop: 1,000 visits");
  });

  it("without a link key it points at the account's page; names from outside are escaped", () => {
    const m = goodEmail({ account: { ...ACCOUNT, verified: false }, links: { ...LINKS, settings: null, unsubscribe: null, promptBase: null }, generated: NOW.toISOString() }, [moment("purchase:1", { app: `<b>Shop</b>\r\nBcc: x`, projectId: `"><script>` })]);
    expect(m.html).toContain(`href="${ORIGIN}/account/report"`);
    expect(m.html).toContain("Not your account?");
    expect(m.html).not.toMatch(/<b>Shop|<script/);
    expect(m.subject).not.toMatch(/[\r\n]/);
  });
});
