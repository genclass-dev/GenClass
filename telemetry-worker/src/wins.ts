// What went well on an app: the good half of "To fix / Going well" (the owner's request, 2026-12-23). Where visits came
// from by name (ChatGPT, Google), the pages that mean a purchase, a sign-up, a form or a key feature, how many visits
// reached them, and the few sentences the dashboard, the email report and the genclass command all show.
//
// Invariants:
// - One place writes the words and the numbers (goodNews): the dashboard, the email and the command print them as they
//   are and compute nothing a second way.
// - Never padded: at most MAX_ITEMS good things, each counted. With none, `empty` says so in one line.
// - A page is a win only after the app's owner said so (projects.wins). A guess (guessWins) is a question on the
//   dashboard, never a number. The guess reads page addresses only; it diagnoses nothing and feeds no decision.
// - It counts visits, never people: "9 purchases" is nine visits that reached the page the owner named. A visit is
//   described by its source, its country and whether the browser had been here before, never by who it was. A
//   utm_source that looks like an e-mail address without its @, a sentence, or an IP address, is nobody's source.
// - What a visitor's link says (a host, a utm value) is counted and named, never advised: "Do more with X" is said only
//   of places on the lists below and of one plain word, which is how an owner names a campaign.
// - Visits' pages are matched with instr, never LIKE or GLOB: D1 refuses a pattern over 50 bytes, and one long page
//   would take every other number down with it.
// - A percentage only from PERCENT_MIN visits on both sides; below that, plain differences. No comparison when the
//   period before was not counted whole. The period now ends in a day that is not over, so the one before is cut to the
//   same length: a steady app is never told that its visits fell.
// - Past the day's limit of visits (src/rows.ts) some have no row: what was reached is then said as "at least", and
//   nothing is compared.
// - Visits are kept 90 days: what a year's numbers say of wins is said of the last 90 days.
// - "4 of them made a purchase" is said of a source only when every one of its visits is a row that kept its source.
// - A payment or sign-in page is never where a visit came from: people pass through it (RETURN_HOSTS).
// - Reads never throw: a database without migration 0047 answers with no wins.

import { json, readCapped } from "./http.js";
import { funnelStep, RETENTION_DAYS, stepMatch, type D1Like, type Range, type Stats } from "./dashboard.js";
import { pageAsSent } from "./names.mjs";
import { guessKind, sellsOf, TELLING } from "./win-guess.js";

export type WinKind = "purchase" | "signup" | "form" | "key";
/** In the order they matter. */
export const WIN_KINDS: readonly WinKind[] = ["purchase", "signup", "form", "key"];
export interface WinPage {
  kind: WinKind;
  /** A route as the dashboard keys them; one ending in "*" matches every route that starts with what comes before it. */
  step: string;
  /** What the owner calls it ("Export"); a key feature's name, else left out. */
  name?: string;
}
export interface WinConfig {
  pages: WinPage[];
  /** Guesses the owner turned down. */
  no: string[];
}
export const MAX_WIN_PAGES = 8;
export const MAX_ITEMS = 2;
/** Both periods need this many before a change is a percentage. */
export const PERCENT_MIN = 30;
/** The round numbers told once each (src/milestones.ts). */
export const STEPS = [1, 10, 100, 1000] as const;
/** Fewer visits than this in a period: counts, firsts and one next step. */
export const SMALL = 30;
const NAME_MAX = 40;
const NO_MAX = 40;

// --------------------------------------------------------------------------------------------- where a visit came from

/** AI assistants by the hosts they are opened on and the utm_source values they add (or have added). */
const AI: readonly (readonly [string, RegExp])[] = [
  ["ChatGPT", /^(chatgpt\.com|chat\.openai\.com|openai\.com|com\.openai\.chatgpt|chatgpt|openai)$/],
  ["Perplexity", /^(perplexity\.ai|ai\.perplexity\.app|ai\.perplexity\.app\.android|pplx\.ai|perplexity)$/],
  ["Claude", /^(claude\.ai|com\.anthropic\.claude|claude)$/],
  ["Gemini", /^(gemini\.google\.com|bard\.google\.com|com\.google\.android\.apps\.bard|gemini)$/],
  ["Copilot", /^(copilot\.microsoft\.com|copilot\.cloud\.microsoft|copilot\.com|copilot)$/],
  ["Grok", /^(grok\.com|x\.ai|grok)$/],
  ["DeepSeek", /^(deepseek\.com|chat\.deepseek\.com|deepseek)$/],
  ["Meta AI", /^(meta\.ai)$/],
  ["Mistral", /^(chat\.mistral\.ai|mistral\.ai)$/],
  ["You.com", /^(you\.com)$/],
  ["Phind", /^(phind\.com)$/],
  ["Duck.ai", /^(duck\.ai)$/],
  ["Poe", /^(poe\.com)$/],
  ["Kimi", /^(kimi\.com)$/],
];
const SEARCH: readonly (readonly [string, RegExp])[] = [
  ["Google", /^(google(\.[a-z]{2,3}){1,2}|com\.google\.android\.googlequicksearchbox|google)$/],
  ["Bing", /^(bing\.com|cn\.bing\.com|bing)$/],
  ["DuckDuckGo", /^(duckduckgo\.com|html\.duckduckgo\.com)$/],
  ["Yahoo", /^([a-z]{2}\.)?(search\.)?yahoo\.com$/],
  ["Brave Search", /^search\.brave\.com$/],
  ["Ecosia", /^ecosia\.org$/],
  ["Yandex", /^(yandex\.(ru|com)|ya\.ru)$/],
  ["Baidu", /^(m\.)?baidu\.com$/],
];
const PLACES: readonly (readonly [string, RegExp])[] = [
  ["Reddit", /^((old|new|out|m|np)\.)?reddit\.com$|^com\.reddit\.frontpage$|^reddit$/],
  ["X", /^(t\.co|x\.com|(mobile\.)?twitter\.com|com\.twitter\.android|twitter|x)$/],
  ["LinkedIn", /^((l\.|m\.)?linkedin\.com|lnkd\.in|com\.linkedin\.android|linkedin)$/],
  ["Facebook", /^((l|lm|m|web)\.)?facebook\.com$|^fb\.com$|^(facebook|fb)$/],
  ["Instagram", /^(l\.)?instagram\.com$|^(instagram|ig)$/],
  ["Hacker News", /^(news\.ycombinator\.com|hackernews|hn)$/],
  ["YouTube", /^((m\.)?youtube\.com|youtu\.be|youtube)$/],
  ["TikTok", /^(tiktok\.com|tiktok)$/],
  ["Product Hunt", /^(producthunt\.com|producthunt)$/],
  ["GitHub", /^(github\.com|github)$/],
  ["Discord", /^(discord\.com|discordapp\.com|discord)$/],
  ["Threads", /^(l\.)?threads\.(net|com)$/],
  ["Bluesky", /^(bsky\.app|go\.bsky\.app)$/],
  ["Pinterest", /^pinterest\.com$/],
  ["Gmail", /^(mail\.google\.com|com\.google\.android\.gm)$/],
];
/**
 * Pages people pass through and come back from: payment providers and sign-in pages, by name or by their first label
 * (auth.acme.com for app.acme.com). A runtime up to 0.3.3 opens a new visit when someone comes back from one, with that
 * page as its source, which is not where they came from.
 */
export const RETURN_HOSTS =
  /^(auth|login|signin|sso|accounts|checkout|pay|secure)\.|^appleid\.apple\.com$|(^|\.)(stripe\.com|paypal\.com|paypalobjects\.com|klarna\.com|afterpay\.com|affirm\.com|sezzle\.com|shop\.app|paddle\.com|lemonsqueezy\.com|polar\.sh|gumroad\.com|squareup\.com|square\.link|adyen\.com|mollie\.com|razorpay\.com|checkout\.com|3dsecure\.io|paystack\.com|gocardless\.com|moneris\.com|authorize\.net|payu\.(com|in)|sumup\.com|commerce\.coinbase\.com|mercadopago\.(com(\.[a-z]{2})?|cl)|chargebee\.com|onfastspring\.com|auth0\.com|okta\.com|onelogin\.com|kinde\.com|amazoncognito\.com|b2clogin\.com|clerk\.accounts\.dev|accounts\.dev|supabase\.co|firebaseapp\.com|workos\.com)$/;
/**
 * Sites that people come from and also sign in with, on the same host. From a runtime that opens a second visit on the
 * way back (dashboard.ts interactions), a returning browser from one is taken for a sign-in. The runtime's ALSO_SIGN_IN,
 * without the addresses that only links in posts have (l.facebook.com).
 */
export const SIGN_IN_TOO = /^(?!lm?\.)(.+\.)?(github\.com|gitlab\.com|bitbucket\.org|discord\.com|facebook\.com|linkedin\.com|x\.com|twitter\.com|slack\.com|twitch\.tv|spotify\.com)$/;
/** The source of a visit no person made: a crawler or a script. It is counted as a visit and reaches no win. */
export const AUTOMATED = "(automated)";
/** Where mail is read: a tagged link opened there is the newsletter's, whatever its tag. */
const MAIL = /^(mail|webmail|outlook)\.|^com\.google\.android\.gm$/;

export interface SourceName {
  name: string;
  /** "ai": an assistant; "search": a search engine; "place": anywhere else. */
  kind: "ai" | "search" | "place";
}

/** A source on the lists above. */
function listed(k: string): SourceName | null {
  for (const [name, re] of AI) if (re.test(k)) return { name, kind: "ai" };
  for (const [name, re] of SEARCH) if (re.test(k)) return { name, kind: "search" };
  for (const [name, re] of PLACES) if (re.test(k)) return { name, kind: "place" };
  return null;
}
/** A campaign's name of more words than this is a sentence: anyone can put one in a link, so it is counted and not said. */
const SOURCE_WORDS = 4;
/** A source by the name people know it by; null for a direct visit, an unknown one, an address made of numbers, a sentence, or a page people only pass through. */
export function sourceName(key: string | null | undefined): SourceName | null {
  const k = (key ?? "").trim().toLowerCase().replace(/^www\./, "");
  if (!k || k.startsWith("(") || RETURN_HOSTS.test(k) || /^[\d.]+$/.test(k)) return null;
  if (!k.includes(".") && k.split(/[ _+-]+/).filter(Boolean).length > SOURCE_WORDS) return null;
  return listed(k) ?? { name: k, kind: "place" };
}
/**
 * A utm_source that may name a visit's source. One with a dot that is on no list may be an e-mail address: the runtime
 * takes the "@" out, so "jane.doe@gmail.com" arrives as "jane.doegmail.com".
 */
const namesSource = (utm: string): boolean => !utm.includes(".") || !!listed(utm.replace(/^www\./, ""));

/**
 * What a visit's row keeps as its source. The utm_source first: ChatGPT's links often arrive with it and no referrer,
 * and a newsletter opened in a mail site is the newsletter, also when its tag cannot be said (namesSource). Then the
 * referring host; "(direct)" when there is neither.
 */
export function sourceKey(ref: string | undefined, utmSource: string | undefined): string {
  if (utmSource && namesSource(utmSource)) return utmSource;
  return ref && !(utmSource && MAIL.test(ref)) ? ref : "(direct)";
}
/** Whether a source is one of the app's own addresses: acme.com for app.acme.com is not a place people come from. */
export const ownHost = (hosts: readonly string[], k: string): boolean =>
  k.includes(".") && hosts.map((h) => h.toLowerCase().replace(/^www\./, "")).some((h) => h === k || h.endsWith(`.${k}`) || k.endsWith(`.${h}`));

/** "Canada" for "CA"; null when there is no such country. */
export function countryName(code: string | null | undefined): string | null {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  try {
    const n = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(code);
    if (!n) return null;
    return /^(AE|BS|CD|CF|CG|DO|FK|GB|GM|KM|KY|MH|MP|MV|NL|PH|SB|SC|TC|UM|US|VG|VI)$/.test(code) ? `the ${n}` : n;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------------------------- the pages that mean a win

/** A page a visit keeps the first 100 characters of (dashboard.ts visitRoute): others may share them. */
const tooLong = (step: string): boolean => step.replace(/\*$/, "").length >= 100;

/** Check what the dashboard sent: the cleaned pages and refusals, or why it was refused. */
export function cleanWins(v: unknown): WinConfig | { error: string } {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!o || !Array.isArray(o.pages)) return { error: "wins must be { pages: [{ kind, step }] }" };
  if (o.pages.length > MAX_WIN_PAGES) return { error: `at most ${MAX_WIN_PAGES} pages` };
  const pages: WinPage[] = [];
  for (const raw of o.pages) {
    const x = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    if (!WIN_KINDS.includes(x.kind as WinKind)) return { error: "a page is a purchase, a sign-up, a form or a key feature" };
    const step = funnelStep(x.step);
    if (!step) return { error: `not a page: ${String(x.step ?? "").slice(0, 60)} (a page starts with /)` };
    // a name that ends in a number is kept as /:id like every other such page: its visits cannot be told apart. An
    // order's own page (/orders/AbC123xyz) is one of those pages, and /orders/:id is what its owner means
    const last = String(x.step).trim().replace(/[?#].*$/, "").replace(/\/$/, "").split("/").pop()!;
    if (step.replace(/\/$/, "").endsWith("/:id") && last !== ":id" && (/^[a-z]{3,}[-_]?v?\d{1,4}$/i.test(last) || last.split(/[-_]/).filter((w) => /^[a-z]{3,}$/i.test(w)).length >= 2))
      return { error: `${last.slice(0, 60)} ends in a number or a code, so GenClass counts it with every other page like that. Use a page with a name of its own` };
    if (tooLong(step)) return { error: `${String(x.step).trim().slice(0, 60)} is too long: GenClass counts it with every other page that starts the same. Use a page with a shorter address` };
    // "/*" is every page: every visit would be a purchase
    if (step === "/*" || (step === "/" && x.kind !== "key")) return { error: `${step === "/" ? "the home page" : "every page"} cannot mean that` };
    if (pages.some((p) => bare(p.step) === bare(step))) continue;
    // eslint-disable-next-line no-control-regex
    const name = typeof x.name === "string" ? x.name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX).replace(/[.\s]+$/, "") : "";
    pages.push({ kind: x.kind as WinKind, step, ...(name ? { name } : {}) });
  }
  const no = [...new Set((Array.isArray(o.no) ? o.no : []).map(funnelStep).filter((s): s is string => !!s))].filter((s) => !pages.some((p) => bare(p.step) === bare(s))).slice(-NO_MAX);
  return { pages, no };
}

/** The pages stored for an app (projects.wins); none when it has none or they cannot be read. */
export function parseWins(raw: unknown): WinConfig {
  if (typeof raw === "string" && raw) {
    try {
      const c = cleanWins(JSON.parse(raw));
      if (!("error" in c)) return c;
    } catch {
      /* unreadable: none */
    }
  }
  return { pages: [], no: [] };
}

/**
 * PUT .../wins with `{ wins: { pages: [{ kind, step, name? }], no: [step] } }` (application/json, at most 4 KB): replace
 * the app's pages. Shared by the private link and account mode, which authenticate first. `look` runs before they are
 * stored and once they are (src/milestones.ts lookAround: what the old pages reached is news, what the new ones already
 * had is not).
 */
export async function putWins(request: Request, db: D1Like, token: string, look?: { before: () => Promise<unknown>; saved: () => Promise<unknown> }): Promise<Response> {
  const ct = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct !== "application/json") return json(415, { ok: false, error: "content-type must be application/json" });
  const raw = await readCapped(request, 4096);
  if (raw === null) return json(413, { ok: false, error: "body too large" });
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json(400, { ok: false, error: "invalid JSON" });
  }
  const c = cleanWins((body as { wins?: unknown } | null)?.wins);
  if ("error" in c) return json(400, { ok: false, error: c.error });
  await look?.before().catch(() => undefined);
  await db.prepare("UPDATE projects SET wins = ? WHERE token = ?").bind(c.pages.length || c.no.length ? JSON.stringify(c) : null, token).run();
  await look?.saved().catch(() => undefined);
  return json(200, { ok: true, wins: c });
}

export interface WinGuess {
  kind: WinKind;
  step: string;
  /** Page views of it in the period. */
  views: number;
}

/** The pages worth asking the owner about, the kinds that matter most first, then the most viewed; none already answered. */
export function guessWins(routes: readonly { key: string; count: number }[], c: WinConfig, max = 3): WinGuess[] {
  const { shop, pays } = sellsOf(routes.map((r) => r.key));
  // a shop whose orders end on a page of their own: its bare /thank-you is the contact form's
  const ordered = routes.some((r) => guessKind(r.key, false) === "purchase" || (shop && /:id\/?$/.test(r.key) && guessKind(r.key, true) === "purchase"));
  const taken = [...c.pages.map((p) => p.step), ...c.no];
  const out: WinGuess[] = [];
  for (const { key, count } of routes) {
    const step = funnelStep(key);
    if (!step || tooLong(step) || taken.some((t) => reaches(t, step))) continue;
    const kind = guessKind(step, shop && (!ordered || /:id\/?$/.test(step)), pays);
    if (!kind) continue;
    // the same page with and without its last slash
    const twin = out.find((g) => bare(g.step) === bare(step));
    if (twin) twin.views += count;
    else out.push({ kind, step, views: count });
  }
  return out.sort((a, b) => WIN_KINDS.indexOf(a.kind) - WIN_KINDS.indexOf(b.kind) || b.views - a.views || a.step.localeCompare(b.step)).slice(0, max);
}

// --------------------------------------------------------------------------------------------- counting

/** The purchase pages as one, the sign-up pages as one, the forms as one, and each key feature on its own. */
export interface WinGroup {
  kind: WinKind;
  steps: string[];
  name: string | null;
}
export function groupsOf(pages: readonly WinPage[]): WinGroup[] {
  const out: WinGroup[] = [];
  for (const kind of WIN_KINDS) {
    const of = pages.filter((p) => p.kind === kind);
    if (kind === "key") out.push(...of.map((p) => ({ kind, steps: [p.step], name: p.name ?? null })));
    else if (of.length) out.push({ kind, steps: of.map((p) => p.step), name: null });
  }
  return out;
}

export interface WinCount extends WinGroup {
  /** Visits that started in the period and reached one of the pages. */
  count: number;
  /** The same over as long a time before it; null when that was not counted whole. */
  previous: number | null;
  /** The latest visit that reached it in the period. */
  latest?: WinVisit;
}
/** One visit that reached a win. */
export interface WinVisit {
  kind: WinKind;
  name: string | null;
  step: string;
  /** When the visit was last seen. */
  at: string;
  source: string | null;
  country: string | null;
  again: boolean | null;
  /** The visit in words (whoOf). */
  who: string;
  /** Its recording, when exactly one fits (winRecordings). */
  rec?: string;
}
export interface WinStats {
  /** What the owner confirmed and turned down. */
  config: WinConfig;
  /** Pages to ask the owner about. */
  guesses: WinGuess[];
  counts: WinCount[];
  /** The latest visits that reached a win, newest first (at most RECENT). */
  recent: WinVisit[];
  /** Named sources, most visits first: how many visits, and how many of those reached the first of `counts` (null: not known of all of them). */
  sources: { name: string; kind: SourceName["kind"]; count: number; wins: number | null }[];
  /** The first visit counted at all (visits are kept 90 days); null: visitor analytics never counted one. */
  first: string | null;
  /** Whether the period before was counted whole, so that a comparison means something. */
  comparable: boolean;
  /** Visits in the period before, over as long a time as has passed in this one; null when it was not counted whole. */
  before: number | null;
  /** Visits counted from the biggest place that `sources` leaves out, because how many of them came from there is not known. */
  unsaid?: number;
  /** The period is longer than visits are kept: `counts`, `recent` and `sources[].wins` are of the last 90 days. */
  capped: boolean;
  /** Milestones reached in the period (src/milestones.ts): "purchase:1", "source:ChatGPT". */
  reached: string[];
}
export const RECENT = 10;

const rowsOf = (r: unknown) => ((r as { results?: Record<string, unknown>[] } | undefined)?.results ?? []) as Record<string, unknown>[];
const num = (v: unknown): number => Number(v) || 0;

/** A page without its last slash: a site answers on both, and a visit keeps the one it was on. */
const bare = (step: string): string => (step.length > 1 && step.endsWith("/") ? step.slice(0, -1) : step);
/** Whether a visit to `route` reached `step`; a step ending in "*" is every page under it. In either spelling (dashboard.ts stepMatch). */
export const reaches = (step: string, route: string): boolean => {
  const s = pageAsSent(step), r = pageAsSent(route);
  return s.endsWith("*") ? r.startsWith(s.slice(0, -1)) : bare(s) === bare(r);
};

/** A visit's route list without the page it began on, when that was a tab opened again (dashboard.ts OLD_TAB). */
const REACHED = "CASE WHEN substr(routes, 1, 1) = char(10) THEN substr(routes, 3 + instr(substr(routes, 3), char(9))) ELSE routes END";
/**
 * `((instr(routes, ?a) > 0 OR instr(routes, ?b) > 0) AND ...)` per group, its parameters numbered from `at`: the same
 * pages as `reaches`, in a visit a person made, reached in that visit.
 */
export function groupSql(groups: readonly WinGroup[], at: number): { sql: string[]; needles: string[] } {
  const needles: string[] = [];
  const forms = (s: string) => (s.endsWith("*") || s === "/" ? [s] : [bare(s), `${bare(s)}/`]);
  const one = (s: string) => {
    const m = stepMatch([s]);
    return `instr(${m.routes.replace(/\broutes\b/, REACHED)}, ?${at + needles.push(m.needles[0]!) - 1}) > 0`;
  };
  const sql = groups.map((g) => `((${g.steps.flatMap(forms).map(one).join(" OR ")}) AND source IS NOT '${AUTOMATED}')`);
  return { sql, needles };
}

/** How long visits are kept. A function: dashboard.ts and this module import each other. */
const keptMs = (): number => RETENTION_DAYS * 86_400_000;

/**
 * The visits that reached a win in the period and in the one before, the latest of them, and where visits came from.
 * `breakdowns` are the period's counters. The referring hosts and utm values count visits from before a visit kept its
 * source, so while the period reaches back that far a source's number is the largest of the three (each counts a visit
 * at most once); after that the visits' own rows are the count, since a tagged link would count under both. The same
 * when some visits have no row (`unkept`: in the period, in the one before), and then nothing is compared.
 */
export async function winStats(
  db: D1Like,
  p: { id: string | null; token: string },
  o: {
    fromIso: string;
    prevIso: string;
    breakdowns: Stats["breakdowns"];
    unkept?: [boolean, boolean];
    /** Visits were counted on days of the period whose rows are no longer kept. */
    older?: boolean;
    /** The period before has page loads and not one visit: visitor analytics was off, or not there yet. */
    uncounted?: boolean;
    /** Pages by name that `breakdowns` has no room for (dashboard.ts stats), asked for only when none of its pages is a guess. */
    more?: (names: readonly string[]) => Promise<{ key: string; count: number }[]>;
  },
  now: Date,
): Promise<WinStats | null> {
  try {
    const row = await db.prepare("SELECT wins FROM projects WHERE token = ?").bind(p.token).first<{ wins: string | null }>();
    const config = parseWins(row?.wins);
    const groups = groupsOf(config.pages);
    // the period before, cut to as long as this one has lasted so far
    const cutIso = new Date(Math.min(Date.parse(o.prevIso) + (now.getTime() - Date.parse(o.fromIso)), Date.parse(o.fromIso))).toISOString();
    const { sql, needles } = groupSql(groups, 5);
    const latest = groupSql(groups, 3);
    const src = groupSql(groups.slice(0, 1), 3);
    const VISIT = "started, updated, source, country, again";
    const [first, reached, sources, counts, recent] = await db.batch([
      db
        .prepare("SELECT (SELECT MIN(started) FROM visits WHERE token = ?1) AS first, (SELECT started FROM visits WHERE token = ?1 AND source IS NOT NULL ORDER BY started LIMIT 1) AS sourced, (SELECT COUNT(*) FROM visits WHERE token = ?1 AND started >= ?2 AND started < ?3) AS before")
        .bind(p.token, o.prevIso, cutIso),
      // a first is the first GenClass has seen in the visits it keeps
      db.prepare("SELECT rule FROM milestones WHERE project_id = ?1 AND at >= ?2").bind(p.id ?? "", new Date(Math.max(Date.parse(o.fromIso), now.getTime() - keptMs())).toISOString()),
      db
        .prepare(`SELECT source, COUNT(*) AS n, ${src.sql.length ? `SUM(${src.sql[0]})` : "0"} AS w FROM visits WHERE token = ?1 AND started >= ?2 AND source IS NOT NULL GROUP BY source ORDER BY n DESC, source LIMIT 100`)
        .bind(p.token, o.fromIso, ...src.needles),
      ...(groups.length
        ? [
            db
              .prepare(`SELECT ${sql.map((g, i) => `SUM(started >= ?2 AND ${g}) AS c${i}, SUM(started < ?4 AND ${g}) AS p${i}`).join(", ")} FROM visits WHERE token = ?1 AND started >= ?3`)
              .bind(p.token, o.fromIso, o.prevIso, cutIso, ...needles),
            db
              .prepare(`SELECT ${VISIT}, ${latest.sql.map((g, i) => `${g} AS g${i}`).join(", ")} FROM visits WHERE token = ?1 AND started >= ?2 AND (${latest.sql.join(" OR ")}) ORDER BY updated DESC LIMIT ${RECENT}`)
              .bind(p.token, o.fromIso, ...latest.needles),
          ]
        : []),
    ]);
    const f = rowsOf(first)[0] ?? {};
    const firstAt = (f.first as string | null) ?? null;
    const sourcedAt = (f.sourced as string | null) ?? null;
    // the period before counts when visits were already being counted by its first bucket, and are still kept
    const kept = Date.parse(o.prevIso) >= now.getTime() - keptMs();
    const comparable = kept && !o.unkept?.[0] && !o.unkept?.[1] && !o.uncounted && !!firstAt && Date.parse(firstAt) <= Date.parse(o.prevIso);
    const capped = !!o.older;
    // whether the period holds visits that kept no source: from before migration 0047, no longer kept, or never kept
    const early = !sourcedAt || (firstAt! < sourcedAt && o.fromIso < sourcedAt);
    const unsourced = capped || !!o.unkept?.[0] || early;
    const c = rowsOf(counts)[0] ?? {};
    const hosts = (o.breakdowns.host ?? []).map((x) => x.key);
    const own = (k: string): boolean => ownHost(hosts, k);
    // places whose number is not known in this period: more visits were counted than kept their source
    const unsure = new Map<string, number>();
    const named = new Map<string, { name: string; kind: SourceName["kind"]; by: [number, number, number]; wins: number }>();
    const add = (key: string, i: 0 | 1 | 2, n: number, wins = 0) => {
      const s = sourceName(key);
      if (!s || n <= 0 || (s.kind === "place" && own(s.name)) || (i === 2 && !namesSource(key))) return;
      const e = named.get(s.name) ?? { ...s, by: [0, 0, 0] as [number, number, number], wins: 0 };
      e.by[i] += n;
      e.wins += wins;
      named.set(s.name, e);
    };
    for (const r of rowsOf(sources)) add(String(r.source), 0, num(r.n), num(r.w));
    if (unsourced) {
      // before visits kept their source, nobody told who came back from "Continue with GitHub" from who came from GitHub
      for (const x of o.breakdowns.ix_ref ?? []) {
        if (!early || !SIGN_IN_TOO.test(x.key)) add(x.key, 1, x.count);
        else if (!own(x.key) && x.count > (named.get(sourceName(x.key)?.name ?? "")?.by[0] ?? 0)) unsure.set(sourceName(x.key)?.name ?? "", Math.max(x.count, unsure.get(sourceName(x.key)?.name ?? "") ?? 0));
      }
      for (const x of o.breakdowns.ix_utm_source ?? []) add(x.key, 2, x.count);
    }

    // the latest visits; then, for a win none of them reached, its own latest one
    const flags = rowsOf(recent).map((r) => ({ r, of: groups.flatMap((_, j) => (num(r[`g${j}`]) > 0 ? [j] : [])) }));
    const alone = groups.flatMap((_, j) => (num(c[`c${j}`]) > 0 && !flags.some((x) => x.of.includes(j)) ? [j] : []));
    if (alone.length) {
      const more = await db.batch(
        alone.map((j) => {
          const q = groupSql([groups[j]!], 3);
          return db.prepare(`SELECT ${VISIT} FROM visits WHERE token = ?1 AND started >= ?2 AND ${q.sql[0]} ORDER BY updated DESC LIMIT 1`).bind(p.token, o.fromIso, ...q.needles);
        }),
      );
      alone.forEach((j, k) => rowsOf(more[k]).forEach((r) => flags.push({ r, of: [j] })));
    }
    const seen = flags.map(({ r, of }) => {
      const g = groups[of[0] ?? 0]!;
      const source = (r.source as string | null) ?? null;
      const v = { source: source && own(source) ? null : source, country: (r.country as string | null) ?? null, again: r.again == null ? null : num(r.again) === 1 };
      return { started: String(r.started), of, visit: { kind: g.kind, name: g.name, step: g.steps[0]!, at: String(r.updated), ...v, who: whoOf(v) } as WinVisit };
    });
    const recs = seen.length ? await winRecordings(db, p.token, seen.map((x) => ({ started: x.started, at: x.visit.at, country: x.visit.country, kind: x.visit.kind, step: x.visit.step })), groups) : new Map<number, string>();
    seen.forEach((x, i) => recs.has(i) && (x.visit.rec = recs.get(i)!));
    const views = o.breakdowns.ix_views ?? [];
    let guesses = guessWins(views, config);
    // a site with hundreds of pages: the one after an order is seldom among its most viewed
    if (!guesses.length && !config.pages.length && o.more) guesses = guessWins([...views, ...(await o.more(TELLING)).filter((x) => !views.some((v) => v.key === x.key))], config);
    return {
      config,
      guesses,
      counts: groups.map((g, i) => {
        const v = seen.find((x) => x.of.includes(i))?.visit;
        return { ...g, count: num(c[`c${i}`]), previous: comparable ? num(c[`p${i}`]) : null, ...(v ? { latest: v } : {}) };
      }),
      recent: seen.slice(0, rowsOf(recent).length).map((x) => x.visit),
      sources: [...named.values()]
        .filter((s) => !unsure.has(s.name))
        .map((s) => ({ name: s.name, kind: s.kind, count: Math.max(...s.by), wins: s.by[0] === Math.max(...s.by) ? s.wins : null }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      ...(unsure.size ? { unsaid: Math.max(...unsure.values()) } : {}),
      first: firstAt,
      comparable,
      before: comparable ? num(f.before) : null,
      capped,
      reached: rowsOf(reached).map((r) => String(r.rule)).filter((r) => !r.startsWith("seen:")),
    };
  } catch (e) {
    // the rest of the dashboard stands without it
    console.error("wins: not read", e);
    return null;
  }
}

/** A visit and its recording start within this long of each other. */
const REC_NEAR_MS = 3 * 60_000;

/**
 * The recording of each visit, where there is no doubt: one that reached the same win, from the same country, that
 * started within REC_NEAR_MS, when it is the only one that fits the visit and, of all the app's visits that reached a
 * win, this one alone was going on during it from the same country: another's own recording may not be read yet, and
 * this one may be it.
 * A visit's row and a recording share no id (neither says so to the other), so anything less certain gets none.
 */
async function winRecordings(db: D1Like, token: string, visits: readonly { started: string; at: string; country: string | null; kind: WinKind; step: string }[], groups: readonly WinGroup[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  try {
    const at = visits.map((v) => Date.parse(v.started));
    const lo = new Date(Math.min(...at) - REC_NEAR_MS).toISOString();
    const hi = new Date(Math.max(...at) + REC_NEAR_MS).toISOString();
    const r = await db
      .prepare("SELECT r.rec, r.started, r.last_at, r.country, s.story FROM watch_recordings r JOIN watch_stories s ON s.token = r.token AND s.rec = r.rec WHERE r.token = ? AND r.last_at >= ? AND r.started >= ? AND r.started <= ? ORDER BY r.started DESC LIMIT 60")
      .bind(token, lo, lo, hi)
      .all<{ rec: string; started: string; last_at: string; country: string | null; story: string }>();
    const recs = (r.results ?? []).map((x) => {
      let routes: string[] = [];
      try {
        routes = ((JSON.parse(x.story) as { pages?: { route?: string }[] }).pages ?? []).map((p) => String(p.route ?? ""));
      } catch {
        /* a damaged story fits nothing */
      }
      return { rec: x.rec, started: Date.parse(x.started), last: Date.parse(x.last_at), country: x.country, routes };
    });
    const hits = (steps: readonly string[], routes: readonly string[]) => routes.some((q) => steps.some((s) => reaches(s, q)));
    const near = (x: (typeof recs)[number], v: (typeof visits)[number]) => !x.country || !v.country || x.country === v.country;
    const pairs = visits.flatMap((v, i) => {
      const g = groups.find((x) => x.kind === v.kind && x.steps[0] === v.step);
      const fits = recs.filter((x) => Math.abs(x.started - at[i]!) <= REC_NEAR_MS && near(x, v) && !!g && hits(g.steps, x.routes));
      return fits.length === 1 ? [{ i, rec: fits[0]! }] : [];
    });
    if (!pairs.length) return out;
    const { sql, needles } = groupSql(groups, 6);
    const iso = (ms: number) => new Date(ms).toISOString();
    const during = await db.batch(
      pairs.map(({ rec }) =>
        db
          .prepare(`SELECT COUNT(*) AS n FROM visits WHERE token = ?1 AND started >= ?2 AND started <= ?3 AND updated >= ?4 AND (?5 IS NULL OR country IS NULL OR country = ?5) AND (${sql.join(" OR ")})`)
          .bind(token, iso(rec.started - 86_400_000), iso(rec.last + REC_NEAR_MS), iso(rec.started - REC_NEAR_MS), rec.country, ...needles),
      ),
    );
    pairs.forEach(({ i, rec }, k) => num(rowsOf(during[k])[0]?.n) === 1 && out.set(i, rec.rec));
  } catch {
    /* no recordings (or no such tables): no link */
  }
  return out;
}

// --------------------------------------------------------------------------------------------- the words

export interface GoodItem {
  /** "purchase", "signup", "form", "key", "ai", "source", "growth", "returning". */
  key: string;
  /** One line: "9 purchases, 3 more than the week before". */
  title: string;
  /** One more sentence, or "". */
  detail: string;
  /** The latest visit behind it: print "Latest: " + who + ", " + how long ago + ".", and link `rec` as "Watch". */
  latest?: { who: string; at: string; rec?: string };
  /** The milestones it tells (src/milestones.ts): an email that shows it has told those, and no others. */
  rules: string[];
}
export interface GoodTile {
  key: string;
  label: string;
  value: number;
  /** "up 38%", "3 more", "no change", or "" when there is nothing to compare with. */
  change: string;
}
/** What goes under "Going well", in words, ready to print. */
export interface Good {
  /** Visitor analytics counted at least one visit of this app. */
  counted: boolean;
  /** "412 visits, up 38%"; null when visits are not counted. No full stop: what there is to fix follows. */
  line: string | null;
  /** At most four numbers for the top of the page. */
  tiles: GoodTile[];
  /** At most MAX_ITEMS, the best first. */
  items: GoodItem[];
  /** What to say instead when `items` is empty. */
  empty: string;
  /** Under SMALL visits: one thing to do next to get more; else null. */
  next: string | null;
  /** A page to ask the owner about, with the question; null when there is none. */
  ask: (WinGuess & { text: string }) | null;
}

const BEFORE: Record<Range, string> = { "24h": "the day before", "7d": "the week before", "30d": "the 30 days before", "90d": "the 90 days before", "180d": "the 180 days before", "1y": "the year before" };
const DURING: Record<Range, string> = { "24h": "in the last 24 hours", "7d": "in the last 7 days", "30d": "in the last 30 days", "90d": "in the last 90 days", "180d": "in the last 180 days", "1y": "in the last year" };
const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string, many: string): string => `${fmt(n)} ${n === 1 ? one : many}`;

/** How a number moved: a percentage only with enough on both sides, else the plain difference; "" when there is no before. */
export function changeOf(now: number, before: number | null): string {
  if (before === null) return "";
  if (now === before) return "no change";
  if (now >= PERCENT_MIN && before >= PERCENT_MIN) {
    const pct = Math.round((100 * (now - before)) / before);
    return pct === 0 ? "no change" : pct > 0 ? `up ${fmt(pct)}%` : `down ${fmt(-pct)}%`;
  }
  return now > before ? `${fmt(now - before)} more` : `${fmt(before - now)} fewer`;
}

const LABEL: Record<WinKind, string> = { purchase: "Purchases", signup: "Sign-ups", form: "Forms and bookings", key: "Key feature" };
const DID: Record<WinKind, string> = { purchase: "made a purchase", signup: "signed up", form: "sent a form or booked", key: "" };
export const nameOf = (g: { name: string | null; steps: readonly string[] }): string => g.name ?? g.steps[0]!;
/** "9 purchases", "1 sign-up", "4 forms or bookings", "12 visits reached Export". */
export function countWords(g: WinGroup, n: number): string {
  if (g.kind === "purchase") return plural(n, "purchase", "purchases");
  if (g.kind === "signup") return plural(n, "sign-up", "sign-ups");
  if (g.kind === "form") return plural(n, "form or booking", "forms or bookings");
  return `${plural(n, "visit", "visits")} reached ${nameOf(g)}`;
}
/** The rule a group's milestones are kept under (src/milestones.ts). */
export const ruleOf = (g: WinGroup): string => (g.kind === "key" ? `key ${g.steps[0]}` : g.kind);

/** "a new visitor from ChatGPT, in Canada": what a visit's row says of it, and nothing more. */
export function whoOf(v: Pick<WinVisit, "source" | "country" | "again">): string {
  const s = sourceName(v.source), c = countryName(v.country);
  return `${v.again === null ? "a visitor" : v.again ? "a returning visitor" : "a new visitor"}${s ? ` from ${s.name}` : ""}${c ? `, in ${c}` : ""}`;
}

const ASK: Record<WinKind, (step: string) => string> = {
  purchase: (s) => `Do people land on ${s} after they buy something?`,
  signup: (s) => `Do people land on ${s} after they sign up?`,
  form: (s) => `Do people land on ${s} after they send a form or book?`,
  key: (s) => `Is ${s} a page you want people to reach?`,
};

/** From this many visits on, a crowd is looked at before it is called good news. */
const CROWD = 200;
/**
 * Whether the period's visits look like people. A script that runs the page's JavaScript counts as visits too: half of
 * them in a browser nobody uses, or nearly all from one country with hardly a click, is more like a bot. `crowd`: the
 * number from which they are looked at.
 */
export function likePeople(s: Stats, crowd = CROWD): boolean {
  const visits = s.totals.ix_sessions || s.visits.sessions || 0;
  if (visits < crowd) return true;
  const of = (m: string, k?: string) => Math.max(0, ...(s.breakdowns[m] ?? []).filter((x) => k === undefined || x.key === k).map((x) => x.count));
  if (of("ix_browser", "Other") >= visits / 2) return false;
  return !(of("ix_country") >= visits * 0.8 && (s.totals.ix_click ?? 0) < visits * 0.2);
}

/** The good half, from the stats alone. Pure: the same stats give the same words. */
export function goodNews(s: Stats): Good {
  const w = s.wins ?? null;
  const t = s.totals;
  const visits = t.ix_sessions || s.visits.sessions || 0;
  // page loads with neither a visit nor a page view: visits were counted once and are turned off now
  const counted = visits > 0 || (t.ix_views ?? 0) > 0 || (!!w?.first && !(t.sessions > 0));
  const before = w?.before ?? null;
  // the visits of a period longer than they are kept
  const kept = w?.capped ? " in the last 90 days" : "";
  const than = BEFORE[s.range];
  const more = (c: string): string => (/ (more|fewer)$/.test(c) ? `${c} than ${than}` : c);
  // some visits were only counted, not kept: a win among them is not known
  const some = s.visits.kept !== undefined;
  // both sides from the visits' own rows
  const now = s.visits.sessions || visits;
  const move = changeOf(now, before);

  // ---------- what was reached
  const goals: GoodItem[] = (w?.counts ?? [])
    .filter((g) => g.count > 0)
    .map((g) => {
      const c = changeOf(g.count, g.previous);
      const up = g.previous !== null && g.count > g.previous && c !== "no change";
      const first = g.count === 1 && !!w!.reached.includes(`${ruleOf(g)}:1`);
      const v = g.latest;
      const title = first ? (g.kind === "key" ? `The first visit reached ${nameOf(g)}` : `Your first ${countWords(g, 1).replace(/^1 /, "")}`) : `${some ? "At least " : ""}${countWords(g, g.count)}${kept}${up ? `, ${more(c)}` : ""}`;
      return { key: g.kind, title, detail: "", rules: STEPS.filter((n) => g.count >= n).map((n) => `${ruleOf(g)}:${n}`), ...(v ? { latest: { who: v.who, at: v.at, ...(v.rec ? { rec: v.rec } : {}) } } : {}) };
    });

  // ---------- where people came from, and how it moved
  const lead = w?.counts[0];
  const did = (n: number | null, of: number): string => (lead && n ? `${of === 1 ? "It" : n === of ? (of === 2 ? "Both" : "All of them") : `${fmt(n)} of them`} ${lead.kind === "key" ? `reached ${nameOf(lead)}` : DID[lead.kind]}.` : "");
  const traffic: GoodItem[] = [];
  const src = w?.sources ?? [];
  const ai = src.filter((x) => x.kind === "ai");
  const aiVisits = ai.reduce((n, x) => n + x.count, 0);
  if (ai.length) {
    const one = ai[0]!;
    const isFirst = ai.find((x) => w!.reached.includes(`source:${x.name}`));
    const wins = did(ai.some((x) => x.wins === null) ? null : ai.reduce((n, x) => n + x.wins!, 0), aiVisits);
    const rules = (isFirst && isFirst.count === 1 && ai.length > 1 ? [isFirst] : ai.slice(0, 3)).map((x) => `source:${x.name}`);
    traffic.push(
      isFirst && isFirst.count === 1
        ? { key: "ai", rules, title: `Your first visit from ${isFirst.name}`, detail: ai.length > 1 ? `${plural(aiVisits, "visit", "visits")} came from AI assistants ${DURING[s.range]}.` : wins }
        : ai.length === 1
          ? { key: "ai", rules, title: `${plural(one.count, "visit", "visits")} came from ${one.name}`, detail: wins }
          : { key: "ai", rules, title: `${plural(aiVisits, "visit", "visits")} came from AI assistants`, detail: `${ai.slice(0, 3).map((x) => `${x.name} ${fmt(x.count)}`).join(", ")}.${wins ? ` ${wins}` : ""}` },
    );
  }
  const top = src.find((x) => x.kind !== "ai" && x.count >= 3);
  // never the second place told as if it were the first
  if (top && top.count >= (w?.unsaid ?? 0)) {
    const place: GoodItem = { key: "source", rules: [], title: `${plural(top.count, "visit", "visits")} came from ${top.name}`, detail: did(top.wins, top.count) };
    // one or two visits from an assistant do not stand before the place that brings the rest, unless they are the first ever
    if (aiVisits > 0 && aiVisits < 3 && !/^Your first/.test(traffic[0]!.title)) traffic.unshift(place);
    else traffic.push(place);
  }
  const seen = Object.fromEntries((s.breakdowns.ix_returning ?? []).map((x) => [x.key, x.count])) as { new?: number; returning?: number };
  const fresh = seen.new ?? 0, back = seen.returning ?? 0;
  if (fresh + back >= PERCENT_MIN && back / (fresh + back) >= 0.2) traffic.push({ key: "returning", rules: [], title: `${Math.round((100 * back) / (fresh + back))}% of visits were people coming back`, detail: "" });
  // the line on top already says that visits grew: an item of its own only when there is no other good news
  if (!goals.length && !traffic.length && before !== null && now > before && likePeople(s)) {
    const pct = /^up /.test(move);
    if (pct ? now >= before * 1.1 : now - before >= 5 && now >= before * 1.5) traffic.push({ key: "growth", rules: [], title: pct ? `Visits are ${move} on ${than}` : more(move).replace(/^(\S+) more/, "$1 more visits"), detail: `${fmt(before)} then, ${fmt(now)} now.` });
  }

  const items = goals.length ? [goals[0]!, ...(traffic[0] ? [traffic[0]] : goals.slice(1, 2))] : traffic.slice(0, MAX_ITEMS);

  // ---------- the numbers on top
  const tiles: GoodTile[] = [];
  if (counted) {
    if (fresh + back) tiles.push({ key: "new", label: "New visitors", value: fresh, change: "" });
    else tiles.push({ key: "visits", label: "Visits", value: visits, change: move });
    for (const g of (w?.counts ?? []).slice(0, 2)) tiles.push({ key: g.kind, label: `${g.kind === "key" ? nameOf(g) : LABEL[g.kind]}${kept ? ", 90 days" : ""}${some ? ", at least" : ""}`, value: g.count, change: changeOf(g.count, g.previous) });
    if (aiVisits) tiles.push({ key: "ai", label: "From AI", value: aiVisits, change: "" });
    if (fresh + back) tiles.push({ key: "returning", label: "Came back", value: back, change: "" });
    // no change: page views are counted by the day, and today is not over
    tiles.push({ key: "pages", label: "Page views", value: t.ix_views ?? 0, change: "" });
    tiles.splice(4);
  }

  // ---------- nothing good, and what a small app can do next
  const goalNames = (w?.counts ?? []).flatMap((g) => (g.kind === "key" ? [] : g.kind === "form" ? ["forms", "bookings"] : [LABEL[g.kind].toLowerCase()]));
  // page loads stopped before the period began (stats): the first thing to do, whatever else is on the page
  const silent = !!s.silent && !!s.lastEvent;
  const empty = silent
    ? `Nothing arrived ${DURING[s.range]}.`
    : s.locked?.analytics
    ? `Visits, purchases and where people come from ${s.locked.analytics.plan ? `come with the ${s.locked.analytics.plan} plan` : "are not part of this app's plan"}.`
    : !counted
      ? "Visits are not counted yet. Turn on visitor counting to see purchases, sign-ups and where people come from."
      : !visits
        ? `No visits ${DURING[s.range]}.`
        : goalNames.length
          ? `No ${goalNames.join(", ").replace(/, ([^,]+)$/, " or $1")} ${kept.trim() || DURING[s.range]}.`
          : `${plural(visits, "visit", "visits")} ${DURING[s.range]}. Good news shows up here as soon as there is some.`;

  const g = w?.guesses[0];
  return { counted, line: counted ? `${plural(visits, "visit", "visits")}${move && move !== "no change" ? `, ${more(move)}` : ""}` : null, tiles, items, empty, next: silent ? `Check that your site is up and still loads GenClass. Nothing has arrived since ${dayWords(s.lastEvent!)}.` : counted && visits < SMALL ? nextStep(visits, w?.unsaid ? [] : src) : null, ask: g ? { ...g, text: ASK[g.kind](g.step) } : null };
}

const dayWords = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** One thing to do to get more visits, read from the visits there are. */
function nextStep(visits: number, src: WinStats["sources"]): string {
  if (!visits) return "Send the link to five people who would use it, then watch their visits on the dashboard.";
  // the place that brought the wins stands before the one that brought the most visits
  const top = [...src].sort((a, b) => (b.wins ?? 0) - (a.wins ?? 0) || b.count - a.count)[0];
  if (top && (top.count >= 2 || top.wins)) {
    // a stranger's link can name any address: only a known place, or one plain word, is worth advice
    if (top.kind === "place" && (top.name !== top.name.toLowerCase() || !/[. ]/.test(top.name))) return `Do more with ${top.name}. It is your best source so far.`;
    if (top.kind === "search") return `${top.name} is your best source so far. Make sure your main page's title says what the app does.`;
    if (top.kind === "ai") return `${top.name} is your best source so far. Ask it what your app does, and correct your main page where it gets it wrong.`;
  }
  return "Add ?utm_source=reddit (or any one word) to the links you post, and GenClass shows which place brings people.";
}
