// `genclass sessions` (src/sessions.mjs): the sums over every recorded visit, the filters, and the command against the
// real collector in process, page after page (telemetry-worker/src/watch.ts watchList `before`).
import { existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../../../telemetry-worker/src/collector.js";
import { CLI_WATCH_FROM } from "../../../telemetry-worker/src/cli.js";
import { resetTokenCache } from "../../../telemetry-worker/src/dashboard.js";
import { resetOwnerCache } from "../../../telemetry-worker/src/paid.js";
import { resetWatchCaches } from "../../../telemetry-worker/src/watch.js";
import { cliToken, createApp, now, resetClock, setNow, setup, signedIn } from "../../../telemetry-worker/test/account-helpers.js";
import { credentialsPath, readCredentials, saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { fetchOverview, fetchHeat, fetchRecordings, fetchStory, quietAll, withoutBodies } from "../src/api.mjs";
import { parseArgs, run } from "../src/cli.mjs";
import { deadClicks, ends, facts, find, forgetVisits, funnel, load, onePage, pageMatch, pagesOf, paths, readable, routeOf, rowFits, sessions, sessionsWordsError, storyFits, troubles } from "../src/sessions.mjs";
import { HOST, isolate, printed, tempDir } from "./helpers.js";
import { tooWide } from "./stats.js";

isolate();
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const REC_ID = "c000000000000001";
/** A visit through `routes` (10 s each), with clicks [page, words, nothing changed]. */
function visit(i: number, routes: string[], clicks: [number, string, boolean?][] = [], over: Any = {}): Any {
  const pages = routes.map((route, k) => ({ i: k, t: k * 10_000, ms: 10_000, route, load: k + 1, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, lcp: 1000 + k }));
  const list = clicks.map(([p, l, d], k) => ({ t: p * 10_000 + 1000 + k * 100, p, l, g: "button", k: `button.${l}`, ...(d ? { d: 1 } : {}) }));
  for (const x of list) (pages[x.p]!.clicks++, (x as Any).d && pages[x.p]!.dead++);
  const steps = [...pages.map((p) => ({ t: p.t, k: "open", s: `Opened ${p.route}` })), ...list.map((x) => ({ t: x.t, k: "click", s: `Clicked “${x.l}” (button)${(x as Any).d ? ", and nothing on the page changed" : ""}` }))].sort((a, b) => a.t - b.t);
  return { rec: String(i).padStart(16, "0"), started: "2026-12-19T12:00:00.000Z", lastAt: "2026-12-19T12:01:00.000Z", device: "desktop", country: "CA", city: "Toronto", entry: routes[0], durMs: routes.length * 10_000, clicks: clicks.length, pages: routes.length, ended: true, story: { v: 3, ms: routes.length * 10_000, pages, steps, clicks: list, problems: [] }, ...over };
}
const LIST = [
  visit(1, ["/", "/pricing", "/sign-up"], [[0, "Pricing"], [1, "Buy"], [2, "Create account"]]),
  visit(2, ["/", "/pricing"], [[0, "Pricing"], [1, "Compare", true], [1, "Compare", true]]),
  visit(3, ["/", "/pricing"], [[1, "Compare", true]], { device: "mobile", country: "IN", city: "Surat" }),
  visit(4, ["/"]),
];

describe("genclass sessions: the sums (src/sessions.mjs)", () => {
  it("a page matches exactly, or everything below it", () => {
    expect(pageMatch("/account", "/account")).toBe(true);
    expect(pageMatch("/account/new", "/account")).toBe(false);
    expect(pageMatch("/account/new", "/account/...")).toBe(true);
    expect(pageMatch("/account/new", "/account/*")).toBe(true);
  });

  it("where visits end: who reached a page, who ended there, and what they did last", () => {
    const e = ends(LIST, NOW);
    expect(e.map((x) => [x.route, x.reached, x.ended])).toEqual([["/pricing", 3, 2], ["/", 4, 1], ["/sign-up", 1, 1]]);
    expect(e[0]!.last[0]).toEqual({ what: "Clicked “Compare” (button), and nothing on the page changed", count: 2 });
    expect(e[1]!.last[0]!.what).toBe("Nothing clicked");
    // a visit that may still be going on has not ended anywhere
    const going = visit(5, ["/pricing"], [], { ended: false, lastAt: new Date(NOW - 30_000).toISOString() });
    expect(ends([...LIST, going], NOW).find((x) => x.route === "/pricing")).toMatchObject({ reached: 4, ended: 2 });
  });

  it("clicks that did nothing count against every click on that element", () => {
    expect(deadClicks(LIST)).toEqual([{ route: "/pricing", what: '"Compare"', tag: "button", key: "button.Compare", visits: 2, dead: 3, clicks: 3, recs: [LIST[1].rec, LIST[2].rec] }]);
  });

  it("problems, pages, paths and one page in full", () => {
    const v = visit(6, ["/pricing", "/pricing", "/"]);
    v.story.problems = [{ t: 5, p: 0, r: "/pricing", k: "error", s: "TypeError: x", n: 2 }];
    expect(troubles([v, ...LIST])).toEqual([{ kind: "error", what: "TypeError: x", route: "/pricing", visits: 1, count: 2, recs: [v.rec] }]);
    expect(routeOf(v.story)).toEqual(["/pricing", "/"]);
    expect(pagesOf(LIST, NOW)[0]).toMatchObject({ route: "/", visits: 4, views: 4, ended: 1, clicks: 2, dead: 0 });
    expect(paths(LIST)[0]).toMatchObject({ route: ["/", "/pricing"], visits: 2 });
    const p = onePage(LIST, "/pricing", NOW);
    expect(p).toMatchObject({ visits: 3, from: [{ what: "/", count: 3 }], next: [{ what: "(the visit ended here)", count: 2 }, { what: "/sign-up", count: 1 }] });
    expect(p.clicks[0]).toEqual({ what: '"Compare"', tag: "button", visits: 2, clicks: 3, dead: 3 });
    expect(p.left.visits).toBe(2);
  });

  it("one request is one line, whatever its number in the visit and however long it waited", () => {
    const v = visit(7, ["/checkout"]);
    v.story.problems = [2, 9].map((k) => ({ t: 5, p: 0, r: "/checkout", k: "finding", d: "slow", s: `Slow operation: POST /api/ship (#${k}), waiting ${k}.5s`, n: 1 }));
    expect(troubles([v])).toMatchObject([{ what: "Slow operation: POST /api/ship", count: 2, visits: 1 }]);
  });

  it("what a visitor sent in a request is cut out before anything is shown or kept (src/api.mjs withoutBodies)", async () => {
    const body = '{"name":"Ada Example","address":{"line1":"1 Main St"},"note":"a (#4) b"}';
    for (const [said, left] of [
      [`Double submit: POST /api/order ${body} (#2)`, "Double submit: POST /api/order (#2)"],
      [`0:32 GenClass finding: Slow operation: POST /api/order ${body} (#2), waiting 3.1s`, "0:32 GenClass finding: Slow operation: POST /api/order (#2), waiting 3.1s"],
      [`Slow operation: POST /api/order {"name":"Ada Example","address":{"line1":"1 Ma…`, "Slow operation: POST /api/order"],
      [`Slow operation: POST /api/order [{"name":"Ada Example"}], … (#2), waiting 3.1s`, "Slow operation: POST /api/order, … (#2), waiting 3.1s"],
      // as the runtime shortens a body, and as a prompt quotes it: what comes after stays
      ['Slow operation: POST /api/ship {to: {name: "Ada } Example", +5}, +5} (#31), waiting 10.0s', "Slow operation: POST /api/ship (#31), waiting 10.0s"],
      [`8. /pay: Slow operation: "POST /api/ship {to: {name: 'Ada Example', +5}, +5} (#3)". Seen once.`, '8. /pay: Slow operation: "POST /api/ship (#3)". Seen once.'],
      // where a body ends is not certain: the rest of the line goes with it
      ['Slow operation: POST /api/ship {to: "Ada "x} Example", a: 1} (#31)', "Slow operation: POST /api/ship"],
      ["GET /a {x: 1} (#1) and POST /b {y: 'Ada'} (#2)", "GET /a (#1) and POST /b (#2)"],
      [`Failing endpoint: GET /products/:id (#7) (network error)`, "Failing endpoint: GET /products/:id (#7) (network error)"],
      ["Typed in “Name”", "Typed in “Name”"],
    ] as const)
      expect(withoutBodies(said)).toBe(left);
    expect(withoutBodies(`one\nPOST /api/order ${body} (#2)\nthree`)).toBe("one\nPOST /api/order (#2)\nthree");
    const s = `Double submit: POST /api/order ${body} (#2)`;
    const story = { v: 3, ms: 1, pages: [], clicks: [], steps: [{ t: 1, k: "finding", s }], problems: [{ t: 1, p: 0, r: "/", k: "finding", s, n: 1 }] };
    expect(JSON.stringify(quietAll(story))).not.toMatch(/Ada|Main St/);
    const fetchFn = (async () => new Response(JSON.stringify({ story, text: `  ${s}\n` }), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    expect(JSON.stringify(await fetchStory({ host: HOST, access_token: "x" } as Any, "p", REC_ID, { fetchFn }))).not.toMatch(/Ada|Main St/);
    // the list of visits and the heatmap name the same findings
    const row = { rec: REC_ID, started: "2026-12-19T12:00:00.000Z", last_at: "2026-12-19T12:01:00.000Z", problems: [{ kind: "finding", what: s, count: 1 }] };
    const other = (json: Any) => (async () => new Response(JSON.stringify(json), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const list = (await fetchRecordings({ host: HOST, access_token: "x" } as Any, "p", { fetchFn: other({ recordings: [row] }) })) as Any;
    expect(list.recordings).toHaveLength(1);
    expect(JSON.stringify(list)).toContain("POST /api/order (#2)");
    expect(JSON.stringify([list, await fetchHeat({ host: HOST, access_token: "x" } as Any, "p", { fetchFn: other({ pages: [], findings: [{ kind: "slow", text: s, what: s }] }) } as Any)])).not.toMatch(/Ada|Main St/);
    // a long line is read once, not over and over
    const t = performance.now();
    withoutBodies(`POST /a {${"(#1), waiting ".repeat(12_000)}`);
    withoutBodies("POST /a { ".repeat(12_000));
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it("a funnel: how far each visit gets in order, and where the others ended", () => {
    const f = funnel(LIST, ["/", "/pricing", "/sign-up"], NOW);
    expect(f.map((s) => [s.visits, s.stopped])).toEqual([[4, 1], [3, 2], [1, 0]]);
    expect(f[1]!.ended).toEqual([{ what: "/pricing", count: 2 }]);
    expect(f[1]!.took).toBe(10_000);
    expect(funnel(LIST, ["/pricing", "/"], NOW)[1]!.visits).toBe(0);
  });

  it("words in every step, and a visit to read without what only repeats", () => {
    expect(find(LIST, "COMPARE").map((x) => x.v.rec)).toEqual([LIST[1].rec, LIST[2].rec]);
    const story = { steps: [{ t: 0, k: "open", s: "Opened /" }, { t: 10, k: "resize", s: "Resized" }, { t: 100, k: "scroll", s: "Scrolled a" }, { t: 200, k: "scroll", s: "Scrolled b" }, { t: 60_000, k: "click", s: "Clicked x" }, { t: 60_001, k: "click", s: "Clicked x" }] };
    expect(readable(story).map((s) => s.s)).toEqual(["Opened /", "Scrolled b", "Nothing for 1 min 00 s", "Clicked x"]);
    // scrolling before a pause is not dropped by the scrolling after it
    expect(readable({ steps: [{ t: 0, k: "scroll", s: "a" }, { t: 90_000, k: "scroll", s: "b" }] }).map((s) => s.s)).toEqual(["a", "Nothing for 1 min 30 s", "b"]);
  });

  it("the filters", () => {
    const only = (o: Any) => LIST.filter((v) => rowFits(v, o, NOW) && storyFits(v, o, NOW)).map((v) => Number(v.rec));
    expect(only({ device: "mobile" })).toEqual([3]);
    expect(only({ place: "in" })).toEqual([3]);
    expect(only({ place: "toron" })).toEqual([1, 2, 4]);
    expect(only({ page: "/sign-up" })).toEqual([1]);
    expect(only({ clicked: "buy" })).toEqual([1]);
    expect(only({ with: "dead" })).toEqual([2, 3]);
    expect(only({ minClicks: 3 })).toEqual([1, 2]);
    expect(only({ only: new Set([LIST[0].rec]) })).toEqual([1]);
    expect(only({ skip: new Set([LIST[0].rec]) })).toEqual([2, 3, 4]);
    expect(only({ ids: [LIST[3].rec.slice(0, 16)] })).toEqual([4]);
    // a day alone is the whole of it
    expect(only({ from: "2026-12-19", to: "2026-12-19" })).toEqual([1, 2, 3, 4]);
    expect(only({ to: "2026-12-18" })).toEqual([]);
    expect(only({ range: "24h" })).toEqual([1, 2, 3, 4]);
    expect(rowFits(LIST[0], { range: "24h" }, NOW + 86_400_000)).toBe(false);
    expect(facts(LIST[3], NOW).bounce).toBe(true);
  });

  it("wrong words end before anything is asked", async () => {
    const bad = (words: string[], o: Any = {}) => sessionsWordsError(o, words);
    expect(bad([])).toBeNull();
    expect(bad(["/pricing"])).toBeNull();
    expect(bad(["funnel", "/", "/a"])).toBeNull();
    for (const w of [["nope"], ["find"], ["funnel", "/"], ["funnel", "/", "a"], ["read", "zz"], ["dead", "x"]]) expect(bad(w)).toBeTypeOf("string");
    for (const o of [{ page: "x" }, { device: "watch" }, { with: "x" }, { range: "1y" }, { minClicks: "x" }, { from: "monday" }]) expect(bad([], o)).toBeTypeOf("string");
    expect(parseArgs(["--place", "CA", "--with=dead"]).o).toEqual({ place: "CA", with: "dead" });
    expect(await printed(async () => expect(await run(["recordings", "--place", "CA"])).toBe(2))).toBe("");
  });
});

describe("genclass sessions: against the collector (telemetry-worker/src/cli.ts watch, src/watch.ts watchList)", () => {
  beforeEach(() => {
    resetClock();
    resetTokenCache();
    resetOwnerCache();
    resetWatchCaches();
    setNow(new Date(Date.parse(CLI_WATCH_FROM) + 3_600_000));
  });
  const REC = (i: number) => `c${String(i).padStart(15, "0")}`;

  async function world(rows = 0, visits = 2) {
    const { env, sql, r2 } = setup({ STRIPE_SECRET_KEY: "sk_live_fake" });
    const b = r2 as Any;
    b.list = async (o: { prefix: string; startAfter?: string }) => ({ objects: [...b.objects.keys()].filter((k: string) => k.startsWith(o.prefix) && (!o.startAfter || k > o.startAfter)).sort().map((key: string) => ({ key })), truncated: false });
    const me = await signedIn(env);
    saveCredentials({ host: HOST, access_token: await cliToken(env, me.cookie), account: { id: me.account.id, email: me.account.email, github_login: null } });
    const app = await createApp(env, me.cookie, "Shop");
    sql.db.prepare("UPDATE projects SET comp_until = '2027-12-31T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(app.id);
    resetOwnerCache();
    const send = async (rec: string, events: unknown[], s = 0, end = false) => {
      const q = new URLSearchParams({ t: app.token, r: rec, s: String(s), z: "1", d: "9000", n: "1", c: "1", g: "0", dev: "desktop", w: "1280", h: "800", u: "/pricing", ...(end ? { e: "1" } : {}) });
      const r = await handle(new Request(`${HOST}/api/v1/watch?${q}`, { method: "POST", body: gzipSync(JSON.stringify(events)), headers: { "content-type": "text/plain" } }), env, { now });
      expect(r.status).toBe(202);
    };
    const page = ["S", 0, { w: 1280, h: 800, url: "https://shop.example/pricing", route: "/pricing", dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}], [2, 1, 1, "body", {}], [3, 2, 1, "div", { class: "price" }], [4, 3, 3, "$129"]], [0, 0]];
    for (let i = 1; i <= visits; i++) {
      await send(REC(i), [page, ["C", 1000, 100, 200, 3]]);
      await send(REC(i), [["X", 9000]], 1, true);
    }
    // more visits than one page of the list holds: rows as the ingest writes them, copied from a real one
    const cols = (sql.db.prepare("SELECT * FROM watch_recordings WHERE rec = ?").get(REC(1)) ?? {}) as Record<string, unknown>;
    const names = Object.keys(cols);
    const put = sql.db.prepare(`INSERT INTO watch_recordings (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`);
    for (let i = 10; i < 10 + rows; i++) {
      // several share a moment: the cursor must not lose or repeat any of them
      const at = new Date(now().getTime() - 60_000 - Math.floor(i / 7) * 1000).toISOString();
      put.run(...names.map((k) => (k === "rec" ? REC(i) : k === "last_at" || k === "started" ? at : (cols[k] as Any))));
    }
    const asked: string[] = [];
    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      asked.push(String(input));
      return handle(new Request(String(input), { method: init?.method, headers: init?.headers, body: init?.body as never }), env, { now: () => now() });
    }) as unknown as typeof fetch;
    return { sql, app, asked, o: { cwd: tempDir(), app: "Shop" }, deps: { runGit: () => null, fetchFn, now: now().getTime(), home: tempDir() } };
  }
  const json = async (o: Any, deps: Any) => JSON.parse(await printed(async () => expect(await sessions({ ...o, json: true }, deps)).toBe(0)));

  it("reads every page of the list, and each visit once", async () => {
    const w = await world(430);
    const j = await json({ ...w.o, words: ["list"] }, w.deps);
    expect(j).toMatchObject({ ok: true, listed: 432, unread: 0, older_visits_left_out: false });
    expect(w.asked.filter((u) => /\/api\/cli\/watch\?/.test(u))).toHaveLength(3);
    // the copied rows have no chunks: visitors who left before the page was recorded
    expect(j.visits + j.left_before_recorded).toBe(432);
    expect(new Set(j.list.map((v: Any) => v.rec)).size).toBe(j.visits);
  });

  it("as data, each list is short unless --all asks for everything, and says how many more there are", async () => {
    const w = await world(0, 25);
    const small = await json({ ...w.o, words: ["list"] }, w.deps);
    const whole = await json({ ...w.o, words: ["list"], all: true }, w.deps);
    expect([small.list.length, small.more.list, whole.list.length, whole.more]).toEqual([20, 5, 25, undefined]);
    // the visits one by one only when they are what was asked for
    expect((await json({ ...w.o, words: [] }, w.deps)).list).toBeUndefined();
  });

  it("around a moment: the newest from each side of it, so a before is never empty only because it was not read", async () => {
    const w = await world(0, 9);
    const rows = w.sql.db.prepare("SELECT rec FROM watch_recordings ORDER BY rec").all() as Any[];
    const day = (d: number) => new Date(now().getTime() - d * 86_400_000).toISOString();
    rows.forEach((v, i) => w.sql.db.prepare("UPDATE watch_recordings SET started = ?, last_at = ? WHERE rec = ?").run(day(i < 6 ? 1 : 5), day(i < 6 ? 1 : 5), v.rec));
    const target = { id: w.app.id } as Any;
    const read = async (o: Any) => (await load({ json: true, range: "30d", ...o }, readCredentials(), target, w.deps)) as Any;
    const sides = (r: Any) => [r.visits.filter((v: Any) => v.started >= day(3)).length, r.visits.filter((v: Any) => v.started < day(3)).length, r.cut];
    expect(sides(await read({ max: 2, around: now().getTime() - 3 * 86_400_000 }))).toEqual([2, 2, true]);
    expect(sides(await read({ max: 20, around: now().getTime() - 3 * 86_400_000 }))).toEqual([6, 3, false]);
  });

  it("the second question reads no story again; a deleted visit leaves this machine; logout deletes the rest", async () => {
    const w = await world();
    const first = await json({ ...w.o, words: ["dead"] }, w.deps);
    expect(first.dead).toMatchObject([{ route: "/pricing", visits: 2, dead: 2 }]);
    const dir = join(dirname(credentialsPath()), "visits");
    const file = join(dir, `${w.app.id}.json.gz`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const size = readFileSync(file).length;
    w.asked.length = 0;
    await json({ ...w.o, words: ["dead"] }, w.deps);
    expect(w.asked.filter((u) => u.includes("/watch/story"))).toEqual([]);
    w.sql.db.prepare("DELETE FROM watch_recordings WHERE rec = ?").run(REC(2));
    expect((await json({ ...w.o, words: ["dead"] }, w.deps)).dead[0].visits).toBe(1);
    expect(readFileSync(file).length).toBeLessThan(size);
    forgetVisits();
    expect(existsSync(dir)).toBe(false);
  });

  it("the account's apps say whether init reported their install (actions.mjs appFor reads it)", async () => {
    const w = await world();
    const mine = async () => {
      const r = (await fetchOverview(readCredentials()!, { fetchFn: w.deps.fetchFn })) as Any;
      return r.projects.find((p: Any) => p.token === w.app.token).installed;
    };
    expect(await mine()).toBe(false);
    const r = await (w.deps.fetchFn as Any)(`${HOST}/api/v1/installed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: w.app.token, framework: "Vite", mode: "observe" }) });
    expect(r.status).toBe(204);
    expect(await mine()).toBe(true);
  });

  it("a visit that could not be read is said, never taken for one where nothing happened", async () => {
    const w = await world();
    const fetchFn = (async (u: string, i?: RequestInit) => (String(u).includes(`rec=${REC(2)}`) ? new Response("{}", { status: 503 }) : (w.deps.fetchFn as Any)(u, i))) as unknown as typeof fetch;
    expect(await json({ ...w.o, words: ["ends"] }, { ...w.deps, fetchFn })).toMatchObject({ visits: 1, unread: 1 });
  });

  it("prints within the window, and writes every step to a file only this account can read", async () => {
    const w = await world();
    const before = process.stdout.columns;
    process.stdout.columns = 58;
    try {
      for (const words of [[], ["/pricing"], ["funnel", "/pricing", "/x"], ["find", "opened"], ["read"], ["pages"], ["paths"], ["list"], ["problems"]]) {
        const text = await printed(async () => expect(await sessions({ ...w.o, words } as Any, w.deps as Any)).toBe(0));
        expect(tooWide(text)).toEqual([]);
        // these visits had no problem to list, so that part names no page
        expect(text).toContain(words[0] === "problems" ? "No rage click" : "/pricing");
      }
    } finally {
      process.stdout.columns = before;
    }
    expect(await printed(async () => expect(await sessions({ ...w.o, out: "v.jsonl" } as Any, w.deps as Any)).toBe(0))).toContain("2 visits with every step");
    const file = join(w.o.cwd, "v.jsonl");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l).story.steps.length > 0)).toEqual([true, true]);
  });
});
