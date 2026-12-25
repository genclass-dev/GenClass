// The emails a new account gets from Karan, a founder, at karan@genclass.dev (owner request, 2026-12-25): a welcome,
// then what fits how far the person got with GenClass. The texts are in src/founder-email.ts, the page that stops them
// in src/founder-routes.ts. Sent by the hourly run, after the reports (src/report-sweep.ts).
//
//   welcome  within the day of signing up
//   stuck    2 days later, when no page has reported: no app yet, an app, or an app init has put GenClass in
//   live     3 days after the first page reported: what GenClass saw that week, and one thing they have not used yet
//   story    a week after that: how GenClass learned what a bug is
//
// Invariants:
// - Off unless FOUNDER_EMAILS_FROM holds a date, and only for accounts made at or after it: nobody who signed up before
//   the emails existed is welcomed, and a self-hosted collector sends none.
// - Only to an address mailOf() says may be written to, asked again right before each send; never to an account that
//   turned its emails off, a mailbox on genclass.dev/unsubscribe, or a mailbox another account was welcomed at.
// - A reply ends them: from then on it is two people talking. So does "stop". Reports have their own switch.
// - Each step at most once per account (claimed in founder_emails before it is sent, and kept when the send fails), at
//   least GAP_MS apart, during Toronto's working day, none in a run that already emailed the account, and none
//   END_MS after sign-up. So at most four in all.
// - An account in the series gets no setup reminder from report@ (src/report-sweep.ts): the same thing would be said
//   twice, and mail nobody opens is what sends the rest to spam (2026-12-11).
// - Mail to karan@ goes to his inbox before anything else happens to it, and nothing that fails here can stop that. Of a
//   reply only the time is kept, never its text or address.
// - Nothing in the sweep throws; no address, name or text is logged.

import type { Env } from "./collector.js";
import { PROJECT_COLUMNS, stats, type D1Like, type Project } from "./dashboard.js";
import { founderEmail, PROBLEMS, type Step, type Told } from "./founder-email.js";
import { accountProjectsAccess, hasProblems } from "./plans.js";
import { confirmedSql, mailboxHash, mailOf } from "./report-confirm.js";
import { signLink } from "./report-links.js";
import { appItems, appReport, byPriority, claimSend, originOf } from "./report.js";

export const FOUNDER = { email: "karan@genclass.dev", name: "Karan from GenClass" };
const HOUR = 3_600_000, DAY = 24 * HOUR;
/** A welcome in the same minute as the sign-up is a machine's. */
export const WELCOME_AFTER_MS = 20 * 60_000;
/** An address that was confirmed late is still welcomed; past this it is no welcome. */
export const WELCOME_WITHIN_MS = 8 * DAY;
export const GAP_MS = 2 * DAY;
export const LIVE_AFTER_MS = 3 * DAY;
export const STORY_AFTER_MS = 7 * DAY;
export const END_MS = 45 * DAY;
/** UTC hours in which one may go out: 9 am to 5 pm in Toronto in winter. */
export const HOURS = [14, 22] as const;
/** Emails in one run, and accounts it looks at. */
const PER_RUN = 20, LOOK_AT = 200;

type FounderEnv = Pick<Env, "FOUNDER_EMAILS_FROM">;

/** Since when new accounts get these emails (ms), or null when they are off. */
export function founderFrom(env: FounderEnv): number | null {
  const t = Date.parse((env.FOUNDER_EMAILS_FROM ?? "").trim());
  return Number.isFinite(t) ? t : null;
}
/** Whether an account is one of those Karan writes to, so report@ sends it no setup reminder. */
export function inFounderSeries(env: FounderEnv, created: string | null | undefined): boolean {
  const from = founderFrom(env);
  return from !== null && Date.parse(created ?? "") >= from;
}

export interface Facts {
  created: string;
  /** When the app's first page reported and when its last did, or null. */
  firstEvent: string | null;
  lastEvent: string | null;
}

/** Which email is due now, from what the account did and what it was sent (kind to ISO time), or null. Pure. */
export function nextStep(f: Facts, had: Map<string, string>, now: Date): Step | null {
  if (had.has("reply") || had.has("stop")) return null;
  const since = (iso: string | null | undefined): number => now.getTime() - Date.parse(iso ?? "");
  const age = since(f.created);
  if (!had.has("welcome")) return age >= WELCOME_AFTER_MS && age < WELCOME_WITHIN_MS ? "welcome" : null;
  if (age >= END_MS || [...had.values()].some((at) => since(at) < GAP_MS)) return null;
  if (!f.firstEvent) return had.has("stuck") ? null : "stuck";
  // an app that went quiet has nothing new to be told about here: its report says so
  if (!had.has("live")) return since(f.firstEvent) >= LIVE_AFTER_MS && since(f.lastEvent) < 2 * DAY ? "live" : null;
  return !had.has("story") && since(had.get("live")) >= STORY_AFTER_MS ? "story" : null;
}

// --------------------------------------------------------------------------------------------- stopping

export const stopToken = (env: Pick<Env, "INTEGRATIONS_KEY">, accountId: string): Promise<string | null> => signLink(env, `founder:${accountId}`);

async function mark(db: D1Like, accountId: string, kind: "stop" | "reply", now: Date): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO founder_emails (account_id, kind, at, ok) VALUES (?, ?, ?, 1)").bind(accountId, kind, now.toISOString()).run();
}
/** No more of these to the account. False when it could not be saved. */
export async function stopFounder(db: D1Like, accountId: string, now: Date): Promise<boolean> {
  return mark(db, accountId, "stop", now).then(() => true, () => false);
}

// --------------------------------------------------------------------------------------------- sending

interface Row {
  id: string;
  email: string;
  first_name: string | null;
  created: string;
}

const all = async <T>(db: D1Like, sql: string, ...params: unknown[]): Promise<T[]> => ((await db.prepare(sql).bind(...params).all<T>()).results ?? []) as T[];

/** The app an email is about: one that reports, the latest first, else one init put GenClass in, else the newest. */
function pickApp(apps: Project[], installed: Set<string>): Project | null {
  const live = apps.filter((p) => p.first_event).sort((a, b) => (b.last_event ?? "").localeCompare(a.last_event ?? ""));
  return live[0] ?? apps.find((p) => installed.has(p.token)) ?? apps[0] ?? null;
}

/** What the app's own dashboard shows of its last 7 days, cut to what "live" says; null when there is nothing to say. */
async function weekOf(env: Env, accountId: string, p: Project, now: Date): Promise<Told["week"]> {
  const db = env.DB!;
  const access = (await accountProjectsAccess(db, accountId, env, now)).find((x) => x.row.id === p.id)?.access;
  if (!access || access.locked || !hasProblems(access)) return null;
  const s = await stats(db, p, "7d", now);
  const app = appReport(p, access, s, originOf(env), "weekly");
  if (app.demo || !app.totals.loads) return null;
  const found = byPriority(appItems(app, s, null, originOf(env), now).filter((i) => i.section === "problems" && i.p <= 1))
    .map((i) => i.rule.replace(/^(?:kind|money|check):/, ""))
    .find((k) => Object.hasOwn(PROBLEMS, k));
  const n = found ? [...app.kinds, ...app.checks].find((x) => x.kind === found)?.count : undefined;
  const modes = (s.breakdowns.mode ?? []).filter((x) => x.count > 0).map((x) => x.key);
  const rec = await all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM watch_recordings WHERE token = ? AND started >= ?", p.token, new Date(now.getTime() - 7 * DAY).toISOString()).catch(() => []);
  return {
    loads: app.totals.loads,
    top: found && n ? { kind: found, count: n } : null,
    any: app.kinds.length + app.checks.length > 0,
    observing: modes.length > 0 && modes.every((m) => m === "observe"),
    recordings: Number(rec[0]?.n ?? 0),
  };
}

async function send(env: Env, a: Row, step: Step, p: Project | null, installed: Set<string>, shops: Set<string>, now: Date): Promise<boolean> {
  const db = env.DB!;
  const t = await stopToken(env, a.id);
  if (!t || (await mailOf(db, a.id, a.email)).state !== "ok") return false;
  const q = `a=${encodeURIComponent(a.id)}&t=${encodeURIComponent(t)}`;
  const origin = originOf(env);
  const terminal = (await all(db, "SELECT 1 AS x FROM auth_sessions WHERE account_id = ? AND kind = 'cli' LIMIT 1", a.id)).length > 0;
  const mail = founderEmail(step, {
    firstName: a.first_name,
    app: p ? { id: p.id ?? "", name: p.name, live: !!p.first_event, installed: installed.has(p.token), shop: shops.has(p.token) } : null,
    week: step === "live" && p ? await weekOf(env, a.id, p, now) : null,
    terminal,
    origin,
    stop: `${origin}/account/from-karan?${q}`,
    address: env.FOUNDER_ADDRESS?.trim() || null,
  });
  if (!mail) return false;
  const mine = await db.prepare("INSERT OR IGNORE INTO founder_emails (account_id, kind, at) VALUES (?, ?, ?) RETURNING kind").bind(a.id, step, now.toISOString()).first();
  if (!mine || !(await claimSend(db, a.id, now))) return false;
  try {
    await env.EMAIL!.send({
      to: a.email,
      from: FOUNDER,
      replyTo: FOUNDER.email,
      subject: mail.subject,
      text: mail.text,
      headers: { "List-Unsubscribe": `<${origin}/api/founder/stop?${q}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  } catch (e) {
    const code = e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code).slice(0, 40) : "error";
    console.log(`founder: an email was not sent (${code})`);
    return false;
  }
  await db.prepare("UPDATE founder_emails SET ok = 1 WHERE account_id = ? AND kind = ?").bind(a.id, step).run().catch(() => undefined);
  return true;
}

/** The hourly run: the emails that are due, except to the accounts in `skip` (emailed in this run). How many went out. */
export async function founderSweep(env: Env, now: Date, skip: Set<string> = new Set()): Promise<number> {
  const db = env.DB;
  const from = founderFrom(env);
  const h = now.getUTCHours();
  if (!db || !env.EMAIL || from === null || h < HOURS[0] || h >= HOURS[1]) return 0;
  try {
    const since = new Date(Math.max(from, now.getTime() - END_MS)).toISOString();
    const people = await all<Row>(
      db,
      `SELECT a.id, a.email, a.first_name, a.created FROM accounts a WHERE a.created >= ? AND a.email IS NOT NULL AND ${confirmedSql("a.")} AND COALESCE(a.report_every, 'daily') <> 'off' ` +
        "AND NOT EXISTS (SELECT 1 FROM founder_emails f WHERE f.account_id = a.id AND f.kind IN ('stop', 'reply')) " +
        "AND NOT EXISTS (SELECT 1 FROM unsubscribes u WHERE u.mailbox = a.report_mailbox OR u.email = lower(a.email)) " +
        "AND NOT EXISTS (SELECT 1 FROM accounts b JOIN founder_emails f ON f.account_id = b.id WHERE b.report_mailbox = a.report_mailbox AND b.id <> a.id) " +
        `ORDER BY a.created DESC LIMIT ${LOOK_AT}`,
      since,
    );
    if (!people.length) return 0;
    const ids = JSON.stringify(people.map((p) => p.id));
    const [sent, apps, installs, stores] = await Promise.all([
      all<{ account_id: string; kind: string; at: string }>(db, "SELECT account_id, kind, at FROM founder_emails WHERE account_id IN (SELECT value FROM json_each(?))", ids),
      all<Project>(db, `SELECT ${PROJECT_COLUMNS} FROM projects WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY created DESC`, ids),
      all<{ token: string }>(db, "SELECT i.token FROM installs i JOIN projects p ON p.token = i.token WHERE p.account_id IN (SELECT value FROM json_each(?))", ids).catch(() => []),
      all<{ token: string }>(db, "SELECT s.token FROM shopify_shops s JOIN projects p ON p.token = s.token WHERE p.account_id IN (SELECT value FROM json_each(?))", ids).catch(() => []),
    ]);
    const installed = new Set(installs.map((i) => i.token));
    const shops = new Set(stores.map((s) => s.token));
    let n = 0;
    for (const a of people) {
      if (n >= PER_RUN) break;
      if (skip.has(a.id)) continue;
      const app = pickApp(apps.filter((p) => p.account_id === a.id), installed);
      const had = new Map(sent.filter((x) => x.account_id === a.id).map((x) => [x.kind, x.at]));
      const step = nextStep({ created: a.created, firstEvent: app?.first_event ?? null, lastEvent: app?.last_event ?? null }, had, now);
      if (step && (await send(env, a, step, app, installed, shops, now).catch(() => false))) n++;
    }
    if (n) console.log(`founder: ${n} emails sent`);
    return n;
  } catch {
    return 0; // migration 0050 not applied, or the database did not answer: the next run looks again
  }
}

/** The daily sweep: rows of accounts that are gone. */
export async function founderRetention(db: D1Like): Promise<void> {
  await db.prepare("DELETE FROM founder_emails WHERE account_id NOT IN (SELECT id FROM accounts)").run().catch(() => undefined);
}

// --------------------------------------------------------------------------------------------- replies

/** The part of Cloudflare's ForwardableEmailMessage that is used here. */
export interface IncomingEmail {
  readonly from: string;
  readonly headers: Headers;
  forward(to: string): Promise<unknown>;
  setReject(reason: string): void;
}

/** An out-of-office answer, a bounce or a list's mail: not somebody writing back. */
function automatic(m: IncomingEmail): boolean {
  const h = (k: string): string => (m.headers.get(k) ?? "").trim().toLowerCase();
  return !m.from || (h("auto-submitted") !== "" && h("auto-submitted") !== "no") || /^(bulk|junk|list|auto_reply)$/.test(h("precedence")) || !!h("x-autoreply") || !!h("x-autorespond") || !!h("list-id");
}

/** Marks the accounts of the mailbox that wrote, when Karan had written to them. */
async function noteReply(db: D1Like, m: IncomingEmail, now: Date): Promise<void> {
  if (automatic(m)) return;
  const written = /[^\s<>"(),;:]+@[^\s<>"(),;:]+(?=>?\s*$)/.exec(m.headers.get("from") ?? "")?.[0];
  for (const hash of new Set(await Promise.all([m.from, ...(written ? [written] : [])].map(mailboxHash)))) {
    const ids = await all<{ id: string }>(db, "SELECT DISTINCT a.id FROM accounts a JOIN founder_emails f ON f.account_id = a.id WHERE a.report_mailbox = ? AND f.ok = 1", hash);
    for (const { id } of ids) await mark(db, id, "reply", now);
  }
}

/**
 * Mail to karan@genclass.dev, once its Email Routing rule points at this worker: on to his inbox (FOUNDER_INBOX) first,
 * then, if it answers one of these emails, the account is marked. A failed forward is left to fail, so the sender's
 * server tries again or tells them; a failed mark changes nothing about the mail.
 */
export async function founderInbox(m: IncomingEmail, env: Env, now: Date): Promise<void> {
  const inbox = env.FOUNDER_INBOX?.trim();
  if (!inbox) return m.setReject("This address does not take mail here. Write to support@genclass.dev.");
  await m.forward(inbox);
  if (env.DB) await noteReply(env.DB, m, now).catch(() => undefined);
}
