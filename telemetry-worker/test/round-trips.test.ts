// How many database round trips a page waits for one after another (the owner, 2026-12-05: Get started took 4.3 s to
// show anything for a new user in India, and `genclass heatmap` measured 818 ms to the first byte on 75% of loads).
// D1 answers from one region, so every round trip made in sequence costs a faraway visitor a full trip; trips made at
// once (Promise.all, db.batch) cost one. The wrapper below makes each round trip take TRIP_MS and times the request:
// the time over TRIP_MS is the number of round trips the visitor waits for one after another.
import { describe, expect, it } from "vitest";
import type { Env } from "../src/collector.js";
import { call, createApp, setup, signedIn } from "./account-helpers.js";

type Stmt = { bind: (...v: unknown[]) => Stmt; first: <T>() => Promise<T | null>; all: <T>() => Promise<{ results: T[] }>; run: () => Promise<unknown> };
type Db = { prepare: (sql: string) => Stmt; batch: (s: Stmt[]) => Promise<unknown[]> };

/** How long each round trip takes here. */
const TRIP_MS = 25;

/** The same database, each round trip TRIP_MS long, counting the round trips. */
function counted(inner: Db) {
  let trips = 0;
  const trip = async <T>(go: () => Promise<T>): Promise<T> => {
    trips++;
    await new Promise((r) => setTimeout(r, TRIP_MS));
    return go();
  };
  const inner$ = new WeakMap<object, Stmt>();
  const wrap = (s: Stmt): Stmt => {
    const w: Stmt = {
      bind: (...v) => wrap(s.bind(...v)),
      first: () => trip(() => s.first()),
      all: () => trip(() => s.all()),
      run: () => trip(() => s.run()),
    };
    inner$.set(w, s);
    return w;
  };
  const db: Db = {
    prepare: (sql) => wrap(inner.prepare(sql)),
    batch: (stmts) => trip(() => inner.batch(stmts.map((s) => inner$.get(s) ?? s))),
  };
  return {
    db,
    reset: () => {
      trips = 0;
    },
    get trips() {
      return trips;
    },
  };
}

async function measure(env: Env, c: ReturnType<typeof counted>, path: string, cookie: string) {
  c.reset();
  const t0 = performance.now();
  const r = await call(env, "GET", path, { cookie });
  await r.text();
  // the round trips in a row: the time over one trip's, rounded down (the page's own work is a few milliseconds)
  return { status: r.status, location: r.headers.get("location"), inRow: Math.floor((performance.now() - t0) / TRIP_MS), trips: c.trips };
}

describe("database round trips in a row (src/auth.ts glanceRead; the /account?welcome=1 and /account/get-started routes)", () => {
  it("/account/get-started and GET /api/account/glance wait for few database round trips one after another", async () => {
    const t = setup();
    const c = counted(t.env.DB as unknown as Db);
    const env = { ...t.env, DB: c.db as unknown as Env["DB"] };
    const s = await signedIn(env);
    // a new account: sign-up's landing page sends it straight on, after one read of its apps (and the session's)
    const welcome = await measure(env, c, "/account?welcome=1", s.cookie);
    const fresh = await measure(env, c, "/account/get-started", s.cookie);
    await createApp(env, s.cookie, "Shop");
    const made = await measure(env, c, "/account/get-started", s.cookie);
    const glance = await measure(env, c, "/api/account/glance", s.cookie);
    expect(welcome).toMatchObject({ status: 302, location: "/account/get-started" });
    expect(welcome.inRow).toBeLessThanOrEqual(3);
    // the session, then everything else at once (3 in a row here, one more allowed for a slow machine). Before
    // 2026-12-05 these were 16, 17 and 11 in a row.
    for (const m of [fresh, made, glance]) {
      expect(m.status).toBe(200);
      expect(m.inRow).toBeLessThanOrEqual(4);
    }
  });
});
