// Release health (src/platform/releases.ts, migration 0056): first and last seen, deploy marks, sessions that add up,
// the 200-release cap, crash-free and errored shares, adoption, the order of releases, retention, and the work per
// call.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { cleanName, emptyBatch, INGEST_SCHEMA, readIngest } from "../src/platform/model.js";
import type { PBatch, PSession } from "../src/platform/model.js";
import {
  forgetReleases,
  listReleases,
  markDeploy,
  MIN_SESSIONS,
  NEW_RELEASES_DAY,
  NONE,
  recordRelease,
  recordSessions,
  releaseOrder,
  RELEASES_MAX,
  SESSION_IDS_DAY,
  sweepReleases,
  sweepSessionState,
} from "../src/platform/releases.js";
import { usedToday } from "../src/platform/usage.js";
import { d1 } from "./d1.js";

const TOK = "gc_relrelrelrelrelrelrel01";
const OTHER = "gc_relrelrelrelrelrelrel02";
const NOW = new Date(Date.UTC(2026, 11, 5, 12, 0, 0));
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);

/** A batch as model.ts makes it, with sessions at the given times (recordSessions does not clean them again). */
function sessions(release: string | null, list: [PSession["status"], number, number][], environment: string | null = null): PBatch {
  const b = emptyBatch("node", { release: release ?? undefined, environment: environment ?? undefined });
  b.sessions = list.map(([status, count, ts]) => ({ status, count, ts }));
  return b;
}

/**
 * D1 runs the batches of requests that arrive at once one after another, each in one transaction. The node:sqlite
 * stand-in cannot hold two transactions open, so batches here wait for the one before, in the order they were sent.
 */
function serial(inner: D1Like): D1Like {
  let last: Promise<unknown> = Promise.resolve();
  return {
    prepare: (sql) => inner.prepare(sql),
    batch: (stmts) => {
      const run = last.then(() => inner.batch(stmts));
      last = run.catch(() => undefined);
      return run;
    },
  };
}

/** A D1 that counts round trips, statements per batch and the most values bound to one statement. */
function counting(inner: D1Like) {
  const s = { trips: 0, batches: [] as number[], maxParams: 0 };
  const map = new WeakMap<D1Stmt, D1Stmt>();
  const wrap = (st: D1Stmt): D1Stmt => {
    const w = {
      bind: (...v: unknown[]) => {
        s.maxParams = Math.max(s.maxParams, v.length);
        return wrap(st.bind(...v));
      },
      first: () => {
        s.trips++;
        return st.first();
      },
      all: () => {
        s.trips++;
        return st.all();
      },
      run: () => {
        s.trips++;
        return st.run();
      },
    } as D1Stmt;
    map.set(w, st);
    return w;
  };
  const api: D1Like = {
    prepare: (sql) => wrap(inner.prepare(sql)),
    batch: (stmts) => {
      s.trips++;
      s.batches.push(stmts.length);
      return inner.batch(stmts.map((x) => map.get(x) ?? x));
    },
  };
  return { api, s };
}

describe("recordRelease", () => {
  it("keeps first_seen, moves last_seen at most once a minute and never back, keeps the last environment named", async () => {
    const sql = d1();
    const row = () => sql.rows("SELECT first_seen, last_seen, deployed_at, environment FROM releases WHERE token = ?", TOK)[0];
    expect(await recordRelease(sql.api, TOK, "api@1.0.0", NOW, { environment: "production" })).toBe(true);
    expect(row()).toEqual({ first_seen: NOW.toISOString(), last_seen: NOW.toISOString(), deployed_at: null, environment: "production" });
    await recordRelease(sql.api, TOK, "api@1.0.0", at(30_000));
    expect(row()!.last_seen).toBe(NOW.toISOString());
    await recordRelease(sql.api, TOK, "api@1.0.0", at(61_000));
    expect(row()).toEqual({ first_seen: NOW.toISOString(), last_seen: at(61_000).toISOString(), deployed_at: null, environment: "production" });
    // a new environment is written at once
    await recordRelease(sql.api, TOK, "api@1.0.0", at(90_000), { environment: "staging" });
    expect(row()).toEqual({ first_seen: NOW.toISOString(), last_seen: at(90_000).toISOString(), deployed_at: null, environment: "staging" });
    // a batch that names no environment keeps it
    await recordRelease(sql.api, TOK, "api@1.0.0", at(10 * MIN));
    expect(row()).toEqual({ first_seen: NOW.toISOString(), last_seen: at(10 * MIN).toISOString(), deployed_at: null, environment: "staging" });
    // an earlier time does not move it back
    await recordRelease(sql.api, TOK, "api@1.0.0", at(-HOUR), { environment: "staging" });
    expect(row()!.last_seen).toBe(at(10 * MIN).toISOString());
  });

  it("refuses a name a batch cannot carry and writes nothing", async () => {
    const sql = d1();
    const { api, s } = counting(sql.api);
    for (const bad of ["", NONE, "x".repeat(200), 42, null, undefined]) expect(await recordRelease(api, TOK, bad as string, NOW)).toBe(false);
    expect(s.trips).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases")).toEqual([{ n: 0 }]);
  });

  it("takes a name of 64 characters outside the Basic Multilingual Plane, as model.ts keeps it", async () => {
    const sql = d1();
    const name = cleanName("🚀".repeat(100), 64)!;
    expect(name.length).toBe(128);
    expect(await recordRelease(sql.api, TOK, name, NOW)).toBe(true);
    expect(await releaseOrder(sql.api, TOK)).toEqual([name]);
  });

  it("is one batch of 5 statements", async () => {
    const sql = d1();
    const { api, s } = counting(sql.api);
    await recordRelease(api, TOK, "web@1", NOW);
    expect(s).toEqual({ trips: 1, batches: [5], maxParams: 8 });
  });
});

describe("markDeploy", () => {
  it("stores the deploy time, creates a release it has not seen, and cleans the name with model.ts", async () => {
    const sql = d1();
    expect(await markDeploy(sql.api, TOK, "  web@2.0.0 ", NOW, { environment: "production" })).toBe("web@2.0.0");
    expect(sql.rows("SELECT release, first_seen, last_seen, deployed_at, environment FROM releases")).toEqual([
      { release: "web@2.0.0", first_seen: NOW.toISOString(), last_seen: NOW.toISOString(), deployed_at: NOW.toISOString(), environment: "production" },
    ]);
    // a later mark moves the deploy time, a record keeps it
    await recordRelease(sql.api, TOK, "web@2.0.0", at(HOUR));
    await markDeploy(sql.api, TOK, "web@2.0.0", at(2 * HOUR));
    await recordRelease(sql.api, TOK, "web@2.0.0", at(3 * HOUR));
    expect(sql.rows("SELECT first_seen, deployed_at FROM releases")).toEqual([{ first_seen: NOW.toISOString(), deployed_at: at(2 * HOUR).toISOString() }]);
    const raw = "build https://ci.example.com/run/1?token=abcdef0123456789 done\nsecond line";
    expect(await markDeploy(sql.api, TOK, raw, NOW)).toBe(cleanName(raw, 64));
    for (const bad of ["", "   ", NONE, 42, null, {}]) expect(await markDeploy(sql.api, TOK, bad, NOW)).toBeNull();
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases")).toEqual([{ n: 2 }]);
  });
});

describe("recordSessions", () => {
  it("adds sessions per release, UTC day and outcome, and per hour for the last 24 hours", async () => {
    const sql = d1();
    const b = sessions(
      "web@1",
      [
        ["ok", 10, NOW.getTime()],
        ["crashed", 2, NOW.getTime() - 5 * MIN],
        ["ok", 5, NOW.getTime() - 30 * HOUR],
        ["ok", 1, NOW.getTime() - 1],
      ],
      "production",
    );
    expect(await recordSessions(sql.api, TOK, b, NOW)).toBe(18);
    expect(sql.rows("SELECT release, day, status, count FROM release_sessions ORDER BY day, status")).toEqual([
      { release: "web@1", day: "2026-12-04", status: "ok", count: 5 },
      { release: "web@1", day: "2026-12-05", status: "crashed", count: 2 },
      { release: "web@1", day: "2026-12-05", status: "ok", count: 11 },
    ]);
    // the hour 30 hours ago is not one adoption reads
    expect(sql.rows("SELECT release, hour, count FROM release_hours ORDER BY hour")).toEqual([
      { release: "web@1", hour: "2026-12-05T11", count: 3 },
      { release: "web@1", hour: "2026-12-05T12", count: 10 },
    ]);
    // the release is noted with the sessions
    expect(sql.rows("SELECT release, environment FROM releases")).toEqual([{ release: "web@1", environment: "production" }]);
    // counts add up, also from two requests at once
    const db = serial(sql.api);
    await Promise.all([recordSessions(db, TOK, sessions("web@1", [["ok", 4, NOW.getTime()]]), NOW), recordSessions(db, TOK, sessions("web@1", [["ok", 6, NOW.getTime()]]), NOW)]);
    expect(sql.rows("SELECT count FROM release_sessions WHERE day = '2026-12-05' AND status = 'ok'")).toEqual([{ count: 21 }]);
    expect(sql.rows("SELECT count FROM release_hours WHERE hour = '2026-12-05T12'")).toEqual([{ count: 20 }]);
  });

  it(`counts sessions of a batch with no release under ${NONE}, which is never a release`, async () => {
    const sql = d1();
    expect(await recordSessions(sql.api, TOK, sessions(null, [["errored", 3, NOW.getTime()]]), NOW)).toBe(3);
    expect(sql.rows("SELECT release, status, count FROM release_sessions")).toEqual([{ release: NONE, status: "errored", count: 3 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases")).toEqual([{ n: 0 }]);
    // a batch whose release is the word itself counts there too
    await recordSessions(sql.api, TOK, sessions(NONE, [["ok", 1, NOW.getTime()]]), NOW);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases")).toEqual([{ n: 0 }]);
  });

  it("does nothing for a batch with no sessions", async () => {
    const sql = d1();
    const { api, s } = counting(sql.api);
    expect(await recordSessions(api, TOK, sessions("web@1", []), NOW)).toBe(0);
    expect(await recordSessions(api, TOK, { release: "web@1", environment: null, sessions: undefined as unknown as PSession[] }, NOW)).toBe(0);
    expect(s.trips).toBe(0);
  });

  it("the 50 sessions a request may carry, over every day and hour the model lets through, stay within 9 statements", async () => {
    const sql = d1();
    const statuses = ["ok", "errored", "crashed", "abnormal"] as const;
    const raw = Array.from({ length: 80 }, (_, i) => ({ status: statuses[i % 4], count: 1_000_000, ts: NOW.getTime() - i * 3.3 * HOUR }));
    const batch = readIngest({ schema: INGEST_SCHEMA, release: "web@9", sessions: raw }, NOW.getTime())!;
    expect(batch.sessions).toHaveLength(50);
    const { api, s } = counting(sql.api);
    expect(await recordSessions(api, TOK, batch, NOW)).toBe(50_000_000);
    expect(s.trips).toBe(1);
    expect(s.batches[0]).toBeLessThanOrEqual(9);
    expect(s.maxParams).toBeLessThanOrEqual(99);
    expect(sql.rows("SELECT SUM(count) AS n FROM release_sessions")).toEqual([{ n: 50_000_000 }]);
  });
});

describe(`at most ${RELEASES_MAX} releases per app`, () => {
  it("a new release replaces the one seen longest ago, with its sessions; one it has does not", async () => {
    const sql = d1();
    await recordSessions(sql.api, TOK, sessions("r0", [["ok", 7, NOW.getTime()]]), NOW);
    // the app's releases of the weeks before (a day takes at most NEW_RELEASES_DAY new names)
    for (let i = 1; i < RELEASES_MAX; i++) sql.db.prepare("INSERT INTO releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)").run(TOK, `r${i}`, at(i * MIN).toISOString(), at(i * MIN).toISOString());
    await recordRelease(sql.api, OTHER, "elsewhere", NOW);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases WHERE token = ?", TOK)).toEqual([{ n: RELEASES_MAX }]);
    // full: noting one it has evicts nothing
    await recordRelease(sql.api, TOK, "r100", at(500 * MIN));
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases WHERE token = ?", TOK)).toEqual([{ n: RELEASES_MAX }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM release_sessions WHERE release = 'r0'")).toEqual([{ n: 1 }]);
    // a new one: r0 was seen longest ago
    await recordSessions(sql.api, TOK, sessions("new", [["ok", 3, at(600 * MIN).getTime()]]), at(600 * MIN));
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases WHERE token = ?", TOK)).toEqual([{ n: RELEASES_MAX }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases WHERE release = 'r0'")).toEqual([{ n: 0 }]);
    expect(sql.rows("SELECT release FROM release_sessions ORDER BY release")).toEqual([{ release: "new" }]);
    expect(sql.rows("SELECT release FROM release_hours ORDER BY release")).toEqual([{ release: "new" }]);
    await markDeploy(sql.api, TOK, "another", at(601 * MIN));
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases WHERE release = 'r1'")).toEqual([{ n: 0 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases WHERE token = ?", TOK)).toEqual([{ n: RELEASES_MAX }]);
    // another app is not affected
    expect(sql.rows("SELECT release FROM releases WHERE token = ?", OTHER)).toEqual([{ release: "elsewhere" }]);
  });
});

describe(`at most ${NEW_RELEASES_DAY} new release names per app and day (a project key is public)`, () => {
  const names = (sql: ReturnType<typeof d1>, like: string) => sql.rows("SELECT release FROM releases WHERE token = ? AND release LIKE ? ORDER BY release", TOK, like).length;

  it("200 made-up names, one after another or all at once, leave the app's own releases and their sessions as they were", async () => {
    for (const together of [false, true]) {
      const sql = d1();
      for (let i = 0; i < 5; i++) await recordSessions(sql.api, TOK, sessions(`shop@1.${i}`, [["ok", 1000, NOW.getTime()]]), NOW);
      const flood = Array.from({ length: 200 }, (_, i) => () => recordRelease(sql.api, TOK, `zz${i}`, at(1000 + i)));
      if (together) await Promise.all(flood.map((f) => f()));
      else for (const f of flood) await f();
      expect(names(sql, "shop%")).toBe(5);
      expect(names(sql, "zz%")).toBe(NEW_RELEASES_DAY - 5);
      expect(sql.rows("SELECT SUM(count) AS n FROM release_sessions WHERE release LIKE 'shop%'")).toEqual([{ n: 5000 }]);
      // the next day has room again; an app that has 200 loses at most a day's worth
      await recordRelease(sql.api, TOK, "shop@1.9", at(DAY));
      expect(names(sql, "shop%")).toBe(6);
    }
  });

  it(`sessions past it count under ${NONE}; a release the app has, and a deploy mark, are always taken`, async () => {
    const sql = d1();
    await recordRelease(sql.api, TOK, "own", NOW);
    for (let i = 0; i < 40; i++) await recordRelease(sql.api, TOK, `zz${i}`, at(i));
    const n = NOW.getTime();
    expect(await recordSessions(sql.api, TOK, sessions("late", [["ok", 3, n]]), NOW)).toBe(3);
    const b = emptyBatch("node", { release: "late" });
    b.sessions = [{ status: "ok", count: 1, ts: n, sid: "a".repeat(32) }];
    expect(await recordSessions(sql.api, TOK, b, NOW)).toBe(1);
    // its crash moves it where it was counted
    await recordSessions(sql.api, TOK, { ...b, sessions: [{ status: "crashed", count: 1, ts: n, sid: "a".repeat(32), update: true }] }, NOW);
    await recordSessions(sql.api, TOK, sessions("own", [["ok", 2, n]]), NOW);
    expect(sql.rows("SELECT release, status, count FROM release_sessions WHERE count <> 0 ORDER BY release, status")).toEqual([
      { release: NONE, status: "crashed", count: 1 },
      { release: NONE, status: "ok", count: 3 },
      { release: "own", status: "ok", count: 2 },
    ]);
    expect(sql.rows("SELECT release, SUM(count) AS n FROM release_hours GROUP BY release ORDER BY release")).toEqual([{ release: NONE, n: 4 }, { release: "own", n: 2 }]);
    expect(names(sql, "late")).toBe(0);
    expect(await markDeploy(sql.api, TOK, "late", NOW)).toBe("late");
    expect(names(sql, "late")).toBe(1);
    // the counter stops one past the limit: a refused name writes nothing more
    expect(await usedToday(sql.api, TOK, NOW, "releases")).toBe(NEW_RELEASES_DAY + 1);
    // another app is not affected
    await recordRelease(sql.api, OTHER, "elsewhere", NOW);
    expect(await releaseOrder(sql.api, OTHER)).toEqual(["elsewhere"]);
  });

  it("a day of preview builds leaves room for the release that goes live after them", async () => {
    const sql = d1();
    const n = NOW.getTime();
    for (let i = 0; i < 60; i++) await recordSessions(sql.api, TOK, sessions(`sha-${i}`, [["ok", 1, n]], i % 2 ? "vercel-preview" : "staging"), at(i));
    await recordSessions(sql.api, TOK, sessions("sha-live", [["ok", 60, n], ["crashed", 40, n]], "production"), at(1000));
    expect(names(sql, "sha-live")).toBe(1);
    expect(sql.rows("SELECT SUM(count) AS n FROM release_sessions WHERE release = 'sha-live'")).toEqual([{ n: 100 }]);
    expect(names(sql, "sha-%")).toBe(NEW_RELEASES_DAY - 10 + 1);
  });

  it("a release with a deploy mark is never replaced before one without", async () => {
    const sql = d1();
    await markDeploy(sql.api, TOK, "deployed-long-ago", at(-60 * DAY));
    for (let i = 1; i < RELEASES_MAX; i++) sql.db.prepare("INSERT INTO releases (token, release, first_seen, last_seen) VALUES (?, ?, ?, ?)").run(TOK, `r${i}`, at(-DAY + i).toISOString(), at(-DAY + i).toISOString());
    await recordRelease(sql.api, TOK, "new", NOW);
    expect(names(sql, "deployed-long-ago")).toBe(1);
    expect(names(sql, "r1")).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM releases")).toEqual([{ n: RELEASES_MAX }]);
  });

  it("a database without the counters (before migration 0062) keeps every record", async () => {
    const sql = d1();
    sql.db.exec("DROP TABLE platform_usage");
    expect(await recordRelease(sql.api, TOK, "web@1", NOW)).toBe(true);
    const b = emptyBatch("node", { release: "web@1" });
    b.sessions = [{ status: "ok", count: 1, ts: NOW.getTime(), sid: "a".repeat(32) }];
    expect(await recordSessions(sql.api, TOK, b, NOW)).toBe(1);
    expect((await listReleases(sql.api, TOK, { now: NOW }))[0]).toMatchObject({ release: "web@1", sessions: 1 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 1 }]);
  });
});

describe("listReleases", () => {
  /** web@0.9 is old and quiet, web@1.0 has 1,000 sessions in the window, web@1.1 has 19, records with no release 381. */
  async function seed(db: D1Like) {
    const n = NOW.getTime();
    await recordRelease(db, TOK, "web@0.9", at(-50 * DAY));
    await recordSessions(db, TOK, sessions("web@1.0", [["ok", 1000, n - 40 * DAY]]), at(-40 * DAY));
    await recordSessions(
      db,
      TOK,
      sessions("web@1.0", [
        ["ok", 350, n - 2 * DAY],
        ["errored", 30, n - 2 * DAY],
        ["crashed", 15, n - 2 * DAY],
        ["abnormal", 5, n - 2 * DAY],
      ]),
      at(-2 * DAY),
    );
    await recordSessions(db, TOK, sessions("web@1.0", [["ok", 600, n - HOUR]], "production"), at(-HOUR));
    await markDeploy(db, TOK, "web@1.1", at(-45 * MIN));
    await recordSessions(
      db,
      TOK,
      sessions("web@1.1", [
        ["ok", 18, n - 30 * MIN],
        ["crashed", 1, n - 30 * MIN],
      ]),
      at(-30 * MIN),
    );
    await recordSessions(db, TOK, sessions(null, [["ok", 381, n - 10 * MIN]]), at(-10 * MIN));
    await recordSessions(db, OTHER, sessions("web@1.0", [["crashed", 500, n - 10 * MIN]]), at(-10 * MIN));
  }

  it("newest first, with sessions, crash-free and errored shares, and adoption; the sessions with no release last", async () => {
    const sql = d1();
    await seed(sql.api);
    const list = await listReleases(sql.api, TOK, { now: NOW });
    expect(list.map((r) => r.release)).toEqual(["web@1.1", "web@1.0", "web@0.9", NONE]);
    const [b, a, c, none] = list;
    expect(a).toEqual({
      release: "web@1.0",
      firstSeen: at(-40 * DAY).toISOString(),
      lastSeen: at(-HOUR).toISOString(),
      deployedAt: null,
      environment: "production",
      sessions: 1000,
      counts: { ok: 950, errored: 30, crashed: 15, abnormal: 5 },
      // 985 of 1,000 did not crash (the abnormal end is not a crash); 30 ended errored
      crashFree: 98.5,
      errored: 3,
      // 600 of the 1,000 sessions of the last 24 hours
      adoption: 60,
    });
    // under 20 sessions a share says little
    expect(b).toMatchObject({ release: "web@1.1", sessions: 19, crashFree: null, errored: null, adoption: 1.9, deployedAt: at(-45 * MIN).toISOString() });
    expect(b!.firstSeen).toBe(at(-45 * MIN).toISOString());
    expect(c).toMatchObject({ release: "web@0.9", sessions: 0, crashFree: null, errored: null, adoption: 0, firstSeen: at(-50 * DAY).toISOString() });
    expect(none).toMatchObject({ release: NONE, firstSeen: null, lastSeen: null, deployedAt: null, sessions: 381, crashFree: 100, errored: 0, adoption: 38.1 });
  });

  it("reads the window it is given: today only, or at most 90 days", async () => {
    const sql = d1();
    await seed(sql.api);
    const today = await listReleases(sql.api, TOK, { days: 1, now: NOW });
    expect(today.find((r) => r.release === "web@1.0")).toMatchObject({ sessions: 600, crashFree: 100 });
    const long = await listReleases(sql.api, TOK, { days: 10_000, now: NOW });
    expect(long.find((r) => r.release === "web@1.0")).toMatchObject({ sessions: 2000, crashFree: 99.25 });
    const odd = await listReleases(sql.api, TOK, { days: Number.NaN, now: NOW });
    expect(odd.find((r) => r.release === "web@1.0")!.sessions).toBe(1000);
    expect((await listReleases(sql.api, TOK, { days: -5, now: NOW })).find((r) => r.release === "web@1.0")!.sessions).toBe(600);
  });

  it("crash-free arithmetic: exactly 20 sessions is enough; rounding to two decimals", async () => {
    const sql = d1();
    await recordSessions(
      sql.api,
      TOK,
      sessions("edge", [
        ["ok", 19, NOW.getTime()],
        ["crashed", 1, NOW.getTime()],
      ]),
      NOW,
    );
    await recordSessions(
      sql.api,
      TOK,
      sessions("thirds", [
        ["ok", 1, NOW.getTime()],
        ["crashed", 1, NOW.getTime()],
        ["errored", 1, NOW.getTime()],
        ["ok", 27, NOW.getTime()],
      ]),
      NOW,
    );
    const list = await listReleases(sql.api, TOK, { now: NOW });
    expect(MIN_SESSIONS).toBe(20);
    expect(list.find((r) => r.release === "edge")).toMatchObject({ sessions: 20, crashFree: 95, errored: 0, adoption: 40 });
    // 29 of 30 did not crash: 96.666... is 96.67; 1 of 30 errored: 3.33
    expect(list.find((r) => r.release === "thirds")).toMatchObject({ sessions: 30, crashFree: 96.67, errored: 3.33, adoption: 60 });
  });

  it("an app with nothing has an empty list with no shares; one batch of 3 reads", async () => {
    const sql = d1();
    const { api, s } = counting(sql.api);
    expect(await listReleases(api, TOK, { now: NOW })).toEqual([]);
    expect(s).toEqual({ trips: 1, batches: [3], maxParams: 2 });
    await recordRelease(sql.api, TOK, "quiet", NOW);
    expect(await listReleases(sql.api, TOK, { now: NOW })).toEqual([
      { release: "quiet", firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString(), deployedAt: null, environment: null, sessions: 0, counts: { ok: 0, errored: 0, crashed: 0, abnormal: 0 }, crashFree: null, errored: null, adoption: null },
    ]);
  });
});

describe("listReleases: session updates (a Sentry SDK's first error or crash after the start)", () => {
  function updates(release: string, list: [PSession["status"], number, number][]): PBatch {
    const b = sessions(release, list);
    b.sessions = b.sessions.map((x) => (x.status === "ok" ? x : { ...x, update: true as const }));
    return b;
  }

  it("100 sessions of which 10 crash later are 100 sessions, 90% crash-free (not 110 and 90.9%)", async () => {
    const sql = d1();
    const n = NOW.getTime();
    await recordSessions(sql.api, TOK, sessions("web@2", [["ok", 100, n - 2 * HOUR]]), at(-2 * HOUR));
    expect(await recordSessions(sql.api, TOK, updates("web@2", [["crashed", 10, n - HOUR]]), at(-HOUR))).toBe(0);
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r).toMatchObject({ release: "web@2", sessions: 100, counts: { ok: 90, errored: 0, crashed: 10, abnormal: 0 }, crashFree: 90, adoption: 100 });
  });

  it("a session that errored and then crashed counts once, as crashed; the total and the crashes stay exact", async () => {
    const sql = d1();
    const n = NOW.getTime();
    // 20 start; 5 hit an error (2 of them crash after it), 1 crashes on its first error
    await recordSessions(sql.api, TOK, sessions("web@3", [["ok", 20, n - 3 * HOUR]]), at(-3 * HOUR));
    await recordSessions(sql.api, TOK, updates("web@3", [["errored", 5, n - 2 * HOUR]]), at(-2 * HOUR));
    await recordSessions(sql.api, TOK, updates("web@3", [["crashed", 3, n - HOUR]]), at(-HOUR));
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r!.sessions).toBe(20);
    expect(r!.counts.crashed).toBe(3);
    expect(r!.crashFree).toBe(85);
    // without session ids, the 2 that errored and crashed may still show as errored while ok has room to give
    expect(r!.counts.ok + r!.counts.errored).toBe(17);
    expect(r!.counts.ok).toBeGreaterThanOrEqual(0);
  });

  it("an update never makes a count negative, even with no start in the window", async () => {
    const sql = d1();
    await recordSessions(sql.api, TOK, updates("web@4", [["crashed", 4, NOW.getTime() - HOUR]]), at(-HOUR));
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r!.counts).toEqual({ ok: 0, errored: 0, crashed: 4, abnormal: 0 });
  });
});

describe("sessions with an id (a Sentry SDK's single sessions; releases.ts \"Sessions with an id\", migration 0061)", () => {
  const SID = (i: number): string => i.toString(16).padStart(32, "a");
  /** Session records with ids: [status, sid, ts, later] (later: not the session's first record). */
  function byId(release: string | null, list: [PSession["status"], string, number, boolean?][]): PBatch {
    const b = emptyBatch("node", { release: release ?? undefined });
    b.sessions = list.map(([status, sid, ts, later]) => ({ status, count: 1, ts, sid, ...(later ? { update: true as const } : {}) }));
    return b;
  }

  it("Sentry for Node: a first record that already errored, then 'exited' with the error, is one errored session", async () => {
    const sql = d1();
    const n = NOW.getTime();
    // what @sentry/node sends: the process session's first record (status ok, errors 1: errored) with its first event,
    // then exited (errors 1: errored) at the end; and the requests' aggregates (one exited, one errored)
    await recordSessions(sql.api, TOK, byId("api@1", [["errored", SID(1), n - 3 * MIN]]), at(-3 * MIN));
    await recordSessions(sql.api, TOK, byId("api@1", [["errored", SID(1), n - MIN, true]]), at(-MIN));
    await recordSessions(sql.api, TOK, sessions("api@1", [["ok", 1, n - MIN], ["errored", 1, n - MIN]]), at(-MIN));
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r).toMatchObject({ release: "api@1", sessions: 3, counts: { ok: 1, errored: 2, crashed: 0, abnormal: 0 } });
  });

  it("a session moves only to a worse outcome, once each, on the day it was counted on; a healthy later record adds nothing", async () => {
    const sql = d1();
    const n = NOW.getTime();
    // started yesterday, errored today, crashed today; a second one stays ok through two later records
    await recordSessions(sql.api, TOK, byId("web@1", [["ok", SID(1), n - DAY], ["ok", SID(2), n - DAY]]), at(-DAY));
    await recordSessions(sql.api, TOK, byId("web@1", [["errored", SID(1), n - 2 * HOUR, true], ["ok", SID(2), n - 2 * HOUR, true]]), at(-2 * HOUR));
    await recordSessions(sql.api, TOK, byId("web@1", [["crashed", SID(1), n - HOUR, true], ["errored", SID(1), n - HOUR, true], ["ok", SID(2), n - HOUR, true]]), at(-HOUR));
    expect(sql.rows("SELECT day, status, count FROM release_sessions WHERE count != 0 ORDER BY day, status")).toEqual([
      { day: "2026-12-04", status: "crashed", count: 1 },
      { day: "2026-12-04", status: "ok", count: 1 },
    ]);
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r).toMatchObject({ sessions: 2, counts: { ok: 1, errored: 0, crashed: 1, abnormal: 0 } });
    expect(sql.rows("SELECT sid, status FROM session_state ORDER BY sid")).toEqual([
      { sid: SID(1), status: "crashed" },
      { sid: SID(2), status: "ok" },
    ]);
  });

  it("records of one id in one batch count once; an id not kept counts as a new session", async () => {
    const sql = d1();
    const n = NOW.getTime();
    expect(await recordSessions(sql.api, TOK, byId("web@2", [["ok", SID(3), n - MIN], ["errored", SID(3), n - MIN, true], ["crashed", SID(4), n - MIN, true]]), NOW)).toBe(2);
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r).toMatchObject({ sessions: 2, counts: { ok: 0, errored: 1, crashed: 1, abnormal: 0 } });
  });

  it("an id is counted per app; ids of another app are not read", async () => {
    const sql = d1();
    const n = NOW.getTime();
    await recordSessions(sql.api, TOK, byId("web@3", [["ok", SID(5), n - MIN]]), NOW);
    await recordSessions(sql.api, OTHER, byId("web@3", [["errored", SID(5), n - MIN, true]]), NOW);
    expect((await listReleases(sql.api, TOK, { now: NOW }))[0]).toMatchObject({ counts: { ok: 1, errored: 0 } });
    expect((await listReleases(sql.api, OTHER, { now: NOW }))[0]).toMatchObject({ counts: { ok: 0, errored: 1 } });
  });

  it("without the session_state table (before migration 0061) the Updates rule counts them, and nothing throws", async () => {
    const sql = d1();
    sql.db.exec("DROP TABLE session_state");
    const n = NOW.getTime();
    await recordSessions(sql.api, TOK, byId("web@4", [["ok", SID(6), n - 2 * HOUR]]), at(-2 * HOUR));
    await recordSessions(sql.api, TOK, byId("web@4", [["ok", SID(6), n - HOUR, true], ["crashed", SID(6), n - HOUR, true]]), at(-HOUR));
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r).toMatchObject({ sessions: 1, counts: { ok: 0, errored: 0, crashed: 1, abnormal: 0 } });
    await expect(sweepReleases(sql.api, NOW, 30)).resolves.toBeUndefined();
    await expect(forgetReleases(sql.api, TOK)).resolves.toBeUndefined();
  });

  it("a session whose start and crash arrive at once counts once, as crashed; so does a crash that is sent twice at once", async () => {
    const sql = d1();
    const n = NOW.getTime();
    for (let i = 1; i <= 20; i++) {
      await Promise.all([recordSessions(sql.api, TOK, byId("load", [["ok", SID(i), n]]), NOW), recordSessions(sql.api, TOK, byId("load", [["crashed", SID(i), n, true]]), NOW)]);
    }
    for (let i = 21; i <= 50; i++) {
      await recordSessions(sql.api, TOK, byId("twice", [["errored", SID(i), n]]), NOW);
      const crash = () => recordSessions(sql.api, TOK, byId("twice", [["crashed", SID(i), n, true]]), NOW);
      await Promise.all([crash(), crash()]);
    }
    const list = await listReleases(sql.api, TOK, { now: NOW });
    expect(list.find((r) => r.release === "load")).toMatchObject({ sessions: 20, counts: { ok: 0, errored: 0, crashed: 20, abnormal: 0 }, crashFree: 0 });
    expect(list.find((r) => r.release === "twice")).toMatchObject({ sessions: 30, counts: { ok: 0, errored: 0, crashed: 30, abnormal: 0 }, crashFree: 0, errored: 0 });
    expect(sql.rows("SELECT release, SUM(count) AS n FROM release_hours GROUP BY release ORDER BY release")).toEqual([{ release: "load", n: 20 }, { release: "twice", n: 30 }]);
  });

  it("no count is ever shown below zero, whatever the table holds", async () => {
    const sql = d1();
    await recordRelease(sql.api, TOK, "web@7", NOW);
    for (const [status, count] of [["ok", 5], ["errored", -30], ["crashed", 25], ["abnormal", -1]] as const) sql.db.prepare("INSERT INTO release_sessions (token, release, day, status, count) VALUES (?, 'web@7', '2026-12-05', ?, ?)").run(TOK, status, count);
    const [r] = await listReleases(sql.api, TOK, { now: NOW });
    expect(r).toMatchObject({ sessions: 30, counts: { ok: 5, errored: 0, crashed: 25, abnormal: 0 }, errored: 0 });
    expect(r!.crashFree).toBeGreaterThanOrEqual(0);
  });

  it(`keeps at most ${SESSION_IDS_DAY} new ids per app and day; past it sessions still count, and an id kept still moves`, async () => {
    const sql = d1();
    const n = NOW.getTime();
    await recordSessions(sql.api, TOK, byId("web@8", [["ok", SID(1), n]]), NOW);
    expect(await usedToday(sql.api, TOK, NOW, "session_ids")).toBe(1);
    sql.db.prepare("UPDATE platform_usage SET session_ids = ?").run(SESSION_IDS_DAY - 10);
    // 10 of the 50 are kept, all 50 count
    expect(await recordSessions(sql.api, TOK, byId("web@8", Array.from({ length: 50 }, (_, i) => ["ok", SID(100 + i), n] as [PSession["status"], string, number])), NOW)).toBe(50);
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 11 }]);
    // full: more requests keep no id, and every session still counts
    for (let r = 0; r < 4; r++) await recordSessions(sql.api, TOK, byId("web@8", Array.from({ length: 50 }, (_, i) => ["ok", SID(1000 + r * 50 + i), n] as [PSession["status"], string, number])), NOW);
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 11 }]);
    // a crash of an id that is kept, and one of an id that is not (the Updates rule)
    await recordSessions(sql.api, TOK, byId("web@8", [["crashed", SID(1), n, true], ["crashed", SID(1000), n, true]]), NOW);
    expect((await listReleases(sql.api, TOK, { now: NOW }))[0]).toMatchObject({ sessions: 251, counts: { ok: 249, errored: 0, crashed: 2, abnormal: 0 } });
    // another app and the next day have their own room
    await recordSessions(sql.api, OTHER, byId("web@8", [["ok", SID(1), n]]), NOW);
    await recordSessions(sql.api, TOK, byId("web@8", [["ok", SID(5000), n + DAY]]), at(DAY));
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 13 }]);
  });

  it("a healthy later record of an id that is kept writes nothing", async () => {
    const sql = d1();
    const n = NOW.getTime();
    await recordSessions(sql.api, TOK, byId("web@9", [["errored", SID(1), n]]), NOW);
    const c = counting(sql.api);
    expect(await recordSessions(c.api, TOK, byId("web@9", [["ok", SID(1), n, true]]), NOW)).toBe(0);
    expect(c.s.batches).toEqual([]);
  });

  it("the sweep of ids deletes at most `max` a call, the oldest first, and says whether more are left", async () => {
    const sql = d1();
    const n = NOW.getTime();
    for (let r = 0; r < 3; r++) await recordSessions(sql.api, TOK, byId("web@6", Array.from({ length: 40 }, (_, i) => ["ok", SID(1000 + r * 40 + i), n - 4 * DAY] as [PSession["status"], string, number])), at(-4 * DAY + r));
    await recordSessions(sql.api, TOK, byId("web@6", [["ok", SID(8), n]]), NOW);
    expect(await sweepSessionState(sql.api, NOW, 50)).toEqual({ more: true });
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 71 }]);
    expect(await sweepSessionState(sql.api, NOW, 50)).toEqual({ more: true });
    expect(await sweepSessionState(sql.api, NOW, 50)).toEqual({ more: false });
    expect(sql.rows("SELECT sid FROM session_state")).toEqual([{ sid: SID(8) }]);
    sql.db.exec("DROP TABLE session_state");
    expect(await sweepSessionState(sql.api, NOW)).toEqual({ more: false });
  });

  it("looks every session up by its id: no statement reads all of an app's ids", async () => {
    const sql = d1();
    const asked = new Set<string>();
    const api: D1Like = { prepare: (q) => (asked.add(q), sql.api.prepare(q)), batch: (stmts) => sql.api.batch(stmts) };
    await recordSessions(api, TOK, byId("web@5", [["ok", SID(1), NOW.getTime()]]), NOW);
    const plans = [...asked].flatMap((q) => sql.rows(`EXPLAIN QUERY PLAN ${q}`).map((r) => String(r.detail))).filter((x) => /session_state/.test(x));
    expect(plans.length).toBeGreaterThanOrEqual(5);
    for (const plan of plans) expect(plan).toMatch(/\(token=\? AND sid=\?\)/);
  });

  it("50 records with ids are 2 reads and 1 batch of at most 12 statements, at most 96 values each", async () => {
    const sql = d1();
    const c = counting(sql.api);
    const n = NOW.getTime();
    const list = Array.from({ length: 50 }, (_, i): [PSession["status"], string, number] => [(["ok", "errored", "crashed", "abnormal"] as const)[i % 4], SID(100 + i), n - (i % 3) * DAY - (i % 2) * HOUR]);
    expect(await recordSessions(c.api, TOK, byId("web@5", list), NOW)).toBe(50);
    expect(c.s.trips).toBe(3);
    expect(c.s.batches).toHaveLength(1);
    expect(c.s.batches[0]).toBeLessThanOrEqual(12);
    expect(c.s.maxParams).toBeLessThanOrEqual(96);
    expect(sql.rows("SELECT COUNT(*) AS n FROM session_state")).toEqual([{ n: 50 }]);
  });

  it(`sweepSessionState drops ids counted more than ${3} days ago; forgetReleases drops an app's ids`, async () => {
    const sql = d1();
    const n = NOW.getTime();
    await recordSessions(sql.api, TOK, byId("web@6", [["ok", SID(7), n - 4 * DAY]]), at(-4 * DAY));
    await recordSessions(sql.api, TOK, byId("web@6", [["ok", SID(8), n - HOUR]]), at(-HOUR));
    await recordSessions(sql.api, OTHER, byId("web@6", [["ok", SID(9), n - HOUR]]), at(-HOUR));
    expect(await sweepSessionState(sql.api, NOW)).toEqual({ more: false });
    expect(sql.rows("SELECT sid FROM session_state ORDER BY sid")).toEqual([{ sid: SID(8) }, { sid: SID(9) }]);
    await forgetReleases(sql.api, TOK);
    expect(sql.rows("SELECT sid FROM session_state")).toEqual([{ sid: SID(9) }]);
  });
});

describe("releaseOrder", () => {
  it("names the releases oldest first by first_seen, in one read", async () => {
    const sql = d1();
    await recordRelease(sql.api, TOK, "b", at(2 * MIN));
    await recordRelease(sql.api, TOK, "c", at(3 * MIN));
    await recordRelease(sql.api, TOK, "a", at(MIN));
    // seen again later: the order stays by first_seen
    await recordRelease(sql.api, TOK, "a", at(60 * MIN));
    await recordRelease(sql.api, OTHER, "zzz", NOW);
    const { api, s } = counting(sql.api);
    expect(await releaseOrder(api, TOK)).toEqual(["a", "b", "c"]);
    expect(s.trips).toBe(1);
    expect(await releaseOrder(sql.api, "gc_nobodynobodynobody")).toEqual([]);
  });
});

describe("retention and forgetting an app", () => {
  it("sweepReleases deletes old days, hours older than 48 hours, and releases no record named for the retention days", async () => {
    const sql = d1();
    const n = NOW.getTime();
    await recordRelease(sql.api, TOK, "ancient", at(-50 * DAY));
    await recordSessions(sql.api, TOK, sessions("old", [["ok", 5, n - 40 * DAY]]), at(-40 * DAY));
    await recordSessions(sql.api, TOK, sessions("old", [["ok", 2, n - 3 * DAY]]), at(-3 * DAY));
    await recordSessions(sql.api, TOK, sessions("new", [["ok", 1, n - HOUR]]), at(-HOUR));
    await recordSessions(sql.api, TOK, sessions(null, [["ok", 4, n - 40 * DAY]]), at(-40 * DAY));
    await sweepReleases(sql.api, NOW, 30);
    expect(sql.rows("SELECT release FROM releases ORDER BY release")).toEqual([{ release: "new" }, { release: "old" }]);
    expect(sql.rows("SELECT release, day, count FROM release_sessions ORDER BY release, day")).toEqual([
      { release: "new", day: "2026-12-05", count: 1 },
      { release: "old", day: "2026-12-02", count: 2 },
    ]);
    expect(sql.rows("SELECT release, hour FROM release_hours ORDER BY release")).toEqual([{ release: "new", hour: "2026-12-05T11" }]);
    // a release last seen 3 days ago goes with a retention of 2 days
    await sweepReleases(sql.api, NOW, 2);
    expect(sql.rows("SELECT release FROM releases")).toEqual([{ release: "new" }]);
    expect(sql.rows("SELECT release FROM release_sessions")).toEqual([{ release: "new" }]);
  });

  it("forgetReleases deletes everything of one app and nothing of another", async () => {
    const sql = d1();
    await recordSessions(sql.api, TOK, sessions("web@1", [["ok", 1, NOW.getTime()]]), NOW);
    await recordSessions(sql.api, TOK, sessions(null, [["ok", 1, NOW.getTime()]]), NOW);
    await recordSessions(sql.api, OTHER, sessions("web@1", [["ok", 1, NOW.getTime()]]), NOW);
    await forgetReleases(sql.api, TOK);
    for (const table of ["releases", "release_sessions", "release_hours"]) expect(sql.rows(`SELECT token FROM ${table}`)).toEqual([{ token: OTHER }]);
  });
});
