// Live Watch and recordings, the collector side (src/watch.ts, docs/runtime/LIVE-WATCH.md sections 4 to 6): chunks to
// R2, one row per recording within the plan's monthly limit (Free 5,000 since plans.json version 10), live forwarding
// only on a plan with Live Watch (every plan since version 10) and only while someone watches, the dashboard's reads,
// retention, the room, the player's frame. A plan with 5 and without Live Watch: test/watch-v9.test.ts.
import { gunzipSync, gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { WATCH_JS } from "../src/watch-ui.js";
import { FREE, LIFETIME_UNTIL, planById } from "../src/plans.js";
import { chunkKey, cityOf, PAIRS_A_DAY, READ_BATCH_BYTES, READ_PARALLEL, RECORDING_DAYS, recordingSweep, resetWatchCaches, SUMMARY_EVERY, WatchRoom, watchRetention, type RoomNamespace, type WebSocketLike } from "../src/watch.js";
import { bucket, call, createApp, now, ORIGIN, resetClock, setNow, setPlan, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetWatchCaches();
});

/** The account helpers' R2 stand-in, with list() as R2 has it (sorted keys, prefix, startAfter, limit). */
function r2() {
  const b = bucket();
  return Object.assign(b, {
    async list(o: { prefix: string; startAfter?: string; limit?: number }) {
      const keys = [...b.objects.keys()].filter((k) => k.startsWith(o.prefix) && (!o.startAfter || k > o.startAfter)).sort();
      const lim = o.limit ?? 1000;
      return { objects: keys.slice(0, lim).map((key) => ({ key })), truncated: keys.length > lim };
    },
  });
}
function env(over: Partial<Env> = {}) {
  const sql = d1();
  const b = r2();
  return { env: { BUCKET: b, DB: sql.api, ...over } as Env, sql, r2: b };
}
/** A room namespace whose rooms answer like WatchRoom with `n` sockets open, and remember what was pushed. */
function rooms(n = 0) {
  const pushed: { token: string; body: any }[] = [];
  const asked: string[] = [];
  const ns: RoomNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      async fetch(input: Request | string, init?: RequestInit) {
        const url = new URL(typeof input === "string" ? input : input.url);
        asked.push(`${id as string} ${url.pathname}`);
        if (url.pathname === "/watched") return Response.json({ n });
        if (url.pathname === "/push") {
          pushed.push({ token: id as string, body: JSON.parse(String(init?.body)) });
          return Response.json({ n });
        }
        if (url.pathname === "/connect") return new Response("connected", { status: 200 });
        return new Response("no", { status: 404 });
      },
    }),
  };
  return { ns, pushed, asked };
}

const REC = (i: number) => `a${String(i).padStart(15, "0")}`;
async function chunk(e: Env, token: string, o: { rec?: string; s?: number; events?: unknown[]; z?: boolean; q?: Record<string, string>; country?: string; cf?: Record<string, unknown> } = {}) {
  const events = o.events ?? [["S", 0, { w: 1280, h: 800, url: "https://shop.example/", route: "/" }, [[1, 0, 1, "html", {}]], [0, 0]], ["P", 10, 5, 5]];
  const text = JSON.stringify(events);
  const z = o.z !== false;
  const q = new URLSearchParams({ t: token, r: o.rec ?? REC(1), s: String(o.s ?? 0), z: z ? "1" : "0", d: "1000", n: "1", c: "0", g: "0", dev: "mobile", w: "390", h: "844", u: "/products/:id", ...(o.q ?? {}) });
  const req = new Request(`${ORIGIN}/api/v1/watch?${q}`, { method: "POST", body: z ? gzipSync(text) : text, headers: { "content-type": "text/plain" } });
  if (o.country || o.cf) Object.defineProperty(req, "cf", { value: { ...(o.country ? { country: o.country } : {}), ...(o.cf ?? {}) } });
  const r = await handle(req, e, { now });
  return { status: r.status, body: (await r.json()) as any };
}
const ok = async (e: Env, token: string, cf?: Record<string, unknown>) => {
  const req = new Request(`${ORIGIN}/api/v1/watch/ok?t=${token}`);
  if (cf) Object.defineProperty(req, "cf", { value: cf });
  return (await (await handle(req, e, { now })).json()) as any;
};

/** An account's app on Solo Dev (GenClass's grant of the Solo Dev plan, as for a trial). */
async function proApp(e: Env, sql: ReturnType<typeof d1>) {
  const { cookie, account } = await signedIn(e);
  const app = await createApp(e, cookie);
  setPlan(sql, account.id, "free", { comp_until: "2027-06-01T00:00:00.000Z", comp_plan: "team" });
  resetOwnerCache();
  return { cookie, app };
}

describe("Live Watch: ingest (LIVE-WATCH.md section 4)", () => {
  it("stores each chunk gzip-compressed in R2 under the app and recording; a beacon's plain JSON too", async () => {
    const { env: e, r2: b } = env();
    const p = await createProject(e.DB!, "Shop", now());
    expect(await ok(e, p.token)).toEqual({ rec: true, live: false });
    const r = await chunk(e, p.token, { country: "CA", cf: { city: "Montr\u00e9al", region: "Quebec", postalCode: "H2X", latitude: "45.5", longitude: "-73.6", asn: 577, colo: "YUL" } });
    expect(r).toEqual({ status: 202, body: { ok: true, rec: true, live: false } });
    const stored = JSON.parse(gunzipSync(b.objects.get(chunkKey(p.token, REC(1), 0))!).toString());
    expect(stored[1]).toEqual(["P", 10, 5, 5]);
    expect((await chunk(e, p.token, { s: 1, z: false, events: [["X", 20]] })).status).toBe(202);
    expect(JSON.parse(gunzipSync(b.objects.get(chunkKey(p.token, REC(1), 1))!).toString())).toEqual([["X", 20]]);
    const row = await e.DB!.prepare("SELECT * FROM watch_recordings WHERE token = ?").bind(p.token).first<any>();
    expect(row).toMatchObject({ rec: REC(1), device: "mobile", w: 390, h: 844, country: "CA", city: "Montr\u00e9al", entry: "/products/:id", dur_ms: 1000, month: "2026-10" });
    // nothing from the request but the country and the city: no IP, user agent, region, postal code, coordinates or network
    expect(JSON.stringify(row)).not.toMatch(/Mozilla|127\.0\.0\.1|Quebec|H2X|45\.5|73\.6|577|YUL/);
  });

  // plans.json version 10 (2026-12-04): Free keeps 5,000 recordings a month and has Live Watch; the limit and the
  // gate on a plan with 5 and without Live Watch run on version 9's plans in test/watch-v9.test.ts
  it("Free keeps its plan's recordings a month (5,000 since plans.json version 10): past them a new one is refused and not stored; the next month starts again", async () => {
    const { env: e, sql, r2: b } = env();
    const p = await createProject(e.DB!, "Shop", now());
    const limit = FREE.limits.recordings_per_month!;
    expect(limit).toBe(5000);
    for (let i = 1; i <= 6; i++) expect((await chunk(e, p.token, { rec: REC(i) })).body).toMatchObject({ rec: true });
    // the month's other recordings, up to the limit
    const ins = sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at) VALUES (?, ?, '2026-10', ?, ?)");
    for (let i = 7; i <= limit; i++) ins.run(p.token, REC(i), now().toISOString(), now().toISOString());
    // a second chunk of a recording already kept is fine
    expect((await chunk(e, p.token, { rec: REC(3), s: 1 })).body).toMatchObject({ rec: true });
    expect(await chunk(e, p.token, { rec: REC(limit + 1) })).toEqual({ status: 200, body: { ok: true, rec: false, reason: "limit" } });
    expect(b.objects.has(chunkKey(p.token, REC(limit + 1), 0))).toBe(false);
    resetWatchCaches();
    expect(await ok(e, p.token)).toEqual({ rec: false, live: false });
    setNow(new Date("2026-11-01T00:00:05Z"));
    resetWatchCaches();
    expect(await ok(e, p.token)).toEqual({ rec: true, live: false });
    expect((await chunk(e, p.token, { rec: REC(limit + 2) })).body).toMatchObject({ rec: true });
  });

  it("an AppSumo lifetime account's apps count their recordings together; every other plan's count per app", async () => {
    const { env: e, sql } = env();
    const { cookie, account } = await signedIn(e);
    const one = await createApp(e, cookie), two = await createApp(e, cookie, "Second");
    const limit = planById("team").limits.recordings_per_month!;
    const ins = sql.db.prepare("INSERT INTO watch_recordings (token, rec, month, started, last_at) VALUES (?, ?, '2026-10', ?, ?)");
    sql.db.exec("BEGIN");
    for (let i = 1; i <= limit; i++) ins.run(one.token, REC(i), now().toISOString(), now().toISOString());
    sql.db.exec("COMMIT");
    const fresh = () => (resetOwnerCache(), resetWatchCaches());
    // a subscription or a hand grant of the same plan: the second app has its own month
    setPlan(sql, account.id, "free", { comp_until: "2027-06-01T00:00:00.000Z", comp_plan: "team" });
    fresh();
    expect((await ok(e, two.token)).rec).toBe(true);
    expect((await ok(e, one.token)).rec).toBe(false);
    // the lifetime grant: one month for all of them
    setPlan(sql, account.id, "free", { comp_until: LIFETIME_UNTIL, comp_plan: "team" });
    fresh();
    expect((await ok(e, two.token)).rec).toBe(false);
    expect((await chunk(e, two.token, { rec: REC(1) })).body).toEqual({ ok: true, rec: false, reason: "limit" });
    // another account's app is not in the total
    const other = await createProject(e.DB!, "Other", now());
    expect((await ok(e, other.token)).rec).toBe(true);
    const list = await (await call(e, "GET", `/api/account/projects/${two.id}/watch`, { cookie })).json() as any;
    // the total for the limit, and the app's own part: an app with none of its own still shows how to turn recording on
    expect(list.plan).toMatchObject({ id: "team", limit, used: limit, used_here: 0 });
    const first = await (await call(e, "GET", `/api/account/projects/${one.id}/watch`, { cookie })).json() as any;
    expect(first.plan).toMatchObject({ used: limit, used_here: limit });
  });

  it("the row follows the runtime's summary every few chunks; a chunk of an unknown recording at that point is refused", async () => {
    const { env: e } = env();
    const p = await createProject(e.DB!, "Shop", now());
    await chunk(e, p.token);
    await chunk(e, p.token, { s: SUMMARY_EVERY, q: { d: "64000", n: "3", c: "12", g: "2" } });
    await chunk(e, p.token, { s: SUMMARY_EVERY + 1, q: { d: "65000", e: "1" } });
    const row = await e.DB!.prepare("SELECT dur_ms, pages, clicks, flags, chunks, ended FROM watch_recordings WHERE token = ?").bind(p.token).first<any>();
    expect(row).toEqual({ dur_ms: 65000, pages: 3, clicks: 12, flags: 2, chunks: SUMMARY_EVERY + 2, ended: 1 });
    expect((await chunk(e, p.token, { rec: REC(9), s: SUMMARY_EVERY })).body).toMatchObject({ rec: false });
    // the visit's next page (a chunk with a new copy of the page): the recording runs again, so Live Watch keeps it
    const copy = [["S", 66000, { w: 1280, h: 800, url: "https://shop.example/cart", route: "/cart" }, [[1, 0, 1, "html", {}]], [0, 0]]];
    await chunk(e, p.token, { s: SUMMARY_EVERY + 2, events: copy, q: { d: "66000", n: "4" } });
    const next = await e.DB!.prepare("SELECT pages, ended, chunks FROM watch_recordings WHERE token = ?").bind(p.token).first<any>();
    expect(next).toEqual({ pages: 4, ended: 0, chunks: SUMMARY_EVERY + 3 });
  });

  it("refuses what is not a chunk: an unknown app, bad ids, a body that is not an array of events, a wrong content type", async () => {
    const { env: e } = env();
    const p = await createProject(e.DB!, "Shop", now());
    expect((await chunk(e, "gc_unknownunknownunknownx")).status).toBe(404);
    expect((await chunk(e, p.token, { rec: "nothex" })).status).toBe(400);
    expect((await chunk(e, p.token, { events: [{ not: "an array" }] })).status).toBe(400);
    expect((await chunk(e, p.token, { events: [[1, 2]] })).status).toBe(400);
    const bad = await handle(new Request(`${ORIGIN}/api/v1/watch?t=${p.token}&r=${REC(1)}&s=0&z=1`, { method: "POST", body: "not gzip", headers: { "content-type": "text/plain" } }), e, { now });
    expect(bad.status).toBe(400);
    const ct = await handle(new Request(`${ORIGIN}/api/v1/watch?t=${p.token}&r=${REC(1)}&s=0&z=0`, { method: "POST", body: "[]", headers: { "content-type": "image/png" } }), e, { now });
    expect(ct.status).toBe(415);
    const pre = await handle(new Request(`${ORIGIN}/v1/watch`, { method: "OPTIONS" }), e, { now });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("forwards chunks live on every plan since plans.json version 10, Free too, and only while someone watches", async () => {
    const idle = rooms(0);
    const { env: e, sql } = env({ WATCH: idle.ns });
    const free = await createProject(e.DB!, "Free shop", now());
    expect((await chunk(e, free.token)).body.live).toBe(false);
    expect(idle.pushed).toEqual([]);
    const { app } = await proApp(e, sql);
    expect((await chunk(e, app.token)).body.live).toBe(false);
    expect(idle.pushed).toEqual([]);
    // someone opens Live Watch
    const watching = rooms(1);
    e.WATCH = watching.ns;
    resetWatchCaches();
    expect(await ok(e, app.token)).toEqual({ rec: true, live: true });
    const r = await chunk(e, app.token, { s: 1, country: "CA", cf: { city: "Toronto", postalCode: "M5V" } });
    expect(r.body).toEqual({ ok: true, rec: true, live: true });
    expect(watching.pushed).toHaveLength(1);
    expect(watching.pushed[0]).toMatchObject({ token: app.token, body: { t: "chunk", r: REC(1), s: 1, dev: "mobile", country: "CA", city: "Toronto", u: "/products/:id" } });
    expect(JSON.stringify(watching.pushed[0]!.body)).not.toContain("M5V");
    expect(watching.pushed[0]!.body.ev[1]).toEqual(["P", 10, 5, 5]);
    // the Free app too, while someone watches it
    expect(await ok(e, free.token)).toEqual({ rec: true, live: true });
    expect((await chunk(e, free.token, { s: 1 })).body).toEqual({ ok: true, rec: true, live: true });
    expect(watching.pushed.map((x) => x.token)).toEqual([app.token, free.token]);
  });
});

describe("Live Watch: the dashboard's reads (LIVE-WATCH.md section 5)", () => {
  it("the owner deletes a recording at once (from our own pages only); deleting the app deletes them all", async () => {
    const { env: e, sql, r2: b } = env();
    const { cookie, app } = await proApp(e, sql);
    for (const r of [1, 2]) for (let s = 0; s < 3; s++) await chunk(e, app.token, { rec: REC(r), s });
    const keys = (rec?: string) => [...b.objects.keys()].filter((k) => k.startsWith(`watch/${app.token}/${rec ? rec + "/" : ""}`));
    expect(keys()).toHaveLength(6);
    // another site, or a GET, deletes nothing
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie, origin: "https://evil.example" })).status).toBe(403);
    expect(keys(REC(1))).toHaveLength(3);
    const del = await call(e, "DELETE", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie });
    expect(del.status).toBe(204);
    expect(keys(REC(1))).toEqual([]);
    expect(sql.rows("SELECT rec FROM watch_recordings")).toEqual([{ rec: REC(2) }]);
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie })).status).toBe(404);
    // the app deleted: every recording with it, rows and chunks
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie })).status).toBe(204);
    expect(sql.rows("SELECT rec FROM watch_recordings")).toEqual([]);
    expect(keys()).toEqual([]);
  });

  it("a deleted recording takes no more chunks from a tab that is still open: none is stored without a row", async () => {
    const { env: e, sql, r2: b } = env();
    const { cookie, app } = await proApp(e, sql);
    const more = (s: number, q?: Record<string, string>) => chunk(e, app.token, { s, events: [["P", s, 1, 1]], q });
    for (let s = 0; s < 4; s++) expect((s ? await more(s) : await chunk(e, app.token)).body.rec).toBe(true);
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie })).status).toBe(204);
    for (let s = 4; s < 9; s++) expect(await more(s)).toEqual({ status: 200, body: { ok: true, rec: false, reason: "unknown recording" } });
    expect([...b.objects.keys()].filter((k) => k.startsWith("watch/"))).toEqual([]);
    // the first chunk carries the page and can be overtaken by a hidden tab's: that one is kept
    expect((await chunk(e, app.token, { rec: REC(2), s: 1, events: [["H", 50, 1]] })).status).toBe(202);
    expect((await chunk(e, app.token, { rec: REC(2) })).status).toBe(202);
    expect([...b.objects.keys()].filter((k) => k.startsWith("watch/"))).toHaveLength(2);
  });

  it("a recording deleted while the storage does not answer: the tab cannot bring it back, and the next sweep finishes it", async () => {
    const { env: e, sql, r2: b } = env();
    const { cookie, app } = await proApp(e, sql);
    for (let s = 0; s < 3; s++) await chunk(e, app.token, { s, ...(s ? { events: [["P", s, 1, 1]] } : {}), country: "CA", cf: { city: "Toronto" } });
    const del = b.delete.bind(b);
    b.delete = async () => {
      throw new Error("internal error");
    };
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie })).status).toBe(503);
    expect(sql.rows("SELECT country, city, entry FROM watch_recordings")).toEqual([{ country: null, city: null, entry: null }]);
    // a summary, which moves a recording's row, and a plain chunk
    for (const s of [3, 6]) expect((await chunk(e, app.token, { s, events: [["P", s, 1, 1]] })).body).toEqual({ ok: true, rec: false, reason: "unknown recording" });
    b.delete = del;
    expect(await recordingSweep(e.DB!, e.BUCKET, now())).toBe(1);
    expect(sql.rows("SELECT rec FROM watch_recordings")).toEqual([]);
    expect([...b.objects.keys()].filter((k) => k.startsWith("watch/"))).toEqual([]);
  });

  it("an account's app: the list with the plan's numbers, one recording's chunks in pages, Live Watch on Solo Dev", async () => {
    const watching = rooms(1);
    const { env: e, sql } = env({ WATCH: watching.ns });
    const { cookie, app } = await proApp(e, sql);
    for (let s = 0; s < 45; s++) await chunk(e, app.token, { s, events: [["P", s * 10, s, s]] });
    const list = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch`, { cookie })).json()) as any;
    expect(list.plan).toMatchObject({ id: "team", name: "Solo Dev", live_watch: true, limit: planById("team").limits.recordings_per_month, used: 1 });
    expect(list.upgrade).toBeNull();
    expect(list.recordings).toHaveLength(1);
    expect(list.recordings[0]).toMatchObject({ rec: REC(1), device: "mobile", entry: "/products/:id" });
    expect(list.live).toEqual([REC(1)]);
    const first = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie })).json()) as any;
    expect(first.chunks.map((c: any) => c.s)).toEqual([...Array(40).keys()]);
    expect(first.next).toBe(40);
    const rest = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}?from=40`, { cookie })).json()) as any;
    expect(rest.chunks.map((c: any) => c.s)).toEqual([40, 41, 42, 43, 44]);
    expect(rest.next).toBeNull();
    expect(rest.chunks[0].ev).toEqual([["P", 400, 40, 40]]);
    const sock = await call(e, "GET", `/api/account/projects/${app.id}/watch/live`, { cookie, headers: { upgrade: "websocket" } });
    expect(await sock.text()).toBe("connected");
    expect(watching.asked).toContain(`${app.token} /connect`);
    // signed out, or another account: nothing
    expect((await call(e, "GET", `/api/account/projects/${app.id}/watch`)).status).toBe(401);
    const other = await signedIn(e, "eve@example.com");
    expect((await call(e, "GET", `/api/account/projects/${app.id}/watch`, { cookie: other.cookie })).status).toBe(404);
  });

  it("Free: its recordings, how many are left, and Live Watch (plans.json version 10)", async () => {
    const watching = rooms(1);
    const { env: e } = env({ WATCH: watching.ns });
    const { cookie } = await signedIn(e);
    const app = await createApp(e, cookie);
    await chunk(e, app.token);
    const list = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch`, { cookie })).json()) as any;
    expect(list.plan).toMatchObject({ id: "free", live_watch: true, limit: FREE.limits.recordings_per_month, used: 1 });
    expect(list.upgrade).toBeNull();
    expect(list.live).toEqual([REC(1)]);
    const sock = await call(e, "GET", `/api/account/projects/${app.id}/watch/live`, { cookie, headers: { upgrade: "websocket" } });
    expect(await sock.text()).toBe("connected");
    expect(watching.asked).toContain(`${app.token} /connect`);
  });

  it("a private link reads its app's recordings (Free's rule); the sample link says to show the sample", async () => {
    const { env: e } = env();
    const p = await createProject(e.DB!, "Shop", now());
    await chunk(e, p.token);
    const list = (await (await call(e, "GET", `/api/projects/${p.secret}/watch`)).json()) as any;
    expect(list.recordings).toHaveLength(1);
    expect(list.plan).toMatchObject({ id: "free", limit: FREE.limits.recordings_per_month });
    const one = (await (await call(e, "GET", `/api/projects/${p.secret}/watch/${REC(1)}`)).json()) as any;
    expect(one.chunks).toHaveLength(1);
    expect((await call(e, "GET", `/api/projects/${p.secret}/watch/${REC(2)}`)).status).toBe(404);
    expect(await (await call(e, "GET", "/api/projects/sample/watch")).json()).toEqual({ sample: true });
  });
});

describe("Live Watch: a recording is read from the store in parallel, in order (the owner, 2026-11-30: recordings lagged)", () => {
  it("the gets of one read overlap (at most READ_PARALLEL at once, fewer when the stored bytes pass READ_BATCH_BYTES), and the chunks come back in order", async () => {
    const { env: e, sql, r2: b } = env();
    const { cookie, app } = await proApp(e, sql);
    for (let s = 0; s < 40; s++) await chunk(e, app.token, { s, events: [["P", s * 10, s, s]] });
    // R2 answers each get after a while (here 20 ms); its list says each object's stored size
    let inFlight = 0;
    let most = 0;
    const get0 = b.get!.bind(b);
    const list0 = b.list.bind(b);
    let big = "";
    b.get = async (key: string) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return get0(key);
    };
    b.list = async (o: any) => {
      const l = await list0(o);
      return { ...l, objects: l.objects.map((x: any) => ({ ...x, size: big && x.key.endsWith(big) ? READ_BATCH_BYTES : 100 })) };
    };
    const t0 = Date.now();
    const one = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie })).json()) as any;
    const took = Date.now() - t0;
    expect(one.chunks.map((c: any) => c.s)).toEqual([...Array(40).keys()]);
    expect(one.chunks[7].ev).toEqual([["P", 70, 7, 7]]);
    expect(most).toBe(READ_PARALLEL);
    // one after another this was 40 x 20 ms
    expect(took).toBeLessThan(40 * 20);
    // a small read (the dashboard's, several at once): n chunks and where the next starts
    const small = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}?from=10&n=10`, { cookie })).json()) as any;
    expect(small.chunks.map((c: any) => c.s)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(small.next).toBe(20);
    // n is at most READ_CHUNKS; 0 or nonsense is READ_CHUNKS
    expect(((await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}?n=500`, { cookie })).json()) as any).chunks).toHaveLength(40);
    expect(((await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}?n=x`, { cookie })).json()) as any).chunks).toHaveLength(40);
    // a chunk stored at READ_BATCH_BYTES (a page copy) is read in a batch of its own
    big = "000005.json.gz";
    most = 0;
    const order: number[] = [];
    const get1 = b.get;
    b.get = async (key: string) => {
      order.push(Number(key.slice(-14, -8)));
      return get1(key);
    };
    const two = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch/${REC(1)}`, { cookie })).json()) as any;
    expect(two.chunks.map((c: any) => c.s)).toEqual([...Array(40).keys()]);
    // the batches: 0-4, then 5 alone, then the rest twelve at a time
    expect(order.slice(0, 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(most).toBe(READ_PARALLEL);
  });
});

describe("Live Watch: retention, the room, the frame (LIVE-WATCH.md section 6)", () => {
  it("recordings past their days go, chunks and rows", async () => {
    const { env: e, r2: b } = env();
    const p = await createProject(e.DB!, "Shop", now());
    await chunk(e, p.token);
    await chunk(e, p.token, { s: 1 });
    await chunk(e, p.token, { rec: REC(2) });
    await e.DB!.prepare("UPDATE watch_recordings SET last_at = ? WHERE rec = ?").bind(new Date(now().getTime() - (RECORDING_DAYS + 1) * 86_400_000).toISOString(), REC(1)).run();
    expect(await watchRetention(e.DB!, e.BUCKET, now())).toBe(1);
    expect([...b.objects.keys()].filter((k) => k.startsWith("watch/"))).toEqual([chunkKey(p.token, REC(2), 0)]);
    expect((await e.DB!.prepare("SELECT rec FROM watch_recordings").all<any>()).results).toEqual([{ rec: REC(2) }]);
  });

  it("WatchRoom: counts its sockets, sends every pushed chunk to each, answers ping", async () => {
    const got: string[][] = [[], []];
    const sockets: WebSocketLike[] = got.map((g) => ({ send: (d: string) => void g.push(d), close() {} }));
    const room = new WatchRoom({ acceptWebSocket() {}, getWebSockets: () => sockets });
    expect(await (await room.fetch(new Request("https://watch.room/watched"))).json()).toEqual({ n: 2 });
    expect(await (await room.fetch(new Request("https://watch.room/push", { method: "POST", body: '{"t":"chunk"}' }))).json()).toEqual({ n: 2 });
    expect(got).toEqual([['{"t":"chunk"}'], ['{"t":"chunk"}']]);
    room.webSocketMessage(sockets[0]!, "ping");
    expect(got[0]).toContain("pong");
    expect((await room.fetch(new Request("https://watch.room/connect"))).status).toBe(426);
  });

  it("the player's frame runs nothing and sends nothing; dashboards may frame it", async () => {
    const { env: e } = env();
    const r = await call(e, "GET", "/dashboard-frame");
    expect(r.status).toBe(200);
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    const dash = await call(e, "GET", "/dashboard/sample");
    expect(dash.headers.get("content-security-policy")).toContain("frame-src 'self'");
  });
});

describe("Live Watch: the dashboard client as Wrangler ships it (LIVE-WATCH.md section 7)", () => {
  it("runs from the keepNames bundle: the sample dashboard's Live Watch fills with labelled sample screens, Recordings lists samples", async () => {
    const { build } = await import("esbuild");
    const { Window } = await import("happy-dom");
    const { writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { fileURLToPath, pathToFileURL } = await import("node:url");
    const out = await build({ entryPoints: [fileURLToPath(new URL("../src/watch-ui.ts", import.meta.url))], bundle: true, format: "esm", platform: "neutral", keepNames: true, write: false, logLevel: "silent" });
    const file = join(tmpdir(), `genclass-watch-ui-${process.pid}.mjs`);
    writeFileSync(file, out.outputFiles[0]!.text);
    const mod = (await import(pathToFileURL(file).href)) as typeof import("../src/watch-ui.js");
    rmSync(file, { force: true });
    expect(out.outputFiles[0]!.text).toContain("__name");
    const win = new Window({ url: "https://genclass.dev/dashboard/sample#live", settings: { disableIframePageLoading: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Sample","token":"gc_x"}</script>` + mod.watchSections();
    const errors: unknown[] = [];
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes("/watch") ? { sample: true } : {}), { status: 200 });
    (win as any).fetch = fetchStub;
    (win as any).addEventListener("error", (e: any) => errors.push(e.error ?? e.message));
    try {
      new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: () => void) => setTimeout(() => f(), 16), undefined);
    } catch (e) {
      errors.push(e);
    }
    await new Promise((r) => setTimeout(r, 120));
    expect(errors).toEqual([]);
    expect(doc.querySelectorAll(".lw-tile").length).toBe(9);
    expect(doc.getElementById("lw-sample")!.textContent).toBe("Sample visitors");
    expect(doc.getElementById("lw-sample")!.classList.contains("hidden")).toBe(false);
    expect(doc.getElementById("lw-count")!.textContent).toBe("9");
    for (const f of doc.querySelectorAll(".lw-tile iframe")) {
      expect(f.getAttribute("sandbox")).toBe("allow-same-origin");
      expect(f.getAttribute("src")).toBe("/dashboard-frame");
    }
    doc.dispatchEvent(new win.CustomEvent("gc:view", { detail: "recordings" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(doc.querySelectorAll("#rc-body tr.rc-r").length).toBe(5);
    expect(doc.getElementById("rc-body")!.textContent).toContain("Sample recordings");
    // where a visit came from: city and country, in the table and on the tiles
    expect([...doc.querySelectorAll("#rc-body th")].map((t) => t.textContent)).toContain("Location");
    expect(doc.getElementById("rc-body")!.textContent).toContain("Toronto, CA");
    expect([...doc.querySelectorAll(".lw-tile .who")].some((w) => /\u00b7 [A-Z][a-z]+, [A-Z]{2}$/.test(w.textContent!))).toBe(true);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: the player rebuilds a page with its own styles and images (2026-11-30)", () => {
  it("every recorded address is resolved against the recorded page before it is in the frame, and the base comes first", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "0123456789abcdef";
    const meta = { url: "https://shop.example/products/radar", w: 1280, h: 800, route: "/products/:id", dev: "desktop", load: 1 };
    const nodes = [
      [1, 0, 1, "html", {}],
      [2, 1, 1, "head", {}],
      [3, 2, 1, "link", { rel: "stylesheet", href: "/_next/static/chunks/a.css" }],
      [4, 2, 1, "style", {}],
      [5, 4, 3, "body{background:url(/bg.png)} @import '../more.css';"],
      [6, 1, 1, "body", { style: "background-image:url('img/hero.jpg')" }],
      [7, 6, 1, "img", { src: "/img/a.png", srcset: "/img/a.png 1x, /img/a@2x.png 2x", class: "w-7" }],
      [8, 6, 1, "a", { href: "cart" }],
      [9, 6, 1, "img", { src: "data:image/gif;base64,R0lGOD" }],
    ];
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Toronto", entry: "/products/:id", dur_ms: 3000, pages: 1, clicks: 0, flags: 0, chunks: 1, ended: 1 }], live: [], runtime: "0.3.0-beta.8" };
    const chunks = { chunks: [{ s: 0, ev: [["S", 0, meta, nodes, [0, 0]], ["M", 500, [["a", 7, "src", "/img/b.png"], ["a", 6, "style", "background:url(/bg2.png)"]]]] }], next: null };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? chunks : answer), { status: 200 });
    // a frame timer that passes the time, as a browser's requestAnimationFrame does (the player's clock reads it)
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    (doc.querySelector("#rc-body tr.rc-r") as any).click();
    await new Promise((r) => setTimeout(r, 30));
    const frame = doc.querySelector("#rc-stage iframe") as any;
    expect(frame).not.toBeNull();
    // the test DOM loads no page (and must not reach genclass.dev): an empty document stands in for /dashboard-frame,
    // then the frame says it loaded and the player fills it
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && !blank.querySelector("link"); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 80));
    const fd = frame.contentDocument as Document;
    const head = fd.head!;
    // the base is the head's first child, and the stylesheet's address is absolute on the recorded site
    expect(head.firstElementChild!.localName).toBe("base");
    expect(head.firstElementChild!.getAttribute("href")).toBe(meta.url);
    expect(fd.querySelector("link")!.getAttribute("href")).toBe("https://shop.example/_next/static/chunks/a.css");
    expect(fd.querySelector("head style")!.textContent).toBe("body{background:url(https://shop.example/bg.png)} @import 'https://shop.example/more.css';");
    const img = fd.querySelectorAll("img")[0]!;
    expect(img.getAttribute("srcset")).toBe("https://shop.example/img/a.png 1x, https://shop.example/img/a@2x.png 2x");
    expect(fd.querySelector("a")!.getAttribute("href")).toBe("https://shop.example/products/cart");
    expect(fd.querySelectorAll("img")[1]!.getAttribute("src")).toBe("data:image/gif;base64,R0lGOD");
    // a change later in the visit (a gallery swapping its photo) is resolved the same way
    // it plays on open (twice as fast): the change at 0.5 s arrives on its own
    for (let i = 0; i < 60 && fd.querySelectorAll("img")[0]!.getAttribute("src") !== "https://shop.example/img/b.png"; i++) await new Promise((r) => setTimeout(r, 25));
    expect(fd.querySelectorAll("img")[0]!.getAttribute("src")).toBe("https://shop.example/img/b.png");
    expect(fd.body.getAttribute("style")).toBe("background:url(https://shop.example/bg2.png)");
    expect(fd.querySelector("link")!.getAttribute("href")).toBe("https://shop.example/_next/static/chunks/a.css");
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Recordings: a link to one recording (?rec=<id>#recordings)", () => {
  it("opens that recording's player on load; an id that is not in the list plays nothing and says so; not an id opens nothing", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const rec = "0123456789abcdef";
    const at = new Date().toISOString();
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: at, last_at: at, device: "desktop", country: "CA", city: "Toronto", entry: "/account", dur_ms: 3000, pages: 1, clicks: 0, flags: 0, chunks: 1, ended: 1 }], live: [], runtime: "0.3.0-beta.11" };
    const chunks = { chunks: [{ s: 0, ev: [["S", 0, { url: "https://genclass.dev/account", w: 1280, h: 800, route: "/account", dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}]], [0, 0]]] }], next: null };
    const opened = async (query: string): Promise<{ on: boolean; miss: string }> => {
      const win = new Window({ url: `https://genclass.dev/account/apps/0123456789abcdef${query}#recordings`, settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
      const doc = win.document;
      doc.body.innerHTML = `<script type="application/json" id="project">{"name":"GenClass","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
      const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? chunks : answer), { status: 200 });
      new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
      await new Promise((r) => setTimeout(r, 120));
      const on = doc.querySelector("#rc-stage iframe") !== null;
      const miss = doc.getElementById("rc-player")!.classList.contains("miss") ? doc.getElementById("rc-miss")!.textContent ?? "" : "";
      await win.happyDOM.abort();
      win.close();
      return { on, miss };
    };
    expect(await opened(`?rec=${rec}`)).toEqual({ on: true, miss: "" });
    expect(await opened(`?rec=${rec}&at=1200`)).toEqual({ on: true, miss: "" });
    expect(await opened("")).toEqual({ on: false, miss: "" });
    expect(await opened("?rec=fedcba9876543210")).toEqual({ on: false, miss: "This recording is not in Live Watch's list." });
    expect(await opened("?rec=../../x")).toEqual({ on: false, miss: "" });
  });
});

describe("Recordings: another view asks to play one (__gcWatch.play, src/watch-ui.ts playAt)", () => {
  it("a recording made after the Recordings view read its list is found in the list read again; one still missing is said, and so is a list that cannot be read", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const at = new Date().toISOString();
    const row = (rec: string) => ({ rec, started: at, last_at: at, device: "desktop", country: "CA", city: "Toronto", entry: "/checkout", dur_ms: 3000, pages: 1, clicks: 0, flags: 0, chunks: 1, ended: 1 });
    const A = "00000000000000a1";
    const B = "00000000000000b2";
    const C = "00000000000000c3";
    const D = "00000000000000d4";
    let recs = [row(A)];
    let listStatus = 200;
    let sample = false;
    let reads = 0;
    const answer = () => ({ plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: recs.length, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: recs, live: [], runtime: "0.3.0" });
    const chunks = { chunks: [{ s: 0, ev: [["S", 0, { url: "https://shop.example/checkout", w: 1280, h: 800, route: "/checkout", dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}]], [0, 0]]] }], next: null };
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const fetchStub = async (u: string) => {
      const path = new URL(String(u), "https://genclass.dev").pathname;
      if (path.endsWith("/watch")) {
        reads++;
        return new win.Response(JSON.stringify(listStatus !== 200 ? { ok: false } : sample ? { sample: true } : answer()), { status: listStatus });
      }
      return new win.Response(JSON.stringify(chunks), { status: 200 });
    };
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    const settle = () => new Promise((r) => setTimeout(r, 120));
    await settle();
    // the Recordings view read its list once, with A only
    expect(reads).toBe(1);
    expect(doc.querySelector("#rc-body")!.textContent).toContain("/checkout");
    const W = (win as any).__gcWatch;
    const player = doc.getElementById("rc-player")!;
    const playing = () => doc.querySelector("#rc-stage iframe") !== null;
    const note = () => doc.getElementById("rc-miss")!.textContent;
    const close = () => (doc.getElementById("rc-close") as unknown as HTMLButtonElement).click();

    // A is in the list it has: no read, it plays
    expect(await W.play(A, 0)).toBe(true);
    await settle();
    expect(reads).toBe(1);
    expect(playing()).toBe(true);
    close();

    // B came after that read: the list is read again and B plays
    recs = [row(B), row(A)];
    expect(await W.play(B, 0)).toBe(true);
    await settle();
    expect(reads).toBe(2);
    expect(playing()).toBe(true);
    expect(player.classList.contains("miss")).toBe(false);
    close();

    // C is not in the list read again either: the player says so, plays nothing
    expect(await W.play(C, 0)).toBe(false);
    expect(reads).toBe(3);
    expect(player.classList.contains("on")).toBe(true);
    expect(player.classList.contains("miss")).toBe(true);
    expect(note()).toBe("This recording is not in Live Watch's list.");
    expect(playing()).toBe(false);
    close();
    expect(player.classList.contains("miss")).toBe(false);

    // the list cannot be read: said too
    listStatus = 500;
    expect(await W.play(D, 0)).toBe(false);
    expect(note()).toBe("Could not read Live Watch's list of recordings. Try again.");
    close();

    // the sample dashboard's answer ({ sample: true }, collector.ts) was read: it lists no such recording, and that is
    // what is said, not that the list could not be read
    listStatus = 200;
    sample = true;
    expect(await W.play(D, 0)).toBe(false);
    expect(note()).toBe("This recording is not in Live Watch's list.");
    close();
    sample = false;

    // a list the caller has just read (the issue's Watch the recording, src/platform/ui.ts) is used as it is
    const before = reads;
    expect(await W.play(D, 0, false, { recordings: [row(D)] })).toBe(true);
    await settle();
    expect(reads).toBe(before);
    expect(playing()).toBe(true);
    expect(player.classList.contains("miss")).toBe(false);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Recordings: the player starts on the first page of a long visit (the owner, 2026-11-30: recordings lagged)", () => {
  it("85 chunks: small reads (10 chunks) six at a time, it plays as soon as the first comes, and the timeline grows as the rest do", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000dd";
    const meta = { url: "https://shop.example/", w: 1280, h: 800, route: "/", dev: "desktop", load: 1 };
    const nodes = [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}], [4, 3, 1, "p", { id: "hello" }], [5, 4, 3, "Hello"]];
    // chunk s holds one pointer move at s seconds; the first also the copy of the page
    const chunkOf = (s: number) => ({ s, ev: s === 0 ? [["S", 0, meta, nodes, [0, 0]], ["P", 0, 1, 1]] : [["P", s * 1000, s, s]] });
    const page = (a: number, b: number) => ({ chunks: Array.from({ length: b - a }, (_, i) => chunkOf(a + i)), next: b < 85 ? b : null });
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Toronto", entry: "/", dur_ms: 84000, pages: 1, clicks: 0, flags: 0, chunks: 85, ended: 1 }], live: [], runtime: "0.3.0-beta.9" };
    const asked: string[] = [];
    let release: () => void = () => undefined;
    const later = new Promise<void>((r) => (release = r));
    const fetchStub = async (u: string) => {
      const m = String(u).match(/\/watch\/[0-9a-f]{16}\?from=(\d+)&n=(\d+)/);
      if (!m) return new win.Response(JSON.stringify(answer), { status: 200 });
      const from = Number(m[1]);
      asked.push(String(from));
      // the first page at once; the others when the test says
      if (from > 0) await later;
      return new win.Response(JSON.stringify(page(from, Math.min(85, from + Number(m[2])))), { status: 200 });
    };
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    (doc.querySelector("#rc-body tr.rc-r") as any).click();
    await new Promise((r) => setTimeout(r, 20));
    const frame = doc.querySelector("#rc-stage iframe") as any;
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && !blank.getElementById("hello"); i++) await new Promise((r) => setTimeout(r, 10));
    // six reads at once (the first done, its reader took the seventh), and it plays the first while the rest are on their way
    expect(asked.map(Number).sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50, 60]);
    expect(blank.getElementById("hello")!.textContent).toBe("Hello");
    const time = () => doc.getElementById("rc-time")!.textContent!;
    expect(time()).toMatch(/ \/ 0:09 \+$/);
    release();
    for (let i = 0; i < 50 && time().endsWith("+"); i++) await new Promise((r) => setTimeout(r, 10));
    expect(time()).toMatch(/ \/ 1:24$/);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Recordings: a fresh copy of the same page is not a page (2026-12-01)", () => {
  it("playing forward it is not rebuilt (no flash), and the timeline marks only real page loads", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000ff";
    const meta = { url: "https://shop.example/", w: 1280, h: 800, route: "/", dev: "desktop", load: 1 };
    const page = (text: string) => [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}], [4, 3, 1, "p", { id: "x" }], [5, 4, 3, text]];
    // the fresh copy says "C" only so the test can tell whether it was used (a real one matches the screen)
    const ev = [["S", 0, meta, page("A"), [0, 0]], ["M", 300, [["t", 5, "B"]]], ["S", 600, { ...meta, again: 1 }, page("C"), [0, 0]], ["P", 900, 3, 3]];
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Toronto", entry: "/", dur_ms: 900, pages: 1, clicks: 0, flags: 0, chunks: 1, ended: 1 }], live: [], runtime: "0.3.0-beta.10" };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? { chunks: [{ s: 0, ev }], next: null } : answer), { status: 200 });
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    (doc.querySelector("#rc-body tr.rc-r") as any).click();
    await new Promise((r) => setTimeout(r, 20));
    const frame = doc.querySelector("#rc-stage iframe") as any;
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && !blank.getElementById("x"); i++) await new Promise((r) => setTimeout(r, 10));
    const p = blank.getElementById("x")!;
    // played to the end at 2x: the change to "B" shows, the fresh copy was not rebuilt over it (the same element)
    for (let i = 0; i < 80 && !doc.getElementById("rc-time")!.textContent!.startsWith("0:00 / 0:00") && blank.getElementById("x")!.textContent !== "B"; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 600));
    expect(blank.getElementById("x")).toBe(p);
    expect(p.textContent).toBe("B");
    // one page load on the timeline, not two
    expect(doc.querySelectorAll("#rc-mks .mk.s").length).toBe(1);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: a screen joined late keeps its copy of the page (2026-11-30)", () => {
  it("a live chunk that arrives while the store is read waits, then plays after the copy; the screen is never blank", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#live", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000aa";
    const meta = { url: "https://shop.example/products/radar", w: 1280, h: 800, route: "/products/:id", dev: "desktop", load: 1 };
    const nodes = [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}], [4, 3, 1, "p", { id: "price" }], [5, 4, 3, "$22.68"]];
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Waterloo", entry: "/products/:id", dur_ms: 3000, pages: 1, clicks: 0, flags: 0, chunks: 2, ended: 0 }], live: [rec], runtime: "0.3.0-beta.8" };
    // the store has the copy (chunk 0) and one change (chunk 1), and answers slowly
    const store = { chunks: [{ s: 0, ev: [["S", 0, meta, nodes, [0, 0]]] }, { s: 1, ev: [["M", 100, [["t", 5, "$19.02"]]]] }], next: null };
    let releaseStore: () => void = () => undefined;
    const slow = new Promise<void>((r) => (releaseStore = r));
    const fetchStub = async (u: string) => {
      if (String(u).includes(`/watch/${rec}`)) await slow;
      return new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? store : answer), { status: 200 });
    };
    // a socket the test drives
    let socket: any = null;
    class FakeSocket {
      onopen: any;
      onmessage: any;
      onclose: any;
      onerror: any;
      readyState = 1;
      constructor() {
        socket = this;
        setTimeout(() => this.onopen && this.onopen(), 0);
      }
      send() {}
      close() {}
    }
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), FakeSocket);
    for (let i = 0; i < 50 && !doc.querySelector(".lw-tile iframe"); i++) await new Promise((r) => setTimeout(r, 10));
    const frame = doc.querySelector(".lw-tile iframe") as any;
    expect(frame).not.toBeNull();
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    // a live chunk (2) arrives over the socket while the store is still being read
    for (let i = 0; i < 50 && !socket; i++) await new Promise((r) => setTimeout(r, 10));
    socket.onmessage({ data: JSON.stringify({ t: "chunk", r: rec, s: 2, dev: "desktop", country: "CA", u: "/products/:id", ev: [["M", 200, [["t", 5, "$23.17"]]]] }) });
    await new Promise((r) => setTimeout(r, 20));
    releaseStore();
    for (let i = 0; i < 50 && !blank.getElementById("price"); i++) await new Promise((r) => setTimeout(r, 10));
    // the copy is there, and the live change played after the store's change
    expect(blank.getElementById("price")!.textContent).toBe("$23.17");
    expect(doc.querySelector(".lw-tile")!.classList.contains("nosnap")).toBe(false);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: joining a long visit reads its first page and its end, not the middle (the owner, 2026-11-30: the live view lagged)", () => {
  async function join(copyAt: number, hold?: Promise<void>, rowChunks = 120) {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#live", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000ee";
    // 120 chunks: a copy of the first page at 0 and of the next page at `copyAt`, pointer moves between
    const copy = (s: number, id: string) => ["S", s * 1000, { url: "https://shop.example/", w: 1280, h: 800, route: "/", dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}], [4, 3, 1, "p", { id }]], [0, 0]];
    const chunkOf = (s: number) => ({ s, ev: s === 0 ? [copy(0, "first")] : s === copyAt ? [copy(s, "now")] : [["P", s * 1000, s, s], ...(s % 10 === 5 ? [["C", s * 1000 + 1, s, s, 4]] : [])] });
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Waterloo", entry: "/", dur_ms: 120000, pages: 2, clicks: 12, flags: 0, chunks: rowChunks, ended: 0 }], live: [rec], runtime: "0.3.0-beta.9" };
    const asked: number[] = [];
    const fetchStub = async (u: string) => {
      const m = String(u).match(/\/watch\/[0-9a-f]{16}\?from=(\d+)&n=(\d+)/);
      if (!m) return new win.Response(JSON.stringify(answer), { status: 200 });
      const from = Number(m[1]), n = Number(m[2]);
      asked.push(from);
      // the middle of the visit waits when the test holds it
      if (hold && from >= 10 && from < 90) await hold;
      const to = Math.min(120, from + n);
      return new win.Response(JSON.stringify({ chunks: Array.from({ length: to - from }, (_, i) => chunkOf(from + i)), next: to < 120 ? to : null }), { status: 200 });
    };
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    for (let i = 0; i < 50 && !doc.querySelector("#lw-world .lw-tile iframe"); i++) await new Promise((r) => setTimeout(r, 10));
    const frame = doc.querySelector("#lw-world .lw-tile iframe") as any;
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 80 && doc.querySelector("#lw-world .lw-tile.nosnap"); i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    return { win, doc, blank, asked, tile: (doc.querySelector("#lw-world .lw-tile") as any)._t };
  }

  it("the copy in the last 30 chunks: chunks 0-9 and 90-119 only, the screen is that copy, and the clicks come from the recording's row", async () => {
    const { win, blank, asked, tile } = await join(100);
    expect(asked.sort((a, b) => a - b)).toEqual([0, 90, 100, 110]);
    expect(blank.getElementById("now")).not.toBeNull();
    expect(blank.getElementById("first")).toBeNull();
    expect(tile.seq).toBe(119);
    expect(tile.clicks).toBe(12);
    await win.happyDOM.abort();
    win.close();
  });

  it("the row a few chunks behind (115 of 120): the open last range takes two pages at once, no read after it", async () => {
    const { win, blank, asked, tile } = await join(100, undefined, 115);
    expect(asked.sort((a, b) => a - b)).toEqual([0, 85, 95, 105]);
    expect(blank.getElementById("now")).not.toBeNull();
    expect(tile.seq).toBe(119);
    await win.happyDOM.abort();
    win.close();
  });

  it("only the first copy (an older runtime on one long page): it reads back to the start, each chunk once, and plays it all", async () => {
    const { win, blank, asked, tile } = await join(-1);
    expect(blank.getElementById("first")).not.toBeNull();
    expect(tile.seq).toBe(119);
    expect(asked.sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
    await win.happyDOM.abort();
    win.close();
  });

  it("the latest copy before the tail (chunk 50): the first page shows at once, it looks back 60 chunks from the tail, never reads 10-29", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((r) => (release = r));
    const { win, blank, asked, tile } = await join(50, hold);
    // the middle is still on its way: the screen is already there, at the visit's first copy
    expect(blank.getElementById("first")).not.toBeNull();
    expect(tile.seq).toBe(9);
    release();
    for (let i = 0; i < 80 && tile.seq < 119; i++) await new Promise((r) => setTimeout(r, 10));
    expect(blank.getElementById("now")).not.toBeNull();
    expect(tile.seq).toBe(119);
    expect(asked.sort((a, b) => a - b)).toEqual([0, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: a click is named as the visitor read it (2026-11-30)", () => {
  it("a button whose name and price sit in two block children reads \"With line $22.68\", not \"With line$22.68\"", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#live", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000cc";
    const meta = { url: "https://shop.example/products/radar", w: 1280, h: 800, route: "/products/:id", dev: "desktop", load: 1 };
    const nodes = [
      [1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}],
      [4, 3, 1, "button", { id: "opt" }],
      [5, 4, 1, "span", { style: "display:block" }], [6, 5, 3, "With line"],
      [7, 4, 1, "span", { style: "display:block" }], [8, 7, 3, "$22.68"],
      [9, 3, 1, "a", { href: "/cart" }], [10, 9, 3, "Cart"], [11, 9, 1, "b", {}], [12, 11, 3, "(2)"],
    ];
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Waterloo", entry: "/products/:id", dur_ms: 3000, pages: 1, clicks: 0, flags: 0, chunks: 1, ended: 0 }], live: [rec], runtime: "0.3.0-beta.9" };
    const store = { chunks: [{ s: 0, ev: [["S", 0, meta, nodes, [0, 0]]] }], next: null };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? store : answer), { status: 200 });
    let socket: any = null;
    class FakeSocket {
      onopen: any;
      onmessage: any;
      onclose: any;
      onerror: any;
      readyState = 1;
      constructor() {
        socket = this;
        setTimeout(() => this.onopen && this.onopen(), 0);
      }
      send() {}
      close() {}
    }
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), FakeSocket);
    for (let i = 0; i < 50 && !doc.querySelector(".lw-tile iframe"); i++) await new Promise((r) => setTimeout(r, 10));
    const frame = doc.querySelector(".lw-tile iframe") as any;
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && !blank.getElementById("opt"); i++) await new Promise((r) => setTimeout(r, 10));
    for (let i = 0; i < 50 && !socket; i++) await new Promise((r) => setTimeout(r, 10));
    // follow the tile, so its activity is on the side panel
    (doc.querySelector(".lw-tile") as any).click();
    // a click on the price (its text node), then one on the cart link's inline count
    socket.onmessage({ data: JSON.stringify({ t: "chunk", r: rec, s: 1, dev: "desktop", country: "CA", u: "/products/:id", ev: [["C", 100, 300, 200, 8], ["C", 200, 900, 40, 12]] }) });
    for (let i = 0; i < 50 && !(doc.body.textContent || "").includes("Cart(2)"); i++) await new Promise((r) => setTimeout(r, 10));
    const text = doc.body.textContent || "";
    expect(text).toContain("Clicked \u201cWith line $22.68\u201d");
    expect(text).not.toContain("With line$22.68");
    // inline children stay joined, as the visitor read them
    expect(text).toContain("Clicked \u201cCart(2)\u201d");
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: the screens always fit, and Esc goes back from anywhere (the owner, 2026-11-30)", () => {
  // a dashboard with n visitors on its site (phones, tablets and desktops in turn), in an area of w x h
  async function liveWith(n: number, w: number, h: number) {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#live", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script><input id="search">` + mod.watchSections();
    // the test DOM lays nothing out: the area's size is given
    Object.defineProperty(doc.getElementById("lw-world")!, "clientWidth", { get: () => w, configurable: true });
    Object.defineProperty(doc.getElementById("lw-void")!, "clientWidth", { get: () => w, configurable: true });
    Object.defineProperty(doc.getElementById("lw-void")!, "clientHeight", { get: () => h, configurable: true });
    const kinds = [["desktop", 1440, 900], ["mobile", 390, 844], ["tablet", 820, 1180]] as const;
    const recs = Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(16, "0"));
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: n, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [], live: [], runtime: "0.3.0-beta.9" };
    const fetchStub = async () => new win.Response(JSON.stringify(answer), { status: 200 });
    let socket: any = null;
    class FakeSocket {
      onopen: any;
      onmessage: any;
      onclose: any;
      onerror: any;
      readyState = 1;
      constructor() {
        socket = this;
        setTimeout(() => this.onopen && this.onopen(), 0);
      }
      send() {}
      close() {}
    }
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), FakeSocket);
    for (let i = 0; i < 50 && !socket; i++) await new Promise((r) => setTimeout(r, 10));
    recs.forEach((rec, i) => {
      const [dev, vw, vh] = kinds[i % 3]!;
      const meta = { url: "https://shop.example/", w: vw, h: vh, route: "/", dev, load: 1 };
      socket.onmessage({ data: JSON.stringify({ t: "chunk", r: rec, s: 0, dev, country: "CA", city: "Waterloo", u: "/", ev: [["S", 0, meta, [[1, 0, 1, "html", {}], [2, 1, 1, "body", {}]], [0, 0]]] }) });
    });
    await new Promise((r) => setTimeout(r, 80));
    const box = (el: any) => {
      const scr = el.querySelector(".lw-screen");
      const phone = el.getAttribute("data-dev") === "mobile";
      const small = el.classList.contains("small");
      // the frame: padding and border, the address bar (left out when small), the caption
      const height = parseFloat(scr.style.height) + (phone ? 18 : 12) + 2 + (small ? 0 : 26) + 26;
      return { left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), height, screenH: parseFloat(scr.style.height) };
    };
    return { win, doc, recs, box, socket };
  }

  it("1, 6 and 30 visitors: every screen is inside the area, none overlaps, and the screens fill it", async () => {
    for (const n of [1, 6, 30]) {
      const { win, doc, box } = await liveWith(n, 1200, 700);
      const all = [...doc.querySelectorAll(".lw-tile")].map(box);
      expect(all.length).toBe(n);
      for (const b of all) {
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.top).toBeGreaterThanOrEqual(0);
        expect(b.left + b.width).toBeLessThanOrEqual(1200);
        expect(b.top + b.height).toBeLessThanOrEqual(700);
      }
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) {
          const a = all[i]!, b = all[j]!;
          const apart = a.left + a.width <= b.left || b.left + b.width <= a.left || a.top + a.height <= b.top || b.top + b.height <= a.top;
          expect(apart).toBe(true);
        }
      // as large as fits: one desktop fills most of the area, 30 are still screens one can read at a glance
      if (n === 1) expect(all[0]!.width).toBeGreaterThan(900);
      if (n === 30) expect(all[0]!.screenH).toBeGreaterThanOrEqual(64);
      // nothing to drag, zoom or map
      expect(doc.getElementById("lw-in")).toBeNull();
      expect(doc.getElementById("lw-fit")).toBeNull();
      expect(doc.querySelector(".lw-mini")).toBeNull();
      await win.happyDOM.abort();
      win.close();
    }
  });

  it("following: the one screen alone beside the panel; the arrows go to the next and previous; Esc goes back wherever the focus is, but not while typing", async () => {
    const { win, doc, box } = await liveWith(3, 1200, 700);
    const tiles = [...doc.querySelectorAll(".lw-tile")] as any[];
    tiles[0].click();
    const v = doc.getElementById("lw-void")!;
    expect(v.classList.contains("following")).toBe(true);
    expect(doc.getElementById("lw-pos")!.textContent).toBe("1 of 3");
    // beside the 300 px panel, and large
    const b = box(tiles[0]);
    expect(b.left + b.width).toBeLessThanOrEqual(1200 - 300);
    expect(b.width).toBeGreaterThan(700);
    // the focus on the page, not on Live Watch: the arrow still goes to the next visitor
    (doc.body as any).focus();
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(doc.getElementById("lw-pos")!.textContent).toBe("2 of 3");
    expect(tiles[1].classList.contains("focus")).toBe(true);
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(doc.getElementById("lw-pos")!.textContent).toBe("3 of 3");
    // typing in a field: Esc is that field's
    const search = doc.getElementById("search") as any;
    search.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(v.classList.contains("following")).toBe(true);
    // anywhere else: back to everyone, the screen they followed keeps the keyboard
    doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(v.classList.contains("following")).toBe(false);
    expect(doc.activeElement).toBe(tiles[2]);
    // the keyboard alone: Enter on a screen follows it, the Everyone button goes back
    tiles[1].dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(v.classList.contains("following")).toBe(true);
    (doc.getElementById("lw-all") as any).click();
    expect(v.classList.contains("following")).toBe(false);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: 30 visitors changing pages stay counted and the rows stay still (30 visitors on genclass.dev, 2026-12-04)", () => {
  async function dash(n: number) {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#live", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    Object.defineProperty(doc.getElementById("lw-world")!, "clientWidth", { get: () => 1600, configurable: true });
    Object.defineProperty(doc.getElementById("lw-void")!, "clientWidth", { get: () => 1600, configurable: true });
    Object.defineProperty(doc.getElementById("lw-void")!, "clientHeight", { get: () => 800, configurable: true });
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: n, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [], live: [], runtime: "0.3.0-beta.11" };
    const fetchStub = async () => new win.Response(JSON.stringify(answer), { status: 200 });
    let socket: any = null;
    class FakeSocket {
      onopen: any;
      onmessage: any;
      onclose: any;
      onerror: any;
      readyState = 1;
      constructor() {
        socket = this;
        setTimeout(() => this.onopen && this.onopen(), 0);
      }
      send() {}
      close() {}
    }
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), FakeSocket);
    for (let i = 0; i < 50 && !socket; i++) await new Promise((r) => setTimeout(r, 10));
    const copy = (at: number, id: string) => ["S", at, { url: "https://shop.example/" + id, w: 1440, h: 900, route: "/" + id, dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}], [2, 1, 1, "body", {}], [3, 2, 1, "p", { id }]], [0, 0]];
    const send = (rec: string, s: number, ev: any[]) => socket.onmessage({ data: JSON.stringify({ t: "chunk", r: rec, s, dev: "desktop", country: "CA", city: "Waterloo", u: "/", ev }) });
    const recs = Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(16, "0"));
    for (const rec of recs) send(rec, 0, [copy(0, "home")]);
    await new Promise((r) => setTimeout(r, 60));
    return { win, doc, recs, send, copy };
  }

  it("a page's leave that comes in the chunk before the next page's copy never marks a visitor still browsing as gone", async () => {
    const { win, doc, recs, send, copy } = await dash(30);
    expect(doc.getElementById("lw-count")!.textContent).toBe("30");
    // each visitor opens the next page: the leave at the end of chunk 1 (900 ms after its first event), the next
    // page's copy in chunk 2 at once after it, as the browser sends them
    for (const rec of recs) {
      send(rec, 1, [["P", 1000, 10, 10], ["X", 1900]]);
      send(rec, 2, [copy(2050, "product")]);
    }
    await new Promise((r) => setTimeout(r, 1200));
    // all 30 still on the site, the count says so, and every screen shows the new page
    expect(doc.getElementById("lw-count")!.textContent).toBe("30");
    expect(doc.getElementById("lw-split")!.textContent).toContain("30 desktop");
    expect(doc.querySelectorAll(".lw-tile:not(.gone)").length).toBe(30);
    await win.happyDOM.abort();
    win.close();
  });

  it("a later chunk never plays before what an earlier one still has waiting: a screen's events land in order", async () => {
    const { win, doc, recs, send } = await dash(1);
    const tile = doc.querySelector(".lw-tile") as any;
    // a page change 600 ms into chunk 1, then chunk 2 with the next one at once: chunk 1's plays first
    send(recs[0]!, 1, [["P", 1000, 5, 5], ["U", 1600, "/products/:id"]]);
    send(recs[0]!, 2, [["U", 1700, "/cart"]]);
    expect(tile.querySelector(".lw-url").textContent).toBe("/cart");
    await new Promise((r) => setTimeout(r, 700));
    expect(tile.querySelector(".lw-url").textContent).toBe("/cart");
    await win.happyDOM.abort();
    win.close();
  });

  it("a screen pressed stays where it is while others arrive; the click follows the screen that was pressed", async () => {
    const { win, doc, send, copy } = await dash(5);
    const first = doc.querySelector(".lw-tile") as any;
    const at = { left: first.style.left, top: first.style.top, width: first.style.width };
    first.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    // ten more visitors arrive while the button is down: the rows hold still
    for (let i = 0; i < 10; i++) send((100 + i).toString(16).padStart(16, "0"), 0, [copy(0, "home")]);
    await new Promise((r) => setTimeout(r, 80));
    expect({ left: first.style.left, top: first.style.top, width: first.style.width }).toEqual(at);
    // the button comes up over the gap between screens: the click still follows the one pressed
    win.dispatchEvent(new win.PointerEvent("pointerup", { bubbles: true, button: 0 }));
    doc.getElementById("lw-world")!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    expect(doc.getElementById("lw-void")!.classList.contains("following")).toBe(true);
    expect(first.classList.contains("focus")).toBe(true);
    // back to everyone: all 15 laid out, the first one moved to its place among them
    doc.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 40));
    expect(doc.querySelectorAll(".lw-tile").length).toBe(15);
    expect(first.style.width).not.toBe(at.width);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: a stylesheet the recording carries is played from its text (2026-11-30)", () => {
  it("the text on the first page, the key on the next: both become a <style> with url()s against the sheet's own address", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000bb";
    const css = '.hero { background: url("img/hero.png"); }\n@font-face { font-family: Inter; src: url("../media/inter.woff2"); }';
    const base = "https://shop.example/_next/static/chunks/a.css";
    const page = (n: number, a: Record<string, unknown>) => [
      [1, 0, 1, "html", {}],
      [2, 1, 1, "head", {}],
      [3, 2, 1, "link", { rel: "stylesheet", href: "/_next/static/chunks/a.css", ":cssbase": base, ...a }],
      [4, 1, 1, "body", {}],
      [5, 4, 1, "p", { id: `page${n}` }],
    ];
    const meta = (path: string) => ({ url: `https://shop.example${path}`, w: 1280, h: 800, route: path, dev: "desktop", load: 1 });
    const ev = [
      ["S", 0, meta("/"), page(1, { ":css": css, ":csskey": "k1" }), [0, 0]],
      ["S", 300, meta("/products"), page(2, { ":cssref": "k1" }), [0, 0]],
    ];
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Toronto", entry: "/", dur_ms: 3000, pages: 2, clicks: 0, flags: 0, chunks: 1, ended: 1 }], live: [], runtime: "0.3.0-beta.9" };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? { chunks: [{ s: 0, ev }], next: null } : answer), { status: 200 });
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    (doc.querySelector("#rc-body tr.rc-r") as any).click();
    await new Promise((r) => setTimeout(r, 30));
    const frame = doc.querySelector("#rc-stage iframe") as any;
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && !blank.getElementById("page1"); i++) await new Promise((r) => setTimeout(r, 10));
    const want = '.hero { background: url("https://shop.example/_next/static/chunks/img/hero.png"); }\n@font-face { font-family: Inter; src: url("https://shop.example/_next/static/media/inter.woff2"); }';
    const sheet1 = blank.querySelector("style[data-gc-sheet]")!;
    expect(sheet1.textContent).toBe(want);
    expect(sheet1.getAttribute("data-gc-sheet")).toBe("https://shop.example/_next/static/chunks/a.css");
    expect(blank.querySelector("link")).toBeNull();
    // the next page names it by key
    for (let i = 0; i < 60 && !blank.getElementById("page2"); i++) await new Promise((r) => setTimeout(r, 25));
    expect(blank.getElementById("page2")).not.toBeNull();
    expect(blank.querySelector("style[data-gc-sheet]")!.textContent).toBe(want);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: turning it on from the dashboard (LIVE-WATCH.md section 7)", () => {
  it("an app with no recordings gets the one line and a prompt for its coding agent, with its own key", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/dashboard/0123456789abcdef0123456789abcdef#recordings", settings: { disableIframePageLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv"}</script>` + mod.watchSections();
    const answer = { plan: { id: "free", name: "Free", live_watch: false, limit: 5, used: 0, resets: "2026-12-01T00:00:00.000Z" }, upgrade: { plan: "Solo Dev", trial_days: 7, limit: 5000, url: "/account/billing" }, recordings: [], live: null, runtime: "0.3.0-beta.8" };
    const fetchStub = async () => new win.Response(JSON.stringify(answer), { status: 200 });
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: () => void) => setTimeout(() => f(), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    const setup = doc.querySelector(".rc-setup")!;
    expect(setup.textContent).toContain("No visits recorded yet");
    expect(setup.textContent).toContain("Setup turns recording on, so visits show here once people open your live site (localhost only with telemetry: true).");
    const prompt = setup.querySelector("[data-copy]")!.getAttribute("data-copy")!;
    expect(prompt).toContain("watch: true");
    expect(prompt).toContain("gc_abcdefghijklmnopqrstuv");
    expect(prompt).toContain("runtime.watch.start()");
    expect(setup.querySelector("pre")!.textContent).toContain('GenClass.init({ token: "gc_abcdefghijklmnopqrstuv", watch: true })');
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: the city on a recording", () => {
  it("keeps Cloudflare's city name and drops anything that is not one", () => {
    expect(cityOf("Toronto")).toBe("Toronto");
    expect(cityOf("  S\u00e3o Paulo ")).toBe("S\u00e3o Paulo");
    expect(cityOf("Saint-Jean-sur-Richelieu")).toBe("Saint-Jean-sur-Richelieu");
    expect(cityOf("Coeur d'Alene")).toBe("Coeur d'Alene");
    expect(cityOf("\u6771\u4eac")).toBe("\u6771\u4eac");
    for (const bad of [undefined, null, 5, "", "   ", "<img src=x>", "a\nb", "x".repeat(65), "Toronto; DROP TABLE"]) expect(cityOf(bad)).toBeNull();
  });
});

describe("Live Watch: no recording where it needs the visitor's consent (the owner, 2026-11-30)", () => {
  it("the sample visitors live where visits are recorded, never in Quebec or Europe", () => {
    const lists = WATCH_JS.match(/country: \[[^\]]+\]|city: \[[^\]]+\]|place: \[[^\]]+\]/g) ?? [];
    expect(lists.length).toBe(3);
    const said = lists.join(" ");
    const codes = [...said.matchAll(/"(?:[^"]+, )?([A-Z]{2})"/g)].map((m) => m[1]);
    expect(codes.length).toBe(11);
    for (const c of codes) expect(["CA", "US"]).toContain(c);
    expect(said).not.toMatch(/Montr|Qu\u00e9bec|Quebec|Laval|Gatineau/);
  });

  it("Quebec, the EU, the EEA, the UK, Switzerland and an unknown place: the check says no and a chunk is not stored", async () => {
    const { env: e, sql, r2: b } = env();
    const p = await createProject(e.DB!, "Shop", now());
    const no = [
      { country: "CA", regionCode: "QC", city: "Montr\u00e9al" },
      { country: "FR", city: "Paris" },
      { country: "DE" },
      { country: "GB", regionCode: "ENG" },
      { country: "CH" },
      { country: "NO" },
      { country: "XX" },
      { country: "T1" },
      { city: "Somewhere" },
    ];
    for (const cf of no) {
      expect(await ok(e, p.token, cf), JSON.stringify(cf)).toEqual({ rec: false, live: false, reason: "region" });
      const r = await chunk(e, p.token, { cf });
      expect(r, JSON.stringify(cf)).toEqual({ status: 200, body: { ok: true, rec: false, reason: "region" } });
    }
    expect(sql.rows("SELECT * FROM watch_recordings")).toEqual([]);
    expect([...b.objects.keys()].filter((k) => k.startsWith("watch/"))).toEqual([]);
    // elsewhere in Canada, and outside those places, a visit is recorded as before
    expect(await ok(e, p.token, { country: "CA", regionCode: "ON" })).toEqual({ rec: true, live: false });
    expect((await chunk(e, p.token, { cf: { country: "CA", regionCode: "ON", city: "Toronto" } })).status).toBe(202);
    expect((await chunk(e, p.token, { rec: REC(2), cf: { country: "US", regionCode: "CA" } })).status).toBe(202);
    expect(sql.rows("SELECT rec, country, city FROM watch_recordings ORDER BY rec")).toEqual([
      { rec: REC(1), country: "CA", city: "Toronto" },
      { rec: REC(2), country: "US", city: null },
    ]);
  });
});

describe("Recordings: a row says what its problems were (the owner, 2026-12-02: \"12 problems, but what are they?\")", () => {
  it("the most frequent first, as text; a visit not read yet keeps its count; the timeline's flag says what it was", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "00000000000000f1";
    const meta = { url: "https://shop.example/", w: 1280, h: 800, route: "/", dev: "desktop", load: 1 };
    const ev = [
      ["S", 0, meta, [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}]], [0, 0]],
      ["F", 400, "error", { m: "TypeError: x is not a function", s: "app.js:120" }],
      ["F", 600, "finding", { d: "stale", w: "GET /api/search was answered." }],
      ["F", 700, "error"],
      ["P", 900, 3, 3],
    ];
    const base = { started: new Date().toISOString(), last_at: new Date().toISOString(), device: "desktop", country: "CA", city: "Toronto", entry: "/checkout", dur_ms: 900, pages: 1, clicks: 0, chunks: 1, ended: 1 };
    const problems = [
      { kind: "error", what: "TypeError: x is not a function (app.js:120)", named: true, count: 8 },
      { kind: "rage", what: "Rage click on \u201cPay <b>now</b>\u201d", named: true, count: 1 },
      { kind: "finding", what: "GenClass finding", named: false, count: 2 },
      { kind: "error", what: "JavaScript error", named: false, count: 1 },
    ];
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 2, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ ...base, rec, flags: 12, problems }, { ...base, rec: "00000000000000f2", flags: 13 }], live: [] };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? { chunks: [{ s: 0, ev }], next: null } : answer), { status: 200 });
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    const rows = [...doc.querySelectorAll("#rc-body tr.rc-r")];
    expect(rows).toHaveLength(2);
    expect([...rows[0]!.querySelectorAll(".rc-what li")].map((li) => li.textContent)).toEqual(["8\u00d7 TypeError: x is not a function (app.js:120)", "Rage click on \u201cPay <b>now</b>\u201d", "2 GenClass findings", "and 1 more"]);
    expect(rows[0]!.querySelector(".rc-what b")).toBeNull();
    expect(rows[0]!.querySelector(".bdg")!.textContent).toBe("12 problems");
    // not read yet: the count alone, as before
    expect(rows[1]!.querySelector(".rc-what")).toBeNull();
    expect(rows[1]!.querySelector(".bdg")!.textContent).toBe("13 problems");
    (rows[0] as any).click();
    await new Promise((r) => setTimeout(r, 20));
    const frame = doc.querySelector("#rc-stage iframe") as any;
    Object.defineProperty(frame, "contentDocument", { value: win.document.implementation.createHTMLDocument(""), configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && doc.querySelectorAll("#rc-mks .mk.f").length < 3; i++) await new Promise((r) => setTimeout(r, 10));
    expect([...doc.querySelectorAll("#rc-mks .mk.f")].map((m) => m.getAttribute("title"))).toEqual(["JS error: TypeError: x is not a function (app.js:120)", "GenClass finding: Stale response: GET /api/search was answered.", "JS error"]);
    await win.happyDOM.abort();
    win.close();
  });
});

describe("Live Watch: whose visit, on genclass.dev's own dashboard (migration 0030, src/self.ts)", () => {
  /** GenClass's own app (SELF_TOKEN) in its owner's account, and two customers signed in beside it. */
  async function own() {
    const { env: e, sql, r2: b } = env();
    const { cookie, app } = await proApp(e, sql);
    e.SELF_TOKEN = app.token;
    const bo = await signedIn(e, "bo@example.com"), cy = await signedIn(e, "cy@example.com");
    const say = (who: { cookie: string } | null, rec: unknown, origin?: string) => call(e, "POST", "/api/account/self-watch", { body: { rec }, cookie: who?.cookie, origin });
    const pairs = () => sql.rows("SELECT rec, account_id FROM watch_accounts ORDER BY rec");
    const keys = () => [...b.objects.keys()].filter((k) => k.startsWith("watch/")).sort();
    return { e, sql, app, owner: cookie, bo, cy, say, pairs, keys };
  }

  it("the page's POST keeps which account a recording is: signed in, our origin, a recording's id; the first to say so", async () => {
    const { e, sql, app, bo, cy, say, pairs } = await own();
    expect((await say(null, REC(1))).status).toBe(401);
    expect((await say(bo, REC(1), "https://evil.example")).status).toBe(403);
    expect((await call(e, "GET", "/api/account/self-watch", { cookie: bo.cookie })).status).toBe(405);
    for (const bad of ["", "nope", REC(1).toUpperCase(), `${REC(1)}0`, 7, null]) expect((await say(bo, bad)).status, String(bad)).toBe(400);
    expect(pairs()).toEqual([]);
    const ok = await say(bo, REC(1));
    expect(ok.status).toBe(204);
    expect(await ok.text()).toBe("");
    expect(sql.rows("SELECT * FROM watch_accounts")).toEqual([{ token: app.token, rec: REC(1), account_id: bo.account.id, at: now().toISOString() }]);
    // said again, by them or by someone else: the same answer, and the first row stays as it is
    const first = now().toISOString();
    setNow(new Date(now().getTime() + 60_000));
    expect((await say(bo, REC(1))).status).toBe(204);
    expect((await say(cy, REC(1))).status).toBe(204);
    expect(sql.rows("SELECT * FROM watch_accounts")).toEqual([{ token: app.token, rec: REC(1), account_id: bo.account.id, at: first }]);
    expect((await say(cy, REC(2))).status).toBe(204);
    expect(pairs()).toEqual([{ rec: REC(1), account_id: bo.account.id }, { rec: REC(2), account_id: cy.account.id }]);
  });

  it("a collector without SELF_TOKEN (one you host yourself) has no such route and keeps nothing", async () => {
    const { env: e, sql } = env();
    const s = await signedIn(e);
    expect((await call(e, "POST", "/api/account/self-watch", { body: { rec: REC(1) }, cookie: s.cookie })).status).toBe(404);
    e.SELF_TOKEN = "not-an-app-key";
    expect((await call(e, "POST", "/api/account/self-watch", { body: { rec: REC(1) }, cookie: s.cookie })).status).toBe(404);
    expect(sql.rows("SELECT * FROM watch_accounts")).toEqual([]);
  });

  it(`an account pairs at most ${PAIRS_A_DAY} recordings a day; the answer stays 204`, async () => {
    const { sql, app, bo, cy, say } = await own();
    const count = (id: string) => sql.rows("SELECT COUNT(*) AS n FROM watch_accounts WHERE account_id = ?", id)[0]!.n;
    for (let i = 0; i < PAIRS_A_DAY; i++) sql.db.prepare("INSERT INTO watch_accounts (token, rec, account_id, at) VALUES (?, ?, ?, ?)").run(app.token, `f${String(i).padStart(15, "0")}`, bo.account.id, now().toISOString());
    expect((await say(bo, REC(1))).status).toBe(204);
    expect(count(bo.account.id)).toBe(PAIRS_A_DAY);
    // someone else is not held back by it, and a day later neither are they
    expect((await say(cy, REC(1))).status).toBe(204);
    expect(count(cy.account.id)).toBe(1);
    setNow(new Date(now().getTime() + 86_400_000 + 1000));
    expect((await say(bo, REC(2))).status).toBe(204);
    expect(count(bo.account.id)).toBe(PAIRS_A_DAY + 1);
  });

  it("a pairing goes with its recording: deleted in the dashboard, past its days, never arrived", async () => {
    const { e, app, owner, bo, say, pairs } = await own();
    await chunk(e, app.token, { rec: REC(1) });
    await chunk(e, app.token, { rec: REC(2) });
    for (const r of [1, 2, 3]) expect((await say(bo, REC(r))).status).toBe(204); // the third recording never arrives
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}/watch/${REC(2)}`, { cookie: owner })).status).toBe(204);
    expect(pairs().map((p) => p.rec)).toEqual([REC(1), REC(3)]);
    await e.DB!.prepare("UPDATE watch_recordings SET last_at = ? WHERE rec = ?").bind(new Date(now().getTime() - (RECORDING_DAYS + 1) * 86_400_000).toISOString(), REC(1)).run();
    expect(await watchRetention(e.DB!, e.BUCKET, now())).toBe(1);
    expect(pairs().map((p) => p.rec)).toEqual([REC(3)]);
    setNow(new Date(now().getTime() + (RECORDING_DAYS + 3) * 86_400_000));
    await watchRetention(e.DB!, e.BUCKET, now());
    expect(pairs()).toEqual([]);
  });

  it("a deleted account takes its own visits with it: their recordings, chunks and pairings; nobody else's", async () => {
    const { e, sql, app, owner, bo, cy, say, pairs, keys } = await own();
    for (const r of [1, 2, 3, 4]) await chunk(e, app.token, { rec: REC(r) });
    await say(bo, REC(1));
    await say(bo, REC(2));
    await say(cy, REC(3)); // REC(4): a visit of someone signed out, or before this change
    expect(keys()).toHaveLength(4);
    const gone = await call(e, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: bo.cookie });
    expect(gone.status).toBeLessThan(300);
    expect(sql.rows("SELECT rec FROM watch_recordings ORDER BY rec")).toEqual([{ rec: REC(3) }, { rec: REC(4) }]);
    expect(keys()).toEqual([chunkKey(app.token, REC(3), 0), chunkKey(app.token, REC(4), 0)]);
    expect(pairs()).toEqual([{ rec: REC(3), account_id: cy.account.id }]);
    // GenClass's own app deleted: its recordings and every pairing under it
    expect((await call(e, "DELETE", `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie: owner })).status).toBe(204);
    expect(sql.rows("SELECT rec FROM watch_recordings")).toEqual([]);
    expect(pairs()).toEqual([]);
    expect(keys()).toEqual([]);
  });
});
