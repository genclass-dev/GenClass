// The hourly run of GenClass reports (cron REPORT_CRON, src/index.ts): first the look at what apps reached
// (src/milestones.ts), then the reports that are due, then P0 alerts for apps whose critical problems no report has told
// their owner about yet, then the short emails about good news.
//
// Invariants:
// - A report is claimed before it is built: one statement moves the account's report_next to the next slot only if
//   it still holds the value this run read, so two runs that overlap never send the same report twice.
// - An account without a slot yet gets one (the next slot of its schedule) and nothing is sent that run: a deploy,
//   or a new account, never sends a report at once.
// - An hourly report with nothing critical or important, and nothing in its last hour, is not sent.
// - A report with nothing measured in it (no app has sent data: "add your first app", "finish setting up") is a setup
//   reminder: at most three in the eight days after the account's last setup step, then none until an app sends data
//   (src/report.ts setupOnly, setupReminderDue). Its slot still moves on, so the report starts by itself.
// - Only an address Google vouched for or whose mailbox confirmed it gets a report or an alert (src/report-confirm.ts).
//   An account nobody has asked yet (one from before migration 0045, or whose email could not be sent) is due like the
//   others and gets the one "confirm your address" email in place of its report, so those are spread by SWEEP_ACCOUNTS too
//   (a weekly or monthly one at 13:00 UTC of the first day, because its alerts wait for the answer). When that email
//   cannot be sent it is due again on a later day, CONFIRM_TRIES tries in all. Once asked it is not
//   due until it is confirmed: accounts made with strangers' addresses take no place in the queue. Before migration 0045
//   the queue is the one it was.
// - An alert goes out at most once a day per app and rule (report_alerts), only for P0 items, only to an account with
//   alerts on and reports not 'off', and never for an app that account's report covered in the same run (the report
//   holds the same items; it covers the first MAX_APPS apps, so an app past them can still have an alert then). Every email counts against the account's daily cap (src/report.ts claimSend).
// - Good news alone goes out last, at most once a day per account, only for firsts and round numbers, to an account with
//   alerts on that got no report and no alert in this run. Each is claimed before its email is sent and stays claimed
//   when the send fails or the day's cap is used up: late good news is not worth a second try. Nothing of an app that is
//   locked or whose plan has no visitor analytics is told. What a report showed is told: no email of its own follows.
// - The emails from Karan to new accounts (src/founder.ts) go last, to nobody this run already emailed. Those accounts
//   get no setup reminder.
// - The look at what apps reached also runs without the EMAIL binding, and its failure stops nothing.
// - Nothing here throws: each account runs in its own try/catch, and a failure leaves its slot moved on (the next
//   slot tries again) rather than retrying every hour.

import type { Env } from "./collector.js";
import { dayKey, PROJECT_COLUMNS, stats, type D1Like, type Project } from "./dashboard.js";
import { claimMoments, dueMoments, milestoneRetention, milestoneSweep, reportTold, type Moment } from "./milestones.js";
import { goodEmail, goodPicks, renderReport } from "./report-email.js";
import {
  ACCOUNT_REPORT_COLUMNS,
  ALERT_APPS,
  appItems,
  appReport,
  buildReport,
  emailLinks,
  everyOf,
  hourlyWorthSending,
  MAX_APPS,
  measuredApps,
  MODEL_EVERY_MS,
  nextSlot,
  originOf,
  REPORT_HOUR_UTC,
  sendReport,
  setupOnly,
  setupReminderDue,
  SWEEP_ACCOUNTS,
  type AccountRow,
  type Item,
} from "./report.js";
import { founderRetention, founderSweep, inFounderSeries } from "./founder.js";
import { accountProjectsAccess, hasAnalytics } from "./plans.js";
import { askConfirm, confirmedSql, confirmRetention, fillMailboxes, mailOf, notMigrated } from "./report-confirm.js";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const PARALLEL = 4;

async function rows<T>(db: D1Like, sql: string, ...params: unknown[]): Promise<T[]> {
  try {
    return ((await db.prepare(sql).bind(...params).all<T>()).results ?? []) as T[];
  } catch {
    return [];
  }
}

/** Rows of a query that reads migration 0045's columns, or of the one it was before when they are not there yet. */
async function rowsSince45<T>(db: D1Like, sql: (rule: (now: string, before?: string) => string) => string, ...params: unknown[]): Promise<T[]> {
  try {
    return ((await db.prepare(sql((x) => x)).bind(...params).all<T>()).results ?? []) as T[];
  } catch (e) {
    return notMigrated(e) ? rows<T>(db, sql((_x, before = "1 = 1") => before), ...params) : [];
  }
}
/**
 * An account whose address nobody has been asked about yet (from before migration 0045, or its email could not be sent),
 * and that had no try today: tries hours apart would all fall in one outage of the email service.
 */
const unasked = (now: Date): string =>
  `(email_verified <> 1 AND report_asked IS NULL AND report_stopped IS NULL AND NOT EXISTS (SELECT 1 FROM report_confirm_sends c WHERE c.key = 'a:' || accounts.id AND c.day = '${dayKey(now)}' AND c.n > 0))`;
/** Accounts the hourly run looks at: an address it may write to, or one it has not asked yet. */
const dueSql = (now: Date): string => `(${confirmedSql()} OR ${unasked(now)})`;

/** Runs `fn` over `xs`, `k` at a time, never throwing. */
async function inGroups<T>(xs: T[], k: number, fn: (x: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < xs.length; i += k) await Promise.allSettled(xs.slice(i, i + k).map((x) => fn(x).catch(() => undefined)));
}

/** Gives every account that has an email and no slot yet the next slot of its schedule. */
async function giveSlots(db: D1Like, now: Date): Promise<void> {
  const todo = await rowsSince45<{ id: string; report_every: string | null }>(db, (rule) => `SELECT id, report_every FROM accounts WHERE report_next IS NULL AND email IS NOT NULL AND COALESCE(report_every, 'daily') <> 'off' AND ${rule(dueSql(now))} LIMIT 500`);
  if (!todo.length) return;
  await db.batch(todo.map((a) => db.prepare("UPDATE accounts SET report_next = ? WHERE id = ? AND report_next IS NULL").bind(nextSlot(now, everyOf(a.report_every)), a.id))).catch(() => undefined);
}

/** Moves the account's slot on if it still holds `was`; false when another run took it first. */
async function claim(db: D1Like, a: AccountRow, now: Date): Promise<boolean> {
  try {
    const r = await db.prepare("UPDATE accounts SET report_next = ? WHERE id = ? AND report_next = ? RETURNING id").bind(nextSlot(now, everyOf(a.report_every)), a.id, a.report_next).first<{ id: string }>();
    return !!r;
  } catch {
    return false;
  }
}

/**
 * One account's scheduled report: built, rendered and sent. Whether a report went out. An account whose address nobody
 * confirmed gets the question instead, once (or a few tries, when it cannot be sent); one whose mailbox said "This wasn't me" to another account leaves the queue.
 */
export async function runReport(env: Env, a: AccountRow, now: Date, f: Fetch): Promise<boolean> {
  const db = env.DB!;
  const mail = await mailOf(db, a.id, a.email);
  if (mail.state === "unconfirmed") await askConfirm(env, a, now, "slot");
  if (mail.state === "blocked") await db.prepare("UPDATE accounts SET report_stopped = COALESCE(report_stopped, ?) WHERE id = ?").bind(now.toISOString(), a.id).run().catch(() => undefined);
  if (mail.state !== "ok") return false;
  const every = everyOf(a.report_every);
  const model = every !== "hourly" || !a.report_model || now.getTime() - Date.parse(a.report_model) >= MODEL_EVERY_MS;
  const built = await buildReport(env, a, { kind: "report", now, model, fetch: f });
  if (!built) return false;
  const r = built.report;
  if (every === "hourly" && !hourlyWorthSending(r)) return false;
  // an account Karan writes to hears about its setup from him (src/founder.ts), not from a reminder too: nor from one
  // that is a report only because signing up was itself a new browser sign-in. A new terminal, passkey or password is told
  if (inFounderSeries(env, a.created) && !measuredApps(r).length && r.items.every((i) => i.section === "setup" || i.rule === "account:web")) return false;
  if (setupOnly(r) && !setupReminderDue(r, a, now)) return false;
  if (r.summary) await db.prepare("UPDATE accounts SET report_model = ? WHERE id = ?").bind(now.toISOString(), a.id).run().catch(() => undefined);
  const sent = await sendReport(env, r, renderReport(r), now);
  // a report covers the P0 items it lists: no alert for them for a day
  if (sent) await markAlerted(db, r.items.filter((i) => i.p === 0 && i.appId), now);
  // and no email of its own for the good news it shows; what it had no room for is still to be told
  if (sent) await reportTold(db, goodPicks(r).map((x) => ({ projectId: x.app.id, rules: x.item.rules ?? [] })), now);
  return sent;
}

async function markAlerted(db: D1Like, items: Item[], now: Date): Promise<void> {
  if (!items.length) return;
  await db
    .batch(items.map((i) => db.prepare("INSERT INTO report_alerts (project_id, rule, sent) VALUES (?, ?, ?) ON CONFLICT (project_id, rule) DO UPDATE SET sent = excluded.sent").bind(i.appId, i.rule, now.toISOString())))
    .catch(() => undefined);
}

/**
 * The P0 items of the apps that sent something in the last 30 hours, per account, that no email told their owner
 * about in the last day. Reads the 24-hour stats of at most ALERT_APPS apps (the most recent first). Only accounts
 * with alerts on and reports not 'off'; never an app that the report of its account covered this run (`skip`: the
 * accounts whose report went out, each covering its first MAX_APPS apps).
 */
export async function dueAlerts(env: Env, now: Date, skip: Set<string>): Promise<Map<string, Item[]>> {
  const db = env.DB!;
  const origin = originOf(env);
  const since = new Date(now.getTime() - 30 * 3_600_000).toISOString();
  const apps = await rowsSince45<Project>(
    db,
    (rule) => `SELECT ${PROJECT_COLUMNS.split(", ").map((c) => `p.${c}`).join(", ")} FROM projects p JOIN accounts a ON a.id = p.account_id WHERE p.last_event >= ? AND a.email IS NOT NULL AND a.report_alerts = 1 AND COALESCE(a.report_every, 'daily') <> 'off' AND ${rule(confirmedSql("a."))} ORDER BY p.last_event DESC LIMIT ${ALERT_APPS}`,
    since,
  );
  const out = new Map<string, Item[]>();
  const access = new Map<string, Awaited<ReturnType<typeof accountProjectsAccess>>>();
  for (const p of apps) {
    if (!p.account_id || !p.id) continue;
    try {
      if (!access.has(p.account_id)) access.set(p.account_id, await accountProjectsAccess(db, p.account_id, env, now));
      const i = access.get(p.account_id)!.findIndex((x) => x.row.id === p.id);
      if (i < 0 || (i < MAX_APPS && skip.has(p.account_id))) continue;
      const acc = access.get(p.account_id)![i]!.access;
      const s = await stats(db, p, "24h", now);
      const app = appReport(p, acc, s, origin, "daily");
      // an app without what Pro had (app.pro: every plan since plans.json version 10 but a locked app) is alerted to the
      // silent and spike rules only, never a problem's kind and pages
      const p0 = appItems(app, s, null, origin, now).filter((i) => i.p === 0 && (app.pro || i.rule === "silent" || i.rule === "spike"));
      if (!p0.length) continue;
      const sent = await rows<{ rule: string; sent: string }>(db, "SELECT rule, sent FROM report_alerts WHERE project_id = ?", p.id);
      const recent = new Set(sent.filter((x) => now.getTime() - Date.parse(x.sent) < 86_400_000).map((x) => x.rule));
      const fresh = p0.filter((i) => !recent.has(i.rule));
      if (fresh.length) out.set(p.account_id, [...(out.get(p.account_id) ?? []), ...fresh]);
    } catch {
      /* one app's failure skips that app */
    }
  }
  return out;
}

/** One account's alert: a report of kind "alert" whose items are the fresh P0 items only. */
async function runAlert(env: Env, accountId: string, fresh: Item[], now: Date, f: Fetch): Promise<boolean> {
  const db = env.DB!;
  const a = await db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).bind(accountId).first<AccountRow>();
  if (!a) return false;
  const built = await buildReport(env, a, { kind: "alert", now, model: false, fetch: f, must: new Set(fresh.map((i) => i.appId)) });
  if (!built) return false;
  const want = new Set(fresh.map((i) => `${i.appId}\t${i.rule}`));
  const r = { ...built.report, items: built.report.items.filter((i) => want.has(`${i.appId}\t${i.rule}`)) };
  if (!r.items.length) return false;
  const sent = await sendReport(env, r, renderReport(r), now);
  if (sent) await markAlerted(db, r.items, now);
  return sent;
}

/** One account's email about good news alone: what its apps reached, claimed, then sent. Whether an email went out. */
async function runGood(env: Env, accountId: string, due: Moment[], now: Date): Promise<boolean> {
  const db = env.DB!;
  const shown = new Set((await accountProjectsAccess(db, accountId, env, now)).filter((x) => !x.access.locked && hasAnalytics(x.access)).map((x) => x.row.id));
  const list = due.filter((m) => shown.has(m.projectId));
  if (!list.length) return false;
  const a = await db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).bind(accountId).first<AccountRow>();
  if (!a?.email || (await mailOf(db, a.id, a.email)).state !== "ok") return false;
  const mine = await claimMoments(db, accountId, list, now);
  if (!mine.length) return false;
  const to = { account: { id: a.id, email: a.email, verified: !!a.email_verified }, links: await emailLinks(env, a.id, originOf(env)) };
  return sendReport(env, { kind: "good", ...to }, goodEmail({ ...to, generated: now.toISOString() }, mine), now);
}

/**
 * The hourly run. Returns what it sent, for the tests and the log (`good`, the emails about good news alone, only when
 * there was one; `founder`, the emails from Karan, the same). Without the database or the EMAIL binding it sends nothing.
 */
export async function reportSweep(env: Env, now: Date, f: Fetch = fetch): Promise<{ reports: number; alerts: number; good?: number; founder?: number }> {
  const db = env.DB;
  const done: { reports: number; alerts: number; good?: number; founder?: number } = { reports: 0, alerts: 0 };
  // before the reports, so that a first reached this hour is in them
  if (db) await milestoneSweep(db, now).catch(() => undefined);
  if (!db || !env.EMAIL) return done;
  await giveSlots(db, now);
  await fillMailboxes(db);
  // a weekly or monthly account is asked on the first day, not at its slot weeks away: its alerts wait for the answer
  const early = now.getUTCHours() >= REPORT_HOUR_UTC ? `OR (report_every IN ('weekly', 'monthly') AND ${unasked(now)})` : "";
  const due = await rowsSince45<AccountRow>(
    db,
    (rule) => `SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE email IS NOT NULL AND COALESCE(report_every, 'daily') <> 'off' AND report_next IS NOT NULL AND (report_next <= ? ${rule(early, "")}) AND ${rule(dueSql(now))} ORDER BY report_next LIMIT ${SWEEP_ACCOUNTS}`,
    now.toISOString(),
  );
  const reported = new Set<string>();
  /** The accounts that got an email in this run. */
  const mailed = new Set<string>();
  await inGroups(due, PARALLEL, async (a) => {
    if (!(await claim(db, a, now))) return;
    reported.add(a.id);
    if (!(await runReport(env, a, now, f))) return;
    done.reports++;
    mailed.add(a.id);
  });
  const alerts = await dueAlerts(env, now, reported);
  await inGroups([...alerts.entries()], PARALLEL, async ([id, items]) => {
    if (!(await runAlert(env, id, items, now, f))) return;
    done.alerts++;
    mailed.add(id);
  });
  let good = 0;
  await inGroups([...(await dueMoments(db, now, mailed)).entries()], PARALLEL, async ([id, list]) => {
    if (!(await runGood(env, id, list, now))) return;
    good++;
    mailed.add(id);
  });
  if (good) done.good = good;
  const founder = await founderSweep(env, now, mailed);
  if (founder) done.founder = founder;
  if (done.reports || done.alerts || good) console.log(`report: ${done.reports} reports, ${done.alerts} alerts and ${good} good-news emails sent`);
  return done;
}

/** The daily sweep: send counts older than 3 days and alert marks older than 7 go, and old counts of confirmation emails. */
export async function reportRetention(db: D1Like, now: Date): Promise<void> {
  await confirmRetention(db, now);
  await db.batch([
    db.prepare("DELETE FROM report_sends WHERE day < ?").bind(new Date(now.getTime() - 3 * 86_400_000).toISOString().slice(0, 10)),
    db.prepare("DELETE FROM report_alerts WHERE sent < ?").bind(new Date(now.getTime() - 7 * 86_400_000).toISOString()),
  ]);
  await milestoneRetention(db);
  await founderRetention(db);
}
