// Per-app tokens and dashboards: D1 storage, aggregation of telemetry batches, stats for the dashboard, retention.
//
// - A token (`gc_` + 22 base62) identifies one web app. It is public (ships in client code) and only lets data be
//   sent. The dashboard secret (32 base62) is private; only its SHA-256 hex is stored.
// - Aggregates are counters per (token, UTC day | UTC hour, metric, key). No situation text, no IP, no user agent.
// - A token is public, so the rows one app can add are bounded (src/rows.ts): keys past a metric's limit count under
//   "(other)", and page-load state and visits have a ceiling a day.
// - Totals are exact: page loads, decisions, detections (and by diagnosis), acted, triggers and the loss counters come
//   from each page load's cumulative `summary` once it arrives, and from its events until then, through a per-page-load
//   high-water mark (sessions table) updated under optimistic concurrency, so a repeated, split or concurrently
//   processed batch is never counted twice. Routes, functions and recent rows always come from the events.
// - "Possible issues": the runtime's own lower detection tier (0.3.0, observe mode: under the report gate, at or over
//   the eager profile's report value), sent as `detect` events with `tier: "possible"` and counted in
//   `summary.counts.possibleDetections`. Their own metrics (possible, possible_*), exact like detections, never in
//   detections or detect_diagnosis. The worker never derives the tier from decision records: what the dashboard lists
//   is what the page's console listed.
// - Measured visual checks (runtime 0.3.0-beta.5, docs/runtime/VISUAL.md section 10): deterministic measurements with
//   fixed thresholds (a scroll lock left on, a page that stops taking clicks, invisible text, ads over content), never a
//   model finding, so never in detections. The runtime sends counts only, cumulative in each `summary`
//   (`counts.checks` per kind, `counts.checksByRoute`, `counts.fixes`, `runtime.visual`), counted exactly like the
//   detections: checks, check_kind, check_issue (kind TAB page), check_fix (applied, undone), check_loads (page
//   loads whose checks ran), check_tier, check_partial, check_ms. The session event's `visual` and `fix` give
//   visual_setting (off, local, on) and visual_fix, the coverage the counts are read against.
// - Pages on localhost: an app whose developer turned telemetry on there sends its own test visits too. Their page loads and
//   problems count like any other, and once more under local_* (local_sessions, local_detections, local_checks,
//   local_detect_diagnosis, local_check_kind, local_detect_issue), so that src/report.ts can leave them out of what is
//   urgent. A page load is one from localhost once its session event said so (SidState.local).
// - Interaction analytics (runtime `interactions` events, docs/runtime/ANALYTICS.md; only from apps that turned them on):
//   page views, engaged time, scroll milestones, and clicks, rage clicks and dead clicks per page and element key, as
//   ix_* counters with their own per-batch budget (MAX_IX_COUNTERS), so they never crowd out the diagnostics counters.
//   The runtime sends deltas, so they are plain counters like routes: a repeated batch is skipped as a whole.
//   Visits (ANALYTICS.md section 1.2): the view that opens a visit adds per visit counters (where it came from: the
//   referring host and utm values; device class, browser and OS families; the country from request.cf; new or
//   returning) and every view's route goes into the visit's row (`visits`, keyed by a hash of the token and the
//   visit id), which entry and exit pages, pages per visit and funnels are counted from. Every value is checked
//   against an allowlist or a pattern here, whatever the client sent.
//   Navigation paths (ANALYTICS.md section 11): within one page load, route-to-route steps with the time between, how
//   each view was reached, the first element interacted with per page, where page loads started and ended, and the
//   first 5 routes of each page load's path, all as counters per route or element key.
// - Funnels: up to MAX_FUNNELS per app (projects.funnels), each 2 to MAX_STEPS routes; a step is counted for the visits
//   whose routes include every step up to it in order (instr on the visit's route list), so a funnel defined today
//   counts the visits already stored.
// - Good news (src/wins.ts): a visit's row also keeps where it came from (the utm_source value or the referring host),
//   its country and whether the browser had been here before, so a visit that reached a page the owner named as a
//   purchase or a sign-up can be told as "a new visitor from ChatGPT, in Canada". Never who it was.
// - Errors from an app with no web page (`error` events, src/sentry.ts: what its Sentry SDK sent, cut down there): a
//   fact the app reported, never a model finding, so never in detections. Their own counters (errors, error_type,
//   error_issue: type TAB place) and, per kind of error (its type and place), one row with the latest one's message
//   and stack (`errors`, migration 0026; at most ERROR_KINDS per app). Read only from the Sentry route's batches
//   (AggBatch.errors), never from one posted to /v1/events.
// - Retention (daily cron): daily counters and recent rows 90 days, hourly counters 48 hours, summary state 2 days,
//   visits 90 days (on every plan); a kind of error 90 days after it was last seen and the counters keyed by its
//   text (error_type, error_issue) 90 days after their day, on every plan.

import { applyDemo, demoData } from "./demo.js";
import { json, readCapped } from "./http.js";
import { cleanRows, kindKey, pageAsSent, pageName, plainText } from "./names.mjs";
import { addCounters, BOOKKEEPING, byteLength, countKeys, dayBefore, keyCounts, keyLimit, namedKeys, OTHER, otherKey, PAGE_LOAD_SLOTS, READ_ROWS, readAll, readKeys, readPerBucket, readTotals, ROW_LIMITS, ROWS_METRIC, rowsToday, visitPlaces, WAYS_IN } from "./rows.js";
import { errorRow, type ErrorRow, type Frame } from "./sentry.js";
import { AUTOMATED, goodNews, RETURN_HOSTS, SIGN_IN_TOO, sourceKey, winStats, type Good, type WinStats } from "./wins.js";

export const TOKEN_RE = /^gc_[A-Za-z0-9]{22}$/;
export const SECRET_RE = /^[A-Za-z0-9]{32}$/;
/** A project's stable id (16 lowercase hex), used in account URLs; the token stays the public key. */
export const PROJECT_ID_RE = /^[0-9a-f]{16}$/;
export const RECENT_CAP = 500;
export const RETENTION_DAYS = 90;
/** Distinct counters one batch may touch (bounds D1 writes per batch); keys past it are counted under "(other)". */
export const MAX_COUNTERS = 300;
/** Distinct interaction analytics counters one batch may touch, on top of MAX_COUNTERS. */
export const MAX_IX_COUNTERS = 200;
/** Page-load state is kept this long after its last batch (retention); a page load quiet for longer starts a baseline. */
export const SESSION_KEEP_MS = 2 * 86_400_000;
/** Kinds of error (a type and a place) kept per app: the ones seen last. */
export const ERROR_KINDS = 200;
/** Kinds of error one batch may write a row for (bounds D1 writes per batch; every error is still counted). */
const ERROR_ROWS = 20;
const KEY_MAX = 120;

// --------------------------------------------------------------------------------------------- D1 subset

export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<unknown[]>;
}

// --------------------------------------------------------------------------------------------- ids, hashing

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** n base62 chars from crypto.getRandomValues, unbiased (rejection sampling). */
export function randomBase62(n: number): string {
  let out = "";
  while (out.length < n) {
    const bytes = crypto.getRandomValues(new Uint8Array(n * 2));
    for (const b of bytes) {
      if (b < 248) out += B62[b % 62];
      if (out.length === n) break;
    }
  }
  return out;
}

export const newToken = (): string => `gc_${randomBase62(22)}`;
export const newSecret = (): string => randomBase62(32);
/** 16 lowercase hex, the same shape migration 0003 gave existing projects (lower(hex(randomblob(8)))). */
export const newProjectId = (): string => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Project name: printable text, whitespace collapsed, at most 80 chars; default "Untitled app". */
export function sanitizeName(v: unknown): string {
  if (typeof v !== "string") return "Untitled app";
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  const cut = [...s].slice(0, 80).join("").trim();
  return cut || "Untitled app";
}

export const dayKey = (d: Date): string => d.toISOString().slice(0, 10);
export const hourKey = (d: Date): string => d.toISOString().slice(0, 13);

// --------------------------------------------------------------------------------------------- projects

export interface Project {
  /** Stable id (PROJECT_ID_RE); null only for a row written by code older than migration 0003. */
  id: string | null;
  token: string;
  name: string;
  created: string;
  last_event: string | null;
  first_event: string | null;
  /** The owning account, or null for a project known only by its private dashboard link. */
  account_id: string | null;
  /** 1 when a private dashboard link (/dashboard/<secret>) opens this project; 0 for an app created in an account
   * (nobody was given a link) or one whose owner turned its link off. */
  private_link: number;
}

export const PROJECT_COLUMNS = "id, token, name, created, last_event, first_event, account_id, private_link";

/**
 * Create a project. Without an account it is reachable through its private dashboard link (the secret, returned once).
 * With an account the secret is generated and hashed the same way (the column is required) but the caller does not
 * show it and `private_link` is 0: the app is opened from the account only.
 */
export async function createProject(
  db: D1Like,
  name: string,
  now: Date,
  accountId: string | null = null,
): Promise<{ id: string; token: string; secret: string; name: string; created: string }> {
  for (let attempt = 0; ; attempt++) {
    const id = newProjectId();
    const token = newToken();
    const secret = newSecret();
    const created = now.toISOString();
    try {
      await db
        .prepare("INSERT INTO projects (id, token, secret_hash, name, created, account_id, private_link) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(id, token, await sha256Hex(secret), name, created, accountId, accountId ? 0 : 1)
        .run();
      tokenCache.set(token, { token, exp: now.getTime() + CACHE_OK_MS });
      return { id, token, secret, name, created };
    } catch (e) {
      if (attempt >= 2) throw e; // a collision is astronomically unlikely; anything else is a real error
    }
  }
}

/**
 * Projects created after `since` (all clients together), for the global creation ceilings. Anonymous creation
 * (/api/projects) and creation in an account have separate ceilings, so a flood of anonymous requests cannot stop
 * signed-in owners from creating apps, nor the reverse.
 */
export async function projectsCreatedSince(db: D1Like, since: Date, by: "anonymous" | "account"): Promise<number> {
  const owner = by === "account" ? "account_id IS NOT NULL" : "account_id IS NULL";
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE created > ? AND ${owner}`).bind(since.toISOString()).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Look a project up by its dashboard secret (by hash, so lookup time does not depend on how much of it matches). */
export async function projectBySecret(db: D1Like, secret: string): Promise<Project | null> {
  if (!SECRET_RE.test(secret)) return null;
  return db
    .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE secret_hash = ?`)
    .bind(await sha256Hex(secret))
    .first<Project>();
}

/** Drop a deleted project's token from this isolate's cache, and its extra keys, so their batches stop being counted here at once. */
export function forgetToken(token: string): void {
  tokenCache.delete(token);
  for (const [k, v] of tokenCache) if (v.token === token) tokenCache.delete(k);
}

const CACHE_OK_MS = 5 * 60_000;
const CACHE_MISS_MS = 30_000;
const tokenCache = new Map<string, { token: string | null; exp: number }>();
export function resetTokenCache(): void {
  tokenCache.clear();
}

/**
 * The app a batch's token belongs to, as that app's own key: the token itself when it is an app's key, the app's key
 * when it is one of that app's extra keys (app_keys, migration 0022), else null. Cached in memory briefly (5 min hits,
 * 30 s misses). An app's own key always wins over an extra key with the same value.
 */
export async function canonicalToken(db: D1Like, token: string, nowMs: number): Promise<string | null> {
  if (!TOKEN_RE.test(token)) return null;
  const c = tokenCache.get(token);
  if (c && c.exp > nowMs) return c.token;
  const own = await db.prepare("SELECT token FROM projects WHERE token = ?").bind(token).first<{ token: string }>();
  let found = own?.token ?? null;
  if (!found) {
    // before migration 0022 the table is missing: that reads as "no extra key". Any other failure is thrown, like the
    // lookup above: the database being down is not "no such app", and must not be remembered as one
    const extra = await db
      .prepare("SELECT k.project_token AS token FROM app_keys k JOIN projects p ON p.token = k.project_token WHERE k.token = ?")
      .bind(token)
      .first<{ token: string }>()
      .catch((e: unknown) => {
        if (/no such table/i.test(String((e as { message?: unknown } | null)?.message ?? e))) return null;
        throw e;
      });
    found = extra?.token ?? null;
  }
  if (tokenCache.size > 5000) tokenCache.clear();
  tokenCache.set(token, { token: found, exp: nowMs + (found ? CACHE_OK_MS : CACHE_MISS_MS) });
  return found;
}

/** Is this a token of a known project (its own key or one of its extra keys)? */
export async function knownToken(db: D1Like, token: string, nowMs: number): Promise<boolean> {
  return (await canonicalToken(db, token, nowMs)) !== null;
}

// --------------------------------------------------------------------------------------------- aggregation

type Ev = Record<string, unknown>;
export interface AggBatch {
  sid: string;
  runtime: string;
  model: string | null;
  events: Ev[];
  /** The collector's coarse country for this request (request.cf.country), counted once per visit. */
  country?: string | null;
  /**
   * The batch is what the Sentry route made of an SDK's envelope (collector.ts sentryIngest): only then are its
   * `error` events read. In a batch a client posted to /v1/events they are passed over like any event the
   * dashboard does not know, so that route does what it did before and nothing a client wrote reaches `errors`.
   */
  errors?: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? [...v.trim()].slice(0, KEY_MAX).join("") : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export const LATENCY_BUCKETS: [number, string][] = [
  [50, "<50 ms"],
  [100, "50-100 ms"],
  [250, "100-250 ms"],
  [500, "250-500 ms"],
  [1000, "0.5-1 s"],
  [2500, "1-2.5 s"],
  [Infinity, ">2.5 s"],
];
const latencyBucket = (ms: number): string => LATENCY_BUCKETS.find(([max]) => ms < max)![1];

class Counters {
  readonly m = new Map<string, number>();
  constructor(private readonly cap = MAX_COUNTERS) {}
  add(metric: string, key: string | undefined = "", n = 1): void {
    if (!(n > 0) || !Number.isFinite(n)) return;
    const k = `${metric}\u0000${key ?? ""}`;
    const prev = this.m.get(k);
    // past the cap a new key is counted under "(other)"; totals and closed sets (a few keys each) always have a place
    if (prev === undefined && this.m.size >= this.cap && keyLimit(metric, key ?? "", false) !== null) return this.add(metric, otherKey(metric), n);
    this.m.set(k, (prev ?? 0) + n);
  }
  /** Metric, key and count of each. */
  *entries(): Generator<[string, string, number]> {
    // a metric's name has no NUL; a key can hold one (it is a sender's text), so only the first one ends the name
    for (const [k, n] of this.m) {
      const at = k.indexOf("\u0000");
      yield [k.slice(0, at), k.slice(at + 1), n];
    }
  }
}

interface RecentRow {
  route?: string;
  fn?: string;
  trigger?: string;
  diagnosis?: string;
  action?: string;
  ran?: string;
  confidence?: number;
  mode?: string;
  executed?: boolean;
  acted?: boolean;
  kind: "detect" | "acted";
}

// ------------------------------------------------------------------------------------------ exact totals

/**
 * Metrics counted exactly per page load: metric -> key -> count (key "" for a plain total). A page load's `summary`
 * carries them cumulatively (summaryValues); its events carry the same counts one at a time, which is what counts
 * before the first summary arrives and for fields a client's summary lacks.
 */
export type Exact = Record<string, Record<string, number>>;
/** One event's share of the exact metrics; `seq` is the event's sequence number in its page load (null without one). */
export interface Contribution {
  seq: number | null;
  m: string;
  k: string;
  n: number;
}
/** The newest `summary` in a batch: its seq, its `at` (ms since the page load started) and its exact values. */
export interface SummaryValues {
  seq: number;
  at: number;
  values: Exact;
}

/** Keys kept per exact metric and their length (summary maps and page-load state stay small). */
const EXACT_KEYS = 24;
const EXACT_KEY_MAX = 64;
/** Event seq ranges remembered per page load (closest ranges are merged beyond this). */
const MAX_RANGES = 16;
/** Tries when another batch of the same page load updates its state at the same time. */
const MAX_ATTEMPTS = 4;
/**
 * A page load's state, at most (bytes). An ordinary one has 2 KB; the largest the runtime's own names can make, a visit
 * to 20 pages with findings on each and every count there is, 5 KB.
 */
export const STATE_MAX = 8 * 1024;

const obj = (v: unknown): Ev => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Ev) : {});
const cutKey = (k: string): string => [...k.trim()].slice(0, EXACT_KEY_MAX).join("");
const ekey = (v: unknown, fallback: string): string => cutKey(str(v) ?? fallback);
const seqOf = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

function put(x: Exact, m: string, k: string, n: number, add: boolean): void {
  const row = (x[m] ??= {});
  if (!(k in row) && Object.keys(row).length >= EXACT_KEYS) return;
  row[k] = add ? (row[k] ?? 0) + n : n;
}

function countMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(obj(v))) {
    const x = num(n);
    if (x === undefined || x <= 0) continue;
    const key = cutKey(k);
    if (!(key in out) && Object.keys(out).length >= EXACT_KEYS) continue;
    out[key] = (out[key] ?? 0) + x;
  }
  return out;
}

function exactOf(v: unknown): Exact {
  const out: Exact = {};
  for (const [m, row] of Object.entries(obj(v))) {
    const r = countMap(row);
    if (Object.keys(r).length) out[m] = r;
  }
  return out;
}

/**
 * The exact values a `summary` event carries (packages/runtime/src/telemetry/client.ts, summary()). A field the summary
 * does not have stays absent, so its events keep counting for it; a present one (even 0 or {}) covers every event
 * before the summary.
 */
export function summaryValues(e: Ev): SummaryValues {
  const counts = obj(e.counts);
  const model = obj(obj(e.runtime).model);
  const tel = obj(e.telemetry);
  const values: Exact = { sessions: { "": 1 } };
  const one = (m: string, v: unknown) => {
    const x = num(v);
    if (x !== undefined && x >= 0) values[m] = { "": x };
  };
  const many = (m: string, v: unknown) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) values[m] = countMap(v);
  };
  one("decisions", counts.decisions);
  one("acted", counts.acted);
  one("detections", counts.detections);
  // 0.3.0: observe's possible detections, which `detections` (the likely ones) leaves out
  one("possible", counts.possibleDetections);
  one("vetoes", counts.vetoes);
  one("breaker_trips", counts.breakerTrips);
  many("trigger", counts.byTrigger);
  many("diagnosis", counts.byDiagnosis);
  many("detect_diagnosis", counts.detectionsByDiagnosis);
  if ([counts.actionsOk, counts.actionsFailed, counts.undos].some((x) => num(x) !== undefined)) {
    values.action_outcome = countMap({ applied: counts.actionsOk, failed: counts.actionsFailed, undone: counts.undos });
  }
  many("fail_open", counts.failOpen);
  many("model_errors", counts.modelErrors);
  many("action_limits", counts.limits);
  one("hidden_skipped", model.hiddenSkipped);
  one("model_dropped", model.dropped);
  one("telemetry_dropped", tel.dropped);
  one("records_sampled_out", tel.decisionsSampledOut);
  one("records_capped", tel.decisionsCapped);
  checkValues(values, counts, obj(e.runtime).visual);
  return { seq: seqOf(e.seq) ?? 0, at: num(e.at) ?? 0, values };
}

/** A check kind as the runtime names it (CheckKind: lower-case words joined by "-"); anything else is not counted. */
const CHECK_KIND_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+){0,5}$/;
/** Routes of one summary's `checksByRoute` the collector reads (the runtime keeps at most 20). */
const CHECK_ROUTES = 20;

/**
 * The measured visual checks' values in a `summary` (VISUAL.md section 10; src/visual/bridge.ts withChecks), all
 * cumulative for the page load: findings per kind and per kind x page (the key cut like every exact key, so a long
 * route is shortened, the same way on every summary), fixes applied and undone, and from `runtime.visual` that the
 * checks ran on this page load, their tier, partial passes and check time. Only summaries that carry them set them.
 */
function checkValues(values: Exact, counts: Ev, visual: unknown): void {
  if (counts.checks !== null && typeof counts.checks === "object" && !Array.isArray(counts.checks)) {
    const kinds: Record<string, number> = {};
    for (const [k, n] of Object.entries(countMap(counts.checks))) if (CHECK_KIND_RE.test(k)) kinds[k] = n;
    values.checks = { "": Object.values(kinds).reduce((a, b) => a + b, 0) };
    values.check_kind = kinds;
    // kind TAB page, as detect_issue keys detections (the route as the runtime normalised it for its decisions)
    const issue: Record<string, number> = {};
    for (const [r0, row] of Object.entries(obj(counts.checksByRoute)).slice(0, CHECK_ROUTES)) {
      const route = str(r0)?.startsWith("/") ? str(r0)! : "(unknown)";
      for (const [k, n] of Object.entries(countMap(row))) {
        const key = cutKey(`${k}\t${route}`);
        if (!CHECK_KIND_RE.test(k) || (!(key in issue) && Object.keys(issue).length >= EXACT_KEYS)) continue;
        issue[key] = (issue[key] ?? 0) + n;
      }
    }
    values.check_issue = issue;
  }
  const fixes = obj(counts.fixes);
  if (num(fixes.applied) !== undefined || num(fixes.undone) !== undefined) values.check_fix = countMap({ applied: fixes.applied, undone: fixes.undone });
  const v = obj(visual);
  if (visual !== undefined && Object.keys(v).length) {
    values.check_loads = { "": 1 };
    if (v.tier === "full" || v.tier === "light") values.check_tier = { [v.tier]: 1 };
    const partial = num(v.partial);
    if (partial !== undefined && partial >= 0) values.check_partial = { "": partial };
    const ms = num(v.ms);
    if (ms !== undefined && ms >= 0) values.check_ms = { "": Math.round(ms) };
  }
}

// Interaction analytics (`interactions` events): what one event may add. The runtime sends at most 50 element keys
// for clicks and 20 each for rage and dead clicks; anything beyond these bounds is not a real page.
const IX_KEYS = 60;
const IX_MAX_COUNT = 10_000;
const IX_MAX_MS = 86_400_000;
const IX_MILESTONES = new Set([25, 50, 75, 100]);
const IX_FIELDS: [string, string][] = [
  ["clicks", "ix_click"],
  ["rage", "ix_rage"],
  ["dead", "ix_dead"],
];
const chars = (s: string, n: number): string => [...s].slice(0, n).join("");
/** Routes of a path the collector keeps, and the key's length. */
const IX_PATH_STEPS = 5;
const IX_PATH_MAX = 240;
const ixRoute = (v: unknown): string | undefined => {
  const r = str(v);
  return r ? chars(r, 100) : undefined;
};

// Visits: what the view opening one may say (the runtime's buckets, src/analytics/index.ts deviceOf), and bounds.
export const VISIT_RE = /^[0-9a-f]{16}$/;
const DEVICES = new Set(["desktop", "mobile", "tablet"]);
const BROWSERS = new Set(["Chrome", "Safari", "Firefox", "Edge", "Opera", "Samsung Internet", "Other"]);
const OSES = new Set(["Windows", "macOS", "iOS", "Android", "Linux", "ChromeOS", "Other"]);
const REF_RE = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const UTM_RE = /^[a-z0-9][a-z0-9 ._+-]{0,39}$/;
/** Distinct visits one batch may add to (a page load names one, rarely two), and routes per visit per batch. */
const VISITS_PER_BATCH = 5;
/**
 * A visit's row keeps the routes of about its first this many page views, in order. After that only a page it had not
 * been to yet is added, up to VISIT_CHARS: a purchase after 60 product pages is still a purchase.
 */
export const VISIT_ROUTES = 50;
const VISIT_CHARS = 8000;
/** In front of a visit's route list when its first page was a tab opened again (no list starts with it otherwise). */
export const OLD_TAB = "\n";
/** One batch's page views for one visit, in order; `entry` when one of them opened the visit. */
export interface VisitPart {
  routes: string[];
  entry: boolean;
  /** From the view that opened it: where it came from (src/wins.ts sourceKey), and whether the browser was here before. */
  source?: string;
  again?: boolean;
  /** Its first page was already there: a reloaded or restored tab. It was reached in an earlier visit, not in this one. */
  old?: boolean;
}
/** A route as it goes into a visit's route list: no tabs (the separator), at most 100 characters. */
const visitRoute = (r: string): string => chars(r.replace(/\t/g, " "), 100);

/**
 * One `interactions` event into ix_* counters (key "" is the total; the route, or route TAB element key, the
 * breakdown): ix_views (a view's first event), ix_engaged_ms, ix_scroll (route TAB milestone), ix_click, ix_rage,
 * ix_dead; and the navigation counters of ANALYTICS.md 11.2: ix_entry, ix_nav and ix_nav_ms (from TAB to), ix_arrive
 * (nav, and route TAB nav), ix_first (route TAB element key), ix_first_n and ix_first_ms (route), ix_exit, ix_path.
 * Element keys are selectors and names from the page's markup, never its text (the runtime builds them).
 */
function interactions(ix: Counters, e: Ev, visits: Map<string, VisitPart>, country: string | null | undefined, runtime: string): void {
  const route = chars(str(e.route) ?? "(unknown)", 100);
  if (e.start === true) {
    ix.add("ix_views");
    ix.add("ix_views", route);
    const v = typeof e.visit === "string" && VISIT_RE.test(e.visit) ? e.visit : null;
    if (v && (visits.has(v) || visits.size < VISITS_PER_BATCH)) {
      const part = visits.get(v) ?? { routes: [], entry: false };
      visits.set(v, part);
      if (part.routes.length < VISIT_ROUTES) part.routes.push(visitRoute(route));
      if (e.entry === true && !part.entry) {
        part.entry = true;
        const utm = obj(e.utm).source;
        const ref = refKey(e.ref);
        // up to runtime 0.3.3, back from paying or signing in opens a second visit that calls itself returning: nobody
        // knows. GitHub and its like are both: from there and returning is taken for a sign-in, from there and new is not
        const back = typeof utm !== "string" && !!ref && (RETURN_HOSTS.test(ref) || (e.returning === true && SIGN_IN_TOO.test(ref) && secondVisits(runtime)));
        const again = typeof e.returning === "boolean" && !back ? e.returning : undefined;
        visitCounters(ix, e, country, again);
        // a browser with no name of its own is a crawler or a script, except inside an iPhone's apps (Instagram, TikTok)
        const script = e.browser === "Other" && e.os !== "iOS";
        part.source = script ? AUTOMATED : sourceKey(back && !RETURN_HOSTS.test(ref) ? undefined : ref, typeof utm === "string" && UTM_RE.test(utm) ? utm : undefined);
        part.again = again;
        part.old = part.routes.length === 1 && (e.nav === "reload" || e.nav === "back_forward");
      }
    }
  }
  const ms = num(e.engagedMs);
  if (ms !== undefined && ms > 0 && ms <= IX_MAX_MS) {
    ix.add("ix_engaged_ms", "", ms);
    ix.add("ix_engaged_ms", route, ms);
  }
  if (Array.isArray(e.scroll)) for (const m of new Set(e.scroll)) if (IX_MILESTONES.has(m as number)) ix.add("ix_scroll", `${route}\t${m}`);
  if (e.start === true) {
    const nav = typeof e.nav === "string" ? (WAYS_IN.has(e.nav) ? e.nav : OTHER) : undefined;
    if (nav) {
      ix.add("ix_arrive", nav);
      ix.add("ix_arrive", `${route}\t${nav}`);
    }
    const from = ixRoute(e.from);
    if (from) {
      ix.add("ix_nav", `${from}\t${route}`);
      const gap = num(e.fromMs);
      if (gap !== undefined && gap >= 0 && gap <= IX_MAX_MS) ix.add("ix_nav_ms", `${from}\t${route}`, gap);
    } else {
      ix.add("ix_entry");
      ix.add("ix_entry", route);
    }
  }
  const first = str(e.first);
  if (first && first.trim()) {
    ix.add("ix_first", `${route}\t${chars(first.trim(), KEY_MAX)}`);
    ix.add("ix_first_n", route);
    const ms = num(e.firstMs);
    if (ms !== undefined && ms >= 0 && ms <= IX_MAX_MS) ix.add("ix_first_ms", route, ms);
  }
  if (e.exit === true) {
    ix.add("ix_exit");
    ix.add("ix_exit", route);
    if (Array.isArray(e.path)) {
      const steps = e.path.slice(0, IX_PATH_STEPS).map(ixRoute);
      if (steps.length && steps.every((x) => x)) ix.add("ix_path", chars(steps.join(" > ") + (e.path.length > IX_PATH_STEPS ? " > …" : ""), IX_PATH_MAX));
    }
  }
  for (const [field, metric] of IX_FIELDS) {
    for (const [k, v] of Object.entries(obj(e[field])).slice(0, IX_KEYS)) {
      const n = num(v);
      const el = chars(k.trim(), KEY_MAX);
      if (n === undefined || n <= 0 || n > IX_MAX_COUNT || !el) continue;
      ix.add(metric, "", n);
      ix.add(metric, `${route}\t${el}`, n);
    }
  }
}

/** Runtimes that open a second visit when someone comes back from a sign-in page (up to 0.3.3). */
function secondVisits(runtime: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(runtime);
  return !!m && (Number(m[1]) * 1e6 + Number(m[2]) * 1e3 + Number(m[3])) <= 3003;
}

/** The referring host as sent when it is one, "(other)" for anything else, undefined for none. */
const refKey = (v: unknown): string | undefined => (typeof v !== "string" ? undefined : v === "(other)" || REF_RE.test(v) ? v : "(other)");
/** A two-letter country, or null. */
const countryKey = (v: string | null | undefined): string | null => (v && /^[A-Z0-9]{2}$/.test(v) ? v : null);

/**
 * The counters of a view that opened a visit, one each: ix_sessions, ix_ref (the referring host, or "(direct)"),
 * ix_utm_source / ix_utm_medium / ix_utm_campaign (when sent), ix_device, ix_browser, ix_os, ix_country,
 * ix_returning ("new" or "returning", when the runtime could tell). Values outside the allowlists are not counted.
 */
function visitCounters(ix: Counters, e: Ev, country: string | null | undefined, again: boolean | undefined): void {
  ix.add("ix_sessions");
  ix.add("ix_ref", refKey(e.ref) ?? "(direct)");
  const utm = obj(e.utm);
  for (const f of ["source", "medium", "campaign"]) {
    const v = utm[f];
    if (typeof v === "string" && UTM_RE.test(v)) ix.add(`ix_utm_${f}`, v);
  }
  for (const [field, metric, ok] of [
    ["device", "ix_device", DEVICES],
    ["browser", "ix_browser", BROWSERS],
    ["os", "ix_os", OSES],
  ] as const) {
    const v = e[field];
    ix.add(metric, typeof v === "string" && ok.has(v) ? v : field === "device" ? "(unknown)" : "Other");
  }
  ix.add("ix_country", countryKey(country) ?? "(unknown)");
  if (again !== undefined) ix.add("ix_returning", again ? "returning" : "new");
}

/** Pure part of the aggregation: event counters, recent rows and exact-metric contributions for one batch (exported for tests). */
export function summarize(batch: AggBatch): {
  counters: Counters;
  ix: Counters;
  recent: RecentRow[];
  exact: Contribution[];
  seqs: number[];
  summary?: SummaryValues;
  visits: Map<string, VisitPart>;
  errors: ErrorRow[];
} {
  const c = new Counters();
  const ix = new Counters(MAX_IX_COUNTERS);
  const visits = new Map<string, VisitPart>();
  // per kind of error (type TAB place) the batch's latest one
  const errors = new Map<string, ErrorRow>();
  const recent: RecentRow[] = [];
  const exact: Contribution[] = [];
  const seqs: number[] = [];
  const decisions = new Map<string, Ev>();
  for (const e of batch.events) if (e.t === "decision" && typeof e.id === "string") decisions.set(e.id, e);
  const detected = new Set<string>();
  let summary: Ev | undefined;

  for (const e of batch.events) {
    const seq = seqOf(e.seq);
    if (seq !== null) seqs.push(seq);
    const x = (m: string, k = "") => exact.push({ seq, m, k, n: 1 });
    switch (e.t) {
      case "session": {
        x("sessions");
        c.add("host", str(e.host) ?? "(unknown)");
        c.add("page_route", str(e.route) ?? "(unknown)");
        c.add("runtime", str(e.runtime) ?? str(batch.runtime) ?? "(unknown)");
        c.add("model_version", str(e.modelVersion) ?? str(batch.model) ?? "none");
        c.add("mode", str(e.effectiveMode) ?? str(e.mode) ?? "(unknown)");
        c.add("model_kind", str(e.model) ?? "(unknown)");
        const dev = e.device as Ev | undefined;
        if (dev && typeof dev === "object") c.add("webgpu_available", dev.webgpu ? "yes" : "no");
        // the measured visual checks' coverage (runtime 0.3.0-beta.5): whether they run here, and whether fixes may
        if (e.visual === "off" || e.visual === "local" || e.visual === "on") c.add("visual_setting", e.visual);
        if (e.fix === true) c.add("visual_fix");
        break;
      }
      case "model": {
        const state = str(e.state);
        if (!state) break;
        c.add("model_state", state);
        if (state === "ready") {
          c.add("model_ready");
          c.add("backend", str(e.device) ?? "(unknown)");
          const ms = num(e.loadMs);
          if (ms !== undefined && ms >= 0) {
            c.add("model_load_ms_sum", "", ms);
            c.add("model_load_ms_n");
          }
          if (e.fromCache === true) c.add("model_from_cache");
        } else if (state === "error") {
          c.add("model_load_failed");
        }
        break;
      }
      case "decision": {
        x("decisions");
        x("trigger", ekey(e.trigger, "(unknown)"));
        c.add("route", str(e.route) ?? "(unknown)");
        const fn = str(e.fn);
        if (fn) c.add("fn", fn);
        x("diagnosis", ekey(e.diagnosis, "(unknown)"));
        c.add("decision_mode", str(e.effectiveMode) ?? "(unknown)");
        if (e.executed === true) c.add("executed");
        if (e.acted === true) {
          x("acted");
          c.add("acted_action", str(e.ran) ?? str(e.action) ?? "(unknown)");
          if (fn) c.add("fn_acted", fn);
        }
        const lat = num(e.latencyMs);
        if (lat !== undefined && lat >= 0) {
          c.add("latency_ms_sum", "", lat);
          c.add("latency_ms_n");
          c.add("latency_bucket", latencyBucket(lat));
        }
        break;
      }
      case "detect": {
        const d = typeof e.decision === "string" ? decisions.get(e.decision) : undefined;
        if (e.tier === "possible") {
          // runtime 0.3.0's possible tier: its own metrics, never a detection (no tier, or any other value, is one)
          x("possible");
          x("possible_diagnosis", ekey(e.diagnosis, "(unknown)"));
          if (d) {
            const route = str(d.route) ?? "(unknown)";
            c.add("possible_route", route);
            c.add("possible_issue", `${str(e.diagnosis) ?? "(unknown)"}\t${route}`);
            const fn = str(d.fn);
            if (fn) c.add("possible_fn", fn);
          }
          break;
        }
        x("detections");
        x("detect_diagnosis", ekey(e.diagnosis, "(unknown)"));
        c.add("detect_trigger", str(e.trigger) ?? "(unknown)");
        if (typeof e.decision === "string") detected.add(e.decision);
        if (d) {
          c.add("detect_route", str(d.route) ?? "(unknown)");
          // type x page, for the dashboard's "where" view (tab-separated: diagnosis, route)
          c.add("detect_issue", `${str(e.diagnosis) ?? "(unknown)"}\t${str(d.route) ?? "(unknown)"}`);
          const fn = str(d.fn);
          if (fn) c.add("fn_detect", fn);
        } else {
          recent.push({ kind: "detect", trigger: str(e.trigger), diagnosis: str(e.diagnosis), confidence: num(e.p) });
        }
        break;
      }
      case "action": {
        const outcome = str(e.outcome) ?? "(unknown)";
        x("action_outcome", cutKey(outcome));
        if (outcome === "applied") c.add("intervention", str(e.action) ?? "(unknown)");
        break;
      }
      case "veto":
        x("vetoes");
        break;
      case "breaker":
        if (e.tripped === true) x("breaker_trips");
        break;
      case "model-error":
        c.add("model_error_events", str(e.code) ?? "error");
        break;
      case "summary": {
        const prevSeq = num(summary?.seq) ?? -1;
        if (!summary || (num(e.seq) ?? 0) >= prevSeq) summary = e;
        break;
      }
      case "interactions":
        interactions(ix, e, visits, batch.country, batch.runtime);
        break;
      case "error": {
        // an app with no web page, through its Sentry SDK (src/sentry.ts): its own metrics, never a detection
        const r = batch.errors === true ? errorRow(e) : null;
        if (!r) break;
        const kind = `${r.type}\t${r.place}`;
        c.add("errors");
        c.add("error_type", r.type);
        c.add("error_issue", kind);
        errors.delete(kind);
        errors.set(kind, r);
        break;
      }
    }
  }

  for (const [id, d] of decisions) {
    const acted = d.acted === true;
    if (!acted && !detected.has(id)) continue;
    recent.push({
      kind: detected.has(id) ? "detect" : "acted",
      route: str(d.route),
      fn: str(d.fn),
      trigger: str(d.trigger),
      diagnosis: str(d.diagnosis),
      action: str(d.action),
      ran: str(d.ran),
      // the diagnosis confidence, which is what the dashboard shows next to the diagnosis (not p(action))
      confidence: num(d.diagnosisConfidence),
      mode: str(d.effectiveMode),
      executed: d.executed === true,
      acted,
    });
  }
  return { counters: c, ix, recent: recent.slice(-100), exact, seqs, summary: summary ? summaryValues(summary) : undefined, visits, errors: [...errors.values()].slice(-ERROR_ROWS) };
}

/**
 * Per-page-load state (sessions.counts, JSON). `hw` is what the dashboard counters already hold for the page load (the
 * high-water mark), `sb` the seq of the newest summary applied, `cov` per metric the seq of the newest applied summary
 * that carried it (events before it are in that count), `seen` the event seq ranges already counted, `rev` a revision
 * bumped on every write (the concurrency guard). `base`: what was counted
 * before is unknown except for these metrics (state written by the previous worker version, or a page load quiet for
 * longer than SESSION_KEEP_MS whose state was swept, or one whose place another page load took); the next summary then
 * sets the baseline for the other metrics instead of being counted, so nothing is counted twice. `cut`: the same for
 * these metrics only, whose keys were too much text to keep (stateJson). `id`: in a row page loads share
 * (PAGE_LOAD_SLOTS), the one it belongs to now.
 */
export interface SidState {
  v: 2;
  rev: number | null;
  sb: number;
  cov: Record<string, number>;
  seen: [number, number][];
  hw: Exact;
  base?: string[];
  cut?: string[];
  id?: string;
  /** The page is on localhost (its session event said so). */
  local?: true;
}

/** Read a sessions row (null when there is none). Exported for tests. */
export function parseState(raw: string | null | undefined, summary?: SummaryValues): SidState {
  const fresh = (): SidState => ({ v: 2, rev: null, sb: -1, cov: {}, seen: [], hw: {} });
  if (raw === null || raw === undefined) {
    const st = fresh();
    if (summary && summary.at > SESSION_KEEP_MS) st.base = [];
    return st;
  }
  let j: Ev = {};
  try {
    j = obj(JSON.parse(raw));
  } catch {
    /* corrupt: a baseline below */
  }
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((m): m is string => typeof m === "string") : []);
  if (j.v === 2) {
    const cov: Record<string, number> = {};
    for (const [m, q] of Object.entries(obj(j.cov))) if (seqOf(q) !== null) cov[m] = q as number;
    const st: SidState = {
      v: 2,
      rev: num(j.rev) ?? null,
      sb: num(j.sb) ?? -1,
      cov,
      seen: (Array.isArray(j.seen) ? j.seen : [])
        .filter((r): r is [number, number] => Array.isArray(r) && seqOf(r[0]) !== null && seqOf(r[1]) !== null)
        .map(([a, b]) => [a, b] as [number, number]),
      hw: exactOf(j.hw),
    };
    if (Array.isArray(j.base)) st.base = strs(j.base);
    if (Array.isArray(j.cut)) st.cut = strs(j.cut);
    if (typeof j.id === "string") st.id = j.id;
    if (j.local === true) st.local = true;
    return st;
  }
  const st = fresh();
  st.base = [];
  if ("failOpen" in j || "modelErrors" in j) {
    // the previous format, { failOpen, modelErrors }: the summary values already counted for those two metrics
    st.base = ["fail_open", "model_errors"];
    st.hw = { fail_open: countMap(j.failOpen), model_errors: countMap(j.modelErrors) };
  }
  return st;
}

function addRanges(seen: [number, number][], seqs: number[]): [number, number][] {
  const all: [number, number][] = [...seen.map(([a, b]) => [a, b] as [number, number]), ...seqs.map((q) => [q, q] as [number, number])];
  all.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of all) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  while (out.length > MAX_RANGES) {
    // join the two closest ranges: a late event in the gap is then skipped, never counted twice
    let best = 1;
    for (let i = 2; i < out.length; i++) if (out[i]![0] - out[i - 1]![1] < out[best]![0] - out[best - 1]![1]) best = i;
    out[best - 1]![1] = out[best]![1];
    out.splice(best, 1);
  }
  return out;
}

/**
 * Fold one batch into a page load's exact counts. Pure (exported for tests). Two lower bounds of the true cumulative
 * count: what was counted plus the batch's new events (events already counted, or covered by a summary applied before,
 * are skipped), and the batch's newest summary plus its events after that summary. The counters get the difference
 * between the larger one and what they already hold, so a repeated, split or out-of-order batch adds nothing twice.
 */
export function advance(prev: SidState, contribs: Contribution[], seqs: number[], summary: SummaryValues | undefined): { next: SidState; delta: Exact } {
  const sum = summary && summary.seq > prev.sb ? summary : undefined;
  const seen = (q: number) => prev.seen.some(([lo, hi]) => q >= lo && q <= hi);
  const covered = (m: string, q: number) => q < (prev.cov[m] ?? -1);
  const fresh: Exact = {};
  const after: Exact = {};
  for (const x of contribs) {
    if (x.seq !== null && (seen(x.seq) || covered(x.m, x.seq))) continue;
    put(fresh, x.m, x.k, x.n, true);
    if (sum && (x.seq === null || x.seq > sum.seq)) put(after, x.m, x.k, x.n, true);
  }
  const want: Exact = {};
  for (const src of [prev.hw, fresh]) for (const [m, row] of Object.entries(src)) for (const [k, n] of Object.entries(row)) put(want, m, k, n, true);
  if (sum) {
    for (const [m, row] of Object.entries(sum.values)) {
      for (const k of new Set([...Object.keys(row), ...Object.keys(after[m] ?? {})])) {
        const est = (row[k] ?? 0) + (after[m]?.[k] ?? 0);
        if (est > (want[m]?.[k] ?? 0)) put(want, m, k, est, false);
      }
    }
  }
  // what was counted before is not known for these: a summary's value is their baseline, its events are counted
  const pending = (m: string) => (prev.base !== undefined && !prev.base.includes(m)) || prev.cut?.includes(m) === true;
  const delta: Exact = {};
  const hw: Exact = {};
  for (const [m, row] of Object.entries(want)) {
    for (const [k, w] of Object.entries(row)) {
      const have = prev.hw[m]?.[k] ?? 0;
      // baseline pending: count this batch's new events, not the summary's jump (that was partly counted before)
      const d = sum && pending(m) ? (fresh[m]?.[k] ?? 0) : Math.max(0, w - have);
      if (d > 0) put(delta, m, k, d, true);
      if (Math.max(have + d, w) > 0) put(hw, m, k, Math.max(have + d, w), false);
    }
  }
  const cov = { ...prev.cov };
  if (sum) for (const m of Object.keys(sum.values)) cov[m] = Math.max(cov[m] ?? -1, sum.seq);
  const next: SidState = { v: 2, rev: (prev.rev ?? 0) + 1, sb: sum ? sum.seq : prev.sb, cov, seen: addRanges(prev.seen, seqs), hw };
  if (prev.base && !sum) next.base = prev.base;
  const cut = prev.cut?.filter((m) => !sum || !(m in sum.values));
  if (cut?.length) next.cut = cut;
  return { next, delta };
}

/**
 * The state as JSON, at most STATE_MAX bytes. One that is larger (only a made-up page load's) leaves out the counts of
 * the metric with the most text in its keys, then the next one's: such a metric is `cut`, its later events are counted
 * and its next summary is a baseline. The plain totals, a number each, always stay, so they stay exact.
 */
function stateJson(s: SidState): string {
  let j = JSON.stringify(s);
  if (byteLength(j) <= STATE_MAX) return j;
  const hw = { ...s.hw };
  const cut = new Set(s.cut);
  const bySize = Object.entries(s.hw)
    .filter(([, row]) => Object.keys(row).some((k) => k !== ""))
    .map(([m, row]) => [m, byteLength(JSON.stringify(row))] as const)
    .sort((a, b) => b[1] - a[1]);
  for (const [m] of bySize) {
    delete hw[m];
    cut.add(m);
    j = JSON.stringify({ ...s, hw, cut: [...cut] } satisfies SidState);
    if (byteLength(j) <= STATE_MAX) break;
  }
  return j;
}

/** Before a metric's name: what of it came from pages on localhost. */
export const LOCAL = "local_";
/** The exact metrics counted a second time for such a page. */
const LOCAL_METRICS = ["sessions", "detections", "checks", "detect_diagnosis", "check_kind"];

/**
 * Whether a page's host is the visitor's own computer. Only the loopback names: an app on a private network or on a
 * .local name can be a company's real one.
 */
export function isLocalhost(host: string | undefined): boolean {
  const h = (host ?? "").toLowerCase().replace(/:\d+$/, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "[::1]" || h === "0.0.0.0" || /^127(?:\.\d{1,3}){3}$/.test(h);
}

/**
 * What a batch of a page on localhost adds to the local_* counters: the same as to the counters themselves. The first
 * batch that says so may come after others of its page load: then everything counted of it so far.
 */
function localCounts(prev: SidState, next: SidState, delta: Exact): [string, string, number][] {
  const out: [string, string, number][] = [];
  for (const m of LOCAL_METRICS) {
    // with a baseline (SidState.base, cut) the state also holds what was never counted
    const from = prev.local || prev.base || prev.cut?.includes(m) ? delta : next.hw;
    for (const [k, n] of Object.entries(from[m] ?? {})) out.push([`${LOCAL}${m}`, k, n]);
  }
  return out;
}

/** The page load's state revision, NULL when there is no row, no revision (older format) or the JSON is corrupt. */
const REV_OF = (col: string) => `(CASE WHEN json_valid(${col}) THEN json_extract(${col}, '$.rev') END)`;
interface Guard {
  sidHash: string;
  rev: number | null;
}

/** Counters for a bucket, while the page load's state still has the revision this batch read (see aggregate). */
const guarded = (g: Guard) => ({ sql: `(SELECT ${REV_OF("counts")} FROM sessions WHERE sid_hash = ?5) IS ?6`, params: [g.sidHash, g.rev] });

/**
 * Aggregate one accepted batch for a known token. The event counters, recent rows and last_event go in one
 * db.batch() with the exact totals; those are guarded by the page load's state revision and the state is written last
 * in the same transaction. When another batch of the same page load wrote its state in between, the guarded part did
 * nothing: read the state again and retry that part alone (the event counters are never written twice).
 *
 * What one app can add is bounded (src/rows.ts). Past the day's ROW_LIMITS:
 * - page_loads: a new page load's state goes into one of the app's PAGE_LOAD_SLOTS rows, the one its id falls on, and
 *   takes the place of the page load that had it. Its totals are as exact as any other's while the row is its own. One
 *   that lost its place between two of its batches goes on by its events, and its next summary is a baseline: what only
 *   that summary says is not counted, and nothing is counted twice. Two page loads share a row once in 65,536. A page
 *   load that has a row of its own keeps it.
 * - visits: a new visit gets no row, so it is missing from entry and exit pages, bounces and funnels; its page views
 *   and clicks go on, and it is counted (ix_unkept: visitStats adds those). A visit that has a row keeps it.
 */
export async function aggregate(db: D1Like, token: string, batch: AggBatch, now: Date): Promise<void> {
  const { counters, ix, recent, exact, seqs, summary, visits, errors } = summarize(batch);
  const onLocalhost = batch.events.some((e) => e.t === "session" && isLocalhost(str(e.host)));
  const iso = now.toISOString();
  const day = dayKey(now);
  const hour = hourKey(now);

  const plain: D1Stmt[] = [db.prepare("UPDATE projects SET last_event = ?1, first_event = COALESCE(first_event, ?1) WHERE token = ?2").bind(iso, token)];
  for (const r of recent) {
    plain.push(
      db
        .prepare("INSERT INTO recent (token, t, route, fn, trigger, diagnosis, action, ran, confidence, mode, executed, acted, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(token, iso, r.route ?? null, r.fn ?? null, r.trigger ?? null, r.diagnosis ?? null, r.action ?? null, r.ran ?? null, r.confidence ?? null, r.mode ?? null, r.executed === undefined ? null : r.executed ? 1 : 0, r.acted === undefined ? null : r.acted ? 1 : 0, r.kind),
    );
  }
  if (recent.length) {
    plain.push(
      db
        .prepare("DELETE FROM recent WHERE token = ?1 AND id < (SELECT id FROM recent WHERE token = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)")
        .bind(token, RECENT_CAP - 1),
    );
  }
  // each kind of error's row (src/sentry.ts): created by its first one, then its latest one's message and stack
  for (const r of errors) {
    plain.push(
      db
        .prepare(
          "INSERT INTO errors (token, type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT (token, type, place) DO UPDATE SET message = excluded.message, level = excluded.level, handled = excluded.handled, stack = excluded.stack, " +
            "platform = excluded.platform, sdk = excluded.sdk, release = excluded.release, environment = excluded.environment, last_seen = excluded.last_seen",
        )
        .bind(token, r.type, r.place, r.message, r.level, r.handled === null ? null : r.handled ? 1 : 0, JSON.stringify(r.stack), r.platform, r.sdk, r.release, r.environment, iso, iso),
    );
  }
  if (errors.length) {
    plain.push(
      db
        .prepare("DELETE FROM errors WHERE token = ?1 AND rowid IN (SELECT rowid FROM errors WHERE token = ?1 ORDER BY last_seen DESC, rowid DESC LIMIT -1 OFFSET ?2)")
        .bind(token, ERROR_KINDS),
    );
  }

  const sidHash = (await sha256Hex(`${token}:${batch.sid}`)).slice(0, 32);
  // the shared row this page load falls on, used past the day's limit
  const slot = `${token}:${parseInt(sidHash.slice(0, 8), 16) % PAGE_LOAD_SLOTS}`;
  const visitRows = new Map<string, VisitPart>();
  for (const [v, part] of visits) visitRows.set((await sha256Hex(`${token}:visit:${v}`)).slice(0, 32), part);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    // the page load's state, in a row of its own or in a shared one; how many rows the app has added today, and the day
    // before (a page load that began then); and the visits of this batch that have a row
    const row = await db
      .prepare(
        `SELECT (SELECT counts FROM sessions WHERE sid_hash = ?1) AS counts, (SELECT counts FROM sessions WHERE sid_hash = ?5) AS shared, ` +
          `${rowsToday("page_loads", "?2", "?3")} AS loads, ${rowsToday("page_loads", "?2", "?4")} AS before` +
          (visitRows.size
            ? `, ${rowsToday("visits", "?2", "?3")} AS visits, (SELECT json_group_array(json_array(visit_hash, pages, length(CAST(entry || routes AS BLOB)), length(CAST(exit AS BLOB)), CASE WHEN pages >= ${VISIT_ROUTES} THEN routes END)) FROM visits WHERE visit_hash IN (SELECT value FROM json_each(?6))) AS known`
            : ""),
      )
      .bind(sidHash, token, day, dayBefore(day), slot, ...(visitRows.size ? [JSON.stringify([...visitRows.keys()])] : []))
      .first<{ counts: string | null; shared: string | null; loads: number; before: number; visits?: number; known?: string }>();
    const full = (Number(row?.loads) || 0) >= ROW_LIMITS.page_loads;
    const shared = row?.shared == null ? null : parseState(row.shared);
    const own = row?.counts != null;
    const resident = !own && shared?.id === sidHash;
    const inSlot = !own && (resident || full);
    const prev = parseState(own ? row!.counts : resident ? row!.shared : null, summary);
    if (!own && !resident) {
      // new here. Unless this is a page load's first batch, one that came while the app was past its limit may have
      // been counted already and lost its place since
      if ((full || (Number(row?.before) || 0) >= ROW_LIMITS.page_loads) && !exact.some((x) => x.m === "sessions")) prev.base = [];
      if (inSlot) prev.rev = shared?.rev ?? null;
    }
    const at = inSlot ? slot : sidHash;
    const { next, delta } = advance(prev, exact, seqs, summary);
    if (prev.local || onLocalhost) next.local = true;
    const state = stateJson(inSlot ? { ...next, id: sidHash } : next);
    const ec = new Counters();
    for (const [m, r] of Object.entries(delta)) for (const [k, n] of Object.entries(r)) ec.add(m, k, n);
    const local = next.local ? localCounts(prev, next, delta) : [];
    const guard = guarded({ sidHash: at, rev: prev.rev });
    // a batch whose every event was already counted is a repeat: its event counters and recent rows are skipped too
    const repeat = seqs.length > 0 && seqs.every((q) => prev.seen.some(([lo, hi]) => q >= lo && q <= hi));
    const once: D1Stmt[] = [];
    if (attempt === 0 && !repeat) {
      const v = visitStmts(db, token, iso, countryKey(batch.country), visitRows, Number(row?.visits) || 0, row?.known);
      if (v.unkept) ix.add(UNKEPT, "", v.unkept);
      const all = [...counters.entries(), ...ix.entries()];
      if (next.local) all.push(...all.filter(([m]) => m === "detect_issue").map(([m, k, n]): [string, string, number] => [`${LOCAL}${m}`, k, n]));
      once.push(...addCounters(db, "daily", token, day, [...all, [ROWS_METRIC, "visits", v.added]]), ...addCounters(db, "hourly", token, hour, all), ...plain, ...v.stmts);
    }
    const added: [string, string, number] = [ROWS_METRIC, "page_loads", own || inSlot ? 0 : 1];
    const out = await db.batch([
      ...once,
      ...addCounters(db, "daily", token, day, [...ec.entries(), ...local, added], guard),
      ...addCounters(db, "hourly", token, hour, [...ec.entries(), ...local], guard),
      db
        .prepare(
          "INSERT INTO sessions (sid_hash, token, day, counts) VALUES (?, ?, ?, ?) ON CONFLICT (sid_hash) DO UPDATE SET counts = excluded.counts, day = excluded.day " +
            `WHERE ${REV_OF("sessions.counts")} IS ? RETURNING sid_hash`,
        )
        .bind(at, token, day, state, prev.rev),
    ]);
    const res = out[out.length - 1] as { results?: unknown[] } | null | undefined;
    if (res?.results?.length) return;
  }
}

/** Counter: visits past the day's limit, which have no row. */
const UNKEPT = "ix_unkept";

/**
 * Each visit's row: created by its first batch with where it came from (in whichever batch the view that opened it
 * arrives), then its exit page, page count and routes: every one up to VISIT_ROUTES page views, after that the pages it
 * was not on yet, up to VISIT_CHARS.
 * `known`: the visits of this batch that have a row ([hash, pages, bytes of its entry page and routes, bytes of its
 * exit page, and its routes once it is past VISIT_ROUTES]). `rows`: the places the app's visits took today; past the limit a visit without a row gets none, and a
 * row whose text would take another place keeps the text it has. `added`: the places this takes. `unkept`: the visits
 * it opened that got no row.
 */
function visitStmts(db: D1Like, token: string, iso: string, country: string | null, visits: Map<string, VisitPart>, rows: number, known: string | undefined): { stmts: D1Stmt[]; added: number; unkept: number } {
  const had = new Map<string, [number, number, number, string | null]>();
  for (const [hash, ...x] of JSON.parse(known ?? "[]") as [string, number, number, number, string | null][]) had.set(hash, x);
  let added = 0;
  let unkept = 0;
  const stmts: D1Stmt[] = [];
  for (const [hash, part] of visits) {
    const was = had.get(hash);
    const entry = part.routes[0]!;
    const exit = part.routes[part.routes.length - 1]!;
    const list = part.routes.map((r) => `\t${r}\t`);
    const before = was?.[3];
    // a tab opened again is where a funnel can start and no new purchase: OLD_TAB says so to src/wins.ts
    const routes = (part.old && !was ? OLD_TAB : "") + (typeof before !== "string" ? list : before.length < VISIT_CHARS ? [...new Set(list)].filter((r) => !before.includes(r)) : []).join("");
    const more = visitPlaces((was ? was[1] : byteLength(entry)) + byteLength(routes) + byteLength(exit)) - (was ? visitPlaces(was[1] + was[2]) : 0);
    if (more > 0 && rows + added + more > ROW_LIMITS.visits) {
      if (was) stmts.push(db.prepare("UPDATE visits SET updated = ?, pages = pages + ? WHERE visit_hash = ?").bind(iso, part.routes.length, hash));
      else if (part.entry) unkept++;
      continue;
    }
    added += Math.max(0, more);
    stmts.push(
      db
        .prepare(
          "INSERT INTO visits (visit_hash, token, started, updated, entry, exit, pages, routes, source, country, again) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT (visit_hash) DO UPDATE SET updated = excluded.updated, exit = excluded.exit, pages = visits.pages + excluded.pages, routes = visits.routes || excluded.routes, " +
            // the batch that opened the visit may arrive after a later one
            "source = COALESCE(visits.source, excluded.source), country = COALESCE(visits.country, excluded.country), again = COALESCE(visits.again, excluded.again)",
        )
        .bind(hash, token, iso, iso, entry, exit, part.routes.length, routes, part.source ?? null, country, part.again === undefined ? null : part.again ? 1 : 0),
    );
  }
  return { stmts, added, unkept };
}

// --------------------------------------------------------------------------------------------- stats

/** 90d, 180d and 1y: account dashboards on a plan with that much history (src/plans.ts); link dashboards use RANGES. */
export type Range = "24h" | "7d" | "30d" | "90d" | "180d" | "1y";
export const RANGES: Range[] = ["24h", "7d", "30d"];
const SERIES_METRICS = ["sessions", "decisions", "detections", "acted", "possible", "checks", "ix_views", "ix_sessions", "local_sessions", "local_detections", "local_checks"];
/** The totals compared with the period before. */
const PREV_METRICS = ["sessions", "detections", "acted", "checks", "ix_views", "ix_sessions"];

export interface Stats {
  name: string;
  token: string;
  created: string;
  lastEvent: string | null;
  range: Range;
  from: string;
  generated: string;
  totals: Record<string, number>;
  /** Top 25 keys per metric (200 for the type x page metrics `detect_issue`, `possible_issue` and `check_issue`, and the ix_* ones). */
  breakdowns: Record<string, { key: string; count: number }[]>;
  /** Distinct keys per metric in the period, before the top-N cut (e.g. how many pages had a problem). */
  distinct: Record<string, number>;
  /**
   * Per bucket; `possible` is the lower-confidence tier, never part of `detections`; `checks` the measured visual
   * checks' findings, never part of `detections` either; `ix_views` the page views and `ix_sessions` the visits counted
   * by interaction analytics; `local_*` what of them came from pages on localhost, when any did.
   */
  series: { bucket: string; sessions: number; decisions: number; detections: number; acted: number; possible: number; checks: number; ix_views: number; ix_sessions: number; local_sessions?: number; local_detections?: number; local_checks?: number }[];
  /** Detections per bucket by diagnosis (the dashboard's stacked timeline). */
  typeSeries: { bucket: string; counts: Record<string, number> }[];
  /** Measured check findings per bucket by check kind (their cards' sparklines). */
  checkSeries: { bucket: string; counts: Record<string, number> }[];
  /** The same totals over the period just before this one (deltas). */
  previous: { sessions: number; detections: number; acted: number; checks: number; ix_views: number; ix_sessions: number };
  recent: Record<string, unknown>[];
  /** Interaction analytics: the visits that started in the period (visits are kept 90 days whatever the plan). */
  visits: VisitStats;
  /** The app's funnels and, per step, the visits that started in the period and reached it in order. */
  funnels: FunnelStats[];
  /** The pages that mean a win, the visits that reached them and where visits came from (src/wins.ts); null when unread. */
  wins?: WinStats | null;
  /** What went well, in words (src/wins.ts goodNews); absent for the recorded demo, whose numbers are an estimate. */
  good?: Good;
  /** What the developer's coding agent reported through @genclass/mcp in the period (agentStats); off unless the developer turned reporting on. */
  agent: AgentStats;
  /**
   * The kinds of error an app with no web page reported through its Sentry SDK and that were seen in the period
   * (src/sentry.ts), the latest first, at most 50; `totals.errors` counts every one. Absent from the sample's stats.
   */
  errors?: ErrorKind[];
  /**
   * Metrics whose list may miss names: on some day of the period the app was sent more of them than can be read
   * (src/rows.ts countKeys; only a day from before the limits there). Totals and the counts listed are right.
   */
  partial?: string[];
  /** The recorded demo's estimate stands in for the measured counts (src/demo.ts). */
  demo?: boolean;
  /** The app had page loads and has sent nothing since before the period: that is no news, never "nothing broke". */
  silent?: true;
  /** What the app's plan leaves out of this answer (stripAnalytics); absent when it leaves nothing out. */
  locked?: StatsLock;
}

/** One kind of error (its type and place) with the latest one's message and stack, and how many in the period. */
export interface ErrorKind extends ErrorRow {
  first: string;
  last: string;
  count: number;
}

/** Why a part of the stats is missing: the first plan that includes it (null: none does) and where the plans are. */
export interface StatsLock {
  analytics: { plan: string | null; upgrade_url: string };
  /** The problem lists, pages, activity and fix prompts (plans.json entitlement `problems`): no plan on sale leaves them out since version 9. */
  problems?: { plan: string | null; upgrade_url: string; trial_days: number | null; price: string | null };
  /**
   * How to fix each problem (plans.json entitlement `prompts`; Free leaves it out since 2026-11-30): the page shows the
   * problems without their "Fix:" advice and coding-agent prompts, and names the plan that has them.
   */
  prompts?: { plan: string | null; upgrade_url: string; trial_days: number | null; price: string | null };
  /**
   * Past the plan's monthly problems limit (plans.json limits.problems_per_month; Free: 5,000): the lists hold the
   * month's problems found before `from` (a UTC day); the `held` ones found since are in the totals and charts only,
   * and the plan named here lists them. `used` is the month's problems so far, `resets` when the next month starts.
   */
  limit?: { limit: number; used: number; held: number; from: string; resets: string; plan: string | null; upgrade_url: string; trial_days: number | null; price: string | null };
}

/**
 * The stats as a plan without visitor analytics sees them (src/plans.ts hasAnalytics): every ix_* total, breakdown and
 * distinct count, the page-view and visit series, the visits and the funnels are left out, and `locked.analytics` says
 * which plan shows them. Nothing is deleted: the counters stay in D1, so the same request answers in full once the
 * app's plan includes analytics. Pure; the detections, checks, pages and agent reports are untouched.
 */
export function stripAnalytics(s: Stats, lock: StatsLock["analytics"]): Stats {
  const keep = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith("ix_")));
  const out: Stats = {
    ...s,
    totals: keep(s.totals),
    breakdowns: keep(s.breakdowns),
    distinct: keep(s.distinct),
    series: s.series.map((r) => ({ ...r, ix_views: 0, ix_sessions: 0 })),
    previous: { ...s.previous, ix_views: 0, ix_sessions: 0 },
    visits: { sessions: 0, pages: 0, bounces: 0, entry: [], exit: [] },
    funnels: [],
    wins: null,
    locked: { ...(s.locked ?? {}), analytics: lock },
  };
  // what is left to say without visits: how many page loads had no problem
  if (s.good) out.good = goodNews(out);
  return out;
}

/**
 * The stats as a plan without the `problems` entitlement sees them (Free since 2026-11-12, the owner's "limit free
 * fully"): the totals, the previous period's totals and the series stay; every breakdown but visitor analytics' (which
 * its own entitlement decides), the latest events, the list of errors and the agent's log are left out, and
 * `locked.problems` says which plan shows them. Nothing is deleted: the same request answers in full once the app's
 * plan includes them. Pure.
 */
export function stripProblems(s: Stats, lock: NonNullable<StatsLock["problems"]>): Stats {
  return {
    ...s,
    breakdowns: Object.fromEntries(Object.entries(s.breakdowns).filter(([k]) => k.startsWith("ix_"))),
    // the charts keep their bars, one kind each: how many, not which
    typeSeries: s.typeSeries.map((b) => ({ bucket: b.bucket, counts: { problems: Object.values(b.counts).reduce((x, y) => x + y, 0) } })),
    checkSeries: s.checkSeries.map((b) => ({ bucket: b.bucket, counts: { checks: Object.values(b.counts).reduce((x, y) => x + y, 0) } })),
    // the agent's counts stay; what it found and its log (kinds and pages) are Pro's
    agent: { ...s.agent, findings: [], log: [] },
    recent: [],
    // how many errors stays (totals.errors); which, where and their stacks are Pro's
    ...(s.errors ? { errors: [] } : {}),
    locked: { ...(s.locked ?? { analytics: undefined as never }), problems: lock } as StatsLock,
  };
}

/**
 * The stats as a plan without the `prompts` entitlement sees them (Free since 2026-11-30, the owner: "free doesn't get
 * problem fixes with prompts, they just get the problem"): nothing is left out of the numbers, since the page script
 * builds the "Fix:" advice and the coding-agent prompts from its own text; `locked.prompts` tells it to leave them out
 * and which plan has them. Pure.
 */
export function lockPrompts(s: Stats, lock: NonNullable<StatsLock["prompts"]>): Stats {
  return { ...s, locked: { ...(s.locked ?? { analytics: undefined as never }), prompts: lock } as StatsLock };
}

/** What the problem lists, their pages and kinds are drawn from (the breakdowns a monthly problems limit holds). */
export const PROBLEM_DETAIL = ["detect_issue", "detect_route", "detect_diagnosis", "detect_trigger", "fn_detect", "possible_issue", "possible_route", "possible_diagnosis", "possible_fn", "check_issue", "check_kind", "error_type", "error_issue", "local_detect_issue", "local_detect_diagnosis", "local_check_kind"];

/**
 * The stats as a plan past its monthly problems limit sees them (src/usage.ts limitProblems; Free past 5,000 in a
 * month, the owner's call of 2026-11-30): the problem breakdowns count only the buckets before `lock.from` (the UTC day
 * whose problems took the month past the limit), the kind charts' buckets from that day on keep their bars with one
 * kind each (how many, not which), the latest events from that day on are left out, the Sentry errors' kinds keep only
 * those seen before it (with their count from before it), and `locked.limit` says how many were held and which plan
 * lists them. The totals, the series and everything else stay. Nothing is deleted: the same
 * request answers in full on a plan without the limit, and the next month starts with every problem listed again.
 */
export async function holdProblems(db: D1Like, s: Stats, token: string, lock: NonNullable<StatsLock["limit"]>): Promise<Stats> {
  const hourly = s.range === "24h";
  const table = hourly ? "hourly" : "daily";
  const cut = hourly ? `${lock.from}T00` : lock.from;
  // the period's buckets before it (every bucket has its bar), each kind's keys read by the primary key (src/rows.ts)
  const buckets = s.series.map((x) => x.bucket).filter((x) => x < cut);
  const counted = await countKeys(db, table, token, buckets, PROBLEM_DETAIL);
  const breakdowns = Object.fromEntries(Object.entries(s.breakdowns).filter(([k]) => !PROBLEM_DETAIL.includes(k)));
  const distinct = Object.fromEntries(Object.entries(s.distinct).filter(([k]) => !PROBLEM_DETAIL.includes(k)));
  for (const [m, list] of Object.entries(counted.top)) breakdowns[m] = list.filter((x) => x.count > 0);
  for (const m of PROBLEM_DETAIL) {
    if (!breakdowns[m]) continue;
    const list = (breakdowns[m] = cleanRows(m, breakdowns[m]!));
    distinct[m] = list.length;
    topOf(m, list);
  }
  for (const [m, rest] of Object.entries(counted.rest)) distinct[m] = (distinct[m] ?? 0) + rest.keys;
  const held = (b: string): boolean => b >= cut;
  const fromIso = `${lock.from}T00:00:00.000Z`;
  const before = new Map((breakdowns.error_issue ?? []).map((x) => [x.key, x.count]));
  return {
    ...s,
    breakdowns,
    distinct,
    typeSeries: s.typeSeries.map((b) => (held(b.bucket) ? { bucket: b.bucket, counts: { problems: Object.values(b.counts).reduce((x, y) => x + y, 0) } } : b)),
    checkSeries: s.checkSeries.map((b) => (held(b.bucket) ? { bucket: b.bucket, counts: { checks: Object.values(b.counts).reduce((x, y) => x + y, 0) } } : b)),
    recent: s.recent.filter((x) => typeof x.t !== "string" || x.t < fromIso),
    ...(s.errors ? { errors: s.errors.filter((e) => e.first < fromIso && (before.get(`${e.type}\t${e.place}`) ?? 0) > 0).map((e) => ({ ...e, count: before.get(`${e.type}\t${e.place}`) ?? 0 })) } : {}),
    locked: { ...(s.locked ?? { analytics: undefined as never }), limit: lock } as StatsLock,
  };
}

// --------------------------------------------------------------------------------------------- visits and funnels

export interface VisitStats {
  /** Visits that started in the period. */
  sessions: number;
  /**
   * How many of them have a row, when that is not all of them (past the day's limit a visit is only counted,
   * src/rows.ts ROW_LIMITS): `pages`, `bounces`, `entry`, `exit` and the funnels are of these, so shares are too.
   */
  kept?: number;
  /** The page views of those with a row, and how many of those had one page view only. */
  pages: number;
  bounces: number;
  /** Top 25 entry and exit pages of those visits. */
  entry: { key: string; count: number }[];
  exit: { key: string; count: number }[];
}
export interface Funnel {
  name: string;
  /** Routes as the dashboard keys them; one ending in "*" matches every route that starts with what comes before it. */
  steps: string[];
}
export interface FunnelStats extends Funnel {
  /** Per step, the visits whose routes include every step up to this one, in that order. */
  counts: number[];
}
export const MAX_FUNNELS = 5;
export const MIN_STEPS = 2;
export const MAX_STEPS = 6;
const FUNNEL_NAME_MAX = 60;

/** A funnel step: a route (normalised like the runtime's), or a route prefix ending in "*". Null when it is not one. */
export function funnelStep(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  const prefix = s.endsWith("*");
  // a visit keeps an accent or a space as the address bar has it (%C3%A9, %20), and 100 characters of a page
  const r = normalizeRoute(prefix ? s.slice(0, -1) : s)
    ?.replace(/[^\x21-\x7e]+|["<>`{}]+/g, (c) => (c.includes("\t") ? c : encodeURIComponent(c.toWellFormed())));
  if (!r || r.includes("*") || r.includes("\t")) return null;
  return prefix ? `${visitRoute(r)}*` : visitRoute(r);
}

/** Check funnels sent by the dashboard: the cleaned list, or why it was refused. */
export function cleanFunnels(v: unknown): Funnel[] | { error: string } {
  if (!Array.isArray(v)) return { error: "funnels must be an array" };
  if (v.length > MAX_FUNNELS) return { error: `at most ${MAX_FUNNELS} funnels` };
  const out: Funnel[] = [];
  for (const [i, f] of v.entries()) {
    const o = obj(f);
    if (!Array.isArray(o.steps) || o.steps.length < MIN_STEPS || o.steps.length > MAX_STEPS) return { error: `a funnel has ${MIN_STEPS} to ${MAX_STEPS} steps` };
    const steps: string[] = [];
    for (const raw of o.steps) {
      const st = funnelStep(raw);
      if (!st) return { error: `not a page route: ${chars(String(raw), 60)} (a step starts with /)` };
      steps.push(st);
    }
    const name = typeof o.name === "string" ? sanitizeName(o.name).slice(0, FUNNEL_NAME_MAX).trim() : "";
    out.push({ name: name && name !== "Untitled app" ? name : `Funnel ${i + 1}`, steps });
  }
  return out;
}

/** The funnels stored for an app (projects.funnels); [] when none or unreadable. */
export function parseFunnels(raw: unknown): Funnel[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const f = cleanFunnels(JSON.parse(raw));
    return Array.isArray(f) ? f : [];
  } catch {
    return [];
  }
}

/** Save an app's funnels (the whole list). */
export async function saveFunnels(db: D1Like, token: string, funnels: Funnel[]): Promise<void> {
  await db.prepare("UPDATE projects SET funnels = ? WHERE token = ?").bind(funnels.length ? JSON.stringify(funnels) : null, token).run();
}

/**
 * PUT .../funnels with `{ funnels: [{ name, steps }] }` (application/json, at most 4 KB): replace the app's funnels.
 * Shared by the private link (above) and account mode (src/auth.ts), which authenticate first.
 */
export async function putFunnels(request: Request, db: D1Like, token: string): Promise<Response> {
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
  const f = cleanFunnels((body as { funnels?: unknown } | null)?.funnels);
  if (!Array.isArray(f)) return json(400, { ok: false, error: f.error });
  await saveFunnels(db, token, f);
  return json(200, { ok: true, funnels: f });
}

/** What a visit's route list ("\t/a\t\t/b\t") holds when it reached `step`: for instr, which has no limit on length. */
export const stepNeedle = (step: string): string => (step.endsWith("*") ? `\t${step.slice(0, -1)}` : `\t${step}\t`);

/**
 * A visit's pages with the characters the page list percent-encodes (names.mjs pageName) as they are: pageAsSent, in SQL.
 * One visit can hold "/men's" from the address bar and "/q%26a" from a link that was written so.
 */
const ROUTES_AS_SENT = ["27", "26", "3B", "24", "7C", "5E"].reduce((sql, x) => `REPLACE(${sql}, '%${x}', '${x === "27" ? "''" : String.fromCharCode(parseInt(x, 16))}')`, "routes");
/** Where to look for `steps` in a visit's row, and for what: a step with one of those characters counts either spelling. */
export function stepMatch(steps: readonly string[]): { routes: string; needles: string[] } {
  const sent = steps.map(pageAsSent);
  return sent.some((x) => /['&;$|^]/.test(x)) ? { routes: ROUTES_AS_SENT, needles: sent.map(stepNeedle) } : { routes: "routes", needles: steps.map(stepNeedle) };
}

/** One funnel's statement: per step, the visits left after it, each cut to what came after the step's first match. */
function funnelStmt(db: D1Like, steps: readonly string[], token: string, fromIso: string): D1Stmt {
  const { routes, needles } = stepMatch(steps);
  const cte = steps.map((_, i) => `s${i}(r) AS MATERIALIZED (SELECT substr(r, instr(r, ?${i + 3}) + length(?${i + 3})) FROM ${i ? `s${i - 1}` : `(SELECT ${routes} AS r FROM visits WHERE token = ?1 AND started >= ?2)`} WHERE instr(r, ?${i + 3}) > 0)`);
  return db.prepare(`WITH ${cte.join(", ")} SELECT ${steps.map((_, i) => `(SELECT COUNT(*) FROM s${i}) AS c${i}`).join(", ")}`).bind(token, fromIso, ...needles);
}

/** `unkept`: reads the visits of the period counted without a row (readTotals). */
async function visitStats(db: D1Like, token: string, fromIso: string, funnels: Funnel[], unkept: D1Stmt): Promise<{ visits: VisitStats; funnels: FunnelStats[] }> {
  // on their own: a funnel that cannot be counted takes nothing else down with it
  const reached = funnels.length
    ? db.batch(funnels.map((f) => funnelStmt(db, f.steps, token, fromIso))).catch((e) => {
        console.error("funnels: not read", e);
        return [];
      })
    : Promise.resolve([]);
  const [tot, entry, exit, more] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n, SUM(pages) AS p, SUM(pages = 1) AS b FROM visits WHERE token = ? AND started >= ?").bind(token, fromIso),
    db.prepare("SELECT entry AS k, COUNT(*) AS c FROM visits WHERE token = ? AND started >= ? GROUP BY entry ORDER BY c DESC, entry LIMIT 200").bind(token, fromIso),
    db.prepare("SELECT exit AS k, COUNT(*) AS c FROM visits WHERE token = ? AND started >= ? GROUP BY exit ORDER BY c DESC, exit LIMIT 200").bind(token, fromIso),
    unkept,
  ]);
  const rows = (r: unknown) => ((r as { results?: Record<string, unknown>[] })?.results ?? []) as Record<string, unknown>[];
  const t = rows(tot)[0] ?? {};
  // 200 read and 25 shown: names that are no page's path become one row (names.mjs) and do not push the real ones out
  const list = (r: unknown) => cleanRows("ix_entry", rows(r).map((x) => ({ key: String(x.k), count: Number(x.c) || 0 }))).slice(0, 25);
  const kept = Number(t.n) || 0;
  const rest = rows(more).reduce((sum, r) => sum + (Number(r.c) || 0), 0);
  const fun = await reached;
  return {
    visits: { sessions: kept + rest, ...(rest ? { kept } : {}), pages: Number(t.p) || 0, bounces: Number(t.b) || 0, entry: list(entry), exit: list(exit) },
    funnels: funnels.map((x, j) => ({ ...x, counts: x.steps.map((_, i) => Number(rows(fun[j])[0]?.[`c${i}`]) || 0) })),
  };
}

// --------------------------------------------------------------------------------------------- agent reports

/** The finding kinds @genclass/mcp makes (packages/mcp/src/types.ts FindingKind). */
export const AGENT_KINDS = ["race", "stale-write", "error", "duplicate-request", "detection", "check", "expectation", "intervention"];
export const AGENT_SCHEMA = "genclass-agent/1";
export const AGENT_MAX_EVENTS = 50;
export const AGENT_MAX_BODY = 16 * 1024;
/** Log rows kept per app (the oldest go first). */
export const AGENT_LOG_CAP = 500;
/** Findings kept per app (the ones changed longest ago go first). */
export const AGENT_REPORTS_CAP = 1000;
/** Log rows the stats carry. */
export const AGENT_LOG_SHOWN = 50;
/** The steps of the loop the MCP server mirrors (packages/mcp/src/report.ts ReportKind); anything else is dropped. */
export const AGENT_EVENTS = ["found", "explain", "armed", "replay", "test", "explore", "cleared"];
const AGENT_ID_RE = /^f[0-9]{1,9}$/;

export interface AgentFinding {
  id: string;
  kind: string;
  route: string;
  found: string | null;
  /** When the agent first read its evidence (genclass_explain). */
  explained: string | null;
  replayed: string | null;
  reproduced: boolean | null;
  /** How many replays reproduced it; more than one means a fix was tried and the bug was still there. */
  reproducedN: number;
  tested: string | null;
  proven: string | null;
  /** Closed: the fix is proven and a regression test guards it. */
  closed: boolean;
  updated: string;
}
/** One step of the loop as the MCP server logged it, mirrored (docs/runtime/AGENT.md section 4.5). */
export interface AgentLogEntry {
  at: string;
  t: string;
  id: string | null;
  kind: string | null;
  route: string | null;
  reproduced: boolean | null;
  runs: number | null;
  races: number | null;
  what: string | null;
}
/** How many of the period's findings reached each stage of the loop (every finding changed in the period, not only the listed ones). */
export interface AgentStages {
  found: number;
  explained: number;
  reproduced: number;
  /** A replay no longer reproduces it after one that did. */
  fixed: number;
  /** Fixed and a regression test written. */
  closed: number;
  /** Found and not closed. */
  open: number;
  /** Replays that still reproduced a finding already reproduced once: a fix tried, the loop went round again. */
  continued: number;
}
export interface AgentStats {
  /** The findings reported in the period, newest change first (at most 25). */
  findings: AgentFinding[];
  counts: { found: number; reproduced: number; tested: number; proven: number };
  stages: AgentStages;
  /** The agent's log in the period, newest first (at most AGENT_LOG_SHOWN). */
  log: AgentLogEntry[];
  /** When the agent last reported anything for this app, in the period. */
  last: string | null;
}

/**
 * Letters that read as words, unlike a token of 20 letters: three or more to a piece ("appointment-confirmation"), or
 * pieces between dashes that keep to one case ("you-are-all-set-to-go", "ORDER-CONFIRMATION-PAGE").
 */
const isWords = (seg: string): boolean =>
  /^[A-Za-z_-]+$/.test(seg) &&
  (seg.replace(/[-_]/g, "").length >= 3 * seg.split(/[-_]+|(?=[A-Z])/).filter(Boolean).length || /^([a-z]+|[A-Z]+)([-_]+([a-z]+|[A-Z]+))+$/.test(seg));
/**
 * A part of a path that names one thing, not a page. Everything the runtime calls one (packages/runtime/src/util.ts
 * isIdSegment; test/visits.test.ts holds the two together), so a page saved here is the page a visit keeps, and a long
 * token without a digit too: an agent's report comes from outside.
 */
function isIdPart(seg: string): boolean {
  if (/^(\d+|[0-9a-f]{8,}|[0-9a-f-]{32,}|[^@]*@[^@]*)$/i.test(seg)) return true;
  if (!/^[A-Za-z0-9_-]{4,}$/.test(seg)) return false;
  if (!/\d/.test(seg)) return seg.length >= 20 && !isWords(seg);
  if (!/[A-Za-z]/.test(seg)) return seg.length >= 20;
  if (seg.length >= 16) return true;
  if (/^v\d+([a-z]+\d*)?$/i.test(seg)) return false;
  for (const part of seg.split(/[-_]/)) {
    if (!/\d/.test(part) || !/[A-Za-z]/.test(part)) continue;
    if (/^\d/.test(part) || (part.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g) ?? []).length >= 2) return true;
  }
  return seg.length >= 6 && /[a-z]/.test(seg) && /[A-Z]/.test(seg);
}

/** A page route as the dashboard keys it: path only, capped, with id-like segments replaced by :id (as the runtime does). */
export function normalizeRoute(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let r = v.trim();
  const q = r.search(/[?#]/);
  if (q >= 0) r = r.slice(0, q);
  if (!r.startsWith("/")) return null;
  r = r
    .split("/")
    .map((seg) => (isIdPart(seg) ? ":id" : seg))
    .join("/");
  // eslint-disable-next-line no-control-regex
  r = r.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "");
  if (r.length > 200) r = r.slice(0, 200);
  return r || "/";
}

/**
 * Store what an agent reported (POST /api/projects/<secret>/agent), the MCP server's log of the loop mirrored: `found`
 * (kind, route), `explain` (the evidence was read), `armed` (a replay was armed), `replay` (reproduced true or false; a
 * false after a true marks the fix proven, a second true marks the loop going round again), `test` (a regression test
 * was written), `explore` (an explore report: page loads and race findings, counts only) and `cleared` (what the
 * developer cleared on their machine). Every accepted event is one log row (AGENT_LOG_CAP per app); the ones about a
 * finding also update its row in agent_reports (AGENT_REPORTS_CAP per app). Anything else in an event is dropped. Returns how many events were
 * stored, or the reason none were.
 */
export async function agentReport(db: D1Like, token: string, body: unknown, now: Date): Promise<{ stored: number } | { error: string }> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { error: "body must be a JSON object" };
  const b = body as Record<string, unknown>;
  if (b.schema !== AGENT_SCHEMA) return { error: `schema must be ${AGENT_SCHEMA}` };
  if (!Array.isArray(b.events)) return { error: "events must be an array" };
  if (b.events.length > AGENT_MAX_EVENTS) return { error: `at most ${AGENT_MAX_EVENTS} events per request` };
  const nowMs = now.getTime();
  const iso = now.toISOString();
  const stmts: D1Stmt[] = [];
  let stored = 0;
  const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(1_000_000, Math.floor(v)) : null);
  const log = (at: string, t: string, f: { id: string | null; kind: string | null; route: string | null }, x: { reproduced?: number | null; runs?: number | null; races?: number | null; what?: string | null } = {}) => {
    stmts.push(
      db
        .prepare("INSERT INTO agent_log (token, at, t, finding, kind, route, reproduced, runs, races, what, received) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(token, at, t, f.id, f.kind, f.route, x.reproduced ?? null, x.runs ?? null, x.races ?? null, x.what ?? null, iso),
    );
    stored++;
  };
  for (const raw of b.events) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const e = raw as Record<string, unknown>;
    const t = typeof e.t === "string" && AGENT_EVENTS.includes(e.t) ? e.t : null;
    if (!t) continue;
    const atMs = typeof e.at === "number" && Number.isFinite(e.at) && Math.abs(e.at - nowMs) < 86_400_000 ? e.at : nowMs;
    const at = new Date(atMs).toISOString();
    if (t === "explore") {
      const runs = count(e.runs);
      const races = count(e.races);
      if (runs === null || races === null) continue;
      log(at, t, { id: null, kind: null, route: normalizeRoute(e.route) }, { runs, races });
      continue;
    }
    if (t === "cleared") {
      if (e.what !== "all" && e.what !== "findings" && e.what !== "runs") continue;
      log(at, t, { id: null, kind: null, route: null }, { what: e.what });
      continue;
    }
    const id = typeof e.id === "string" && AGENT_ID_RE.test(e.id) ? e.id : null;
    const kind = typeof e.kind === "string" && AGENT_KINDS.includes(e.kind) ? e.kind : null;
    const route = normalizeRoute(e.route);
    if (!id || !kind || !route) continue;
    const f = { id, kind, route };
    if (t === "found") {
      stmts.push(
        db
          .prepare(
            "INSERT INTO agent_reports (token, finding, kind, route, found, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (token, finding) DO UPDATE SET kind = excluded.kind, route = excluded.route, found = COALESCE(agent_reports.found, excluded.found), updated = excluded.updated",
          )
          .bind(token, id, kind, route, at, iso),
      );
      log(at, t, f);
    } else if (t === "explain") {
      stmts.push(
        db
          .prepare(
            "INSERT INTO agent_reports (token, finding, kind, route, explained, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (token, finding) DO UPDATE SET kind = excluded.kind, route = excluded.route, explained = COALESCE(agent_reports.explained, excluded.explained), updated = excluded.updated",
          )
          .bind(token, id, kind, route, at, iso),
      );
      log(at, t, f);
    } else if (t === "armed") {
      log(at, t, f);
    } else if (t === "replay") {
      if (typeof e.reproduced !== "boolean") continue;
      const r = e.reproduced ? 1 : 0;
      stmts.push(
        db
          .prepare(
            "INSERT INTO agent_reports (token, finding, kind, route, replayed, reproduced, reproduced_once, reproduced_n, proven, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?) ON CONFLICT (token, finding) DO UPDATE SET kind = excluded.kind, route = excluded.route, replayed = excluded.replayed, reproduced = excluded.reproduced, reproduced_once = MAX(agent_reports.reproduced_once, excluded.reproduced_once), reproduced_n = agent_reports.reproduced_n + excluded.reproduced_n, proven = CASE WHEN excluded.reproduced = 0 AND agent_reports.reproduced_once = 1 THEN excluded.replayed ELSE agent_reports.proven END, updated = excluded.updated",
          )
          .bind(token, id, kind, route, at, r, r, r, iso),
      );
      log(at, t, f, { reproduced: r });
    } else if (t === "test") {
      stmts.push(
        db
          .prepare(
            "INSERT INTO agent_reports (token, finding, kind, route, tested, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (token, finding) DO UPDATE SET kind = excluded.kind, route = excluded.route, tested = excluded.tested, updated = excluded.updated",
          )
          .bind(token, id, kind, route, at, iso),
      );
      log(at, t, f);
    }
  }
  if (stored) {
    // the oldest rows past the cap go, like `recent`
    stmts.push(db.prepare("DELETE FROM agent_log WHERE token = ?1 AND id < (SELECT id FROM agent_log WHERE token = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)").bind(token, AGENT_LOG_CAP - 1));
    // and so do the findings: their ids are the reporter's, so their number is not bounded by anything else
    stmts.push(
      db
        .prepare("DELETE FROM agent_reports WHERE token = ?1 AND (updated, finding) < (SELECT updated, finding FROM agent_reports WHERE token = ?1 ORDER BY updated DESC, finding DESC LIMIT 1 OFFSET ?2)")
        .bind(token, AGENT_REPORTS_CAP - 1),
    );
    await db.batch(stmts);
  }
  return { stored };
}

/** The agent's reports for the dashboard: the findings changed in the period, the counts, the stages and the log. */
export async function agentStats(db: D1Like, token: string, fromIso: string): Promise<AgentStats> {
  const [r, st, lg] = (await db.batch([
    db
      .prepare("SELECT finding, kind, route, found, explained, replayed, reproduced, reproduced_once, reproduced_n, tested, proven, updated FROM agent_reports WHERE token = ? AND updated >= ? ORDER BY updated DESC LIMIT 25")
      .bind(token, fromIso),
    db
      .prepare(
        "SELECT COUNT(*) AS found, SUM(explained IS NOT NULL) AS explained, SUM(reproduced_once) AS reproduced, SUM(proven IS NOT NULL) AS fixed, SUM(proven IS NOT NULL AND tested IS NOT NULL) AS closed, SUM(CASE WHEN reproduced_n > 1 THEN reproduced_n - 1 ELSE 0 END) AS continued FROM agent_reports WHERE token = ? AND updated >= ?",
      )
      .bind(token, fromIso),
    db.prepare("SELECT at, t, finding, kind, route, reproduced, runs, races, what FROM agent_log WHERE token = ? AND at >= ? ORDER BY id DESC LIMIT ?").bind(token, fromIso, AGENT_LOG_SHOWN),
  ])) as { results?: unknown[] }[];
  const findings: AgentFinding[] = ((r!.results ?? []) as Record<string, unknown>[]).map((x) => ({
    id: String(x.finding),
    kind: String(x.kind),
    route: pageName(x.route),
    found: x.found == null ? null : String(x.found),
    explained: x.explained == null ? null : String(x.explained),
    replayed: x.replayed == null ? null : String(x.replayed),
    reproduced: x.reproduced == null ? null : !!x.reproduced,
    reproducedN: Number(x.reproduced_n) || 0,
    tested: x.tested == null ? null : String(x.tested),
    proven: x.proven == null ? null : String(x.proven),
    closed: x.proven != null && x.tested != null,
    updated: String(x.updated),
  }));
  const counts = { found: 0, reproduced: 0, tested: 0, proven: 0 };
  for (const f of findings) {
    if (f.found) counts.found++;
    if (f.reproduced === true || (f.proven && f.replayed)) counts.reproduced++;
    if (f.tested) counts.tested++;
    if (f.proven) counts.proven++;
  }
  const a = ((st!.results ?? [])[0] ?? {}) as Record<string, unknown>;
  const n = (k: string) => Number(a[k]) || 0;
  const stages: AgentStages = { found: n("found"), explained: n("explained"), reproduced: n("reproduced"), fixed: n("fixed"), closed: n("closed"), open: Math.max(0, n("found") - n("closed")), continued: n("continued") };
  const log: AgentLogEntry[] = ((lg!.results ?? []) as Record<string, unknown>[]).map((x) => ({
    at: String(x.at),
    t: String(x.t),
    id: x.finding == null ? null : String(x.finding),
    kind: x.kind == null ? null : String(x.kind),
    route: x.route == null ? null : pageName(x.route),
    reproduced: x.reproduced == null ? null : !!x.reproduced,
    runs: x.runs == null ? null : Number(x.runs),
    races: x.races == null ? null : Number(x.races),
    what: x.what == null ? null : String(x.what),
  }));
  const last = [findings[0]?.updated, log[0]?.at].filter((v): v is string => !!v).sort().pop() ?? null;
  return { findings, counts, stages, log, last };
}

/** A breakdown as the stats answer it: most first, then by key; 200 keys for the type x page and ix_* metrics, else 25. */
function topOf(metric: string, list: { key: string; count: number }[]): void {
  list.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  list.splice(metric === "detect_issue" || metric === `${LOCAL}detect_issue` || metric === "possible_issue" || metric === "check_issue" || metric === "error_issue" || metric.startsWith("ix_") ? 200 : 25);
}

/** A `recent` row with its recorded names cleaned; what is null stays null. */
function cleanRecent(r: Record<string, unknown>): Record<string, unknown> {
  const as = (k: string, f: (v: unknown) => string) => (r[k] == null ? null : f(r[k]));
  return { ...r, route: as("route", pageName), fn: as("fn", plainText), trigger: as("trigger", kindKey), diagnosis: as("diagnosis", kindKey), action: as("action", kindKey), ran: as("ran", kindKey), mode: as("mode", (v) => plainText(v, 20)) };
}

export async function stats(db: D1Like, p: Project, range: Range, now: Date): Promise<Stats> {
  const hourly = range === "24h";
  const table = hourly ? "hourly" : "daily";
  const span = hourly ? 24 : range === "7d" ? 7 : range === "90d" ? 90 : range === "180d" ? 180 : range === "1y" ? 365 : 30;
  // the period's hours or days, and as many before them
  const both: string[] = [];
  for (let i = 2 * span - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * (hourly ? 3_600_000 : 86_400_000));
    both.push(hourly ? hourKey(d) : dayKey(d));
  }
  const buckets = both.slice(span);
  const from = buckets[0]!;

  const [agg, series, recent, types, prev, fun, checkTypes] = await db.batch([
    readAll(db, table, p.token, from),
    readTotals(db, table, p.token, buckets, SERIES_METRICS),
    db
      .prepare("SELECT t, route, fn, trigger, diagnosis, action, ran, confidence, mode, executed, acted, kind FROM recent WHERE token = ? AND t >= ? ORDER BY id DESC LIMIT 50")
      .bind(p.token, hourly ? new Date(now.getTime() - 86_400_000).toISOString() : `${from}T00:00:00.000Z`),
    readPerBucket(db, table, p.token, buckets, "detect_diagnosis"),
    readTotals(db, table, p.token, both.slice(0, span), [...PREV_METRICS, UNKEPT]),
    db.prepare("SELECT funnels FROM projects WHERE token = ?").bind(p.token),
    readPerBucket(db, table, p.token, buckets, "check_kind"),
  ]);
  const rows = (r: unknown) => ((r as { results?: Record<string, unknown>[] })?.results ?? []) as Record<string, unknown>[];

  const totals: Record<string, number> = {};
  const breakdowns: Record<string, { key: string; count: number }[]> = {};
  /** The period's count per kind of error (type TAB place), before its breakdown is cut to its top keys. */
  const errorCounts = new Map<string, number>();
  let counted = keyCounts(rows(agg));
  // more counters than one pass goes through (a long period, or a flood of made-up names): one metric at a time
  if (counted.read > READ_ROWS) counted = await countKeys(db, table, p.token, buckets);
  Object.assign(totals, counted.totals);
  for (const [metric, list] of Object.entries(counted.top)) breakdowns[metric] = [...list];
  for (const x of counted.top.error_issue ?? []) errorCounts.set(x.key, x.count);
  const distinct: Record<string, number> = {};
  const sums: Record<string, number> = {};
  for (const [metric, raw] of Object.entries(breakdowns)) {
    // every name below was sent by a page, and anyone can post one: a route, a kind or an element's name is cleaned
    // here, on the way out, so rows stored before this are too (names.mjs)
    const list = (breakdowns[metric] = cleanRows(metric, raw));
    distinct[metric] = list.length;
    sums[metric] = list.reduce((s, x) => s + x.count, 0);
    topOf(metric, list);
  }
  for (const [metric, rest] of Object.entries(counted.rest)) {
    distinct[metric] = (distinct[metric] ?? 0) + rest.keys;
    sums[metric] = (sums[metric] ?? 0) + rest.count;
  }
  const sumOf = (m: string) => sums[m] ?? 0;
  totals.latencyAvgMs = totals.latency_ms_n ? Math.round(totals.latency_ms_sum! / totals.latency_ms_n) : 0;
  totals.modelLoadAvgMs = totals.model_load_ms_n ? Math.round(totals.model_load_ms_sum! / totals.model_load_ms_n) : 0;
  totals.failOpens = sumOf("fail_open");
  totals.modelErrors = sumOf("model_errors");
  totals.interventions = sumOf("intervention");
  totals.actionLimits = sumOf("action_limits");
  // detections (and possible ones) whose page is known (their decision record came in the same batch); the rest have no route
  totals.detectionsWithPage = sumOf("detect_route");
  totals.possibleWithPage = sumOf("possible_route");
  // measured check findings whose page is known (a page load sends its first 20 routes' counts)
  totals.checksWithPage = sumOf("check_issue");
  if (breakdowns.latency_bucket) {
    const order = LATENCY_BUCKETS.map(([, l]) => l);
    breakdowns.latency_bucket.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  }

  const byBucket = new Map(buckets.map((b) => [b, { bucket: b, sessions: 0, decisions: 0, detections: 0, acted: 0, possible: 0, checks: 0, ix_views: 0, ix_sessions: 0 }]));
  for (const r of rows(series)) {
    const s = byBucket.get(String(r.b));
    if (s && SERIES_METRICS.includes(String(r.metric))) (s as Record<string, unknown>)[String(r.metric)] = Number(r.c) || 0;
  }

  const perBucket = (r0: unknown) => {
    const m = new Map(buckets.map((b) => [b, { bucket: b, counts: {} as Record<string, number> }]));
    for (const r of rows(r0)) {
      const s = m.get(String(r.b));
      const k = r.key ? kindKey(r.key) : "";
      if (s) s.counts[k] = (s.counts[k] ?? 0) + (Number(r.c) || 0);
    }
    return [...m.values()];
  };
  const previous = { sessions: 0, detections: 0, acted: 0, checks: 0, ix_views: 0, ix_sessions: 0 };
  for (const r of rows(prev)) {
    const m = String(r.metric) as keyof typeof previous;
    if (m in previous) previous[m] += Number(r.c) || 0;
  }

  const fromIso = hourly ? `${from}:00:00.000Z` : `${from}T00:00:00.000Z`;
  const gone = dayKey(new Date(now.getTime() - RETENTION_DAYS * 86_400_000));
  const older = !hourly && rows(series).some((r) => r.metric === "ix_sessions" && String(r.b) <= gone && Number(r.c) > 0);
  const morePages = async (names: readonly string[]) =>
    cleanRows("ix_views", rows(await namedKeys(db, table, p.token, buckets.slice(-30), "ix_views", names).all()).map((r) => ({ key: String(r.key), count: Number(r.c) || 0 })));
  const winsP = winStats(db, p, { fromIso, prevIso: hourly ? `${both[0]!}:00:00.000Z` : `${both[0]!}T00:00:00.000Z`, breakdowns, unkept: [!!totals[UNKEPT], rows(prev).some((r) => r.metric === UNKEPT)], older, uncounted: previous.sessions > 0 && !previous.ix_sessions, more: (distinct.ix_views ?? 0) > (breakdowns.ix_views?.length ?? 0) ? morePages : undefined }, now);
  // visits are kept RETENTION_DAYS on every plan, so those counted without a row are added up over as long
  delete totals[UNKEPT];
  const vs = await visitStats(db, p.token, fromIso, parseFunnels(rows(fun)[0]?.funnels), readTotals(db, table, p.token, buckets.slice(-Math.max(24, RETENTION_DAYS)), [UNKEPT]));
  // the kinds of error seen in the period (src/sentry.ts); before migration 0026 the table is missing: no errors
  const errs = await db
    .prepare("SELECT type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen FROM errors WHERE token = ? AND last_seen >= ? ORDER BY last_seen DESC, rowid DESC LIMIT 50")
    .bind(p.token, fromIso)
    .all()
    .catch(() => ({ results: [] }));
  const frames = (v: unknown): Frame[] => {
    try {
      const a: unknown = JSON.parse(String(v ?? "[]"));
      return Array.isArray(a) ? (a as Frame[]) : [];
    } catch {
      return [];
    }
  };
  // a listed kind that is not among the most counted: its own count, or 1 when "(other)" holds it (it was seen)
  const uncounted = rows(errs).map((r) => `${String(r.type)}\t${String(r.place)}`).filter((k) => !errorCounts.has(k));
  if (uncounted.length) for (const r of (await readKeys(db, table, p.token, buckets, "error_issue", uncounted).all()).results ?? []) errorCounts.set(String(r.key), Number(r.c) || 0);
  const text = (v: unknown): string | null => (v == null ? null : String(v));
  const errors: ErrorKind[] = rows(errs).map((r) => ({
    type: String(r.type),
    place: String(r.place),
    message: text(r.message),
    level: String(r.level ?? "error"),
    handled: r.handled == null ? null : !!r.handled,
    stack: frames(r.stack),
    platform: text(r.platform),
    sdk: text(r.sdk),
    release: text(r.release),
    environment: text(r.environment),
    first: String(r.first_seen),
    last: String(r.last_seen),
    count: errorCounts.get(`${String(r.type)}\t${String(r.place)}`) || 1,
  }));
  const out: Stats = {
    name: p.name,
    token: p.token,
    created: p.created,
    lastEvent: p.last_event,
    range,
    from: fromIso,
    generated: now.toISOString(),
    totals,
    breakdowns,
    distinct,
    series: [...byBucket.values()],
    typeSeries: perBucket(types),
    checkSeries: perBucket(checkTypes),
    previous,
    recent: rows(recent).map((r) => ({ ...cleanRecent(r), executed: r.executed === null ? null : !!r.executed, acted: r.acted === null ? null : !!r.acted })),
    agent: await agentStats(db, p.token, fromIso),
    visits: vs.visits,
    funnels: vs.funnels,
    wins: await winsP,
    errors,
    ...(counted.partial.length ? { partial: counted.partial } : {}),
  };
  // the period before over as long a time as this one has lasted, wherever visits are compared
  if (out.wins?.before != null) previous.ix_sessions = out.wins.before;
  // nothing since before the period, from an app that has page loads: one with no web page only reports errors, and none is
  // good. An app whose every count is past its plan's days is not known to be well either
  if (p.last_event && p.last_event < fromIso) {
    const any = (sql: string) => db.prepare(`SELECT 1 AS ok FROM daily WHERE token = ?${sql} LIMIT 1`).bind(p.token).first();
    if (previous.sessions > 0 || (await any(" AND metric IN ('sessions', 'ix_sessions')")) || !(await any(""))) out.silent = true;
  }
  out.good = goodNews(out);
  // the recorded demo's estimate for its project (src/demo.ts), until that project's first page load with measured
  // checks arrives (runtime 0.3.0-beta.5 on the live site): from then on, in every period, its measured counts
  const demo = demoData(p.name);
  if (!demo || !p.last_event) return out;
  const measured = await db.prepare("SELECT 1 AS ok FROM daily WHERE token = ? AND metric = 'check_loads' LIMIT 1").bind(p.token).first();
  if (measured) return out;
  // the estimate is not this app's own news
  const { good: _, wins: __, silent: ___, ...est } = applyDemo(out, demo, now);
  return est;
}

// --------------------------------------------------------------------------------------------- retention

/**
 * `longer` (src/plans.ts): a SELECT of the tokens whose owner's plan keeps daily counters and recent rows for `days`
 * (more than RETENTION_DAYS); their rows are kept that long instead. Without it every token keeps RETENTION_DAYS.
 */
export async function retention(db: D1Like, now: Date, longer?: { tokens: string; params: unknown[]; days: number }): Promise<void> {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
  const keep = longer ? ` AND token NOT IN (${longer.tokens})` : "";
  const p = longer?.params ?? [];
  const stmts = [
    db.prepare(`DELETE FROM daily WHERE day < ?${keep}`).bind(dayKey(cutoff), ...p),
    // how many keys and rows an app had (src/rows.ts) is only read on its own day and the one after
    db.prepare(`DELETE FROM daily WHERE metric IN (${BOOKKEEPING}) AND day < ?`).bind(dayBefore(dayKey(now))),
    db.prepare("DELETE FROM hourly WHERE hour < ?").bind(hourKey(new Date(now.getTime() - 48 * 3_600_000))),
    db.prepare(`DELETE FROM recent WHERE t < ?${keep}`).bind(cutoff.toISOString(), ...p),
    db.prepare("DELETE FROM sessions WHERE day < ?").bind(dayKey(new Date(now.getTime() - 2 * 86_400_000))),
    db.prepare("DELETE FROM agent_reports WHERE updated < ?").bind(cutoff.toISOString()),
    db.prepare("DELETE FROM agent_log WHERE at < ?").bind(cutoff.toISOString()),
    db.prepare("DELETE FROM visits WHERE started < ?").bind(cutoff.toISOString()),
  ];
  if (longer) {
    const far = new Date(now.getTime() - Math.max(longer.days, RETENTION_DAYS) * 86_400_000);
    stmts.push(db.prepare("DELETE FROM daily WHERE day < ?").bind(dayKey(far)), db.prepare("DELETE FROM recent WHERE t < ?").bind(far.toISOString()));
  }
  await db.batch(stmts);
  // kinds of error not seen for RETENTION_DAYS, on every plan (they hold text an app wrote: a plan's longer history
  // is for the counters), and those of an app that is gone (a key stays known to other isolates for a few minutes
  // after its app is deleted, dashboard.ts canonicalToken). On their own, so that a database without migration 0026
  // (no such table) still has the sweep above.
  await db.prepare("DELETE FROM errors WHERE last_seen < ?").bind(cutoff.toISOString()).run().catch(() => undefined);
  await db.prepare("DELETE FROM errors WHERE token NOT IN (SELECT token FROM projects)").run().catch(() => undefined);
  // The counters of errors are keyed by the same text (error_type: the type; error_issue: the type and place), so
  // those go at RETENTION_DAYS on every plan too, and with an app that is gone; a plan's longer history keeps the
  // plain count (`errors`), which holds no text. The hourly ones are 48 hours old at most (above).
  await db.batch([
    db.prepare("DELETE FROM daily WHERE metric IN ('error_type', 'error_issue') AND day < ?").bind(dayKey(cutoff)),
    db.prepare("DELETE FROM daily WHERE metric IN ('errors', 'error_type', 'error_issue') AND token NOT IN (SELECT token FROM projects)"),
    db.prepare("DELETE FROM hourly WHERE metric IN ('errors', 'error_type', 'error_issue') AND token NOT IN (SELECT token FROM projects)"),
  ]);
}
