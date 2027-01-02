// Monitors (src/platform/monitors.ts, migration 0056): nextRun against known answers (steps, names, the day-of-month
// and day-of-week rule, month ends, leap days, impossible dates, daylight saving), check-ins and their runs, missed
// runs exactly once per expected run, timed-out runs, recovery, uptime checks (the host rule, the 3-failure rule, the
// probe's request), the caps, the reads, retention, and the work per call.
import { describe, expect, it } from "vitest";
import type { D1Like, D1Stmt } from "../src/dashboard.js";
import { INGEST_SCHEMA, readIngest } from "../src/platform/model.js";
import type { PBatch } from "../src/platform/model.js";
import {
  deleteMonitor,
  DOWN_AFTER,
  forgetMonitors,
  getMonitor,
  listMonitors,
  MISSES_STOP,
  MONITORS_MAX,
  NEVER_MS,
  nextRun,
  noteSweep,
  PROBES_AT_ONCE,
  recordCheckIns,
  RUNS_KEPT,
  scheduleWords,
  storeCheckIns,
  sweepMonitorRows,
  sweepMonitors,
  UPTIME_MAX,
  UPTIME_UA,
  upsertUptime,
  validTimezone,
} from "../src/platform/monitors.js";
import type { Schedule, SweepOptions } from "../src/platform/monitors.js";
import { d1 } from "./d1.js";

const TOK = "gc_monmonmonmonmonmonmon01";
const OTHER = "gc_monmonmonmonmonmonmon02";
const HOSTS = ["shop.example.com"];
const MIN = 60_000;
const NEVER = new Date(NEVER_MS).toISOString();
const t = (s: string): Date => new Date(s);
const plus = (d: Date, minutes: number): Date => new Date(d.getTime() + minutes * MIN);
const cron = (value: string): Schedule => ({ type: "crontab", value });

/** A check-in request as the collector hands it on: through model.ts, as an SDK would send it. */
const batchOf = (checkins: unknown[], now: Date): PBatch => readIngest({ schema: INGEST_SCHEMA, checkins }, now.getTime())!;

/** One check-in at `when`, sent at `when`. */
async function checkIn(db: D1Like, slug: string, status: string, when: string | Date, extra: Record<string, unknown> = {}, token = TOK) {
  const now = typeof when === "string" ? t(when) : when;
  return recordCheckIns(db, token, batchOf([{ slug, status, ts: now.getTime(), ...extra }], now), now);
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
    const w: D1Stmt = {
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

type Init = Parameters<NonNullable<SweepOptions["fetchFn"]>>[1];
/** A fetch stand-in that answers with the given status (or throws a network error for 0) and records each request. */
function fakeFetch(status: () => number) {
  const calls: { url: string; init: Init }[] = [];
  const fetchFn: SweepOptions["fetchFn"] = async (url, init) => {
    calls.push({ url, init });
    const s = status();
    if (s === 0) throw new TypeError("network error");
    return { status: s, body: null };
  };
  return { calls, fetchFn };
}

// --------------------------------------------------------------------------------------------- nextRun

describe("nextRun: crontab lines against known answers (UTC)", () => {
  const table: [string, string, string][] = [
    ["0 3 * * *", "2026-12-05T10:00:00Z", "2026-12-06T03:00:00.000Z"],
    // strictly after: a run at the very time is not the next one
    ["0 3 * * *", "2026-12-06T03:00:00Z", "2026-12-07T03:00:00.000Z"],
    ["0 3 * * *", "2026-12-06T02:59:59.999Z", "2026-12-06T03:00:00.000Z"],
    ["* * * * *", "2026-12-05T10:00:30Z", "2026-12-05T10:01:00.000Z"],
    ["*/15 * * * *", "2026-12-05T10:07:30Z", "2026-12-05T10:15:00.000Z"],
    ["*/15 * * * *", "2026-12-05T23:50:00Z", "2026-12-06T00:00:00.000Z"],
    // a single value with a step runs from it to the field's end
    ["5/20 * * * *", "2026-12-05T10:30:00Z", "2026-12-05T10:45:00.000Z"],
    ["5-20/5 9-17 * * 1-5", "2026-12-05T10:00:00Z", "2026-12-07T09:05:00.000Z"],
    ["0 9,17 * * *", "2026-12-05T09:00:00Z", "2026-12-05T17:00:00.000Z"],
    ["0 9 * JAN,JUL MON", "2026-12-05T10:00:00Z", "2027-01-04T09:00:00.000Z"],
    ["0 9 * jan,jul mon", "2026-12-05T10:00:00Z", "2027-01-04T09:00:00.000Z"],
    ["30 4 1 * *", "2026-12-01T04:30:00Z", "2027-01-01T04:30:00.000Z"],
    ["59 23 31 12 *", "2026-12-31T23:59:00Z", "2027-12-31T23:59:00.000Z"],
    // the words
    ["@hourly", "2026-12-05T10:00:00Z", "2026-12-05T11:00:00.000Z"],
    ["@daily", "2026-12-05T10:00:00Z", "2026-12-06T00:00:00.000Z"],
    ["@midnight", "2026-12-05T10:00:00Z", "2026-12-06T00:00:00.000Z"],
    ["@weekly", "2026-12-05T10:00:00Z", "2026-12-06T00:00:00.000Z"],
    ["@monthly", "2026-12-05T10:00:00Z", "2027-01-01T00:00:00.000Z"],
    ["@yearly", "2026-12-05T10:00:00Z", "2027-01-01T00:00:00.000Z"],
    ["@annually", "2026-12-05T10:00:00Z", "2027-01-01T00:00:00.000Z"],
    // 7 is Sunday too; 2026-12-05 is a Saturday
    ["0 0 * * 7", "2026-12-05T10:00:00Z", "2026-12-06T00:00:00.000Z"],
    ["0 0 * * 0", "2026-12-05T10:00:00Z", "2026-12-06T00:00:00.000Z"],
    ["0 12 * * 5-7", "2026-12-05T10:00:00Z", "2026-12-05T12:00:00.000Z"],
    ["0 12 * * FRI-SUN", "2026-12-05T13:00:00Z", "2026-12-06T12:00:00.000Z"],
    ["0 12 * * MON-SUN", "2026-12-05T13:00:00Z", "2026-12-06T12:00:00.000Z"],
    ["0 12 * * MON-FRI", "2026-12-05T13:00:00Z", "2026-12-07T12:00:00.000Z"],
    // day of month and day of week both given: either one is enough (the 13th, or a Friday)
    ["0 0 13 * FRI", "2026-12-05T10:00:00Z", "2026-12-11T00:00:00.000Z"],
    ["0 0 13 * FRI", "2026-12-11T00:00:00Z", "2026-12-13T00:00:00.000Z"],
    ["0 0 13 * FRI", "2026-12-13T00:00:00Z", "2026-12-18T00:00:00.000Z"],
    ["0 0 13 * *", "2026-12-05T10:00:00Z", "2026-12-13T00:00:00.000Z"],
    // a field that starts with * is not restricted, so both must match: odd days that are Sundays (6 December is even)
    ["0 0 */2 * SUN", "2026-12-05T10:00:00Z", "2026-12-13T00:00:00.000Z"],
    // the same days written as a range are restricted: an odd day or a Sunday
    ["0 0 1-31/2 * SUN", "2026-12-05T10:00:00Z", "2026-12-06T00:00:00.000Z"],
    ["0 0 1-31/2 * SUN", "2026-12-06T00:00:00Z", "2026-12-07T00:00:00.000Z"],
    // month ends
    ["0 0 31 * *", "2026-12-05T10:00:00Z", "2026-12-31T00:00:00.000Z"],
    ["0 0 31 * *", "2026-12-31T00:00:00Z", "2027-01-31T00:00:00.000Z"],
    ["0 0 31 * *", "2027-01-31T00:00:00Z", "2027-03-31T00:00:00.000Z"],
    ["0 0 30 * *", "2027-01-30T00:00:00Z", "2027-03-30T00:00:00.000Z"],
    ["0 0 28-31 2 *", "2027-02-28T00:00:00Z", "2028-02-28T00:00:00.000Z"],
    // leap days, across a century year that has none
    ["0 0 29 2 *", "2026-12-05T10:00:00Z", "2028-02-29T00:00:00.000Z"],
    ["0 0 29 2 *", "2096-03-01T00:00:00Z", "2104-02-29T00:00:00.000Z"],
  ];
  it.each(table)("%s after %s is %s", (line, after, want) => {
    expect(nextRun(cron(line), t(after)).toISOString()).toBe(want);
    expect(nextRun(cron(line), t(after), "UTC").toISOString()).toBe(want);
  });

  const never = [
    "0 0 31 2 *",
    "0 0 30 2 *",
    "0 0 31 4,6,9,11 *",
    "* * 31 2,4,6,9,11 *",
    "0 0 L * *",
    "0 0 1W * *",
    "0 0 * * 1#2",
    "61 * * * *",
    "* 24 * * *",
    "* * 0 * *",
    "* * * 13 *",
    "* * * * 8",
    "*/0 * * * *",
    "5-1 * * * *",
    "0 0 * * * *",
    "0 0 * *",
    "",
    "   ",
    "a b c d e",
    "1,,2 * * * *",
    ",* * * * *",
    "-5 * * * *",
    "1/x * * * *",
    "0 0 * FOO *",
    `${"1,".repeat(60)}1 * * * *`,
    "x".repeat(400),
  ];
  it.each(never)("%j has no date: far future", (line) => {
    expect(nextRun(cron(line), t("2026-12-05T10:00:00Z")).toISOString()).toBe(NEVER);
  });

  it("answers far future for a time it cannot use, and never throws", () => {
    expect(nextRun(cron("* * * * *"), new Date(Number.NaN)).getTime()).toBe(NEVER_MS);
    expect(nextRun(cron("* * * * *"), new Date(-1)).getTime()).toBe(NEVER_MS);
    expect(nextRun(cron("* * * * *"), new Date(NEVER_MS)).getTime()).toBe(NEVER_MS);
    expect(nextRun({ type: "nope" } as unknown as Schedule, t("2026-12-05T10:00:00Z")).getTime()).toBe(NEVER_MS);
    expect(nextRun({ type: "crontab", value: 42 } as unknown as Schedule, t("2026-12-05T10:00:00Z")).getTime()).toBe(NEVER_MS);
    expect(nextRun(null as unknown as Schedule, t("2026-12-05T10:00:00Z")).getTime()).toBe(NEVER_MS);
  });
});

describe("nextRun: time zones and daylight saving", () => {
  const table: [string, string, string, string][] = [
    // New York: 2026-03-08 02:00 EST becomes 03:00 EDT; 2026-11-01 02:00 EDT becomes 01:00 EST
    ["0 9 * * *", "America/New_York", "2026-03-06T15:00:00Z", "2026-03-07T14:00:00.000Z"],
    ["0 9 * * *", "America/New_York", "2026-03-07T15:00:00Z", "2026-03-08T13:00:00.000Z"],
    // 02:30 does not exist on 2026-03-08: not expected that day
    ["30 2 * * *", "America/New_York", "2026-03-07T08:00:00Z", "2026-03-09T06:30:00.000Z"],
    // the first quarter hour after the skipped stretch is 03:00 EDT
    ["*/15 * * * *", "America/New_York", "2026-03-08T06:45:00Z", "2026-03-08T07:00:00.000Z"],
    // 01:30 happens twice on 2026-11-01: expected once, at the first
    ["30 1 * * *", "America/New_York", "2026-10-31T12:00:00Z", "2026-11-01T05:30:00.000Z"],
    ["30 1 * * *", "America/New_York", "2026-11-01T05:30:00Z", "2026-11-02T06:30:00.000Z"],
    ["30 1 * * *", "America/New_York", "2026-11-01T06:10:00Z", "2026-11-02T06:30:00.000Z"],
    // a job every half hour is not expected again in the repeated hour: 02:00 EST is next
    ["*/30 * * * *", "America/New_York", "2026-11-01T05:30:00Z", "2026-11-01T07:00:00.000Z"],
    ["0 3 * * *", "America/New_York", "2026-10-31T12:00:00Z", "2026-11-01T08:00:00.000Z"],
    // Berlin: 2026-03-29 02:00 CET becomes 03:00 CEST; 2026-10-25 03:00 CEST becomes 02:00 CET
    ["0 3 * * *", "Europe/Berlin", "2026-03-28T12:00:00Z", "2026-03-29T01:00:00.000Z"],
    ["30 2 * * *", "Europe/Berlin", "2026-03-28T12:00:00Z", "2026-03-30T00:30:00.000Z"],
    ["30 2 * * *", "Europe/Berlin", "2026-10-24T12:00:00Z", "2026-10-25T00:30:00.000Z"],
    ["30 2 * * *", "Europe/Berlin", "2026-10-25T00:30:00Z", "2026-10-26T01:30:00.000Z"],
    // a zone with a half-hour offset and no clock changes
    ["0 9 * * *", "Asia/Kolkata", "2026-12-05T00:00:00Z", "2026-12-05T03:30:00.000Z"],
    ["0 0 1 1 *", "Pacific/Auckland", "2026-12-05T00:00:00Z", "2026-12-31T11:00:00.000Z"],
    // a name the runtime does not know is read as UTC
    ["0 3 * * *", "Mars/Olympus_Mons", "2026-12-05T10:00:00Z", "2026-12-06T03:00:00.000Z"],
  ];
  it.each(table)("%s in %s after %s is %s", (line, zone, after, want) => {
    expect(nextRun(cron(line), t(after), zone).toISOString()).toBe(want);
  });

  it("knows the zone names the runtime knows", () => {
    expect(validTimezone("Europe/Berlin")).toBe(true);
    expect(validTimezone("UTC")).toBe(true);
    expect(validTimezone("Mars/Olympus_Mons")).toBe(false);
    expect(validTimezone("")).toBe(false);
    expect(validTimezone(42)).toBe(false);
    expect(validTimezone("x".repeat(100))).toBe(false);
  });
});

describe("nextRun: intervals", () => {
  const table: [Schedule, string, string][] = [
    [{ type: "interval", value: 15, unit: "minute" }, "2026-12-05T10:07:30Z", "2026-12-05T10:22:30.000Z"],
    [{ type: "interval", value: 2, unit: "hour" }, "2026-12-05T10:07:30Z", "2026-12-05T12:07:30.000Z"],
    [{ type: "interval", value: 1, unit: "day" }, "2026-12-05T10:00:00Z", "2026-12-06T10:00:00.000Z"],
    [{ type: "interval", value: 2, unit: "week" }, "2026-12-05T10:00:00Z", "2026-12-19T10:00:00.000Z"],
    // a month keeps the day, or the month's last when it is shorter
    [{ type: "interval", value: 1, unit: "month" }, "2026-01-31T10:00:00Z", "2026-02-28T10:00:00.000Z"],
    [{ type: "interval", value: 1, unit: "month" }, "2028-01-31T10:00:00Z", "2028-02-29T10:00:00.000Z"],
    [{ type: "interval", value: 13, unit: "month" }, "2026-12-05T10:00:00Z", "2028-01-05T10:00:00.000Z"],
  ];
  it.each(table)("%j after %s is %s", (schedule, after, want) => {
    expect(nextRun(schedule, t(after)).toISOString()).toBe(want);
  });

  it("an interval it cannot use runs never", () => {
    const after = t("2026-12-05T10:00:00Z");
    expect(nextRun({ type: "interval", value: 0, unit: "minute" }, after).getTime()).toBe(NEVER_MS);
    expect(nextRun({ type: "interval", value: 1.5, unit: "hour" }, after).getTime()).toBe(NEVER_MS);
    expect(nextRun({ type: "interval", value: 1, unit: "year" } as unknown as Schedule, after).getTime()).toBe(NEVER_MS);
    expect(nextRun({ type: "interval", value: 1e12, unit: "week" }, after).getTime()).toBe(NEVER_MS);
    expect(nextRun({ type: "interval", value: 1e9, unit: "month" }, after).getTime()).toBe(NEVER_MS);
  });
});

describe("nextRun: bounded work", () => {
  it("the slowest schedules take at most a few milliseconds each (about 0.02 ms measured)", () => {
    const hard: [string, string, string | undefined][] = [
      ["0 0 31 2 *", "2026-12-05T10:00:00Z", undefined],
      ["* * 31 2,4,6,9,11 *", "2026-12-05T10:00:00Z", "America/New_York"],
      ["59 23 29 2 *", "2096-03-01T00:00:00Z", "Europe/Berlin"],
      ["*/30 * * * *", "2026-11-01T05:30:00Z", "America/New_York"],
    ];
    const start = performance.now();
    let n = 0;
    for (let i = 0; i < 200; i++) {
      for (const [line, after, zone] of hard) {
        nextRun(cron(line), t(after), zone);
        n++;
      }
    }
    const each = (performance.now() - start) / n;
    // measured at about 0.02 ms each on a laptop; the bound leaves room for a slow CI machine
    expect(each).toBeLessThan(5);
  });
});

describe("scheduleWords", () => {
  it("says a schedule in words", () => {
    expect(scheduleWords(null)).toBe("no schedule");
    expect(scheduleWords({ type: "interval", value: 1, unit: "hour" })).toBe("every hour");
    expect(scheduleWords({ type: "interval", value: 15, unit: "minute" })).toBe("every 15 minutes");
    expect(scheduleWords(cron("* * * * *"))).toBe("every minute");
    expect(scheduleWords(cron("*/5 * * * *"))).toBe("every 5 minutes");
    expect(scheduleWords(cron("7 * * * *"))).toBe("every hour at minute 7");
    expect(scheduleWords(cron("0 */2 * * *"))).toBe("every 2 hours at minute 0");
    expect(scheduleWords(cron("0 3 * * *"))).toBe("every day at 03:00 UTC");
    expect(scheduleWords(cron("@daily"))).toBe("every day at 00:00 UTC");
    expect(scheduleWords(cron("30 9 * * 1-5"), "Europe/Berlin")).toBe("every weekday at 09:30 (Europe/Berlin)");
    expect(scheduleWords(cron("0 0 * * 7"))).toBe("every Sunday at 00:00 UTC");
    expect(scheduleWords(cron("0 8 * * 1,3"))).toBe("on Monday and Wednesday at 08:00 UTC");
    expect(scheduleWords(cron("0 4 1 * *"))).toBe("on day 1 of every month at 04:00 UTC");
    expect(scheduleWords(cron("0 0 25 12 *"))).toBe("every year on 25 December at 00:00 UTC");
    expect(scheduleWords(cron("0 0 13 * FRI"))).toBe('cron "0 0 13 * FRI" UTC');
    expect(scheduleWords(cron("0 0 L * *"))).toBe('cron "0 0 L * *" (not understood, no run is expected)');
    // a zone the runtime does not know is said as UTC, as it is read
    expect(scheduleWords(cron("0 3 * * *"), "Mars/Olympus_Mons")).toBe("every day at 03:00 UTC");
  });
});

// --------------------------------------------------------------------------------------------- check-ins

describe("recordCheckIns", () => {
  const ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const HEX = "aaaaaaaabbbbccccddddeeeeeeeeeeee";

  it("creates the monitor with its schedule; a start opens a run, its end closes it with its duration", async () => {
    const sql = d1();
    const changes = await checkIn(sql.api, "nightly", "in_progress", "2026-12-05T03:00:05Z", { id: ID, config: { schedule: { type: "crontab", value: "0 3 * * *" }, maxRuntimeMin: 60 } });
    expect(changes).toEqual([]);
    expect(sql.rows("SELECT kind, schedule_type, schedule_value, timezone, margin_min, max_runtime_min, state, next_at, due_at, last_status FROM monitors")).toEqual([
      { kind: "cron", schedule_type: "crontab", schedule_value: "0 3 * * *", timezone: null, margin_min: null, max_runtime_min: 60, state: "unknown", next_at: "2026-12-06T03:00:00.000Z", due_at: "2026-12-06T03:05:00.000Z", last_status: "in_progress" },
    ]);
    expect(sql.rows("SELECT id, at, status, ms, deadline FROM monitor_runs")).toEqual([{ id: HEX, at: "2026-12-05T03:00:05.000Z", status: "in_progress", ms: null, deadline: "2026-12-05T04:00:05.000Z" }]);

    // from unknown to ok is no change to report
    expect(await checkIn(sql.api, "nightly", "ok", "2026-12-05T03:10:05Z", { id: ID, ms: 600_000 })).toEqual([]);
    expect(sql.rows("SELECT id, at, status, ms, deadline FROM monitor_runs")).toEqual([{ id: HEX, at: "2026-12-05T03:00:05.000Z", status: "ok", ms: 600_000, deadline: null }]);
    expect(sql.rows("SELECT state, next_at, last_status, last_ms, schedule_value FROM monitors")).toEqual([{ state: "ok", next_at: "2026-12-06T03:00:00.000Z", last_status: "ok", last_ms: 600_000, schedule_value: "0 3 * * *" }]);
  });

  it("without ids an end closes the newest open run, and its duration is the time between them", async () => {
    const sql = d1();
    await checkIn(sql.api, "sync", "in_progress", "2026-12-05T03:00:00Z");
    await checkIn(sql.api, "sync", "ok", "2026-12-05T03:02:30Z");
    expect(sql.rows("SELECT id, status, ms, deadline FROM monitor_runs")).toEqual([{ id: "t2026-12-05T03:00:00.000Z", status: "ok", ms: 150_000, deadline: null }]);
  });

  it("an end with no open run is a finished run of its own that started ms before it", async () => {
    const sql = d1();
    await checkIn(sql.api, "beat", "ok", "2026-12-05T03:10:00Z", { ms: 60_000, config: { schedule: { type: "interval", value: 1, unit: "hour" } } });
    expect(sql.rows("SELECT at, status, ms FROM monitor_runs")).toEqual([{ at: "2026-12-05T03:09:00.000Z", status: "ok", ms: 60_000 }]);
    expect(sql.rows("SELECT state, next_at, due_at FROM monitors")).toEqual([{ state: "ok", next_at: "2026-12-05T04:10:00.000Z", due_at: "2026-12-05T04:15:00.000Z" }]);
  });

  it("an end whose id matches no run closes the run that started without an id, so it never times out", async () => {
    const sql = d1();
    await checkIn(sql.api, "mixed", "in_progress", "2026-12-05T03:00:00Z", { id: "not-hex!" });
    await checkIn(sql.api, "mixed", "ok", "2026-12-05T03:05:00Z", { id: ID });
    expect(sql.rows("SELECT id, status, ms FROM monitor_runs")).toEqual([{ id: HEX, status: "ok", ms: 300_000 }]);
    expect(await sweepMonitors(sql.api, t("2026-12-05T04:00:00Z"))).toEqual([]);
  });

  it("every failed run is reported; the first run without an error after it is a recovery", async () => {
    const sql = d1();
    const cfg = { config: { schedule: { type: "interval", value: 1, unit: "hour" } } };
    const a = await checkIn(sql.api, "report", "error", "2026-12-05T03:00:00Z", { ms: 2500, ...cfg });
    expect(a).toEqual([{ token: TOK, slug: "report", kind: "cron", change: "failed", was: "unknown", at: "2026-12-05T03:00:00.000Z", detail: "The job reported an error after 2.5 s." }]);
    const b = await checkIn(sql.api, "report", "error", "2026-12-05T04:00:00Z");
    expect(b).toEqual([{ token: TOK, slug: "report", kind: "cron", change: "failed", was: "failing", at: "2026-12-05T04:00:00.000Z", detail: "The job reported an error. 2 failed runs in a row." }]);
    expect(sql.rows("SELECT state, since, fails FROM monitors")).toEqual([{ state: "failing", since: "2026-12-05T03:00:00.000Z", fails: 2 }]);
    const c = await checkIn(sql.api, "report", "ok", "2026-12-05T05:00:00Z");
    expect(c).toEqual([{ token: TOK, slug: "report", kind: "cron", change: "recovered", was: "failing", at: "2026-12-05T05:00:00.000Z", detail: "The job finished without an error. It was failing before." }]);
    expect(sql.rows("SELECT state, since, fails FROM monitors")).toEqual([{ state: "ok", since: "2026-12-05T05:00:00.000Z", fails: 0 }]);
    expect(await checkIn(sql.api, "report", "ok", "2026-12-05T06:00:00Z")).toEqual([]);
  });

  it("two requests at once that end a failing job report one recovery", async () => {
    const sql = d1();
    await checkIn(sql.api, "twice", "error", "2026-12-05T03:00:00Z");
    const db = serial(sql.api);
    const [a, b] = await Promise.all([checkIn(db, "twice", "ok", "2026-12-05T03:05:00Z"), checkIn(db, "twice", "ok", "2026-12-05T03:05:01Z")]);
    expect([...a, ...b].map((c) => c.change)).toEqual(["recovered"]);
  });

  it("two check-ins of one request are taken in time order", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:10:00Z");
    const changes = await recordCheckIns(
      sql.api,
      TOK,
      batchOf(
        [
          { slug: "pair", status: "ok", ts: now.getTime() },
          { slug: "pair", status: "error", ts: now.getTime() - 5 * MIN },
        ],
        now,
      ),
      now,
    );
    expect(changes.map((c) => c.change)).toEqual(["failed", "recovered"]);
    expect(sql.rows("SELECT state FROM monitors")).toEqual([{ state: "ok" }]);
  });

  it("a check-in older than the newest is kept as a run and changes nothing else", async () => {
    const sql = d1();
    await checkIn(sql.api, "late", "ok", "2026-12-05T03:10:00Z");
    // sent later, but it happened earlier
    const now = t("2026-12-05T03:20:00Z");
    expect(await recordCheckIns(sql.api, TOK, batchOf([{ slug: "late", status: "error", ts: t("2026-12-05T03:05:00Z").getTime() }], now), now)).toEqual([]);
    expect(sql.rows("SELECT state, last_status, fails FROM monitors")).toEqual([{ state: "ok", last_status: "ok", fails: 0 }]);
    expect(sql.rows("SELECT status FROM monitor_runs ORDER BY at")).toEqual([{ status: "error" }, { status: "ok" }]);
    // a late start with no id opens no run: it could never be matched to its end, and would time out by mistake
    await recordCheckIns(sql.api, TOK, batchOf([{ slug: "late", status: "in_progress", ts: t("2026-12-05T03:01:00Z").getTime() }], now), now);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE status = 'in_progress'")).toEqual([{ n: 0 }]);
  });

  it("a config with a schedule replaces the settings; one without changes only the fields it names", async () => {
    const sql = d1();
    await checkIn(sql.api, "cfg", "ok", "2026-12-05T03:00:10Z", { config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 10, timezone: "Europe/Berlin" } });
    expect(sql.rows("SELECT schedule_value, margin_min, timezone, next_at, due_at FROM monitors")).toEqual([
      { schedule_value: "0 3 * * *", margin_min: 10, timezone: "Europe/Berlin", next_at: "2026-12-06T02:00:00.000Z", due_at: "2026-12-06T02:10:00.000Z" },
    ]);
    await checkIn(sql.api, "cfg", "ok", "2026-12-05T04:00:00Z", { config: { maxRuntimeMin: 45 } });
    expect(sql.rows("SELECT schedule_value, margin_min, timezone, max_runtime_min, next_at FROM monitors")).toEqual([
      { schedule_value: "0 3 * * *", margin_min: 10, timezone: "Europe/Berlin", max_runtime_min: 45, next_at: "2026-12-06T02:00:00.000Z" },
    ]);
    // a check-in without a config keeps everything
    await checkIn(sql.api, "cfg", "ok", "2026-12-05T05:00:00Z");
    expect(sql.rows("SELECT schedule_value, margin_min, max_runtime_min FROM monitors")).toEqual([{ schedule_value: "0 3 * * *", margin_min: 10, max_runtime_min: 45 }]);
    // a new schedule: the old settings go, the next expected run follows the new schedule at once
    await checkIn(sql.api, "cfg", "ok", "2026-12-05T06:00:00Z", { config: { schedule: { type: "interval", value: 30, unit: "minute" }, timezone: "Not/AZone" } });
    expect(sql.rows("SELECT schedule_type, schedule_value, schedule_unit, margin_min, timezone, max_runtime_min, next_at, due_at FROM monitors")).toEqual([
      { schedule_type: "interval", schedule_value: "30", schedule_unit: "minute", margin_min: null, timezone: null, max_runtime_min: null, next_at: "2026-12-05T06:30:00.000Z", due_at: "2026-12-05T06:35:00.000Z" },
    ]);
  });

  it("keeps the newest 30 runs of a job", async () => {
    const sql = d1();
    const base = t("2026-12-05T00:00:00Z").getTime();
    for (let round = 0; round < 2; round++) {
      const now = new Date(base + (round * 20 + 19) * MIN);
      const list = Array.from({ length: 20 }, (_, i) => ({ slug: "often", status: "ok", ms: 1000, ts: base + (round * 20 + i) * MIN }));
      await recordCheckIns(sql.api, TOK, batchOf(list, now), now);
    }
    const runs = sql.rows("SELECT at FROM monitor_runs ORDER BY at");
    expect(runs).toHaveLength(RUNS_KEPT);
    expect(runs[0]).toEqual({ at: new Date(base + 10 * MIN - 1000).toISOString() });
  });

  it("at most 100 jobs per app; past that a check-in is dropped, and another app is not affected", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    for (let b = 0; b < MONITORS_MAX / 20; b++) {
      await recordCheckIns(sql.api, TOK, batchOf(Array.from({ length: 20 }, (_, i) => ({ slug: `job-${b * 20 + i}`, status: "ok", ts: now.getTime() })), now), now);
    }
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitors WHERE token = ?", TOK)).toEqual([{ n: MONITORS_MAX }]);
    expect(await checkIn(sql.api, "one-too-many", "error", now)).toEqual([]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitors WHERE slug = 'one-too-many'")).toEqual([{ n: 0 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE slug = 'one-too-many'")).toEqual([{ n: 0 }]);
    // the SDK is told: a check-in that was not kept is counted
    const mixed = batchOf([{ slug: "one-too-many", status: "in_progress" }, { slug: "one-too-many", status: "error" }, { slug: "job-7", status: "ok" }], now);
    expect(await storeCheckIns(sql.api, TOK, mixed, now)).toEqual({ changes: [], dropped: 2 });
    // a job the app already has still checks in
    expect((await checkIn(sql.api, "job-7", "error", now)).map((c) => c.change)).toEqual(["failed"]);
    expect((await checkIn(sql.api, "one-too-many", "error", now, {}, OTHER)).map((c) => c.change)).toEqual(["failed"]);
  });

  it("a check-in for the name of an uptime check is dropped", async () => {
    const sql = d1();
    const up = await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/health", intervalMin: 5 }, HOSTS, t("2026-12-05T03:00:00Z"));
    if (!up.ok) throw new Error(up.reason);
    expect(await checkIn(sql.api, up.slug, "error", "2026-12-05T03:01:00Z")).toEqual([]);
    expect(sql.rows("SELECT kind, state FROM monitors")).toEqual([{ kind: "uptime", state: "unknown" }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs")).toEqual([{ n: 0 }]);
  });

  it("hostile input: names are cleaned by the model, a schedule it cannot read expects nothing, 20 per request", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    const list = [
      { slug: "../../etc/passwd", status: "ok", ts: now.getTime() },
      { slug: "x".repeat(500), status: "ok", ts: now.getTime() },
      { slug: "weird", status: "exploded", ts: now.getTime() },
      { slug: "six", status: "ok", ts: now.getTime(), config: { schedule: { type: "crontab", value: "0 0 3 * * *" } } },
      { slug: "feb", status: "ok", ts: now.getTime(), config: { schedule: { type: "crontab", value: "0 0 31 2 *" } } },
      ...Array.from({ length: 30 }, (_, i) => ({ slug: `bulk-${i}`, status: "ok", ts: now.getTime() })),
    ];
    const batch = batchOf(list, now);
    expect(batch.checkins).toHaveLength(20);
    const { api, s } = counting(sql.api);
    await recordCheckIns(api, TOK, batch, now);
    // 1 read and 1 batch; at most 3 statements per check-in plus 1; at most 99 values a statement
    expect(s.trips).toBe(2);
    expect(s.batches[0]).toBeLessThanOrEqual(61);
    expect(s.maxParams).toBeLessThanOrEqual(99);
    const slugs = sql.rows("SELECT slug FROM monitors ORDER BY slug").map((r) => r.slug as string);
    expect(slugs).toContain("etc-passwd");
    expect(slugs).toContain("x".repeat(50));
    expect(slugs).not.toContain("weird");
    expect(sql.rows("SELECT slug, next_at, due_at FROM monitors WHERE slug IN ('six', 'feb') ORDER BY slug")).toEqual([
      { slug: "feb", next_at: null, due_at: null },
      { slug: "six", next_at: null, due_at: null },
    ]);
    expect(await sweepMonitors(sql.api, t("2030-01-01T00:00:00Z"))).toEqual([]);
  });

  it("20 starts and ends of one request stay within the bound", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    const list = Array.from({ length: 20 }, (_, i) => ({ slug: `j${i % 10}`, status: i < 10 ? "in_progress" : "error", ts: now.getTime() + i, ...(i % 2 ? {} : { id: `${String(i % 10).padStart(8, "0")}cafe` }) }));
    const { api, s } = counting(sql.api);
    const changes = await recordCheckIns(api, TOK, batchOf(list, now), now);
    expect(s.trips).toBe(2);
    expect(s.batches[0]).toBeLessThanOrEqual(61);
    expect(changes.filter((c) => c.change === "failed")).toHaveLength(10);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE status = 'in_progress'")).toEqual([{ n: 0 }]);
  });

  it("an empty request does nothing", async () => {
    const sql = d1();
    const { api, s } = counting(sql.api);
    expect(await recordCheckIns(api, TOK, { checkins: [] }, t("2026-12-05T03:00:00Z"))).toEqual([]);
    expect(s.trips).toBe(0);
  });

  /** A check-in at `when` that reaches the collector at `sent`. */
  const late = (db: D1Like, slug: string, status: string, when: string, sent: string, extra: Record<string, unknown> = {}) =>
    recordCheckIns(db, TOK, batchOf([{ slug, status, ts: t(when).getTime(), ...extra }], t(sent)), t(sent));

  it("two requests at once that arrive out of order: the older check-in, read before the newer was stored, changes nothing but its run", async () => {
    const sql = d1();
    await checkIn(sql.api, "job", "ok", "2026-12-05T03:00:00Z");
    const db = serial(sql.api);
    // both read the monitor first; the newer ok is stored first
    const [a, b] = await Promise.all([late(db, "job", "ok", "2026-12-05T03:10:00Z", "2026-12-05T03:10:01Z"), late(db, "job", "error", "2026-12-05T03:05:00Z", "2026-12-05T03:10:01Z")]);
    expect([...a, ...b]).toEqual([]);
    expect(sql.rows("SELECT state, last_status, fails, last_at FROM monitors")).toEqual([{ state: "ok", last_status: "ok", fails: 0, last_at: "2026-12-05T03:10:00.000Z" }]);
    expect(sql.rows("SELECT status FROM monitor_runs ORDER BY at")).toEqual([{ status: "ok" }, { status: "error" }, { status: "ok" }]);
    // the same with a failing job: an older ok stored after a newer error is no recovery
    await checkIn(sql.api, "job", "error", "2026-12-05T04:00:00Z");
    const [c, d] = await Promise.all([late(db, "job", "error", "2026-12-05T04:10:00Z", "2026-12-05T04:10:01Z"), late(db, "job", "ok", "2026-12-05T04:05:00Z", "2026-12-05T04:10:01Z")]);
    expect([...c, ...d].map((x) => x.change)).toEqual(["failed"]);
    expect(sql.rows("SELECT state, fails FROM monitors")).toEqual([{ state: "failing", fails: 2 }]);
  });

  it("a check-in worked out under the old schedule cannot undo a new schedule stored at the same time", async () => {
    const sql = d1();
    await checkIn(sql.api, "job", "ok", "2026-12-05T03:00:00Z", { config: { schedule: { type: "crontab", value: "0 3 * * *" } } });
    const db = serial(sql.api);
    await Promise.all([
      checkIn(db, "job", "ok", "2026-12-05T03:01:00Z", { config: { schedule: { type: "crontab", value: "*/15 * * * *" } } }),
      // read the daily schedule: its next start would be tomorrow
      checkIn(db, "job", "in_progress", "2026-12-05T03:01:00Z"),
    ]);
    expect(sql.rows("SELECT schedule_value, next_at, due_at FROM monitors")).toEqual([{ schedule_value: "*/15 * * * *", next_at: "2026-12-05T03:15:00.000Z", due_at: "2026-12-05T03:20:00.000Z" }]);
    expect((await sweepMonitors(sql.api, t("2026-12-05T03:20:00Z"))).map((c) => c.at)).toEqual(["2026-12-05T03:15:00.000Z"]);
  });

  it("a config without a schedule, stored at the same time as a new schedule, changes only the field it names", async () => {
    const sql = d1();
    await checkIn(sql.api, "job", "ok", "2026-12-05T03:00:00Z", { config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 10 } });
    const db = serial(sql.api);
    await Promise.all([
      checkIn(db, "job", "ok", "2026-12-05T03:01:00Z", { config: { schedule: { type: "interval", value: 30, unit: "minute" }, marginMin: 2 } }),
      checkIn(db, "job", "ok", "2026-12-05T03:01:00Z", { config: { maxRuntimeMin: 45 } }),
    ]);
    expect(sql.rows("SELECT schedule_type, schedule_value, margin_min, max_runtime_min, next_at, due_at FROM monitors")).toEqual([
      { schedule_type: "interval", schedule_value: "30", margin_min: 2, max_runtime_min: 45, next_at: "2026-12-05T03:31:00.000Z", due_at: "2026-12-05T03:33:00.000Z" },
    ]);
  });

  it("a start with no id stored after its end (two requests at once) opens no run, so it never times out", async () => {
    const sql = d1();
    await checkIn(sql.api, "quick", "ok", "2026-12-05T02:00:00Z");
    const db = serial(sql.api);
    // a 2-second job: both check-ins read the monitor before either is stored, and the end is stored first
    await Promise.all([late(db, "quick", "ok", "2026-12-05T03:00:02Z", "2026-12-05T03:00:02Z"), late(db, "quick", "in_progress", "2026-12-05T03:00:00Z", "2026-12-05T03:00:02Z")]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE status = 'in_progress'")).toEqual([{ n: 0 }]);
    expect(await sweepMonitors(sql.api, t("2026-12-05T04:00:00Z"))).toEqual([]);
    expect(sql.rows("SELECT last_status FROM monitors")).toEqual([{ last_status: "ok" }]);
  });

  it("a delayed end closes the open run that started before it, not a newer one", async () => {
    const sql = d1();
    await checkIn(sql.api, "etl", "in_progress", "2026-12-05T03:00:00Z");
    await checkIn(sql.api, "etl", "in_progress", "2026-12-05T03:10:00Z");
    // the first run's end was sent at 03:05 and arrives at 03:11
    await late(sql.api, "etl", "ok", "2026-12-05T03:05:00Z", "2026-12-05T03:11:00Z");
    expect(sql.rows("SELECT id, status, ms FROM monitor_runs ORDER BY at")).toEqual([
      { id: "t2026-12-05T03:00:00.000Z", status: "ok", ms: 300_000 },
      { id: "t2026-12-05T03:10:00.000Z", status: "in_progress", ms: null },
    ]);
    await checkIn(sql.api, "etl", "ok", "2026-12-05T03:12:00Z");
    expect(sql.rows("SELECT status, ms FROM monitor_runs ORDER BY at")).toEqual([
      { status: "ok", ms: 300_000 },
      { status: "ok", ms: 120_000 },
    ]);
    expect(await sweepMonitors(sql.api, t("2026-12-05T04:00:00Z"))).toEqual([]);

    // the same when the end has an id that matches no run: an end before every open run is a run of its own
    const two = d1();
    await checkIn(two.api, "etl", "in_progress", "2026-12-05T03:10:00Z");
    await late(two.api, "etl", "ok", "2026-12-05T03:05:00Z", "2026-12-05T03:11:00Z", { id: ID, ms: 60_000 });
    expect(two.rows("SELECT id, at, status FROM monitor_runs ORDER BY at")).toEqual([
      { id: HEX, at: "2026-12-05T03:04:00.000Z", status: "ok" },
      { id: "t2026-12-05T03:10:00.000Z", at: "2026-12-05T03:10:00.000Z", status: "in_progress" },
    ]);
  });
});

// --------------------------------------------------------------------------------------------- the minute sweep: jobs

describe("sweepMonitors: missed runs", () => {
  it("a missed run is reported exactly once, one per expected run", async () => {
    const sql = d1();
    await checkIn(sql.api, "nightly", "ok", "2026-12-05T03:00:10Z", { config: { schedule: { type: "crontab", value: "0 3 * * *" } } });
    expect(await sweepMonitors(sql.api, t("2026-12-06T03:04:59Z"))).toEqual([]);
    expect(await sweepMonitors(sql.api, t("2026-12-06T03:05:00Z"))).toEqual([
      { token: TOK, slug: "nightly", kind: "cron", change: "missed", was: "ok", at: "2026-12-06T03:00:00.000Z", detail: "No check-in for the run expected at 2026-12-06 03:00 UTC, 5 minutes after it was due." },
    ]);
    for (const at of ["2026-12-06T03:05:00Z", "2026-12-06T03:06:00Z", "2026-12-06T12:00:00Z", "2026-12-07T03:04:00Z"]) expect(await sweepMonitors(sql.api, t(at))).toEqual([]);
    const second = await sweepMonitors(sql.api, t("2026-12-07T03:05:00Z"));
    expect(second.map((c) => [c.change, c.was, c.at, c.detail.endsWith("2 missed runs in a row.")])).toEqual([["missed", "missed", "2026-12-07T03:00:00.000Z", true]]);
    expect(sql.rows("SELECT id, at, status FROM monitor_runs WHERE status = 'missed' ORDER BY at")).toEqual([
      { id: "m2026-12-06T03:00:00.000Z", at: "2026-12-06T03:00:00.000Z", status: "missed" },
      { id: "m2026-12-07T03:00:00.000Z", at: "2026-12-07T03:00:00.000Z", status: "missed" },
    ]);
    expect(sql.rows("SELECT state, since, misses, next_at FROM monitors")).toEqual([{ state: "missed", since: "2026-12-06T03:05:00.000Z", misses: 2, next_at: "2026-12-08T03:00:00.000Z" }]);
    // the job comes back
    const back = await checkIn(sql.api, "nightly", "ok", "2026-12-07T03:20:00Z");
    expect(back).toEqual([{ token: TOK, slug: "nightly", kind: "cron", change: "recovered", was: "missed", at: "2026-12-07T03:20:00.000Z", detail: "The job finished without an error. It was missed before." }]);
    expect(sql.rows("SELECT state, misses FROM monitors")).toEqual([{ state: "ok", misses: 0 }]);
  });

  it("a start within the margin counts for its run; a late check-in moves nothing back", async () => {
    const sql = d1();
    await checkIn(sql.api, "job", "ok", "2026-12-05T03:00:00Z", { config: { schedule: { type: "crontab", value: "0 * * * *" }, marginMin: 10 } });
    await checkIn(sql.api, "job", "in_progress", "2026-12-05T04:09:00Z");
    expect(await sweepMonitors(sql.api, t("2026-12-05T04:10:00Z"))).toEqual([]);
    expect(sql.rows("SELECT next_at FROM monitors")).toEqual([{ next_at: "2026-12-05T05:00:00.000Z" }]);
  });

  it("two sweeps at once report a missed run once", async () => {
    const sql = d1();
    await checkIn(sql.api, "j", "ok", "2026-12-05T03:00:00Z", { config: { schedule: { type: "interval", value: 1, unit: "hour" } } });
    const now = t("2026-12-05T04:05:00Z");
    // both read the job as due before either writes
    const order: string[] = [];
    const db = serial({ prepare: (q) => sql.api.prepare(q), batch: (stmts) => (order.push(stmts.length === 2 ? "read" : "write"), sql.api.batch(stmts)) });
    const [a, b] = await Promise.all([sweepMonitors(db, now), sweepMonitors(db, now)]);
    expect(order).toEqual(["read", "read", "write", "write"]);
    expect([...a, ...b].map((c) => c.change)).toEqual(["missed"]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE status = 'missed'")).toEqual([{ n: 1 }]);
  });

  it("a late sweep counts the runs it did not see in time as one missed run, then goes on with the schedule", async () => {
    const sql = d1();
    await checkIn(sql.api, "tick", "ok", "2026-12-05T03:00:10Z", { config: { schedule: { type: "crontab", value: "*/10 * * * *" } } });
    const late = await sweepMonitors(sql.api, t("2026-12-05T04:00:00Z"));
    expect(late.map((c) => [c.change, c.at])).toEqual([["missed", "2026-12-05T03:10:00.000Z"]]);
    expect(sql.rows("SELECT next_at, due_at FROM monitors")).toEqual([{ next_at: "2026-12-05T04:00:00.000Z", due_at: "2026-12-05T04:05:00.000Z" }]);
    expect(await sweepMonitors(sql.api, t("2026-12-05T04:01:00Z"))).toEqual([]);
    expect((await sweepMonitors(sql.api, t("2026-12-05T04:05:00Z"))).map((c) => c.at)).toEqual(["2026-12-05T04:00:00.000Z"]);
  });

  it(`a job stops being expected after ${MISSES_STOP} missed runs in a row, until it checks in again`, async () => {
    const sql = d1();
    const start = t("2026-12-05T03:00:00Z");
    await checkIn(sql.api, "gone", "ok", start, { config: { schedule: { type: "interval", value: 1, unit: "minute" }, marginMin: 1 } });
    let missed = 0;
    let last = "";
    for (let i = 2; i < 40; i++) {
      const c = await sweepMonitors(sql.api, plus(start, i));
      missed += c.length;
      if (c.length) last = c[0]!.detail;
    }
    expect(missed).toBe(MISSES_STOP);
    expect(last).toContain(`After ${MISSES_STOP} missed runs in a row the job is no longer expected until it checks in again.`);
    expect(sql.rows("SELECT state, next_at, due_at FROM monitors")).toEqual([{ state: "missed", next_at: null, due_at: null }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs")).toEqual([{ n: RUNS_KEPT }]);
    await checkIn(sql.api, "gone", "ok", plus(start, 50));
    expect(sql.rows("SELECT next_at FROM monitors")).toEqual([{ next_at: plus(start, 51).toISOString() }]);
  });

  it("a job with no schedule is never missed", async () => {
    const sql = d1();
    await checkIn(sql.api, "free", "ok", "2026-12-05T03:00:00Z");
    expect(await sweepMonitors(sql.api, t("2027-12-05T03:00:00Z"))).toEqual([]);
  });
});

describe("sweepMonitors: runs that take too long", () => {
  it("every change carries the job's state before it, so one more run in the same state is told from a change of state", async () => {
    const sql = d1();
    const ID = "0123456789abcdef0123456789abcdef";
    const was = (cs: { change: string; was: string }[]) => cs.map((c) => [c.change, c.was]);
    const cfg = { config: { schedule: { type: "interval", value: 1, unit: "hour" }, maxRuntimeMin: 10 } };
    expect(was(await checkIn(sql.api, "sync", "error", "2026-12-05T03:00:00Z", cfg))).toEqual([["failed", "unknown"]]);
    // a run of the failing job starts and never ends: timed out, and it was failing already
    await checkIn(sql.api, "sync", "in_progress", "2026-12-05T04:00:00Z", { id: ID });
    expect(was(await sweepMonitors(sql.api, t("2026-12-05T04:10:00Z")))).toEqual([["timed-out", "failing"]]);
    // the next expected run gets no check-in: missed, from failing; the one after it, missed again
    expect(was(await sweepMonitors(sql.api, t("2026-12-05T05:05:00Z")))).toEqual([["missed", "failing"]]);
    expect(was(await sweepMonitors(sql.api, t("2026-12-05T06:05:00Z")))).toEqual([["missed", "missed"]]);
    expect(was(await checkIn(sql.api, "sync", "error", "2026-12-05T06:30:00Z"))).toEqual([["failed", "missed"]]);
    expect(was(await checkIn(sql.api, "sync", "error", "2026-12-05T06:40:00Z"))).toEqual([["failed", "failing"]]);
  });

  it("a run with no end after its longest run time is timed out once; its late end is a recovery", async () => {
    const sql = d1();
    const ID = "0123456789abcdef0123456789abcdef";
    await checkIn(sql.api, "etl", "in_progress", "2026-12-05T03:00:00Z", { id: ID, config: { maxRuntimeMin: 30 } });
    expect(await sweepMonitors(sql.api, t("2026-12-05T03:29:59Z"))).toEqual([]);
    expect(await sweepMonitors(sql.api, t("2026-12-05T03:30:00Z"))).toEqual([
      { token: TOK, slug: "etl", kind: "cron", change: "timed-out", was: "unknown", at: "2026-12-05T03:30:00.000Z", detail: "The run that started at 2026-12-05 03:00 UTC reported no end within 30 minutes." },
    ]);
    expect(await sweepMonitors(sql.api, t("2026-12-05T03:31:00Z"))).toEqual([]);
    expect(sql.rows("SELECT status, ms, deadline FROM monitor_runs")).toEqual([{ status: "timeout", ms: 1_800_000, deadline: null }]);
    expect(sql.rows("SELECT state, since, fails FROM monitors")).toEqual([{ state: "failing", since: "2026-12-05T03:30:00.000Z", fails: 1 }]);
    const end = await checkIn(sql.api, "etl", "ok", "2026-12-05T03:40:00Z", { id: ID });
    expect(end.map((c) => c.change)).toEqual(["recovered"]);
    expect(sql.rows("SELECT status, ms FROM monitor_runs")).toEqual([{ status: "ok", ms: 2_400_000 }]);
  });

  it("a run that hangs is told although 30 newer runs of the job came after it; so is one when every run hangs", async () => {
    for (const all of [false, true]) {
      const sql = d1();
      const start = t("2026-12-05T12:00:00Z");
      const told: string[] = [];
      for (let m = 0; m <= 40; m++) {
        const id = (m + 1).toString(16).padStart(32, "c");
        await checkIn(sql.api, "tick", "in_progress", plus(start, m), { id, config: { schedule: cron("* * * * *") } });
        // the other runs end 10 s later
        if (!all && m > 0) await checkIn(sql.api, "tick", "ok", new Date(plus(start, m).getTime() + 10_000), { id });
        for (const c of await sweepMonitors(sql.api, new Date(plus(start, m).getTime() + 20_000))) told.push(`${m} ${c.change} ${c.detail.slice(24, 44)}`);
      }
      expect(told[0]).toBe("30 timed-out 2026-12-05 12:00 UTC");
      if (!all) expect(told).toHaveLength(1);
      else expect(told.length).toBeGreaterThanOrEqual(10);
      expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs")).toEqual([{ n: RUNS_KEPT }]);
    }
  });

  it("one failed run counts once, sent twice or timed out before its end; the next failed run counts again", async () => {
    const sql = d1();
    const ID = "0123456789abcdef0123456789abcdef";
    const fails = () => sql.rows("SELECT fails FROM monitors")[0]!.fails;
    await checkIn(sql.api, "nightly", "error", "2026-12-05T03:00:00Z", { id: ID });
    const again = await recordCheckIns(sql.api, TOK, batchOf([{ slug: "nightly", status: "error", id: ID, ts: t("2026-12-05T03:00:00Z").getTime() }], t("2026-12-05T03:00:11Z")), t("2026-12-05T03:00:11Z"));
    expect(again.map((c) => [c.was, c.detail])).toEqual([["failing", "The job reported an error."]]);
    expect(fails()).toBe(1);
    // with no id: the same time is the same run
    for (let i = 0; i < 2; i++) await checkIn(sql.api, "nightly", "error", "2026-12-05T04:00:00Z");
    expect(fails()).toBe(2);
    await checkIn(sql.api, "nightly", "in_progress", "2026-12-05T05:00:00Z", { id: "b".repeat(32), config: { maxRuntimeMin: 1 } });
    expect((await sweepMonitors(sql.api, t("2026-12-05T05:01:00Z"))).map((c) => c.change)).toEqual(["timed-out"]);
    await checkIn(sql.api, "nightly", "error", "2026-12-05T05:02:00Z", { id: "b".repeat(32) });
    expect(fails()).toBe(3);
    // another run passes, then the timed-out one ends with an error after all: failing is at least one failed run
    await checkIn(sql.api, "nightly", "in_progress", "2026-12-05T06:00:00Z", { id: "c".repeat(32) });
    await sweepMonitors(sql.api, t("2026-12-05T06:01:00Z"));
    await checkIn(sql.api, "nightly", "ok", "2026-12-05T06:02:00Z", { id: "d".repeat(32) });
    expect(fails()).toBe(0);
    await checkIn(sql.api, "nightly", "error", "2026-12-05T06:03:00Z", { id: "c".repeat(32) });
    expect(sql.rows("SELECT state, fails FROM monitors")).toEqual([{ state: "failing", fails: 1 }]);
  });

  it("the default longest run time is 30 minutes", async () => {
    const sql = d1();
    await checkIn(sql.api, "plain", "in_progress", "2026-12-05T03:00:00Z");
    expect(await sweepMonitors(sql.api, t("2026-12-05T03:29:00Z"))).toEqual([]);
    expect((await sweepMonitors(sql.api, t("2026-12-05T03:30:00Z"))).map((c) => c.change)).toEqual(["timed-out"]);
  });
});

// --------------------------------------------------------------------------------------------- uptime

describe("upsertUptime", () => {
  const NOW = t("2026-12-05T03:00:20Z");

  it("saves a check of an address on the app's own host, and changes its interval when saved again", async () => {
    const sql = d1();
    const a = await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/health#top", intervalMin: 5 }, HOSTS, NOW);
    expect(a).toEqual({ ok: true, slug: expect.stringMatching(/^shop-example-com-health-[0-9a-f]{8}$/), created: true });
    expect(sql.rows("SELECT kind, url, interval_min, state, due_at FROM monitors")).toEqual([
      { kind: "uptime", url: "https://shop.example.com/health", interval_min: 5, state: "unknown", due_at: "2026-12-05T03:00:00.000Z" },
    ]);
    // the same address, in another case: the same check
    const b = await upsertUptime(sql.api, TOK, { url: "https://SHOP.example.com/health", intervalMin: 1 }, HOSTS, plus(NOW, 1));
    expect(b).toEqual({ ok: true, slug: (a as { slug: string }).slug, created: false });
    expect(sql.rows("SELECT interval_min FROM monitors")).toEqual([{ interval_min: 1 }]);
  });

  it("refuses any address that is not https on a public host of the app's own site, and says why", async () => {
    const sql = d1();
    const refused = async (url: unknown, hosts: string[] = HOSTS, intervalMin: unknown = 5) => {
      const r = await upsertUptime(sql.api, TOK, { url, intervalMin }, hosts, NOW);
      expect(r.ok).toBe(false);
      return (r as { reason: string }).reason;
    };
    expect(await refused("https://other.example.com/")).toContain("a host this app reports from (shop.example.com)");
    expect(await refused("https://evil.shop.example.com/")).toContain("a host this app reports from");
    expect(await refused("http://shop.example.com/")).toContain("https");
    expect(await refused("https://shop.example.com:8443/")).toContain("default port");
    expect(await refused("https://user:pw@shop.example.com/")).toContain("user name or password");
    expect(await refused("https://127.0.0.1/", ["127.0.0.1"])).toContain("https");
    expect(await refused("https://[::1]/", ["[::1]", "::1"])).toContain("https");
    expect(await refused("https://localhost/", ["localhost"])).toContain("https");
    expect(await refused("https://db.internal/", ["db.internal"])).toContain("https");
    expect(await refused("https://genclass.dev/", ["genclass.dev"])).toContain("https");
    expect(await refused("https://x.workers.dev/", ["x.workers.dev"])).toContain("https");
    expect(await refused("https://shop.example.com/", [])).toContain("has not seen this app report from a site");
    expect(await refused("https://shop.example.com/", null as unknown as string[])).toContain("has not seen");
    expect(await refused(42)).toContain("at most 500 characters");
    expect(await refused(`https://shop.example.com/${"a".repeat(600)}`)).toContain("at most 500 characters");
    expect(await refused("javascript:alert(1)")).toContain("https");
    for (const bad of [0, 61, 1.5, "5", Number.NaN, -1, null]) expect(await refused("https://shop.example.com/", HOSTS, bad)).toContain("1 to 60");
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitors")).toEqual([{ n: 0 }]);
  });

  it(`at most ${UPTIME_MAX} per app`, async () => {
    const sql = d1();
    for (let i = 0; i < UPTIME_MAX; i++) expect((await upsertUptime(sql.api, TOK, { url: `https://shop.example.com/p${i}`, intervalMin: 5 }, HOSTS, NOW)).ok).toBe(true);
    const r = await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/one-more", intervalMin: 5 }, HOSTS, NOW);
    expect(r).toEqual({ ok: false, reason: `An app can have at most ${UPTIME_MAX} uptime checks. Delete one first.` });
    // one it already has can still be saved again; another app is not affected
    expect((await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/p3", intervalMin: 7 }, HOSTS, NOW)).ok).toBe(true);
    expect((await upsertUptime(sql.api, OTHER, { url: "https://shop.example.com/one-more", intervalMin: 5 }, HOSTS, NOW)).ok).toBe(true);
  });
});

describe("sweepMonitors: uptime checks", () => {
  const NOW = t("2026-12-05T03:00:00Z");

  it("a request is a GET that follows no redirect, with GenClass's user agent; 2xx and 3xx pass", async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/health?x=1", intervalMin: 5 }, HOSTS, NOW);
    let status = 200;
    const f = fakeFetch(() => status);
    let tick = 0;
    expect(await sweepMonitors(sql.api, NOW, { fetchFn: f.fetchFn, clock: () => (tick += 120) })).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe("https://shop.example.com/health?x=1");
    expect(f.calls[0]!.init.method).toBe("GET");
    expect(f.calls[0]!.init.redirect).toBe("manual");
    // never answered from Cloudflare's cache
    expect(f.calls[0]!.init.cache).toBe("no-store");
    expect(f.calls[0]!.init.headers).toEqual({ "user-agent": UPTIME_UA });
    expect(f.calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(sql.rows("SELECT state, due_at, last_status, last_ms FROM monitors")).toEqual([{ state: "ok", due_at: "2026-12-05T03:05:00.000Z", last_status: "ok", last_ms: 120 }]);
    expect(sql.rows("SELECT id, status, ms, code FROM monitor_runs")).toEqual([{ id: "p2026-12-05T03:00:00.000Z", status: "ok", ms: 120, code: 200 }]);
    // not due yet: no request
    expect(await sweepMonitors(sql.api, plus(NOW, 4), { fetchFn: f.fetchFn })).toEqual([]);
    expect(f.calls).toHaveLength(1);
    status = 302;
    await sweepMonitors(sql.api, plus(NOW, 5), { fetchFn: f.fetchFn });
    expect(sql.rows("SELECT code, status FROM monitor_runs ORDER BY at")).toEqual([
      { code: 200, status: "ok" },
      { code: 302, status: "ok" },
    ]);
  });

  it(`is down after ${DOWN_AFTER} failed requests in a row, and up again after one passed`, async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/health?key=secret", intervalMin: 1 }, HOSTS, NOW);
    let status = 503;
    const f = fakeFetch(() => status);
    const opts = { fetchFn: f.fetchFn, clock: () => 0 };
    expect(await sweepMonitors(sql.api, NOW, opts)).toEqual([]);
    expect(sql.rows("SELECT state, fails FROM monitors")).toEqual([{ state: "unknown", fails: 1 }]);
    status = 0;
    expect(await sweepMonitors(sql.api, plus(NOW, 1), opts)).toEqual([]);
    status = 500;
    expect(await sweepMonitors(sql.api, plus(NOW, 2), opts)).toEqual([
      // the query is not in the sentence: it can hold a key
      { token: TOK, slug: expect.any(String), kind: "uptime", change: "down", was: "unknown", at: "2026-12-05T03:02:00.000Z", detail: "https://shop.example.com/health failed 3 requests in a row. The last one: HTTP 500." },
    ]);
    expect(await sweepMonitors(sql.api, plus(NOW, 3), opts)).toEqual([]);
    expect(sql.rows("SELECT state, since, fails FROM monitors")).toEqual([{ state: "down", since: "2026-12-05T03:02:00.000Z", fails: 4 }]);
    status = 301;
    expect(await sweepMonitors(sql.api, plus(NOW, 4), opts)).toEqual([
      { token: TOK, slug: expect.any(String), kind: "uptime", change: "up", was: "down", at: "2026-12-05T03:04:00.000Z", detail: "https://shop.example.com/health answers again (HTTP 301, 0 ms)." },
    ]);
    // one failed request after that changes nothing
    status = 503;
    expect(await sweepMonitors(sql.api, plus(NOW, 5), opts)).toEqual([]);
    expect(sql.rows("SELECT state, fails FROM monitors")).toEqual([{ state: "ok", fails: 1 }]);
    expect(sql.rows("SELECT status, code FROM monitor_runs ORDER BY at")).toEqual([
      { status: "error", code: 503 },
      { status: "error", code: 0 },
      { status: "error", code: 500 },
      { status: "error", code: 500 },
      { status: "ok", code: 301 },
      { status: "error", code: 503 },
    ]);
  });

  it("two sweeps at once send a due request once", async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, NOW);
    const f = fakeFetch(() => 200);
    const db = serial(sql.api);
    await Promise.all([sweepMonitors(db, NOW, { fetchFn: f.fetchFn }), sweepMonitors(db, NOW, { fetchFn: f.fetchFn })]);
    expect(f.calls).toHaveLength(1);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs")).toEqual([{ n: 1 }]);
  });

  it("keeps the newest 30 requests, and the uptime share is over them", async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, NOW);
    let i = 0;
    // the first 5 fail, then 30 pass, then 3 fail
    const f = fakeFetch(() => (i < 5 || i >= 35 ? 500 : 200));
    for (; i < 38; i++) await sweepMonitors(sql.api, plus(NOW, i), { fetchFn: f.fetchFn });
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs")).toEqual([{ n: RUNS_KEPT }]);
    const [m] = await listMonitors(sql.api, TOK, plus(NOW, 38));
    expect(m!.runs).toHaveLength(RUNS_KEPT);
    expect(m!.state).toBe("down");
    expect(m!.uptime).toBe(90);
  });

  it("a request that does not answer in time fails, even when the sender ignores the signal", async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, NOW);
    const hang: SweepOptions["fetchFn"] = () => new Promise(() => undefined);
    const started = Date.now();
    for (let i = 0; i < DOWN_AFTER - 1; i++) expect(await sweepMonitors(sql.api, plus(NOW, i), { fetchFn: hang, timeoutMs: 100 })).toEqual([]);
    const c = await sweepMonitors(sql.api, plus(NOW, DOWN_AFTER - 1), { fetchFn: hang, timeoutMs: 100 });
    expect(c.map((x) => x.detail)).toEqual(["https://shop.example.com/ failed 3 requests in a row. The last one: no answer within 0.1 s."]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("a sender that throws at once is a failed request, not a failed sweep", async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, NOW);
    const boom = (() => {
      throw new Error("boom");
    }) as unknown as SweepOptions["fetchFn"];
    expect(await sweepMonitors(sql.api, NOW, { fetchFn: boom })).toEqual([]);
    expect(sql.rows("SELECT status, code FROM monitor_runs")).toEqual([{ status: "error", code: 0 }]);
  });

  it("an address that no longer passes the check is not requested", async () => {
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, NOW);
    sql.db.prepare("UPDATE monitors SET url = 'https://127.0.0.1/'").run();
    const f = fakeFetch(() => 200);
    await sweepMonitors(sql.api, NOW, { fetchFn: f.fetchFn });
    expect(f.calls).toHaveLength(0);
    expect(sql.rows("SELECT status, code FROM monitor_runs")).toEqual([{ status: "error", code: 0 }]);
  });

  it("sends at most maxProbes requests a sweep, five at a time; the rest wait for the next sweep", async () => {
    const sql = d1();
    for (const token of [TOK, OTHER, "gc_monmonmonmonmonmonmon03"]) {
      for (let i = 0; i < UPTIME_MAX; i++) await upsertUptime(sql.api, token, { url: `https://shop.example.com/p${i}`, intervalMin: 5 }, HOSTS, NOW);
    }
    let open = 0;
    let most = 0;
    const urls: string[] = [];
    const fetchFn: SweepOptions["fetchFn"] = async (url) => {
      urls.push(url);
      open++;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return { status: 200 };
    };
    await sweepMonitors(sql.api, NOW, { fetchFn });
    expect(urls).toHaveLength(20);
    expect(PROBES_AT_ONCE).toBe(5);
    expect(most).toBe(PROBES_AT_ONCE);
    await sweepMonitors(sql.api, NOW, { fetchFn, maxProbes: 4 });
    expect(urls).toHaveLength(24);
    await sweepMonitors(sql.api, NOW, { fetchFn, maxProbes: 1000 });
    expect(urls).toHaveLength(30);
    // each was requested once in that minute
    expect(await sweepMonitors(sql.api, NOW, { fetchFn })).toEqual([]);
    expect(urls).toHaveLength(30);
    expect(await sweepMonitors(sql.api, NOW, { fetchFn, maxProbes: 0 })).toEqual([]);
  });
});

describe("sweepMonitors: one app never spoils another's checks and alerts", () => {
  const NOW = t("2026-12-29T12:00:00Z");
  const EVIL = "gc_monmonmonmonmonmonevil";

  /** Cloudflare's rule: six requests of one invocation may wait for an answer, a seventh waits until one of them is done. */
  function sixConnections(answer: (url: string) => number | "hang") {
    let open = 0;
    const waiting: (() => void)[] = [];
    const next = (): void => {
      while (open < 6 && waiting.length) {
        open++;
        waiting.shift()!();
      }
    };
    const fetchFn: SweepOptions["fetchFn"] = (url, init) =>
      new Promise((resolve, reject) => {
        let sent = false;
        let over = false;
        const end = (): void => {
          if (over) return;
          over = true;
          if (sent) open--;
          next();
        };
        init.signal.addEventListener("abort", () => (reject(init.signal.reason), end()), { once: true });
        waiting.push(() => {
          if (over) return void open--;
          sent = true;
          const a = answer(url);
          if (a !== "hang") setTimeout(() => (resolve({ status: a, body: null }), end()), 5);
        });
        next();
      });
    return fetchFn;
  }

  it("checks that hang never make a healthy one fail: a request's time starts when it is sent", async () => {
    const sql = d1();
    for (let i = 0; i < 9; i++) await upsertUptime(sql.api, EVIL, { url: `https://shop.example.com/slow${i}`, intervalMin: 1 }, HOSTS, NOW);
    for (let i = 0; i < 5; i++) await upsertUptime(sql.api, `gc_monmonmonmonmonmonzz${i}`, { url: "https://shop.example.com/ok", intervalMin: 1 }, HOSTS, NOW);
    const changes: string[] = [];
    for (let m = 0; m < 3; m++) {
      for (const c of await sweepMonitors(sql.api, plus(NOW, m), { fetchFn: sixConnections((u) => (u.includes("slow") ? "hang" : 200)), timeoutMs: 60 })) changes.push(`${c.token === EVIL ? "slow" : "healthy"} ${c.change}`);
    }
    expect(changes).toEqual(Array.from({ length: 9 }, () => "slow down"));
    expect(sql.rows("SELECT state, COUNT(*) AS n FROM monitors WHERE token <> ? GROUP BY state", EVIL)).toEqual([{ state: "ok", n: 5 }]);
  });

  it("the jobs' changes are handed over before the first uptime request; the uptime checks' after the last", async () => {
    const sql = d1();
    await checkIn(sql.api, "backup", "ok", plus(NOW, -10), { config: { schedule: { type: "interval", value: 1, unit: "minute" }, marginMin: 1 } });
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, NOW);
    sql.db.exec("UPDATE monitors SET fails = 2 WHERE kind = 'uptime'");
    const log: string[] = [];
    const all = await sweepMonitors(sql.api, NOW, {
      fetchFn: async () => (log.push("request"), { status: 500, body: null }),
      onChanges: async (cs) => {
        log.push(cs.map((c) => c.change).join());
        throw new Error("the alert engine failed");
      },
    });
    expect(log).toEqual(["missed", "request", "down"]);
    expect(all.map((c) => c.change)).toEqual(["missed", "down"]);
    // nothing changed: nothing is handed over
    log.length = 0;
    await sweepMonitors(sql.api, NOW, { onChanges: async () => void log.push("called") });
    expect(log).toEqual([]);
  });

  it("starts dated a week back never hide another app's run that hangs", async () => {
    const sql = d1();
    await checkIn(sql.api, "backup", "in_progress", NOW, { id: "a".repeat(32), config: { maxRuntimeMin: 1 } });
    let n = 0;
    for (let m = 1; m <= 5; m++) {
      const now = plus(NOW, m);
      for (let r = 0; r < 4; r++) {
        const list = Array.from({ length: 20 }, () => ({ slug: `j${n % 4}`, status: "in_progress", id: (++n).toString(16).padStart(32, "f"), ts: now.getTime() - 7 * 86_400_000 + 5000, config: { maxRuntimeMin: 1 } }));
        await recordCheckIns(sql.api, EVIL, batchOf(list, now), now);
      }
      const told = (await sweepMonitors(sql.api, now)).filter((c) => c.token === TOK);
      expect(told.map((c) => c.change)).toEqual(m === 1 ? ["timed-out"] : []);
    }
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE deadline < ?", plus(NOW, 1).toISOString())).toEqual([{ n: 0 }]);
  });

  it("jobs whose check-ins are dated days back never hide another app's missed run", async () => {
    const sql = d1();
    const every = (marginMin: number) => ({ schedule: { type: "interval", value: 1, unit: "minute" }, marginMin });
    await checkIn(sql.api, "backup", "ok", NOW, { config: every(1) });
    const base = NOW.getTime() - 6 * 86_400_000;
    for (let m = 1; m <= 2; m++) {
      const now = plus(NOW, m);
      for (const token of [EVIL, `${EVIL}2`, `${EVIL}3`]) {
        for (let r = 0; r < 5; r++) await recordCheckIns(sql.api, token, batchOf(Array.from({ length: 20 }, (_, i) => ({ slug: `j${r * 20 + i}`, status: "ok", ts: base + m * 1000, config: every(1 + (m % 2)) })), now), now);
      }
      expect(sql.rows("SELECT COUNT(*) AS n FROM monitors WHERE due_at < ?", now.toISOString())).toEqual([{ n: 0 }]);
      const told = (await sweepMonitors(sql.api, now)).filter((c) => c.token === TOK);
      expect(told.map((c) => c.change)).toEqual(m === 2 ? ["missed"] : []);
    }
  });
});

describe("sweepMonitors: after GenClass itself was away", () => {
  const at = (time: string): Date => t(`2026-12-29T${time}Z`);

  it("jobs expected while it was away are not reported; the next expected run is watched, and one expected before is told", async () => {
    const sql = d1();
    const cfg = (value: string, marginMin: number) => ({ config: { schedule: cron(value), marginMin } });
    for (let i = 0; i < 600; i++) await checkIn(sql.api, "every5", "ok", at("12:00:00"), cfg("*/5 * * * *", i % 2 ? 1 : 5), `gc_away${String(i).padStart(20, "0")}`);
    // expected at 12:02, with 5 minutes of margin: its check-in could still arrive when the last sweep worked, and did not
    await checkIn(sql.api, "before", "ok", at("11:02:00"), cfg("2 * * * *", 5));
    expect(await sweepMonitors(sql.api, at("12:04:00"), { lastSweep: at("12:03:00").getTime() })).toEqual([]);
    // away from 12:04 to 12:12: the check-ins of 12:05 and 12:10 were answered with an error
    const first = await sweepMonitors(sql.api, at("12:12:00"), { lastSweep: at("12:04:00").getTime() });
    expect(first.map((c) => [c.slug, c.change, c.at])).toEqual([["before", "missed", "2026-12-29T12:02:00.000Z"]]);
    expect(sql.rows("SELECT next_at, COUNT(*) AS n FROM monitors WHERE slug = 'every5' GROUP BY next_at")).toEqual([{ next_at: "2026-12-29T12:15:00.000Z", n: 600 }]);
    // back: a run that does not start is told again
    expect((await sweepMonitors(sql.api, at("12:16:00"), { lastSweep: at("12:15:00").getTime() })).filter((c) => c.at === "2026-12-29T12:15:00.000Z").length).toBe(200);
  });

  it("one late minute run, or a last run that is not known, changes nothing", async () => {
    for (const lastSweep of [at("12:04:00").getTime(), null, undefined]) {
      const sql = d1();
      await checkIn(sql.api, "every5", "ok", at("12:00:00"), { config: { schedule: cron("*/5 * * * *"), marginMin: 1 } });
      expect((await sweepMonitors(sql.api, at("12:06:00"), { lastSweep })).map((c) => c.change)).toEqual(["missed"]);
    }
  });

  it("noteSweep says when it was called before; null the first time and without its table", async () => {
    const sql = d1();
    sql.db.exec("DROP TABLE IF EXISTS platform_marks");
    expect(await noteSweep(sql.api, at("12:00:00"))).toBeNull();
    sql.db.exec("CREATE TABLE platform_marks (name TEXT NOT NULL PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID");
    expect(await noteSweep(sql.api, at("12:00:00"))).toBeNull();
    expect(await noteSweep(sql.api, at("12:01:00"))).toBe(at("12:00:00").getTime());
    expect(await noteSweep(sql.api, at("12:09:00"))).toBe(at("12:01:00").getTime());
  });
});

describe("sweepMonitors: bounds and failures", () => {
  it("reads at most 200 due monitors a sweep, in at most 3 round trips, with every statement under 100 values", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    const tokens = [TOK, OTHER, "gc_monmonmonmonmonmonmon03"];
    for (const token of tokens) {
      for (let b = 0; b < MONITORS_MAX / 20; b++) {
        const list = Array.from({ length: 20 }, (_, i) => ({ slug: `job-${b * 20 + i}`, status: i % 2 ? "in_progress" : "ok", ts: now.getTime(), config: { schedule: { type: "interval", value: 1, unit: "hour" } } }));
        await recordCheckIns(sql.api, token, batchOf(list, now), now);
      }
    }
    const later = t("2026-12-05T04:10:00Z");
    const { api, s } = counting(sql.api);
    const first = await sweepMonitors(api, later);
    expect(s.trips).toBeLessThanOrEqual(3);
    expect(Math.max(...s.batches)).toBeLessThanOrEqual(312);
    expect(s.maxParams).toBeLessThanOrEqual(99);
    expect(first.filter((c) => c.change === "missed")).toHaveLength(200);
    expect(first.filter((c) => c.change === "timed-out")).toHaveLength(50);
    const second = await sweepMonitors(sql.api, later);
    expect(second.filter((c) => c.change === "missed")).toHaveLength(100);
    expect(second.filter((c) => c.change === "timed-out")).toHaveLength(50);
    const third = await sweepMonitors(sql.api, later);
    expect(third.filter((c) => c.change === "missed")).toHaveLength(0);
    expect(third.filter((c) => c.change === "timed-out")).toHaveLength(50);
    expect(await sweepMonitors(sql.api, later)).toEqual([]);
  });

  it("never throws: a storage failure ends the sweep", async () => {
    const broken: D1Like = {
      prepare: () => {
        throw new Error("no database");
      },
      batch: async () => {
        throw new Error("no database");
      },
    };
    expect(await sweepMonitors(broken, t("2026-12-05T03:00:00Z"))).toEqual([]);
    const sql = d1();
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, t("2026-12-05T03:00:00Z"));
    let calls = 0;
    const flaky: D1Like = {
      prepare: (q) => sql.api.prepare(q),
      batch: async (stmts) => {
        if (++calls === 3) throw new Error("gone");
        return sql.api.batch(stmts);
      },
    };
    expect(await sweepMonitors(flaky, t("2026-12-05T03:00:00Z"), { fetchFn: fakeFetch(() => 200).fetchFn })).toEqual([]);
  });

  it("never throws: a now that is not a time does nothing", async () => {
    const sql = d1();
    await checkIn(sql.api, "j", "ok", "2026-12-05T03:00:00Z", { config: { schedule: { type: "interval", value: 1, unit: "minute" } } });
    const { api, s } = counting(sql.api);
    for (const bad of [new Date(Number.NaN), null, undefined, {}, "2026-12-05T04:00:00Z"]) expect(await sweepMonitors(api, bad as unknown as Date)).toEqual([]);
    expect(s.trips).toBe(0);
  });

  it("uptime checks that wait for a request never hold up the jobs: a missed run is reported on time behind a backlog", async () => {
    const sql = d1();
    const t0 = t("2026-12-05T03:00:00Z");
    // 250 checks every minute, more than one sweep can read; 20 are requested a minute
    for (let a = 0; a < 25; a++) {
      for (let i = 0; i < UPTIME_MAX; i++) await upsertUptime(sql.api, `gc_up${String(a).padStart(20, "0")}`, { url: `https://shop.example.com/p${i}`, intervalMin: 1 }, HOSTS, t0);
    }
    await checkIn(sql.api, "hourly", "ok", "2026-12-05T03:01:00Z", { config: { schedule: { type: "interval", value: 1, unit: "hour" } } });
    const f = fakeFetch(() => 200);
    const missed: string[] = [];
    // the job is due at 04:06: the minute cron's sweeps until then
    for (let m = 0; m <= 66; m++) {
      const now = plus(t0, m);
      const before = f.calls.length;
      for (const c of await sweepMonitors(sql.api, now, { fetchFn: f.fetchFn })) if (c.change === "missed") missed.push(`${now.toISOString()} ${c.at}`);
      expect(f.calls.length - before).toBe(20);
    }
    expect(missed).toEqual(["2026-12-05T04:06:00.000Z 2026-12-05T04:01:00.000Z"]);
  });

  it("jobs and uptime checks share the 200 places a sweep reads: at most maxProbes checks, every other place for jobs", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    for (const token of [TOK, OTHER, "gc_monmonmonmonmonmonmon03"]) {
      for (let b = 0; b < MONITORS_MAX / 20; b++) {
        await recordCheckIns(sql.api, token, batchOf(Array.from({ length: 20 }, (_, i) => ({ slug: `job-${b * 20 + i}`, status: "ok", ts: now.getTime(), config: { schedule: { type: "interval", value: 1, unit: "hour" } } })), now), now);
      }
      for (let i = 0; i < UPTIME_MAX; i++) await upsertUptime(sql.api, token, { url: `https://shop.example.com/p${i}`, intervalMin: 5 }, HOSTS, now);
    }
    const later = t("2026-12-05T04:10:00Z");
    const f = fakeFetch(() => 200);
    const { api, s } = counting(sql.api);
    const first = await sweepMonitors(api, later, { fetchFn: f.fetchFn });
    expect(s.trips).toBe(3);
    expect(Math.max(...s.batches)).toBeLessThanOrEqual(312);
    expect(f.calls).toHaveLength(20);
    expect(first.filter((c) => c.change === "missed")).toHaveLength(180);
    // 10 checks and 120 jobs are left
    await sweepMonitors(sql.api, later, { fetchFn: f.fetchFn });
    expect(f.calls).toHaveLength(30);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitors WHERE kind = 'cron' AND due_at <= ?", later.toISOString())).toEqual([{ n: 0 }]);
    // with no request allowed, every place is a job's
    await checkIn(sql.api, "late-job", "ok", "2026-12-05T04:00:00Z", { config: { schedule: { type: "interval", value: 1, unit: "minute" } } }, "gc_monmonmonmonmonmonmon04");
    expect((await sweepMonitors(sql.api, t("2026-12-05T04:20:00Z"), { fetchFn: f.fetchFn, maxProbes: 0 })).map((c) => c.slug)).toEqual(["late-job"]);
    expect(f.calls).toHaveLength(30);
  });
});

// --------------------------------------------------------------------------------------------- reads, deletes, retention

describe("listMonitors, getMonitor, deleteMonitor", () => {
  it("lists jobs then uptime checks with state, schedule in words, next expected, last run, the strip and the uptime share", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    await checkIn(sql.api, "nightly", "in_progress", "2026-12-05T03:00:05Z", { id: "00000000000000000000000000000001", config: { schedule: { type: "crontab", value: "0 3 * * *" } } });
    await checkIn(sql.api, "nightly", "error", "2026-12-05T03:01:05Z", { id: "00000000000000000000000000000001" });
    const up = await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 1 }, HOSTS, now);
    let status = 500;
    const f = fakeFetch(() => status);
    for (let i = 0; i < 3; i++) await sweepMonitors(sql.api, plus(now, i), { fetchFn: f.fetchFn, clock: () => 0 });
    status = 200;
    await sweepMonitors(sql.api, plus(now, 3), { fetchFn: f.fetchFn, clock: () => 0 });
    await checkIn(sql.api, "other-app", "ok", now, {}, OTHER);

    const list = await listMonitors(sql.api, TOK, t("2026-12-06T03:01:00Z"));
    expect(list.map((m) => [m.kind, m.slug])).toEqual([
      ["cron", "nightly"],
      ["uptime", (up as { slug: string }).slug],
    ]);
    const [job, site] = list as [(typeof list)[0], (typeof list)[0]];
    expect(job).toMatchObject({
      state: "failing",
      since: "2026-12-05T03:01:05.000Z",
      schedule: "every day at 03:00 UTC",
      cron: { type: "crontab", value: "0 3 * * *" },
      timezone: null,
      marginMin: 5,
      maxRuntimeMin: 30,
      url: null,
      nextExpected: "2026-12-06T03:00:00.000Z",
      overdue: true,
      fails: 1,
      uptime: null,
      lastRun: { id: "00000000000000000000000000000001", at: "2026-12-05T03:00:05.000Z", status: "error", ms: 60_000, code: null },
    });
    expect(job.runs).toHaveLength(1);
    expect(site).toMatchObject({ state: "ok", schedule: "every minute", url: "https://shop.example.com/", intervalMin: 1, cron: null, nextExpected: "2026-12-05T03:04:00.000Z", overdue: false, uptime: 25 });
    expect(site.runs.map((r) => r.status)).toEqual(["error", "error", "error", "ok"]);
    expect(site.lastRun).toMatchObject({ status: "ok", code: 200 });

    expect(await getMonitor(sql.api, TOK, "nightly", now)).toEqual({ ...job, overdue: false });
    expect(await getMonitor(sql.api, TOK, "nope", now)).toBeNull();
    expect(await getMonitor(sql.api, OTHER, "nightly", now)).toBeNull();

    expect(await deleteMonitor(sql.api, TOK, "nightly")).toBe(true);
    expect(await deleteMonitor(sql.api, TOK, "nightly")).toBe(false);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitor_runs WHERE slug = 'nightly'")).toEqual([{ n: 0 }]);
    expect((await listMonitors(sql.api, TOK, now)).map((m) => m.kind)).toEqual(["uptime"]);
    expect(await listMonitors(sql.api, "gc_nobodynobodynobody", now)).toEqual([]);
  });

  it("a read is one round trip", async () => {
    const sql = d1();
    await checkIn(sql.api, "a", "ok", "2026-12-05T03:00:00Z");
    const { api, s } = counting(sql.api);
    await listMonitors(api, TOK, t("2026-12-05T03:00:00Z"));
    await getMonitor(api, TOK, "a", t("2026-12-05T03:00:00Z"));
    expect(s.trips).toBe(2);
  });
});

describe("retention and forgetting an app", () => {
  it("sweepMonitorRows deletes old runs and jobs that expect nothing and were quiet; uptime checks and expected jobs stay", async () => {
    const sql = d1();
    const old = t("2026-08-01T03:00:00Z");
    await checkIn(sql.api, "quiet", "ok", old);
    await checkIn(sql.api, "scheduled", "ok", old, { config: { schedule: { type: "crontab", value: "0 0 1 1 *" } } });
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 5 }, HOSTS, old);
    const now = t("2026-12-05T03:00:00Z");
    await checkIn(sql.api, "fresh", "ok", now);
    await sweepMonitorRows(sql.api, now, 90);
    expect(sql.rows("SELECT slug FROM monitors ORDER BY slug").map((r) => r.slug)).toEqual(["fresh", "scheduled", expect.stringMatching(/^shop-example-com/)]);
    expect(sql.rows("SELECT slug FROM monitor_runs ORDER BY slug")).toEqual([{ slug: "fresh" }]);
    // a value it cannot use keeps 90 days
    await sweepMonitorRows(sql.api, now, Number.NaN);
    expect(sql.rows("SELECT COUNT(*) AS n FROM monitors")).toEqual([{ n: 3 }]);
  });

  it("forgetMonitors deletes everything of one app and nothing of another", async () => {
    const sql = d1();
    const now = t("2026-12-05T03:00:00Z");
    await checkIn(sql.api, "a", "ok", now);
    await checkIn(sql.api, "a", "ok", now, {}, OTHER);
    await upsertUptime(sql.api, TOK, { url: "https://shop.example.com/", intervalMin: 5 }, HOSTS, now);
    await forgetMonitors(sql.api, TOK);
    expect(sql.rows("SELECT token FROM monitors")).toEqual([{ token: OTHER }]);
    expect(sql.rows("SELECT token FROM monitor_runs")).toEqual([{ token: OTHER }]);
  });
});
