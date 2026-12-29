// Shared clips (src/share.ts, src/share-clip.ts, src/share-store.ts, src/share-ui.ts; docs/runtime/LIVE-WATCH.md
// section 15): what a clip leaves out, who can make a link, what its page says, "before" and "after" from real visits
// only, and that a link goes with its recording, its app and its days.
import { gunzipSync, gzipSync } from "node:zlib";
import { build } from "esbuild";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { checkConfig, sealConfig } from "../src/forward.js";
import { resetOwnerCache } from "../src/paid.js";
import { ClipBuilder, clipCss, clipWindow, dotted, NO_IMAGE, type ClipOptions } from "../src/share-clip.js";
import { beforesOf, momentText, saysOf } from "../src/share.js";
import { shareSweep } from "../src/share-store.js";
import { SHARE_JS, sharePage } from "../src/share-ui.js";
import { visitOf } from "../src/team-routes.js";
import { resetWatchCaches, RECORDING_DAYS } from "../src/watch.js";
import { storySweep } from "../src/watch-heat.js";
import { WATCH_JS, watchSections } from "../src/watch-ui.js";
import { advance, call, createApp, now, ORIGIN, resetClock, setPlan, setup, signedIn } from "./account-helpers.js";

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetWatchCaches();
});

const REC = (i: number) => `c${String(i).padStart(15, "0")}`;
const DAY = 86_400_000;

/** An account page with everything on it a stranger must not see. */
const page = (route = "/orders", o: { t?: number; again?: 1 } = {}): unknown[] => [
  "S",
  o.t ?? 0,
  { w: 1280, h: 800, url: `https://shop.example${route}?token=SECRETQUERY`, route, dev: "desktop", load: 1, g: 1, ...(o.again ? { again: 1 } : {}) },
  [
    [1, 0, 1, "html", { lang: "en", "data-user": "u_ada" }],
    [2, 1, 1, "head", {}],
    [3, 2, 1, "title", {}],
    [4, 3, 3, "Ada Lovelace's orders"],
    [5, 2, 1, "meta", { name: "author", content: "Ada Lovelace" }],
    [6, 2, 1, "link", { rel: "stylesheet", href: "/a.css", ":css": "#total{color:red}.hero{background:url(/hero.png)}.new::before{content:'Hello Ada'}", ":csskey": "k1", ":cssbase": "https://shop.example/a.css" }],
    [10, 1, 1, "body", { class: "orders", onclick: "steal()" }],
    [11, 10, 1, "h1", { id: "total", "aria-label": "Orders of Ada Lovelace", title: "Ada" }],
    [12, 11, 3, "Ada Lovelace, 12 Elm Street"],
    [13, 10, 1, "button", { class: "buy" }],
    [14, 13, 3, "Place order"],
    [15, 10, 1, "a", { href: "https://shop.example/u/ada", class: "me" }],
    [16, 15, 3, "My profile"],
    [17, 10, 1, "img", { src: "https://shop.example/ada.jpg", alt: "Ada Lovelace", srcset: "/ada2.jpg 2x" }],
    [18, 10, 1, "input", { type: "text", name: "street", placeholder: "Street", ":value": "12 Elm Street" }],
    [19, 10, 1, "script", {}],
    [20, 19, 3, "window.user='ada'"],
    [21, 10, 1, "ul", {}],
  ],
  [0, 0],
];
const SECRETS = /Ada|Lovelace|Elm|SECRETQUERY|shop\.example|steal|u_ada|My profile|window\.user|Street/;

function clipOf(events: unknown[][], from: number, to: number, o: Partial<ClipOptions> = {}) {
  const b = new ClipBuilder(from, to, { words: "buttons", images: false, ...o });
  b.add(events);
  return b.clip();
}

describe("a clip holds only what its owner chose to show (src/share-clip.ts)", () => {
  const visit = [
    page(),
    ["M", 1000, [["+", 21, null, [[30, 21, 1, "li", { class: "row", "data-id": "ada-1" }], [31, 30, 3, "Order for Ada"]]], ["t", 12, "Ada Lovelace, gold member"]]],
    ["P", 1500, 40, 50],
    ["I", 2000, 18, "13 Elm Street"],
    ["C", 5000, 60, 70, 13, 0.5, 0.5],
    ["F", 6000, "finding", { d: "duplicate", s: "Ada pressed twice" }],
    ["G", 6010, { a: "coalesce", d: "duplicate" }],
    ["U", 7000, "/orders/ada"],
    ["C", 20_000, 1, 1, 13, 0, 0],
  ] as unknown[][];

  it("by default: buttons keep their words, everything else is dots, and nothing says whose page it is", () => {
    const c = clipOf(visit, 4000, 9000)!;
    const text = JSON.stringify(c);
    expect(text).not.toMatch(SECRETS);
    expect(text).toContain("Place order");
    expect(text).toContain(dotted("Order for Ada"));
    expect(text).toContain(NO_IMAGE);
    // the page as it was at the clip's first moment, not as it loaded, and the pointer where it was
    expect(c.ev[0]![0]).toBe("S");
    expect(text).toContain(dotted("Ada Lovelace, gold member"));
    expect(c.ev[1]).toEqual(["P", 0, 40, 50]);
    // times count from the clip's start, and nothing after its end is in it
    expect(c.ev.find((e) => e[0] === "C")).toEqual(["C", 1000, 60, 70]);
    expect(c.moments).toEqual([{ t: 2000, k: "finding", d: "duplicate" }, { t: 2010, k: "fix", a: "coalesce", d: "duplicate" }]);
    expect(c.ms).toBeLessThanOrEqual(5000);
    expect(c.ev.some((e) => (e[1] as number) > 5000)).toBe(false);
  });
  it("hidden: the buttons are dots too. shown: the page's words, still no address, title, label or typed text", () => {
    expect(JSON.stringify(clipOf(visit, 4000, 9000, { words: "none" }))).not.toMatch(/Place order/);
    const all = JSON.stringify(clipOf(visit, 4000, 9000, { words: "all" }));
    expect(all).toContain("Ada Lovelace, gold member");
    for (const s of ["SECRETQUERY", "shop.example", "Orders of Ada", "steal", "u_ada", "window.user", "'s orders", "ada-1"]) expect(all, s).not.toContain(s);
  });
  it("what is in a field or an editor is dots, whatever the owner chose and even where the app unmasked it", () => {
    const form = page();
    (form[3] as unknown[][]).push([40, 10, 1, "textarea", { "data-genclass-unmask": "", ":value": "Leave it at the back door" }], [41, 40, 3, "Leave it at the back door"], [42, 10, 1, "input", { type: "text", value: "Prefilled Pat" }], [43, 10, 1, "div", { contenteditable: "true", "data-genclass-unmask": "" }], [44, 43, 1, "b", {}], [45, 44, 3, "Dear Grace"], [46, 10, 1, "div", { role: "textbox" }], [47, 46, 3, "Dear role"], [48, 10, 1, "div", { class: "x CodeMirror" }], [49, 48, 3, "Dear code"], [50, 10, 1, "div", { contenteditable: "false" }], [51, 50, 3, "Printed by the app"]);
    const typed = [form, ["I", 2000, 18, "13 Elm Street"], ["I", 5000, 18, "14 Oak Avenue"], ["I", 5100, 40, "Ring twice"], ["M", 5200, [["t", 45, "Dear Grace Hopper"]]], ["C", 8000, 1, 1, 13, 0, 0]] as unknown[][];
    for (const words of ["none", "buttons", "all"] as const) {
      const clip = JSON.stringify(clipOf(typed, 4000, 9000, { words, images: true }));
      expect(clip).toContain('"I"');
      for (const s of ["13 Elm", "14 Oak", "back door", "Ring twice", "Prefilled", "Dear", "Grace"]) expect(clip, `${words}: ${s}`).not.toContain(s);
      expect(clip.includes("Printed by the app")).toBe(words === "all");
    }
  });

  it("with images, their addresses are absolute; a link still leads nowhere", () => {
    const c = JSON.stringify(clipOf(visit, 4000, 9000, { images: true }));
    expect(c).toContain("https://shop.example/ada.jpg");
    expect(c).toContain("https://shop.example/hero.png");
    expect(c).not.toContain("/u/ada");
  });
  it("styles: no address and no words of a style's own unless asked for, and an icon's character stays", () => {
    const o: ClipOptions = { words: "buttons", images: false };
    const css = clipCss(`@import url("x.css");a{background:url(/u.png)}b{background:image-set("/v.png" 1x)}c::before{content:"Ada"}d::before{content:"\\e900"}`, "https://shop.example/a.css", o);
    expect(css).not.toMatch(/u\.png|x\.css|Ada|(?<!none-)(?:-webkit-)?image-set/);
    expect(css).toContain('"\\e900"');
  });
  it("a fresh copy of the same page is not shown again; a new page is", () => {
    const starts = (list: unknown[][]) => clipOf(list, 0, 9000)!.ev.filter((e) => e[0] === "S").length;
    expect(starts([page(), page("/orders", { t: 3000, again: 1 })])).toBe(1);
    expect(starts([page(), page("/done", { t: 3000 })])).toBe(2);
  });
  it("is the same clip every time, and none where nothing was recorded", () => {
    expect(clipOf(visit, 4000, 9000)).toEqual(clipOf(visit, 4000, 9000));
    expect(clipOf([["P", 10, 1, 1]], 0, 5000)).toBeNull();
  });
  it("the piece around a moment: inside the visit, a minute at most", () => {
    const w = clipWindow(10_000, 60_000);
    expect(w.from).toBeLessThan(10_000);
    expect(w.to).toBeGreaterThan(10_000);
    const long = clipWindow(10_000, 600_000, 0, 600_000);
    expect(long.to - long.from).toBeLessThanOrEqual(60_000);
    expect(clipWindow(500, 1000).from).toBe(0);
  });
});

describe("what a clip's page says (src/share.ts)", () => {
  it("a fix right after its own problem is one line; an unknown action is said plainly; nothing is guessed", () => {
    expect(saysOf([{ t: 1000, k: "finding", d: "stale" }, { t: 1010, k: "fix", d: "stale", a: "discard" }])).toEqual([
      { t: 1010, k: "fix", s: "An old answer arrived after a newer one. GenClass dropped it before it reached the page." },
    ]);
    expect(momentText({ t: 0, k: "fix", a: "constructor" })).toBe("GenClass fixed it.");
    expect(momentText({ t: 0, k: "finding", d: "toString" })).toBe("Bug.");
  });
  it("a \"before\" is another visit with the same problem on the same page that was not fixed", () => {
    const s = (fixes: unknown[], d = "stale", r = "/orders", over: object = { marks: 1 }) => ({ problems: [{ t: 5000, k: "finding", r, d, s: "" }], fixes, ...over }) as never;
    const list = [
      { rec: REC(1), s: s([]) },
      { rec: REC(2), s: s([{ t: 5010, r: "/orders", d: "stale", a: "discard" }]) },
      { rec: REC(3), s: s([], "duplicate") },
      { rec: REC(4), s: s([], "stale", "/cart") },
      // fixed later in the same visit; a runtime that would not have said; a visit read in part
      { rec: REC(6), s: s([{ t: 90_000, r: "/cart", d: "stale", a: "discard" }]) },
      { rec: REC(7), s: s([], "stale", "/orders", {}) },
      { rec: REC(8), s: s([], "stale", "/orders", { marks: 1, cut: 1 }) },
      { rec: REC(5), s: s([]) },
    ];
    expect(beforesOf(list, REC(1), "stale", "/orders")).toEqual([{ rec: REC(5), at: 5000 }]);
  });
});

async function send(env: Env, token: string, rec: string, events: unknown[][], ms = 9000, cf?: Record<string, string>) {
  const q = new URLSearchParams({ t: token, r: rec, s: "0", z: "1", d: String(ms), n: "1", c: "0", g: "0", dev: "desktop", w: "1280", h: "800", u: "/orders" });
  const req = new Request(`${ORIGIN}/api/v1/watch?${q}`, { method: "POST", body: gzipSync(JSON.stringify(events)), headers: { "content-type": "text/plain" } });
  if (cf) Object.defineProperty(req, "cf", { value: cf });
  const r = await handle(req, env, { now });
  if (!cf) expect(r.status).toBe(202);
  return r;
}
/** A visit in which the answer came late, and (fix) GenClass dropped it. */
const late = (fix: boolean): unknown[][] => [page(), ["C", 4000, 60, 70, 13, 0.5, 0.5], ["F", 5000, "finding", { d: "stale", s: "Ada saw an old answer" }], ...(fix ? [["G", 5010, { a: "discard", d: "stale" }]] : []), ["P", 9000, 5, 5]];

async function shop(over: Partial<Env> = {}) {
  const t = setup(over);
  const { cookie, account } = await signedIn(t.env);
  const app = await createApp(t.env, cookie, "Ada's Shop");
  setPlan(t.sql, account.id, "free", { comp_until: "2027-06-01T00:00:00.000Z", comp_plan: "team" });
  resetOwnerCache();
  const api = `/api/account/projects/${app.id}/shares`;
  const make = async (body: Record<string, unknown>, sub = "", c: string | undefined = cookie) => call(t.env, "POST", api + sub, { body, cookie: c });
  return { ...t, cookie, account, app, api, make };
}
const files = (r2: { objects: Map<string, Uint8Array> }) => [...r2.objects.keys()].filter((k) => k.startsWith("share/")).sort();
const j = async (r: Response): Promise<any> => r.json();

describe("share links (src/share.ts)", () => {
  it("a preview keeps nothing; the link shows the clip to anyone, without the app's name, page or counts, and counts opens", async () => {
    const t = await shop();
    await send(t.env, t.app.token, REC(1), late(true));
    const seen = await t.make({ rec: REC(1), at: 5010 }, "/preview");
    expect(seen.status).toBe(200);
    const p = await j(seen);
    expect(p.page).toMatchObject({ fix: true });
    expect(files(t.r2)).toEqual([]);
    expect(t.sql.rows("SELECT * FROM shares")).toEqual([]);

    const made = await t.make({ rec: REC(1), at: 5010, title: "Fixed <live>" });
    expect(made.status).toBe(201);
    const s = await j(made);
    expect(s.url).toMatch(/^https:\/\/genclass\.dev\/s\/[A-Za-z0-9]{22}$/);
    expect(new URL(s.post_url).searchParams.get("url")).toBe(s.url);
    expect(s).toMatchObject({ issue_url: null, send: [] });

    // no cookie, no Origin: anyone
    const path = new URL(s.url).pathname;
    const html = await call(t.env, "GET", path, { origin: null });
    expect(html.status).toBe(200);
    expect(html.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    expect(html.headers.getSetCookie()).toEqual([]);
    const text = await html.text();
    expect(text).toContain("Fixed &#60;live&#62;");
    expect(text).toContain("Fixed live by GenClass");
    expect(text).toContain("https://genclass.dev/?src=share");
    expect(text).toContain('content="noindex, nofollow"');
    for (const secret of ["Ada", "/orders", "shop.example", t.app.token, t.app.id, REC(1), "recorded visits"]) expect(text, secret).not.toContain(secret);

    const clip = await call(t.env, "GET", `${path}/clip.json`, { origin: null });
    expect(clip.status).toBe(200);
    expect(clip.headers.get("cache-control")).toBe("no-store");
    const body = gunzipSync(Buffer.from(await clip.arrayBuffer())).toString();
    // what the owner saw is what is shown
    expect(JSON.parse(body)).toEqual(p.clip);
    expect(body).not.toMatch(SECRETS);
    expect((await call(t.env, "GET", `${path}/before.json`, { origin: null })).status).toBe(404);
    expect((await j(await call(t.env, "GET", t.api, { cookie: t.cookie }))).shares).toMatchObject([{ id: s.id, views: 1, title: "Fixed <live>" }]);
  });

  it("only the app's owner: not signed in, someone else, another site and a team member get nothing", async () => {
    const t = await shop();
    await send(t.env, t.app.token, REC(1), late(true));
    const ask = { rec: REC(1), at: 5010 };
    expect((await call(t.env, "POST", t.api, { body: ask })).status).toBe(401);
    expect((await call(t.env, "POST", t.api, { body: ask, cookie: t.cookie, origin: "https://evil.example" })).status).toBe(403);
    const bob = await signedIn(t.env, "bob@example.com");
    for (const sub of ["", "/preview"]) expect((await t.make(ask, sub, bob.cookie)).status).toBe(404);
    const invite = await j(await call(t.env, "POST", "/api/team/invites", { body: {}, cookie: t.cookie }));
    const code = String(invite.url).split("/").pop()!;
    expect((await call(t.env, "POST", "/api/team/join", { body: { code }, cookie: bob.cookie })).status).toBe(200);
    expect((await call(t.env, "GET", `/account/apps/${t.app.id}`, { cookie: bob.cookie })).status).toBe(200);
    for (const sub of ["", "/preview"]) expect((await t.make(ask, sub, bob.cookie)).status).toBe(404);
    expect((await call(t.env, "GET", t.api, { cookie: bob.cookie })).status).toBe(404);
    expect(t.sql.rows("SELECT * FROM shares")).toEqual([]);
  });

  it("a recording of another app, a made-up one and nonsense are refused in a sentence", async () => {
    const t = await shop();
    const other = await createApp(t.env, t.cookie, "Other");
    await send(t.env, other.token, REC(7), late(true));
    expect((await t.make({ rec: REC(7), at: 5010 })).status).toBe(409);
    expect((await t.make({ rec: REC(8), at: 5010 })).status).toBe(409);
    for (const bad of [{}, { rec: "../x", at: 1 }, { rec: REC(1), at: -1 }, { rec: REC(1), at: 1, words: "some" }]) expect((await t.make(bad)).status).toBe(400);
  });

  it("nothing is public before the owner makes the link, and nothing after it is turned off", async () => {
    const t = await shop();
    await send(t.env, t.app.token, REC(1), late(false));
    advance(1000);
    await send(t.env, t.app.token, REC(2), late(true));
    advance(3_600_000);
    await storySweep(t.env.DB!, t.env.BUCKET, now());
    const paths = (id: string) => [`/s/${id}`, `/s/${id}/clip.json`, `/s/${id}/before.json`];
    const open = async (id: string) => Promise.all(paths(id).map(async (p) => (await call(t.env, "GET", p, { origin: null })).status));
    const ask = { rec: REC(2), at: 5010, before: true };
    expect((await t.make(ask, "/preview")).status).toBe(200);
    expect(files(t.r2)).toEqual([]);
    expect(await open(REC(2))).toEqual([404, 404, 404]);
    // the recording itself never opens for a stranger, before or after
    const private_ = `/api/account/projects/${t.app.id}/watch/${REC(2)}`;
    expect((await call(t.env, "GET", private_, { origin: null })).status).toBe(401);
    const s = await j(await t.make(ask));
    expect(await open(s.id)).toEqual([200, 200, 200]);
    expect((await call(t.env, "GET", private_, { origin: null })).status).toBe(401);
    // only its owner turns it off
    const bob = await signedIn(t.env, "bob@example.com");
    expect((await call(t.env, "DELETE", `${t.api}/${s.id}`, { origin: null })).status).toBeGreaterThanOrEqual(401);
    expect((await call(t.env, "DELETE", `${t.api}/${s.id}`, { cookie: bob.cookie })).status).toBe(404);
    expect(await open(s.id)).toEqual([200, 200, 200]);
    expect((await call(t.env, "DELETE", `${t.api}/${s.id}`, { cookie: t.cookie })).status).toBe(204);
    expect(await open(s.id)).toEqual([404, 404, 404]);
    expect(files(t.r2)).toEqual([]);
  });

  it("a visit from a place GenClass never records cannot be shared, nor be the \"before\" of another", async () => {
    const t = await shop();
    const places = [{ country: "DE" }, { country: "GB" }, { country: "CH" }, { country: "CA", regionCode: "QC" }, { country: "T1" }];
    for (const [i, cf] of places.entries()) {
      expect(await j(await send(t.env, t.app.token, REC(i + 1), late(true), 9000, cf as never))).toMatchObject({ rec: false, reason: "region" });
      for (const sub of ["", "/preview"]) expect((await t.make({ rec: REC(i + 1), at: 5010 }, sub)).status).toBe(409);
    }
    expect(t.sql.rows("SELECT * FROM watch_recordings")).toEqual([]);
    // one kept from before that rule: France, not fixed; then a Canadian visit that was fixed
    await send(t.env, t.app.token, REC(7), late(false), 9000, { country: "CA", regionCode: "ON" });
    t.sql.db.prepare("UPDATE watch_recordings SET country = 'FR'").run();
    advance(1000);
    await send(t.env, t.app.token, REC(8), late(true), 9000, { country: "CA", regionCode: "ON" });
    advance(3_600_000);
    await storySweep(t.env.DB!, t.env.BUCKET, now());
    for (const sub of ["", "/preview"]) expect((await t.make({ rec: REC(7), at: 5010 }, sub)).status).toBe(409);
    const s = await j(await t.make({ rec: REC(8), at: 5010, before: true, before_rec: REC(7) }));
    expect(files(t.r2)).toEqual([`share/${s.id}/clip.json.gz`]);
    expect((await call(t.env, "GET", `/s/${s.id}/before.json`, { origin: null })).status).toBe(404);
  });

  it("before and after: a real visit where it was not fixed, both clips cut around the same moment", async () => {
    const t = await shop();
    await send(t.env, t.app.token, REC(1), late(false));
    advance(1000);
    await send(t.env, t.app.token, REC(2), late(true));
    advance(3_600_000);
    await storySweep(t.env.DB!, t.env.BUCKET, now());
    const s = await j(await t.make({ rec: REC(2), at: 5010, before: true, counts: true, name: true }));
    expect(files(t.r2)).toEqual([`share/${s.id}/before.json.gz`, `share/${s.id}/clip.json.gz`]);
    const text = await (await call(t.env, "GET", `/s/${s.id}`, { origin: null })).text();
    expect(text).toContain("Before: another visit, not fixed");
    expect(text).toContain("Ada&#39;s Shop");
    expect(text).toContain("Fixed live in 1 of the last 2 recorded visits.");
    const clips = await Promise.all(["clip", "before"].map(async (x) => JSON.parse(gunzipSync(Buffer.from(await (await call(t.env, "GET", `/s/${s.id}/${x}.json`, { origin: null })).arrayBuffer())).toString())));
    expect(clips[0].moments.map((m: any) => m.k)).toContain("fix");
    expect(clips[1].moments.map((m: any) => m.k)).toEqual(["finding"]);
    // changed without the second visit: the same address, one clip
    const again = await t.make({ rec: REC(2), at: 5010, before: false, id: s.id, title: "x" });
    expect(again.status).toBe(200);
    expect((await j(again)).url).toBe(s.url);
    expect(files(t.r2)).toEqual([`share/${s.id}/clip.json.gz`]);
  });

  it("ends when asked, with its recording, with its app, and after the recording's days", async () => {
    const t = await shop();
    for (const i of [1, 2, 3, 4]) await send(t.env, t.app.token, REC(i), late(true));
    const link = async (i: number) => j(await t.make({ rec: REC(i), at: 5010 }));
    const open = async (id: string) => (await call(t.env, "GET", `/s/${id}`, { origin: null })).status;
    const [a, b, c] = [await link(1), await link(2), await link(3)];
    expect((await call(t.env, "DELETE", `${t.api}/${a.id}`, { cookie: t.cookie })).status).toBe(204);
    expect(await open(a.id)).toBe(404);
    expect((await call(t.env, "DELETE", `/api/account/projects/${t.app.id}/watch/${REC(2)}`, { cookie: t.cookie })).status).toBeLessThan(300);
    expect(await open(b.id)).toBe(404);
    expect((await call(t.env, "GET", `/s/${b.id}/clip.json`, { origin: null })).status).toBe(404);
    expect(files(t.r2)).toEqual([`share/${c.id}/clip.json.gz`]);
    // the recording's days are over: nobody opens it, and the daily run takes the file and the row
    expect(await open(c.id)).toBe(200);
    advance(RECORDING_DAYS * DAY + 1000);
    expect(await open(c.id)).toBe(404);
    expect(await shareSweep(t.env.DB!, t.env.BUCKET, now())).toBe(1);
    expect(files(t.r2)).toEqual([]);
    expect(t.sql.rows("SELECT * FROM shares")).toEqual([]);
  });

  it("a deleted app takes its links with it", async () => {
    const t = await shop();
    await send(t.env, t.app.token, REC(1), late(true));
    const s = await j(await t.make({ rec: REC(1), at: 5010 }));
    expect((await call(t.env, "DELETE", `/api/account/projects/${t.app.id}`, { body: { confirm: "delete" }, cookie: t.cookie })).status).toBeLessThan(300);
    expect((await call(t.env, "GET", `/s/${s.id}`, { origin: null })).status).toBe(404);
    expect(files(t.r2)).toEqual([]);
  });

  it("a GitHub issue filled in for the linked repository, and the link sent to the owner's own Slack or Discord only", async () => {
    const key = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");
    const t = await shop({ INTEGRATIONS_KEY: key } as Partial<Env>);
    await send(t.env, t.app.token, REC(1), late(true));
    const cols = t.sql.rows("PRAGMA table_info(github_repos)") as { name: string; notnull: number; dflt_value: unknown; type: string }[];
    const row: Record<string, unknown> = { full_name: "ada/shop", project_id: t.app.id };
    for (const c of cols) if (!(c.name in row) && c.notnull && c.dflt_value === null) row[c.name] = /INT/i.test(c.type) ? 1 : "2026-10-13T00:00:00.000Z";
    t.sql.db.prepare(`INSERT INTO github_repos (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
    for (const [kind, url] of [["slack", "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX"], ["discord", "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwx"]] as const) {
      const ok = checkConfig(kind, { url });
      expect(ok).toMatchObject({ config: { url } });
      t.sql.db.prepare("INSERT INTO integrations (project_id, kind, config, created) VALUES (?, ?, ?, ?)").run(t.app.id, kind, (await sealConfig(t.env, t.app.id, kind, { url }))!, "2026-10-13T00:00:00.000Z");
    }
    const s = await j(await t.make({ rec: REC(1), at: 5010, title: "Old answer @everyone" }));
    const issue = new URL(s.issue_url);
    expect(issue.origin + issue.pathname).toBe("https://github.com/ada/shop/issues/new");
    expect(issue.searchParams.get("body")).toContain(s.url);
    expect(issue.searchParams.get("body")).toContain("Found by [GenClass](https://genclass.dev/?src=github-issue)");
    expect(s.send.sort()).toEqual(["discord", "slack"]);
    const sent: { url: string; body: any }[] = [];
    const fetch = async (url: string, init?: RequestInit) => (sent.push({ url, body: JSON.parse(String(init?.body)) }), new Response("ok"));
    for (const kind of ["slack", "discord"]) expect((await call(t.env, "POST", `${t.api}/${s.id}/send`, { body: { kind }, cookie: t.cookie, fetch })).status).toBe(200);
    expect(sent.map((x) => new URL(x.url).hostname)).toEqual(["hooks.slack.com", "discord.com"]);
    expect(sent[1]!.body.allowed_mentions).toEqual({ parse: [] });
    expect(JSON.stringify(sent)).toContain(s.url);
    expect((await call(t.env, "POST", `${t.api}/${s.id}/send`, { body: { kind: "webhook" }, cookie: t.cookie, fetch })).status).toBe(400);
    expect(sent.length).toBe(2);
  });

  it("without migration 0048: a sentence for the owner, and deleting a recording still works", async () => {
    const t = await shop();
    await send(t.env, t.app.token, REC(1), late(true));
    t.sql.db.exec("DROP TABLE shares");
    expect((await t.make({ rec: REC(1), at: 5010 })).status).toBe(503);
    expect((await j(await call(t.env, "GET", t.api, { cookie: t.cookie }))).shares).toEqual([]);
    expect((await call(t.env, "DELETE", `/api/account/projects/${t.app.id}/watch/${REC(1)}`, { cookie: t.cookie })).status).toBeLessThan(300);
  });
});

describe("around the link", () => {
  it("an invite made at a visit opens that visit after joining, and names nothing else", async () => {
    const q = `app=0123456789abcdef&rec=${REC(1)}&at=5010`;
    expect(visitOf(new URLSearchParams(q))).toEqual({ query: q, page: `/account/apps/0123456789abcdef?rec=${REC(1)}&at=5010#recordings` });
    for (const bad of [`app=//evil.example&rec=${REC(1)}`, "app=0123456789abcdef&rec=x", `app=0123456789abcdef&rec=${REC(1)}&at=1;x`]) expect(visitOf(new URLSearchParams(bad))).toBeNull();
  });
  it("the frame a clip without images plays in loads nothing from any address", async () => {
    const t = setup();
    const csp = async (q: string) => (await call(t.env, "GET", `/dashboard-frame${q}`)).headers.get("content-security-policy")!;
    expect(await csp("")).toMatch(/img-src https:/);
    const shut = await csp("?images=0");
    expect(shut).toContain("img-src data:;");
    // (who may show the frame is not what it may load)
    expect(shut.replace(/frame-ancestors[^;]*/, "")).not.toMatch(/https?:/);
  });
});

describe("the scripts in the page", () => {
  const data = (over: Record<string, unknown> = {}) => ({ id: "A".repeat(22), url: `${ORIGIN}/s/${"A".repeat(22)}`, title: "T", expires: "2026-11-01T00:00:00.000Z", page: { v: 1 as const, fix: true, clip: { label: "", says: [{ t: 0, k: "fix" as const, s: "GenClass tried again." }] }, ...over } });
  it("as Wrangler bundles them (keepNames): the public page plays its clip, and a failed load says so", async () => {
    const out = await build({ entryPoints: [fileURLToPath(new URL("../src/share-ui.ts", import.meta.url))], bundle: true, format: "esm", platform: "neutral", keepNames: true, write: false, logLevel: "silent" });
    const file = join(tmpdir(), `genclass-share-${process.pid}.mjs`);
    writeFileSync(file, out.outputFiles[0]!.text);
    const mod = (await import(pathToFileURL(file).href)) as { sharePage: typeof sharePage };
    rmSync(file, { force: true });
    const { Window } = await import("happy-dom");
    const clip = clipOf(late(true), 3000, 9000)!;
    for (const ok of [true, false]) {
      const html = mod.sharePage("N", data());
      const win = new Window({ url: data().url, settings: { disableIframePageLoading: true } } as never);
      const doc = win.document;
      doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script nonce[\s\S]*?<\/script>/g, "");
      const script = /<script nonce="N">([\s\S]*?)<\/script>/.exec(html)![1]!;
      const asked: string[] = [];
      const fetchStub = async (u: string) => (asked.push(u), new win.Response(ok ? JSON.stringify(clip) : "{}", { status: ok ? 200 : 404 }));
      new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", script)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
      await new Promise((r) => setTimeout(r, 80));
      expect(asked).toEqual([`/s/${"A".repeat(22)}/clip.json`]);
      if (ok) {
        // no images: the frame that loads none
        expect(doc.querySelector("#clips iframe")!.getAttribute("src")).toBe("/dashboard-frame?images=0");
        expect(doc.querySelector(".cs-cap")!.textContent).toBe("GenClass tried again.");
        expect(doc.querySelector(".lw-dev")!.className).toContain("cs-fix");
        (doc.getElementById("pp") as any).click();
        expect(doc.getElementById("pp")!.getAttribute("aria-label")).toBe("Play");
      } else expect(doc.getElementById("note")!.textContent).toContain("did not load");
      await win.happyDOM.abort();
      win.close();
    }
  });
  it("the Share panel: opens on the live fix, previews with the safe settings, then makes the link", async () => {
    const { Window } = await import("happy-dom");
    const rec = "0123456789abcdef";
    const at = new Date().toISOString();
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + watchSections();
    const list = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: at, last_at: at, device: "desktop", country: "CA", city: "", entry: "/orders", dur_ms: 9000, pages: 1, clicks: 1, flags: 1, chunks: 1, ended: 1 }], live: [], runtime: "0.3.5" };
    const clip = clipOf(late(true), 0, 9000)!;
    const asked: { u: string; body: any }[] = [];
    const answer = (u: string, body: any): unknown => {
      if (u.endsWith("/shares/preview")) return { clip, before: null, before_rec: null, befores: [], from: 0, to: 9000, ms: 9000, page: { v: 1, fix: true, clip: { label: "", says: [] } }, title: "Stale response", expires: "2026-11-01T00:00:00.000Z" };
      if (u.endsWith("/shares")) return body ? { id: "B".repeat(22), url: "https://genclass.dev/s/" + "B".repeat(22), title: "x", rec, views: 0, expires: at, post_url: "https://x.com/intent/post?text=a", issue_url: null, send: ["slack"] } : { shares: [] };
      return u.includes(`/watch/${rec}`) ? { chunks: [{ s: 0, ev: late(true) }], next: null } : list;
    };
    const fetchStub = async (u: string, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      if (String(u).includes("/shares")) asked.push({ u: String(u), body });
      return new win.Response(JSON.stringify(answer(String(u), body)), { status: 200 });
    };
    for (const js of [WATCH_JS, SHARE_JS]) new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", "navigator", js)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined, win.navigator);
    const wait = (n: number) => new Promise((r) => setTimeout(r, n));
    await wait(60);
    (doc.querySelector("#rc-body tr.rc-r") as any).click();
    await wait(60);
    expect(doc.getElementById("rc-share")!.className).not.toContain("hidden");
    (doc.getElementById("rc-share") as any).click();
    await wait(60);
    expect(doc.getElementById("rc-player")!.className).toContain("sharing");
    const first = asked.find((x) => x.u.endsWith("/preview"))!;
    expect(first.body).toMatchObject({ rec, at: 5010, words: "buttons", images: false, name: false, counts: false });
    // a setting changed: no link can be made until its preview is there
    const go = doc.querySelector(".shr .go") as any;
    expect(go.disabled).toBe(false);
    (doc.querySelector('.shr-seg [data-w="all"]') as any).click();
    expect(go.disabled).toBe(true);
    await wait(320);
    expect(go.disabled).toBe(false);
    expect(asked.at(-1)!.body.words).toBe("all");
    // nothing is public yet
    expect(asked.some((x) => x.body && !x.u.endsWith("/preview"))).toBe(false);
    (doc.querySelector(".shr .go") as any).click();
    await wait(60);
    const made = asked.find((x) => x.body && x.u.endsWith("/shares"))!;
    expect(made.body).toMatchObject({ rec, title: "Stale response" });
    const labels = [...doc.querySelectorAll(".shr-acts > *")].map((x) => x.textContent);
    expect(labels).toEqual(["Post on X", "Connect GitHub", "Send to Slack"]);
    expect((doc.querySelector(".shr-l input") as any).value).toContain("/s/BBBB");
    await win.happyDOM.abort();
    win.close();
  });
});
