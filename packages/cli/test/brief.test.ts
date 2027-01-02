// `genclass brief` (src/brief.mjs): what counts as a problem and what does not, the order, what became of one since a
// fix, and the command against the real collector in process.
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../../../telemetry-worker/src/collector.js";
import { CLI_WATCH_FROM } from "../../../telemetry-worker/src/cli.js";
import { resetTokenCache } from "../../../telemetry-worker/src/dashboard.js";
import { resetOwnerCache } from "../../../telemetry-worker/src/paid.js";
import { resetWatchCaches } from "../../../telemetry-worker/src/watch.js";
import { cliToken, createApp, now, resetClock, setNow, setup, signedIn } from "../../../telemetry-worker/test/account-helpers.js";
import { saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { brief, briefWordsError, codeFor, fromDashboard, gather, moments, ranked, requestOf, sinceOf, sinceThen, sinceWords } from "../src/brief.mjs";
import { parseArgs, run } from "../src/cli.mjs";
import { readCode } from "../src/code.mjs";
import { HOST, isolate, printed, tempDir, write } from "./helpers.js";
import { tooWide } from "./stats.js";

isolate();
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const DAY = 86_400_000;

interface Click { l?: string; k?: string; g?: string; d?: boolean; r?: boolean; p?: number }
/** A visit through `routes`, 10 s each: clicks are on its last page unless they say which. */
function visit(i: number, routes: string[], o: { clicks?: Click[]; problems?: Any[]; at?: number; lcp?: number; ttfb?: number; device?: string } = {}): Any {
  const at = o.at ?? NOW - DAY;
  const pages = routes.map((route, k) => ({ i: k, t: k * 10_000, ms: 10_000, route, load: k + 1, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, lcp: o.lcp ?? 900, ...(o.ttfb ? { ttfb: o.ttfb } : {}) }));
  const clicks = (o.clicks ?? []).map((c, k) => {
    const p = c.p ?? routes.length - 1;
    return { t: p * 10_000 + 1000 + k * 100, p, x: 1, y: 1, l: c.l ?? "", g: c.g ?? "button", k: c.k ?? "main > button", ...(c.d ? { d: 1 } : {}), ...(c.r ? { r: 1 } : {}) };
  });
  const problems = (o.problems ?? []).map((p) => ({ t: (routes.length - 1) * 10_000 + 500, p: routes.length - 1, r: routes.at(-1), n: 1, ...p }));
  const steps = [...pages.map((p) => ({ t: p.t, k: "open", s: `Opened ${p.route}` })), ...clicks.map((c) => ({ t: c.t, k: "click", s: `Clicked “${c.l}”` })), ...problems.map((p) => ({ t: p.t, k: p.k, s: p.s }))].sort((a, b) => a.t - b.t);
  const ms = routes.length * 10_000;
  return { rec: String(i).padStart(16, "0"), started: new Date(at).toISOString(), lastAt: new Date(at + ms).toISOString(), device: o.device ?? "desktop", country: "CA", city: "Toronto", entry: routes[0], durMs: ms, clicks: clicks.length, pages: routes.length, ended: true, story: { v: 3, ms, pages, steps, clicks, problems } };
}
const finding = (d: string, s: string, more: Any = {}) => ({ k: "finding", d, s, ...more });
const error = (s: string) => ({ k: "error", s });
const many = (n: number, make: (i: number) => Any, from = 0) => Array.from({ length: n }, (_, i) => make(from + i));
const titles = (list: Any[]) => ranked(gather(list, NOW).items).map((x: Any) => x.title);

describe("genclass brief: what is a problem (src/brief.mjs gather)", () => {
  it("a control that never answers is one, over every number in its name and on every page", () => {
    const g = gather([
      visit(1, ["/a"], { clicks: [{ l: "Show image 2 of 6", d: true }, { l: "Show image 3 of 6", d: true }] }),
      visit(2, ["/b"], { clicks: [{ l: "Show image 5 of 9", d: true }] }),
    ], NOW);
    expect(g.items).toHaveLength(1);
    expect(g.items[0]).toMatchObject({ title: '"Show image … of …" does nothing when clicked', tier: "stops", times: 3, pages: ["/a", "/b"] });
    expect([g.items[0]!.hit.size, g.items[0]!.open.size]).toEqual([2, 2]);
  });

  it("a control that answers people is not, and neither is one click that did nothing", () => {
    // a gallery whose picture already changed on hover: the click has nothing left to do for some, and works for the rest
    const works = many(6, (i) => visit(i, ["/p"], { clicks: [{ l: "Show image 2 of 6", d: i < 2 }] }));
    const g = gather([...works, visit(9, ["/p"], { clicks: [{ l: "Compare", d: true }] })], NOW);
    expect(g.items).toEqual([]);
    expect(g.left.mostly).toBe(3);
  });

  it("fast clicks the page answered each time, frames, boxes and long texts are left out", () => {
    const g = gather([
      visit(1, ["/p"], { clicks: [{ l: "+", r: true }, { l: "+", r: true }, { l: "+", r: true }] }),
      ...many(4, (i) => visit(i, ["/p"], { clicks: [{ g: "iframe", d: true, k: "iframe#pay" }, { g: "div", l: "145 results Newest Newest Price: low to high Price: high to", d: true }] }), 10),
    ], NOW);
    expect(g.items).toEqual([]);
    expect(g.left).toMatchObject({ answered: 1, text: 4 });
  });

  it("a few words several visitors take for a button are said, as looks", () => {
    const g = gather(many(3, (i) => visit(i, ["/p"], { clicks: [{ g: "span", l: "Free returns", d: true }] })), NOW);
    expect(g.items.map((x: Any) => [x.title, x.tier])).toEqual([['"Free returns" looks clickable and is not', "looks"]]);
  });

  it("one error is one problem on however many pages; a browser's notice and another site's script are none", () => {
    const g = gather([
      visit(1, ["/a"], { problems: [error("TypeError: Cannot read properties of undefined (reading 'id') (app.js:10:4)")] }),
      visit(2, ["/b"], { problems: [error("TypeError: Cannot read properties of undefined (reading 'id') (chunk-7.js:1:900)")] }),
      visit(3, ["/b"], { problems: [error("Error: ResizeObserver loop completed with undelivered notifications. (b:0)"), error("Error: Script error.")] }),
    ], NOW);
    expect(g.items.map((x: Any) => [x.title, x.hit.size, x.pages])).toEqual([["JavaScript error: TypeError: Cannot read properties of undefined (reading 'id')", 2, ["/a", "/b"]]]);
    expect(g.left.noise).toBe(2);
  });

  it("requests: grouped by address, a wait nobody notices left out, and a dropped connection is not the endpoints'", () => {
    const g = gather([
      visit(1, ["/cart"], { problems: [finding("duplicate", 'POST /api/order {"a":1} was sent twice (#2)')] }),
      visit(2, ["/cart"], { problems: [finding("duplicate", "POST /api/order {} was sent twice (#7)", { n: 2 }), finding("slow", "GET /api/fast waiting 1.2 s"), finding("slow", "GET /api/slow waiting 9.5 s")] }),
      visit(3, ["/x"], { problems: ["/a", "/b", "/c"].map((p) => finding("failing", `GET ${p} failed`)) }),
    ], NOW);
    expect(g.items.map((x: Any) => [x.title, x.hit.size, x.times, x.wait ?? 0]).sort()).toEqual([["Double submits: POST /api/order", 2, 3, 0], ["Slow operations: GET /api/slow", 1, 1, 9500]]);
    expect(g.left.offline).toBe(1);
  });

  it("a laptop that woke up offline is not a failing endpoint, unless others met it too", () => {
    const offline = (i: number) => visit(i, ["/shop"], { problems: [finding("failing", "Failing endpoint: GET /products/:id (#3) (network error)", { n: 5 }), finding("failing", "Failing endpoint: GET /products/:id (#9), waiting 2.1s")] });
    const g = gather([offline(1)], NOW);
    expect([g.items, g.left.offline]).toEqual([[], 1]);
    expect(titles(many(3, offline))).toEqual(["Failing endpoints: GET /products/:id"]);
    // one failure with an answer is the endpoint's
    expect(titles([visit(1, ["/shop"], { problems: [finding("failing", "Failing endpoint: POST /api/pay (#3)", { n: 4 })] })])).toEqual(["Failing endpoints: POST /api/pay"]);
  });

  it("sending twice stops people, reading twice only costs a request", () => {
    const g = gather([visit(1, ["/a"], { problems: [finding("duplicate", "GET /api/list again"), finding("duplicate", "POST /api/order again")] })], NOW);
    expect(Object.fromEntries(g.items.map((x: Any) => [x.look.request.method, x.tier]))).toEqual({ GET: "slows", POST: "stops" });
  });

  it("where visits end: only on a page that asks something, counted against who got there, with what they had met", () => {
    const stuck = many(4, (i) => visit(i, ["/cart", "/checkout"], i ? {} : { problems: [finding("slow", "POST /api/shipping waiting 10 s")] }));
    const paid = many(2, (i) => visit(i, ["/checkout", "/success"]), 10);
    const read = many(9, (i) => visit(i, ["/blog"]), 20);
    const g = gather([...stuck, ...paid, ...read], NOW);
    const x = g.items.find((y: Any) => y.kind === "left") as Any;
    expect(g.items.filter((y: Any) => y.kind === "left")).toHaveLength(1);
    expect([x.title, x.hit.size, x.open.size]).toEqual(["Visits end on /checkout", 4, 6]);
    expect(x.facts.join("\n")).toMatch(/4 clicked nothing on it[\s\S]*paying on another site[\s\S]*1 had met "Slow operations: POST \/api\/shipping"/);
  });

  it("visits that end: one person coming back, a page opened directly and a form in a frame are said", () => {
    const stuck = many(4, (i) => visit(i, ["/checkout"], { device: "mobile", clicks: i ? [] : [{ g: "iframe", k: "iframe#card" }] }));
    const x = gather([...stuck, visit(9, ["/checkout", "/success"])], NOW).items[0] as Any;
    const said = x.facts.join("\n");
    expect(said).toContain("4 of them opened it directly");
    expect(said).toContain("4 of them came from one place, on one kind of device, on one day");
    expect(said).toContain("another site's frame");
  });

  it("a page that is slow to show, from its slowest quarter", () => {
    expect(titles(many(8, (i) => visit(i, ["/orders"], { lcp: 5200 })))).toEqual(["/orders takes 5.2 s to show its main content"]);
    expect(titles(many(8, (i) => visit(i, ["/orders"], { lcp: 2000 })))).toEqual([]);
  });

  it("pages that wait on the server are one problem, from enough loads on", () => {
    const loads = (route: string, k: number, from: number) => many(k, (i) => visit(i, [route], { ttfb: i % 3 ? 400 : 2100 }), from);
    const g = gather([...loads("/products/:id", 60, 0), ...loads("/", 30, 100), ...loads("/rare", 9, 200)], NOW);
    expect(g.items.map((x: Any) => [x.title, x.pages, x.hit.size, x.open.size])).toEqual([["Pages wait on the server before anything shows", ["/products/:id", "/"], 30, 90]]);
    expect(g.items[0]!.facts[0]).toContain("/products/:id 2.1 s (60 loads), / 2.1 s (30 loads)");
    // one slow load in ten is not the slowest quarter
    expect(titles(many(60, (i) => visit(i, ["/p"], { ttfb: i % 10 ? 400 : 9000 })))).toEqual([]);
  });

  it("the order: what stops people first, looks last, and what one of many met after what several did", () => {
    const list = [
      ...many(60, (i) => visit(i, ["/p"], i === 0 ? { problems: [error("Error: once")] } : i < 4 ? { problems: [finding("slow", "GET /api/p waiting 5 s")] } : {})),
      ...many(3, (i) => visit(i, ["/cart"], { problems: [finding("duplicate", "POST /api/order again")], clicks: [{ g: "span", l: "Free returns", d: true }] }), 100),
    ];
    expect(titles(list)).toEqual(["Double submits: POST /api/order", "Slow operations: GET /api/p", "JavaScript error: Error: once", '"Free returns" looks clickable and is not']);
  });

  it("the dashboard adds what no visit can show, and not what the visits had already answered", () => {
    const g = gather([visit(1, ["/p"], { problems: [finding("slow", "GET /api/fast waiting 1.2 s")] })], NOW);
    const add = (key: string, check: boolean, route: string, count: number) => fromDashboard([{ key, check, count, where: [{ route, count }] }] as Any, g.items, g.shown).map((x: Any) => x.kind);
    expect(add("page-overflow-x", true, "/p", 1)).toEqual(["page-overflow-x"]);
    expect(add("slow", false, "/p", 28)).toEqual([]);
    expect(add("stuck", false, "/p", 5)).toEqual(["stuck"]);
    expect(add("stuck", false, "/p", 2)).toEqual([]);
    // a count with no visit and no request behind it is no place to start
    const slow = gather([visit(1, ["/p"], { problems: [finding("slow", "GET /api/p waiting 5 s")] })], NOW);
    expect(ranked([...fromDashboard([{ key: "failing", check: false, count: 9, where: [{ route: "/", count: 9 }] }] as Any, slow.items), ...slow.items] as Any).map((x: Any) => x.kind)).toEqual(["slow", "failing"]);
  });
});

describe("genclass brief: since a fix, and what is never printed (src/brief.mjs)", () => {
  const broken = (i: number, at: number, bad: boolean) => visit(i, ["/cart"], { at, problems: bad ? [finding("duplicate", "POST /api/order again")] : [] });
  const FIX = NOW - 5 * DAY;

  it("gone only when enough visits came without it; else too early, or still there", () => {
    const before = many(10, (i) => broken(i, FIX - DAY, i < 5));
    const verdict = (after: Any[]) => {
      const list = [...before, ...after];
      const s = sinceThen(gather(list, NOW).items[0], FIX, list) as Any;
      return [s.verdict, sinceWords(s)];
    };
    expect(verdict(many(6, (i) => broken(i, FIX + DAY, false), 50))).toEqual(["gone", "GONE: 0 of 6 visits since, before: 5 of 10 visits"]);
    expect(verdict(many(5, (i) => broken(i, FIX + DAY, false), 50))).toEqual(["early", "TOO EARLY: 0 of 5 visits since, before: 5 of 10 visits. 6 visits without it would settle it"]);
    expect(verdict(many(6, (i) => broken(i, FIX + DAY, i === 50), 50))).toEqual(["still", "STILL THERE: 1 of 6 visits since, before: 5 of 10 visits"]);
    const fresh = many(3, (i) => broken(i, FIX + DAY, true));
    const well = many(7, (i) => broken(i, FIX - DAY, false), 90);
    const since = (list: Any[]) => sinceWords(sinceThen(gather(list, NOW).items[0], FIX, list) as Any);
    expect(since([...well, ...fresh])).toBe("NEW SINCE THEN: 3 of 3 visits, before: 0 of 7 visits");
    // no visit from before was read: that is no "none before"
    expect(since(fresh)).toBe("NOTHING TO COMPARE: no recorded visit from before it could have met this; since then 3 of 3 visits did");
  });

  it("--since is a commit of the folder or a day, and nothing else reaches git", () => {
    const git = vi.fn(() => "2026-12-10T10:00:00Z");
    expect(sinceOf("2026-12-01", "/x", git as Any)).toMatchObject({ at: Date.parse("2026-12-01") });
    expect(git).not.toHaveBeenCalled();
    expect(sinceOf("abc1234", "/x", git as Any)).toMatchObject({ at: Date.parse("2026-12-10T10:00:00Z"), commit: true });
    git.mockClear();
    for (const w of ["--output=/tmp/x", "a b", "$(id)", "a;b", ""]) expect(sinceOf(w, "/x", git as Any)).toBeNull();
    expect(git).not.toHaveBeenCalled();
    expect(sinceOf("nope", "/x", (() => null) as Any)).toBeNull();
  });

  it("a request is its method and address: never its query or what was sent in it", () => {
    expect(requestOf('POST /api/shipping?key=abc {"name":"Ada Example","street":"1 Main St"} waiting 3.5 s')).toEqual({ method: "POST", path: "/api/shipping", query: true, wait: 3500 });
    expect(requestOf("nothing here")).toMatchObject({ method: null, path: null, wait: null });
    const v = visit(1, ["/checkout"], { problems: [finding("slow", 'POST /api/shipping {"name":"Ada Example","street":"1 Main St"} waiting 3.5 s')] });
    const g = gather([v], NOW);
    expect(JSON.stringify([g.items[0]!.title, moments(g.items[0], [v], 2)])).not.toMatch(/Ada|Main St/);
  });

  it("a control that already acts when the mouse enters it is said to, so a working one is not 'fixed'", () => {
    const dir = tempDir();
    write(dir, { "src/pages/p.tsx": 'export default () => (\n  <button\n    onMouseEnter={() => show(1)}\n    onClick={() => show(1)}\n  >\n    Show the back\n  </button>\n);\n' });
    const x = gather(many(2, (i) => visit(i, ["/p"], { clicks: [{ l: "Show the back", d: true }] })), NOW).items[0] as Any;
    expect(codeFor(readCode(dir), x).places).toMatchObject([{ file: "src/pages/p.tsx", line: 6 }]);
    expect(x.facts).toHaveLength(1);
    expect(x.facts[0]).toContain("when the mouse enters it");
  });

  it("the words after it", async () => {
    for (const w of [[], ["1"], ["/checkout"]]) expect(briefWordsError({}, w)).toBeNull();
    for (const w of [["checkout"], ["1", "2"], ["-1"]]) expect(briefWordsError({}, w)).toBeTypeOf("string");
    expect(briefWordsError({ range: "1y" }, [])).toBeTypeOf("string");
    expect(parseArgs(["brief", "--since", "HEAD~1", "--all"])).toMatchObject({ o: { since: "HEAD~1", all: true } });
    expect(await printed(async () => expect(await run(["brief", "checkout"])).toBe(2))).toBe("");
    // an option of another command is refused, not ignored
    expect(await printed(async () => expect(await run(["brief", "--place", "CA"])).toBe(2))).toBe("");
  });
});

describe("genclass brief: against the collector (telemetry-worker/src/cli.ts watch and app)", () => {
  beforeEach(() => {
    resetClock();
    resetTokenCache();
    resetOwnerCache();
    resetWatchCaches();
    setNow(new Date(Date.parse(CLI_WATCH_FROM) + 3_600_000));
  });

  async function world(name = "Shop") {
    const { env, sql, r2 } = setup({ STRIPE_SECRET_KEY: "sk_live_fake" });
    const b = r2 as Any;
    b.list = async (o: { prefix: string; startAfter?: string }) => ({ objects: [...b.objects.keys()].filter((k: string) => k.startsWith(o.prefix) && (!o.startAfter || k > o.startAfter)).sort().map((key: string) => ({ key })), truncated: false });
    const me = await signedIn(env);
    saveCredentials({ host: HOST, access_token: await cliToken(env, me.cookie), account: { id: me.account.id, email: me.account.email, github_login: null } });
    const app = await createApp(env, me.cookie, name);
    await createApp(env, me.cookie, "Another one");
    sql.db.prepare("UPDATE projects SET comp_until = '2027-12-31T00:00:00.000Z', comp_plan = 'team'").run();
    resetOwnerCache();
    const send = async (rec: string, events: unknown[], s = 0, end = false) => {
      const q = new URLSearchParams({ t: app.token, r: rec, s: String(s), z: "1", d: "9000", n: "1", c: "1", g: "0", dev: "desktop", w: "1280", h: "800", u: "/pricing", ...(end ? { e: "1" } : {}) });
      const r = await handle(new Request(`${HOST}/api/v1/watch?${q}`, { method: "POST", body: gzipSync(JSON.stringify(events)), headers: { "content-type": "text/plain" } }), env, { now });
      expect(r.status).toBe(202);
    };
    // a page with one button, clicked by both visitors: nothing on it changes
    const page = ["S", 0, { w: 1280, h: 800, url: "https://shop.example/pricing", route: "/pricing", dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}], [2, 1, 1, "body", {}], [3, 2, 1, "button", { id: "buy" }], [4, 3, 3, "Buy now"]], [0, 0]];
    for (const i of [1, 2]) {
      const rec = `c${String(i).padStart(15, "0")}`;
      await send(rec, [page, ["C", 1000, 100, 200, 3]]);
      await send(rec, [["X", 9000]], 1, true);
    }
    const asked: string[] = [];
    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${String(input)} ${String(init?.body ?? "")}`);
      return handle(new Request(String(input), { method: init?.method, headers: init?.headers, body: init?.body as never }), env, { now: () => now() });
    }) as unknown as typeof fetch;
    const cwd = tempDir();
    write(cwd, { "package.json": '{ "name": "shop" }', "src/pages/pricing.jsx": 'export default () => (\n  <button id="buy" onClick={buy}>Buy now</button>\n);\n' });
    return { cwd, asked, deps: { runGit: () => null, fetchFn, now: now().getTime(), home: tempDir() } as Any };
  }

  it("one problem, its count, its line in the folder; as text within the window, and as small data", async () => {
    const w = await world();
    const text = await printed(async () => expect(await brief({ cwd: w.cwd, app: "Shop" }, w.deps)).toBe(0));
    expect(text).toContain('1. "Buy now" does nothing when clicked, on /pricing');
    expect(text).toContain("2 of 2 visits");
    expect(text).toContain("code: src/pages/pricing.jsx:2");
    const j = JSON.parse(await printed(async () => expect(await brief({ cwd: w.cwd, app: "Shop", json: true }, w.deps)).toBe(0)));
    expect(j).toMatchObject({ ok: true, visits: 2, more: 0, problems: [{ n: 1, visits: 2, of: 2, page: "/pricing", code: [{ file: "src/pages/pricing.jsx", line: 2 }] }] });
    const full = await printed(async () => expect(await brief({ cwd: w.cwd, app: "Shop", words: ["1"] }, w.deps)).toBe(0));
    expect(full).toContain("what they did around it");
    // the code stays here: nothing of it is in anything that was asked of genclass.dev
    expect(w.asked.join("\n")).not.toMatch(/onClick|pricing\.jsx/);
  });

  it("a folder without a key is the app with its name; another app's folder gets no code; a number that is none ends with 2", async () => {
    const w = await world();
    const text = await printed(async () => expect(await brief({ cwd: w.cwd }, w.deps)).toBe(0));
    expect(text).toContain("your app with the folder's name");
    expect(text).toContain("code: src/pages/pricing.jsx:2");
    const err = vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
    expect(await brief({ cwd: w.cwd, words: ["7"] }, w.deps)).toBe(2);
    expect(await brief({ cwd: w.cwd, since: "no such commit" }, w.deps)).toBe(2);
    expect(err.mock.calls.join("")).toContain("there is no number 7: the list has 1");
    err.mockRestore();
    const other = tempDir();
    write(other, { "package.json": '{ "name": "something-else" }' });
    expect(await printed(async () => expect(await brief({ cwd: other }, w.deps)).not.toBe(0))).not.toContain("Buy now");
  });

  it("nothing wrong is said in one line", async () => {
    const w = await world();
    const text = await printed(async () => expect(await brief({ cwd: w.cwd, words: ["/nowhere"] }, w.deps)).toBe(0));
    expect(text).toContain("Nothing went wrong in them.");
    expect(tooWide(text, 200)).toEqual([]);
  });
});
