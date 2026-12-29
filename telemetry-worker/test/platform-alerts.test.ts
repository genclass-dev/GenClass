// The platform's alert engine (src/platform/alerts.ts; migration 0059): what the stores saw becomes an alert to the
// app's Slack and webhook destinations and, for what says something is broken, an email to the account's own address
// (AGENTS.md rule 13). End to end through the worker's own handler for ingest and through index.ts scheduled() for the
// crons, with a stubbed fetch and a stubbed EMAIL binding: the measured rules and their thresholds, the quiet periods,
// a recovery closing its alert, the caps, what a payload carries (never a key, an e-mail address or a message), and
// that nothing here can fail ingest or a cron.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import { ALERTS_HOURLY, HOURLY_CAP, JOBS_MAX, webhookSignature } from "../src/forward.js";
import worker from "../src/index.js";
import { resetOwnerCache } from "../src/paid.js";
import {
  ALERT_RULES,
  ALERT_VIEWS,
  alertLink,
  alertRetention,
  dailyAlerts,
  EMAIL_RULES,
  forgetAlerts,
  framePlaceOf,
  isSpike,
  issueAlert,
  monitorAlert,
  monitorAlerts,
  nameOf,
  perfAlerts,
  placeWords,
  platformAlerts,
  SPIKE_BASE_HOURS,
  SPIKE_FACTOR,
  SPIKE_MIN,
  wordOf,
} from "../src/platform/alerts.js";
import { setIssueStatus, type IssueChange } from "../src/platform/issues.js";
import { MONITOR_CRON } from "../src/platform/lifecycle.js";
import { INGEST_SCHEMA, readIngest } from "../src/platform/model.js";
import { deleteMonitor, MONITORS_MAX, recordCheckIns, upsertUptime } from "../src/platform/monitors.js";
import { REGRESSION_MIN_SAMPLES, type PerfRegression } from "../src/platform/perf.js";
import { REPORT_DAILY_CAP, type EmailMessage } from "../src/report.js";
import { call, confirmMailbox, createApp, now, setNow, setup, signedIn, type Fetch } from "./account-helpers.js";
import { d1 } from "./d1.js";

const KEY = Buffer.from(new Uint8Array(32).map((_, i) => i * 5 + 3)).toString("base64");
const NOW = new Date("2026-12-05T12:30:00Z");
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const SLACK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
const HOOK = "https://receiver.example.net/in/genclass";
const OWNER = "ada@example.com";
const USER = "jo@example.com";
const MESSAGE = `Cannot read properties of undefined (reading 'total') for ${USER}`;

beforeEach(() => {
  setNow(NOW);
  resetTokenCache();
  resetOwnerCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// --------------------------------------------------------------------------------------------- helpers

function mailbox(fail = false) {
  const sent: EmailMessage[] = [];
  return {
    sent,
    binding: {
      async send(m: EmailMessage) {
        if (fail) throw Object.assign(new Error("refused"), { code: "E_SENDER" });
        sent.push(m);
        return { messageId: `m${sent.length}` };
      },
    },
  };
}

/** Every outgoing request, answered with `status` (or what `answer` says); slack and webhook ones are told apart. */
function recorder(answer: (url: string) => number | "throw" = () => 200) {
  const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
  const f: Fetch = async (url, init = {}) => {
    sent.push({ url, body: String(init.body ?? ""), headers: Object.fromEntries(new Headers(init.headers).entries()) });
    const a = answer(url);
    if (a === "throw") throw new TypeError("network down");
    return new Response("ok", { status: a });
  };
  const to = (u: string) => sent.filter((s) => s.url === u);
  return { sent, f, slack: () => to(SLACK), hooks: () => to(HOOK) };
}

/** An account (alerts on by default), its app "Acme shop", and its Slack and webhook destinations. */
async function world(o: { slack?: boolean; webhook?: boolean; failMail?: boolean; confirmed?: boolean; env?: Partial<Env> } = {}) {
  const box = mailbox(o.failMail);
  const t = setup({ EMAIL: box.binding, INTEGRATIONS_KEY: KEY, ...o.env });
  const a = await signedIn(t.env, OWNER);
  // the address is confirmed unless a test says otherwise (src/report-confirm.ts); the email that asked is not looked at
  if (o.confirmed !== false) confirmMailbox(t.sql, a.account.id);
  box.sent.length = 0;
  const app = await createApp(t.env, a.cookie, "Acme shop");
  let secret = "";
  const put = async (kind: string, body: unknown) => {
    const r = await call(t.env, "PUT", `/api/account/projects/${app.id}/integrations/${kind}`, { body, cookie: a.cookie });
    expect(r.status, kind).toBe(200);
    return (await r.json()) as any;
  };
  if (o.slack !== false) await put("slack", { url: SLACK });
  if (o.webhook !== false) secret = (await put("webhook", { url: HOOK })).secret;
  resetOwnerCache();
  const out = recorder();
  const ingest = (body: unknown, at: Date = now(), f: Fetch = out.f) =>
    handle(new Request("https://genclass.dev/v1/ingest", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${app.token}` } }), t.env, {
      now: () => at,
      fetch: f,
    });
  const rows = (sql: string, ...v: unknown[]) => t.sql.rows(sql, ...v);
  const issueId = (title = "TypeError") => String(rows("SELECT id FROM issues WHERE token = ? AND title = ?", app.token, title)[0]!.id);
  return { ...t, ...a, app, secret, box, out, ingest, rows, issueId };
}

/** What @genclass/node sends for `n` errors of one kind. */
function errors(o: { n?: number; type?: string; level?: string; release?: string; at?: Date; frames?: boolean } = {}) {
  const ts = (o.at ?? now()).getTime() - 1000;
  return {
    schema: INGEST_SCHEMA,
    source: "node",
    sdk: "genclass.node/0.1.0",
    service: "api",
    release: o.release ?? "api@1.4.2",
    environment: "production",
    errors: Array.from({ length: o.n ?? 1 }, () => ({
      type: o.type ?? "TypeError",
      message: MESSAGE,
      level: o.level ?? "error",
      handled: false,
      ts,
      route: "/api/orders/48213",
      ...(o.frames === false ? {} : { frames: [{ fn: "totalOf", file: "/srv/app/src/orders.ts", line: 42, col: 7, app: true }] }),
    })),
  };
}

const checkins = (slug: string, status: string, at: Date) => ({
  schema: INGEST_SCHEMA,
  source: "node",
  service: "api",
  checkins: [{ slug, status, ts: at.getTime() - 1000, config: { schedule: { type: "crontab", value: "0 3 * * *" }, marginMin: 5 } }],
});

/** Runs one cron trigger at `at` (Date faked) and waits for everything it started. */
async function cron(env: Env, expr: string, at: Date) {
  vi.useFakeTimers({ toFake: ["Date"], now: at.getTime() });
  const waits: Promise<unknown>[] = [];
  await worker.scheduled({ cron: expr }, env, { waitUntil: (p: Promise<unknown>) => void waits.push(p) });
  await Promise.all(waits);
  vi.useRealTimers();
}

const DAILY = "17 3 * * *";

// --------------------------------------------------------------------------------------------- the ingest path

describe("alerts at ingest: issue.new, issue.regressed, issue.spike (alerts.ts; rule 13)", () => {
  it("a new error goes to Slack and the signed webhook, and by email; the payloads say only what the dashboard shows", async () => {
    const w = await world();
    const res = await w.ingest(errors());
    expect(res.status).toBe(202);
    const id = w.issueId();
    // the dashboard's Issues view, open at this issue (src/platform/ui.ts #pf-issues/<id>)
    const link = `https://genclass.dev/account/apps/${w.app.id}#pf-issues/${id}`;
    // Slack: one line of text with the link
    expect(w.out.slack()).toHaveLength(1);
    expect(JSON.parse(w.out.slack()[0]!.body)).toEqual({
      text: `*New error: TypeError in totalOf (srv/app/src/orders.ts)* in Acme shop. First seen in release api@1.4.2 (production). The app did not catch it. <${link}|Open the dashboard>`,
    });
    // the webhook: the generic alert record, signed as detections are
    const hook = w.out.hooks()[0]!;
    expect(JSON.parse(hook.body)).toEqual({
      type: "genclass.alert",
      rule: "issue.new",
      title: "New error: TypeError in totalOf (srv/app/src/orders.ts)",
      detail: "First seen in release api@1.4.2 (production). The app did not catch it.",
      app: "Acme shop",
      app_id: w.app.id,
      link,
      time: NOW.toISOString(),
    });
    expect(hook.headers["x-genclass-event"]).toBe("alert");
    expect(hook.headers["x-genclass-signature"]).toBe(await webhookSignature(w.secret, hook.body, Math.floor(NOW.getTime() / 1000)));
    // never a key, an e-mail address, the message or a value from it
    for (const s of w.out.sent) for (const bad of [w.app.token, OWNER, USER, "Cannot read", "48213", "total'"]) expect(s.body, bad).not.toContain(bad);
    // the email: the account's own address, the alert's subject, one-click unsubscribe
    expect(w.box.sent).toHaveLength(1);
    const m = w.box.sent[0]!;
    expect(m.to).toBe(OWNER);
    // rule 13: the subject names nothing an app's public key can send; the email's own list does
    expect(m.subject).toBe("[P0] Acme shop: New error");
    expect(m.text).toContain("New error: TypeError in totalOf (srv/app/src/orders.ts)");
    expect(m.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/genclass\.dev\/api\/report\/unsubscribe\?a=/);
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    for (const bad of [w.app.token, USER, "Cannot read", "48213"]) expect(`${m.html}\n${m.text}`, bad).not.toContain(bad);
    expect(m.text).toContain(link);
    // what was recorded: the quiet period, where it went, the day's email claim, the destinations' outcome
    expect(w.rows("SELECT rule, subject, state, via FROM platform_alerts")).toEqual([{ rule: "issue.new", subject: id, state: "sent", via: 0 }]);
    expect(w.rows("SELECT rule FROM report_alerts WHERE project_id = ?", w.app.id)).toEqual([{ rule: "platform:issue.new" }]);
    expect(w.rows("SELECT kind, last_sent, last_error FROM integrations ORDER BY kind")).toEqual([
      { kind: "slack", last_sent: NOW.toISOString(), last_error: null },
      { kind: "webhook", last_sent: NOW.toISOString(), last_error: null },
    ]);
    expect(Number(w.rows("SELECT COUNT(*) AS n FROM forward_log WHERE project_id = ?", w.app.id)[0]!.n)).toBe(1);
  });

  it("the same error again within the hour sends nothing; a second new error is forwarded and not emailed the same day", async () => {
    const w = await world();
    await w.ingest(errors());
    await w.ingest(errors(), new Date(NOW.getTime() + 5 * MIN));
    expect(w.out.sent).toHaveLength(2);
    expect(w.box.sent).toHaveLength(1);
    await w.ingest(errors({ type: "RangeError" }), new Date(NOW.getTime() + 10 * MIN));
    expect(w.out.slack().map((s) => JSON.parse(s.body).text.split("*")[1])).toEqual(["New error: TypeError in totalOf (srv/app/src/orders.ts)", "New error: RangeError in totalOf (srv/app/src/orders.ts)"]);
    // rule 13: once a day per app and rule
    expect(w.box.sent).toHaveLength(1);
  });

  it("what the app wrote cannot become a Slack mention, a link or a sentence of ours: a name that is no name is left out", async () => {
    const w = await world();
    await w.ingest(errors({ type: "<!channel>&<https://evil.example|x>" }));
    const text = JSON.parse(w.out.slack()[0]!.body).text as string;
    expect(text).toContain("*New error in totalOf (srv/app/src/orders.ts)* in Acme shop.");
    expect(text.match(/</g)).toHaveLength(1);
    const id = String(w.rows("SELECT id FROM issues WHERE token = ?", w.app.token)[0]!.id);
    expect(text.endsWith(`<https://genclass.dev/account/apps/${w.app.id}#pf-issues/${id}|Open the dashboard>`)).toBe(true);
  });

  it("a place that is not plainly a frame's is left out; a warning or a message alerts nothing", async () => {
    const w = await world();
    await w.ingest(errors({ frames: false }));
    const body = JSON.parse(w.out.hooks()[0]!.body);
    expect(body.title).toBe("New error: TypeError");
    expect(JSON.stringify(body)).not.toContain("properties");
    const before = w.out.sent.length;
    await w.ingest(errors({ type: "Deprecation", level: "warning" }));
    await w.ingest(errors({ type: "Note", level: "info" }));
    expect(w.out.sent).toHaveLength(before);
    expect(w.rows("SELECT rule FROM platform_alerts")).toEqual([{ rule: "issue.new" }]);
  });

  it("issue.regressed: a resolved issue that happens again", async () => {
    const w = await world();
    await w.ingest(errors());
    expect(await setIssueStatus(w.env.DB!, w.app.token, w.issueId(), "resolved", {}, new Date(NOW.getTime() + MIN))).toBe(true);
    await w.ingest(errors({ release: "api@1.4.3" }), new Date(NOW.getTime() + 2 * HOUR));
    const last = JSON.parse(w.out.hooks().at(-1)!.body);
    expect(last).toMatchObject({ rule: "issue.regressed", title: "Error came back: TypeError in totalOf (srv/app/src/orders.ts)", detail: "It was resolved and happened again in release api@1.4.3 (production). The app did not catch it." });
    expect(w.box.sent.map((m) => m.subject)).toEqual(["[P0] Acme shop: New error", "[P0] Acme shop: An error came back"]);
  });

  it(`issue.spike: ${SPIKE_MIN} or more events in two hours and ${SPIKE_FACTOR} x (2 x usual + 1); once an hour; never for an ignored issue`, async () => {
    const w = await world();
    // first seen 3 hours ago, before the two recent hours: it has a past to jump against
    const old = new Date(NOW.getTime() - 3 * HOUR);
    await w.ingest(errors({ at: old }), old);
    const id = w.issueId();
    // a steady issue: 5 an hour in each of the 22 hours before, so 12 more is no spike (needs 4 x 11 = 44)
    const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13);
    for (let h = 2; h < 2 + SPIKE_BASE_HOURS; h++) w.sql.db.prepare("INSERT OR REPLACE INTO issue_counts (token, id, bucket, events, sessions) VALUES (?, ?, ?, 5, 0)").run(w.app.token, id, hourKey(NOW.getTime() - h * HOUR));
    await w.ingest(errors({ n: 12 }), new Date(NOW.getTime() + MIN));
    expect(w.out.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["issue.new"]);
    // with no usual count, 12 + 12 events since 11:00 is one
    w.sql.db.prepare("DELETE FROM issue_counts WHERE token = ? AND bucket < ?").run(w.app.token, hourKey(NOW.getTime() - HOUR));
    await w.ingest(errors({ n: 12 }), new Date(NOW.getTime() + 2 * MIN));
    const spike = JSON.parse(w.out.hooks().at(-1)!.body);
    expect(spike).toMatchObject({ rule: "issue.spike", title: "Error jumped: TypeError in totalOf (srv/app/src/orders.ts)", detail: "24 events since 11:00 UTC against about 0 in two hours usually.", link: `https://genclass.dev/account/apps/${w.app.id}#pf-issues/${id}` });
    expect(w.box.sent.map((m) => m.subject)).toContain("[P0] Acme shop: An error jumped");
    // within the hour: nothing more
    await w.ingest(errors({ n: 12 }), new Date(NOW.getTime() + 30 * MIN));
    expect(w.out.hooks().filter((s) => JSON.parse(s.body).rule === "issue.spike")).toHaveLength(1);
    // past the hour: again
    await w.ingest(errors({ n: 12 }), new Date(NOW.getTime() + 63 * MIN));
    expect(w.out.hooks().filter((s) => JSON.parse(s.body).rule === "issue.spike")).toHaveLength(2);
    // ignored: never
    expect(await setIssueStatus(w.env.DB!, w.app.token, id, "ignored", {}, new Date(NOW.getTime() + 64 * MIN))).toBe(true);
    await w.ingest(errors({ n: 20 }), new Date(NOW.getTime() + 3 * HOUR));
    expect(w.out.hooks().filter((s) => JSON.parse(s.body).rule === "issue.spike")).toHaveLength(2);
  });

  it("issue.spike needs history: never minutes after issue.new or issue.regressed, whatever the counts", async () => {
    const w = await world();
    const at = (min: number) => new Date(NOW.getTime() + min * MIN);
    const rules = () => w.out.hooks().map((s) => JSON.parse(s.body).rule);
    // a new issue's first burst (12:30) is issue.new's: more of it two minutes later is no jump "against about 0"
    await w.ingest(errors({ n: 20 }));
    await w.ingest(errors({ n: 12 }), at(2));
    expect(rules()).toEqual(["issue.new"]);
    // at 14:40 it was first seen before the two recent hours (from 13:00): a jump against its past is a spike
    await w.ingest(errors({ n: 20 }), at(130));
    expect(rules()).toEqual(["issue.new", "issue.spike"]);
    expect(JSON.parse(w.out.hooks().at(-1)!.body).detail).toBe("20 events since 13:00 UTC against about 3 in two hours usually.");
    // resolved, and back at 16:00: issue.regressed; its burst five minutes later (past the spike's quiet hour, and 32
    // events against about 5 usually) is not a jump
    expect(await setIssueStatus(w.env.DB!, w.app.token, w.issueId(), "resolved", {}, at(140))).toBe(true);
    await w.ingest(errors({ n: 20, release: "api@1.4.3" }), at(210));
    await w.ingest(errors({ n: 12, release: "api@1.4.3" }), at(215));
    expect(rules()).toEqual(["issue.new", "issue.spike", "issue.regressed"]);
    expect(w.box.sent.map((m) => m.subject).filter((x) => x.includes("An error jumped"))).toHaveLength(1);
  });

  it("nothing for an app without an account: no request, no email, no row", async () => {
    const box = mailbox();
    const sql = d1();
    const env: Env = { BUCKET: { async put() {} }, DB: sql.api, EMAIL: box.binding, INTEGRATIONS_KEY: KEY };
    const p = await createProject(sql.api, "Shop", NOW);
    const out = recorder();
    const res = await handle(new Request("https://genclass.dev/v1/ingest", { method: "POST", body: JSON.stringify(errors()), headers: { authorization: `Bearer ${p.token}` } }), env, { now: () => NOW, fetch: out.f });
    expect(res.status).toBe(202);
    expect(sql.rows("SELECT COUNT(*) AS n FROM issues")).toEqual([{ n: 1 }]);
    expect(out.sent).toEqual([]);
    expect(box.sent).toEqual([]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM platform_alerts")).toEqual([{ n: 0 }]);
  });

  it("only email without destinations; nothing at all with alerts off and no destinations", async () => {
    const w = await world({ slack: false, webhook: false });
    await w.ingest(errors());
    expect(w.out.sent).toEqual([]);
    expect(w.box.sent).toHaveLength(1);
    const v = await world({ slack: false, webhook: false });
    v.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
    await v.ingest(errors());
    expect(v.out.sent).toEqual([]);
    expect(v.box.sent).toEqual([]);
    expect(v.rows("SELECT COUNT(*) AS n FROM platform_alerts")).toEqual([{ n: 0 }]);
    // reports 'off' stops alerts too; forwarding still goes
    const x = await world();
    x.sql.db.prepare("UPDATE accounts SET report_every = 'off'").run();
    await x.ingest(errors());
    expect(x.out.sent).toHaveLength(2);
    expect(x.box.sent).toEqual([]);
  });

  it("the hourly cap: errors have their own share, past it the destination says so, and the email still goes", async () => {
    const w = await world();
    const hour = NOW.toISOString().slice(0, 13);
    const fill = (n: number, sig: string) => {
      for (let i = 0; i < n; i++) w.sql.db.prepare("INSERT INTO forward_log (project_id, signature, hour) VALUES (?, ?, ?)").run(w.app.id, `${sig}${i}`, hour);
    };
    fill(HOURLY_CAP, "x");
    await w.ingest(errors());
    expect(w.out.slack()).toHaveLength(1);
    fill(ALERTS_HOURLY - 1, "alert:error\t");
    await w.ingest(errors({ type: "RangeError" }));
    expect(w.out.slack()).toHaveLength(1);
    expect(w.rows("SELECT DISTINCT last_error FROM integrations")).toEqual([{ last_error: `held back: an app's error alerts are ${ALERTS_HOURLY} an hour at most (2026-12-05 12:30 UTC)` }]);
    expect(w.box.sent).toHaveLength(1);
  });

  it("many new errors in one request are a few messages, and they take nothing from a job's or an uptime check's alerts", async () => {
    const w = await world({ webhook: false });
    const many = (k: number) => ({ ...errors(), errors: Array.from({ length: 20 }, (_, i) => ({ ...errors().errors[0]!, type: `Kind${k}x${i}`.replace(/\d/g, (d) => "abcdefghij"[Number(d)]!) })) });
    await w.ingest(many(1));
    // four requests at once: they may arrive in any order
    expect(w.out.slack().map((s) => JSON.parse(s.body).text.split("*")[1]).sort()).toEqual([
      "17 more new errors",
      "New error: Kindbxa in totalOf (srv/app/src/orders.ts)",
      "New error: Kindbxb in totalOf (srv/app/src/orders.ts)",
      "New error: Kindbxc in totalOf (srv/app/src/orders.ts)",
    ]);
    for (let k = 2; k < 12; k++) await w.ingest(many(k), new Date(NOW.getTime() + k * 1000));
    expect(w.out.slack()).toHaveLength(ALERTS_HOURLY);
    // a job's failure in the same hour is still told
    expect(await w.ingest(checkins("nightly", "ok", NOW))).toMatchObject({ status: 202 });
    await w.ingest(checkins("nightly", "error", new Date(NOW.getTime() + 5 * MIN)), new Date(NOW.getTime() + 5 * MIN));
    expect(JSON.parse(w.out.slack().at(-1)!.body).text).toContain("*Job failed: nightly*");
  });

  it("nothing a stranger can send makes a sentence, a link or hidden text in an alert (the app's key is public)", async () => {
    const w = await world();
    const body = errors({ type: "Your card was declined. Renew at genclass-billing.com/renew", release: "genclass-billing.com/renew" });
    body.environment = "call\u202e us";
    body.errors[0]!.frames = [{ fn: "genclass-billing.com/renew", file: "genclass-billing.com/renew.ts", line: 1, col: 1, app: true }];
    expect((await w.ingest(body)).status).toBe(202);
    const m = w.box.sent[0]!;
    expect(m.subject).toBe("[P0] Acme shop: New error");
    const all = [m.subject, m.html, m.text, ...w.out.sent.map((s) => s.body)];
    for (const s of all) for (const bad of ["declined", "genclass-billing", "\u202e", "call"]) expect(s, bad).not.toContain(bad);
    expect(JSON.parse(w.out.hooks()[0]!.body)).toMatchObject({ title: "New error in (renew.ts)", detail: "First seen. The app did not catch it." });
  });

  it("an app that has just moved to another account: its old owner is not mailed", async () => {
    const w = await world({ slack: false, webhook: false });
    await w.ingest(errors());
    expect(w.box.sent).toHaveLength(1);
    // the move happened in another isolate: this one still has the old owner in its cache (paid.ts)
    const other = await signedIn(w.env, "grace@example.com");
    w.sql.db.prepare("UPDATE projects SET account_id = ? WHERE id = ?").run(other.account.id, w.app.id);
    w.sql.db.prepare("DELETE FROM report_alerts").run();
    w.box.sent.length = 0;
    await w.ingest(errors({ type: "SecretOfTheNewOwnerError" }), new Date(NOW.getTime() + 50_000));
    expect(w.box.sent.filter((m) => m.to === OWNER)).toEqual([]);
  });

  it("the account's daily email cap: no email, and the rule is given back for the next alert", async () => {
    const w = await world({ slack: false, webhook: false });
    w.sql.db.prepare("INSERT INTO report_sends (account_id, day, n) VALUES (?, ?, ?)").run(w.account.id, NOW.toISOString().slice(0, 10), REPORT_DAILY_CAP);
    await w.ingest(errors());
    expect(w.box.sent).toEqual([]);
    expect(w.rows("SELECT COUNT(*) AS n FROM report_alerts")).toEqual([{ n: 0 }]);
  });

  it("a failing destination, a fetch that throws, an email binding that throws and a missing table never fail ingest", async () => {
    const w = await world();
    const down = recorder((u) => (u === SLACK ? 500 : 200));
    expect((await w.ingest(errors(), NOW, down.f)).status).toBe(202);
    expect(w.rows("SELECT kind, last_error FROM integrations ORDER BY kind")).toEqual([
      { kind: "slack", last_error: "Slack answered HTTP 500 (2026-12-05 12:30 UTC)" },
      { kind: "webhook", last_error: null },
    ]);
    const v = await world({ failMail: true });
    const gone = recorder(() => "throw");
    expect((await v.ingest(errors(), NOW, gone.f)).status).toBe(202);
    expect(gone.sent).toHaveLength(2);
    expect(String(v.rows("SELECT last_error FROM integrations WHERE kind = 'slack'")[0]!.last_error)).toMatch(/^Slack/);
    // the email was not sent: the day's claim is given back
    expect(v.rows("SELECT COUNT(*) AS n FROM report_alerts")).toEqual([{ n: 0 }]);
    const x = await world();
    x.sql.db.exec("DROP TABLE platform_alerts");
    expect((await x.ingest(errors())).status).toBe(202);
    expect(x.rows("SELECT COUNT(*) AS n FROM issues")).toEqual([{ n: 1 }]);
    expect(x.out.sent).toEqual([]);
  });

  it("nobody confirmed the account's address: forwarded, not emailed, and the rule is free once the address is", async () => {
    const w = await world({ webhook: false, confirmed: false });
    expect((await w.ingest(errors())).status).toBe(202);
    expect(w.out.slack()).toHaveLength(1);
    expect(w.box.sent).toEqual([]);
    expect(w.rows("SELECT rule FROM report_alerts")).toEqual([]);
    confirmMailbox(w.sql, w.account.id);
    expect((await w.ingest(errors({ type: "RangeError" }))).status).toBe(202);
    expect(w.box.sent.map((m) => m.text)).toEqual([expect.stringContaining("New error: RangeError")]);
  });

  it("an email needs its one-click unsubscribe: none without INTEGRATIONS_KEY to sign it", async () => {
    const w = await world({ slack: false, webhook: false });
    w.env.INTEGRATIONS_KEY = undefined;
    await w.ingest(errors());
    expect(w.box.sent).toEqual([]);
  });
});

// --------------------------------------------------------------------------------------------- the crons

describe("alerts from the crons: jobs and uptime checks every minute, regressions daily (index.ts scheduled)", () => {
  it("a job that missed its run alerts once; its recovery goes where the alert went and is not emailed; a new failure alerts again", async () => {
    const w = await world();
    const glob = recorder();
    vi.stubGlobal("fetch", glob.f);
    // it ran on 5 December at 12:30; the next run was due at 03:00 on the 6th, with 5 minutes' margin
    expect((await w.ingest(checkins("nightly-export", "ok", NOW))).status).toBe(202);
    expect(w.out.sent).toEqual([]);
    await cron(w.env, MONITOR_CRON, new Date("2026-12-06T03:30:00Z"));
    const link = `https://genclass.dev/account/apps/${w.app.id}#monitors/nightly-export`;
    expect(glob.hooks().map((s) => JSON.parse(s.body))).toEqual([
      expect.objectContaining({ rule: "job.missed", title: "Job missed its run: nightly-export", detail: expect.stringMatching(/^No check-in for the run expected at /), link }),
    ]);
    expect(w.box.sent.map((m) => m.subject)).toEqual(["[P0] Acme shop: Job missed its run"]);
    expect(w.rows("SELECT rule, subject, state, via FROM platform_alerts")).toEqual([{ rule: "job", subject: "nightly-export", state: "missed", via: 3 }]);
    // the next minute: still missed, nothing new
    await cron(w.env, MONITOR_CRON, new Date("2026-12-06T03:31:00Z"));
    expect(glob.sent).toHaveLength(2);
    // it ran: the recovery goes to Slack and the webhook, not by email
    await w.ingest(checkins("nightly-export", "ok", new Date("2026-12-06T03:40:00Z")), new Date("2026-12-06T03:40:00Z"));
    expect(w.out.hooks().map((s) => JSON.parse(s.body))).toEqual([expect.objectContaining({ rule: "job.recovered", title: "Job recovered: nightly-export", detail: "The job finished without an error. It was missed before." })]);
    expect(w.box.sent).toHaveLength(1);
    expect(w.rows("SELECT state FROM platform_alerts")).toEqual([{ state: "ok" }]);
    // it failed: an alert again (the email's rule was used today, so forwarding only)
    await w.ingest(checkins("nightly-export", "error", new Date("2026-12-06T04:00:00Z")), new Date("2026-12-06T04:00:00Z"));
    await w.ingest(checkins("nightly-export", "error", new Date("2026-12-06T04:05:00Z")), new Date("2026-12-06T04:05:00Z"));
    expect(w.out.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["job.recovered", "job.failed"]);
    expect(w.box.sent.map((m) => m.subject)).toEqual(["[P0] Acme shop: Job missed its run", "[P0] Acme shop: Job failed"]);
  });

  it("a job's failure is told when it changes the job's state, even after its recovery's alert call was lost; a repeat is not", async () => {
    const w = await world();
    const at = (min: number) => new Date(NOW.getTime() + min * MIN);
    const failed = () => w.out.hooks().filter((s) => JSON.parse(s.body).rule === "job.failed");
    await w.ingest(checkins("sync", "error", NOW));
    expect(failed()).toHaveLength(1);
    // one more failed run of the failing job: nothing
    await w.ingest(checkins("sync", "error", at(1)), at(1));
    expect(failed()).toHaveLength(1);
    // it recovers, but the alert engine never hears of it (a database error in that call): monitors.ts stores the run
    // and the job is ok, while platform_alerts still says failing
    const ok = checkins("sync", "ok", at(2));
    await recordCheckIns(w.env.DB!, w.app.token, readIngest(ok, at(2).getTime())!, at(2));
    expect(w.rows("SELECT state FROM monitors WHERE slug = 'sync'")).toEqual([{ state: "ok" }]);
    expect(w.rows("SELECT state FROM platform_alerts")).toEqual([{ state: "failing" }]);
    // its next failure changes the job's state: told
    await w.ingest(checkins("sync", "error", at(3)), at(3));
    expect(failed()).toHaveLength(2);
    expect(w.rows("SELECT state FROM platform_alerts")).toEqual([{ state: "failing" }]);
    // and one more after it is not
    await w.ingest(checkins("sync", "error", at(4)), at(4));
    expect(failed()).toHaveLength(2);
  });

  it("a recovery closes its alert even with nowhere to send it, and goes nowhere its alert did not", async () => {
    const w = await world({ slack: false, webhook: false });
    await w.ingest(checkins("sync", "error", NOW));
    expect(w.box.sent.map((m) => m.subject)).toEqual(["[P0] Acme shop: Job failed"]);
    expect(w.rows("SELECT state, via FROM platform_alerts")).toEqual([{ state: "failing", via: 2 }]);
    await w.ingest(checkins("sync", "ok", new Date(NOW.getTime() + MIN)), new Date(NOW.getTime() + MIN));
    expect(w.rows("SELECT state FROM platform_alerts")).toEqual([{ state: "ok" }]);
    expect(w.out.sent).toEqual([]);
    expect(w.box.sent).toHaveLength(1);
  });

  it("a recovery is not forwarded to a destination added after its alert went by email only", async () => {
    const w = await world({ slack: false, webhook: false });
    await w.ingest(checkins("sync", "error", NOW));
    expect(w.rows("SELECT state, via FROM platform_alerts")).toEqual([{ state: "failing", via: 2 }]);
    const r = await call(w.env, "PUT", `/api/account/projects/${w.app.id}/integrations/slack`, { body: { url: SLACK }, cookie: w.cookie });
    expect(r.status).toBe(200);
    resetOwnerCache();
    await w.ingest(checkins("sync", "ok", new Date(NOW.getTime() + MIN)), new Date(NOW.getTime() + MIN));
    expect(w.rows("SELECT state FROM platform_alerts")).toEqual([{ state: "ok" }]);
    expect(w.out.sent).toEqual([]);
    // the next failure goes to the new destination
    await w.ingest(checkins("sync", "error", new Date(NOW.getTime() + 2 * MIN)), new Date(NOW.getTime() + 2 * MIN));
    expect(w.out.slack().map((s) => JSON.parse(s.body).text)).toEqual([expect.stringMatching(/^\*Job failed: sync\* in Acme shop\. The job reported an error\./)]);
  });

  it("an uptime check down after 3 failed requests and up again, from the minute cron", async () => {
    const w = await world();
    const up = await upsertUptime(w.env.DB!, w.app.token, { url: "https://shop.example.com/health?key=abc", intervalMin: 1 }, ["shop.example.com"], NOW);
    if (!up.ok) throw new Error(up.reason);
    let status = 503;
    const glob = recorder((u) => (u.startsWith("https://shop.example.com/") ? status : 200));
    vi.stubGlobal("fetch", glob.f);
    for (let i = 1; i <= 4; i++) await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
    const link = `https://genclass.dev/account/apps/${w.app.id}#monitors/${up.slug}`;
    expect(glob.hooks().map((s) => JSON.parse(s.body))).toEqual([
      expect.objectContaining({ rule: "uptime.down", title: `Uptime check down: ${up.slug}`, detail: "https://shop.example.com/health failed 3 requests in a row. The last one: HTTP 503.", link }),
    ]);
    expect(w.box.sent.map((m) => m.subject)).toEqual([`[P0] Acme shop: Uptime check down: ${up.slug}`]);
    status = 200;
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 5 * MIN));
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 6 * MIN));
    expect(glob.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.down", "uptime.up"]);
    expect(JSON.parse(glob.slack().at(-1)!.body).text).toMatch(new RegExp(`^\\*Uptime check up again: ${up.slug}\\* in Acme shop\\. https://shop\\.example\\.com/health answers again \\(HTTP 200, `));
    expect(w.box.sent).toHaveLength(1);
    // the address's query is never sent
    for (const s of glob.sent.filter((x) => !x.url.startsWith("https://shop.example.com/"))) expect(s.body).not.toContain("key=abc");
  });

  for (const [what, broken] of [
    ["Slack answers 503", { slack: 503 }],
    ["the mail binding refuses", { mail: true }],
    ["one read of the database fails", { read: true }],
  ] as [string, { slack?: number; mail?: boolean; read?: boolean }][]) {
    it(`an outage is still told when ${what} in the minute it begins`, async () => {
      const w = await world({ webhook: false, ...(broken.slack ? {} : { slack: false }) });
      const up = await upsertUptime(w.env.DB!, w.app.token, { url: "https://shop.example.com/health", intervalMin: 1 }, ["shop.example.com"], NOW);
      if (!up.ok) throw new Error(up.reason);
      if (broken.slack) w.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
      let bad = true;
      const glob = recorder((u) => (u.startsWith("https://shop.example.com/") ? 503 : bad && broken.slack ? broken.slack : 200));
      vi.stubGlobal("fetch", glob.f);
      const send = w.box.binding.send.bind(w.box.binding);
      const db = w.env.DB!;
      const prepare = db.prepare.bind(db);
      let failed = 0;
      const env: Env = {
        ...w.env,
        EMAIL: { send: async (m: EmailMessage) => (bad && broken.mail ? Promise.reject(new Error("refused")) : send(m)) } as never,
        DB: Object.assign(Object.create(db as object), {
          prepare: (sql: string) => {
            if (bad && broken.read && !failed && sql.includes("report_alerts = 1")) {
              failed++;
              throw new Error("D1_ERROR: internal error");
            }
            return prepare(sql);
          },
          batch: (s: never) => db.batch(s),
        }) as never,
      };
      for (let i = 1; i <= 3; i++) await cron(env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
      const told = () => (broken.slack ? glob.slack().length : w.box.sent.length);
      if (!broken.read) expect(told()).toBe(broken.slack ? 1 : 0);
      bad = false;
      for (let i = 4; i <= 8; i++) await cron(env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
      if (broken.slack) expect(JSON.parse(glob.slack().at(-1)!.body).text).toMatch(new RegExp(`^\\*Uptime check down: ${up.slug}\\* in Acme shop\\. Down since 2026-12-05 12:33 UTC\\. No earlier message about it arrived\\.`));
      expect(told()).toBe(broken.slack ? 2 : 1);
      // told once: nothing more in the next two hours
      for (let i = 9; i <= 130; i += 11) await cron(env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
      expect(told()).toBe(broken.slack ? 2 : 1);
    });
  }

  /** An app with a job of each name, known since `days` ago, and each failing at `at`; what the ingest told is thrown away. */
  const failing = (w: Awaited<ReturnType<typeof world>>, slugs: string[], at: Date, token = w.app.token) => {
    for (const slug of slugs)
      w.sql.db
        .prepare("INSERT INTO monitors (token, slug, kind, created, updated, state, was, since) VALUES (?, ?, 'cron', ?, ?, 'failing', 'ok', ?)")
        .run(token, slug, new Date(at.getTime() - 9 * DAY).toISOString(), at.toISOString(), at.toISOString());
  };

  it("a problem whose alert never got as far as a row is told by a later minute, once; with nowhere to send it, the tries end too", async () => {
    const w = await world({ webhook: false });
    vi.stubGlobal("fetch", w.out.f);
    failing(w, ["nightly"], NOW);
    for (let i = 0; i <= 125; i++) await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
    expect(w.out.slack().map((s) => JSON.parse(s.body).text)).toEqual([expect.stringMatching(/^\*Job failed: nightly\* in Acme shop\. Failing since 2026-12-05 12:30 UTC\. No earlier message about it arrived\./)]);
    const v = await world({ slack: false, webhook: false });
    v.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
    failing(v, ["nightly"], NOW);
    for (let i = 0; i <= 125; i++) await cron(v.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
    expect(v.rows("SELECT via, tries FROM platform_alerts")).toEqual([{ via: 0, tries: 3 }]);
  });

  it("an app with 100 jobs in trouble does not hold up another app's", async () => {
    const w = await world({ webhook: false });
    w.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
    vi.stubGlobal("fetch", w.out.f);
    const other = await createApp(w.env, w.cookie, "Noisy");
    failing(w, Array.from({ length: 100 }, (_, i) => `a${i}`), NOW, other.token);
    failing(w, ["zz-nightly"], new Date(NOW.getTime() + 1000));
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 2 * MIN));
    expect(w.out.slack().map((s) => JSON.parse(s.body).text.split("*")[1])).toEqual(["Job failed: zz-nightly"]);
  });

  it("made-up job names do not silence a job the app has had for a day", async () => {
    const w = await world({ webhook: false });
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    await w.ingest(checkins("nightly", "ok", new Date(NOW.getTime() - 3 * DAY)), new Date(NOW.getTime() - 3 * DAY));
    for (let i = 0; i < 30; i++) await w.ingest(checkins(`fake-${i}`, "error", NOW), NOW);
    expect(w.out.slack()).toHaveLength(ALERTS_HOURLY);
    expect(String(w.rows("SELECT last_error FROM integrations")[0]!.last_error)).toMatch(/^held back: an app's new job alerts are 20 an hour at most/);
    await w.ingest(checkins("nightly", "error", at(5)), at(5));
    expect(JSON.parse(w.out.slack().at(-1)!.body).text).toContain("*Job failed: nightly*");
  });

  it("nor do made-up jobs that were made up days before: a job's failure and its recovery always go", async () => {
    expect(JOBS_MAX).toBe(MONITORS_MAX);
    const w = await world({ webhook: false });
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    failing(w, Array.from({ length: 60 }, (_, i) => `fake-${i}`), new Date(NOW.getTime() - DAY));
    w.sql.db.prepare("UPDATE monitors SET state = 'ok'").run();
    await w.ingest(checkins("nightly", "ok", new Date(NOW.getTime() - 3 * DAY)), new Date(NOW.getTime() - 3 * DAY));
    for (let i = 0; i < 60; i++) await w.ingest(checkins(`fake-${i}`, "error", NOW), NOW);
    await w.ingest(checkins("nightly", "error", at(5)), at(5));
    expect(JSON.parse(w.out.slack().at(-1)!.body).text).toContain("*Job failed: nightly*");
    await w.ingest(checkins("nightly", "ok", at(6)), at(6));
    expect(JSON.parse(w.out.slack().at(-1)!.body).text).toContain("*Job recovered: nightly*");
    // the same job once more is a repeat, and those have the 20
    const n = w.out.slack().length;
    await w.ingest(checkins("nightly", "error", at(7)), at(7));
    expect(w.out.slack()).toHaveLength(n);
  });

  it("many jobs that fail and recover: each recovery is told too, and an app's destination gets five requests at a time", async () => {
    const w = await world({ webhook: false });
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    const slugs = Array.from({ length: 30 }, (_, i) => `job-${i}`);
    failing(w, slugs, new Date(NOW.getTime() - DAY));
    w.sql.db.prepare("UPDATE monitors SET state = 'ok'").run();
    let busy = 0;
    let most = 0;
    const slow = (async (...a: Parameters<typeof fetch>) => {
      most = Math.max(most, ++busy);
      await new Promise((r) => setTimeout(r, 1));
      busy--;
      return w.out.f(...a);
    }) as typeof fetch;
    const change = (c: "failed" | "recovered", m: number) => slugs.map((slug) => ({ token: w.app.token, slug, kind: "cron" as const, change: c, was: c === "failed" ? ("ok" as const) : ("failing" as const), at: at(m).toISOString(), detail: "The job said so." }));
    await monitorAlerts(w.env, change("failed", 0), at(0), slow);
    await monitorAlerts(w.env, change("recovered", 8), at(8), slow);
    const told = w.out.slack().map((s) => JSON.parse(s.body).text.split(":")[0]);
    expect(told.filter((t) => t === "*Job failed")).toHaveLength(30);
    expect(told.filter((t) => t === "*Job recovered")).toHaveLength(30);
    expect(most).toBe(5);
  });

  it("a job that fails again after a problem the minute's run found is told of again", async () => {
    const w = await world({ webhook: false });
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    failing(w, ["nightly"], at(-2));
    vi.stubGlobal("fetch", w.out.f);
    await cron(w.env, MONITOR_CRON, NOW);
    // it recovered and nobody was told, then failed again
    w.sql.db.prepare("UPDATE monitors SET since = ?").run(at(30).toISOString());
    await monitorAlerts(w.env, [{ token: w.app.token, slug: "nightly", kind: "cron", change: "failed", was: "ok", at: at(30).toISOString(), detail: "The job reported an error." }], at(30), w.out.f);
    expect(w.out.slack()).toHaveLength(2);
  });

  it("failed, recovered and failed in one request: a last message that nobody took is sent again, and nothing follows one that nobody took", async () => {
    for (const refused of [1, 3]) {
      const w = await world({ webhook: false });
      w.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
      let n = 0;
      const glob = recorder(() => (++n === refused ? 503 : 200));
      vi.stubGlobal("fetch", glob.f);
      const at = (m: number) => new Date(NOW.getTime() + m * MIN);
      await w.ingest(checkins("nightly", "ok", NOW), NOW, glob.f);
      const c = (status: string, s: number) => ({ ...checkins("nightly", status, at(1)).checkins[0]!, ts: at(1).getTime() - 9000 + s });
      await w.ingest({ ...checkins("nightly", "ok", NOW), checkins: [c("error", 0), c("ok", 1000), c("error", 2000)] }, at(1), glob.f);
      const first = ["Job failed: nightly", "Job recovered: nightly", "Job failed: nightly"].slice(0, refused);
      const titles = () => glob.slack().map((s) => JSON.parse(s.body).text.split("*")[1]);
      expect(titles()).toEqual(first);
      for (let i = 2; i <= 70; i++) await cron(w.env, MONITOR_CRON, at(i));
      expect(titles()).toEqual([...first, "Job failed: nightly"]);
    }
  });

  it("a problem found by the minute's run while its own alert was on the way is told once", async () => {
    const w = await world({ webhook: false });
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    failing(w, ["nightly"], at(-2));
    vi.stubGlobal("fetch", w.out.f);
    await cron(w.env, MONITOR_CRON, NOW);
    await monitorAlerts(w.env, [{ token: w.app.token, slug: "nightly", kind: "cron", change: "failed", was: "ok", at: at(-2).toISOString(), detail: "The job reported an error." }], NOW, w.out.f);
    expect(w.out.slack()).toHaveLength(1);
  });

  it("an app no account has takes none of the second tries", async () => {
    const w = await world({ webhook: false });
    vi.stubGlobal("fetch", w.out.f);
    for (let k = 0; k < 6; k++) {
      const token = `gc_${"abcdef"[k]!.repeat(22)}`;
      w.sql.db.prepare("INSERT INTO projects (token, secret_hash, name, created) VALUES (?, ?, 'x', ?)").run(token, `s${k}`.repeat(16), NOW.toISOString());
      failing(w, Array.from({ length: 100 }, (_, i) => `a${i}`), NOW, token);
    }
    failing(w, ["zz-nightly"], new Date(NOW.getTime() + 1000));
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 2 * MIN));
    expect(w.out.slack().map((s) => JSON.parse(s.body).text.split("*")[1])).toEqual(["Job failed: zz-nightly"]);
    expect(w.rows("SELECT COUNT(*) AS n FROM platform_alerts")).toEqual([{ n: 1 }]);
  });

  it("a problem that is over by the time of its second try is not told, and a run that never ended is not called failed", async () => {
    const w = await world({ webhook: false });
    w.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
    let status = 503;
    const glob = recorder(() => status);
    vi.stubGlobal("fetch", glob.f);
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    await w.ingest(checkins("nightly", "ok", NOW), NOW, glob.f);
    const start = { ...checkins("nightly", "in_progress", at(1)) };
    (start.checkins[0]!.config as Record<string, unknown>).maxRuntimeMin = 2;
    await w.ingest(start, at(1), glob.f);
    for (let i = 2; i <= 4 && !glob.slack().length; i++) await cron(w.env, MONITOR_CRON, at(i));
    expect(JSON.parse(glob.slack()[0]!.body).text).toContain("*Job timed out: nightly*");
    status = 200;
    await cron(w.env, MONITOR_CRON, at(6));
    expect(JSON.parse(glob.slack().at(-1)!.body).text).toContain("*Job timed out: nightly* in Acme shop. Failing since");
    // the next failure reaches nobody, and the job recovers before the second try
    await w.ingest(checkins("nightly", "ok", at(7)), at(7), glob.f);
    status = 503;
    await w.ingest(checkins("nightly", "error", at(8)), at(8), glob.f);
    await w.ingest(checkins("nightly", "ok", at(9)), at(9), glob.f);
    status = 200;
    const told = glob.slack().length;
    for (let i = 9; i <= 80; i++) await cron(w.env, MONITOR_CRON, at(i));
    expect(glob.slack()).toHaveLength(told);
  });

  it("a destination that never answers is tried three more times in an hour, then not again", async () => {
    const w = await world({ webhook: false });
    w.sql.db.prepare("UPDATE accounts SET report_alerts = 0").run();
    const glob = recorder(() => 503);
    vi.stubGlobal("fetch", glob.f);
    await w.ingest(checkins("nightly", "ok", NOW), NOW, glob.f);
    await w.ingest(checkins("nightly", "error", new Date(NOW.getTime() + MIN)), new Date(NOW.getTime() + MIN), glob.f);
    const at: number[] = [];
    for (let i = 2; i <= 180; i++) {
      const before = glob.slack().length;
      await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
      if (glob.slack().length > before) at.push(i);
    }
    expect(at).toEqual([2, 11, 61]);
  });

  it("a job that keeps failing and recovering says so in its fifth message of an hour, then waits for the next hour", async () => {
    const w = await world({ webhook: false });
    const at = (m: number) => new Date(NOW.getTime() + m * MIN);
    await w.ingest(checkins("nightly", "ok", NOW));
    for (let i = 1; i <= 12; i++) await w.ingest(checkins("nightly", i % 2 ? "error" : "ok", at(i)), at(i));
    const texts = w.out.slack().map((s) => JSON.parse(s.body).text as string);
    expect(texts.map((t) => t.split("*")[1])).toEqual(["Job failed: nightly", "Job recovered: nightly", "Job failed: nightly", "Job recovered: nightly", "Job failed: nightly"]);
    expect(texts[4]).toContain("It keeps going back and forth: no more messages about it until 13:00 UTC. The dashboard shows how it is now.");
    // still failing when the hour is over: told again
    await w.ingest(checkins("nightly", "error", at(13)), at(13));
    vi.stubGlobal("fetch", w.out.f);
    for (let i = 14; i <= 80; i++) await cron(w.env, MONITOR_CRON, at(i));
    expect(w.out.slack()).toHaveLength(6);
    expect(JSON.parse(w.out.slack().at(-1)!.body).text).toContain("*Job failed: nightly*");
  });

  it("an uptime check removed while down and added again alerts when it goes down again (monitors.ts reports each change once)", async () => {
    const w = await world();
    const check = { url: "https://shop.example.com/health", intervalMin: 1 };
    const up = await upsertUptime(w.env.DB!, w.app.token, check, ["shop.example.com"], NOW);
    if (!up.ok) throw new Error(up.reason);
    const glob = recorder((u) => (u.startsWith("https://shop.example.com/") ? 503 : 200));
    vi.stubGlobal("fetch", glob.f);
    for (let i = 1; i <= 3; i++) await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
    expect(glob.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.down"]);
    // the owner removes the check while it is down and adds it again: monitors.ts starts it afresh
    expect(await deleteMonitor(w.env.DB!, w.app.token, up.slug)).toBe(true);
    const again = await upsertUptime(w.env.DB!, w.app.token, check, ["shop.example.com"], new Date(NOW.getTime() + 4 * MIN));
    expect(again.ok && again.slug).toBe(up.slug);
    for (let i = 5; i <= 7; i++) await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
    expect(w.rows("SELECT state FROM monitors WHERE slug = ?", up.slug)).toEqual([{ state: "down" }]);
    expect(glob.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.down", "uptime.down"]);
    // and its recovery goes where that alert went
    const ok = recorder();
    vi.stubGlobal("fetch", ok.f);
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 8 * MIN));
    expect(ok.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.up"]);
  });

  it("a monthly job that fails for longer than its alert's row is kept: its recovery is still told, once", async () => {
    const JAN = new Date("2027-01-01T00:00:30Z");
    setNow(JAN);
    const w = await world();
    const glob = recorder();
    vi.stubGlobal("fetch", glob.f);
    const monthly = (status: string, at: Date) => ({
      schema: INGEST_SCHEMA,
      source: "node",
      service: "api",
      checkins: [{ slug: "invoices", status, ts: at.getTime() - 1000, config: { schedule: { type: "crontab", value: "0 0 1 * *" }, marginMin: 5 } }],
    });
    expect((await w.ingest(monthly("error", JAN), JAN)).status).toBe(202);
    expect(w.out.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["job.failed"]);
    expect(w.rows("SELECT rule, subject, state FROM platform_alerts")).toEqual([{ rule: "job", subject: "invoices", state: "failing" }]);
    // the last daily run before its next run (30 days and 3 hours on): the row is past the 30 days alertRetention keeps
    await cron(w.env, DAILY, new Date("2027-01-31T03:17:00Z"));
    expect(w.rows("SELECT rule FROM platform_alerts")).toEqual([]);
    // its next run is fine: the recovery goes to Slack and the webhook (where the failure went is no longer known), not by email
    const FEB = new Date("2027-02-01T00:00:30Z");
    expect((await w.ingest(monthly("ok", FEB), FEB)).status).toBe(202);
    expect(w.rows("SELECT state FROM monitors WHERE slug = 'invoices'")).toEqual([{ state: "ok" }]);
    expect(w.out.hooks().map((s) => JSON.parse(s.body))).toEqual([
      expect.objectContaining({ rule: "job.failed" }),
      expect.objectContaining({ rule: "job.recovered", title: "Job recovered: invoices", link: `https://genclass.dev/account/apps/${w.app.id}#monitors/invoices` }),
    ]);
    expect(w.out.slack().map((s) => JSON.parse(s.body).text)).toEqual([expect.stringMatching(/^\*Job failed: invoices\*/), expect.stringMatching(/^\*Job recovered: invoices\*/)]);
    expect(w.box.sent.map((m) => m.subject)).toEqual(["[P0] Acme shop: Job failed"]);
    expect(w.rows("SELECT rule, subject, state, sent FROM platform_alerts")).toEqual([{ rule: "job", subject: "invoices", state: "ok", sent: FEB.toISOString() }]);
    // a second recovery for the same job (as if monitors.ts reported it twice) is not told again
    const again = new Date(FEB.getTime() + MIN);
    await expect(monitorAlerts(w.env, [{ token: w.app.token, slug: "invoices", kind: "cron", change: "recovered", was: "failing", at: again.toISOString(), detail: "The job finished without an error." }], again, w.out.f)).resolves.toMatchObject({ alerts: 0, forwarded: 0 });
    expect(w.out.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["job.failed", "job.recovered"]);
    // and its next failure is told again
    const MAR = new Date("2027-03-01T00:00:30Z");
    await w.ingest(monthly("error", MAR), MAR);
    expect(w.out.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["job.failed", "job.recovered", "job.failed"]);
  });

  it("an uptime check down for longer than its alert's row is kept: its up is still told, once", async () => {
    const w = await world();
    const up = await upsertUptime(w.env.DB!, w.app.token, { url: "https://shop.example.com/health", intervalMin: 1 }, ["shop.example.com"], NOW);
    if (!up.ok) throw new Error(up.reason);
    let status = 503;
    const glob = recorder((u) => (u.startsWith("https://shop.example.com/") ? status : 200));
    vi.stubGlobal("fetch", glob.f);
    for (let i = 1; i <= 3; i++) await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + i * MIN));
    expect(glob.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.down"]);
    // still down 31 days later, when the daily run deletes the alert's row
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 31 * DAY));
    await cron(w.env, DAILY, new Date(NOW.getTime() + 31 * DAY + MIN));
    expect(w.rows("SELECT rule FROM platform_alerts")).toEqual([]);
    expect(w.rows("SELECT state FROM monitors WHERE slug = ?", up.slug)).toEqual([{ state: "down" }]);
    status = 200;
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 31 * DAY + 3 * MIN));
    expect(w.rows("SELECT state FROM monitors WHERE slug = ?", up.slug)).toEqual([{ state: "ok" }]);
    expect(glob.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.down", "uptime.up"]);
    expect(w.box.sent.map((m) => m.subject)).toEqual([`[P0] Acme shop: Uptime check down: ${up.slug}`]);
    // it stays up, and an up reported again for it is not told twice
    await cron(w.env, MONITOR_CRON, new Date(NOW.getTime() + 31 * DAY + 4 * MIN));
    const again = new Date(NOW.getTime() + 31 * DAY + 5 * MIN);
    await monitorAlerts(w.env, [{ token: w.app.token, slug: up.slug, kind: "uptime", change: "up", was: "down", at: again.toISOString(), detail: "" }], again, glob.f);
    expect(glob.hooks().map((s) => JSON.parse(s.body).rule)).toEqual(["uptime.down", "uptime.up"]);
    expect(w.rows("SELECT state FROM platform_alerts")).toEqual([{ state: "ok" }]);
  });

  it("perf.regression from the daily cron: forwarded once per release, never emailed", async () => {
    const w = await world();
    const span = (ms: number, i: number, at: Date) => ({
      traceId: (i + 1).toString(16).padStart(32, "a"),
      spanId: (i + 1).toString(16).padStart(16, "b"),
      name: "GET /api/orders/:id",
      kind: "server",
      start: at.getTime() - 2000,
      ms,
      status: "ok",
      attrs: { method: "GET", route: "/api/orders/:id", status: 200 },
    });
    const spans = (release: string, ms: number, at: Date) => ({ schema: INGEST_SCHEMA, source: "node", service: "api", release, spans: Array.from({ length: REGRESSION_MIN_SAMPLES }, (_, i) => span(ms, i, at)) });
    const before = new Date(NOW.getTime() - 3 * DAY);
    const after = new Date(NOW.getTime() - DAY);
    expect((await w.ingest(spans("api@1", 100, before), before)).status).toBe(202);
    expect((await w.ingest(spans("api@2", 400, after), after)).status).toBe(202);
    const glob = recorder();
    vi.stubGlobal("fetch", glob.f);
    await cron(w.env, DAILY, NOW);
    expect(glob.hooks().map((s) => JSON.parse(s.body))).toEqual([
      expect.objectContaining({
        rule: "perf.regression",
        title: "Slower since release api@2",
        detail: expect.stringMatching(new RegExp(`^Measured check: GET /api/orders/:id on api went from \\d+ ms to \\d+ ms at the 75th percentile \\(\\+\\d+%\\) against release api@1, over ${REGRESSION_MIN_SAMPLES} samples\\.$`)),
        link: `https://genclass.dev/account/apps/${w.app.id}#perf`,
      }),
    ]);
    expect(w.box.sent).toEqual([]);
    await cron(w.env, DAILY, new Date(NOW.getTime() + DAY));
    expect(glob.hooks()).toHaveLength(1);
  });

  it("a cron never fails for the alerts: a missing table, a database that throws", async () => {
    const w = await world();
    await w.ingest(checkins("nightly-export", "ok", NOW));
    w.sql.db.exec("DROP TABLE platform_alerts");
    vi.stubGlobal("fetch", recorder().f);
    await cron(w.env, MONITOR_CRON, new Date("2026-12-06T03:30:00Z"));
    expect(w.rows("SELECT status FROM monitor_runs").map((r) => r.status)).toContain("missed");
    const broken = { prepare: () => { throw new Error("db"); }, batch: async () => { throw new Error("db"); } };
    const env = { ...w.env, DB: broken } as unknown as Env;
    await expect(dailyAlerts(env, NOW)).resolves.toEqual({ alerts: 0, forwarded: 0, emailed: 0 });
    await expect(monitorAlerts(env, [{ token: w.app.token, slug: "x", kind: "cron", change: "failed", at: NOW.toISOString(), detail: "" }], NOW)).resolves.toEqual({ alerts: 0, forwarded: 0, emailed: 0 });
    await expect(platformAlerts(env, null as never, NOW)).resolves.toEqual({ alerts: 0, forwarded: 0, emailed: 0 });
  });
});

// --------------------------------------------------------------------------------------------- delivery order, reads, the email's items

describe("alerts: a slow destination, the reads per call and the email's items (alerts.ts invariants)", () => {
  it("a destination that is slow to answer holds up neither the email nor where the alert went", async () => {
    const w = await world();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const asked: string[] = [];
    const slow: Fetch = async (url) => {
      asked.push(url);
      await gate;
      return new Response("ok");
    };
    // handle() runs the alerts inline without waitUntil: it answers once the destinations have
    const res = w.ingest(checkins("sync", "error", NOW), NOW, slow);
    try {
      // on the collector the alerts have 30 s after the answer; destinations get 8 s each, so the email cannot wait
      await vi.waitFor(() => {
        expect(asked.sort()).toEqual([HOOK, SLACK].sort());
        expect(w.box.sent.map((m) => m.subject)).toEqual(["[P0] Acme shop: Job failed"]);
        expect(w.rows("SELECT state, via FROM platform_alerts")).toEqual([{ state: "failing", via: 3 }]);
      }, { timeout: 2000, interval: 10 });
    } finally {
      release();
    }
    expect((await res).status).toBe(202);
    expect(w.rows("SELECT kind, last_sent FROM integrations ORDER BY kind")).toEqual([
      { kind: "slack", last_sent: NOW.toISOString() },
      { kind: "webhook", last_sent: NOW.toISOString() },
    ]);
  });

  it("an error with nothing to alert reads neither the account's email settings nor its plan", async () => {
    const reads = (w: Awaited<ReturnType<typeof world>>) => {
      const real = w.env.DB!;
      const seen: string[] = [];
      w.env.DB = { prepare: (s: string) => (seen.push(s), real.prepare(s)), batch: (s) => real.batch(s) };
      return seen;
    };
    const mailbox = (s: string) => s.includes("report_alerts = 1");
    const plan = (s: string) => s.includes("apps_kept FROM accounts");
    // with destinations: the app's destinations and the hourly counts, nothing of the account
    // issues first seen 3 hours ago (a spike needs history), and an error now that warms the owner's cache
    const old = new Date(NOW.getTime() - 3 * HOUR);
    const w = await world();
    await w.ingest(errors({ at: old }), old);
    await w.ingest(errors());
    const seen = reads(w);
    await w.ingest(errors(), new Date(NOW.getTime() + 30_000));
    expect(seen.some((s) => s.includes("FROM issue_counts c JOIN issues"))).toBe(true);
    expect(seen.filter(mailbox)).toEqual([]);
    expect(seen.filter(plan)).toEqual([]);
    // email only: the account's email settings decide whether the counts are worth a read; its plan is not read
    const v = await world({ slack: false, webhook: false });
    await v.ingest(errors({ at: old }), old);
    await v.ingest(errors());
    const seenV = reads(v);
    await v.ingest(errors(), new Date(NOW.getTime() + 30_000));
    expect(seenV.filter(mailbox)).toHaveLength(1);
    expect(seenV.filter(plan)).toEqual([]);
    expect(v.box.sent).toHaveLength(1);
    // and a spike still finds the plan and goes by email
    v.sql.db.prepare("UPDATE issue_counts SET events = 30").run();
    await v.ingest(errors(), new Date(NOW.getTime() + 40_000));
    expect(v.box.sent.map((m) => m.subject)).toContain("[P0] Acme shop: An error jumped");
  });

  it("every (app, rule) the email claims for the day is in that email, however many items one call has", async () => {
    const w = await world({ slack: false, webhook: false });
    const change = (n: number, o: Partial<IssueChange> = {}) => ({
      kind: "issue" as const,
      token: w.app.token,
      release: null,
      environment: null,
      change: { id: `issue${String(n).padStart(11, "0")}`, isNew: true, regressed: false, title: `Kind${n}Error`, culprit: "run (src/jobs.ts)", level: "error" as const, handled: false, events: 1, ...o },
    });
    const changes = [...Array.from({ length: 21 }, (_, n) => change(n)), change(99, { isNew: false, regressed: true, title: "ComebackError" })];
    const out = await platformAlerts(w.env, changes, NOW, recorder().f);
    expect(out).toMatchObject({ alerts: 22, emailed: 1 });
    const m = w.box.sent[0]!;
    const claimed = w.rows("SELECT rule FROM report_alerts WHERE project_id = ? ORDER BY rule", w.app.id).map((r) => r.rule);
    expect(claimed).toEqual(["platform:issue.new", "platform:issue.regressed"]);
    expect(m.text).toContain("Error came back: ComebackError in run (src/jobs.ts)");
    expect(m.text).toContain("New error: Kind0Error in run (src/jobs.ts)");
  });
});

// --------------------------------------------------------------------------------------------- retention

describe("platform_alerts retention (migration 0059)", () => {
  it("issue rows after 2 days, job and uptime rows after 30, any after 90, and the rows of apps that no longer exist", async () => {
    const w = await world();
    const put = (token: string, rule: string, subject: string, ago: number) =>
      w.sql.db.prepare("INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?, ?, ?, 'sent', ?, 0)").run(token, rule, subject, new Date(NOW.getTime() - ago).toISOString());
    put(w.app.token, "issue.new", "a", 3 * DAY);
    put(w.app.token, "issue.spike", "b", DAY);
    put(w.app.token, "job", "c", 31 * DAY);
    put(w.app.token, "uptime", "d", 29 * DAY);
    put(w.app.token, "perf.regression", "e", 91 * DAY);
    put(w.app.token, "perf.regression", "f", 89 * DAY);
    put("gone0000000000000000", "issue.new", "g", MIN);
    await alertRetention(w.env.DB!, NOW);
    expect(w.rows("SELECT subject FROM platform_alerts ORDER BY subject").map((r) => r.subject)).toEqual(["b", "d", "f"]);
    await forgetAlerts(w.env.DB!, w.app.token);
    expect(w.rows("SELECT COUNT(*) AS n FROM platform_alerts")).toEqual([{ n: 0 }]);
  });
});

// --------------------------------------------------------------------------------------------- pure parts

describe("the rules' pure parts", () => {
  it("isSpike: at least SPIKE_MIN, and at least SPIKE_FACTOR x (2 x usual + 1)", () => {
    expect(isSpike(SPIKE_MIN - 1, 0)).toBe(false);
    expect(isSpike(SPIKE_MIN, 0)).toBe(true);
    // usual 5 an hour: 4 x 11 = 44
    expect(isSpike(43, 5 * SPIKE_BASE_HOURS)).toBe(false);
    expect(isSpike(44, 5 * SPIKE_BASE_HOURS)).toBe(true);
    expect(isSpike(10, -50)).toBe(true);
  });

  it("wordOf, placeWords and nameOf: a name of a program, never a sentence or an address", () => {
    expect(["TypeError", "django.db.utils.OperationalError", "Net::ReadTimeout", "evil.com", "Your card was declined", "a/b", "Illuminate\\Database\\QueryException", "call_1_800_555_1234", "", null].map((v) => wordOf(v as string))).toEqual(["TypeError", "OperationalError", "ReadTimeout", "com", null, null, "QueryException", null, null, null]);
    expect(["totalOf (srv/app/src/orders.ts)", "(app.js)", "Cart.pay (src/cart.tsx)", "pay (evil.com/renew.ts)", "(evil.com/renew.ts)", "main (renew.rs)", "renew at (src/a.ts)", "<anonymous> (src/a.ts)", "(x/evil.com)", "(evil.com~/a/b.ts)", "run (node_modules/lodash.debounce/index.js)", "(src/app.module/cart.service.ts)", "main.(*Server).ServeHTTP (server.go)", "async load (app/(shop)/page.tsx)", "query (node_modules/@prisma/client/index.js)", "(src/example.com.ts)", "(203.0.113.7/pay.ts)", "(call-1-800-555-1234/a.ts)"].map(placeWords)).toEqual([
      "totalOf (srv/app/src/orders.ts)",
      "(app.js)",
      "pay (src/cart.tsx)",
      "pay (renew.ts)",
      "(renew.ts)",
      "main",
      null,
      "(src/a.ts)",
      null,
      "(a/b.ts)",
      "run (index.js)",
      "(cart.service.ts)",
      "ServeHTTP (server.go)",
      "load (app/(shop)/page.tsx)",
      "query (node_modules/@prisma/client/index.js)",
      null,
      null,
      null,
    ]);
    expect(["web@1.4.2", "1.4.2-beta.1", "0f3c2ab", "com.example.app@2.0.1+7", "production", "evil.com/renew", "renew at once", "evil.com", "x".repeat(80), null, "2.1.0.RELEASE", "release/1.2", "2026.12.29", "v1.2.3-rc.1", "203.0.113.7/pay", "1.2.3.4:80/pay", "example1.ga", "call+1-800-555-1234", "your-genclass-plan-ended-renew-now", "da39a3ee5e6b4b0d3255bfef95601890afd80709", "my-company-web-app@1.2.3"].map((v) => nameOf(v as string))).toEqual(["web@1.4.2", "1.4.2-beta.1", "0f3c2ab", "2.0.1+7", "production", null, null, null, null, null, "2.1.0.RELEASE", "release/1.2", "2026.12.29", "v1.2.3-rc.1", null, null, null, null, null, "da39a3ee5e6b4b0d3255bfef95601890afd80709", "my-company-web-app@1.2.3"]);
  });

  it("framePlaceOf: a frame's place only", () => {
    expect(framePlaceOf("totalOf (srv/app/src/orders.ts)")).toBe("totalOf (srv/app/src/orders.ts)");
    expect(framePlaceOf("(app.js)")).toBe("(app.js)");
    expect(framePlaceOf("handler")).toBeNull();
    expect(framePlaceOf("Cannot read properties of undefined (reading '*')")).toBeNull();
    expect(framePlaceOf("Timeout (db.query)")).toBeNull();
    // a message can look like a place: what has no source file's ending is taken for a message
    expect(framePlaceOf("Denied (@jo/private-notes)")).toBeNull();
    expect(framePlaceOf("Denied (jo/private-notes)")).toBeNull();
    expect(framePlaceOf("Object.next [as load] (src/a.ts)")).toBe("Object.next [as load] (src/a.ts)");
    expect(placeWords("new Cart (src/a.ts)")).toBe("Cart (src/a.ts)");
    expect(framePlaceOf("Unauthorized (jo@example.com)")).toBeNull();
    expect(framePlaceOf("x".repeat(400))).toBeNull();
    expect(framePlaceOf(null as never)).toBeNull();
  });

  it("issueAlert, monitorAlert and perfAlerts word what they measured; every rule has a view", () => {
    const c: IssueChange = { id: "abc", isNew: true, regressed: false, title: "TypeError", culprit: "x".repeat(10), level: "error", handled: true, events: 1 };
    expect(issueAlert("issue.new", "tok", c, { release: null, environment: null })).toEqual({ rule: "issue.new", token: "tok", subject: "abc", title: "New error: TypeError", detail: "First seen.", view: "pf-issues" });
    expect(monitorAlert({ token: "t", slug: "s", kind: "cron", change: "exploded" as never, was: "ok", at: "", detail: "" })).toBeNull();
    expect(monitorAlert({ token: "t", slug: "s", kind: "uptime", change: "down", was: "unknown", at: "", detail: "d" })).toMatchObject({ rule: "uptime.down", subject: "s", view: "monitors" });
    const reg = (o: Partial<PerfRegression>): PerfRegression => ({ kind: "check", scope: "vital", key: "/checkout\tLCP\tmobile", name: "LCP", route: "/checkout", device: "mobile", release: "web@3", previous: "web@2", before: 2100, after: 2900, changePct: 38.1, samples: 120, ...o }) as PerfRegression;
    const out = perfAlerts("tok", [reg({}), reg({ key: "k2" }), reg({ release: "web@4", scope: "vital", name: "CLS", before: 0.05, after: 0.21, changePct: 320 }), reg({ release: "web@5" })]);
    expect(out.map((a) => [a.subject, a.detail])).toEqual([
      ["web@3", "Measured check: LCP on /checkout (mobile) went from 2.1 s to 2.9 s at the 75th percentile (+38%) against release web@2, over 120 samples. 1 more on the dashboard."],
      ["web@4", "Measured check: CLS on /checkout (mobile) went from 0.05 to 0.21 at the 75th percentile (+320%) against release web@2, over 120 samples."],
    ]);
    expect(ALERT_RULES.filter((r) => EMAIL_RULES.has(r))).toEqual(["issue.new", "issue.regressed", "issue.spike", "job.failed", "job.missed", "job.timed-out", "uptime.down"]);
  });

  it("monitorAlert: a job's problem is told when it changes the job's state (monitors.ts's `was`), never for one more of the same", () => {
    const job = (change: string, was?: string) => monitorAlert({ token: "t", slug: "s", kind: "cron", change: change as never, ...(was ? { was: was as never } : {}), at: "", detail: "" });
    // one more failed or timed-out run of a failing job, one more missed run of a missed one: nothing
    expect(job("failed", "failing")).toBeNull();
    expect(job("timed-out", "failing")).toBeNull();
    expect(job("missed", "missed")).toBeNull();
    // a change of state: told, and marked so that its claim does not depend on what platform_alerts last recorded
    expect(job("failed", "ok")).toMatchObject({ rule: "job.failed", was: "ok" });
    expect(job("failed", "missed")).toMatchObject({ rule: "job.failed", was: "missed" });
    expect(job("timed-out", "unknown")).toMatchObject({ rule: "job.timed-out", was: "unknown" });
    expect(job("missed", "failing")).toMatchObject({ rule: "job.missed", was: "failing" });
    // a recovery, and a change without `was` (told once per change of the state last told)
    expect(job("recovered", "failing")).not.toHaveProperty("was");
    expect(job("failed")).toMatchObject({ rule: "job.failed" });
    expect(job("failed")).not.toHaveProperty("was");
  });

  it("an alert's link opens the dashboard view that has it, at the issue or monitor itself", () => {
    const o = "https://genclass.dev";
    expect(alertLink(o, "app1", { view: ALERT_VIEWS.issue, subject: "0123456789abcdef" })).toBe(`${o}/account/apps/app1#pf-issues/0123456789abcdef`);
    expect(alertLink(o, "app1", { view: ALERT_VIEWS.job, subject: "nightly-export" })).toBe(`${o}/account/apps/app1#monitors/nightly-export`);
    expect(alertLink(o, "app1", { view: ALERT_VIEWS.uptime, subject: "shop-example-com-health-1a2b3c4d" })).toBe(`${o}/account/apps/app1#monitors/shop-example-com-health-1a2b3c4d`);
    expect(alertLink(o, "app1", { view: ALERT_VIEWS.perf, subject: "web@3" })).toBe(`${o}/account/apps/app1#perf`);
    // every view is one the dashboard's router opens by its address (src/pages.ts VIEW; no menu names them yet), and the
    // two with a thing under them are the ones the platform client's router opens one thing of (src/platform/ui.ts)
    const router = /var VIEW = \{[\s\S]*?\};/.exec(readFileSync(new URL("../src/pages.ts", import.meta.url), "utf8"))![0];
    for (const v of new Set(Object.values(ALERT_VIEWS))) expect(router, v).toMatch(new RegExp(`[ {"]${v}"?: "`));
    const ui = readFileSync(new URL("../src/platform/ui.ts", import.meta.url), "utf8");
    expect(ui).toMatch(/var SUB: any = \{[^}]*"pf-issues": 1[^}]*\bmonitors: 1/);
  });
});
