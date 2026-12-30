import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { csvCell, decodeCursor, encodeCursor, forgetExports } from "../src/export.js";
import { resetOwnerCache } from "../src/paid.js";
import { longRetention, planRetention } from "../src/plans.js";
import { call, cliToken, createApp, detection, now, resetClock, sendBatch, setNow, setPlan, setup, signedIn } from "./account-helpers.js";

// On the plans as they were before 2026-10-19 (test/fixtures/plans-two-paid.json), where Free has neither export nor
// forwarding, so the paid-only paths stay tested. With the real plans (test/plans.test.ts) every plan has both.
vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-two-paid.json")).default }));

// Export (src/export.ts) and plan-aware retention (src/plans.ts): every event of an owned app as JSONL or CSV from the
// stored R2 batches, paid plans only, by browser session or export key, never another app's events; the daily sweep
// keeps what each plan allows and never shortens what existing projects had.

const LIVE = { STRIPE_SECRET_KEY: "sk_test_fake" };
const DAY = 86_400_000;

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
});

async function proApp(plan = "pro") {
  const t = setup(LIVE);
  const a = await signedIn(t.env);
  setPlan(t.sql, a.account.id, plan);
  const app = await createApp(t.env, a.cookie, "Shop");
  return { ...t, ...a, app };
}

const lines = async (r: Response) => (await r.text()).split("\n").filter(Boolean);

describe("export: GET /api/account/projects/<id>/events", () => {
  it("Free is refused with a link to the plans; signed-out and command line sessions are refused", async () => {
    const t = await proApp("free");
    const r = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { cookie: t.cookie });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: "export is part of the Pro and Custom plans; see https://genclass.dev/account/billing" });
    expect((await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, {})).status).toBe(401);
    const bearer = await cliToken(t.env, t.cookie);
    const cli = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { bearer, origin: null });
    expect(cli.status).toBe(403);
    expect(((await cli.json()) as any).error).toMatch(/command line session cannot read the export/);
    // Free has no dashboard: the app's page is locked, with no export form
    const html = await (await call(t.env, "GET", `/account/apps/${t.app.id}`, { cookie: t.cookie })).text();
    expect(html).toContain("This app's plan has no dashboard.");
    expect(html).not.toContain('id="exf"');
  });

  it("JSONL: every event of the app's batches, as the collector stored them; a Pro app's batches are kept under export/", async () => {
    const t = await proApp();
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0, host: "shop.example", route: "/" }]);
    await sendBatch(t.env, t.app.token, detection("duplicate", "/checkout"), { sid: "dddddddddddd" });
    const copies = [...t.r2.objects.keys()].filter((k) => k.startsWith("export/"));
    expect(copies).toHaveLength(2);
    for (const k of copies) expect(k).toMatch(new RegExp(`^export/${t.app.token}/t=2026-10-13T12:00:00\\.000Z/u-\\d+\\.jsonl\\.gz$`));
    // D1 has the day, for the sweep, and no row per batch
    expect(t.sql.rows("SELECT token, received, key FROM event_batches")).toEqual([{ token: t.app.token, received: "2026-10-13T00:00:00.000Z", key: `export/${t.app.token}/t=2026-10-13` }]);
    const r = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events?from=2026-10-13&to=2026-10-14`, { cookie: t.cookie });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(r.headers.get("content-disposition")).toBe(`attachment; filename="genclass-${t.app.id}-2026-10-13-2026-10-14.jsonl"`);
    expect(r.headers.get("x-genclass-next-cursor")).toBeNull();
    const got = (await lines(r)).map((l) => JSON.parse(l));
    expect(got).toHaveLength(3);
    expect(got[0]).toMatchObject({ sid: "cccccccccccc", runtime: "0.3.0", model: "0.2.0", receivedAt: now().toISOString(), token: t.app.token, event: { t: "session", host: "shop.example" } });
    expect(got.map((x) => x.event.t)).toEqual(["session", "decision", "detect"]);
  });

  it("CSV: a header, one row per event, formulas defused; pages of `limit` batches follow the cursor", async () => {
    const t = await proApp();
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0, host: "shop.example", route: "=HYPERLINK(\"x\")" }]);
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0, host: "shop.example", route: "/b" }], { sid: "dddddddddddd" });
    const p1 = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events?format=csv&limit=1`, { cookie: t.cookie });
    expect(p1.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const cursor = p1.headers.get("x-genclass-next-cursor")!;
    expect(cursor).toBeTruthy();
    expect(p1.headers.get("link")).toBe(`</api/account/projects/${t.app.id}/events?format=csv&limit=1&cursor=${cursor}>; rel="next"`);
    const rows1 = (await p1.text()).split("\r\n").filter(Boolean);
    expect(rows1[0]).toBe("received_at,session,runtime,model,country,type,seq,route,trigger,diagnosis,event");
    expect(rows1[1]).toContain(`"'=HYPERLINK(""x"")"`);
    const p2 = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events?format=csv&limit=1&cursor=${cursor}`, { cookie: t.cookie });
    const rows2 = (await p2.text()).split("\r\n").filter(Boolean);
    expect(rows2).toHaveLength(1);
    expect(rows2[0]).toContain(",/b,");
    expect(p2.headers.get("x-genclass-next-cursor")).toBeNull();
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(decodeCursor(encodeCursor({ received: "2026-10-13T12:00:00.000Z", key: "k" }))).toEqual({ received: "2026-10-13T12:00:00.000Z", key: "k" });
    expect(decodeCursor("!!")).toBe("bad");
  });

  it("export keys: made in the browser, shown once, read only this account's apps, and stop at once when revoked", async () => {
    const t = await proApp();
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0 }]);
    const made = await call(t.env, "POST", "/api/account/export-keys", { body: { label: "warehouse" }, cookie: t.cookie });
    expect(made.status).toBe(201);
    const { id, key } = (await made.json()) as any;
    expect(key).toMatch(/^gce_[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(t.sql.rows("SELECT * FROM export_keys"))).not.toContain(key);
    const r = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { bearer: key, origin: null });
    expect(r.status).toBe(200);
    expect(await lines(r)).toHaveLength(1);
    expect(t.sql.rows("SELECT last_used FROM export_keys")).toEqual([{ last_used: now().toISOString() }]);
    // another account's app: not found with this key
    const b = await signedIn(t.env, "bob@example.com");
    setPlan(t.sql, b.account.id, "pro");
    const bobApp = await createApp(t.env, b.cookie, "Bob's");
    expect((await call(t.env, "GET", `/api/account/projects/${bobApp.id}/events`, { bearer: key, origin: null })).status).toBe(404);
    // listing never shows the key; revoking needs the browser and our Origin
    expect(JSON.stringify(await (await call(t.env, "GET", "/api/account/export-keys", { cookie: t.cookie })).json())).not.toContain(key);
    expect((await call(t.env, "DELETE", `/api/account/export-keys/${id}`, { cookie: t.cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(t.env, "DELETE", `/api/account/export-keys/${id}`, { cookie: t.cookie })).status).toBe(204);
    expect((await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { bearer: key, origin: null })).status).toBe(401);
    // Free cannot make one
    const c = await signedIn(t.env, "cy@example.com");
    expect((await call(t.env, "POST", "/api/account/export-keys", { body: {}, cookie: c.cookie })).status).toBe(403);
  });

  it("never another app's events, even when an index row points at another app's batch", async () => {
    const t = await proApp();
    const other = await createApp(t.env, t.cookie, "Other");
    await sendBatch(t.env, other.token, [{ t: "session", seq: 0, host: "other.example" }]);
    const [key] = [...t.r2.objects.keys()].filter((k) => k.startsWith(`export/${other.token}/`));
    t.sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 1)").run(t.app.token, now().toISOString(), key!);
    // nor when a listed name points there, or when an app's prefix is the start of another's
    t.r2.objects.set(`export/${t.app.token}/t=${now().toISOString()}/ref/${[...t.r2.objects.keys()].find((k) => k.startsWith("events/"))!.split("/").slice(2).join("/")}`, new Uint8Array(0));
    const r = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { cookie: t.cookie });
    expect(r.headers.get("x-genclass-batches")).toBe("2");
    expect(await lines(r)).toEqual([]);
  });

  it("an app's extra key (migration 0022, a merged app): its batches are exported with the app's own; a key that is still another app's is not", async () => {
    const t = await proApp();
    const OLD = "gc_OLDKEYOLDKEYOLDKEYOLDK";
    t.sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(OLD, t.app.token, now().toISOString());
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0, host: "shop.example", route: "/" }]);
    await sendBatch(t.env, OLD, [{ t: "session", seq: 0, host: "shop.example", route: "/pricing" }], { sid: "dddddddddddd" });
    const r = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { cookie: t.cookie });
    expect(r.headers.get("x-genclass-batches")).toBe("2");
    const got = (await lines(r)).map((l) => JSON.parse(l));
    expect(got.map((x) => [x.token, x.event.route])).toEqual([[t.app.token, "/"], [OLD, "/pricing"]]);
    // an extra key that is another app's own key counts on that app (canonicalToken), so its events never come here,
    // even when an index row points at its batch
    const other = await createApp(t.env, t.cookie, "Other");
    t.sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(other.token, t.app.token, now().toISOString());
    await sendBatch(t.env, other.token, [{ t: "session", seq: 0, host: "other.example", route: "/other" }], { sid: "eeeeeeeeeeee" });
    const [row] = t.sql.rows("SELECT key FROM event_batches WHERE token = ?", other.token);
    t.sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 1)").run(t.app.token, now().toISOString(), String(row!.key));
    const again = (await lines(await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { cookie: t.cookie }))).map((l) => JSON.parse(l));
    expect(again.map((x) => x.event.route)).toEqual(["/", "/pricing"]);
  });

  it("batches stored before they were listed (a D1 row each) and after come in the order they were received, page by page", async () => {
    const t = await proApp();
    const at = (min: number) => new Date(Date.parse("2026-10-13T10:00:00.000Z") + min * 60_000);
    const line = (route: string, d: Date) => new Uint8Array(gzipSync(`${JSON.stringify({ sid: "s", runtime: "0.3.0", model: null, receivedAt: d.toISOString(), token: t.app.token, event: { t: "session", route } })}\n`));
    const older = (key: string, min: number, route: string) => {
      t.r2.objects.set(key, line(route, at(min)));
      t.sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 1)").run(t.app.token, at(min).toISOString(), key);
    };
    const want: string[] = [];
    for (let i = 0; i < 7; i++) {
      older(i % 2 ? `export/${t.app.token}/dt=2026-10-13/o${i}.jsonl.gz` : `events/dt=2026-10-13/rt=0.3.0/model=none/o${i}.jsonl.gz`, i, `/old-${i}`);
      want.push(`/old-${i}`);
    }
    // the last of them came in the same millisecond as the first listed one. Of every second one only the name is
    // listed (as on a plan that keeps 90 days); what it holds is read from events/
    const put = t.r2.put;
    let n = 0;
    t.env.BUCKET.put = async (key: string, v: ArrayBuffer | Uint8Array) => {
      if (key.startsWith("export/") && !key.includes("/ref/") && n++ % 2) throw new Error("no copy");
      return put(key, v);
    };
    for (let i = 0; i < 6; i++) {
      setNow(at(6 + i));
      await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0, route: `/new-${i}` }], { sid: `new-page-load-${i}` });
      want.push(`/new-${i}`);
    }
    expect([...t.r2.objects.keys()].filter((k) => k.includes("/ref/"))).toHaveLength(3);
    setNow(at(20));
    for (const limit of [200, 5, 2, 1]) {
      const got: string[] = [];
      for (let cursor: string | null = "", n = 0; cursor !== null && n < 20; n++) {
        const r: Response = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events?from=2026-10-13&to=2026-10-14&limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`, { cookie: t.cookie });
        expect(Number(r.headers.get("x-genclass-batches"))).toBeLessThanOrEqual(limit);
        got.push(...(await lines(r)).map((l) => JSON.parse(l).event.route));
        cursor = r.headers.get("x-genclass-next-cursor");
      }
      expect(got, `limit ${limit}`).toEqual(want);
    }
    // a period in the middle: from is included, to is not
    const part = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events?from=${at(5).toISOString()}&to=${at(8).toISOString()}`, { cookie: t.cookie });
    expect((await lines(part)).map((l) => JSON.parse(l).event.route)).toEqual(["/old-5", "/old-6", "/new-0", "/new-1"]);
  });

  it("a copy that cannot be written: the export reads the batch itself", async () => {
    const t = await proApp();
    const put = t.r2.put;
    t.env.BUCKET.put = async (key: string, v: ArrayBuffer | Uint8Array) => {
      if (key.startsWith("export/") && !key.includes("/ref/")) throw new Error("R2 is down");
      return put(key, v);
    };
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0, route: "/kept" }]);
    const r = await call(t.env, "GET", `/api/account/projects/${t.app.id}/events`, { cookie: t.cookie });
    expect((await lines(r)).map((l) => JSON.parse(l).event.route)).toEqual(["/kept"]);
  });

  it("dates: the window starts no earlier than the plan's history; bad input is a 400", async () => {
    const t = await proApp();
    const q = (s: string) => call(t.env, "GET", `/api/account/projects/${t.app.id}/events?${s}`, { cookie: t.cookie });
    expect((await q("from=2020-01-01")).status).toBe(200);
    expect((await q("from=yesterday")).status).toBe(400);
    expect((await q("from=2026-10-13&to=2026-10-12")).status).toBe(400);
    expect((await q("format=xml")).status).toBe(400);
    expect((await q("limit=201")).status).toBe(400);
    expect((await q("cursor=bad!")).status).toBe(400);
    const html = await (await call(t.env, "GET", `/account/apps/${t.app.id}`, { cookie: t.cookie })).text();
    expect(html).toContain('id="exf"');
    expect(html).toContain(`https://genclass.dev/api/account/projects/${t.app.id}/events?from=2026-10-01&#38;to=2026-10-14&#38;format=jsonl`);
  });

  it("only apps whose plan includes export are indexed: a Free app and an app without an account cost no row and no object", async () => {
    const t = await proApp("free");
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0 }]);
    const anon = (await (await call(t.env, "POST", "/api/projects", { body: { name: "Anon" }, origin: null })).json()) as any;
    await sendBatch(t.env, anon.token, [{ t: "session", seq: 0 }]);
    expect(t.sql.rows("SELECT COUNT(*) AS n FROM event_batches")[0]!.n).toBe(0);
    expect([...t.r2.objects.keys()].some((k) => k.startsWith("export/"))).toBe(false);
    // the export covers what arrives after the upgrade
    setPlan(t.sql, t.account.id, "pro");
    resetOwnerCache();
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0 }]);
    expect(t.sql.rows("SELECT token FROM event_batches")).toEqual([{ token: t.app.token }]);
    expect([...t.r2.objects.keys()].filter((k) => k.startsWith("export/"))).toEqual([expect.stringMatching(new RegExp(`^export/${t.app.token}/t=`))]);
    const html = await (await call(t.env, "GET", `/account/apps/${t.app.id}`, { cookie: t.cookie })).text();
    expect(html).toContain("Covers the time this account was on Pro or Custom.");
  });

  it("a plan bought in Stripe's test mode does not export once the key is live", async () => {
    const t = setup({ STRIPE_SECRET_KEY: "sk_live_fake" });
    const a = await signedIn(t.env);
    setPlan(t.sql, a.account.id, "pro", { stripe_mode: "test" });
    const app = await createApp(t.env, a.cookie);
    await sendBatch(t.env, app.token, [{ t: "session", seq: 0 }]);
    expect(t.sql.rows("SELECT COUNT(*) AS n FROM event_batches")[0]!.n).toBe(0);
    expect((await call(t.env, "GET", `/api/account/projects/${app.id}/events`, { cookie: a.cookie })).status).toBe(403);
  });
});

describe("retention by plan (the daily sweep)", () => {
  const day = (msAgo: number) => new Date(now().getTime() - msAgo).toISOString().slice(0, 10);
  function seed(sql: ReturnType<typeof setup>["sql"], token: string, ages: number[]) {
    const ins = sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, 'sessions', '', 1)");
    const rec = sql.db.prepare("INSERT INTO recent (token, t, kind) VALUES (?, ?, 'detect')");
    for (const a of ages) {
      ins.run(token, day(a * DAY));
      rec.run(token, new Date(now().getTime() - a * DAY).toISOString());
    }
  }
  const ages = (sql: ReturnType<typeof setup>["sql"], token: string) =>
    sql.rows("SELECT day FROM daily WHERE token = ? ORDER BY day DESC", token).map((r) => Math.round((Date.parse(now().toISOString().slice(0, 10)) - Date.parse(String(r.day))) / DAY));

  it("keeps 90 days for every project that had it (no account, Free), a year for Pro and Custom, and 30 days of grace after a plan ends", async () => {
    const { env, sql, r2 } = setup(LIVE);
    const free = await signedIn(env, "free@example.com");
    const pro = await signedIn(env, "pro@example.com");
    const custom = await signedIn(env, "custom@example.com");
    const lapsed = await signedIn(env, "lapsed@example.com");
    const gone = await signedIn(env, "gone@example.com");
    setPlan(sql, pro.account.id, "pro");
    setPlan(sql, custom.account.id, "custom");
    setPlan(sql, lapsed.account.id, "free", { subscription_id: "sub_lapsed0001", subscription_status: "canceled", current_period_end: new Date(now().getTime() - 10 * DAY).toISOString() });
    setPlan(sql, gone.account.id, "free", { subscription_id: "sub_gone000001", subscription_status: "canceled", current_period_end: new Date(now().getTime() - 40 * DAY).toISOString() });
    const apps: Record<string, string> = {};
    for (const [k, a] of Object.entries({ free, pro, custom, lapsed, gone })) apps[k] = (await createApp(env, a.cookie, k)).token;
    const anon = ((await (await call(env, "POST", "/api/projects", { body: { name: "Anon" }, origin: null })).json()) as any).token as string;
    for (const tok of [...Object.values(apps), anon]) seed(sql, tok, [1, 89, 91, 200, 364, 366]);
    // export copies and index rows: 200 days old, for Pro and for the account that lapsed 40 days ago
    const put = (tok: string, a: number, prefix: string) => {
      const key = prefix === "export" ? `export/${tok}/dt=${day(a * DAY)}/x${a}.jsonl.gz` : `events/dt=${day(a * DAY)}/rt=0.3.0/model=none/${tok}-${a}.jsonl.gz`;
      r2.objects.set(key, gzipSync("{}\n"));
      sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 1)").run(tok, new Date(now().getTime() - a * DAY).toISOString(), key);
      return key;
    };
    // and as they are now: a day's copies under one row
    const listed = (tok: string, a: number) => {
      const d = day(a * DAY);
      const keys = [`export/${tok}/t=${d}T01:00:00.000Z/a.jsonl.gz`, `export/${tok}/t=${d}T23:59:59.999Z/b.jsonl.gz`];
      for (const k of keys) r2.objects.set(k, gzipSync("{}\n"));
      sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 0)").run(tok, `${d}T00:00:00.000Z`, `export/${tok}/t=${d}`);
      return keys;
    };
    const proDay = listed(apps.pro!, 200);
    const proOldDay = listed(apps.pro!, 370);
    const goneDay = listed(apps.gone!, 95);
    const goneNew = listed(apps.gone!, 80);
    // on a plan that keeps 90 days what is listed is a name with nothing in it: that goes after 90 days as well
    const names = [89, 91].map((a) => {
      const d = day(a * DAY);
      const key = `export/${apps.free}/t=${d}T01:00:00.000Z/ref/rt=0.3.0/model=none/n.jsonl.gz`;
      r2.objects.set(key, new Uint8Array(0));
      sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 0)").run(apps.free!, `${d}T00:00:00.000Z`, `export/${apps.free}/t=${d}`);
      return key;
    });
    const proCopy = put(apps.pro!, 200, "export");
    const proOld = put(apps.pro!, 370, "export");
    const goneCopy = put(apps.gone!, 200, "export");
    put(apps.free!, 91, "events");
    const freeNew = put(apps.free!, 10, "events");
    sql.db.prepare("INSERT INTO forward_log (project_id, signature, hour) VALUES ('p', 's', ?)").run(new Date(now().getTime() - 3 * 3_600_000).toISOString().slice(0, 13));
    sql.db.prepare("INSERT INTO forward_log (project_id, signature, hour) VALUES ('p', 's', ?)").run(now().toISOString().slice(0, 13));
    sql.db.prepare("INSERT INTO billing_events (id, type, received) VALUES ('evt_old', 't', ?), ('evt_new', 't', ?)").run(new Date(now().getTime() - 31 * DAY).toISOString(), now().toISOString());

    await planRetention(sql.api, now(), r2);

    for (const k of ["free", "gone"]) expect(ages(sql, apps[k]!), k).toEqual([1, 89]);
    expect(ages(sql, anon)).toEqual([1, 89]);
    for (const k of ["pro", "custom", "lapsed"]) expect(ages(sql, apps[k]!), k).toEqual([1, 89, 91, 200, 364]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM recent WHERE token = ?", apps.pro)[0]!.n).toBe(5);
    expect(sql.rows("SELECT COUNT(*) AS n FROM recent WHERE token = ?", apps.free)[0]!.n).toBe(2);
    // export copies: Pro's 200-day copy stays, its 370-day one and the lapsed account's go (from R2 too)
    for (const k of [proCopy, ...proDay, ...goneNew, names[0]!]) expect(r2.objects.has(k), k).toBe(true);
    expect(r2.deleted.sort()).toEqual([goneCopy, proOld, ...proOldDay, ...goneDay, names[1]].sort());
    expect(sql.rows("SELECT key FROM event_batches ORDER BY key").map((r) => r.key)).toEqual([freeNew, proCopy, `export/${apps.pro}/t=${day(200 * DAY)}`, `export/${apps.gone}/t=${day(80 * DAY)}`, `export/${apps.free}/t=${day(89 * DAY)}`].sort());
    expect(sql.rows("SELECT COUNT(*) AS n FROM forward_log")[0]!.n).toBe(1);
    expect(sql.rows("SELECT id FROM billing_events")).toEqual([{ id: "evt_new" }]);
  });

  it("an app with a plan or a grant of its own keeps the history that plan shows: a store's Shopify plan, a store's pilot", async () => {
    const { env, sql, r2 } = setup(LIVE);
    const make = async (name: string) => ((await (await call(env, "POST", "/api/projects", { body: { name }, origin: null })).json()) as any).token as string;
    const [scale, pilot, over, none] = [await make("Scale"), await make("Pilot"), await make("Pilot that ended"), await make("Free store")];
    const at = (days: number) => new Date(now().getTime() + days * DAY).toISOString();
    sql.db.prepare("UPDATE projects SET plan = 'pro', subscription_id = 'gid://shopify/AppSubscription/1', subscription_status = 'active', current_period_end = ?, stripe_mode = 'shopify' WHERE token = ?").run(at(12), scale);
    sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'custom' WHERE token = ?").run(at(30), pilot);
    sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'custom' WHERE token = ?").run(at(-1), over);
    for (const [i, t] of [pilot, over].entries()) sql.db.prepare("INSERT INTO shopify_shops (shop, token, link, installed, updated) VALUES (?, ?, 'x', 'x', 'x')").run(`s${i}.myshopify.com`, t);
    // what a deleted account left on an app that kept its private link: the app is on Free, and so is its history
    const [left, given] = [await make("Left with a plan"), await make("Left with a grant")];
    sql.db.prepare("UPDATE projects SET plan = 'pro', subscription_id = 'sub_1', subscription_status = 'active', current_period_end = ?, stripe_mode = 'live' WHERE token = ?").run(at(12), left);
    sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = 'custom' WHERE token = ?").run(at(30), given);
    for (const t of [scale, pilot, over, none, left, given]) seed(sql, t, [1, 89, 91, 200, 364, 366]);
    await planRetention(sql.api, now(), r2, "live");
    for (const t of [scale, pilot]) expect(ages(sql, t)).toEqual([1, 89, 91, 200, 364]);
    for (const t of [over, none, left, given]) expect(ages(sql, t)).toEqual([1, 89]);
  });

  it("a plan one app of an account has keeps the history of all its apps, as the dashboard shows it to all of them", async () => {
    const { env, sql, r2 } = setup(LIVE);
    const [one, two] = [await signedIn(env), await signedIn(env, "two@example.com")];
    const [paid, sibling, other] = [await createApp(env, one.cookie, "Paid"), await createApp(env, one.cookie, "Sibling"), await createApp(env, two.cookie, "Other")];
    sql.db.prepare("UPDATE projects SET plan = 'pro', subscription_id = 'sub_1', subscription_status = 'active', current_period_end = ?, stripe_mode = 'live' WHERE token = ?").run(new Date(now().getTime() + 12 * DAY).toISOString(), paid.token);
    for (const a of [paid, sibling, other]) seed(sql, a.token, [1, 89, 91, 364, 366]);
    await planRetention(sql.api, now(), r2, "live");
    for (const a of [paid, sibling]) expect(ages(sql, a.token)).toEqual([1, 89, 91, 364]);
    expect(ages(sql, other.token)).toEqual([1, 89]);
  });

  it("a test-mode plan keeps data longer only while the key is a test key", () => {
    const at = now();
    for (const mode of ["live", null] as const) {
      const l = longRetention(at, mode)!;
      expect(l.tokens).toContain("(a.stripe_mode IS NULL OR a.stripe_mode <> 'test' OR ? = 'test')");
      expect(l.params[l.params.length - 1]).toBe(mode ?? "");
    }
    // without a mode no plan is left out for being a test one; a store's own plan is still read by its 'shopify'
    expect(longRetention(at)!.tokens).not.toContain("'test'");
  });

  it("export copies of a lapsed app go in rounds of 1000, and index rows past 367 days in one statement", async () => {
    const { env, sql, r2 } = setup(LIVE);
    const lapsed = await signedIn(env, "lapsed@example.com");
    setPlan(sql, lapsed.account.id, "free", { subscription_id: "sub_lapsed0002", subscription_status: "canceled", current_period_end: new Date(now().getTime() - 60 * DAY).toISOString() });
    const tok = (await createApp(env, lapsed.cookie, "Lapsed")).token;
    const ins = sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 1)");
    const keys: string[] = [];
    for (let i = 0; i < 1500; i++) {
      const key = `export/${tok}/dt=2026-05-01/k${String(i).padStart(4, "0")}.jsonl.gz`;
      r2.objects.set(key, gzipSync("{}\n"));
      ins.run(tok, new Date(now().getTime() - 150 * DAY + i).toISOString(), key);
      keys.push(key);
    }
    // and an index row of an events/ batch past 90 days (R2's own lifecycle rule removes that object)
    ins.run(`gc_${"Q".repeat(22)}`, new Date(now().getTime() - 400 * DAY).toISOString(), "events/dt=2025-09-08/x.jsonl.gz");
    const before = sql.batches();
    await planRetention(sql.api, now(), r2);
    expect(sql.rows("SELECT COUNT(*) AS n FROM event_batches")[0]!.n).toBe(0);
    expect(r2.deleted.sort()).toEqual(keys.sort());
    // two rounds (1000 + 500 keys), each one D1 batch, plus the retention batches
    expect(sql.batches() - before).toBeLessThanOrEqual(6);
  });

  it("deleting an account removes its apps' export copies, forwarding settings and export keys", async () => {
    const t = await proApp();
    await sendBatch(t.env, t.app.token, [{ t: "session", seq: 0 }]);
    expect((await call(t.env, "POST", "/api/account/export-keys", { body: {}, cookie: t.cookie })).status).toBe(201);
    t.sql.db.prepare("INSERT INTO integrations (project_id, kind, config, created) VALUES (?, 'slack', 'v1.x.y', ?)").run(t.app.id, now().toISOString());
    // what a coding agent reported about the app goes with the account too, as it does with the app
    t.sql.db.prepare("INSERT INTO agent_reports (token, finding, kind, route, updated) VALUES (?, 'f1', 'stale', '/', ?)").run(t.app.token, now().toISOString());
    t.sql.db.prepare("INSERT INTO agent_log (token, at, t, received) VALUES (?, ?, 'found', ?)").run(t.app.token, now().toISOString(), now().toISOString());
    const copies = [...t.r2.objects.keys()].filter((k) => k.startsWith("export/"));
    expect(copies).toHaveLength(1);
    expect((await call(t.env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie: t.cookie })).status).toBe(204);
    for (const table of ["integrations", "export_keys", "event_batches", "projects", "agent_reports", "agent_log"]) expect(t.sql.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n, table).toBe(0);
    expect(t.r2.deleted).toEqual(copies);
  });

  /** A stand-in for R2's list that does not sort every name each time. */
  const quickList = (t: { env: Env; r2: { objects: Map<string, Uint8Array> } }) => {
    t.env.BUCKET.list = async (o) => {
      const objects: { key: string }[] = [];
      for (const key of t.r2.objects.keys()) {
        if (!key.startsWith(o.prefix)) continue;
        if (objects.length === (o.limit ?? 1000)) return { objects, truncated: true };
        objects.push({ key });
      }
      return { objects, truncated: false };
    };
  };

  it("an app that was sent more batches in a day than a sweep deletes does not keep the others' waiting", async () => {
    const t = await proApp("free");
    quickList(t);
    const old = "2026-07-01"; // over 90 days ago
    const put = (token: string, n: number) => {
      t.sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 0)").run(token, `${old}T00:00:00.000Z`, `export/${token}/t=${old}`);
      for (let i = 0; i < n; i++) t.r2.objects.set(`export/${token}/t=${old}T00:00:00.000Z/ref/${i}.jsonl.gz`, new Uint8Array(0));
    };
    const left = (token: string) => [...t.r2.objects.keys()].filter((k) => k.startsWith(`export/${token}/`)).length;
    put("gc_flooded", 45_000);
    put("gc_other", 3);
    await planRetention(t.sql.api, now(), t.env.BUCKET);
    expect([left("gc_flooded"), left("gc_other")]).toEqual([5000, 0]);
    expect(t.sql.rows("SELECT token FROM event_batches")).toEqual([{ token: "gc_flooded" }]);
    await planRetention(t.sql.api, now(), t.env.BUCKET);
    expect(left("gc_flooded")).toBe(0);
    expect(t.sql.rows("SELECT token FROM event_batches")).toEqual([]);
  });

  it("a day's copies go once the whole day is past the plan's history, not when its first minute is", async () => {
    const t = await proApp("free");
    quickList(t);
    // the day the 90 days end in, and the one before it
    const on = new Date(now().getTime() - 90 * DAY).toISOString().slice(0, 10);
    const before = new Date(now().getTime() - 91 * DAY).toISOString().slice(0, 10);
    for (const day of [on, before]) {
      t.sql.db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 0)").run("gc_day", `${day}T00:00:00.000Z`, `export/gc_day/t=${day}`);
      t.r2.objects.set(`export/gc_day/t=${day}T23:00:00.000Z/ref/1.jsonl.gz`, new Uint8Array(0));
    }
    await planRetention(t.sql.api, now(), t.env.BUCKET);
    expect([...t.r2.objects.keys()].filter((k) => k.startsWith("export/gc_day/"))).toEqual([`export/gc_day/t=${on}T23:00:00.000Z/ref/1.jsonl.gz`]);
    expect(t.sql.rows("SELECT key FROM event_batches WHERE token = 'gc_day'")).toEqual([{ key: `export/gc_day/t=${on}` }]);
  });

  it("deleting an app with more copies than one request can delete: the daily sweep goes on until they are gone", async () => {
    const t = await proApp();
    const other = `export/${t.app.token.slice(0, -1)}/t=2026-10-13T00:00:00.000Z/x.jsonl.gz`;
    t.r2.objects.set(other, new Uint8Array(1));
    for (let i = 0; i < 90_000; i++) t.r2.objects.set(`export/${t.app.token}/t=2026-10-13T00:00:00.000Z/${i}.jsonl.gz`, new Uint8Array(1));
    quickList(t);
    const left = () => [...t.r2.objects.keys()].filter((k) => k.startsWith(`export/${t.app.token}/`)).length;
    await forgetExports(t.sql.api, t.env.BUCKET, [t.app.token]);
    expect(left()).toBe(50_000);
    expect(t.sql.rows("SELECT key FROM event_batches")).toEqual([{ key: `export/${t.app.token}/` }]);
    await planRetention(t.sql.api, now(), t.env.BUCKET);
    expect(left()).toBe(0);
    expect(t.sql.rows("SELECT key FROM event_batches")).toEqual([]);
    expect(t.r2.objects.has(other)).toBe(true);
  });
});
