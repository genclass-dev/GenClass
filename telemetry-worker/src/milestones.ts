// Firsts and round numbers: an app's first purchase, its first visit from ChatGPT, then 10, 100 and 1,000 (the owner's
// request, 2026-12-23: "firsts and milestones", never an email per purchase). Found by the hourly run
// (src/report-sweep.ts), kept once for good in `milestones` (migration 0047), told once.
//
// Invariants:
// - Told at most once: a rule has one row for good, and a row is claimed (its `sent` set) before its email goes out, so
//   two runs that overlap never send it twice.
// - What was reached before GenClass looked is not news: the first look at a count (rules "seen:...") writes what it
//   finds as never to be sent, except for an app whose first data is less than a day old, where everything is new. So a
//   deploy, or an owner who names their purchase page after fifty purchases, sends nothing.
// - Counts are of the visits kept (90 days), so a round number is said with its span. A first is the first GenClass saw.
// - At most one good-news email per account a day, holding everything new; none more than STALE_MS after it happened.
//   Only what a report that went out showed is told (reportTold); the rest is still to be told. An account on hourly
//   reports is told like any other: an hour with nothing wrong sends no report, so nothing else would tell it.
// - A first is dated by the visit it was, not by the hour it was found: the second purchase is never "your first".
// - Nothing here throws, and one app's failure skips that app.

import { groupSql, groupsOf, nameOf, ownHost, parseWins, ruleOf, sourceName, STEPS, whoOf, type WinGroup, type WinKind } from "./wins.js";
import type { D1Like } from "./dashboard.js";
import { confirmedSql } from "./report-confirm.js";

/** Apps one run looks at (those that sent something in the last ACTIVE_MS, the latest first). */
export const MILESTONE_APPS = 300;
export const ACTIVE_MS = 3 * 3_600_000;
export const STALE_MS = 48 * 3_600_000;
export const GAP_MS = 24 * 3_600_000;
const NEW_APP_MS = 24 * 3_600_000;
/** A row no email will ever tell. */
export const NEVER = "-";

export interface MilestoneApp {
  id: string;
  token: string;
  first_event: string | null;
  wins: string | null;
}

const rowsOf = (r: unknown) => ((r as { results?: Record<string, unknown>[] } | undefined)?.results ?? []) as Record<string, unknown>[];

/** The rules a count has reached: "purchase:1", "purchase:10". A total of visits starts at 10: one visit is usually the owner. */
export function reachedBy(rule: string, n: number): string[] {
  return STEPS.filter((s) => n >= s && (rule !== "visits" || s > 1)).map((s) => `${rule}:${s}`);
}

/**
 * Look at one app: write what it reached since the last look. Returns the new rules an email may tell. `named`: the
 * owner has just named the pages that mean a win, so only those are looked at, and nothing they already reached is news.
 */
export async function recordMilestones(db: D1Like, p: MilestoneApp, now: Date, named = false): Promise<string[]> {
  const groups = groupsOf(parseWins(p.wins).pages);
  const { sql, needles } = groupSql(groups, 2);
  const [had, visits, sources, refs] = await db.batch([
    db.prepare("SELECT rule FROM milestones WHERE project_id = ?").bind(p.id),
    db.prepare(`SELECT COUNT(*) AS n${sql.map((g, i) => `, SUM(${g}) AS g${i}, MIN(CASE WHEN ${g} THEN started END) AS f${i}`).join("")} FROM visits WHERE token = ?1`).bind(p.token, ...needles),
    db.prepare("SELECT source AS k, MIN(started) AS first FROM visits WHERE token = ? AND source IS NOT NULL GROUP BY source ORDER BY MAX(started) DESC LIMIT 500").bind(p.token),
    // the hosts and utm values counted before visits kept their source (migration 0047): for an app's first look only,
    // because they count the visits of scripts too
    db.prepare("SELECT key AS k FROM daily WHERE token = ? AND metric IN ('ix_ref', 'ix_utm_source') AND key != '' GROUP BY key ORDER BY MAX(day) DESC LIMIT 500").bind(p.token),
  ]);
  const have = new Set(rowsOf(had).map((r) => String(r.rule)));
  const fresh = !p.first_event || now.getTime() - Date.parse(p.first_event) < NEW_APP_MS;
  const c = rowsOf(visits)[0] ?? {};
  /** When a first happened, by its rule. */
  const when = new Map<string, string>(groups.flatMap((g, i) => (c[`f${i}`] ? [[`${ruleOf(g)}:1`, String(c[`f${i}`])] as const] : [])));
  const looks: { seen: string; rules: string[] }[] = groups.map((g, i) => ({ seen: `seen:${ruleOf(g)}`, rules: reachedBy(ruleOf(g), Number(c[`g${i}`]) || 0) }));
  if (!named) {
    for (const r of rowsOf(sources)) {
      const rule = `source:${sourceName(String(r.k))?.name}`;
      if (!when.has(rule) || when.get(rule)! > String(r.first)) when.set(rule, String(r.first));
    }
    const ai = [...rowsOf(sources), ...(have.has("seen:source") || fresh ? [] : rowsOf(refs))].map((r) => sourceName(String(r.k))).filter((s) => s?.kind === "ai");
    looks.push({ seen: "seen:visits", rules: reachedBy("visits", Number(c.n) || 0) }, { seen: "seen:source", rules: [...new Set(ai.map((s) => `source:${s!.name}`))] });
  }
  const iso = now.toISOString();
  const write: { rule: string; at: string; sent: string | null }[] = [];
  const news: string[] = [];
  for (const l of looks) {
    const quiet = named || (!have.has(l.seen) && !fresh);
    if (!have.has(l.seen)) write.push({ rule: l.seen, at: iso, sent: NEVER });
    const add = l.rules.filter((r) => !have.has(r));
    // several steps of one count since the last look (1 and 10): the last is the news; each source is its own
    add.forEach((rule, i) => {
      const tell = !quiet && (l.seen === "seen:source" || i === add.length - 1);
      // reached before GenClass looked: nobody knows when, so it has no date and never reads as this week's first
      write.push({ rule, at: quiet ? "" : when.get(rule) ?? iso, sent: tell ? null : NEVER });
      if (tell) news.push(rule);
    });
  }
  if (write.length) await db.batch(write.map((w) => db.prepare("INSERT INTO milestones (project_id, rule, at, sent) VALUES (?, ?, ?, ?) ON CONFLICT (project_id, rule) DO NOTHING").bind(p.id, w.rule, w.at, w.sent)));
  return news;
}

/**
 * Around the saving of the pages that mean a win (src/wins.ts putWins). Before: the ordinary look, so that what the old
 * pages reached since the last hour is still news. After: what the new pages already reached is not.
 */
export function lookAround(db: D1Like, token: string, now: Date): { before: () => Promise<void>; saved: () => Promise<void> } {
  const look = async (named: boolean) => {
    const p = await db.prepare("SELECT id, token, first_event, wins FROM projects WHERE token = ?").bind(token).first<MilestoneApp>();
    if (p?.id) await recordMilestones(db, p, now, named);
  };
  return { before: () => look(false), saved: () => look(true) };
}

/** The hourly look at every app that sent something lately. */
export async function milestoneSweep(db: D1Like, now: Date): Promise<void> {
  let apps: MilestoneApp[] = [];
  try {
    apps = (await db.prepare(`SELECT id, token, first_event, wins FROM projects WHERE last_event >= ? AND id IS NOT NULL ORDER BY last_event DESC LIMIT ${MILESTONE_APPS}`).bind(new Date(now.getTime() - ACTIVE_MS).toISOString()).all<MilestoneApp>()).results ?? [];
  } catch {
    return; // before migration 0047: nothing to keep
  }
  for (let i = 0; i < apps.length; i += 6) await Promise.allSettled(apps.slice(i, i + 6).map((p) => recordMilestones(db, p, now)));
}

// --------------------------------------------------------------------------------------------- telling

/** One thing to tell: which app, in words. */
export interface Moment {
  projectId: string;
  app: string;
  rule: string;
  /** "Your first purchase", "100 visits". */
  title: string;
  /** "A new visitor from ChatGPT, in Canada." or the span a round number was counted over. */
  detail: string;
}

const NOUN: Record<Exclude<WinKind, "key">, [string, string]> = { purchase: ["purchase", "purchases"], signup: ["sign-up", "sign-ups"], form: ["form or booking", "forms or bookings"] };

/** A rule in words. `who`: the latest visit behind it (src/wins.ts whoOf). Null for a rule nothing is said of. */
export function momentWords(rule: string, groups: readonly WinGroup[], who: string | null): { title: string; detail: string } | null {
  const m = /^(.*):([^:]+)$/.exec(rule);
  if (!m || m[1] === "seen") return null;
  const [, what, tail] = m as unknown as [string, string, string];
  const cap = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
  if (what === "source") return { title: `Your first visit from ${tail}`, detail: "The first one GenClass has seen." };
  const n = Number(tail);
  if (!STEPS.includes(n as (typeof STEPS)[number])) return null;
  const span = "Passed for the first time, counting the last 90 days.";
  if (what === "visits") return { title: `${n.toLocaleString("en-US")} visits`, detail: span };
  const g = groups.find((x) => ruleOf(x) === what);
  if (!g) return null; // the owner took the page off since
  if (g.kind === "key") return n === 1 ? { title: `The first visit reached ${nameOf(g)}`, detail: who ? cap(who) : "" } : { title: `${n.toLocaleString("en-US")} visits reached ${nameOf(g)}`, detail: span };
  const [one, many] = NOUN[g.kind];
  return n === 1 ? { title: `Your first ${one}`, detail: who ? cap(who) : "" } : { title: `${n.toLocaleString("en-US")} ${many}`, detail: span };
}

/**
 * What each account is due to be told now, most important first: accounts whose address is confirmed
 * (src/report-confirm.ts; a moment of any other stays untold until it is, or is too old), alerts on and reports not off,
 * never `skip` (told by this run's report, or just emailed), never within GAP_MS of their last one.
 */
export async function dueMoments(db: D1Like, now: Date, skip: ReadonlySet<string>): Promise<Map<string, Moment[]>> {
  const out = new Map<string, Moment[]>();
  try {
    const r = await db
      .prepare(
        "SELECT m.project_id, m.rule, p.name, p.token, p.wins, p.account_id FROM milestones m JOIN projects p ON p.id = m.project_id JOIN accounts a ON a.id = p.account_id " +
          `WHERE m.sent IS NULL AND m.at >= ?1 AND a.email IS NOT NULL AND ${confirmedSql("a.")} AND a.report_alerts = 1 AND COALESCE(a.report_every, 'daily') <> 'off' ` +
          "AND NOT EXISTS (SELECT 1 FROM milestones o JOIN projects q ON q.id = o.project_id WHERE q.account_id = p.account_id AND o.sent > ?2) ORDER BY m.at LIMIT 200",
      )
      .bind(new Date(now.getTime() - STALE_MS).toISOString(), new Date(now.getTime() - GAP_MS).toISOString())
      .all<{ project_id: string; rule: string; name: string; token: string; wins: string | null; account_id: string }>();
    for (const x of r.results ?? []) {
      if (skip.has(x.account_id)) continue;
      const groups = groupsOf(parseWins(x.wins).pages);
      const g = groups.find((y) => x.rule === `${ruleOf(y)}:1`);
      let who: string | null = null;
      if (g) {
        const { sql, needles } = groupSql([g], 2);
        // one app's visit that cannot be read leaves out who it was, and nobody else's email
        const v = await db.prepare(`SELECT source, country, again FROM visits WHERE token = ?1 AND ${sql[0]} ORDER BY started LIMIT 1`).bind(x.token, ...needles).first<{ source: string | null; country: string | null; again: number | null }>().catch(() => null);
        // the app's own other address is not a place people come from, here as on the dashboard
        const mine = v?.source?.includes(".") ? await db.prepare("SELECT DISTINCT key AS k FROM daily WHERE token = ? AND metric = 'host' AND key != '' LIMIT 300").bind(x.token).all<{ k: string }>().catch(() => null) : null;
        if (v) who = whoOf({ source: v.source && ownHost((mine?.results ?? []).map((h) => String(h.k)), v.source) ? null : v.source, country: v.country, again: v.again == null ? null : Number(v.again) === 1 });
      }
      const words = momentWords(x.rule, groups, who);
      if (words) out.set(x.account_id, [...(out.get(x.account_id) ?? []), { projectId: x.project_id, app: x.name, rule: x.rule, ...words }]);
    }
  } catch {
    return new Map();
  }
  const order = (m: Moment) => ["purchase", "signup", "form", "key", "source", "visits"].findIndex((k) => m.rule.startsWith(k));
  for (const list of out.values()) list.sort((a, b) => order(a) - order(b));
  return out;
}

/** The count a rule is a step of: "purchase" for "purchase:10"; a source is its own. */
const countOf = (m: Moment): string => `${m.projectId}\t${m.rule.startsWith("source:") ? m.rule : m.rule.replace(/:[^:]*$/, "")}`;
const stepOf = (m: Moment): number => Number(m.rule.slice(m.rule.lastIndexOf(":") + 1)) || 0;

/**
 * Takes an account's moments to tell them: all of them or, when another run told this account something within GAP_MS,
 * none (one statement, so two runs at once cannot both). Of two steps of one count ("your first purchase", "10
 * purchases") only the higher comes back to be said; the lower is told with it.
 */
export async function claimMoments(db: D1Like, accountId: string, list: readonly Moment[], now: Date): Promise<Moment[]> {
  if (!list.length) return [];
  const r = await db
    .prepare(
      "UPDATE milestones SET sent = ?1 WHERE sent IS NULL AND project_id || char(9) || rule IN (SELECT value FROM json_each(?2)) " +
        "AND NOT EXISTS (SELECT 1 FROM milestones o JOIN projects q ON q.id = o.project_id WHERE q.account_id = ?3 AND o.sent > ?4) RETURNING project_id, rule",
    )
    .bind(now.toISOString(), JSON.stringify(list.map((m) => `${m.projectId}\t${m.rule}`)), accountId, new Date(now.getTime() - GAP_MS).toISOString())
    .all<{ project_id: string; rule: string }>()
    .catch(() => null);
  const got = new Set((r?.results ?? []).map((x) => `${x.project_id}\t${x.rule}`));
  const mine = list.filter((m) => got.has(`${m.projectId}\t${m.rule}`));
  return mine.filter((m) => !mine.some((o) => o !== m && countOf(o) === countOf(m) && stepOf(o) > stepOf(m)));
}

/** A report that went out showed these (GoodItem.rules, per app): no email tells them again. */
export async function reportTold(db: D1Like, told: readonly { projectId: string; rules: readonly string[] }[], now: Date): Promise<void> {
  const some = told.filter((x) => x.rules.length);
  if (!some.length) return;
  await db
    .batch(some.map((x) => db.prepare("UPDATE milestones SET sent = ? WHERE project_id = ? AND sent IS NULL AND rule IN (SELECT value FROM json_each(?))").bind(NEVER, x.projectId, JSON.stringify(x.rules))))
    .catch(() => undefined);
}

/** An app that is gone keeps none. */
export async function forgetMilestones(db: D1Like, projectId: string): Promise<void> {
  await db.prepare("DELETE FROM milestones WHERE project_id = ?").bind(projectId).run().catch(() => undefined);
}

/** The daily sweep: the milestones of apps that no longer exist. */
export async function milestoneRetention(db: D1Like): Promise<void> {
  await db.prepare("DELETE FROM milestones WHERE project_id NOT IN (SELECT id FROM projects WHERE id IS NOT NULL)").run().catch(() => undefined);
}
