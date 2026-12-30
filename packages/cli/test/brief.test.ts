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

interface Click { l?: string; k?: string; g?: string; d?: boolean; r?: boolean; p?: number; at?: number }
/** A visit through `routes`, 10 s each: clicks are on its last page unless they say which. */
function visit(i: number, routes: string[], o: { clicks?: Click[]; problems?: Any[]; at?: number; lcp?: number; ttfb?: number; device?: string } = {}): Any {
  const at = o.at ?? NOW - DAY;
  const pages = routes.map((route, k) => ({ i: k, t: k * 10_000, ms: 10_000, route, load: k + 1, clicks: 0, rage: 0, dead: 0, errors: 0, findings: 0, lcp: o.lcp ?? 900, ...(o.ttfb ? { ttfb: o.ttfb } : {}) }));
  const clicks = (o.clicks ?? []).map((c, k) => {
    const p = c.p ?? routes.length - 1;
    return { t: p * 10_000 + (c.at ?? 1000 + k * 100), p, x: 1, y: 1, l: c.l ?? "", g: c.g ?? "button", k: c.k ?? "main > button", ...(c.d ? { d: 1 } : {}), ...(c.r ? { r: 1 } : {}) };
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

  it("one double submit, seen as a press by some and as a request by others, is one problem", () => {
    const press = 'Double submit: second press of button "Placing order"';
    const g = gather([
      ...many(3, (i) => visit(i, ["/checkout"], { problems: [finding("duplicate", "POST /api/orders again")] })),
      ...many(2, (i) => visit(i, ["/checkout"], { problems: [finding("duplicate", press)] }), 10),
      visit(20, ["/profile"], { problems: [finding("duplicate", press)] }),
    ], NOW);
    expect(g.items.map((x: Any) => [x.title, x.route, x.hit.size, x.times]).sort()).toEqual([["Double submits", "/profile", 1, 1], ["Double submits: POST /api/orders", "/checkout", 5, 5]]);
    for (const x of g.items as Any[]) expect(x.facts).toContain('the button said "Placing order" when it was pressed the second time');
  });

  it("people who fill in a page and are sent back from it, and never get on, are one", () => {
    const bar: Click = { l: "2 pieces View basket", g: "a", k: "body > a", at: 9900 };
    const go = (i: number, last: string[], click: Click): Any => {
      const v = visit(i, ["/basket", "/checkout", ...last], { clicks: [{ ...click, p: 1 }] });
      v.story.steps.push({ t: 11_000, k: "type", s: "Typed in “Email”" });
      v.story.steps.sort((a: Any, b: Any) => a.t - b.t);
      return v;
    };
    const stuck = many(5, (i) => go(i, i % 2 ? ["/basket"] : ["/basket", "/checkout"], bar));
    const bought = many(8, (i) => go(i, ["/order/1"], { l: "Place order", k: "form > button", at: 9900 }), 20);
    const items = (l: Any[]) => gather(l, NOW).items.filter((x: Any) => x.kind === "back").map((x: Any) => [x.title, x.tier, x.hit.size, x.open.size]);
    expect(items([...stuck, ...bought])).toEqual([['People fill in /checkout and end up back on /basket by pressing "… pieces View basket"', "stops", 5, 13]]);
    // everybody who went back came again and got on: a second look at the basket is no problem
    expect(items([...many(5, (i) => go(i, ["/basket", "/checkout", "/order/2"], bar)), ...bought])).toEqual([]);
    // they had pressed the button that gets the others on as well: going back is their choice
    const both = stuck.map((v: Any) => ({ ...v, story: { ...v.story, clicks: [{ ...bought[0].story.clicks[0], t: 15_000 }, ...v.story.clicks] } }));
    expect(items([...both, ...bought]).map((x: Any) => x.slice(1))).toEqual([["slows", 5, 13]]);
  });

  it("slow pages of one kind are one problem, which says when the wait is the server's", () => {
    const slow = (r: string, from: number) => many(6, (i) => visit(i, [r], { lcp: 5200, ttfb: 4900 }), from);
    const g = gather([...slow("/rooms/a", 0), ...slow("/rooms/b", 10), ...many(6, (i) => visit(i, ["/rooms/c"]), 20)], NOW);
    expect(g.items.map((x: Any) => [x.title, x.hit.size, x.pages])).toEqual([["2 pages under /rooms take up to 5.2 s to show their main content", 12, ["/rooms/a", "/rooms/b"]]]);
    expect(g.items[0]!.facts[1]).toContain("4.9 s of that is the wait for the server's first byte");
    // a slow picture is no slow server
    const own = gather(many(6, (i) => visit(i, ["/a"], { lcp: 5200, ttfb: 200 })), NOW).items[0] as Any;
    expect([own.title, own.facts]).toEqual(["/a takes 5.2 s to show its main content", ["the slowest quarter of 6 loads (LCP)"]]);
  });

  it("what a failing request answered, and that trying again never helped", () => {
    const pay = (i: number, bad: boolean) => visit(i, ["/checkout"], {
      at: NOW - DAY + i * 60_000,
      clicks: bad ? [{ l: "Book now", at: 1000 }, { l: "Book now", at: 5000 }] : [{ l: "Book now", at: 1000 }],
      problems: bad ? [{ ...finding("failing", "Failing endpoint: POST /api/book (#4) (HTTP 500)"), t: 5400 }] : [],
    });
    // two of the others came after the last of these: they say nothing about it
    const g = gather([...many(4, (i) => pay(i, true)), pay(9, true), ...many(4, (i) => pay(i, false), 5), ...many(2, (i) => pay(i, false), 20)], NOW);
    const x = g.items.find((y: Any) => y.kind === "failing") as Any;
    expect(x.facts).toEqual(["the answer: HTTP 500 (5 times)", "trying again did not help them, and 4 others pressed the same button without it in the same days: what they sent may differ"]);
    // the presses are part of it, no problem of their own
    expect(g.items.filter((y: Any) => y.kind === "again")).toEqual([]);
  });

  it("one thing that takes the taps on many pages is one problem, though no page has three of them", () => {
    const g = gather(many(6, (i) => visit(i, [`/rooms/${i}`], { clicks: [{ g: "div", l: "About this site", k: "div#notice", d: true, at: 1000 }, { g: "div", l: "About this site", k: "div#notice", d: true, at: 5000 }] })), NOW);
    expect(g.items.map((x: Any) => [x.kind, x.hit.size, x.pages.length])).toEqual([["covered", 6, 6]]);
  });

  it("a button that takes some on and leaves others where they are, for good", () => {
    const send = (i: number, on: boolean) => {
      const v = visit(i, on ? [`/bills/${i}/edit`, `/bills/${i}`] : [`/bills/${i}/edit`], { clicks: [{ l: "Send bill", p: 0, at: on ? 9990 : 5000 }] });
      return v;
    };
    const x = gather([...many(5, (i) => send(i, false)), ...many(6, (i) => send(i, true), 20)], NOW).items.find((y: Any) => y.kind === "nowhere") as Any;
    expect([x.title, x.tier, x.hit.size, x.open.size]).toEqual(['"Send bill" on /bills/…/edit leaves 5 people where they are and takes 6 to the next page', "stops", 5, 11]);
    // two pages with a button of the same name are two, and people who stop at step two of a form were not left there
    const save = (i: number, page: string, on: boolean) => visit(i, on ? [`/settings/${page}`, "/settings"] : [`/settings/${page}`], { clicks: [{ l: "Save", p: 0, at: on ? 9990 : 2000 }] });
    const step = (i: number, done: boolean) => visit(i, done ? ["/plan", "/done"] : ["/plan"], { clicks: (done ? [2000, 6000, 9990] : [2000, 6000]).map((at) => ({ l: "Continue", p: 0, at })) });
    for (const healthy of [[...many(6, (i) => save(i, "profile", true)), ...many(5, (i) => save(i, "billing", false), 20)], [...many(8, (i) => step(i, true)), ...many(5, (i) => step(i, false), 20)]]) expect(gather(healthy, NOW).items.filter((y: Any) => y.kind === "nowhere")).toEqual([]);
    // one page of four where it leads nowhere
    const hold = (i: number, room: string, on: boolean) => visit(i, on ? [`/stay/${room}`, "/held"] : [`/stay/${room}`], { clicks: [{ l: "Hold this room", p: 0, at: on ? 9990 : 2000 }] });
    expect(gather([...many(18, (i) => hold(i, "abc"[i % 3], true)), ...many(6, (i) => hold(i, "d", false), 30)], NOW).items.find((y: Any) => y.kind === "nowhere")?.hit.size).toBe(6);
    // a button that never leads to another page is none of these, and nor is one after which they go on by themselves
    expect(gather(many(8, (i) => send(i, false)), NOW).items.filter((y: Any) => y.kind === "nowhere")).toEqual([]);
    const own = (i: number) => visit(i, ["/p/a", "/basket"], { clicks: [{ l: "Add to basket", p: 0, at: 5000 }, { g: "a", l: "Basket", k: "header > a", p: 0, at: 9990 }] });
    expect(gather([...many(6, (i) => own(i)), ...many(4, (i) => visit(i, ["/p/a"], { clicks: [{ l: "Add to basket" }] }), 20)], NOW).items.filter((y: Any) => y.kind === "nowhere")).toEqual([]);
  });

  it("people who load a page again after a press that brought nothing; not two steps of one list, a form's answer or another order", () => {
    const again = (i: number, route: string, o: Any = {}) => visit(i, [route, route], { clicks: [{ l: o.label ?? "Continue", p: 0, at: o.at ?? 3000 }, ...(o.more ?? [])] });
    const found = (l: Any[]) => gather(l, NOW).items.filter((y: Any) => y.kind === "reopened").map((y: Any) => [y.title, y.hit.size]);
    expect(found(many(4, (i) => again(i, "/setup")))).toEqual([['After "Continue" on /setup nothing comes, and the page is loaded again', 4]]);
    expect(found(many(4, (i) => again(i, "/setup", { at: 8000 })))).toEqual([]);
    expect(found(many(4, (i) => again(i, "/orders/:id")))).toEqual([]);
    // reloaded after 8, 9.2 and 14 s: people, and no timer
    const spinner = (i: number) => {
      const v = visit(i, ["/report", "/report"]);
      v.story.pages[1].t = [8000, 9200, 14000][i];
      return v;
    };
    expect(found(many(3, spinner))).toEqual([["People open /report again while they are on it", 3]]);
    // one visitor's page loads itself every ten seconds, and others went sooner
    const board = (i: number, at: number[]) => { const v = visit(i, at.map(() => "/board")); v.story.pages.forEach((p: Any, k: number) => (p.t = at[k])); v.story.ms = 90_000; return v; };
    expect(found([board(1, [0, 10_000, 20_000]), board(2, [0, 10_400, 13_000]), board(3, [0, 17_000])])).toEqual([]);
    // a page that loads itself every ten seconds, and people who opened it twice and went on
    expect(found(many(4, (i) => visit(i, ["/board", "/board", "/board"])))).toEqual([]);
    expect(found(many(4, (i) => visit(i, ["/account", "/account", "/apps"])))).toEqual([]);
    expect(found(many(4, (i) => again(i, "/blog", { label: "Next", at: 1000, more: [{ l: "Next", p: 0, at: 9990 }] })))).toEqual([]);
  });

  it("a bar on every page that takes the taps meant for a form's button on phones; not a form people leave half way, or a search", () => {
    const form = (i: number, device: string, press: Click, to: string) => {
      const v = visit(i, [`/books/${i % 4}`, to], { device, clicks: [{ ...press, p: 0, at: 9990 }] });
      for (const f of ["amount", "email"]) v.story.steps.push({ t: 5000, k: "type", s: `Typed in “${f}”` });
      return v;
    };
    const tab: Click = { l: "Sell", g: "a", k: "body > nav > a:nth(3)" };
    const send: Click = { l: "Send offer" };
    const around = many(3, (i) => visit(i, ["/help", "/sell"], { device: "mobile", clicks: [{ ...tab, p: 0, at: 9990 }] }), 80);
    const found = (l: Any[]) => gather([...l, ...around], NOW).items.filter((y: Any) => y.kind === "astray") as Any[];
    const [x] = found([...many(6, (i) => form(i, "mobile", tab, "/sell")), ...many(4, (i) => form(i, "desktop", send, "/thanks"), 40)]);
    expect([x.title, x.tier, x.hit.size, x.others.words]).toEqual(['People fill in /books/… and land on another page by pressing "Sell", not "Send offer"', "stops", 6, "Send offer"]);
    // a form that answers on its own page: only when some came back to fill it in again
    const inside = "div#offer > form > div > button";
    const placed = (i: number, twice: boolean) => {
      const v = form(i, "mobile", tab, "/sell");
      v.story.clicks.unshift({ t: 4900, p: 0, x: 1, y: 1, l: "amount", g: "input", k: "div#offer > form > label > input" });
      if (!twice) return v;
      const { pages, clicks, steps } = v.story;
      pages.push(...pages.map((p: Any) => ({ ...p, i: p.i + 2, t: p.t + 20_000 })));
      clicks.push(...clicks.map((k: Any) => ({ ...k, p: k.p + 2, t: k.t + 20_000 })));
      steps.push(...steps.map((e: Any) => ({ ...e, t: e.t + 20_000 })));
      v.story.ms += 20_000;
      return v;
    };
    const desk = many(4, (i) => { const v = visit(i, ["/books/1"], { device: "desktop", clicks: [{ l: "amount", g: "input", k: "div#offer > form > label > input", at: 4900 }, { ...send, k: inside, at: 9000 }] }); for (const f of ["amount", "email"]) v.story.steps.push({ t: 5000, k: "type", s: `Typed in “${f}”` }); return v; }, 40);
    expect(found([...many(6, (i) => placed(i, false)), ...desk])).toEqual([]);
    expect(found([...many(6, (i) => placed(i, i < 3)), ...desk])[0]?.facts).toContain("3 of them came back and filled it in again");
    // and even so it is no proof: some forms are filled in again and again, and sent with the keyboard
    expect(found([...many(6, (i) => placed(i, i < 3)), ...desk])[0]).toMatchObject({ unsure: true, tier: "slows" });
    // three of twenty on phones left it
    expect(found([...many(3, (i) => form(i, "mobile", tab, "/sell")), ...many(17, (i) => form(i, "mobile", send, "/thanks"), 40)])).toEqual([]);
    // what they found is a link of that page only
    expect(found([...many(6, (i) => form(i, "mobile", { l: "Bread", g: "a", k: "main > ul > li > a" }, "/books/9")), ...many(4, (i) => form(i, "desktop", send, "/thanks"), 40)])).toEqual([]);
  });

  it("people who fill in a whole form, wait, and never press its button; not those who stop half way, or a search", () => {
    const fill = (i: number, o: { fields?: string[]; press?: boolean; stay?: number } = {}) => {
      const v = visit(i, o.press ? ["/checkout", "/thanks"] : ["/checkout"], { clicks: o.press ? [{ l: "Place order", p: 0, at: 9990 }] : [] });
      (o.fields ?? ["name", "street", "postcode"]).forEach((f, k) => v.story.steps.push({ t: (o.press ? 9000 : (o.stay ?? 2000)) - 300 + k * 100, k: "type", s: `Typed in “${f}”` }));
      return v;
    };
    const found = (l: Any[]) => gather(l, NOW).items.filter((y: Any) => y.kind === "unsent") as Any[];
    const sent = many(6, (i) => fill(i, { press: true }), 40);
    const list = [...many(4, (i) => fill(i)), ...sent];
    const [x] = found(list);
    expect([x.title, x.tier, x.hit.size, x.open.size, x.others]).toEqual(['People fill in all of /checkout and never press "Place order"', "stops", 4, 10, { words: "Place order", met: 0, of: 4, others: 6, all: 6 }]);
    // and it is one problem with "visits end there"
    expect(titles(list)).toEqual([x.title]);
    expect(found([...many(4, (i) => fill(i, { fields: ["name"] })), ...sent])).toEqual([]);
    expect(found([...many(4, (i) => fill(i, { stay: 9000 })), ...sent])).toEqual([]);
    // signed in with the Enter key, or paid in another site's frame: they came to the page the button leads to
    const other = (i: number) => {
      const v = fill(i);
      v.story.pages.push({ ...v.story.pages[0], i: 1, t: 9000, route: "/thanks" });
      return v;
    };
    expect(found([...many(4, other), ...sent])).toEqual([]);
    // pressed it, was refused, corrected a field and left: that is the button's own problem
    const refused = (i: number) => {
      const v = fill(i);
      v.story.clicks.push({ t: 1000, p: 0, x: 1, y: 1, l: "Place order", g: "button", k: "main > button" });
      return v;
    };
    expect(found([...many(4, refused), ...sent])).toEqual([]);
    // the same with <input type=submit>
    const asInput = (v: Any) => { for (const c of v.story.clicks) c.g = "input"; return v; };
    expect(found([...many(4, (i) => asInput(refused(i))), ...many(6, (i) => asInput(fill(i, { press: true })), 40)])).toEqual([]);
    // the page came back refused, its fields filled in, and they pressed without typing again
    const reloaded = (i: number) => {
      const v = fill(i);
      v.story.pages.push({ ...v.story.pages[0], i: 1, t: 6000 });
      v.story.clicks.push({ t: 8000, p: 1, x: 1, y: 1, l: "Place order", g: "button", k: "main > button" });
      return v;
    };
    expect(found([...many(4, reloaded), ...sent])).toEqual([]);
    // what the button says has to send something: signing out is another matter
    const words = (l: string) => sent.map((v: Any) => ({ ...v, story: { ...v.story, clicks: v.story.clicks.map((c: Any) => ({ ...c, l })) } }));
    expect(found([...many(4, (i) => fill(i)), ...words("Log out")])).toEqual([]);
    // on a page nobody pays on it is no more than slow, and comes after what surely stops people
    const at = (l: Any[], route: string) => l.map((v) => ({ ...v, story: { ...v.story, pages: v.story.pages.map((q: Any) => (q.route === "/checkout" ? { ...q, route } : q)) } }));
    const quote = [...at(many(8, (i) => fill(i)), "/quote"), ...at(sent, "/quote")];
    expect(found(quote)[0].tier).toBe("slows");
    const dead = many(5, (i) => visit(i, ["/menu"], { clicks: [{ l: "Reserve", d: true }] }), 80);
    expect(titles([...quote, ...dead])[0]).toContain('"Reserve"');
    // two steps that ask for other things are two forms
    const steps = (i: number, press: boolean) => {
      const v = visit(i, press ? ["/checkout/shipping", "/checkout/payment", "/thanks"] : ["/checkout/shipping", "/checkout/payment"], { clicks: [{ l: "Continue", p: 0, at: 9990 }, ...(press ? [{ l: "Pay now", p: 1, at: 3000 }] : [])] });
      for (const [t, f] of [[8000, "street"], [8500, "postcode"], [11_000, "card"], [11_500, "expiry"]] as [number, string][]) v.story.steps.push({ t, k: "type", s: `Typed in “${f}”` });
      return v;
    };
    expect(found([...many(5, (i) => steps(i, false)), ...many(8, (i) => steps(i, true), 40)]).map((y) => y.title)).toEqual(['People fill in all of /checkout/payment and never press "Pay now"']);
    // and two pages that ask for the same are two forms as well: signing in and registering
    const [login, register] = [at(sent, "/account/login"), at(many(4, (i) => fill(i)), "/account/register")];
    expect(found([...login, ...register])).toEqual([]);
    // pressed on another page of the kind, where the fields were filled in already
    const books = (n: number, route: (i: number) => string, press: boolean, from: number) => many(n, (i) => at([fill(i, { press })], route(i))[0], from);
    const later = books(4, (i) => `/books/${i % 4}`, false, 0).map((v: Any) => ({ ...v, story: { ...v.story, pages: [...v.story.pages, { ...v.story.pages[0], i: 1, t: 9000, route: "/books/90" }], clicks: [{ t: 9500, p: 1, x: 1, y: 1, l: "Place order", g: "button", k: "main > button" }] } }));
    expect(found([...later, ...books(6, (i) => `/books/${i % 4}`, true, 40)])).toEqual([]);
    // a button beside the form that leads nowhere is not the one that sends it
    const show = (i: number) => visit(i, ["/login"], { clicks: [{ l: "Show", at: 9000 }] });
    expect(found([...many(4, (i) => ({ ...fill(i) })), ...many(3, (i) => { const v = show(i); for (const f of ["name", "street", "postcode"]) v.story.steps.push({ t: 2000, k: "type", s: `Typed in “${f}”` }); return v; }, 60)])).toEqual([]);
    expect(found([...many(4, (i) => fill(i, { fields: ["search"] })), ...many(6, (i) => fill(i, { fields: ["search"], press: true }), 40)])).toEqual([]);
  });

  it("many addresses with a form each are read in a moment", () => {
    const v = (i: number) => { const x = visit(i, [`/shop/a/b/${i}/edit`]); x.story.steps.push({ t: 2000, k: "type", s: "Typed in “name”" }); return x; };
    const from = Date.now();
    gather(many(1000, v), NOW);
    expect(Date.now() - from < 5000).toBe(true);
  });

  it("a slow page whose losses may be chance stays below a dead order button", () => {
    const all = [...many(40, (i) => visit(i, i < 22 ? ["/"] : ["/", "/shop"], { lcp: 6000 })), ...many(3, (i) => visit(i, ["/", "/shop"]), 50), ...many(4, (i) => visit(i, ["/checkout"], { clicks: [{ l: "Place order", d: true }] }), 60)];
    expect(titles(all)[0]).toContain('"Place order"');
  });

  it("signing in, saving an entry, and messages sent one after the other are no faults", () => {
    expect(gather(many(12, (i) => visit(i, ["/", "/login", "/"], { typed: true, clicks: [{ l: "Log in", p: 1, at: 9990 }] })), NOW).items).toEqual([]);
    const chat = many(6, (i) => {
      const v = visit(i, ["/chat"], { clicks: [1000, 4000, 7000].map((at) => ({ l: "Send", at })) });
      for (const t of [500, 3000, 6000]) v.story.steps.push({ t, k: "type", s: "Typed in “message”" });
      return v;
    });
    expect(gather(chat, NOW).items).toEqual([]);
  });

  it("an error on every load does not swallow the payment that failed for a few", () => {
    const all = many(20, (i) => visit(i, ["/checkout"], { problems: [error("ReferenceError: gtag is not defined"), ...(i < 4 ? [{ ...finding("failing", "Failing endpoint: POST /api/pay (#4) (HTTP 500)"), t: 900 }] : [])] }));
    expect(gather(all, NOW).items.map((x: Any) => x.kind).sort()).toEqual(["failing", "js-error"]);
  });

  it("however often a page is slow, a button that stops people comes first; unless the slow one loses more of them", () => {
    const slow = many(60, (i) => visit(i, ["/", "/about"], { lcp: 5000 }), 100);
    const dead = many(4, (i) => visit(i, ["/checkout"], { clicks: [{ l: "Place order", d: true, at: 1000 }, { l: "Place order", d: true, at: 4000 }] }));
    expect(ranked(gather([...slow, ...dead], NOW).items)[0].title).toBe('"Place order" does nothing when clicked');
    // everybody leaves the slow pages, and nobody the others of their kind: ten people lost, and one annoyed elsewhere
    const lost = [...many(10, (i) => visit(i, [i % 2 ? "/rooms/a" : "/rooms/b"], { lcp: 5200, ttfb: 4900 }), 200), ...many(9, (i) => visit(i, ["/rooms/c", "/about"], { lcp: 700 }), 300)];
    const one = visit(400, ["/faq", "/about"], { problems: [error("TypeError: x is undefined")] });
    const [first] = ranked(gather([...lost, one], NOW).items) as Any[];
    expect([first.kind, first.out]).toMatchObject(["slow-page", { met: 10, others: 9, othersLeft: 0, beside: "the other pages under /rooms" }]);
  });

  it("an error whose hidden text has another length each time is one", () => {
    const g = gather(many(3, (i) => visit(i, ["/faq"], { problems: [error(`SyntaxError: Invalid regular expression: /${"•".repeat(4 + i)}/i: Unterminated group`)] })), NOW);
    expect(g.items).toHaveLength(1);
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

  it("a button that answers and gets nobody on is one; a plus, a second button after it and one press are not", () => {
    const twice = (l: string, more: Click = {}): Click[] => [{ l, at: 1000, ...more }, { l, at: 6000, ...more }];
    const stuck = (l: string, more: Click = {}) => gather([...many(5, (i) => visit(i, ["/cart", "/checkout"], { clicks: twice(l, more) })), ...many(4, (i) => visit(i, ["/cart", "/checkout", "/thanks"], { clicks: [{ l, p: 1 }] }), 20)], NOW).items.filter((x: Any) => x.kind === "again").map((x: Any) => [x.title, x.tier, x.hit.size, x.open.size, x.times]);
    expect(stuck("Place order")).toEqual([['"Place order" pressed again and again without getting on', "stops", 5, 9, 10]]);
    expect(stuck("+")).toEqual([]);
    // a tab and the button under it share their words: two elements
    expect(gather(many(5, (i) => visit(i, ["/signup"], { clicks: [{ l: "Create account", k: "nav > button", at: 1000 }, { l: "Create account", k: "form > button", at: 6000 }] })), NOW).items.filter((x: Any) => x.kind === "again")).toEqual([]);
    // pressed twice by a hand that slipped
    expect(gather(many(5, (i) => visit(i, ["/checkout"], { clicks: [{ l: "Pay now", at: 1000 }, { l: "Pay now", at: 1200 }] })), NOW).items.filter((x: Any) => x.kind === "again")).toEqual([]);
    // "Verify email" pressed after it: the first one did its work
    expect(gather(many(5, (i) => visit(i, ["/signup"], { clicks: [...twice("Create account"), { l: "Verify email", k: "form > button.v", at: 9000 }] })), NOW).items.filter((x: Any) => x.kind === "again")).toEqual([]);
  });

  it("a box tapped again and again by several people may lie over the control they mean", () => {
    const bar = (i: number, k = 2) => visit(i, ["/tour"], { device: "mobile", clicks: Array.from({ length: k }, (_, j) => ({ g: "div", k: "div#notice", l: "", d: true, at: 1000 + j * 2000 })) });
    expect(gather(many(4, (i) => bar(i)), NOW).items.map((x: Any) => [x.title, x.tier, x.hit.size])).toEqual([["div#notice is pressed again and again and does nothing", "slows", 4]]);
    // they had closed it before: it is still there, over what they mean
    const closed = many(4, (i) => { const v = bar(i); v.story.clicks.unshift({ t: 500, p: 0, x: 1, y: 1, w: 400, g: "button", l: "Got it", k: "div#notice > button" }); return v; });
    expect(gather(closed, NOW).items.map((x: Any) => x.tier)).toEqual(["stops"]);
    // a drawing is pressed for its own sake
    expect(gather(many(4, (i) => visit(i, ["/draw"], { clicks: [1000, 3000, 5000].map((at) => ({ g: "canvas", k: "main > canvas", l: "", d: true, at })) })), NOW).items).toEqual([]);
    // once each is a slip
    expect(gather(many(4, (i) => bar(i, 1)), NOW).items).toEqual([]);
    // and two people are no pattern
    expect(gather(many(2, (i) => bar(i)), NOW).items).toEqual([]);
  });

  it("a page where visits end goes into the problem that most of them had met there, with what it costs", () => {
    const list = [
      ...many(6, (i) => visit(i, ["/cart", "/checkout"], { problems: i < 4 ? [error("TypeError: total is undefined (app.js:3:1)")] : [] })),
      ...many(3, (i) => visit(i, ["/cart", "/checkout", "/thanks"]), 20),
    ];
    const g = gather(list, NOW);
    expect(g.items.map((x: Any) => x.kind)).toEqual(["js-error"]);
    expect(g.items[0]!.facts.join()).toContain("6 of 9 visits to /checkout end there, and 4 of those had met this");
  });

  it("the order inside what stops people: what loses them their order before what more people merely met", () => {
    const list = [
      // eight met an error on the blog and read on
      ...many(8, (i) => visit(i, ["/blog", "/about"], { clicks: [{ p: 0, l: "x" }], problems: [{ ...error("Error: widget"), p: 0, r: "/blog", t: 500 }] })),
      // four met one at checkout and left
      ...many(4, (i) => visit(i, ["/cart", "/checkout"], { problems: [error("Error: pay")] }), 20),
      ...many(6, (i) => visit(i, ["/cart", "/checkout", "/thanks"]), 40),
    ];
    expect(titles(list).slice(0, 2)).toEqual(["JavaScript error: Error: pay", "JavaScript error: Error: widget"]);
  });

  it("the dashboard adds what no visit can show, and not what the visits had already answered", () => {
    const g = gather([visit(1, ["/p"], { problems: [finding("slow", "GET /api/fast waiting 1.2 s")] })], NOW);
    const add = (key: string, check: boolean, route: string, count: number) => fromDashboard([{ key, check, count, where: [{ route, count }] }] as Any, g.items, g.shown).map((x: Any) => x.kind);
    expect(add("page-overflow-x", true, "/p", 1)).toEqual(["page-overflow-x"]);
    expect(add("slow", false, "/p", 28)).toEqual([]);
    expect(add("stuck", false, "/p", 5)).toEqual(["stuck"]);
    expect(add("stuck", false, "/p", 2)).toEqual([]);
    // a count with no visit and no request behind it is no place to start, and says so
    expect(fromDashboard([{ key: "failing", check: false, count: 9, where: [{ route: "/", count: 9 }] }] as Any, [])[0].facts.at(-1)).toContain("no recorded visit shows it");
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

  it("the button that was pressed just before is shown with what it runs", () => {
    const dir = tempDir();
    write(dir, { "src/pages/account.tsx": 'export default function Account() {\n  const track = async () => {\n    const order = await api("/api/track");\n    show(order.number);\n  };\n  return <button onClick={track}>Look it up</button>;\n}\n' });
    const list = many(3, (i) => visit(i, ["/account"], { clicks: [{ l: "Look it up" }], problems: [{ ...error("TypeError: Cannot read properties of null (reading 'number')"), t: 1400 }] }));
    const x = gather(list, NOW).items[0] as Any;
    x.after = { words: "Clicked “Look it up”", count: 3, of: 3, press: { label: "Look it up", key: "main > button" } };
    const c = codeFor(readCode(dir), x);
    expect(c.places.map((p: Any) => [p.by, p.line])).toEqual([["pressed", 6], ["may throw", 4]]);
    expect(c.runs).toMatchObject({ handler: { file: "src/pages/account.tsx", line: 2 }, asks: [{ method: "GET", path: "/api/track" }] });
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
    expect(text).toContain("Nothing in them shows a fault.");
    expect(tooWide(text, 200)).toEqual([]);
  });
});
