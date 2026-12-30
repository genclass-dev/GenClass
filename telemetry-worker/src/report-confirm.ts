// Whether GenClass may write to an account's email address, and the one email that asks. A typed address (an email and
// password sign-up, or a password added to an account that had no email) proves nothing: anyone can type anyone's. So
// it gets exactly one kind of email, "confirm your address", and nothing else until somebody with that mailbox opens
// the link and presses Confirm. The routes and pages are in src/report-routes.ts.
//
// Invariants:
// - mailOf() is the one answer to "may this account's address be written to". Every sender that writes to an account
//   asks it right before it sends: reports, alerts, setup reminders and test reports (src/report.ts sendReport), and the
//   emails about moving an app (src/move.ts). A new sender must ask it too, or mailOfTyped() for an address that is on no
//   account.
// - Confirming is about email only. It is kept in columns of its own (accounts.report_address, migration 0045); it never
//   sets email_verified, and nothing in src/auth.ts reads it. If it did, a stranger could sign up with a victim's
//   address, have the victim press Confirm, and share an account with the victim's later Google sign-in.
// - The email is one of two fixed texts (typed just now, or an account that was not asked yet) and holds nothing its
//   sender chose: no app name, no account name, and not even the address, whose part after a "+" is free text.
// - A GET changes nothing: mail scanners open links. The link's page has the buttons.
// - A link is signed (src/report-links.ts) over the account, the time it was made, and hashes of the address and of its
//   mailbox: another address, or CONFIRM_MS later, and it confirms nothing. "This wasn't me" needs only the mailbox's hash,
//   which the link holds, so it works from an old link and when the account is gone: whoever made the account cannot
//   take that answer away by deleting it. The signature is only ever in that email, never on a page of a signed-in
//   session: with it a session could confirm an address it does not own, or silence somebody else's.
// - A stop is the mailbox's: after an unsubscribe from an email's link, only a confirmation from an email sent after it
//   starts the emails again. A typed address loses its confirmation with it, so nothing else is sent to it either.
//   "This wasn't me" is for good, for every account with that mailbox, kept as a hash and never as the address.
// - Limits: per account and per mailbox, CONFIRM_DAILY_CAP a day, and CONFIRM_MONTH_CAP per mailbox in 30 days. The ways
//   to write one mailbox that mailboxOf knows count as one. It cannot know that every address at somebody's own domain
//   is one mailbox, so a domain that is not a large mail provider's has a limit too, on emails nobody there answered.
// - An address on genclass.dev/unsubscribe (src/unsubscribe.ts) is never asked by GenClass itself. Somebody signed in to an
//   account with that address, or holding a link from its emails, can have the question sent there: one in 30 days.
// - An email that could not be sent does not end the asking: the account's next slots try again, one try a UTC day and
//   CONFIRM_TRIES in all, and a failed one counts for the account only, not for the mailbox or its domain.
// - One mailbox is compared by its hash everywhere, never by the address: what "This wasn't me" stops, what its page
//   warns about, and what the limits count are the same accounts.
// - Until migration 0045 is applied, mailOf answers "ok" for any address and no confirmation is sent: what the worker
//   did before. Any other failure to read answers "unknown", and nothing is sent.
// - Nothing here throws, and no address is logged.

import type { Env } from "./collector.js";
import { dayKey, sha256Hex, type D1Like } from "./dashboard.js";
import { esc } from "./escape.js";
import { sameSignature, signLink } from "./report-links.js";

/** How long a confirmation link confirms. */
export const CONFIRM_MS = 7 * 86_400_000;
/** "Confirm your address" emails a UTC day, per account and per mailbox, the one at sign-up included. */
export const CONFIRM_DAILY_CAP = 3;
/** And per mailbox in 30 days, whichever accounts ask. */
export const CONFIRM_MONTH_CAP = 6;
/** To one domain that is not a large mail provider's, a UTC day, not counting those that were confirmed. */
export const CONFIRM_DOMAIN_CAP = 10;
/** And in 30 days. */
export const CONFIRM_DOMAIN_MONTH_CAP = 60;
/** How often GenClass tries by itself to send an account the question (one try a UTC day) before only the button does. */
export const CONFIRM_TRIES = 3;
/** Rows of each table the hourly run gives their mailbox hash. */
const FILL_ROWS = 100;
const FROM = { email: "report@genclass.dev", name: "GenClass" };
const REPLY_TO = "mehar@genclass.dev";

/**
 * ok: reports and the rest may go to it. unconfirmed: typed, and its mailbox has not said yes. stopped: its mailbox
 * stopped the emails. blocked: its mailbox said "This wasn't me". none: the account has no address. unknown: it could
 * not be read, so nothing is sent.
 */
export type MailState = "ok" | "unconfirmed" | "stopped" | "blocked" | "none" | "unknown";

export interface Mail {
  state: MailState;
  /** The address is proven: Google vouched for it, or its mailbox confirmed it (and did not stop it since). */
  confirmed: boolean;
  /** ISO time of the last "confirm your address" email, or null. */
  asked: string | null;
  /** ISO time its mailbox stopped the emails, or null. */
  stopped: string | null;
  /** The account's own schedule ('off' when it turned reports off), or null for the default. */
  every: string | null;
  /** Migration 0045 is not applied: everything is as it was before it. */
  legacy: boolean;
}

/** A statement that failed because a migration is not applied yet (D1's and SQLite's words for a missing column or table). */
export function notMigrated(e: unknown): boolean {
  const m = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "";
  return m.includes("no such column") || m.includes("no such table") || m.includes("has no column named");
}

const words = (s: string): Set<string> => new Set(s.split(" "));
/** Proton's domains: a name is one person's at all of them. */
const PROTON = words("proton.me protonmail.com protonmail.ch pm.me");
/** Fastmail's domains where anything@name.<domain> is the mailbox name@<domain>. */
const FASTMAIL = ["fastmail.com", "fastmail.fm"];
/**
 * Mail providers where each name is somebody else's, so one domain's limit would stop strangers. One that is missing here
 * only has that limit, and confirmed addresses do not count against it.
 */
const PROVIDERS = words(
  "gmail.com proton.me fastmail.com fastmail.fm outlook.com outlook.fr outlook.de outlook.es outlook.it outlook.in outlook.jp outlook.com.br outlook.com.au " +
    "hotmail.com hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es hotmail.ca hotmail.nl hotmail.be hotmail.com.br live.com live.co.uk live.fr live.nl live.ca live.be live.it live.com.au msn.com " +
    "yahoo.com yahoo.co.uk yahoo.fr yahoo.de yahoo.it yahoo.es yahoo.ca yahoo.in yahoo.co.in yahoo.co.jp yahoo.com.br yahoo.com.au yahoo.com.mx ymail.com rocketmail.com aol.com " +
    "icloud.com me.com mac.com privaterelay.appleid.com gmx.com gmx.de gmx.net gmx.at gmx.ch web.de t-online.de freenet.de mail.com posteo.de mailbox.org tuta.com tutanota.com tutamail.com hey.com zoho.com duck.com mozmail.com " +
    "mail.ru bk.ru list.ru inbox.ru yandex.ru yandex.com ya.ru rambler.ru ukr.net seznam.cz wp.pl o2.pl onet.pl interia.pl orange.fr free.fr laposte.net sfr.fr wanadoo.fr libero.it virgilio.it " +
    "qq.com foxmail.com 163.com 126.com sina.com aliyun.com naver.com daum.net hanmail.net kakao.com uol.com.br bol.com.br terra.com.br rediffmail.com " +
    "comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net charter.net btinternet.com sky.com rogers.com shaw.ca telus.net bell.net sympatico.ca videotron.ca bigpond.com optusnet.com.au",
);
/** The word before a country's own ending under which it gives out names: shop.co.uk is a domain, co.uk is not. */
const SECOND = words("ac co com edu gob gov gouv ne net or org sch");

/** The name and the domain of an address, every way to write one mailbox made the same. Null for no address. */
function mailboxParts(email: string): { name: string; host: string } | null {
  const e = email.trim().normalize("NFC").toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return null;
  let name = e.slice(0, at);
  let host = e.slice(at + 1);
  if (!/[/?#%:]/.test(host)) {
    try {
      host = new URL(`http://${host}/`).hostname.replace(/\.$/, "") || host;
    } catch {
      /* not a host name a URL can hold: as typed */
    }
  }
  if (host === "googlemail.com") host = "gmail.com";
  if (PROTON.has(host)) host = "proton.me";
  for (const f of FASTMAIL) {
    const user = host.endsWith(`.${f}`) ? host.slice(0, -f.length - 1) : "";
    if (!user || user.includes(".")) continue; // x@a.b.fastmail.com may be a.b's, never surely b's: as typed
    name = user;
    host = f;
  }
  const plus = name.indexOf("+");
  if (plus > 0) name = name.slice(0, plus);
  if (host === "gmail.com") name = name.split(".").join("");
  if (host === "proton.me") name = name.replace(/[._-]/g, "") || name;
  return { name, host };
}

/**
 * One text for every way to write one mailbox that is known: lower case, without what follows a "+", the domain as DNS
 * has it, Gmail's and Proton's dots (and Proton's hyphens and underscores) and other domains, and Fastmail's
 * anything@name.fastmail.com (one name: x@a.b.fastmail.com stays as it is). Only counted and compared, never written
 * to. Changing a rule changes hashes: a migration then sets accounts.report_mailbox and unsubscribes.mailbox to NULL,
 * and a block kept under the old hash is lost.
 */
export function mailboxOf(email: string): string {
  const p = mailboxParts(email);
  return p ? `${p.name}@${p.host}` : email.trim().normalize("NFC").toLowerCase();
}
/** What report_blocks and the per-mailbox count keep: a hash, so the list can be checked for an address but not read. */
export const mailboxHash = (email: string): Promise<string> => sha256Hex(`genclass-mailbox:${mailboxOf(email)}`);

/**
 * The domain an address is at as its owner has it (mail.shop.example and shop.example are one), or null at a large mail
 * provider: there, one domain is many people.
 */
export function domainOf(email: string): string | null {
  const host = mailboxParts(email)?.host ?? "";
  if (!host || PROVIDERS.has(host)) return null;
  const l = host.split(".");
  return l.slice(l.length > 2 && l.at(-1)!.length === 2 && SECOND.has(l.at(-2)!) ? -3 : -2).join(".");
}
const domainKey = async (email: string): Promise<string | null> => {
  const d = domainOf(email);
  return d ? `h:${await sha256Hex(`genclass-mail-domain:${d}`)}` : null;
};

/** Whether the account's address may be written to, and why not. `email` is the address as the caller read it. */
export async function mailOf(db: D1Like, accountId: string, email: string | null): Promise<Mail> {
  const mail = (state: MailState, over: Partial<Mail> = {}): Mail => ({ state, confirmed: false, asked: null, stopped: null, every: null, legacy: false, ...over });
  if (!email) return mail("none");
  try {
    const r = await db
      .prepare(
        "SELECT email_verified, report_every, report_asked, report_stopped, (report_address IS NOT NULL AND report_address = lower(email)) AS yes, " +
          "(SELECT created FROM report_blocks WHERE hash = ?) AS blocked FROM accounts WHERE id = ? AND email = ?",
      )
      .bind(await mailboxHash(email), accountId, email)
      .first<{ email_verified: number; report_every: string | null; report_asked: string | null; report_stopped: string | null; yes: number; blocked: string | null }>();
    if (!r) return mail("unknown");
    // a typed address loses its confirmation with a stop; Google's word for an address stays
    const confirmed = !r.blocked && (Number(r.email_verified) === 1 || (Number(r.yes) === 1 && !r.report_stopped));
    const state: MailState = r.blocked ? "blocked" : r.report_stopped ? "stopped" : confirmed ? "ok" : "unconfirmed";
    return mail(state, { confirmed, asked: r.report_asked || null, stopped: r.report_stopped, every: r.report_every });
  } catch (e) {
    return notMigrated(e) ? mail("ok", { confirmed: true, legacy: true }) : mail("unknown");
  }
}

/**
 * The same question for an address that is on no account: the one on the Stripe customer of an account without an email
 * (src/stripe.ts trialReminder). Its buyer typed it on Stripe's form and Stripe does not ask the mailbox, so it can be
 * anyone's and proves as little as one typed here: blocked, unknown or unconfirmed, never ok.
 */
export async function mailOfTyped(db: D1Like, email: string): Promise<Pick<Mail, "state" | "confirmed">> {
  try {
    const blocked = await db.prepare("SELECT 1 AS x FROM report_blocks WHERE hash = ?").bind(await mailboxHash(email)).first();
    return { state: blocked ? "blocked" : "unconfirmed", confirmed: false };
  } catch (e) {
    return { state: notMigrated(e) ? "unconfirmed" : "unknown", confirmed: false };
  }
}

/**
 * Whether an email the account did not ask for, but that is not a report, may go to it (src/move.ts): the address is
 * proven, and its mailbox did not say "This wasn't me". Somebody whom Google vouched for and who stopped the reports
 * still hears that an app of theirs moved; a typed address that stopped them hears nothing.
 */
export const mayNotify = (m: Pick<Mail, "confirmed">): boolean => m.confirmed;

/** For the SQL of a sender that reads many accounts: the address of `a` (a table alias with its dot, or "") is proven and nobody stopped it. */
export const confirmedSql = (a = ""): string => `(${a}email_verified = 1 OR ${a}report_address = lower(${a}email)) AND ${a}report_stopped IS NULL`;

// --------------------------------------------------------------------------------------------- the link

/**
 * What a confirmation link holds: the account, when it was made (ms), a hash of the address it was sent to (the only one
 * it confirms), the hash of its mailbox (what "This wasn't me" keeps), and the signature over those four.
 */
export interface ConfirmLink {
  a: string;
  i: string;
  d: string;
  m: string;
  t: string;
}
const addressHash = async (email: string): Promise<string> => (await sha256Hex(`genclass-address:${email.trim().toLowerCase()}`)).slice(0, 32);
const signConfirm = (env: Pick<Env, "INTEGRATIONS_KEY">, l: Omit<ConfirmLink, "t">): Promise<string | null> => signLink(env, `confirm:${l.a}:${l.i}:${l.d}:${l.m}`);

/** The link that asks this account's address, made at `issued` (ms). Null without a key. */
export async function confirmLink(env: Pick<Env, "INTEGRATIONS_KEY">, accountId: string, email: string, issued: number): Promise<ConfirmLink | null> {
  const l = { a: accountId, i: String(issued), d: await addressHash(email), m: await mailboxHash(email) };
  const t = await signConfirm(env, l);
  return t ? { ...l, t } : null;
}
/** The link as its page and its forms take it. */
export const linkQuery = (l: ConfirmLink): string => new URLSearchParams({ a: l.a, i: l.i, d: l.d, m: l.m, t: l.t }).toString();

/** The link in these fields when this server made it, whatever became of its account since; else null. */
export async function readLink(env: Pick<Env, "INTEGRATIONS_KEY">, f: Record<string, unknown>): Promise<ConfirmLink | null> {
  const s = (k: string): string => (typeof f[k] === "string" ? (f[k] as string) : "");
  const l: ConfirmLink = { a: s("a"), i: s("i"), d: s("d"), m: s("m"), t: s("t") };
  if (!/^[A-Za-z0-9]{1,40}$/.test(l.a) || !/^\d{13}$/.test(l.i) || !/^[0-9a-f]{32}$/.test(l.d) || !/^[0-9a-f]{64}$/.test(l.m)) return null;
  return sameSignature(await signConfirm(env, l), l.t) ? l : null;
}
/** Whether a link was sent to this address, letter for letter (a +tag is another one: somewhere it is another mailbox). */
export const linkIsFor = async (l: ConfirmLink, email: string): Promise<boolean> => l.d === (await addressHash(email));
/** Whether a link is too old to confirm. "This wasn't me" has no end. */
export const linkEnded = (l: ConfirmLink, now: Date): boolean => now.getTime() - Number(l.i) >= CONFIRM_MS;

/**
 * The email: one of two fixed texts, with nothing the account's maker typed. `paused` is for the one an account gets at its
 * slot: most are from before typed addresses were asked, and their owner may have had reports until then. Pure.
 */
export function confirmEmail(o: { url: string; until: string; paused?: boolean }): { subject: string; text: string; html: string } {
  const why = o.paused
    ? "GenClass now sends reports and alerts only to confirmed email addresses. This address is on an account on genclass.dev and is not confirmed yet, so that account's reports and alerts are paused. If the account is yours, confirm the address and they are sent to you."
    : "This address was entered for an account on genclass.dev. If that account is yours, confirm the address and GenClass can send you its reports and alerts. Until then none are sent.";
  const link = `The link works until ${o.until}. After that, sign in at genclass.dev/account to have a new one sent.`;
  const not = `Not you? Open the same link and choose "This wasn't me": GenClass never writes to this address again.`;
  const text = [why, "", `Confirm your address: ${o.url}`, "", link, "", not, "", "GenClass, Inc. https://genclass.dev/privacy"].join("\n");
  const html =
    `<div style="font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">` +
    `<p style="margin:0 0 16px">${why}</p>` +
    `<p style="margin:0 0 20px"><a href="${esc(o.url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px">Confirm your address</a></p>` +
    `<p style="margin:0 0 12px;color:#444">${link}</p>` +
    `<p style="margin:0 0 12px;color:#444">${esc(not)}</p>` +
    `<p style="margin:0;color:#666">GenClass, Inc. · <a href="https://genclass.dev/privacy" style="color:#666">Privacy</a></p></div>`;
  return { subject: o.paused ? "GenClass reports are paused until you confirm your email address" : "Confirm your email address for GenClass", text, html };
}

// --------------------------------------------------------------------------------------------- asking

/** A count one email takes from: at most `cap` a UTC day and `month` in 30 days; `full` is what is answered past that. */
interface Count {
  key: string;
  cap: number;
  month: number;
  full: "limit" | "busy";
}

/** Takes one of a count's emails for today; false when the day's or the 30 days' limit is used up, or it cannot be counted. */
async function take(db: D1Like, { key, cap, month }: Count, now: Date): Promise<boolean> {
  try {
    const since = dayKey(new Date(now.getTime() - 30 * 86_400_000));
    const r = await db
      .prepare(
        "INSERT INTO report_confirm_sends (key, day, n) SELECT ?, ?, 1 WHERE (SELECT COALESCE(SUM(n), 0) FROM report_confirm_sends WHERE key = ? AND day > ?) < ? " +
          "ON CONFLICT (key, day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n",
      )
      .bind(key, dayKey(now), key, since, month, cap)
      .first<{ n: number }>();
    return !!r;
  } catch {
    return false;
  }
}
/** Takes one back that `key` took on the day of `at`. */
const give = (db: D1Like, key: string, at: Date): Promise<unknown> =>
  db.prepare("UPDATE report_confirm_sends SET n = n - 1 WHERE key = ? AND day = ? AND n > 0").bind(key, dayKey(at)).run().catch(() => undefined);

/**
 * Takes one from every count, or from none: "limit" when the account or the mailbox has had its emails, "busy" when the
 * domain has. None, so that pressing the button while the domain is busy does not use up the mailbox's few emails.
 */
async function takeAll(db: D1Like, counts: Count[], now: Date): Promise<"ok" | "limit" | "busy"> {
  for (const [i, c] of counts.entries()) {
    if (await take(db, c, now)) continue;
    for (const before of counts.slice(0, i)) await give(db, before.key, now);
    return c.full;
  }
  return "ok";
}

/** Whether somebody typed this mailbox at genclass.dev/unsubscribe ("we will not write to you again"). Throws when it cannot be read. */
async function onUnsubscribeList(db: D1Like, email: string): Promise<boolean> {
  const hash = await mailboxHash(email);
  try {
    const rows = (await db.prepare("SELECT email, mailbox FROM unsubscribes WHERE mailbox = ? OR mailbox IS NULL").bind(hash).all<{ email: string; mailbox: string | null }>()).results ?? [];
    for (const r of rows) if ((r.mailbox ?? (await mailboxHash(r.email))) === hash) return true;
    return false;
  } catch (e) {
    if (notMigrated(e)) return false; // no such list here (migration 0024)
    throw e;
  }
}

/**
 * sent; or why not: limit (this account or mailbox has had its emails for now), busy (its domain has), unsubscribed (on
 * genclass.dev/unsubscribe, and nobody pressed the button), blocked, confirmed (nothing to ask), already (asked before),
 * unavailable (no email, no key or no migration here), failed.
 */
export type Asked = "sent" | "limit" | "busy" | "unsubscribed" | "blocked" | "confirmed" | "already" | "unavailable" | "failed";

/**
 * Sends "confirm your address" to the account's address when it needs one. By itself GenClass sends one per account:
 * when the address is typed ("signup"), or at the account's next slot for one from before this existed ("slot", which
 * also tries again when an earlier try sent nothing). `again` is a person pressing the button.
 */
export async function askConfirm(env: Env, a: { id: string; email: string | null }, now: Date, how: "signup" | "slot" | "again"): Promise<Asked> {
  const db = env.DB;
  if (!db || !env.EMAIL || !a.email) return "unavailable";
  const issued = now.getTime();
  const l = await confirmLink(env, a.id, a.email, issued);
  if (!l) return "unavailable";
  const m = await mailOf(db, a.id, a.email);
  if (m.legacy || m.state === "unknown" || m.state === "none") return "unavailable";
  if (m.state === "blocked") return "blocked";
  if (m.state === "ok") return "confirmed";
  const iso = now.toISOString();
  const own: Count = { key: `a:${a.id}`, cap: CONFIRM_DAILY_CAP, month: 31 * CONFIRM_DAILY_CAP, full: "limit" };
  let claimed = false;
  // no email went out by itself: '' leaves it to the button (and no page says an email went out)
  const giveUp = (): Promise<unknown> => db.prepare("UPDATE accounts SET report_asked = '' WHERE id = ? AND report_asked = ?").bind(a.id, iso).run();
  // or NULL has a later slot try again, until the account's own count says it had its tries
  const later = (): Promise<unknown> =>
    db
      .prepare("UPDATE accounts SET report_asked = CASE WHEN (SELECT COALESCE(SUM(n), 0) FROM report_confirm_sends WHERE key = ? AND day > ?) < ? THEN NULL ELSE '' END WHERE id = ? AND report_asked = ?")
      .bind(own.key, dayKey(new Date(issued - 30 * 86_400_000)), CONFIRM_TRIES, a.id, iso)
      .run();
  try {
    if (how !== "again") {
      if (m.state !== "unconfirmed") return "already";
      // claimed before it is sent: two runs that overlap never ask twice
      if (!(await db.prepare("UPDATE accounts SET report_asked = ? WHERE id = ? AND report_asked IS NULL RETURNING id").bind(iso, a.id).first())) return "already";
      claimed = true;
    }
    // they asked not to be written to: nothing by itself, and one email when the account asks for it
    const listed = await onUnsubscribeList(db, a.email);
    if (listed && how !== "again") {
      await giveUp();
      return "unsubscribed";
    }
    const counts: Count[] = [own, { key: `m:${l.m}`, cap: listed ? 1 : CONFIRM_DAILY_CAP, month: listed ? 1 : CONFIRM_MONTH_CAP, full: "limit" }];
    // not for an older account's first question at its slot: a new account cannot get one, and the hourly run spreads
    // them. A later try counts: it can be a sign-up whose email failed, and signing up while sending is down is no way
    // around the limit
    const domain = how === "slot" && !(await db.prepare("SELECT 1 AS x FROM report_confirm_sends WHERE key = ? AND n > 0 LIMIT 1").bind(own.key).first()) ? null : await domainKey(a.email);
    if (domain) counts.push({ key: domain, cap: CONFIRM_DOMAIN_CAP, month: CONFIRM_DOMAIN_MONTH_CAP, full: "busy" });
    const took = await takeAll(db, counts, now);
    if (took !== "ok") {
      if (how === "signup") await giveUp();
      if (how === "slot") {
        await take(db, own, now); // a try, so that a mailbox that stays full does not keep the account in the queue
        await later();
      }
      return took;
    }
    const origin = (env.AUTH_ORIGIN || env.DASHBOARD_ORIGIN || "https://genclass.dev").replace(/\/+$/, "");
    const mail = confirmEmail({ url: `${origin}/account/report/confirm?${linkQuery(l)}`, until: new Date(issued + CONFIRM_MS).toISOString().slice(0, 10), paused: how === "slot" });
    try {
      await env.EMAIL.send({ to: a.email, from: FROM, subject: mail.subject, html: mail.html, text: mail.text, replyTo: REPLY_TO, headers: { "X-GenClass-Report": "confirm" } });
    } catch (e) {
      const code = e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code).slice(0, 40) : "error";
      console.log(`report: the confirmation email was not sent (${code})`);
      // the mailbox got nothing, so its count and its domain's stay as they were; the account's own keeps the try
      for (const c of counts) if (c !== own) await give(db, c.key, now);
      if (how !== "again") await later();
      return "failed";
    }
    if (how === "again") await db.prepare("UPDATE accounts SET report_asked = ? WHERE id = ?").bind(iso, a.id).run();
    return "sent";
  } catch {
    // the database failed after the claim and before the email: a try too
    if (claimed) {
      await take(db, own, now);
      await later().catch(() => undefined);
    }
    return "failed";
  }
}

// --------------------------------------------------------------------------------------------- the mailbox's answers

/**
 * The mailbox said yes, from an email made at `issued` (ms): the account's emails may come. After a stop they start
 * again on the default schedule; a schedule the account chose itself stays, 'off' too. False when a stop is newer than
 * the email, or it could not be saved. `next` gives the first slot of a schedule.
 */
export async function confirmAddress(db: D1Like, a: { id: string; email: string }, issued: number, next: (every: string | null) => string | null, now: Date): Promise<boolean> {
  const m = await mailOf(db, a.id, a.email);
  if (m.legacy || (m.state !== "unconfirmed" && m.state !== "stopped" && m.state !== "ok")) return false;
  if (m.state === "ok") return true;
  const every = m.stopped ? null : m.every;
  try {
    const r = await db
      .prepare(
        "UPDATE accounts SET report_address = lower(email), report_every = ?, report_alerts = CASE WHEN report_stopped IS NULL THEN report_alerts ELSE 1 END, report_next = ?, " +
          "report_asked = COALESCE(report_asked, ?), report_stopped = NULL WHERE id = ? AND email = ? AND (report_stopped IS NULL OR report_stopped <= ?) RETURNING id",
      )
      .bind(every, next(every), now.toISOString(), a.id, a.email, new Date(issued).toISOString())
      .first();
    if (!r) return false;
    // somebody is there: a company whose people all confirm never meets its domain's limit
    const domain = await domainKey(a.email);
    if (domain) await give(db, domain, new Date(issued));
    return true;
  } catch {
    return false;
  }
}

/**
 * The mailbox stopped the emails (a link in one of them): reports and alerts off, and no session can turn them on
 * again. A typed address loses its confirmation. "legacy" when migration 0045 is not applied, and then nothing is saved.
 */
export async function stopEmails(db: D1Like, accountId: string, now: Date): Promise<"ok" | "legacy" | "failed"> {
  try {
    await db
      .prepare("UPDATE accounts SET report_every = 'off', report_alerts = 0, report_next = NULL, report_stopped = ?, report_address = CASE WHEN email_verified = 1 THEN report_address ELSE NULL END WHERE id = ?")
      .bind(now.toISOString(), accountId)
      .run();
    return "ok";
  } catch (e) {
    return notMigrated(e) ? "legacy" : "failed";
  }
}

/** The accounts with this mailbox, however each writes it, that `rule` (SQL over accounts) picks. */
async function accountsAt(db: D1Like, mailbox: string, rule = "1 = 1"): Promise<{ id: string; email: string }[]> {
  const rows =
    (await db.prepare(`SELECT id, email, report_mailbox AS mailbox FROM accounts WHERE (report_mailbox = ? OR report_mailbox IS NULL) AND email IS NOT NULL AND ${rule}`).bind(mailbox).all<{ id: string; email: string; mailbox: string | null }>()).results ?? [];
  const out: { id: string; email: string }[] = [];
  for (const r of rows) if ((r.mailbox ?? (await mailboxHash(r.email))) === mailbox) out.push(r);
  return out;
}

/**
 * "This wasn't me", from a link: nobody writes to its mailbox again. The hash first (it alone decides: mailOf), then every
 * account with that mailbox stops. They keep report_address, so the page can still name the ones that were confirmed.
 */
export async function blockMailbox(db: D1Like, l: ConfirmLink, now: Date): Promise<boolean> {
  try {
    await db.prepare("INSERT OR IGNORE INTO report_blocks (hash, created) VALUES (?, ?)").bind(l.m, now.toISOString()).run();
  } catch {
    return false;
  }
  try {
    const ids = (await accountsAt(db, l.m)).map((a) => a.id);
    await db
      .prepare("UPDATE accounts SET report_every = 'off', report_alerts = 0, report_next = NULL, report_stopped = COALESCE(report_stopped, ?) WHERE id IN (SELECT value FROM json_each(?))")
      .bind(now.toISOString(), JSON.stringify(ids))
      .run();
  } catch {
    /* each leaves the hourly run's queue at its slot (src/report-sweep.ts), and nothing is sent to it before that */
  }
  return true;
}

/** Whether the mailbox said "This wasn't me", for a link whose account is gone. */
export async function isBlocked(db: D1Like, mailbox: string): Promise<boolean> {
  try {
    return !!(await db.prepare("SELECT 1 AS x FROM report_blocks WHERE hash = ?").bind(mailbox).first());
  } catch {
    return false;
  }
}

/**
 * The addresses of other accounts at a link's mailbox, each as that account writes it. "This wasn't me" stops their emails
 * too, so the page names them: `emailed` before the button (emails go to them now), `proven` after it (Google vouched for
 * the address, or its mailbox confirmed it and never unsubscribed).
 */
export async function othersAt(db: D1Like, l: ConfirmLink, which: "emailed" | "proven"): Promise<string[]> {
  try {
    const rows = await accountsAt(db, l.m, which === "emailed" ? confirmedSql() : "(email_verified = 1 OR report_address = lower(email))");
    return [...new Set(rows.filter((r) => r.id !== l.a).map((r) => r.email))];
  } catch {
    return [];
  }
}

/** The hourly run: gives rows from before migration 0045, and new accounts, the hash of their mailbox. */
export async function fillMailboxes(db: D1Like): Promise<void> {
  for (const [table, key, column] of [["accounts", "id", "report_mailbox"], ["unsubscribes", "email", "mailbox"]]) {
    try {
      const rows = (await db.prepare(`SELECT ${key} AS k, email FROM ${table} WHERE ${column} IS NULL AND email IS NOT NULL LIMIT ${FILL_ROWS}`).all<{ k: string; email: string }>()).results ?? [];
      if (!rows.length) continue;
      const hashes = await Promise.all(rows.map((r) => mailboxHash(r.email)));
      await db.batch(rows.map((r, i) => db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).bind(hashes[i], r.k)));
    } catch {
      /* the next run tries again; readers work the hash out themselves until then */
    }
  }
}

/** The daily sweep: counts past their 30 days go; the blocked mailboxes stay. Nothing before migration 0045. */
export async function confirmRetention(db: D1Like, now: Date): Promise<void> {
  await db
    .prepare("DELETE FROM report_confirm_sends WHERE day < ?")
    .bind(dayKey(new Date(now.getTime() - 31 * 86_400_000)))
    .run()
    .catch(() => undefined);
}
