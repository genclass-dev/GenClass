// Cluks's suggestions from recordings (src/cluks-insights.ts) and the side panel that shows them (src/cluks-ui.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { insightDigest, insightSweep, MIN_VISITS, parseInsights, type InsightRow } from "../src/cluks-insights.js";
import { CLUKS_JS, cluksHtml } from "../src/cluks-ui.js";
import { dashboardPage } from "../src/pages.js";
import { call, createApp, setup, signedIn } from "./account-helpers.js";

const page = (route: string, i: number, t: number, extra: Record<string, unknown> = {}) => ({ i, t, ms: 20000, c: 0, sc: 0, route, load: 1, dev: "desktop", w: 1400, h: 800, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, depth: 1200, ...extra });
const row = (rec: string, pages: ReturnType<typeof page>[], clicks: Record<string, unknown>[] = [], steps: Record<string, unknown>[] = [], problems: Record<string, unknown>[] = []): InsightRow => ({
  rec, started: "2026-12-10T10:00:00.000Z", device: "desktop", country: "CA", dur_ms: 30000, pages: pages.length, clicks: clicks.length,
  story: JSON.stringify({ v: 3, chunks: 1, ms: 30000, pages, steps: [{ t: 0, k: "open", s: `Opened ${pages[0]!.route}` }, ...steps], clicks, problems }),
});
const click = (p: number, l: string, extra: Record<string, unknown> = {}) => ({ t: 1000, p, x: 1, y: 1, w: 1400, k: "k", g: "button", l, ...extra });

const many = (n: number, prefix = "m"): InsightRow[] => Array.from({ length: n }, (_, i) => row(`${prefix}${i}`, [page("/products/:id", 0, 0), page("/cart", 1, 10000)], [click(0, "Add to cart")]));
const ROWS: InsightRow[] = [
  row("r1", [page("/products/:id", 0, 0), page("/cart", 1, 10000), page("/checkout", 2, 20000)], [click(0, "Add to cart"), click(1, "Estimated shipping", { g: "dt", d: 1 })], [{ t: 12000, k: "type", s: "Typed in “A1A 1A1”" }]),
  row("r2", [page("/products/:id", 0, 0), page("/cart", 1, 10000)], [click(0, "Add to cart"), click(1, "Estimated shipping", { g: "dt", d: 1 }), click(1, "Estimate it now", { r: 1 })], [], [{ t: 15000, p: 1, r: "/cart", k: "rage", s: "Estimate it now", n: 1 }]),
  row("r3", [page("/products/:id", 0, 0), page("/cart", 1, 10000), page("/checkout", 2, 20000), page("/success", 3, 25000)], [click(0, "Add to cart")]),
  row("r4", [page("/", 0, 0)]),
  { ...row("bad", [page("/", 0, 0)]), story: "{not json" },
];

describe("Cluks suggestions: the digest of recordings", () => {
  it("adds visits up into the shop funnel, clicks with no response, rage clicks and typing, with recordings for each", () => {
    const { digest, samples, recs } = insightDigest(ROWS);
    expect(digest.visits).toBe(4);
    expect(digest.shop_funnel).toEqual({ visits: 4, saw_a_product: 3, clicked_add_to_cart: 3, reached_cart: 3, reached_checkout: 2, reached_order_done: 1 });
    expect(digest.clicks_with_no_response).toEqual([{ element: '/cart | dt "Estimated shipping"', visits: 2, clicks: 2, recordings: ["r1", "r2"] }]);
    expect((digest.rage_clicks as { element: string }[])[0]!.element).toBe('/cart | button "Estimate it now"');
    expect((digest.typing as unknown[]).length).toBe(0); // one visit typed: below the two-visit floor
    expect(digest.one_page_visits_pct).toBe(25);
    expect((digest.drop_offs as { step: string }[]).map((x) => x.step)).toEqual(["saw a product -> clicked add to cart", "clicked add to cart -> opened the cart", "opened the cart -> started checkout"]);
    expect((digest.drop_offs as unknown[])[2]).toEqual({ step: "opened the cart -> started checkout", reached: 3, went_on: 2, stopped: 1, stopped_pct: 33, median_seconds_at_this_step_before_stopping: 20, where_they_ended: [{ page: "/cart", visits: 1 }], recordings: ["r2"] });
    expect(samples[0]!.rec).toBe("r2"); // the rage click and the cart that did not finish come first
    expect(samples.some((x) => x.rec === "r4")).toBe(false); // no clicks, one page: not worth reading
    expect([...recs].sort()).toEqual(["r1", "r2", "r3", "r4"]);
    expect(insightDigest(ROWS).digest).toEqual(digest);
  });

  it("a story kept before version 3 counts an add to cart on a link or a div too, and its words stay out", () => {
    // 20 visits see a product; 6 press a link, 3 a div and 1 a button, and all 10 of them reach the cart
    const kept = (v: number, said = ""): InsightRow[] => Array.from({ length: 20 }, (_, i) => {
      const buy = i < 6 ? { g: "a", l: `Add to cart${said}` } : i < 9 ? { g: "div", l: `Buy now${said}` } : { g: "button", l: "Add to cart" };
      const r = i < 10 ? row(`o${i}`, [page("/product/:id", 0, 0), page("/cart", 1, 10000)], [click(0, "", buy)]) : row(`o${i}`, [page("/product/:id", 0, 0)], [click(0, `Winter sale${said}`, { g: "div" })]);
      return { ...r, story: JSON.stringify({ ...JSON.parse(r.story), v }) };
    });
    const old = insightDigest(kept(2, " my private note"));
    expect(old.digest.shop_funnel).toEqual({ visits: 20, saw_a_product: 20, clicked_add_to_cart: 10, reached_cart: 10, reached_checkout: 0, reached_order_done: 0 });
    expect((old.digest.drop_offs as { step: string; stopped_pct: number }[]).map((x) => [x.step, x.stopped_pct])).toEqual([["saw a product -> clicked add to cart", 50], ["clicked add to cart -> opened the cart", 0], ["opened the cart -> started checkout", 100]]);
    // the same funnel as when the stories are made again
    const now = insightDigest(kept(3)).digest;
    expect([old.digest.shop_funnel, old.digest.drop_offs]).toEqual([now.shop_funnel, now.drop_offs]);
    // only the count is read from those words: they may be what a visitor wrote in an editor
    expect(old.samples.length).toBeGreaterThan(0);
    expect(JSON.stringify([old.digest, old.samples])).not.toMatch(/private note|Buy now|Winter sale/);
  });

  it("checks the model's answer: known recordings only, at most five, no em dashes", () => {
    const sug = (i: number) => ({ title: `T${i}`, page: "/cart", now: "a — b", fix: "f", evidence: "e", impact: "high", recordings: ["r1", "zzz"] });
    const got = parseInsights(JSON.stringify({ headline: "h", intro: "i", suggestions: [1, 2, 3, 4, 5, 6].map(sug) }), new Set(["r1"]))!;
    expect(got.suggestions).toHaveLength(5);
    expect(got.suggestions[0]!.recordings).toEqual(["r1"]);
    expect(got.suggestions[0]!.now).toBe("a, b");
    expect(parseInsights("not json", new Set())).toBeNull();
  });

});

describe("Cluks suggestions: the route", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = { headline: "Visitors cannot see shipping before checkout", intro: "I went through 4 visits.", suggestions: [{ title: "Show shipping on the product page", page: "/cart", now: "They open Estimate shipping and type a postal code.", fix: "Show the shipping price under Add to cart.", evidence: "2 of 3 carts clicked Estimated shipping.", impact: "high", recordings: ["r1", "nope"] }] };

  it("runs for anyone who may read the app, keeps the answer, and says nothing to anyone else", async () => {
    const models: string[] = [];
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      models.push(u);
      expect(String(init?.body)).toContain("clicks_with_no_response");
      return new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }] }));
    });
    const w = setup({ OPENAI_API_KEY: "sk-test-not-a-real-key" } as never);
    const me = await signedIn(w.env, "mehar@daybot.ca");
    const other = await signedIn(w.env, "ada@example.com");
    const app = await createApp(w.env, me.cookie, "Polar Parts");
    const theirs = await createApp(w.env, other.cookie, "Shop");
    for (const r of [...ROWS.slice(0, 4), ...many(MIN_VISITS)]) {
      await w.env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, ?, '2026-12', ?, ?, 'desktop', ?, ?, ?)").bind(app.token, r.rec, r.started, new Date().toISOString(), r.dur_ms, r.pages, r.clicks).run();
      await w.env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").bind(app.token, r.rec, new Date().toISOString(), new Date().toISOString(), r.story).run();
    }
    const path = `/api/account/projects/${app.id}/cluks/insights`;
    expect((await call(w.env, "GET", path)).status).toBe(401);
    expect((await call(w.env, "GET", path, { cookie: other.cookie })).status).toBe(404); // not their app
    const r = (await (await call(w.env, "GET", path, { cookie: me.cookie })).json()) as any;
    expect(r.ok).toBe(true);
    expect(r.visits).toBe(4 + MIN_VISITS);
    expect(r.suggestions[0].recordings).toEqual(["r1"]);
    expect(models).toHaveLength(1);
    const again = (await (await call(w.env, "GET", `${path}?refresh=1`, { cookie: me.cookie })).json()) as any;
    expect(again.kept).toBe(true); // a second run within the hour gives the kept one
    expect(models).toHaveLength(1);
    // the other account owns its app too: with 3 recordings Cluks asks no model and keeps nothing
    for (const r of ROWS.slice(0, 3)) {
      await w.env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, ?, '2026-12', ?, ?, 'desktop', ?, ?, ?)").bind(theirs.token, r.rec, r.started, new Date().toISOString(), r.dur_ms, r.pages, r.clicks).run();
      await w.env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").bind(theirs.token, r.rec, new Date().toISOString(), new Date().toISOString(), r.story).run();
    }
    const few = (await (await call(w.env, "GET", `/api/account/projects/${theirs.id}/cluks/insights`, { cookie: other.cookie })).json()) as any;
    expect(few).toMatchObject({ ok: true, few: true, visits: 3, suggestions: [] });
    expect(models).toHaveLength(1);
    expect((await w.env.DB!.prepare("SELECT count(*) AS n FROM cluks_insights").first<{ n: number }>())!.n).toBe(1);
  });
});

describe("Cluks suggestions: made ahead by the cron", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("runs once for each app with enough recordings, then waits a day; apps with few recordings never", async () => {
    let runs = 0;
    const f = async () => { runs++; return new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ headline: "h", intro: "i", suggestions: [] }) }] }] })); };
    const w = setup({ OPENAI_API_KEY: "sk-test-not-a-real-key" } as never);
    const me = await signedIn(w.env, "mehar@daybot.ca");
    const other = await signedIn(w.env, "ada@example.com");
    const mine = await createApp(w.env, me.cookie, "Polar Parts");
    await createApp(w.env, me.cookie, "Empty");
    const theirs = await createApp(w.env, other.cookie, "Shop");
    for (const [t, rows] of [[mine.token, many(MIN_VISITS, "a")], [theirs.token, many(MIN_VISITS - 1, "b")]] as const) for (const r of rows) {
      await w.env.DB!.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, device, dur_ms, pages, clicks) VALUES (?, ?, '2026-12', ?, ?, 'desktop', ?, ?, ?)").bind(t, r.rec, r.started, new Date().toISOString(), r.dur_ms, r.pages, r.clicks).run();
      await w.env.DB!.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").bind(t, r.rec, new Date().toISOString(), new Date().toISOString(), r.story).run();
    }
    expect(await insightSweep(w.env as never, f, new Date())).toBe(1);
    expect(runs).toBe(1);
    expect(await insightSweep(w.env as never, f, new Date())).toBe(0);
    expect(await insightSweep(w.env as never, f, new Date(Date.now() + 25 * 3.6e6))).toBe(1);
    const kept = await w.env.DB!.prepare("SELECT token FROM cluks_insights").all<{ token: string }>();
    expect(kept.results.map((x) => x.token)).toEqual([mine.token]);
  });
});

describe("Cluks side panel", () => {
  const mount = (answer: Record<string, unknown>) => {
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#overview" });
    const doc = win.document;
    doc.body.setAttribute("data-ck-ins", "/x/insights");
    doc.body.innerHTML = `<div class="sb-shell"></div>${cluksHtml(() => "")}`;
    const urls: string[] = [];
    const fetch = async (u: string) => { urls.push(u); return { ok: true, json: async () => answer }; };
    const el = (t: string, c?: string, x?: string) => { const e = doc.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
    new Function("window", "document", "location", "sessionStorage", "fetch", "el", CLUKS_JS)(win, doc, win.location, win.sessionStorage, fetch, el);
    return { win, doc, urls };
  };

  it("opens when the dashboard switches to Live Watch and Cluks found something", async () => {
    const { win, doc, urls } = mount({ ok: true, visits: 40, suggestions: [{ title: "T", page: "/", now: "n", fix: "f", evidence: "e", impact: "high", recordings: [] }] });
    expect(doc.body.classList.contains("ck-side")).toBe(true);
    expect(doc.body.classList.contains("ck-on")).toBe(false);
    expect(urls).toEqual([]); // nothing asked on the overview
    doc.dispatchEvent(new win.CustomEvent("gc:view", { detail: "live" }) as never);
    await new Promise((r) => setTimeout(r, 20));
    expect(doc.body.classList.contains("ck-on")).toBe(true);
    await win.happyDOM.close();
  });

  it("stays shut when there is nothing to show, and says why inside", async () => {
    for (const answer of [{ ok: true, visits: 0, suggestions: [] }, { ok: true, few: true, visits: 4, suggestions: [] }]) {
      const { win, doc } = mount(answer);
      doc.dispatchEvent(new win.CustomEvent("gc:view", { detail: "recordings" }) as never);
      await new Promise((r) => setTimeout(r, 20));
      expect(doc.body.classList.contains("ck-on")).toBe(false);
      (doc.getElementById("ck-b") as unknown as HTMLElement).click();
      expect(doc.getElementById("ck-log")!.textContent).toMatch(answer.few ? /has 4 so far/ : /No recordings yet/);
      await win.happyDOM.close();
    }
  });

  it("is on every app's dashboard", () => {
    const p = { name: "Polar Parts", token: "gc_x", created: "2026-10-01T00:00:00.000Z", lastEvent: null };
    const mine = dashboardPage("N", p, { account: { apps: [{ id: "0123456789abcdef", name: "Polar Parts" }], current: "0123456789abcdef", email: "mehar@daybot.ca" }, id: "0123456789abcdef" } as never);
    const theirs = dashboardPage("N", p, { account: { apps: [{ id: "0123456789abcdef", name: "Shop" }], current: "0123456789abcdef", email: "dev@example.com" }, id: "0123456789abcdef" } as never);
    expect(mine).toContain('data-ck-ins="/api/account/projects/0123456789abcdef/cluks/insights"');
    expect(theirs).toContain('data-ck-ins="/api/account/projects/0123456789abcdef/cluks/insights"');
  });

  it("opens by itself on Recordings and shows what Cluks found, with links to the recordings", async () => {
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings" });
    const doc = win.document;
    doc.body.setAttribute("data-ck-ins", "/api/account/projects/0123456789abcdef/cluks/insights");
    doc.body.innerHTML = `<div class="sb-shell"></div>${cluksHtml(() => "")}`;
    const urls: string[] = [];
    const fetch = async (u: string) => {
      urls.push(u);
      if (u === "/api/cluks") return { ok: true, json: async () => ({ ready: true }) };
      return { ok: true, json: async () => ({ ok: true, visits: 377, from: "2026-12-06", to: "2026-12-11", headline: "Shipping costs stop carts", intro: "I went through 377 visits.", suggestions: [{ title: "Show shipping early", page: "/cart", now: "They type a postal code.", fix: "Show it under Add to cart.", evidence: "8 visits typed a postal code.", impact: "high", recordings: ["abc"] }] }) };
    };
    const el = (t: string, c?: string, x?: string) => { const e = doc.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
    new Function("window", "document", "location", "sessionStorage", "fetch", "el", CLUKS_JS)(win, doc, win.location, win.sessionStorage, fetch, el);
    await new Promise((r) => setTimeout(r, 20));
    expect(doc.body.classList.contains("ck-side")).toBe(true);
    expect(doc.body.classList.contains("ck-on")).toBe(true);
    expect((doc.getElementById("ck") as unknown as HTMLElement).hidden).toBe(false);
    expect(urls).toContain("/api/account/projects/0123456789abcdef/cluks/insights");
    const text = doc.getElementById("ck-log")!.textContent!;
    expect(text).toContain("Cluks found 1 suggestion");
    expect(text).toContain("Show shipping early");
    expect(text).toContain("What visitors do now");
    expect(doc.querySelector(".ck-w a")!.getAttribute("href")).toBe("/account/apps/0123456789abcdef?rec=abc#recordings");
    // the dashboard's own view change opens it too (it never fires hashchange): only once per page
    (doc.getElementById("ck-x") as unknown as HTMLElement).click();
    doc.dispatchEvent(new win.CustomEvent("gc:view", { detail: "heat" }) as never);
    expect(doc.body.classList.contains("ck-on")).toBe(false);
    (win as any).gcCluks.open();
    // the welcome tour hides it for its walk and gives it back at the end
    (win as any).gcCluks.close();
    expect(doc.body.classList.contains("ck-on")).toBe(false);
    (win as any).gcCluks.resume();
    expect(doc.body.classList.contains("ck-on")).toBe(true);
    await win.happyDOM.close();
  });
});
