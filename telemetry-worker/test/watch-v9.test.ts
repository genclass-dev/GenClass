// Live Watch and recordings on plans.json version 9's plans (test/fixtures/plans-v9.json): a plan without the
// entitlement `live_watch` and with 5 recordings a month (src/watch.ts; docs/runtime/LIVE-WATCH.md sections 4 and 5).
// Version 10 (2026-12-04) gives Free Live Watch and 5,000 recordings (test/watch.test.ts); the code still reads both
// from the plan file, and these tests keep the mechanics: the month's limit refuses a new recording and stores
// nothing, live forwarding only on a plan with Live Watch, and Live Watch answers 402 with the trial.
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { chunkKey, resetWatchCaches, type RoomNamespace } from "../src/watch.js";
import { bucket, call, createApp, now, ORIGIN, resetClock, setNow, setPlan, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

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

describe("Live Watch on plans.json version 9's plans: Free without live_watch, 5 recordings a month (LIVE-WATCH.md sections 4 and 5)", () => {
  it("Free keeps 5 recordings a month: the 6th is refused and not stored; the next month starts again", async () => {
    const { env: e, r2: b } = env();
    const p = await createProject(e.DB!, "Shop", now());
    for (let i = 1; i <= 5; i++) expect((await chunk(e, p.token, { rec: REC(i) })).body).toMatchObject({ rec: true });
    // a second chunk of a recording already kept is fine
    expect((await chunk(e, p.token, { rec: REC(3), s: 1 })).body).toMatchObject({ rec: true });
    expect(await chunk(e, p.token, { rec: REC(6) })).toEqual({ status: 200, body: { ok: true, rec: false, reason: "limit" } });
    expect(b.objects.has(chunkKey(p.token, REC(6), 0))).toBe(false);
    resetWatchCaches();
    expect(await ok(e, p.token)).toEqual({ rec: false, live: false });
    setNow(new Date("2026-11-01T00:00:05Z"));
    resetWatchCaches();
    expect(await ok(e, p.token)).toEqual({ rec: true, live: false });
    expect((await chunk(e, p.token, { rec: REC(7) })).body).toMatchObject({ rec: true });
  });

  it("forwards chunks live only on a plan with Live Watch and only while someone watches", async () => {
    const idle = rooms(0);
    const { env: e, sql } = env({ WATCH: idle.ns });
    const free = await createProject(e.DB!, "Free shop", now());
    expect((await chunk(e, free.token)).body.live).toBe(false);
    expect(idle.asked).toEqual([]);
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
  });

  it("Free: its recordings and how many are left; Live Watch answers 402 with the trial", async () => {
    const { env: e } = env({ WATCH: rooms(1).ns });
    const { cookie } = await signedIn(e);
    const app = await createApp(e, cookie);
    await chunk(e, app.token);
    const list = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch`, { cookie })).json()) as any;
    expect(list.plan).toMatchObject({ id: "free", live_watch: false, limit: 5, used: 1 });
    expect(list.upgrade).toMatchObject({ plan: "Solo Dev", trial_days: 7, limit: 5000 });
    expect(list.live).toBeNull();
    const sock = await call(e, "GET", `/api/account/projects/${app.id}/watch/live`, { cookie, headers: { upgrade: "websocket" } });
    expect(sock.status).toBe(402);
    expect(await sock.json()).toMatchObject({ trial_days: 7 });
  });
});
