// `genclass dashboard` (src/app.mjs): the app's numbers as lines, and which app is shown.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { goodNews } from "../../../telemetry-worker/src/wins.js";
import { saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { dashboard, fit, KINDS, render, signInAgain, spark } from "../src/app.mjs";
import { header } from "../src/tui.mjs";
import { ACCOUNT, fakeServer, HOST, isolate, overview, printed, project, SESSION, tempDir, viteApp } from "./helpers.js";
import { appOf, GOOD, LOCKED, NOW as AT, plainLines, STATS, tooWide, WINS } from "./stats.js";

isolate();

const NOW = Date.parse("2026-11-12T12:00:00Z");
const APP = {
  ok: true,
  name: "shop",
  range: "7d",
  lastEvent: "2026-11-12T09:00:00.000Z",
  totals: { visits: 1204, found: 17, handled: 3, possible: 4, checks: 9, pageViews: 3100 },
  previous: { found: 9, visits: 1000 },
  series: [0, 2, 1, 5, 3, 0, 6],
  problems: [
    { key: "duplicate\t/checkout", count: 12 },
    { key: "stale\t/orders/:id", count: 4 },
    { key: "failing\t/cart", count: 1 },
    { key: "slow\t/search", count: 1 },
    { key: "conflict\t/settings", count: 1 },
    { key: "odd-plugin-kind\t", count: 1 },
  ],
  possible: [{ key: "unusual\t/", count: 4 }],
  checks: [{ key: "text-overflow\t/pricing", count: 6 }, { key: "image-broken\t/", count: 3 }],
  kinds: [],
  recent: [{ at: "2026-11-12T11:00:00.000Z", kind: "duplicate", route: "/checkout", handled: true }],
  visitors: { visits: 312, pages: 1020, bounces: 128, entry: [{ key: "/", count: 201 }, { key: "/pricing", count: 60 }] },
  visitorsPlan: null,
  agent: { found: 5, reproduced: 3, fixed: 2, closed: 1, open: 3, last: null },
  dashboardUrl: `${HOST}/account/apps/proj000000000001`,
};
const STATE = { steps: [{ id: "agent", state: "done", detail: ".mcp.json" }, { id: "github-app", state: "done", detail: "reviewing · 4 pull requests so far" }, { id: "suggestions", state: "waiting", detail: "7 to do, 2 urgent · checked 2 days ago" }] };

describe("genclass dashboard: the view (src/app.mjs render, spark)", () => {
  it("spark() scales to the tallest bucket and draws nothing for nothing", () => {
    expect(spark([0, 1, 2, 4, 8])).toBe("▁▂▃▅█");
    expect(spark([3, 3])).toBe("██");
    expect(spark([0, 0, 0])).toBe("");
    expect(spark([])).toBe("");
  });

  it("a long period's chart is folded to the window, and rows come largest first whatever order the server sent", async () => {
    expect(fit([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(fit([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([6, 15, 7]);
    const cols = process.stdout.columns;
    try {
      process.stdout.columns = 58;
      const long = { ...APP, range: "90d", series: Array.from({ length: 90 }, (_, i) => i), problems: [{ key: "stale\t/", count: 3 }, { key: "scroll_lock\t/a/very/long/page/address/that/goes/on", count: 151 }, { key: "duplicate\t/", count: 164 }] };
      const said = await printed(() => render(long as never, { steps: [] } as never, { now: NOW }));
      const lines = said.split("\n").map((l) => l.replace(/\u001b\[[0-9;]*m/g, ""));
      // an address is the one thing that cannot be folded
      expect(Math.max(...lines.filter((l) => !l.includes("https://")).map((l) => l.length))).toBeLessThanOrEqual(58);
      const order = ["the same request went out twice", "scroll_lock", "old data replaced newer data"].map((w) => said.indexOf(w));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order[0]).toBeGreaterThan(-1);
    } finally {
      process.stdout.columns = cols;
    }
  });

  it("short by default: the numbers, the top five problems in plain words, one line per other part", async () => {
    const said = await printed(() => render(APP as never, STATE as never, { now: NOW }));
    expect(said).toContain("last 7 days · last page 3 hours ago");
    expect(said).toMatch(/Page loads\s+1,204\s+Problems found\s+17\n/);
    expect(said).toMatch(/Problems\s+▁▃▂▇▅▁█\s+over the period/);
    expect(said).toMatch(/Handled\s+3\s+Visual checks\s+9/);
    // what happened in plain words first, then the page; largest first
    expect(said).toMatch(/12\s+the same request went out twice\s+\/checkout\n/);
    expect(said).toMatch(/4\s+old data replaced newer data\s+\/orders\/:id\n/);
    expect(said.indexOf("the same request went out twice")).toBeLessThan(said.indexOf("old data replaced newer data"));
    expect(said).not.toContain("…");
    expect(said).toContain("and 1 more: npx genclass dashboard --all");
    expect(said).not.toContain("odd-plugin-kind");
    expect(said).not.toContain("Possible problems");
    expect(said).toMatch(/6\s+text-overflow\s+\/pricing/);
    expect(said).toMatch(/Visitors\s+312 visits · 1,020 page views · 41% left after one page/);
    expect(said).toContain("came in on / (201), /pricing (60)");
    expect(said).toMatch(/Coding agent\s+5 found · 3 reproduced · 2 fixed · 1 with a test/);
    expect(said).toMatch(/GitHub App\s+reviewing · 4 pull requests so far/);
    expect(said).toMatch(/Suggestions\s+7 to do, 2 urgent · checked 2 days ago · npx genclass suggest/);
    expect(said).toContain(`${HOST}/account/apps/proj000000000001`);
    expect(said.split("\n").length).toBeLessThan(31);
    // every row on request: a kind the model's vocabulary does not have is shown by its own name, with no made-up words
    const all = await printed(() => render(APP as never, STATE as never, { now: NOW, all: true }));
    expect(all).toMatch(/1\s+odd-plugin-kind\s+\(page unknown\)\n/);
    expect(all).toContain("Possible problems (lower confidence)");
    expect(all).toMatch(/1 hour ago\s+duplicate\s+\/checkout\s+handled/);
    // with every row, the kind's own name follows the page
    expect(all).toMatch(/12\s+the same request went out twice\s+\/checkout\s+duplicate\n/);
    expect(Object.keys(KINDS)).toEqual(["stale", "conflict", "duplicate", "inconsistent", "failing", "slow", "overload", "unusual", "transient"]);
  });

  it("an app with nothing yet says what fills it; a plan without visitor analytics says which plan has them", async () => {
    const empty = { ...APP, lastEvent: null, totals: { visits: 0, found: 0, handled: 0, possible: 0, checks: 0, pageViews: 0 }, series: [0, 0], problems: [], possible: [], checks: [], recent: [], visitors: null, visitorsPlan: { plan: "Team", upgradeUrl: `${HOST}/account/billing` }, agent: { found: 0, reproduced: 0, fixed: 0, closed: 0, open: 0, last: null } };
    const said = await printed(() => render(empty as never, { steps: [{ id: "agent", state: "todo", detail: "" }] } as never, { now: NOW }));
    expect(said).toContain("Nothing received yet. GenClass sends nothing from localhost");
    expect(said.replace(/\s+/g, " ")).toContain(`visitor analytics come with the Team plan: ${HOST}/account/billing`);
    expect(said).toContain("not connected yet: npx genclass setup");
    expect(said).not.toContain("Problems\n");
    const clean = await printed(() => render({ ...empty, lastEvent: APP.lastEvent, totals: { ...empty.totals, visits: 40 } } as never, { steps: [] } as never, { now: NOW }));
    expect(clean).toContain("No problems found in this period.");
  });
});

describe("genclass dashboard: to fix and going well (src/app.mjs render, api.mjs goodOf)", () => {
  type Over = Record<string, unknown>;
  const row = (key: string, count: number) => ({ key, count });
  /** The view of the fixture app with `over` in what the server sends, on a terminal `cols` wide. */
  const view = async (over: Over = {}, o: Over = {}, state: unknown = STATE, cols = 80): Promise<string> => {
    const app = await appOf({ good: GOOD, ...over });
    const before = process.stdout.columns;
    process.stdout.columns = cols;
    try {
      return plainLines(await printed(() => render(app as never, state as never, { now: AT, ...o }))).join("\n");
    } finally {
      process.stdout.columns = before;
    }
  };
  /** The lines under a heading, up to the next empty line. */
  const under = (text: string, heading: string): string[] => {
    const lines = text.split("\n");
    const i = lines.indexOf(`  ${heading}`);
    return i < 0 ? [] : lines.slice(i + 1, lines.indexOf("", i));
  };
  const flat = (text: string) => text.replace(/\s+/g, " ");
  /** Kinds and pages for what the server lists, the model's and the checks'. */
  const found = (model: [string, number, string][], checks: [string, number, string][] = []): Over => ({
    totals: { sessions: 300, detections: model.reduce((a, x) => a + x[1], 0), checks: checks.reduce((a, x) => a + x[1], 0) },
    breakdowns: { detect_diagnosis: model.map(([k, v]) => row(k, v)), detect_issue: model.map(([k, v, p]) => row(`${k}\t${p}`, v)), check_kind: checks.map(([k, v]) => row(k, v)), check_issue: checks.map(([k, v, p]) => row(`${k}\t${p}`, v)) },
  });

  // the server's lines for a side with nothing, and for a plan without visitors
  const NONE = "No purchases in the last 7 days.";
  const QUIET = "No visits in the last 7 days.";
  const SEND = "Send the link to five people who would use it, then watch their visits on the dashboard.";
  const OFF = "Visits are not counted yet. Turn on visitor counting to see purchases, sign-ups and where people come from.";
  const TEAM = "Visits, purchases and where people come from come with the Team plan.";

  it("the words these tests print are the server's own (telemetry-worker/src/wins.ts goodNews)", () => {
    const said = (over: Over) => goodNews({ ...STATS, wins: WINS, ...over } as never);
    expect(said({})).toEqual(GOOD);
    const no = { ...WINS, counts: [{ ...WINS.counts[0], count: 0, latest: undefined }], sources: [{ name: "Reddit", kind: "place", count: 2, wins: 0 }] };
    const small = (visits: number, before: number) => said({ totals: { sessions: visits ? 40 : 0, ix_sessions: visits, ix_views: visits }, visits: { sessions: visits }, breakdowns: {}, wins: { ...no, before, ...(visits ? {} : { sources: [] }) } });
    expect(small(12, 9)).toMatchObject({ line: "12 visits, 3 more than the week before", items: [], empty: NONE, next: "Do more with Reddit. It is your best source so far." });
    expect(small(0, 12)).toMatchObject({ counted: true, line: "0 visits, 12 fewer than the week before", items: [], empty: QUIET, next: SEND });
    expect(said({ ...LOCKED, wins: null, locked: undefined })).toMatchObject({ counted: false, line: null, items: [], empty: OFF });
    expect(said({ ...LOCKED, wins: null })).toMatchObject({ counted: false, line: null, items: [], empty: TEAM });
  });

  it("one sentence, at most three things to fix by what they do to a visitor, then at most two that go well, in the server's words", async () => {
    const said = await view();
    expect(said.split("\n").slice(0, 2)).toEqual(["  1,000 visits, up 11%. 7 things to fix.", "  last 7 days · last page 3 minutes ago"]);
    expect(under(said, "To fix")).toEqual([
      "    14  the same request went out twice  /checkout",
      "     3  a request keeps failing          /cart",
      "    11  old data replaced newer data     /search and 1 more",
      "    and 4 more: npx genclass dashboard --all",
    ]);
    expect(under(said, "Going well")).toEqual([
      "    9 purchases, 3 more than the week before",
      "      Latest: a new visitor from ChatGPT, in Canada, 2 hours ago.",
      "    38 visits came from ChatGPT",
      "      4 of them made a purchase.",
    ]);
    expect(said.indexOf("To fix")).toBeLessThan(said.indexOf("Going well"));
    // what the top says is not said again: no count-only list, no checks list, the visits once, one line about --all
    expect(under(said, "Problems")).toEqual([]);
    expect(under(said, "Visual checks")).toEqual([]);
    expect(said.match(/1,000/g)).toHaveLength(1);
    expect(said).toMatch(/Visitors\s+3,100 page views · 42% left after one page/);
    expect(said.match(/--all/g)).toHaveLength(1);
    expect(said.split("\n").length).toBeLessThan(31);
  });

  it("fits 58 columns, and the short view stays under 31 lines with a next step, a question and live fixes on top", async () => {
    const full = { good: { ...GOOD, line: "29 visits, 5 more than the week before", next: "Google is your best source so far. Make sure your main page's title says what the app does.", ask: { kind: "signup", step: "/welcome", views: 12, text: "Do people land on /welcome after they sign up?" } }, usage: { used: 12, limit: 5000 } };
    const said = await view(full);
    expect(said.split("\n").length).toBeLessThan(31);
    expect(flat(said)).toContain("Next: Google is your best source so far. Make sure your main page's title says what the app does.");
    // that side is full: the question waits
    expect(said).not.toContain("waiting for your answer");
    const one = await view({ ...full, good: { ...full.good, next: "Do more with Reddit. It is your best source so far." } });
    expect(under(one, "Going well").slice(-2)).toEqual(["    Next: Do more with Reddit. It is your best source so far.", "    A page is waiting for your answer on the dashboard: /welcome"]);
    expect(one.split("\n").length).toBeLessThan(31);
    const long = found([["stale", 12345, "/a/very/long/page/address/that/goes/on/and/on/for/a/while"]]);
    for (const over of [{}, full, { ...full, good: { ...full.good, items: [] } }, LOCKED, long]) expect(tooWide(await view(over, {}, STATE, 58))).toEqual([]);
    // --all cuts no page
    expect(await view(long, { all: true }, STATE, 58)).toContain("/a/very/long/page/address/that/goes/on/and/on/for/a/while  stale");
  });

  it("a page that waits for an answer is one line, named when it fits; the command answers nothing itself", async () => {
    const ask = (step: string) => ({ good: { ...GOOD, ask: { kind: "purchase", step, views: 3, text: `Do people land on ${step} after they buy something?` } } });
    expect(under(await view(ask("/thank-you")), "Going well").at(-1)).toBe("    A page is waiting for your answer on the dashboard: /thank-you");
    expect(under(await view(ask("/thank-you"), {}, STATE, 58), "Going well").at(-1)).toBe("    A page is waiting for your answer on the dashboard.");
    expect(under(await view(ask("/a/very/long/page/address/that/goes/on")), "Going well").at(-1)).toBe("    A page is waiting for your answer on the dashboard.");
  });

  it("cosmetic problems are never one of the three: they are counted with the rest, and --all lists them", async () => {
    const mixed = found([["slow", 90, "/search"], ["duplicate", 4, "/checkout"]], [["layout-shift", 812, "/"], ["ad-heavy", 5, "/blog"]]);
    const said = await view(mixed);
    expect(said).toContain("1,000 visits, up 11%. 2 things to fix.");
    expect(under(said, "To fix")).toEqual(["     4  the same request went out twice      /checkout", "    90  a request was far slower than usual  /search", "    and 2 more (cosmetic): npx genclass dashboard --all"]);
    const four = found([["slow", 90, "/a"], ["duplicate", 4, "/b"], ["stale", 3, "/c"], ["failing", 2, "/d"]], [["layout-shift", 812, "/"]]);
    expect(under(await view(four), "To fix").at(-1)).toBe("    and 2 more (1 cosmetic): npx genclass dashboard --all");
    const all = await view(mixed, { all: true });
    expect(under(all, "To fix")).toHaveLength(4);
    expect(under(all, "To fix")[2]).toMatch(/812 {2}layout shifts\s+\/ {2}layout-shift, cosmetic$/);
    // and every table, as before
    expect(under(all, "Problems")).toHaveLength(2);
    expect(under(all, "Visual checks")).toHaveLength(2);
    const one = await view(found([["failing", 1, "/cart"]]));
    expect(one).toContain("up 11%. 1 thing to fix.");
    expect(one).toContain("Every row: npx genclass dashboard --all");
    // nothing but cosmetic ones is nothing to fix, said in one line
    const looks = await view(found([], [["layout-shift", 812, "/"], ["ad-heavy", 5, "/blog"]]));
    expect(looks).toContain("up 11%. Nothing to fix.");
    expect(under(looks, "To fix")).toEqual(["    Only cosmetic ones (2): npx genclass dashboard --all"]);
  });

  it("a side with nothing says so in one line, and nothing is put in its place", async () => {
    const good = { ...GOOD, line: "12 visits, 3 more than the week before", items: [], empty: NONE, next: "Do more with Reddit. It is your best source so far." };
    const said = await view({ ...found([]), good });
    expect(said.split("\n")[0]).toBe("  12 visits, 3 more than the week before. Nothing to fix.");
    expect(under(said, "To fix")).toEqual(["    No problems found in this period."]);
    expect(under(said, "Going well")).toEqual([`    ${NONE}`, "    Next: Do more with Reddit. It is your best source so far."]);
    expect(said).not.toContain("\u2714");
  });

  it("visits that are not counted: what turns them on; a plan without them: the plan and the way to it, once", async () => {
    const off = { ...GOOD, counted: false, line: null, tiles: [], items: [], empty: OFF };
    const said = await view({ good: off, visits: {} }, {}, { app: { analytics: false }, steps: [] });
    expect(said.split("\n")[0]).toBe("  7 things to fix.");
    expect(flat(said)).toContain(`Going well ${OFF}`);
    expect(said).toMatch(/Visitors\s+off in this app: npx genclass analytics on/);
    const locked = await view({ ...LOCKED, good: { ...off, empty: TEAM } });
    expect(under(locked, "Going well")).toEqual([`    ${TEAM}`, `    ${HOST}/account/billing`]);
    expect(locked.match(/Team plan/g)).toHaveLength(1);
  });

  it("'Nothing to fix' is said only when the lists can say so", async () => {
    const lock = { plan: "Solo Dev", trial_days: 7, price: "$25 / month", upgrade_url: `${HOST}/account/billing` };
    const none = { detect_diagnosis: [], detect_issue: [], check_kind: [], check_issue: [] };
    // a plan without the lists
    const totals = await view({ breakdowns: none, locked: { problems: lock } });
    expect(totals.split("\n")[0]).toBe("  1,000 visits, up 11%.");
    expect(flat(totals)).toContain("a fix prompt for each come with Solo Dev.");
    // a month past the plan's problems, all of them found since
    const held = await view({ breakdowns: none, locked: { limit: { ...lock, limit: 5000, used: 5030, held: 30, from: "2026-11-09" } } });
    expect(held.split("\n")[0]).toBe("  1,000 visits, up 11%.");
    expect(flat(held)).toContain("The 30 found since Nov 9 are in the totals above");
    // problems that came without a kind are counted under Other, as on the dashboard
    const bare = await view(found([["(unknown)", 30, "/cart"]]));
    expect(bare).not.toContain("Nothing to fix");
    expect(bare.split("\n")[0]).toBe("  1,000 visits, up 11%. 1 thing to fix.");
    expect(under(bare, "To fix")).toEqual(["    30  other  /cart"]);
    // an app with no web page: the errors its own server reported are to fix
    const server = await view({ totals: { errors: 7 }, visits: {}, breakdowns: { error_issue: [row("KeyError\tsave (db.py)", 5), row("TypeError\tload (app.js)", 2)] }, good: { ...GOOD, line: null, items: [], empty: OFF } });
    expect(server.split("\n")[0]).toBe("  2 things to fix.");
    expect(under(server, "To fix")).toEqual(["    5  KeyError   save (db.py)", "    2  TypeError  load (app.js)"]);
    for (const text of [totals, held, bare, server]) expect(text).not.toMatch(/Nothing to fix|No problems found/);
  });

  it("what only recordings show is to fix too: counted as the dashboard counts it, one line, and never 'Nothing to fix'", async () => {
    const top = (text: string) => text.split("\n")[0];
    const alone = await view({ ...found([]), recorded: 1 });
    expect(top(alone)).toBe("  1,000 visits, up 11%. 1 thing to fix.");
    expect(under(alone, "To fix")).toEqual(["    1 in recordings, on the dashboard"]);
    const more = await view({ recorded: 2 });
    expect(top(more)).toBe("  1,000 visits, up 11%. 9 things to fix.");
    expect(under(more, "To fix").slice(-2)).toEqual(["    and 4 more: npx genclass dashboard --all", "    2 more in recordings, on the dashboard"]);
    expect(more.split("\n").length).toBeLessThan(31);
    const looks = await view({ ...found([], [["layout-shift", 812, "/"]]), recorded: 1 });
    expect(top(looks)).toBe("  1,000 visits, up 11%. 1 thing to fix.");
    expect(under(looks, "To fix")).toEqual(["    1 cosmetic one: npx genclass dashboard --all", "    1 more in recordings, on the dashboard"]);
    // problems that cannot be listed: still no count, and the recordings' line stands
    const held = await view({ ...found([]), recorded: 1, locked: { limit: { plan: "Solo Dev", trial_days: 7, price: "$25 / month", upgrade_url: `${HOST}/account/billing`, limit: 5000, used: 5030, held: 30, from: "2026-11-09" } } });
    expect(top(held)).toBe("  1,000 visits, up 11%.");
    expect(under(held, "To fix")).toEqual(["    1 in recordings, on the dashboard"]);
    for (const text of [alone, looks, held, await view({ ...found([]), recorded: 1 }, { all: true })]) expect(text).not.toMatch(/Nothing to fix|No problems found|Only cosmetic/);
    // none, a server that does not say, or one that says something else: as before
    for (const recorded of [0, undefined, null, "3", -2, {}]) expect(top(await view({ ...found([]), recorded }))).toBe("  1,000 visits, up 11%. Nothing to fix.");
    expect((await appOf({ recorded: 2 })).recorded).toBe(2);
    expect((await appOf({})).recorded).toBeNull();
  });

  it("the errors an app reports itself come after what stops visitors, and before what only looks wrong", async () => {
    const both = found([["slow", 1, "/search"]], [["layout-shift", 90, "/"]]);
    const said = await view({ ...both, breakdowns: { ...(both.breakdowns as Over), error_issue: [row("KeyError\tsave (db.py)", 50)] } }, { all: true });
    expect(under(said, "To fix").map((l) => l.trim().split(/ {2,}/).slice(0, 2).join(" "))).toEqual(["1 a request was far slower than usual", "50 KeyError", "90 layout shifts"]);
  });

  it("what is urgent comes first: a request sent twice on a payment page before older data shown more often", async () => {
    const said = await view(found([["stale", 40, "/search"], ["duplicate", 1, "/checkout"]], [["dialog-covered", 60, "/"], ["page-blank", 1, "/"]]));
    expect(under(said, "To fix").map((l) => l.trim().split(/ {2,}/)[1])).toEqual(["the same request went out twice", "blank page", "dialogs under other layers", undefined]);
  });

  it("rage clicks are one thing to fix from five on, unless the recordings already count them", async () => {
    const clicks = (n: number, over: Over = {}): Over => {
      const none = found([]);
      return { ...none, totals: { ...(none.totals as Over), ix_rage: n }, breakdowns: { ...(none.breakdowns as Over), ix_rage: [row("/pricing\tbutton Buy", n - 1), row("/\tlink More", 1)] }, ...over };
    };
    const nine = await view(clicks(9));
    expect(nine.split("\n")[0]).toBe("  1,000 visits, up 11%. 1 thing to fix.");
    expect(under(nine, "To fix")).toEqual(["    9  people clicked the same spot again and again  /pricing and 1 more"]);
    expect((await view(clicks(4))).split("\n")[0]).toBe("  1,000 visits, up 11%. Nothing to fix.");
    expect((await view(clicks(9, { recorded: 1, recorded_rage: true }))).split("\n")[0]).toBe("  1,000 visits, up 11%. 1 thing to fix.");
    // they say nothing about problems the plan holds back
    const held = await view(clicks(9, { totals: { sessions: 300, detections: 30, ix_rage: 9 } }));
    expect(held.split("\n")[0]).toBe("  1,000 visits, up 11%.");
  });

  it("a very long source or page is cut to the line; --all prints it whole", async () => {
    const host = `${"a-very-long-host-name-".repeat(4)}.example`, page = `/a/very/long${"/page/address".repeat(6)}`;
    const good = { ...GOOD, items: [{ key: "source", title: `9 visits came from ${host}`, detail: "", rules: [] }, { key: "key", title: `12 visits reached ${page}`, detail: "", latest: { who: `a new visitor from ${host}, in Canada`, at: "2026-11-12T10:00:00.000Z" }, rules: [] }], next: `Do more with ${host}. It is your best source so far.` };
    for (const cols of [58, 80]) {
      const said = await view({ good }, {}, STATE, cols);
      expect(tooWide(said, Math.max(60, cols) - 2)).toEqual([]);
      expect(under(said, "Going well").join("\n")).toContain("a-very-long-host-name-a-very");
      expect(said).toMatch(/12 visits reached\n {4}\/a\/very\/long\S+…/);
    }
    const all = await view({ good }, { all: true }, STATE, 58);
    expect(all).toContain(host);
    expect(all).toContain(page);
  });

  it("nothing seen at all: the visits if they are counted, what to do next, and no claim about problems", async () => {
    const nothing = { totals: {}, breakdowns: {}, visits: {}, series: [] };
    const fresh = await view({ ...nothing, lastEvent: null, good: { ...GOOD, counted: false, line: null, items: [], empty: OFF } }, {}, { steps: [] });
    expect(fresh).toContain("Nothing received yet. GenClass sends nothing from localhost");
    expect(fresh).not.toMatch(/Nothing to fix|To fix|Going well|No problems/);
    const quiet = await view({ ...nothing, good: { ...GOOD, line: "0 visits, 12 fewer than the week before", items: [], empty: QUIET, next: SEND } }, {}, { steps: [] });
    expect(quiet.split("\n")[0]).toBe("  0 visits, 12 fewer than the week before.");
    expect(flat(quiet)).toContain(`Nothing in this period. Try a longer one: npx genclass dashboard --range 30d Next: ${SEND}`);
    expect(quiet).not.toMatch(/Nothing to fix|To fix|Going well/);
  });

  it("words from outside cannot move the cursor, recolour the terminal, add a line or crash the view", async () => {
    const ESC = "\u001b";
    const bad = (s: string) => `${ESC}[2J${ESC}]0;x\u0007${s}\r\n${ESC}[31mFAKE`;
    const app = await appOf({
      good: { counted: "yes", line: bad("9 visits"), tiles: [{ key: "k", label: bad("L"), value: "7", change: 3 }, null, "x"], items: [{ key: "key", title: bad("12 visits reached Export"), detail: {}, latest: { who: bad("a visitor from evil.example"), at: "soon", rec: "../../x" } }, { title: 4 }, { title: "third" }], empty: ["x"], next: bad("Go"), ask: { kind: "purchase", step: bad("/x"), views: -4, text: bad("Is it?") } },
      breakdowns: { detect_diagnosis: [row("constructor", 3), row("toString", 2), row("__proto__", 1)], detect_issue: [row(`constructor\t${bad("/a")}`, 3), row("toString\t/b", 2), row("__proto__\t/c", 1)], check_kind: [row("valueOf", 2)], check_issue: [row("valueOf\t/d", 2)] },
    });
    expect(app.good).toEqual({
      counted: false,
      line: "0;x 9 visits FAKE",
      tiles: [{ key: "k", label: "0;x L FAKE", value: 7, change: "" }],
      items: [{ key: "key", title: "0;x 12 visits reached Export FAKE", detail: "", latest: { who: "0;x a visitor from evil.example FAKE", at: "soon" } }],
      empty: "",
      next: "0;x Go FAKE",
      ask: { kind: "purchase", step: "0;x /x FAKE", views: 0, text: "0;x Is it? FAKE" },
    });
    for (const all of [false, true]) {
      const said = await printed(() => render(app as never, STATE as never, { now: AT, all }));
      // the view's own colours apart, no control character is left
      expect(plainLines(said).join("")).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
      // a time that is not one is left out
      expect(said).toContain("Latest: 0;x a visitor from evil.example FAKE.\n");
      // a kind GenClass does not have is Other (src/names.mjs), whatever it is called
      expect(said).toMatch(/6 {2}other\s+\(page unknown\)/);
      expect(said).not.toMatch(/\[object|function |undefined/);
      if (!all) expect(said).not.toMatch(/constructor|toString|__proto__/);
    }
    // the same view without the server's words has the same kinds to print
    expect(await printed(() => render({ ...app, good: null } as never, STATE as never, { now: AT }))).toMatch(/3 {2}constructor/);
    for (const good of [undefined, null, "x", 3, [], true]) expect((await appOf({ good })).good).toBeNull();
  });

  it("a server that says nothing about it (an older one, the recorded demo) gets the view as it was", async () => {
    const said = plainLines(await printed(() => render(APP as never, STATE as never, { now: NOW })));
    expect(said).toEqual([
      "  last 7 days · last page 3 hours ago",
      "",
      "  Page loads     1,204      Problems found 17",
      "  Handled        3          Visual checks  9",
      "  Problems       ▁▃▂▇▅▁█  over the period",
      "",
      "  Problems",
      "    12  the same request went out twice             /checkout",
      "     4  old data replaced newer data                /orders/:id",
      "     1  a request keeps failing                     /cart",
      "     1  a request was far slower than usual         /search",
      "     1  two operations competed over the same data  /settings",
      "    and 1 more: npx genclass dashboard --all",
      "",
      "  Visual checks",
      "    6  text-overflow  /pricing",
      "    3  image-broken   /",
      "",
      "  Visitors       312 visits · 1,020 page views · 41% left after one page",
      "                 came in on / (201), /pricing (60)",
      "  Coding agent   5 found · 3 reproduced · 2 fixed · 1 with a test",
      "  GitHub App     reviewing · 4 pull requests so far",
      "  Suggestions    7 to do, 2 urgent · checked 2 days ago · npx genclass suggest",
      "",
      `  In the browser  ${HOST}/account/apps/proj000000000001`,
      "  Every row: npx genclass dashboard --all",
      "",
      "",
    ]);
    const older = await view({ good: undefined });
    expect(older).not.toMatch(/To fix|to fix|Going well/);
    expect(under(older, "Problems")[0]).toBe("    14  the same request went out twice  /checkout");
  });

  it("--json has the server's words under `good` (null without them) and nothing else changes", async () => {
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    const dir = tempDir();
    viteApp(dir);
    const json = async (over: Over) => {
      const server = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project()] }) }, "GET /api/cli/app": { json: { ...STATS, ...over } } });
      const said = await printed(async () => expect(await dashboard({ cwd: dir, json: true }, { runGit: () => null, fetchFn: server.fetchFn })).toBe(0));
      // read only: two GETs
      expect(server.calls.map((x) => `${x.method} ${x.path}`)).toEqual(["GET /api/cli/overview", "GET /api/cli/app"]);
      return JSON.parse(said);
    };
    const { good, ...rest } = await json({ good: GOOD });
    // `rules` is between the server and its emails
    expect(good).toEqual({ ...GOOD, items: GOOD.items.map(({ rules: _, ...x }) => x) });
    const before = await json({});
    expect(before.good).toBeNull();
    expect({ ...before, good: undefined }).toEqual({ ...rest, good: undefined });
  });

  it("the README shows this screen as it is", async () => {
    const app = await appOf({ good: GOOD });
    const before = process.stdout.columns;
    process.stdout.columns = 80;
    let said = "";
    try {
      said = plainLines(await printed(() => (header({ app: "shop", framework: "Vite + React", account: "ada@example.com", plan: "Free" }), render(app as never, STATE as never, { now: AT })))).join("\n");
    } finally {
      process.stdout.columns = before;
    }
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(readme).toContain(`\`\`\`text\n${said.replace(/^\n+|\n+$/g, "")}\n\`\`\``);
  });
});

describe("genclass dashboard: which app (src/app.mjs dashboard)", () => {
  it("signed out it hands over to the runtime CLI's command; signed in with no app in this folder it lists the account's", async () => {
    const dir = tempDir();
    viteApp(dir);
    let fell = 0;
    expect(await dashboard({ cwd: dir }, { runGit: () => null, fallback: async () => (fell++, 7) })).toBe(7);
    expect(fell).toBe(1);
    expect(JSON.parse(await printed(async () => expect(await dashboard({ cwd: dir, json: true }, { runGit: () => null })).toBe(1)))).toEqual({ ok: false, error: "not signed in", run: "npx genclass login" });
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    const two = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project(), project({ id: "proj000000000002", name: "blog", token: "gc_ZyXwVuTsRqPoNmLkJiHgFe" })] }) } });
    const which = await printed(async () => expect(await dashboard({ cwd: dir }, { runGit: () => null, fetchFn: two.fetchFn })).toBe(2));
    expect(which).toContain('npx genclass dashboard --app "shop"');
    expect(which).toContain('npx genclass dashboard --app "blog"');
    expect(two.calls.map((c) => c.path)).toEqual(["/api/cli/overview"]);
    // named: that app is asked for, by its id, with the period
    const named = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project(), project({ id: "proj000000000002", name: "blog", token: "gc_ZyXwVuTsRqPoNmLkJiHgFe" })] }) }, "GET /api/cli/app": { json: { name: "blog", range: "30d", totals: { sessions: 5 }, series: [], breakdowns: {}, recent: [], visits: {}, agent: {}, dashboard_url: `${HOST}/account/apps/proj000000000002` } } });
    const view = await printed(async () => expect(await dashboard({ cwd: dir, app: "Blog", range: "30d" }, { runGit: () => null, fetchFn: named.fetchFn })).toBe(0));
    expect(named.calls.map((c) => `${c.path}${c.query}`)).toEqual(["/api/cli/overview", "/api/cli/app?id=proj000000000002&range=30d"]);
    expect(view).toContain("last 30 days");
    expect(view).toContain("blog");
    // an account with one app needs no name; a server without the route says so and gives the browser link
    const one = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project()] }) } });
    const older = await printed(async () => expect(await dashboard({ cwd: dir }, { runGit: () => null, fetchFn: one.fetchFn })).toBe(1));
    expect(older).toContain("cannot show a dashboard in the terminal yet");
    expect(older).toContain(`${HOST}/account/apps/proj000000000001`);
    // an address from the server that is not on its own host is never printed
    const evil = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project()] }) }, "GET /api/cli/app": { json: { name: "shop", totals: {}, dashboard_url: "https://evil.example/x" } } });
    expect(await printed(async () => expect(await dashboard({ cwd: dir }, { runGit: () => null, fetchFn: evil.fetchFn })).toBe(0))).not.toContain("evil.example");
  });
});

describe("genclass login: a sign-in from before dashboards is approved once more (src/app.mjs signInAgain)", () => {
  it("signed out, or with a sign-in that can show dashboards, the usual login runs (null)", async () => {
    expect(await signInAgain({}, { fetchFn: fakeServer({}).fetchFn })).toBeNull();
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    // a sign-in approved for everything the command does: one question, the newest thing a terminal is approved for
    const current = fakeServer({ "GET /api/cli/account": { json: { plan: { id: "free", name: "Free" } } } });
    let asked = 0;
    expect(await signInAgain({}, { fetchFn: current.fetchFn, signIn: async () => (asked++, "done") })).toBeNull();
    expect(current.calls.map((c) => c.path)).toEqual(["/api/cli/account"]);
    expect(current.calls[0]!.auth).toBe(`Bearer ${SESSION}`);
    // a server without that route is asked the one before it. It looks at the sign-in before the app: a current
    // one gets "not found" for the id no app has
    const fine = fakeServer({ "GET /api/cli/app": { status: 404, json: { ok: false, error: "not found" } } });
    expect(await signInAgain({}, { fetchFn: fine.fetchFn, signIn: async () => (asked++, "done") })).toBeNull();
    expect(asked).toBe(0);
    expect(fine.calls.map((c) => `${c.path}${c.query}`)).toEqual(["/api/cli/account", "/api/cli/app?id=-&range=24h"]);
    // a server that cannot be reached, or one without the route, changes nothing either
    const down = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await signInAgain({}, { fetchFn: down, signIn: async () => (asked++, "done") })).toBeNull();
    expect(asked).toBe(0);
  });

  it("an old sign-in is signed in again instead of answering 'already signed in'", async () => {
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    const old = fakeServer({ "GET /api/cli/app": { status: 403, json: { ok: false, error: "sign in again: npx genclass login", reauth: true } } });
    const seen: object[] = [];
    const said = await printed(async () => expect(await signInAgain({ noBrowser: true }, { fetchFn: old.fetchFn, signIn: async (o) => (seen.push(o), "done") })).toBe(0));
    expect(seen).toEqual([{ noBrowser: true }]);
    expect(said.replace(/\s+/g, " ")).toContain("One more approval in the browser");
    // an approval that is not given is exit 1, and nothing else is tried
    expect(await printed(async () => expect(await signInAgain({}, { fetchFn: old.fetchFn, signIn: async () => "skipped" })).toBe(1))).toContain("signed in");
    // a sign-in that can show dashboards but is from before the plan, alerts and questions is old too: `login` is
    // where the command sends such a person, so "already signed in" there would be a dead end
    const before = fakeServer({ "GET /api/cli/account": { status: 403, json: { ok: false, error: "sign in again: genclass login", reauth: true } }, "GET /api/cli/app": { status: 404, json: { ok: false, error: "not found" } } });
    seen.length = 0;
    const again = await printed(async () => expect(await signInAgain({}, { fetchFn: before.fetchFn, signIn: async (o) => (seen.push(o), "done") })).toBe(0));
    expect(seen).toHaveLength(1);
    expect(before.calls.map((c) => c.path)).toEqual(["/api/cli/account"]);
    expect(again.replace(/\s+/g, " ")).toContain("the page lists what the terminal can do");
  });
});
