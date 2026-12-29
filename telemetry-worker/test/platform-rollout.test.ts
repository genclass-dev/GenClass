// The day the platform goes live for customers who are already here (docs/platform/ROLLOUT.md). An app whose Sentry SDK
// has reported for weeks has its errors in the `errors` table and no issue yet: nothing it knew already may be announced
// as new, or as a spike, and an error that really is new still is.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { clearUpstreamCache } from "../src/platform/upstream.js";
import type { EmailMessage } from "../src/report.js";
import { call, confirmMailbox, createApp, now, setNow, setup, signedIn, type Fetch } from "./account-helpers.js";

const KEY = Buffer.from(new Uint8Array(32).map((_, i) => i * 5 + 3)).toString("base64");
const SLACK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
const LIVE = new Date("2026-12-29T09:00:00Z");
const DAY = 86_400_000;

beforeEach(() => {
  setNow(LIVE);
  resetTokenCache();
  resetOwnerCache();
  clearUpstreamCache();
});

/** One error as a Sentry SDK for Node sends it. */
const failure = (type: string, fn: string, release = "api@1") => ({
  level: "error",
  platform: "node",
  release,
  environment: "production",
  exception: { values: [{ type, value: `${type} in ${fn}`, stacktrace: { frames: [{ function: "main", filename: "/srv/app/index.js", lineno: 4, in_app: true }, { function: fn, filename: `/srv/app/routes/${fn}.js`, lineno: 10, in_app: true }] } }] },
});

async function world() {
  const mails: EmailMessage[] = [];
  const posts: string[] = [];
  const t = setup({ EMAIL: { send: async (m: EmailMessage) => (mails.push(m), { messageId: `m${mails.length}` }) }, INTEGRATIONS_KEY: KEY });
  const a = await signedIn(t.env, "ada@example.com");
  confirmMailbox(t.sql, a.account.id);
  const app = await createApp(t.env, a.cookie, "Shop API");
  expect((await call(t.env, "PUT", `/api/account/projects/${app.id}/integrations/slack`, { body: { url: SLACK }, cookie: a.cookie })).status).toBe(200);
  mails.length = 0;
  resetOwnerCache();
  const fetch: Fetch = async (url) => (posts.push(url), new Response("ok"));
  let n = 0;
  const send = async (event: unknown, at: Date = now()) => {
    const id = (++n).toString(16).padStart(32, "0");
    const body = [JSON.stringify({ event_id: id }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
    const r = await handle(new Request("https://genclass.dev/api/1/envelope/", { method: "POST", body, headers: { "x-sentry-auth": `Sentry sentry_key=${app.token}` } }), t.env, { now: () => at, fetch });
    expect(r.status).toBe(200);
  };
  /** What main's collector left: the rows of `errors`, and none of the platform's. */
  const before = async (events: unknown[], days = 20) => {
    for (const e of events) await send(e, new Date(LIVE.getTime() - days * DAY));
    for (const table of ["issues", "issue_counts", "issue_events", "platform_alerts", "platform_settings"]) t.sql.db.exec(`DELETE FROM ${table}`);
    mails.length = posts.length = 0;
    clearUpstreamCache();
  };
  const rules = () => t.sql.rows("SELECT rule FROM platform_alerts WHERE token = ? ORDER BY rule", app.token).map((r) => r.rule);
  return { ...t, app, mails, posts, send, before, rules };
}

describe("the first day of the platform for an app whose Sentry SDK already reports", () => {
  it("an error the app has had for weeks is not announced as new, and keeps the day it was first seen", async () => {
    const w = await world();
    const known = ["cart", "login", "search"].map((fn) => failure("TypeError", fn));
    await w.before(known);
    for (const e of known) await w.send(e);
    expect(w.rules()).toEqual([]);
    expect(w.mails).toEqual([]);
    expect(w.posts).toEqual([]);
    const issues = w.sql.rows("SELECT first_seen, events FROM issues WHERE token = ?", w.app.token);
    expect(issues.map((i) => String(i.first_seen).slice(0, 10))).toEqual(["2026-12-09", "2026-12-09", "2026-12-09"]);
  });

  it("a known message whose text is cleaned further now is still the same error", async () => {
    const w = await world();
    const known = [
      { level: "error", timestamp: LIVE.getTime() / 1000, message: "connect ECONNREFUSED 10.0.0.12:5432" },
      { level: "error", timestamp: LIVE.getTime() / 1000, message: "plugin 1.2.3.4 is too old" },
      { level: "error", timestamp: LIVE.getTime() / 1000, message: "no route to fe80::1c2a:7bff:fe3d:91ab" },
      { level: "error", timestamp: LIVE.getTime() / 1000, exception: { values: [{ type: "Error", value: "connect ECONNREFUSED 10.0.0.12:5432" }] } },
    ];
    await w.before(known);
    expect(w.sql.rows("SELECT 1 FROM errors WHERE token = ?", w.app.token)).toHaveLength(4);
    for (const e of known) await w.send(e);
    expect(w.rules()).toEqual([]);
    expect(w.mails).toEqual([]);
    const issues = w.sql.rows("SELECT message, culprit, events FROM issues WHERE token = ?", w.app.token);
    expect(issues.map((i) => i.events)).toEqual([2, 2, 2, 2]);
    expect(JSON.stringify(issues)).not.toMatch(/10\.0|1\.2\.3|fe80/);
    expect(JSON.stringify(w.sql.rows("SELECT * FROM issue_events WHERE token = ?", w.app.token))).not.toMatch(/10\.0|1\.2\.3|fe80/);
  });

  it("an error that is new that day is announced once, also when it is the first one to arrive", async () => {
    const w = await world();
    await w.before([failure("TypeError", "cart")]);
    await w.send(failure("RangeError", "refund"));
    await w.send(failure("TypeError", "cart"));
    expect(w.rules()).toEqual(["issue.new"]);
    expect(w.posts).toEqual([SLACK]);
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0]!.text).toContain("RangeError");
  });

  it("an app's very first error is still announced: there was nothing to carry over", async () => {
    const w = await world();
    await w.send(failure("TypeError", "cart"));
    expect(w.rules()).toEqual(["issue.new"]);
  });

  it("a known error at its usual rate is no spike while its hours before that day are not known", async () => {
    const w = await world();
    await w.before([failure("TypeError", "cart")]);
    for (let i = 0; i < 30; i++) await w.send(failure("TypeError", "cart"), new Date(LIVE.getTime() + i * 60_000));
    expect(w.rules()).toEqual([]);
  });

  it("a read that fails once does not leave the known errors behind: the next envelope carries them", async () => {
    const w = await world();
    const known = failure("TypeError", "cart");
    await w.before([known]);
    const { batch } = w.env.DB!;
    let failed = 0;
    w.env.DB!.batch = async (stmts) => {
      if (!failed++) throw new Error("D1_ERROR: Network connection lost.");
      return batch.call(w.env.DB, stmts);
    };
    // this one meets the failure: it may be told as new, and must not settle the question for good
    await w.send(failure("RangeError", "refund"));
    await w.send(known);
    expect(w.sql.rows("SELECT first_seen FROM issues WHERE token = ? AND title = 'TypeError'", w.app.token)[0]!.first_seen).toMatch(/^2026-12-09/);
    expect(w.posts.length).toBeLessThanOrEqual(1);
  });

  it("an app that had no errors before is told of a spike, whichever isolate counts it", async () => {
    const w = await world();
    const at = (hoursAgo: number) => new Date(LIVE.getTime() - hoursAgo * 3_600_000);
    await w.send(failure("TypeError", "cart"), at(20));
    clearUpstreamCache();
    for (let i = 0; i < 30; i++) await w.send(failure("TypeError", "cart"), new Date(LIVE.getTime() + i * 30_000));
    expect(w.rules()).toEqual(["issue.new", "issue.spike"]);
  });
});
