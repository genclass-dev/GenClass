// Where a new account came from (migration 0041; the owner, 2026-12-08): genclass.dev's admin page counts, per link
// or linking site, how many people signed up, connected an app and were still sending data 14 days later.
//
// Two values, both optional:
// - a tag: ?src=<tag> on the address of an entry page (or the standard utm_source; src wins), lower-cased, TAG_RE or
//   dropped;
// - a host: ?from=<host>, the host name of the site that linked to genclass.dev (the site's public script reads it
//   from document.referrer and adds it to its links to /signup, /start and /login), lower-cased, HOST_RE and a dot,
//   or dropped.
//
// Invariants:
// - Read from a request only on the entry pages (/signup, /login, /start) and on the requests those pages make, and
//   carried to the request that makes the account: in the pages' links and JSON bodies, and in the single-use
//   `challenges` row a passkey, Google or GitHub sign-up already keeps. No cookie is set for it.
// - Written once, by recordSource, right after the account's row is made and for that row only: never for an account
//   that already exists, never changed afterwards (the UPDATE names the new id and fills empty columns only).
// - A request with Sec-GPC: 1 gives nothing (querySource, bodySource) and stores nothing (recordSource), "cli" too.
// - A sign-up the genclass command started (its `next` is the device page) with no tag stores the tag "cli".
// - Never shown to the account or to anyone else: no page, API answer, report or export reads these columns. Only
//   genclass.dev's admin page does (the site worker, read-only). Deleted with the account's row.
// - The write is its own statement and its failure is swallowed: a database without migration 0041 still makes
//   accounts, and keeps no source until the migration is applied.

import type { D1Like } from "./dashboard.js";

/** A tag: lower case, 1 to 40 characters, a letter or a digit first. */
export const TAG_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
/** A host name: lower case, at most 80 characters, a letter or a digit at both ends. It must also contain a dot. */
export const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,78}[a-z0-9])?$/;
/** The tag of a sign-up the genclass command started, when the flow carried no tag of its own. */
export const CLI_TAG = "cli";

/** What a sign-up carries to the request that makes its account: a tag and a host, each validated or null. */
export interface SignupSource {
  src: string | null;
  from: string | null;
}

/** Neither value. */
export const NO_SOURCE: SignupSource = Object.freeze({ src: null, from: null });

/** A tag, lower-cased, when it matches TAG_RE; else null. */
export function sourceTag(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const s = v.toLowerCase();
  return TAG_RE.test(s) ? s : null;
}

/** A host name, lower-cased, when it matches HOST_RE and contains a dot; else null. */
export function sourceHost(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 80) return null;
  const s = v.toLowerCase();
  return HOST_RE.test(s) && s.includes(".") ? s : null;
}

/** The browser sent Global Privacy Control (Sec-GPC: 1). */
export const gpc = (req: Request): boolean => (req.headers.get("sec-gpc") ?? "").trim() === "1";

/** The two values of anything that held them (a JSON body, a stored row's data), each validated again. */
export function cleanSource(v: { src?: unknown; from?: unknown } | null | undefined): SignupSource {
  return { src: sourceTag(v?.src), from: sourceHost(v?.from) };
}

/** The values on an entry page's address: `src` (else `utm_source`) and `from`. Nothing under Global Privacy Control. */
export function querySource(req: Request, q: URLSearchParams): SignupSource {
  if (gpc(req)) return NO_SOURCE;
  return cleanSource({ src: q.get("src") || q.get("utm_source"), from: q.get("from") });
}

/** The values a page sent on in a JSON body (`src`, `from`). Nothing under Global Privacy Control. */
export function bodySource(req: Request, body: Record<string, unknown>): SignupSource {
  return gpc(req) ? NO_SOURCE : cleanSource(body);
}

/** The values as query parameters for a link (`src=<tag>&from=<host>`, only the ones there are); "" for none. */
export function sourceParams(s: SignupSource | null | undefined): string {
  const out = new URLSearchParams();
  if (s?.src) out.set("src", s.src);
  if (s?.from) out.set("from", s.from);
  return out.toString();
}

/** sourceParams for an href in a page: the separator escaped (the values hold only a-z, 0-9, ".", "_" and "-"). */
export const sourceHref = (s: SignupSource | null | undefined): string => sourceParams(s).replace(/&/g, "&amp;");

/** A sign-in the genclass command started: it goes on to the device page (GET /login/device?code=...). */
export const fromCli = (next: string | null | undefined): boolean => !!next && /^\/login\/device(?:\?|$)/.test(next);

/**
 * Keep where the account just made came from. Call it once, right after the account's row is inserted, with the
 * request that made it. `cli`: the sign-up began from the command line, so it is "cli" when it has no tag. Stores
 * nothing for a request with Sec-GPC: 1, or when there is nothing to store. Never throws.
 */
export async function recordSource(db: D1Like, req: Request, accountId: string, s: SignupSource | null | undefined, cli = false): Promise<void> {
  if (gpc(req)) return;
  const { src, from } = cleanSource(s);
  const tag = src ?? (cli ? CLI_TAG : null);
  if (!tag && !from) return;
  try {
    await db.prepare("UPDATE accounts SET source = ?, source_host = ? WHERE id = ? AND source IS NULL AND source_host IS NULL").bind(tag, from, accountId).run();
  } catch {
    /* a database without migration 0041: the account is made, no source is kept */
  }
}
