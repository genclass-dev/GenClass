// Event codes: a hackathon gets one code, and everyone there redeems it for a plan with no card.
//
//   GET  /account/event[?code=]   the redeem page: sign in (or up) first, then press Redeem
//   POST /api/account/event       browser session + Origin; {code}: redeem it; {ok, plan, event, ends, already}
//
// Invariants:
// - A code is <NAME>-<6 base32> (MCHACKS14-7Q2KXD): readable on a slide, and not guessable from the event's name. It is
//   a row of event_codes (migration 0051), so it can be stopped, and it ends by itself: `closes` and `max_uses`.
// - Once per account and code. A second event's code moves the end date on; it never adds up and never shortens a grant.
// - The grant has the plan's own limits (accounts.comp_own_limits, src/plans.ts ownLimits), unlike one given by hand,
//   and it only ends: there is no subscription, so nothing is billed after it and the account is on Free again.
// - An account that pays keeps its subscription as it is: the code is refused, and nobody pays for what they were given.
// - Browser only, like billing: the CLI's bearer token is refused. AUTH_LIMIT's budget per account bounds guessing.

import { accountContext, entryRedirect, fail, page, readJson, webSession, type C } from "./auth.js";
import { eventPage } from "./account-pages.js";
import { browserWrite, overBudget, tooMany } from "./billing.js";
import type { D1Like } from "./dashboard.js";
import type { Env, HandleOptions } from "./collector.js";
import { json } from "./http.js";
import { ACCESS_COLUMNS, accessOf, grantPlan, planById, PLANS, stripeMode, type AccessRow, type StripeMode } from "./plans.js";

export const EVENT_CODE_RE = /^[A-Z0-9]{3,16}-[0-9A-HJKMNP-TV-Z]{6}$/;
const DAY = 86_400_000;

/** A code as somebody types it from a slide (spaces, lower case) in its one form, or null when it is not shaped like one. */
export function normaliseEventCode(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 60) return null;
  const s = v.replace(/\s+/g, "").toUpperCase();
  return EVENT_CODE_RE.test(s) ? s : null;
}

export interface EventCodeRow {
  code: string;
  event: string;
  plan: string;
  days: number;
  opens: string | null;
  closes: string;
  max_uses: number;
  off: number;
}

export type EventRedeem = { ok: true; plan: string; event: string; ends: string; already: boolean } | { ok: false; status: number; error: string };

const no = (status: number, error: string): EventRedeem => ({ ok: false, status, error });

/** Redeems `raw` for `accountId`: checks the code, records it, and gives the account the event's plan until its end. */
export async function redeemEventCode(db: D1Like, accountId: string, raw: unknown, mode: StripeMode | null, now: Date): Promise<EventRedeem> {
  const code = normaliseEventCode(raw);
  const row = code ? await db.prepare("SELECT code, event, plan, days, opens, closes, max_uses, off FROM event_codes WHERE code = ?").bind(code).first<EventCodeRow>() : null;
  if (!code || !row) return no(400, "that is not one of our event codes; check it against what the organizers sent");
  const plan = planById(row.plan);
  const mine = await db.prepare("SELECT ends FROM event_redemptions WHERE code = ? AND account_id = ?").bind(code, accountId).first<{ ends: string }>();
  if (mine && Date.parse(mine.ends) <= now.getTime()) return no(410, `you used this code already, and it ended on ${mine.ends.slice(0, 10)}`);
  if (mine) return { ok: true, plan: plan.name, event: row.event, ends: mine.ends, already: true };
  const at = now.toISOString();
  if (row.off || at > row.closes) return no(410, "this code has ended");
  if (row.opens && at < row.opens) return no(409, `this code opens on ${row.opens.slice(0, 10)}`);

  const acct = await db.prepare(`SELECT ${ACCESS_COLUMNS} FROM accounts WHERE id = ?`).bind(accountId).first<AccessRow>();
  const access = accessOf(acct, mode, now);
  if (access.source === "paid") return no(409, `you already pay for ${access.plan.name}, so this code would add nothing; pass it to a teammate`);

  const ends = new Date(now.getTime() + row.days * DAY).toISOString();
  // the count and the row in one statement, so a full code cannot be passed by two people at once
  await db
    .prepare("INSERT OR IGNORE INTO event_redemptions (code, account_id, redeemed, ends) SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM event_redemptions WHERE code = ?) < ?")
    .bind(code, accountId, at, ends, code, row.max_uses)
    .run();
  const saved = await db.prepare("SELECT ends FROM event_redemptions WHERE code = ? AND account_id = ?").bind(code, accountId).first<{ ends: string }>();
  if (!saved) return no(410, "everyone this code was for has used it; ask the organizers, or write to mehar@genclass.dev");

  // a grant still running that is a higher plan, or lasts longer, stays exactly as it is
  const running = !!acct?.comp_until && Date.parse(acct.comp_until) > now.getTime();
  const had = grantPlan(acct?.comp_plan);
  const keep = running && (PLANS.indexOf(had) > PLANS.indexOf(plan) || (had.id === plan.id && acct!.comp_until! >= ends));
  if (!keep) await db.prepare("UPDATE accounts SET comp_plan = ?, comp_until = ?, comp_own_limits = ? WHERE id = ?").bind(plan.id, ends, ends, accountId).run();
  return { ok: true, plan: keep ? had.name : plan.name, event: row.event, ends: keep ? acct!.comp_until! : ends, already: false };
}

const label = (x: { email: string | null; github_login: string | null }): string => x.email ?? (x.github_login ? `@${x.github_login}` : "your GenClass account");

export async function routeEventCodes(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  if (path !== "/account/event" && path !== "/api/account/event") return null;
  const c: C | null = accountContext(request, url, env, opts);
  if (!c) return null; // the account routes answer "unavailable"
  const m = request.method;

  if (path === "/account/event") {
    if (m !== "GET" && m !== "HEAD") return fail(405, "method not allowed");
    const code = normaliseEventCode(url.searchParams.get("code")) ?? "";
    const a = await webSession(c);
    if (!a) return entryRedirect(c, `/login?next=${encodeURIComponent(`/account/event${code ? `?code=${code}` : ""}`)}`);
    return page(200, (n) => eventPage(n, { me: label(a.account), code }));
  }

  if (m !== "POST") return fail(405, "method not allowed");
  const a = await browserWrite(c, "a code can be redeemed");
  if (a instanceof Response) return a;
  const body = await readJson(c, 1024);
  if (body instanceof Response) return body;
  if (await overBudget(env.AUTH_LIMIT, "event", a.account.id)) return tooMany();
  const r = await redeemEventCode(c.db, a.account.id, body.code, stripeMode(env), c.now);
  if (!r.ok) return fail(r.status, r.error);
  return json(200, { ...r, next: "/account/get-started" });
}
