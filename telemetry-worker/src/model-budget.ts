// The one ceiling on model calls. The owner's OPENAI_API_KEY pays for every call this server makes, and every other
// limit is per account or per store, so without a total many free accounts add up to any bill. Each request to the
// model's API is claimed here first, by src/suggest.ts postModel, the only place that makes one: suggest, ask, Cluks,
// Cluks for Shopify, the suggestions from recordings (asked for or made ahead, the check of the problems included, which
// is part of the same call) and the reports' summary all go through it.
//
// Invariants:
// - A claim is one statement that adds one to the day's total and to every share the call belongs to, or to none of
//   them: two calls at the same moment can never both take the last one.
// - It counts requests made, not questions: a second try (the stand-in model) is a second claim. Listing the key's
//   models asks no model, costs nothing and only follows a counted call, so it is not counted.
// - No count, no call: a count that cannot be read or written, a missing caller or a missing database makes no request.
// - A day is a UTC day. The counts are rows of suggest_usage (migration 0015) under reserved names no account id can be
//   (`server:model-calls`, one more row per share), numbers only, which go after a few days like the accounts' rows.
// - Only what somebody pays for, or GenClass gave, may use the whole day. Everyone who can be made for nothing has a
//   share, and the shares together leave the paying a part nobody else can take (SHARES).
// - What a call may hold is bounded in bytes (MAX_REQUEST_BYTES), so what a day can cost is too, whatever is asked.
// - The first call a limit turns away on a day sends the owner one notice (NOTIFY_WEBHOOK): the ceiling, or a share.
//   Numbers only: no account, no store, nothing that was asked.
// - Never throws: the caller gets no answer and `busy` says why.

import type { Env } from "./collector.js";
import type { D1Like } from "./dashboard.js";
import { notifyOwner } from "./stripe.js";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Model calls a UTC day when MODEL_CALLS_PER_DAY is not set. The dearest call is suggest's: 24,000 output tokens, $0.24
 * at gpt-6.2-sol's $10 a million, and its input at $2 a million (2026-12-23). In ordinary English its largest input is
 * about 11,500 tokens: $263 a day if every call were such a suggest that fills its limit. Text made of digits or rare
 * characters takes up to a token a byte, so MAX_REQUEST_BYTES is what bounds it: $432 a day at the very most, whatever
 * is sent. README "What the model can cost" has every call.
 */
export const MODEL_CALLS_PER_DAY = 1000;

/**
 * The largest request sent to the model's API, in bytes; a larger one is not sent (src/suggest.ts postModel). A token is
 * at least a byte, so this many tokens is the most a call can bring in: $0.192. Above what real use needs: a busy
 * site's recordings take about 70,000, the others under 45,000.
 */
export const MAX_REQUEST_BYTES = 96_000;

/** Whether a request body is small enough to send. */
export const fits = (body: unknown): boolean => new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body)).length <= MAX_REQUEST_BYTES;

/** As much of `list`, from its start, as makes a request that fits: for a part of a request that can be left out. */
export function fitting<T>(list: T[], body: (some: T[]) => unknown): T[] {
  let n = list.length;
  while (n > 0 && !fits(body(list.slice(0, n)))) n--;
  return list.slice(0, n);
}

/**
 * Who a call is for, which decides the parts of the day's ceiling it may use:
 * - "paid": an account or a store whose plan somebody pays for, or GenClass gave (src/plans.ts pays). No share of its
 *   own: it may use everything that is left, and the shares below always leave it a fifth.
 * - "verified": a person on Free, or on an event code's days (src/event-codes.ts), whose account shows who it is: a
 *   verified email, Google or GitHub.
 * - "unverified": a person on Free whose address nobody checked (one POST makes such an account).
 * - "store": a Shopify store on the free plan, or on a test charge, where no money moves. Shopify vouches for the store,
 *   but a store costs nothing to make either.
 * - "background": what nobody waits for: suggestions made ahead and the reports' summary.
 * - "background-free": the same for Free accounts and free stores: inside the background's share, three quarters at most.
 * - "background-unverified": the same for an account like "unverified": inside both, half of the background's at most.
 */
export type ModelShare = "paid" | "verified" | "unverified" | "store" | "background" | "background-free" | "background-unverified";

const BACKGROUND = { name: "background", part: 0.2 };
const BACKGROUND_FREE = { name: "background-free", part: 0.15 };
// verified, unverified, store and background add up to 0.8: a change here must keep them well under 1
const SHARES: Record<ModelShare, { name: string; part: number }[]> = {
  paid: [],
  verified: [{ name: "verified", part: 0.35 }],
  unverified: [{ name: "unverified", part: 0.15 }],
  store: [{ name: "store", part: 0.1 }],
  background: [BACKGROUND],
  "background-free": [BACKGROUND, BACKGROUND_FREE],
  "background-unverified": [BACKGROUND, BACKGROUND_FREE, { name: "background-unverified", part: 0.1 }],
};

/** The row that holds the day's calls, all of them; a share's row is this name, a colon and the share. */
export const CALLS_KEY = "server:model-calls";
const NOTICE_KEY = "server:model-notice";

/** What a model call needs to be counted. `busy` is set when the day's ceiling, or this caller's share, turned it away. */
export interface ModelCaller {
  db: D1Like | undefined;
  now: Date;
  share: ModelShare;
  busy?: boolean;
}

/** The settings the count and its notice read. */
export type BudgetEnv = Pick<Env, "MODEL_CALLS_PER_DAY" | "NOTIFY_WEBHOOK" | "STRIPE_SECRET_KEY">;

/** The day's ceiling: MODEL_CALLS_PER_DAY when it is a whole number (0: no model is asked), else the default. */
export function modelCeiling(env: Pick<Env, "MODEL_CALLS_PER_DAY">): number {
  const s = String(env.MODEL_CALLS_PER_DAY ?? "").trim();
  return /^\d{1,7}$/.test(s) ? Number(s) : MODEL_CALLS_PER_DAY;
}

interface Limit {
  name: string;
  key: string;
  cap: number;
}

/** The limits a call of this share passes, the ceiling first. A share is never less than one call. */
export function limitsOf(share: ModelShare, ceiling: number): Limit[] {
  return [{ name: "all", key: CALLS_KEY, cap: ceiling }, ...SHARES[share].map((s) => ({ name: s.name, key: `${CALLS_KEY}:${s.name}`, cap: Math.ceil(ceiling * s.part) }))];
}

const dayOf = (now: Date): string => now.toISOString().slice(0, 10);

/**
 * Takes one model call of the day for this caller: true when it may be made now. False, with `who.busy` set, when the
 * ceiling or the caller's share is used up; false without it when the count could not be kept.
 */
export async function claimModelCall(env: BudgetEnv, f: Fetch, who: ModelCaller): Promise<boolean> {
  try {
    const db = who.db!;
    const day = dayOf(who.now);
    const ceiling = modelCeiling(env);
    const limits = limitsOf(who.share, ceiling);
    if (ceiling > 0) {
      const r = await db
        .prepare(
          `INSERT INTO suggest_usage (account_id, day, runs) SELECT v.id, ?, 1 FROM (${limits.map(() => "SELECT ? AS id").join(" UNION ALL ")}) v ` +
            `WHERE NOT EXISTS (SELECT 1 FROM suggest_usage u WHERE u.day = ? AND (${limits.map(() => "(u.account_id = ? AND u.runs >= ?)").join(" OR ")})) ` +
            "ON CONFLICT (account_id, day) DO UPDATE SET runs = runs + 1 RETURNING account_id",
        )
        .bind(day, ...limits.map((l) => l.key), day, ...limits.flatMap((l) => [l.key, l.cap]))
        .all<{ account_id: string }>();
      if (r.results?.length) return true;
    }
    who.busy = true;
    if (ceiling > 0) await tellOwner(env, f, db, who.now, limits, ceiling).catch(() => undefined);
    return false;
  } catch {
    return false;
  }
}

const count = (n: number): string => n.toLocaleString("en-US");
const WHO: Record<string, string> = {
  verified: "Accounts on Free with a verified email, Google or GitHub used their share",
  unverified: "Accounts on Free without a verified email used their share",
  store: "Shopify stores on the free plan or a test charge used their share",
  background: "The background jobs (suggestions made ahead, report summaries) used their share",
  "background-free": "The background jobs for accounts and stores on Free used their share",
  "background-unverified": "The background jobs for accounts on Free without a verified email used their share",
};

/** One notice a day for each limit that turned a call away: which one, its number, and where it is set. */
async function tellOwner(env: BudgetEnv, f: Fetch, db: D1Like, now: Date, limits: Limit[], ceiling: number): Promise<void> {
  const day = dayOf(now);
  const r = await db
    .prepare(`SELECT account_id AS id, runs FROM suggest_usage WHERE day = ? AND account_id IN (${limits.map(() => "?").join(", ")})`)
    .bind(day, ...limits.map((l) => l.key))
    .all<{ id: string; runs: number }>();
  const full = limits.find((l) => (r.results ?? []).some((x) => x.id === l.key && Number(x.runs) >= l.cap));
  if (!full) return;
  const first = await db.prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, 1) ON CONFLICT (account_id, day) DO NOTHING RETURNING runs").bind(`${NOTICE_KEY}:${full.name}`, day).first<{ runs: number }>();
  if (!first) return;
  console.log(`model calls: ${full.name} reached ${full.cap} on ${day}`);
  const what = full.name === "all" ? `GenClass reached its ceiling of ${count(full.cap)} model calls for ${day}` : `${WHO[full.name] ?? "A share was used up"} of today's model calls: ${count(full.cap)} of the ${count(ceiling)} for ${day}`;
  await notifyOwner(
    { env: env as Env, fetch: f, now },
    {
      event: "model_ceiling",
      text: `${what}. Until midnight UTC ${full.name === "all" ? "no model is asked" : "no model is asked for them; everyone else is not affected"}: suggest gives the measured checks in their own order, Cluks says it is busy, suggestions from recordings stay as they were, and reports leave the summary out. The ceiling is MODEL_CALLS_PER_DAY in telemetry-worker/wrangler.toml.`,
      limit: full.name,
      calls: full.cap,
      ceiling,
      day,
    },
  );
}

/** The columns of an account that say whether it has shown who it is. */
export interface KnownBy {
  email?: string | null;
  email_verified?: number | null;
  google_sub?: string | null;
  github_id?: string | null;
}

/** An account with a verified email, or one that signs in with Google or GitHub: more than one POST with any address. */
export const isKnown = (a: KnownBy | null | undefined): boolean => !!a && (!!a.email_verified || !!a.google_sub || !!a.github_id);

/** The share of a person's question. `paying`: whether a plan they work under is paid for or given (src/plans.ts pays). */
export async function personShare(account: KnownBy, paying: () => Promise<boolean>): Promise<ModelShare> {
  if (await paying().catch(() => false)) return "paid";
  return isKnown(account) ? "verified" : "unverified";
}

/** The share of work nobody waits for, for an app or a report of `accountId` (null: a store's app, in no account). */
export async function backgroundShare(db: D1Like, accountId: string | null | undefined, paying: boolean): Promise<ModelShare> {
  if (paying) return "background";
  if (!accountId) return "background-free";
  const a = await db.prepare("SELECT email_verified, google_sub, github_id FROM accounts WHERE id = ?").bind(accountId).first<KnownBy>().catch(() => null);
  return isKnown(a) ? "background-free" : "background-unverified";
}
