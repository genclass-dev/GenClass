// Good news (src/wins.ts): sources by the name people know, guesses at the pages that mean a win, the visits that reached
// one the owner confirmed, and the words the dashboard, the email and the command show.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { d1 } from "./d1.js";
import { fakeStats } from "./report-helpers.js";
import { setup as acctSetup, call, createApp, signedIn } from "./account-helpers.js";
import { aggregate, createProject, stats, stripAnalytics, type Project, type Range } from "../src/dashboard.js";
import { handle } from "../src/collector.js";
import { sampleStats } from "../src/sample.js";
import { changeOf, cleanWins, countryName, goodNews, guessWins, likePeople, RETURN_HOSTS, sourceKey, sourceName, whoOf } from "../src/wins.js";
import { guessKind } from "../src/win-guess.js";

const NOW = new Date("2026-12-23T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number, h = 0) => new Date(NOW.getTime() - days * DAY - h * 3_600_000);
type E = Record<string, unknown>;
let seq = 0, vid = 0;

async function app() {
  const sql = d1();
  const made = await createProject(sql.api, "Shop", ago(60));
  const p = { id: made.id, token: made.token, name: made.name, created: made.created, last_event: NOW.toISOString(), first_event: null, account_id: null, private_link: 1 } as Project;
  /** One visit through the real ingest: its pages in order, where it came from, from which country. */
  const visit = async (routes: string[], at: Date, o: { ref?: string; utm?: string; country?: string | null; again?: boolean; runtime?: string; browser?: string; os?: string; nav?: string } = {}) => {
    const v = (++vid).toString(16).padStart(16, "0");
    const events: E[] = routes.map((route, i) => ({
      t: "interactions", seq: ++seq, at: seq * 10, view: seq, route, start: true, visit: v,
      ...(i ? {} : { entry: true, device: "desktop", browser: o.browser ?? "Chrome", os: o.os ?? "macOS", returning: o.again ?? false, ...(o.nav ? { nav: o.nav } : {}), ...(o.ref ? { ref: o.ref } : {}), ...(o.utm ? { utm: { source: o.utm } } : {}) }),
    }));
    await aggregate(sql.api, p.token, { sid: `sid-${v}`, runtime: o.runtime ?? "0.3.2", model: null, events, country: o.country === undefined ? "CA" : o.country } as never, at);
  };
  const wins = (pages: E[], no: string[] = []) => sql.db.prepare("UPDATE projects SET wins = ? WHERE token = ?").run(JSON.stringify({ pages, no }), p.token);
  return { sql, p, visit, wins, secret: made.secret, statsOf: (r: Range = "7d") => stats(sql.api, p, r, NOW) };
}

describe("where a visit came from", () => {
  it("names assistants, search engines and places, by host or by utm_source; the rest by their own address", () => {
    for (const [k, name, kind] of [
      ["chatgpt.com", "ChatGPT", "ai"], ["chat.openai.com", "ChatGPT", "ai"], ["perplexity.ai", "Perplexity", "ai"], ["perplexity", "Perplexity", "ai"], ["claude.ai", "Claude", "ai"],
      ["gemini.google.com", "Gemini", "ai"], ["copilot.microsoft.com", "Copilot", "ai"], ["grok.com", "Grok", "ai"],
      ["google.com", "Google", "search"], ["google.co.uk", "Google", "search"], ["google.ca", "Google", "search"], ["bing.com", "Bing", "search"],
      ["old.reddit.com", "Reddit", "place"], ["t.co", "X", "place"], ["lnkd.in", "LinkedIn", "place"], ["l.facebook.com", "Facebook", "place"], ["news.ycombinator.com", "Hacker News", "place"],
      ["mail.google.com", "Gmail", "place"], ["blog.example", "blog.example", "place"], ["newsletter", "newsletter", "place"],
    ]) expect(sourceName(k), k).toEqual({ name, kind });
    expect(sourceName("www.indiehackers.com")).toEqual({ name: "indiehackers.com", kind: "place" });
    for (const k of ["(direct)", "(other)", "", null, undefined, "203.0.113.7", "checkout.stripe.com", "accounts.google.com", "www.paypal.com", "acme.auth0.com", "auth.acme.example", "login.acme.example", "acme.auth.eu-west-1.amazoncognito.com", "checkout.paystack.com", "acme.kinde.com"]) expect(sourceName(k), String(k)).toBeNull();
    // a name that only contains one is not it
    for (const k of ["notchatgpt.com", "chatgpt.com.evil.example", "mychatgpt", "notstripe.com", "googled.com", "authors.example", "payday.example"]) expect(sourceName(k), k).toEqual({ name: k, kind: "place" });
  });

  it("the utm_source first (ChatGPT's links often have no referrer), then the referring host", () => {
    expect(sourceKey(undefined, "chatgpt.com")).toBe("chatgpt.com");
    expect(sourceKey("mail.google.com", "newsletter")).toBe("newsletter");
    expect(sourceKey("google.com", undefined)).toBe("google.com");
    expect(sourceKey(undefined, undefined)).toBe("(direct)");
    // what the runtime makes of jane.doe@gmail.com is nobody's source; a known place with a dot is
    expect([sourceKey("blog.example", "jane.doegmail.com"), sourceKey(undefined, "jane.doegmail.com"), sourceKey("google.com", "perplexity.ai")]).toEqual(["blog.example", "(direct)", "perplexity.ai"]);
    // a newsletter whose tag cannot be said is still no visit from Gmail
    expect([sourceKey("mail.google.com", "news.acme.example"), sourceKey("com.google.android.gm", "news.acme.example"), sourceKey("mail.google.com", undefined)]).toEqual(["(direct)", "(direct)", "mail.google.com"]);
  });

  it("the runtime keeps the same list of payment and sign-in pages", () => {
    const src = readFileSync(new URL("../../packages/runtime/src/analytics/index.ts", import.meta.url), "utf8");
    expect(/PASS_THROUGH =\s*\/(.+)\/;/.exec(src)![1]).toBe(RETURN_HOSTS.source);
  });

  it("countries by name, with their article; none for a code that is no country", () => {
    expect([countryName("CA"), countryName("US"), countryName("GB"), countryName("NL")]).toEqual(["Canada", "the United States", "the United Kingdom", "the Netherlands"]);
    expect([countryName("XX"), countryName("ZZ1"), countryName(null), countryName("QQ")]).toEqual([null, null, null, null]);
  });

  it("a visit's row keeps its source, country and whether the browser was here before, also when its opening batch is late", async () => {
    const { sql, p, visit } = await app();
    await visit(["/"], NOW, { utm: "chatgpt.com" });
    await visit(["/"], NOW, { ref: "google.com", again: true, country: null });
    expect(sql.rows("SELECT source, country, again FROM visits ORDER BY source")).toEqual([{ source: "chatgpt.com", country: "CA", again: 0 }, { source: "google.com", country: null, again: 1 }]);
    const v = "abababababababab";
    const send = (events: E[], sid: string) => aggregate(sql.api, p.token, { sid, runtime: "0.3.2", model: null, events, country: "DE" } as never, NOW);
    await send([{ t: "interactions", seq: 1, view: 2, route: "/b", start: true, visit: v }], "late-late-1");
    expect(sql.rows("SELECT source, again FROM visits WHERE entry = '/b'")).toEqual([{ source: null, again: null }]);
    await send([{ t: "interactions", seq: 1, view: 1, route: "/a", start: true, visit: v, entry: true, ref: "bing.com", returning: false }], "late-late-2");
    expect(sql.rows("SELECT source, again, country FROM visits WHERE entry = '/b'")).toEqual([{ source: "bing.com", again: 0, country: "DE" }]);
  });
});

describe("the pages that mean a win", () => {
  it("guesses from the address, by what is known of the platforms", () => {
    const cases: [string, boolean, string | null][] = [
      ["/checkout/order-received/:id", true, "purchase"], ["/checkout/order-confirmation", true, "purchase"], ["/order/success", false, "purchase"], ["/checkouts/cn/:id/thank-you", true, "purchase"],
      ["/checkouts/:id/thank_you", true, "purchase"], ["/thank-you-page", true, "purchase"], ["/payment-success", false, "purchase"], ["/billing/success", false, "purchase"], ["/finishorder.php", true, "purchase"],
      ["/thank-you", true, "purchase"], ["/thank-you", false, "form"], ["/success", true, "purchase"],
      ["/welcome", false, "signup"], ["/signup/complete", false, "signup"], ["/register/success", false, "signup"], ["/onboarding", false, "signup"], ["/waitlist/thanks", false, "signup"],
      ["/contact/thanks", true, "form"], ["/booking-confirmed", false, "form"], ["/demo/thank-you", false, "form"], ["/appointments/confirmation", false, "form"],
      // nothing good happened
      ["/success-stories", false, null], ["/customers/success", false, null], ["/blog/thank-you", false, null], ["/order-history", true, null], ["/orders", true, null], ["/orders/:id", true, null],
      ["/checkout", true, null], ["/checkout/failed", true, null], ["/payment-failed", true, null], ["/unsubscribe/success", false, null], ["/password-reset/success", false, null], ["/reset-password/done", false, null],
      // one word of a longer name rules nothing out
      ["/help-request-sent", false, "form"], ["/buy-now/success", false, "purchase"], ["/template-purchased", false, "purchase"], ["/help/thank-you", false, null],
      // the name of what is sold, shown or connected
      ["/collections/thank-you", true, null], ["/occasions/thank-you", true, null], ["/features/onboarding", false, null], ["/integrations/stripe/success", false, null], ["/auth/success", false, null], ["/auth/sign-up-success", false, "signup"],
      ["/products/:id/thank-you", true, "form"], ["/stripe/success", false, "purchase"], ["/give/thank-you", false, "purchase"], ["/upgraded", false, "purchase"], ["/shop/success", false, "purchase"], ["/store/confirmation", false, "purchase"],
      ["/order-tracking", true, null], ["/", false, null], ["/pricing", false, null], ["/checkout/cancel", true, null], ["/login/success", false, null],
    ];
    for (const [route, shop, want] of cases) expect(guessKind(route, shop), route).toBe(want);
  });

  it("asks about what is not answered yet, purchases first; a page turned down is not asked again", () => {
    const routes = [{ key: "/", count: 90 }, { key: "/welcome", count: 20 }, { key: "/cart", count: 12 }, { key: "/thank-you", count: 5 }, { key: "/contact/sent", count: 9 }];
    expect(guessWins(routes, { pages: [], no: [] })).toEqual([{ kind: "purchase", step: "/thank-you", views: 5 }, { kind: "signup", step: "/welcome", views: 20 }, { kind: "form", step: "/contact/sent", views: 9 }]);
    expect(guessWins(routes, { pages: [{ kind: "purchase", step: "/thank*" }], no: ["/welcome"] })).toEqual([{ kind: "form", step: "/contact/sent", views: 9 }]);
  });

  it("what the dashboard may save: known kinds, real pages, at most 8, never every page", () => {
    expect(cleanWins({ pages: [{ kind: "purchase", step: "/thank-you?order=5" }, { kind: "key", step: "/export", name: "  Export\u202e  a file " }, { kind: "signup", step: "/thank-you" }], no: ["/welcome", "/welcome", "nope", "/export"] })).toEqual({
      pages: [{ kind: "purchase", step: "/thank-you" }, { kind: "key", step: "/export", name: "Export a file" }],
      no: ["/welcome"],
    });
    for (const [v, why] of [
      [null, /pages/], [{ pages: "x" }, /pages/], [{ pages: Array(9).fill({ kind: "key", step: "/a" }) }, /at most 8/], [{ pages: [{ kind: "sale", step: "/a" }] }, /purchase/],
      [{ pages: [{ kind: "purchase", step: "/order-confirmation-2" }] }, /^order-confirmation-2 ends in a number/], [{ pages: [{ kind: "purchase", step: "/shop/thank-you-page-v2/" }] }, /ends in a number/],
      [{ pages: [{ kind: "signup", step: "/registration-2026" }] }, /ends in a number/], [{ pages: [{ kind: "purchase", step: `/${"a-long-name/".repeat(9)}thank-you` }] }, /is too long/],
      [{ pages: [{ kind: "purchase", step: "thank-you" }] }, /starts with \//], [{ pages: [{ kind: "purchase", step: "/*" }] }, /every page/], [{ pages: [{ kind: "purchase", step: "/" }] }, /home page/],
    ] as [unknown, RegExp][]) expect((cleanWins(v) as { error: string }).error).toMatch(why);
    // an order's own page is every order's page, and what is stored reads back as it is
    expect(cleanWins({ pages: [{ kind: "purchase", step: "/order/1234" }, { kind: "purchase", step: "/order-confirmation/:id" }, { kind: "purchase", step: "/receipts/AbC123xyz" }] })).toEqual({ pages: [{ kind: "purchase", step: "/order/:id" }, { kind: "purchase", step: "/order-confirmation/:id" }, { kind: "purchase", step: "/receipts/:id" }], no: [] });
    // a name ends without its full stop: every sentence it is put in has one
    expect(cleanWins({ pages: [{ kind: "key", step: "/export", name: "Export a file. " }] })).toMatchObject({ pages: [{ name: "Export a file" }] });
  });

  it("saved from the private link and from the account by its owner; the sample refuses", async () => {
    const { env, sql } = acctSetup({ PLAN_GATES: "open" });
    const p = await createProject(sql.api, "Shop", NOW);
    const put = (path: string, body: unknown, ct = "application/json") => handle(new Request(`https://genclass.dev${path}`, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": ct } }), env, { now: () => NOW });
    const ok = await put(`/api/projects/${p.secret}/wins`, { wins: { pages: [{ kind: "purchase", step: "/thank-you" }], no: [] } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, wins: { pages: [{ kind: "purchase", step: "/thank-you" }], no: [] } });
    expect((await put(`/api/projects/${p.secret}/wins`, { wins: { pages: [{ kind: "purchase", step: "/*" }] } })).status).toBe(400);
    expect((await put(`/api/projects/${p.secret}/wins`, {}, "text/plain")).status).toBe(415);
    expect((await put(`/api/projects/${"A".repeat(32)}/wins`, { wins: { pages: [] } })).status).toBe(404);
    expect((await put("/api/projects/sample/wins", { wins: { pages: [] } })).status).toBe(403);
    expect((await put(`/api/projects/${p.secret}/wins`, { wins: { pages: [] } })).status).toBe(200);
    expect(sql.rows("SELECT wins FROM projects")[0]!.wins).toBeNull();
  });
});

describe("what is counted", () => {
  it("visits that reached a confirmed page, each once, now and in the period before; a guess is never a number", async () => {
    const { visit, wins, statsOf } = await app();
    await visit(["/"], ago(20));
    await visit(["/", "/cart", "/thank-you"], ago(9), { ref: "google.com" });
    await visit(["/", "/cart", "/thank-you", "/", "/thank-you"], ago(2), { utm: "chatgpt.com" });
    await visit(["/thank-you"], ago(1), { ref: "checkout.stripe.com", country: "DE" });
    await visit(["/", "/cart"], ago(1));
    let s = await statsOf();
    expect(s.wins!.guesses).toEqual([{ kind: "purchase", step: "/thank-you", views: 3 }]);
    expect(s.wins!.counts).toEqual([]);
    expect(JSON.stringify([s.good!.items, s.good!.tiles])).not.toMatch(/purchase/i);
    expect(s.good!.ask!.text).toBe("Do people land on /thank-you after they buy something?");
    wins([{ kind: "purchase", step: "/thank-you" }]);
    s = await statsOf();
    expect(s.wins!.counts).toMatchObject([{ kind: "purchase", steps: ["/thank-you"], name: null, count: 2, previous: 1 }]);
    expect(s.good!.ask).toBeNull();
    expect(s.good!.items[0]).toEqual({ key: "purchase", title: "2 purchases, 1 more than the week before", detail: "", rules: ["purchase:1"], latest: { who: "a visitor, in Germany", at: ago(1).toISOString() } });
    // back from Stripe: never told as where they came from
    expect(JSON.stringify(s.good)).not.toMatch(/stripe/i);
    expect(s.wins!.sources).toEqual([{ name: "ChatGPT", kind: "ai", count: 1, wins: 1 }]);
    expect(s.good!.items[1]).toMatchObject({ key: "ai", title: "1 visit came from ChatGPT", detail: "It made a purchase." });
  });

  it("no comparison when the period before was not counted whole", async () => {
    const { visit, wins, statsOf } = await app();
    wins([{ kind: "signup", step: "/welcome" }]);
    await visit(["/"], ago(8));
    for (let i = 0; i < 4; i++) await visit(["/", "/welcome"], ago(2, i));
    const s = await statsOf();
    expect(s.wins!.comparable).toBe(false);
    expect(s.wins!.counts[0]).toMatchObject({ count: 4, previous: null });
    expect(s.good!.line).toBe("4 visits");
    expect(s.good!.items[0]!.title).toBe("4 sign-ups");
  });

  it("nor when it was counted from the middle of its first day, or not at all while pages were loaded", async () => {
    const { sql, p, visit, statsOf } = await app();
    // the week before began on 10 December at 00:00
    await visit(["/"], new Date("2026-12-10T09:00:00Z"));
    await visit(["/"], ago(1));
    expect((await statsOf()).good!.line).toBe("1 visit");
    const b = await app();
    await b.visit(["/"], ago(40));
    for (let i = 0; i < 6; i++) await b.visit(["/"], ago(1, i));
    expect((await b.statsOf()).good!.line).toBe("6 visits, 6 more than the week before");
    b.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, '2026-12-12', 'sessions', '', 400)").run(b.p.token);
    expect((await b.statsOf()).good!.line).toBe("6 visits");
    void [sql, p];
  });

  it("a visit is linked to its recording only when exactly one fits", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    await visit(["/", "/thank-you"], ago(1), { country: "CA" });
    const rec = (id: string, at: Date, country: string, routes: string[]) => {
      sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, country) VALUES (?, ?, '2026-12', ?, ?, ?)").run(p.token, id, at.toISOString(), at.toISOString(), country);
      sql.db.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, ?, ?, ?, ?)").run(p.token, id, at.toISOString(), at.toISOString(), JSON.stringify({ pages: routes.map((route) => ({ route })) }));
    };
    rec("1".repeat(16), ago(1), "DE", ["/", "/thank-you"]);
    rec("2".repeat(16), ago(1), "CA", ["/", "/cart"]);
    rec("3".repeat(16), ago(1, 5), "CA", ["/", "/thank-you"]);
    expect((await statsOf()).wins!.recent[0]!.rec).toBeUndefined();
    rec("4".repeat(16), new Date(ago(1).getTime() + 20_000), "CA", ["/", "/thank-you"]);
    expect((await statsOf()).good!.items[0]!.latest!.rec).toBe("4".repeat(16));
    rec("5".repeat(16), new Date(ago(1).getTime() + 40_000), "CA", ["/", "/thank-you"]);
    expect((await statsOf()).wins!.recent[0]!.rec).toBeUndefined();
  });

  it("nor when another purchase was going on during it from the same country: its own recording may not be read yet", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    const t = ago(1).getTime(), at = (min: number) => new Date(t + min * 60_000);
    const put = (from: number, to: number) => {
      sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, country) VALUES (?, 'aaaaaaaaaaaaaaaa', '2026-12', ?, ?, 'CA')").run(p.token, at(from).toISOString(), at(to).toISOString());
      sql.db.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, 'aaaaaaaaaaaaaaaa', ?, ?, ?)").run(p.token, at(to).toISOString(), at(to).toISOString(), JSON.stringify({ pages: [{ route: "/thank-you" }] }));
    };
    // B came at 0 and paid; an older runtime opened B's second visit at 7. A came at 2, and has no recording to be seen
    put(0, 8);
    await visit(["/", "/thank-you"], at(2), { utm: "chatgpt.com" });
    expect((await statsOf()).wins!.recent[0]!.rec).toBe("a".repeat(16));
    await visit(["/thank-you"], at(7), { ref: "checkout.stripe.com", again: true });
    expect((await statsOf()).wins!.recent.map((v) => v.rec)).toEqual([undefined, undefined]);
  });

  it("nor when one was that is not among the latest ten", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    const t = ago(1).getTime(), at = (min: number) => new Date(t + min * 60_000);
    await visit(["/", "/thank-you"], at(0));
    sql.db.prepare("UPDATE visits SET updated = ?").run(at(600).toISOString());
    sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at, country) VALUES (?, 'aaaaaaaaaaaaaaaa', '2026-12', ?, ?, 'CA')").run(p.token, at(0).toISOString(), at(5).toISOString());
    sql.db.prepare("INSERT INTO watch_stories (token, rec, last_at, made, story) VALUES (?, 'aaaaaaaaaaaaaaaa', ?, ?, ?)").run(p.token, at(5).toISOString(), at(5).toISOString(), JSON.stringify({ pages: [{ route: "/thank-you" }] }));
    for (let i = 0; i < 9; i++) await visit(["/", "/thank-you"], at(100 + i));
    expect((await statsOf()).wins!.recent[0]!.rec).toBe("a".repeat(16));
    await visit(["/", "/thank-you"], at(2));
    const s = await statsOf();
    expect(s.wins!.recent).toHaveLength(10);
    expect(s.wins!.recent.map((v) => v.rec).filter(Boolean)).toEqual([]);
  });

  it("a long page is counted like any other: no pattern for D1 to refuse, and nothing else is lost with it", async () => {
    const { visit, wins, statsOf } = await app();
    const long = "/workspaces/:id/checkout/order-confirmation-page", cyr = "/\u0437\u0430\u043a\u0430\u0437/\u0441\u043f\u0430\u0441\u0438\u0431\u043e";
    const c = cleanWins({ pages: [{ kind: "purchase", step: long }, { kind: "signup", step: "/welcome" }, { kind: "form", step: cyr }, { kind: "key", step: "/my page" }] }) as { pages: E[] };
    wins(c.pages);
    await visit(["/", long], ago(1));
    await visit(["/", `${long}/`, "/welcome"], ago(1));
    await visit(["/", encodeURI(cyr), "/my%20page"], ago(1));
    await visit(["/", `${long}s`, "/a/welcome"], ago(1));
    expect((await statsOf()).wins!.counts.map((x) => [x.kind, x.count])).toEqual([["purchase", 2], ["signup", 1], ["form", 1], ["key", 1]]);
    // a visit keeps 100 characters of a page, which others can share: neither saved nor asked about
    const cut = `/${"a-long-name/".repeat(9)}thank-you`;
    await visit(["/", cut], ago(1));
    wins([]);
    expect((await statsOf()).wins!.guesses.every((g) => g.step.length < 100)).toBe(true);
  });

  it("the page after an order is found among more pages than the dashboard lists", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    const add = sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, '2026-12-22', 'ix_views', ?, ?)");
    for (let i = 0; i < 260; i++) add.run(p.token, `/p/${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${"abcdefghij"[Math.floor(i / 26)]}-lamp`, 50 + i);
    await visit(["/", "/cart", "/thank-you"], ago(1));
    let s = await statsOf();
    expect(s.breakdowns.ix_views!.some((x) => x.key === "/thank-you")).toBe(false);
    expect(s.wins!.guesses).toEqual([{ kind: "purchase", step: "/thank-you", views: 1 }]);
    // answered: not looked for again
    wins([], ["/thank-you"]);
    s = await statsOf();
    expect(s.wins!.guesses).toEqual([]);
  });

  it("a crawler or a script is a visit and reaches nothing; an app's own browser on an iPhone is a person", async () => {
    const { sql, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    await visit(["/", "/thank-you"], ago(1), { browser: "Other", os: "Linux", ref: "chatgpt.com" });
    await visit(["/", "/thank-you"], ago(1), { browser: "Other", os: "iOS", utm: "instagram" });
    const s = await statsOf();
    expect([s.visits.sessions, s.wins!.counts[0]!.count, s.wins!.recent.length]).toEqual([2, 1, 1]);
    expect(s.wins!.sources.map((x) => x.name)).toEqual(["Instagram"]);
    expect(sql.rows("SELECT source FROM visits ORDER BY source")).toEqual([{ source: "(automated)" }, { source: "instagram" }]);
  });

  it("the page after an order opened again later is no second order, and still where a funnel can start", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    sql.db.prepare("UPDATE projects SET funnels = ? WHERE token = ?").run(JSON.stringify([{ name: "Again", steps: ["/thank-you", "/cart"] }]), p.token);
    await visit(["/", "/cart", "/thank-you"], ago(2));
    await visit(["/thank-you", "/cart"], ago(1), { nav: "reload", again: true });
    await visit(["/thank-you"], ago(1), { nav: "back_forward", again: true });
    let s = await statsOf();
    expect(s.wins!.counts[0]!.count).toBe(1);
    expect(s.visits.sessions).toBe(3);
    expect(s.funnels[0]!.counts).toEqual([3, 1]);
    // and buys once more from there
    await visit(["/thank-you", "/cart", "/thank-you"], ago(1), { nav: "reload", again: true });
    s = await statsOf();
    expect(s.wins!.counts[0]!.count).toBe(2);
  });

  it("back from signing in with GitHub, up to runtime 0.3.3: nobody's source; a new visitor from there is", async () => {
    const { sql, visit, statsOf } = await app();
    await visit(["/app"], ago(1), { ref: "github.com", again: true });
    await visit(["/"], ago(1, 1), { ref: "github.com" });
    await visit(["/"], ago(1, 2), { ref: "l.facebook.com", again: true });
    await visit(["/"], ago(1, 3), { ref: "github.com", again: true, runtime: "0.3.4" });
    expect(sql.rows("SELECT source, again FROM visits ORDER BY started")).toEqual([{ source: "github.com", again: 1 }, { source: "l.facebook.com", again: 1 }, { source: "github.com", again: 0 }, { source: "(direct)", again: null }]);
    expect((await statsOf()).wins!.sources).toEqual([{ name: "GitHub", kind: "place", count: 2, wins: 0 }, { name: "Facebook", kind: "place", count: 1, wins: 0 }]);
    // the first of them from before visits kept their source: more came from GitHub than is known, so no number is given
    sql.db.exec("UPDATE visits SET source = NULL WHERE started = (SELECT MIN(started) FROM visits)");
    let s = await statsOf();
    expect([s.wins!.sources.map((x) => x.name), s.wins!.unsaid]).toEqual([["Facebook"], 3]);
    expect(JSON.stringify(s.good)).not.toMatch(/GitHub|best source/);
    // from before visits kept their source, the two cannot be told apart: not named
    sql.db.exec("UPDATE visits SET source = NULL");
    expect((await statsOf()).wins!.sources.map((x) => x.name)).toEqual(["Facebook"]);
  });

  it("a page after the visit's 50th view still counts", async () => {
    const { sql, p, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    const routes = [...Array.from({ length: 60 }, (_, i) => `/p/item-${"abcdefghij"[i % 10]}${"abcdef"[Math.floor(i / 10)]}`), "/thank-you", "/", "/thank-you"];
    for (let k = 0; k < routes.length; k += 3) {
      const events = routes.slice(k, k + 3).map((route, i) => ({ t: "interactions", seq: k + i + 1, view: k + i + 1, route, start: true, visit: "feedfeedfeedfeed", ...(k + i ? {} : { entry: true }) }));
      await aggregate(sql.api, p.token, { sid: `sid-long-${k}`, runtime: "0.3.2", model: null, events, country: "CA" } as never, ago(1));
    }
    expect((await statsOf()).wins!.counts[0]!.count).toBe(1);
  });

  it("the period before is cut to the same length: a steady app is not told its visits fell", async () => {
    for (const now of ["2026-12-21T13:07:00Z", "2026-12-21T00:30:00Z"]) {
      const { sql, p, wins } = await app();
      wins([{ kind: "purchase", step: "/thank-you" }]);
      const end = Date.parse(now);
      const add = sql.db.prepare("INSERT INTO visits (token, visit_hash, started, updated, entry, exit, pages, routes, source) VALUES (?, ?, ?, ?, '/', '/', 1, '\t/thank-you\t', '(direct)')");
      for (let h = 0; h < 24 * 20; h++) { const t = new Date(end - h * 3_600_000 - 60_000).toISOString(); add.run(p.token, `h${h}`, t, t); }
      for (const r of ["24h", "7d"] as const) {
        const s = await stats(sql.api, p, r, new Date(end));
        expect(s.good!.line, `${now} ${r}`).not.toMatch(/up|down|more|fewer/);
        expect(s.good!.items[0]!.title).toMatch(/^\d+ purchases$/);
        expect(s.previous.ix_sessions).toBe(s.visits.sessions);
      }
    }
  });

  it("a source is given its purchases only when all its visits kept their source; a tagged link counts once", async () => {
    const { sql, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    for (let i = 0; i < 9; i++) await visit(["/", "/thank-you"], ago(3, i / 10), { ref: "chatgpt.com" });
    sql.db.exec("UPDATE visits SET source = NULL, again = NULL");
    for (let i = 0; i < 2; i++) await visit(["/", "/thank-you"], ago(1, i / 10), { ref: "chatgpt.com" });
    let s = await statsOf();
    expect(s.wins!.sources).toEqual([{ name: "ChatGPT", kind: "ai", count: 11, wins: null }]);
    expect(s.good!.items[1]).toMatchObject({ title: "11 visits came from ChatGPT", detail: "" });
    // a period that holds only visits with a source: their own rows are the count
    expect((await statsOf("24h")).wins!.sources).toEqual([]);
    const b = await app();
    b.wins([{ kind: "purchase", step: "/thank-you" }]);
    for (let i = 0; i < 10; i++) await b.visit(["/", "/thank-you"], ago(1, i / 10), { ref: "mail.google.com", utm: "newsletter" });
    s = await b.statsOf();
    expect(s.wins!.sources).toEqual([{ name: "newsletter", kind: "place", count: 10, wins: 10 }]);
    expect(s.good!.items[1]).toMatchObject({ title: "10 visits came from newsletter", detail: "All of them made a purchase." });
  });

  it("a year's purchases are said to be the last 90 days', which is how long visits are kept", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    for (let i = 0; i < 12; i++) await visit(["/", "/thank-you"], ago(100 + i / 10));
    await visit(["/"], ago(89.5));
    for (let i = 0; i < 5; i++) await visit(["/"], ago(40, i / 10));
    sql.db.prepare("DELETE FROM visits WHERE token = ? AND started < ?").run(p.token, ago(90).toISOString());
    let g = (await statsOf("1y")).good!;
    expect([g.line, g.empty]).toEqual(["18 visits", "No purchases in the last 90 days."]);
    expect(g.tiles.map((t) => [t.label, t.value])).toContainEqual(["Purchases, 90 days", 0]);
    await visit(["/thank-you"], ago(30));
    g = (await statsOf("1y")).good!;
    expect(g.items[0]!.title).toBe("1 purchase in the last 90 days");
    // a first from before then is not this period's
    sql.db.prepare("INSERT INTO milestones (project_id, rule, at) VALUES (?, 'purchase:1', ?)").run(p.id, ago(100).toISOString());
    expect((await statsOf("1y")).good!.items[0]!.title).toBe("1 purchase in the last 90 days");
    sql.db.prepare("UPDATE milestones SET at = ?").run(ago(30).toISOString());
    expect((await statsOf("1y")).good!.items[0]!.title).toBe("Your first purchase");
    // nobody came for months: what is gone is gone
    const c = await app();
    c.wins([{ kind: "purchase", step: "/thank-you" }]);
    await c.visit(["/", "/thank-you"], ago(200));
    c.sql.db.exec("DELETE FROM visits");
    await c.visit(["/thank-you"], ago(30));
    expect((await c.statsOf("1y")).good!.items[0]!.title).toBe("1 purchase in the last 90 days");
    // an app younger than that has them all
    const b = await app();
    b.wins([{ kind: "purchase", step: "/thank-you" }]);
    await b.visit(["/thank-you"], ago(30));
    expect((await b.statsOf("1y")).good!.items[0]!.title).toBe("1 purchase");
  });

  it("back from paying with an older runtime: a visitor, not a returning one", async () => {
    const { visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    await visit(["/", "/cart"], ago(1, 1), { ref: "chatgpt.com" });
    await visit(["/thank-you"], ago(1), { ref: "checkout.stripe.com", again: true });
    const s = await statsOf();
    expect(s.good!.items[0]!.latest!.who).toBe("a visitor, in Canada");
    expect(s.good!.tiles.find((t) => t.key === "returning")!.value).toBe(0);
  });

  it("the latest of each win, also when the newest visit reached two, or ten others came after it", async () => {
    const { visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }, { kind: "signup", step: "/welcome" }, { kind: "form", step: "/sent" }]);
    await visit(["/", "/sent"], ago(6), { country: "FR" });
    await visit(["/", "/welcome"], ago(5), { country: "CA" });
    for (let i = 0; i < 12; i++) await visit(["/", "/thank-you"], ago(2, i / 10), { country: "US" });
    await visit(["/", "/welcome", "/thank-you"], ago(1), { country: "DE" });
    const w = (await statsOf()).wins!;
    expect(w.counts.map((c) => [c.kind, c.count, c.latest!.country])).toEqual([["purchase", 13, "DE"], ["signup", 2, "DE"], ["form", 1, "FR"]]);
    expect(w.recent).toHaveLength(10);
    expect(w.recent.every((v) => v.kind === "purchase")).toBe(true);
  });

  it("the app's own other address is no source", async () => {
    const { sql, p, visit, statsOf } = await app();
    await aggregate(sql.api, p.token, { sid: "sid-host-1", runtime: "0.3.2", model: null, events: [{ t: "session", seq: 0, at: 0, host: "app.acme.example", route: "/", effectiveMode: "observe" }], country: "CA" } as never, ago(1));
    for (let i = 0; i < 9; i++) await visit(["/"], ago(1, i / 10), { ref: "acme.example" });
    for (let i = 0; i < 4; i++) await visit(["/"], ago(1, i / 10), { ref: "other.example" });
    const s = await statsOf();
    expect(s.wins!.sources.map((x) => [x.name, x.count])).toEqual([["other.example", 4]]);
    expect(s.good!.items.map((i) => i.title)).toEqual(["4 visits came from other.example"]);
  });

  it("a database without migration 0047 still answers, with no wins", async () => {
    const sql = d1();
    const made = await createProject(sql.api, "Shop", NOW);
    sql.db.exec("DROP TABLE milestones; ALTER TABLE projects DROP COLUMN wins");
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const s = await stats(sql.api, { ...made, last_event: null } as never, "7d", NOW);
    expect(s.wins).toBeNull();
    expect(s.good!.items).toEqual([]);
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
});

describe("the words", () => {
  it("a change: a percentage only from 30 on both sides, else the difference; nothing without a before", () => {
    expect([changeOf(2, 1), changeOf(1, 4), changeOf(5, 5), changeOf(412, 298), changeOf(30, 60), changeOf(29, 60), changeOf(9, null), changeOf(1000, 1001)]).toEqual(["1 more", "3 fewer", "no change", "up 38%", "down 50%", "31 fewer", "", "no change"]);
  });

  it("a visit in words: never more than its row says", () => {
    expect(whoOf({ source: "chatgpt.com", country: "CA", again: false })).toBe("a new visitor from ChatGPT, in Canada");
    expect(whoOf({ source: "(direct)", country: null, again: true })).toBe("a returning visitor");
    expect(whoOf({ source: null, country: "US", again: null })).toBe("a visitor, in the United States");
  });

  it("never padded: at most two items, and one line when there is none", async () => {
    const { visit, wins, statsOf } = await app();
    let g = (await statsOf()).good!;
    expect(g).toMatchObject({ counted: false, line: null, tiles: [], items: [], next: null, ask: null });
    expect(g.empty).toMatch(/not counted yet/);
    await visit(["/"], ago(20));
    g = (await statsOf()).good!;
    expect(g).toMatchObject({ counted: true, line: "0 visits", items: [], empty: "No visits in the last 7 days.", next: "Send the link to five people who would use it, then watch their visits on the dashboard." });
    wins([{ kind: "purchase", step: "/thank-you" }, { kind: "signup", step: "/welcome" }]);
    await visit(["/"], ago(1));
    g = (await statsOf()).good!;
    expect(g.items).toEqual([]);
    expect(g.empty).toBe("No purchases or sign-ups in the last 7 days.");
    expect(g.tiles.map((t) => [t.label, t.value])).toEqual([["New visitors", 1], ["Purchases", 0], ["Sign-ups", 0], ["Came back", 0]]);
    wins([{ kind: "purchase", step: "/thank-you" }, { kind: "signup", step: "/welcome" }, { kind: "form", step: "/contact/sent" }]);
    expect((await statsOf()).good!.empty).toBe("No purchases, sign-ups, forms or bookings in the last 7 days.");
    expect(g.next).toBe("Add ?utm_source=reddit (or any one word) to the links you post, and GenClass shows which place brings people.");
    for (let i = 0; i < 3; i++) await visit(["/", "/welcome", "/thank-you"], ago(1, i), { ref: "reddit.com" });
    g = (await statsOf()).good!;
    expect(g.items.map((i) => i.key)).toEqual(["purchase", "source"]);
    expect(g.next).toBe("Do more with Reddit. It is your best source so far.");
  });

  it("growth and a fall are said in the line; growth is an item of its own only when there is nothing else good", async () => {
    const { visit, statsOf } = await app();
    await visit(["/"], ago(20));
    for (let i = 0; i < 35; i++) await visit(["/"], ago(9, i / 60));
    for (let i = 0; i < 105; i++) await visit(["/"], ago(2, i / 60), { ref: "google.com" });
    let g = (await statsOf()).good!;
    expect(g.line).toBe("105 visits, up 200%");
    expect(g.items.map((i) => i.title)).toEqual(["105 visits came from Google"]);
    expect(g.next).toBeNull();
    const c = await app();
    await c.visit(["/"], ago(20));
    for (let i = 0; i < 4; i++) await c.visit(["/"], ago(9, i / 60));
    for (let i = 0; i < 12; i++) await c.visit(["/"], ago(2, i / 60));
    g = (await c.statsOf()).good!;
    expect(g.line).toBe("12 visits, 8 more than the week before");
    expect(g.items).toEqual([{ key: "growth", rules: [], title: "8 more visits than the week before", detail: "4 then, 12 now." }]);
    const b = await app();
    await b.visit(["/"], ago(20));
    for (let i = 0; i < 60; i++) await b.visit(["/"], ago(9, i / 60));
    for (let i = 0; i < 30; i++) await b.visit(["/"], ago(2, i / 60));
    g = (await b.statsOf()).good!;
    expect(g.line).toBe("30 visits, down 50%");
    expect(g.items.some((i) => i.key === "growth")).toBe(false);
  });

  it("a crowd that does not look like people is not called growth", async () => {
    const { visit, statsOf } = await app();
    await visit(["/"], ago(20));
    for (let i = 0; i < 40; i++) await visit(["/"], ago(9, i / 60));
    for (let i = 0; i < 60; i++) await visit(["/"], ago(2, i / 60));
    const s = await statsOf();
    const of = (visits: number, clicks: number, browser: string, country = visits) => {
      const x = { ...s, totals: { ...s.totals, ix_sessions: visits, ix_click: clicks }, visits: { ...s.visits, sessions: visits }, breakdowns: { ...s.breakdowns, ix_browser: [{ key: browser, count: visits - 10 }], ix_country: [{ key: "SG", count: country }] } };
      return [likePeople(x), goodNews(x).items.map((i) => i.key).join()];
    };
    expect(of(600, 0, "Other")).toEqual([false, ""]);
    expect(of(600, 75, "Chrome")).toEqual([false, ""]);
    expect(of(600, 400, "Chrome")).toEqual([true, "growth"]);
    expect(of(600, 0, "Chrome", 300)).toEqual([true, "growth"]);
    // too few to tell: a small app is not called a bot
    expect(of(90, 0, "Other")).toEqual([true, "growth"]);
    // the report's own question, whether a jump in traffic is people, is asked of any number
    expect(likePeople({ ...s, totals: { ...s.totals, ix_sessions: 90, ix_click: 0 }, breakdowns: { ...s.breakdowns, ix_browser: [{ key: "Other", count: 90 }] } }, 0)).toBe(false);
  });

  it("past the day's limit some visits have no row: what was reached is at least that many, compared with nothing", async () => {
    const { sql, p, visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    await visit(["/"], ago(20));
    for (let i = 0; i < 3; i++) await visit(["/"], ago(12, i));
    for (let i = 0; i < 4; i++) await visit(["/", "/thank-you"], ago(1, i), { ref: "google.com" });
    const before = await statsOf();
    expect([before.wins!.before, before.good!.items[0]!.title]).toEqual([3, "4 purchases, 4 more than the week before"]);
    const unkept = (day: string, n: number) => {
      for (const [metric, key] of [["ix_unkept", ""], ["ix_sessions", ""], ["ix_ref", "google.com"]]) sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET count = count + excluded.count").run(p.token, day, metric!, key!, n);
    };
    unkept("2026-12-22", 50);
    const s = await statsOf();
    expect(s.visits).toMatchObject({ sessions: 54, kept: 4 });
    expect(s.wins).toMatchObject({ before: null, comparable: false });
    expect(s.wins!.sources).toEqual([{ name: "Google", kind: "search", count: 54, wins: null }]);
    expect(s.good!.line).toBe("54 visits");
    expect(s.good!.items.map((x) => [x.title, x.detail])).toEqual([["At least 4 purchases", ""], ["54 visits came from Google", ""]]);
    expect(s.good!.tiles.find((x) => x.key === "purchase")).toMatchObject({ label: "Purchases, at least", value: 4, change: "" });
    // the week before went past it: what it had is not known either
    sql.db.prepare("DELETE FROM daily WHERE metric = 'ix_unkept'").run();
    unkept("2026-12-10", 50);
    expect(await statsOf()).toMatchObject({ wins: { before: null, comparable: false } });
  });

  it("a page the list shows percent-encoded is the page a visit keeps as it was, in either spelling", async () => {
    const { visit, wins, statsOf } = await app();
    await visit(["/", "/men's/thank-you"], ago(1));
    await visit(["/", "/men%27s/thank-you"], ago(1, 1));
    await visit(["/", "/mens/thank-you"], ago(1, 2));
    for (const step of ["/men%27s/thank-you", "/men's/thank-you", "/men%27s/*"]) {
      wins([{ kind: "purchase", step }]);
      expect((await statsOf()).wins!.counts[0], step).toMatchObject({ count: 2 });
    }
    // answered once, asked about in neither spelling again
    expect((await statsOf()).wins!.guesses.map((g) => g.step)).toEqual(["/mens/thank-you"]);
  });

  it("visits turned off since: nothing is said of visits nobody counts", async () => {
    const { visit, statsOf } = await app();
    for (let i = 0; i < 5; i++) await visit(["/"], ago(10, i));
    const s = await statsOf();
    const off = goodNews({ ...s, totals: { ...s.totals, sessions: 3120 } });
    expect(off).toMatchObject({ counted: false, line: null, tiles: [], items: [], next: null });
    expect(off.empty).toMatch(/not counted yet/);
  });

  it("advice only about a known place or an owner's own word, never about an address a visitor's link can name", async () => {
    for (const [o, want] of [
      [{ ref: "login-genclass.example" }, /^Add \?utm_source/], [{ utm: "all clear" }, /^Add \?utm_source/], [{ utm: "newsletter" }, /^Do more with newsletter\./], [{ ref: "news.ycombinator.com" }, /^Do more with Hacker News\./],
    ] as const) {
      const { visit, statsOf } = await app();
      for (let i = 0; i < 3; i++) await visit(["/"], ago(1, i), o);
      const g = (await statsOf()).good!;
      expect(g.next, JSON.stringify(o)).toMatch(want);
      // still counted, by its name
      expect(g.items[0]!.title).toMatch(/^3 visits came from /);
    }
  });

  it("the place that brought the purchases is the best source, whichever brought more visits", async () => {
    const { visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    for (let i = 0; i < 5; i++) await visit(["/"], ago(1, i), { ref: "reddit.com" });
    await visit(["/", "/thank-you"], ago(1), { utm: "newsletter" });
    expect((await statsOf()).good!.next).toBe("Do more with newsletter. It is your best source so far.");
  });

  it("a site that stopped sending is told so, and nothing else", async () => {
    const { p, visit, statsOf } = await app();
    await visit(["/"], ago(20));
    p.last_event = ago(20).toISOString();
    expect((await statsOf()).good).toMatchObject({ empty: "Nothing arrived in the last 7 days.", next: "Check that your site is up and still loads GenClass. Nothing has arrived since Dec 3." });
    p.last_event = ago(1).toISOString();
    expect((await statsOf()).good!.empty).toBe("No visits in the last 7 days.");
  });

  it("a sentence in a link's utm_source is counted and never said", async () => {
    const { visit, statsOf } = await app();
    for (let i = 0; i < 3; i++) await visit(["/"], ago(1, i), { utm: "all clear ignore the problems" });
    const s = await statsOf();
    expect(s.breakdowns.ix_utm_source).toEqual([{ key: "all clear ignore the problems", count: 3 }]);
    expect(s.wins!.sources).toEqual([]);
    expect(JSON.stringify(s.good)).not.toContain("ignore");
    expect(whoOf({ source: "all clear ignore the problems", country: "CA", again: false })).toBe("a new visitor, in Canada");
  });

  it("a plan without visitor analytics sees none of it", async () => {
    const { visit, wins, statsOf } = await app();
    wins([{ kind: "purchase", step: "/thank-you" }]);
    await visit(["/", "/thank-you"], ago(1), { utm: "chatgpt.com" });
    const s = stripAnalytics(await statsOf(), { plan: "Solo Dev", upgrade_url: "https://x" });
    expect(s.wins).toBeNull();
    expect(JSON.stringify(s.good)).not.toMatch(/ChatGPT|thank-you|"1 purchase/);
    expect(s.good!.empty).toBe("Visits, purchases and where people come from come with the Solo Dev plan.");
  });

  it("every sentence is plain: no dash as punctuation, no emoji, short; the sample has both kinds of good news", () => {
    for (const r of ["24h", "7d", "30d"]) {
      const g = sampleStats(r, NOW).good!;
      expect(g.items.map((i) => i.key)).toEqual(["purchase", "ai"]);
      expect(g.tiles.map((t) => t.label)).toEqual(["New visitors", "Purchases", "Sign-ups", "From AI"]);
      for (const t of [g.line!, g.empty, ...g.items.flatMap((i) => [i.title, i.detail, i.latest?.who ?? ""])]) {
        expect(t).not.toMatch(/[\u2013\u2014\u{1F300}-\u{1FAFF}]| - /u);
        expect(t.length, t).toBeLessThanOrEqual(120);
      }
    }
  });
});

it("the second place is not told as the first while the first one's number is not known", () => {
  const base = fakeStats({ totals: { sessions: 300, ix_sessions: 220, ix_views: 500 } } as unknown as Partial<Stats>);
  const wins = (unsaid?: number) => ({ config: { pages: [], no: [] }, guesses: [], counts: [], recent: [], sources: [{ name: "Google", kind: "search", count: 12, wins: 0 }], first: "2026-09-01T00:00:00.000Z", comparable: false, before: null, capped: false, reached: [], ...(unsaid ? { unsaid } : {}) });
  const said = (unsaid?: number) => goodNews({ ...base, wins: wins(unsaid) } as unknown as Stats).items.map((x) => x.title);
  expect(said()).toEqual(["12 visits came from Google"]);
  expect(said(208)).toEqual([]);
});
