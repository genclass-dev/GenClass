// The platform's read API and settings (AGENTS.md rule 15): what the dashboard, the genclass command, the MCP server
// and CI read and change of an app's issues, traces, page speed, logs, metrics, monitors, releases and source maps,
// and the app's own Sentry DSN (upstream.ts). Four ways in, each the check an existing route already makes:
//
//   /api/account/projects/<id>/platform/<resource>   the signed-in browser (src/auth.ts authenticate, cookie only;
//                                                    readableProject: the account's app or its team's)
//   /api/projects/<secret>/platform/<resource>       a private dashboard link, GET only (src/link-lock.ts: a locked
//                                                    link needs its unlock cookie); the MCP server reads this way
//   /api/cli/platform/<resource>?app=<id>            an approved terminal (src/cli.ts cliPlatform: rule 12's date)
//   POST /api/platform/releases/deploy               CI, with the app's secret key (the private link's 32
//   POST /api/platform/sourcemaps                    characters) as `Authorization: Bearer <secret>`
//
// Resources (GET unless said): overview; issues (?status=open|resolved|ignored|all &sort=impact|recent|new|events
// &limit=); issues/<id> (POST {status, release?}); traces (?since &before &route &minMs &errorsOnly &service &limit);
// traces/<traceId>; speed (?days &route &device); slow (?scope=server|browser &days); regressions (?days); logs (?since
// &until &minLevel &traceId &service &search &cursor &limit); logs/counts (?since &until); metrics (?since);
// metrics/<name> (?since &until &step=hour|day &tag.<key>=<value>); monitors (POST {url, intervalMin}: an uptime
// check); monitors/<slug> (DELETE); releases (?days); releases/deploy (POST {release, environment?}); sourcemaps (POST:
// the map's bytes, ?debugId &file &release); sourcemaps/<id> (DELETE); upstream (GET, PUT {dsn} and DELETE, in the
// browser only). Times in a query are epoch milliseconds or ISO strings.
//
// Invariants:
// - The public project key (gc_...) never reads or changes anything here: only a session, a private link's secret or
//   the secret as a bearer.
// - Every read follows the dashboard's plan rules: no dashboard (hasDashboard), the answer the stats route gives
//   (402); issue lists and issues need the `problems` entitlement exactly as the errors list does (an empty list with
//   the counts and `locked.problems`, which names the plan that has them). Errors are never counted as problems
//   (rule 14), so the plan's problems a month do not apply to them.
// - Changes are the app owner's (a team member reads only, and a member's change is 403 with `code: "owner_only"`):
//   the browser's session from GenClass's own origin, or an approved terminal. The upstream DSN is shown, set and
//   removed in the browser only (the approval page does not list it, so a terminal neither reads nor changes it: rule
//   12), and is used only while the app is still the account's that saved it (upstream.ts).
//   An uptime check watches only a host the app itself reported from (its sessions' `host`), never a host typed in.
//   CI marks deploys and uploads source maps with the app's secret key, never its public key; those two are not held
//   back by the plan (they are what ingest is for the app's builds).
// - An app with rows in `errors` (migration 0026) and no copy yet has them copied into issues once
//   (issues.ts backfillFromErrors), on its first read of issues or of the overview.
// - Reads of the stores start together with the plan check; the overview waits for at most 4 round trips in a row
//   after the app is found (the plan's 2 alongside the issues, their newest traces and those traces; more once, when
//   it copies `errors`). JSON answers carry cache-control: no-store. Nothing here throws into a request: a store that
//   fails answers 503 (the overview leaves that store out and names it in `unavailable`).
// - Checks are measured (traces.ts findings, perf.ts regressions): labelled `kind: "check"`, never a model finding.

import { authConfig, authenticate, csrfFail, fail, lockedError, lockedJson as planLocked, originOk, readableProject, type Auth, type C } from "../auth.js";
import type { Env, HandleOptions } from "../collector.js";
import { projectBySecret, type D1Like, type Project } from "../dashboard.js";
import { json, mediaType, readCapped } from "../http.js";
import { linkUnlocked, lockedJson as linkLocked } from "../link-lock.js";
import { countryOf, hasDashboard, hasProblems, problemsLock, projectAccess, type Access } from "../plans.js";
import { SAMPLE_SECRET } from "../sample.js";
import { forgetMonitorAlerts } from "./alert-rows.js";
import { backfillFromErrors, countsFor, getIssue, ISSUE_STATUSES, LIST_MAX as ISSUES_LIST_MAX, listIssues, setIssueStatus, type IssueStatus, type IssueSummary } from "./issues.js";
import { LOG_LIST_MAX, LOG_QUOTA, logCounts, logUsage, queryLogs } from "./logs.js";
import { listMetrics, METRIC_SERIES_CAP, metricUsage, queryMetric } from "./metrics.js";
import { deleteMonitor, getMonitor, listMonitors, upsertUptime, type MonitorView } from "./monitors.js";
import { DAYS_MAX, pageSpeed, regressions, slowRoutes, type PerfRegression } from "./perf.js";
import { listReleases, markDeploy } from "./releases.js";
import { retitle } from "./r8.js";
import { deleteSourceMap, listSourceMaps, MAP_MAX_BYTES, NO_REASON, putSourceMap, symbolicate } from "./sourcemaps.js";
import { getTrace, LIST_MAX as TRACES_LIST_MAX, listTraces, traceUsage, type TraceFinding } from "./traces.js";
import { backfillDue, collectorHosts, markBackfilled, readUpstream, removeUpstream, saveUpstream } from "./upstream.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** The most items the overview's `breaking` lists. */
export const BREAKING_MAX = 10;
/** The most issues resolved in the last 7 days the overview lists. */
export const RESOLVED_LISTED = 10;
/** The largest JSON body a change takes. */
const BODY_MAX = 16 * 1024;
/** The most hosts an uptime check may be on (the hosts the app reported from, the busiest first). */
const HOSTS_MAX = 200;

const SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const ISSUE_ID_RE = /^[0-9a-f]{16}$/;
const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const MAP_ID_RE = /^[0-9a-f]{32}$/;
const SECRET_RE = /^[A-Za-z0-9]{32}$/;
const PUBLIC_KEY_RE = /^gc_/;

type Via = "account" | "link" | "cli" | "ci";

/** One request's way to one app: who asks, what they may do, and how answers name the app's other resources. */
interface Way {
  db: D1Like;
  env: Env;
  req: Request;
  url: URL;
  now: Date;
  opts: HandleOptions;
  p: Project;
  via: Via;
  /** The app's plan (projectAccess), started once. */
  access: () => Promise<Access>;
  /** null: this request may change the app; else the answer that says why not. */
  deny: Response | null;
  /** The answer for an app whose plan has no dashboard. */
  locked: (a: Access) => Response;
  /** Where the app's plan is chosen (for `locked.problems`). */
  planUrl: string;
  /** The path of another resource of this app, the way this request came. */
  link: (resource: string) => string;
}

const once = <T>(f: () => Promise<T>): (() => Promise<T>) => {
  let p: Promise<T> | null = null;
  return () => (p ??= f());
};

/** A resource, or a thing of the app's, that does not exist. `code` tells it apart from an app the request cannot read. */
const notFound = (): Response => json(404, { ok: false, code: "not_found", error: "not found" });
/** An app id the request cannot read: missing, deleted or another account's, which are never told apart. */
const appNotFound = (): Response => json(404, { ok: false, code: "app_not_found", error: "This account and its teams have no app with that id." });
/** A change by a team's member to an app they can read: only the app's owner changes it. */
const ownerOnly = (): Response => json(403, { ok: false, code: "owner_only", error: "Only the app's owner can change this." });
const method = (): Response => fail(405, "method not allowed");
const unavailable = (): Response => fail(503, "storage unavailable");

// --------------------------------------------------------------------------------------------- query parameters

/** A time from a query: epoch milliseconds or an ISO string; undefined when absent or not a time. */
function timeParam(v: string | null): number | undefined {
  if (v === null || v.trim() === "") return undefined;
  const s = v.trim();
  if (/^\d{1,16}$/.test(s)) return Number(s);
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

/** A whole number from a query, kept within [lo, hi]; undefined when absent or not one. */
function intParam(v: string | null, lo: number, hi: number): number | undefined {
  if (v === null || !/^-?\d{1,12}$/.test(v.trim())) return undefined;
  return Math.max(lo, Math.min(hi, Number(v.trim())));
}

/** One of `allowed`, the fallback when absent, or null when it is something else (a 400). */
function oneOf<T extends string>(v: string | null, allowed: readonly T[], fallback: T): T | null {
  if (v === null || v === "") return fallback;
  return (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

const flag = (v: string | null): boolean => v === "1" || v === "true";

/** A JSON object body (Content-Type application/json, at most BODY_MAX bytes; empty is {}), or the answer that refuses it. */
async function jsonBody(req: Request): Promise<Record<string, unknown> | Response> {
  if (mediaType(req) !== "application/json") return fail(415, "content-type must be application/json");
  const raw = await readCapped(req, BODY_MAX);
  if (raw === null) return fail(413, "body too large");
  const text = new TextDecoder().decode(raw).trim();
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(400, "body must be a JSON object");
  } catch {
    return fail(400, "invalid JSON");
  }
}

// --------------------------------------------------------------------------------------------- shared steps

/** Store reads started with the plan check; the view runs once both are in, and only when the plan has a dashboard. */
async function read<T>(w: Way, load: () => Promise<T>, view: (data: T, access: Access) => Response | Promise<Response>): Promise<Response> {
  const [access, data] = await Promise.all([w.access(), load()]);
  if (!hasDashboard(access)) return w.locked(access);
  return view(data, access);
}

/** A change: allowed for this request, then the plan check (CI's two are not held back by the plan). */
async function change(w: Way, act: (access: Access | null) => Promise<Response>): Promise<Response> {
  if (w.deny) return w.deny;
  if (w.via === "ci") return act(null);
  const access = await w.access();
  if (!hasDashboard(access)) return w.locked(access);
  return act(access);
}

/**
 * A delete: allowed for this request, on any plan. What GenClass goes on doing (an uptime check asks the app's site for
 * as long as it exists) or keeping for an app whose plan has no dashboard can always be stopped by its owner.
 */
async function remove(w: Way, act: () => Promise<Response>): Promise<Response> {
  return w.deny ?? act();
}

/** What an issue list or issue says on a plan without the `problems` entitlement: which plan has them. */
const problemsLocked = (w: Way) => problemsLock(w.planUrl, countryOf(w.req));

/** Copy the app's `errors` rows into issues and note it (backfillDue said they need it); how many issues it made. */
async function carry(w: Way): Promise<number> {
  const n = await backfillFromErrors(w.db, w.p.token, w.now);
  await markBackfilled(w.db, w.p.token, w.now);
  return n;
}

/** The hosts the app itself reported from (its sessions' `host`, migration 0001's counters), the busiest first. */
async function ownHosts(db: D1Like, token: string): Promise<string[]> {
  const r = await db
    .prepare("SELECT key FROM daily WHERE token = ? AND metric = 'host' AND key NOT IN ('', '(unknown)') GROUP BY key ORDER BY SUM(count) DESC LIMIT ?")
    .bind(token, HOSTS_MAX)
    .all<{ key: string }>();
  return (r.results ?? []).map((x) => String(x.key));
}

// --------------------------------------------------------------------------------------------- issues

async function issuesList(w: Way): Promise<Response> {
  const q = w.url.searchParams;
  const status = oneOf(q.get("status"), [...ISSUE_STATUSES, "all"] as const, "open");
  if (!status) return fail(400, "status must be open, resolved, ignored or all");
  const sort = oneOf(q.get("sort"), ["impact", "recent", "new", "events"] as const, "impact");
  if (!sort) return fail(400, "sort must be impact, recent, new or events");
  const limit = intParam(q.get("limit"), 1, ISSUES_LIST_MAX);
  const opts = { status, sort, now: w.now, ...(limit !== undefined ? { limit } : {}) };
  const load = () => Promise.all([listIssues(w.db, w.p.token, opts), countsFor(w.db, w.p.token, w.now)]);
  return read(
    w,
    () => Promise.all([load(), backfillDue(w.db, w.p.token)]),
    async ([[issues, counts], due], access) => {
      let carried = 0;
      if (due) {
        // best effort, as in the overview: a copy that fails is not noted as done, is tried again on the next read,
        // and never keeps the list from answering
        carried = await carry(w).catch(() => 0);
        if (carried) [issues, counts] = await load();
      }
      if (!hasProblems(access)) return json(200, { issues: [], counts, status, sort, locked: { problems: problemsLocked(w) } });
      return json(200, { issues, counts, status, sort, ...(carried ? { carried } : {}) });
    },
  );
}

async function issueOne(w: Way, id: string): Promise<Response> {
  if (!ISSUE_ID_RE.test(id)) return notFound();
  return read(
    w,
    () => getIssue(w.db, w.p.token, id, w.now),
    async (issue, access) => {
      if (!hasProblems(access)) return json(403, { ok: false, error: "issues come with a plan that lists problems", locked: { problems: problemsLocked(w) } });
      if (!issue) return notFound();
      const s = issue.samples[0];
      // the newest sample's stack, mapped to the original source with the app's uploaded maps (and the lines around)
      const mapped = s ? await symbolicate(w.db, w.env.BUCKET, w.p.token, s.frames, { ...(s.debugIds ? { debugIds: s.debugIds } : {}), release: s.release, type: issue.title }, w.now) : { frames: [], mapped: 0 };
      // a program's reason for the stop is in its map too: a crash that came before its build's map was sent gets it here
      const why = mapped.frames[mapped.frames.length - 1]?.orig?.why;
      const real = mapped.names ? retitle(issue.title, issue.message, mapped.names) : null;
      const named = real ? { ...issue, title: real.type, message: real.message } : issue;
      return json(200, {
        issue: why && issue.message === NO_REASON ? { ...issue, message: why } : named,
        frames: mapped.frames,
        mapped: mapped.mapped,
        traceId: s?.traceId ?? null,
        trace: s?.traceId ? w.link(`traces/${s.traceId}`) : null,
        recording: s?.rec ? { id: s.rec, at: typeof s.recAt === "number" ? s.recAt : null } : null,
      });
    },
  );
}

async function issueStatus(w: Way, id: string): Promise<Response> {
  if (!ISSUE_ID_RE.test(id)) return notFound();
  return change(w, async (access) => {
    if (access && !hasProblems(access)) return json(403, { ok: false, error: "issues come with a plan that lists problems", locked: { problems: problemsLocked(w) } });
    const body = await jsonBody(w.req);
    if (body instanceof Response) return body;
    if (typeof body.status !== "string" || !(ISSUE_STATUSES as readonly string[]).includes(body.status)) return fail(400, "status must be open, resolved or ignored");
    if (body.release !== undefined && body.release !== null && typeof body.release !== "string") return fail(400, "release must be a string");
    const status = body.status as IssueStatus;
    const ok = await setIssueStatus(w.db, w.p.token, id, status, { release: typeof body.release === "string" ? body.release : null }, w.now);
    return ok ? json(200, { ok: true, id, status }) : notFound();
  });
}

// --------------------------------------------------------------------------------------------- traces, speed, logs, metrics

async function tracesList(w: Way): Promise<Response> {
  const q = w.url.searchParams;
  const since = timeParam(q.get("since"));
  const before = timeParam(q.get("before"));
  const minMs = intParam(q.get("minMs"), 0, 86_400_000);
  const limit = intParam(q.get("limit"), 1, TRACES_LIST_MAX);
  const route = q.get("route");
  const service = q.get("service");
  const query = {
    ...(since !== undefined ? { since } : {}),
    ...(before !== undefined ? { before } : {}),
    ...(minMs !== undefined ? { minMs } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(route ? { route } : {}),
    ...(service ? { service } : {}),
    errorsOnly: flag(q.get("errorsOnly")),
  };
  return read(
    w,
    () => Promise.all([listTraces(w.db, w.p.token, query), traceUsage(w.db, w.p.token, w.now)]),
    ([traces, usage]) => json(200, { traces, usage }),
  );
}

async function traceOne(w: Way, id: string): Promise<Response> {
  if (!TRACE_ID_RE.test(id)) return notFound();
  return read(w, () => getTrace(w.db, w.p.token, id), (trace) => (trace ? json(200, { trace }) : notFound()));
}

async function speed(w: Way): Promise<Response> {
  const q = w.url.searchParams;
  // no ?device (or an empty one) is every device together: pageSpeed reads "" as only the samples whose device was
  // not known, which would hide every measurement the browser's monitor tagged with one
  const asked = q.get("device") || null;
  const device = asked === null ? null : oneOf(asked, ["mobile", "tablet", "desktop"] as const, "mobile");
  if (asked !== null && device === null) return fail(400, "device must be mobile, tablet or desktop");
  const days = intParam(q.get("days"), 1, DAYS_MAX) ?? 7;
  const route = q.get("route");
  return read(
    w,
    () => pageSpeed(w.db, w.p.token, { days, now: w.now, ...(device ? { device } : {}), ...(route ? { route } : {}) }),
    (speed) => json(200, { speed }),
  );
}

async function slow(w: Way): Promise<Response> {
  const q = w.url.searchParams;
  const scope = oneOf(q.get("scope"), ["server", "browser"] as const, "server");
  if (!scope) return fail(400, "scope must be server or browser");
  const days = intParam(q.get("days"), 1, DAYS_MAX) ?? 7;
  return read(w, () => slowRoutes(w.db, w.p.token, { days, scope, now: w.now }), (slow) => json(200, { slow }));
}

async function perfRegressions(w: Way): Promise<Response> {
  const days = intParam(w.url.searchParams.get("days"), 1, DAYS_MAX);
  return read(w, () => regressions(w.db, w.p.token, { now: w.now, ...(days !== undefined ? { days } : {}) }), (list) => json(200, { regressions: list }));
}

async function logs(w: Way): Promise<Response> {
  const q = w.url.searchParams;
  const since = timeParam(q.get("since"));
  const until = timeParam(q.get("until"));
  const limit = intParam(q.get("limit"), 1, LOG_LIST_MAX);
  const query = {
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(q.get("minLevel") ? { minLevel: q.get("minLevel")! } : {}),
    ...(q.get("traceId") ? { traceId: q.get("traceId")! } : {}),
    ...(q.get("service") ? { service: q.get("service")! } : {}),
    ...(q.get("search") ? { search: q.get("search")! } : {}),
    ...(q.get("cursor") ? { before: q.get("cursor")! } : {}),
  };
  // what today's quota left out: an app must be told, or it reads a quiet hour where its lines were dropped
  return read(w, () => Promise.all([queryLogs(w.db, w.p.token, query), logUsage(w.db, w.p.token, w.now)]), ([page, usage]) => json(200, { ...page, usage: { ...usage, quota: LOG_QUOTA } }));
}

async function logHours(w: Way): Promise<Response> {
  const q = w.url.searchParams;
  const until = timeParam(q.get("until")) ?? w.now.getTime();
  const since = timeParam(q.get("since")) ?? until - 24 * HOUR_MS;
  return read(w, () => logCounts(w.db, w.p.token, { since, until }), (hours) => json(200, { hours }));
}

async function metrics(w: Way): Promise<Response> {
  const since = timeParam(w.url.searchParams.get("since")) ?? w.now.getTime() - 7 * DAY_MS;
  return read(w, () => Promise.all([listMetrics(w.db, w.p.token, { since }), metricUsage(w.db, w.p.token, w.now)]), ([list, usage]) => json(200, { metrics: list, usage: { ...usage, seriesMax: METRIC_SERIES_CAP } }));
}

async function metricOne(w: Way, name: string): Promise<Response> {
  const q = w.url.searchParams;
  const step = oneOf(q.get("step"), ["hour", "day"] as const, "hour");
  if (!step) return fail(400, "step must be hour or day");
  const tags: Record<string, string> = {};
  for (const [k, v] of q) if (k.startsWith("tag.") && k.length > 4 && Object.keys(tags).length < 10) tags[k.slice(4)] = v;
  const since = timeParam(q.get("since"));
  const until = timeParam(q.get("until"));
  const query = { name, step, now: w.now, ...(since !== undefined ? { since } : {}), ...(until !== undefined ? { until } : {}), ...(Object.keys(tags).length ? { tags } : {}) };
  return read(w, () => queryMetric(w.db, w.p.token, query), (periods) => json(200, { name, step, periods }));
}

// --------------------------------------------------------------------------------------------- monitors, releases, maps

async function monitorsList(w: Way): Promise<Response> {
  return read(w, () => listMonitors(w.db, w.p.token, w.now), (monitors) => json(200, { monitors }));
}

async function monitorOne(w: Way, slug: string): Promise<Response> {
  if (!SLUG_RE.test(slug)) return notFound();
  return read(w, () => getMonitor(w.db, w.p.token, slug, w.now), (monitor) => (monitor ? json(200, { monitor }) : notFound()));
}

async function uptimeSave(w: Way): Promise<Response> {
  return change(w, async () => {
    const body = await jsonBody(w.req);
    if (body instanceof Response) return body;
    // only the hosts the app itself reported from: GenClass requests an app's own site, never an address typed in
    const r = await upsertUptime(w.db, w.p.token, { url: body.url, intervalMin: body.intervalMin }, await ownHosts(w.db, w.p.token), w.now);
    if (!r.ok) return fail(400, r.reason);
    return json(r.created ? 201 : 200, { ok: true, slug: r.slug, created: r.created, monitor: w.link(`monitors/${r.slug}`) });
  });
}

async function monitorDelete(w: Way, slug: string): Promise<Response> {
  if (!SLUG_RE.test(slug)) return notFound();
  return remove(w, async () => {
    if (!(await deleteMonitor(w.db, w.p.token, slug))) return notFound();
    // its alert rows go with it, apart from the monitor's batch: a database without platform_alerts (migration 0060)
    // still deletes the monitor
    await forgetMonitorAlerts(w.db, w.p.token, slug).catch(() => undefined);
    return json(200, { ok: true });
  });
}

async function releasesList(w: Way): Promise<Response> {
  const days = intParam(w.url.searchParams.get("days"), 1, 90);
  return read(w, () => listReleases(w.db, w.p.token, { now: w.now, ...(days !== undefined ? { days } : {}) }), (releases) => json(200, { releases }));
}

async function deploy(w: Way): Promise<Response> {
  return change(w, async () => {
    const body = await jsonBody(w.req);
    if (body instanceof Response) return body;
    const release = await markDeploy(w.db, w.p.token, body.release, w.now, { environment: body.environment });
    return release ? json(200, { ok: true, release }) : fail(400, "release must be the release's name, as the app's SDK names it");
  });
}

async function mapsList(w: Way): Promise<Response> {
  return read(w, () => listSourceMaps(w.db, w.p.token), (maps) => json(200, maps));
}

/** A hint for an upload: the query's, else the header's (x-genclass-<name>). */
const hint = (w: Way, name: string, header: string): string | null => w.url.searchParams.get(name) || w.req.headers.get(header) || null;

async function mapUpload(w: Way): Promise<Response> {
  return change(w, async () => {
    const map = await readCapped(w.req, MAP_MAX_BYTES);
    if (map === null) return fail(413, `a source map is at most ${MAP_MAX_BYTES / 1024 / 1024} MiB`);
    const r = await putSourceMap(
      w.db,
      w.env.BUCKET,
      w.p.token,
      { map, debugId: hint(w, "debugId", "x-genclass-debug-id"), file: hint(w, "file", "x-genclass-file"), release: hint(w, "release", "x-genclass-release") },
      w.now,
    );
    return r.ok ? json(201, { ok: true, id: r.id }) : fail(400, r.error);
  });
}

async function mapDelete(w: Way, id: string): Promise<Response> {
  if (!MAP_ID_RE.test(id)) return notFound();
  return remove(w, async () => ((await deleteSourceMap(w.db, w.env.BUCKET, w.p.token, id)) ? json(200, { ok: true }) : notFound()));
}

// --------------------------------------------------------------------------------------------- the upstream DSN

async function upstream(w: Way): Promise<Response> {
  const m = w.req.method;
  if (w.via === "link" || w.via === "ci") return notFound();
  // the setting is the browser's: the approval page lists no Sentry DSN, so a terminal neither reads nor changes it
  // (rule 12)
  if (w.via !== "account") return fail(403, "the app's Sentry DSN is shown and set in the browser, on the app's page");
  if (m === "GET" || m === "HEAD") return read(w, () => readUpstream(w.env, w.db, w.p.token), (upstream) => json(200, { upstream }));
  if (m !== "PUT" && m !== "DELETE") return method();
  // the copies go whatever the app's plan, so the owner can always stop them: removing needs no dashboard
  if (m === "DELETE") {
    if (w.deny) return w.deny;
    await removeUpstream(w.db, w.p.token);
    return json(200, { upstream: await readUpstream(w.env, w.db, w.p.token) });
  }
  return change(w, async () => {
    const body = await jsonBody(w.req);
    if (body instanceof Response) return body;
    // the owner's (change() let only the owner through): the DSN is used only while the app stays theirs
    const r = await saveUpstream(w.env, w.db, w.p.token, w.p.account_id ?? "", body.dsn, collectorHosts(w.env, w.url), w.now);
    return r.ok ? json(200, { upstream: r.view }) : fail(r.status, r.error);
  });
}

// --------------------------------------------------------------------------------------------- the overview

/** One thing that is breaking, as the overview lists it. */
export interface BreakingItem {
  /** "issue"; "job" (a scheduled job failing or missing its runs); "uptime" (an uptime check that is down); "check" (a measured regression). */
  kind: "issue" | "job" | "uptime" | "check";
  /** The issue's id, the monitor's slug, or the check's key. */
  id: string;
  /** For a job or an uptime check: its slug. */
  slug?: string;
  title: string;
  detail: string;
  /** ISO time it started, when known. */
  since: string | null;
  /** The resource that tells more, the way this request came. */
  link: string;
  /** An issue: why it is listed, its impact (0 to 100) and where it is raised. */
  why?: ("new" | "regressed" | "unhandled")[];
  impact?: number;
  culprit?: string;
  /** A check: which one. */
  check?: "page-speed" | "request-time";
}

/** What the newest sample of a listed issue points at: where it is raised and where its trace broke. A timing of the trace (a slow call, a repeated query) is never given as the cause of an error. */
export interface IssueCause {
  issue: string;
  culprit: string;
  traceId: string | null;
  finding: TraceFinding | null;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function issueItem(w: Way, i: IssueSummary, nowMs: number): BreakingItem | null {
  const regressed = !!i.regressedAt && Date.parse(i.regressedAt) >= nowMs - 7 * DAY_MS;
  // an error the app did not catch is breaking while it still happens: an event in the last 7 days (impact's window).
  // An open issue with none since (it is resolved as "auto" after 14 quiet days) is not listed as breaking.
  const unhandled = i.handled === false && i.events7d > 0;
  const why = [i.isNew ? "new" : null, regressed ? "regressed" : null, unhandled ? "unhandled" : null].filter((x): x is "new" | "regressed" | "unhandled" => x !== null);
  if (!why.length) return null;
  const words = { new: "new in the last 24 hours", regressed: "back after it was resolved", unhandled: "not caught by the app" };
  const said = why.map((x) => words[x]).join(", ");
  return {
    kind: "issue",
    id: i.id,
    title: i.message ? `${i.title}: ${i.message}`.slice(0, 200) : i.title,
    detail: `${said.charAt(0).toUpperCase()}${said.slice(1)}. ${plural(i.events24h, "event")} in 24 hours, ${plural(i.sessions7d, "session")} in 7 days.`,
    since: regressed && !i.isNew ? i.regressedAt : i.firstSeen,
    link: w.link(`issues/${i.id}`),
    why,
    impact: i.impact,
    culprit: i.culprit,
  };
}

function monitorItem(w: Way, m: MonitorView): BreakingItem | null {
  const last = m.lastRun;
  if (m.kind === "uptime" && m.state === "down") {
    const answer = last ? (last.code ? `the last answer was HTTP ${last.code}` : "the last request had no answer") : "no answer yet";
    return { kind: "uptime", id: m.slug, slug: m.slug, title: `${m.url ?? m.slug} is down`, detail: `${plural(m.fails, "failed request")} in a row; ${answer}.`, since: m.since, link: w.link(`monitors/${m.slug}`) };
  }
  if (m.kind === "cron" && m.state === "failing") {
    return { kind: "job", id: m.slug, slug: m.slug, title: `${m.slug} is failing`, detail: `${plural(m.fails, "failed run")} in a row (${m.schedule}).`, since: m.since, link: w.link(`monitors/${m.slug}`) };
  }
  if (m.kind === "cron" && m.state === "missed") {
    return { kind: "job", id: m.slug, slug: m.slug, title: `${m.slug} missed its run`, detail: `No check-in came when one was expected (${m.schedule}).`, since: m.since, link: w.link(`monitors/${m.slug}`) };
  }
  return null;
}

function checkItem(w: Way, r: PerfRegression): BreakingItem {
  const cls = r.name === "CLS";
  const v = (n: number): string => (cls ? n.toFixed(3) : `${Math.round(n).toLocaleString("en-US")} ms`);
  const change = r.changePct === null ? "" : ` (${r.changePct > 0 ? "+" : ""}${Math.round(r.changePct)}%)`;
  const what = r.scope === "vital" ? `${r.name ?? "Page speed"} on ${r.route || "a page"}${r.device ? ` (${r.device})` : ""}` : r.key.replace(/\t/g, " ");
  return {
    kind: "check",
    id: r.key,
    check: r.scope === "vital" ? "page-speed" : "request-time",
    title: `${what} got slower`,
    detail: `Measured p75 went from ${v(r.before)} in ${r.previous} to ${v(r.after)} in ${r.release}${change}, over ${plural(r.samples, "sample")}.`,
    since: null,
    link: w.link("regressions"),
  };
}

/**
 * The trace id of each issue's newest sample (issues.ts issue_events, its order: received, then place in the request),
 * for the issues that have one. One statement; only the newest sample of each issue is parsed.
 */
async function newestTraces(db: D1Like, token: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const r = await db
    .prepare(
      "SELECT issue_id AS id, json_extract(data, '$.traceId') AS trace FROM (SELECT issue_id, data, " +
        "ROW_NUMBER() OVER (PARTITION BY issue_id ORDER BY at DESC, seq DESC, rowid DESC) AS rn FROM issue_events " +
        "WHERE token = ?1 AND issue_id IN (SELECT value FROM json_each(?2))) WHERE rn = 1",
    )
    .bind(token, JSON.stringify(ids))
    .all<{ id: string; trace: unknown }>();
  const out = new Map<string, string>();
  for (const row of r.results ?? []) if (typeof row.trace === "string" && TRACE_ID_RE.test(row.trace)) out.set(String(row.id), row.trace);
  return out;
}

/** A read the overview can do without: its result, or null with the store's name noted. */
const part = <T>(name: string, missing: string[], p: Promise<T>): Promise<T | null> =>
  p.catch(() => {
    missing.push(name);
    return null;
  });

async function overview(w: Way): Promise<Response> {
  const { db, now } = w;
  const t = w.p.token;
  const nowMs = now.getTime();
  const hourKey = (ms: number): string => new Date(ms).toISOString().slice(0, 13);
  const weekAgo = new Date(nowMs - 7 * DAY_MS).toISOString();
  const missing: string[] = [];
  const sums = () =>
    db.batch([
      // error events in the current UTC hour and the 23 before it (issues.ts keeps 48 hours of hourly counts)
      db.prepare("SELECT COALESCE(SUM(events), 0) AS n FROM issue_counts WHERE token = ?1 AND length(bucket) = 13 AND bucket >= ?2 AND bucket <= ?3").bind(t, hourKey(nowMs - 23 * HOUR_MS), hourKey(nowMs)),
      // sessions the app's SDKs reported in the same hours (releases.ts keeps 48 hours of them)
      db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM release_hours WHERE token = ?1 AND hour >= ?2").bind(t, hourKey(nowMs - 23 * HOUR_MS)),
      // what the runtime corrected live today and the 6 UTC days before (what the plan's live fixes count, src/usage.ts liveFixes)
      db
        .prepare("SELECT COALESCE(SUM(count), 0) AS n FROM daily WHERE token = ?1 AND day >= ?2 AND (metric = 'intervention' OR (metric = 'check_fix' AND key = 'applied'))")
        .bind(t, new Date(nowMs - 6 * DAY_MS).toISOString().slice(0, 10)),
      // issues resolved in the last 7 days, and of them how many by a person (Resolve) and by the daily sweep after 14
      // days without an event (issues.ts sweepIssues), whatever the list below holds
      db
        .prepare(
          "SELECT COUNT(*) AS n, COALESCE(SUM(resolved_by = 'user'), 0) AS by_user, COALESCE(SUM(resolved_by = 'auto'), 0) AS by_sweep FROM issues WHERE token = ?1 AND status = 'resolved' AND resolved_at >= ?2",
        )
        .bind(t, weekAgo),
      db
        .prepare("SELECT id, title, culprit, resolved_at, resolved_by, resolved_release FROM issues WHERE token = ?1 AND status = 'resolved' AND resolved_at >= ?2 ORDER BY resolved_at DESC, id LIMIT ?3")
        .bind(t, weekAgo, RESOLVED_LISTED),
    ]);
  const issueReads = () => Promise.all([listIssues(db, t, { status: "open", sort: "impact", limit: ISSUES_LIST_MAX, now }), countsFor(db, t, now)]);
  // the issues, read while the plan is checked: the list (with the one-time copy of `errors` when it is due), the
  // issues that are breaking, the trace of each one's newest sample and that trace's measured findings. Monitors come
  // before issues in `breaking`, so the issues listed there are the first of these.
  const issueChain = async () => {
    const [first, due] = await Promise.all([issueReads(), backfillDue(db, t)]);
    let rows = first;
    let carried = 0;
    if (due) {
      carried = await carry(w).catch(() => 0);
      if (carried) rows = await issueReads();
    }
    const items = rows[0]
      .map((i) => issueItem(w, i, nowMs))
      .filter((x): x is BreakingItem => x !== null)
      .slice(0, BREAKING_MAX);
    const ids = await newestTraces(db, t, items.map((i) => i.id)).catch(() => new Map<string, string>());
    const traces = await Promise.all(items.map((i) => (ids.has(i.id) ? getTrace(db, t, ids.get(i.id)!).catch(() => null) : Promise.resolve(null))));
    const causes = new Map<string, IssueCause>(items.map((i, k) => [i.id, { issue: i.id, culprit: i.culprit ?? "", traceId: ids.get(i.id) ?? null, finding: traces[k]?.findings.find((f) => f.kind === "failed-span") ?? null }]));
    return { counts: rows[1], items, causes, carried };
  };
  const [access, sumRows, issues, monitors, regs, usage] = await Promise.all([
    w.access(),
    part("counts", missing, sums()),
    part("issues", missing, issueChain()),
    part("monitors", missing, listMonitors(db, t, now)),
    part("perf", missing, regressions(db, t, { now })),
    part("traces", missing, traceUsage(db, t, now)),
  ]);
  if (!hasDashboard(access)) return w.locked(access);
  const problems = hasProblems(access);
  const n = (i: number, col = "n"): number => {
    const rows = (sumRows?.[i] as { results?: Record<string, unknown>[] } | undefined)?.results ?? [];
    return Math.max(0, Math.round(Number(rows[0]?.[col] ?? 0)) || 0);
  };
  const counts = issues?.counts ?? null;
  const carried = issues?.carried ?? 0;
  const sessions24h = sumRows ? n(1) : 0;

  // what is breaking: sites that are down, then jobs failing or missing their runs, then issues by impact (new,
  // back after a resolve, or not caught by the app), then the measured regressions, the largest change first
  const ms = monitors ?? [];
  const items: BreakingItem[] = [
    ...ms.filter((m) => m.kind === "uptime"),
    ...ms.filter((m) => m.kind === "cron" && m.state === "failing"),
    ...ms.filter((m) => m.kind === "cron" && m.state === "missed"),
  ]
    .map((m) => monitorItem(w, m))
    .filter((x): x is BreakingItem => x !== null);
  if (problems) items.push(...(issues?.items ?? []));
  for (const r of regs ?? []) items.push(checkItem(w, r));
  const breaking = items.slice(0, BREAKING_MAX);
  // where each listed issue comes from: its culprit and, when its newest sample has a trace, that trace's first failed span
  const cause: IssueCause[] = breaking.filter((b) => b.kind === "issue").map((b) => issues?.causes.get(b.id) ?? { issue: b.id, culprit: b.culprit ?? "", traceId: null, finding: null });

  const resolvedRows = ((sumRows?.[4] as { results?: Record<string, unknown>[] } | undefined)?.results ?? []) as Record<string, unknown>[];
  const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
  // a person is needed for a site that is down, a job that fails or misses, and an issue the app did not catch or that came back
  const attention = breaking.filter((b) => b.kind === "uptime" || b.kind === "job" || (b.kind === "issue" && (b.why ?? []).some((x) => x === "unhandled" || x === "regressed")));

  return json(200, {
    app: { id: w.p.id, name: w.p.name },
    generated: now.toISOString(),
    happening: {
      errors24h: sumRows ? n(0) : null,
      issuesOpen: counts?.open ?? null,
      newIssues24h: counts?.new24h ?? null,
      regressed7d: counts?.regressed7d ?? null,
      tracesKept1h: usage?.kept ?? null,
      ...(sessions24h > 0 ? { sessions24h } : {}),
    },
    breaking,
    cause,
    fixed: {
      resolved7d: sumRows ? n(3) : null,
      // of them: by a person (Resolve), and closed by the daily sweep after 14 days without an event
      resolvedByPerson7d: sumRows ? n(3, "by_user") : null,
      closedQuiet7d: sumRows ? n(3, "by_sweep") : null,
      resolved: problems
        ? resolvedRows.map((r) => ({ id: String(r.id), title: String(r.title), culprit: String(r.culprit), resolvedAt: str(r.resolved_at), resolvedBy: str(r.resolved_by), release: str(r.resolved_release), link: w.link(`issues/${String(r.id)}`) }))
        : [],
      corrections7d: sumRows ? n(2) : null,
    },
    attention,
    ...(carried ? { carried } : {}),
    ...(missing.length ? { unavailable: missing } : {}),
    ...(problems ? {} : { locked: { problems: problemsLocked(w) } }),
  });
}

// --------------------------------------------------------------------------------------------- dispatch

/** One resource of one app (`sub`: "issues/<id>", no leading slash), whichever way the request came. */
async function resource(w: Way, sub: string): Promise<Response> {
  const m = w.req.method;
  const get = m === "GET" || m === "HEAD";
  // a private link reads only
  if (w.via === "link" && !get) return fail(403, "a private link only reads; changes are made in the account or with the genclass command");
  const i = sub.indexOf("/");
  const head = i < 0 ? sub : sub.slice(0, i);
  const rest = i < 0 ? "" : sub.slice(i + 1);
  let name = rest;
  try {
    name = decodeURIComponent(rest);
  } catch {
    return notFound();
  }
  try {
    switch (head) {
      case "overview":
        return rest ? notFound() : get ? await overview(w) : method();
      case "issues":
        if (!rest) return get ? await issuesList(w) : method();
        return get ? await issueOne(w, name) : m === "POST" ? await issueStatus(w, name) : method();
      case "traces":
        if (!rest) return get ? await tracesList(w) : method();
        return get ? await traceOne(w, name) : method();
      case "speed":
        return rest ? notFound() : get ? await speed(w) : method();
      case "slow":
        return rest ? notFound() : get ? await slow(w) : method();
      case "regressions":
        return rest ? notFound() : get ? await perfRegressions(w) : method();
      case "logs":
        if (!rest) return get ? await logs(w) : method();
        return rest === "counts" ? (get ? await logHours(w) : method()) : notFound();
      case "metrics":
        if (!rest) return get ? await metrics(w) : method();
        return get ? await metricOne(w, name) : method();
      case "monitors":
        if (!rest) return get ? await monitorsList(w) : m === "POST" ? await uptimeSave(w) : method();
        return get ? await monitorOne(w, name) : m === "DELETE" ? await monitorDelete(w, name) : method();
      case "releases":
        if (!rest) return get ? await releasesList(w) : method();
        return rest === "deploy" ? (m === "POST" ? await deploy(w) : method()) : notFound();
      case "sourcemaps":
        if (!rest) return get ? await mapsList(w) : m === "POST" ? await mapUpload(w) : method();
        return m === "DELETE" ? await mapDelete(w, name) : method();
      case "upstream":
        return rest ? notFound() : await upstream(w);
      default:
        return notFound();
    }
  } catch {
    return unavailable();
  }
}

/** The answer for an app whose plan has no dashboard, the account's way (the stats route's: src/auth.ts lockedJson). */
const accountLocked = (env: Env, p: Project) => (a: Access) => planLocked({ cfg: authConfig(env), env }, a, p.id);

function way(c: C, p: Project, via: "account" | "cli", deny: Response | null, link: (r: string) => string): Way {
  return {
    db: c.db,
    env: c.env,
    req: c.req,
    url: c.url,
    now: c.now,
    opts: c.opts,
    p,
    via,
    access: once(() => projectAccess(c.db, p, c.env, c.now)),
    deny,
    locked: accountLocked(c.env, p),
    planUrl: `${c.cfg.origin}/account/billing?project=${encodeURIComponent(p.id ?? "")}`,
    link,
  };
}

/**
 * Who may change an app through an account: its owner, from GenClass's own pages. A team's member reads only: their
 * change is 403 `owner_only` (they can read the app already, so this tells them nothing new; an app the session cannot
 * read never gets here, it is 404).
 */
function writerDeny(c: C, a: Auth, p: Project): Response | null {
  if (p.account_id !== a.account.id) return ownerOnly();
  if (a.via === "cookie" && !originOk(c)) return csrfFail();
  return null;
}

/**
 * /api/cli/platform/<sub>?app=<id> for a terminal (src/cli.ts checks the session and its approval date first): the
 * account's app or its team's, the browser's own resources and rules; never the app's Sentry DSN. An app id the
 * session cannot read (missing, deleted, another account's: never told apart) is 404 with `code: "app_not_found"`; a
 * resource or a thing of the app's that does not exist is 404 with `code: "not_found"`; a change to a team's app the
 * session reads but does not own is 403 with `code: "owner_only"`.
 */
export async function cliPlatform(c: C, a: Auth, sub: string): Promise<Response> {
  try {
    const id = c.url.searchParams.get("app") ?? c.url.searchParams.get("id") ?? "";
    const p = await readableProject(c, a.account.id, id);
    if (!p || !p.id) return appNotFound();
    const pid = p.id;
    return await resource(way(c, p, "cli", writerDeny(c, a, p), (r) => `/api/cli/platform/${r}?app=${encodeURIComponent(pid)}`), sub);
  } catch {
    return unavailable();
  }
}

const ACCOUNT_RE = /^\/api\/account\/projects\/([^/]+)\/platform(?:\/(.+))?$/;
const LINK_RE = /^\/api\/projects\/([^/]+)\/platform(?:\/(.+))?$/;
const CI_RE = /^\/api\/platform\/(releases\/deploy|sourcemaps)$/;

/** The answer refusing a CI request's key, with the reason. */
const badKey = (error: string): Response => fail(401, error, { "www-authenticate": 'Bearer realm="genclass"' });

/**
 * The platform's routes on the collector (collector.ts serve, before the account and the private-link routes): the
 * account's, the private link's and CI's. null for any other path.
 */
export async function routePlatform(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  const acc = ACCOUNT_RE.exec(path);
  const lnk = acc ? null : LINK_RE.exec(path);
  const ci = acc || lnk ? null : CI_RE.exec(path);
  if (!acc && !lnk && !ci) return null;
  const db = env.DB;
  if (!db) return fail(503, "dashboards unavailable");
  const now = (opts.now ?? (() => new Date()))();
  try {
    if (acc) {
      const sub = acc[2] ?? "";
      if (!sub) return notFound();
      const c: C = { req: request, url, env, db, opts, now, cfg: authConfig(env) };
      const a = await authenticate(c);
      if (!a) return fail(401, "not signed in");
      if (a.via !== "cookie") return fail(403, "the genclass command reads this at /api/cli/platform/<resource>?app=<id>");
      const p = await readableProject(c, a.account.id, acc[1]!);
      if (!p || !p.id) return notFound();
      const pid = p.id;
      return await resource(way(c, p, "account", writerDeny(c, a, p), (r) => `/api/account/projects/${encodeURIComponent(pid)}/platform/${r}`), sub);
    }
    if (lnk) {
      const secret = lnk[1]!;
      const sub = lnk[2] ?? "";
      if (secret === SAMPLE_SECRET) return json(200, { sample: true });
      if (!sub) return notFound();
      const p = await projectBySecret(db, secret);
      if (!p) return notFound();
      if (!(await linkUnlocked(request, env, db, p.token, now))) return linkLocked();
      const origin = authConfig(env).origin;
      const w: Way = {
        db,
        env,
        req: request,
        url,
        now,
        opts,
        p,
        via: "link",
        access: once(() => projectAccess(db, p, env, now)),
        deny: fail(403, "a private link only reads"),
        locked: () => json(402, { ok: false, error: lockedError(env), locked: true }),
        planUrl: `${origin}/account/billing`,
        link: (r) => `/api/projects/${secret}/platform/${r}`,
      };
      return await resource(w, sub);
    }
    // CI: the app's secret key as a bearer; the public key never
    if (request.method !== "POST") return method();
    const m = /^Bearer\s+(\S+)$/i.exec((request.headers.get("authorization") ?? "").trim());
    if (!m) return badKey("send the app's secret key as Authorization: Bearer <key>");
    if (PUBLIC_KEY_RE.test(m[1]!)) return badKey("this takes the app's secret key (the 32 characters of its private dashboard link), never its public project key (gc_...)");
    if (!SECRET_RE.test(m[1]!) || m[1] === SAMPLE_SECRET) return badKey("the key is not an app's secret key");
    const p = await projectBySecret(db, m[1]!);
    if (!p) return badKey("the key is not an app's secret key");
    const w: Way = {
      db,
      env,
      req: request,
      url,
      now,
      opts,
      p,
      via: "ci",
      access: once(() => projectAccess(db, p, env, now)),
      deny: null,
      locked: () => json(402, { ok: false, error: lockedError(env), locked: true }),
      planUrl: `${authConfig(env).origin}/account/billing`,
      link: (r) => `/api/platform/${r}`,
    };
    return await resource(w, ci![1]!);
  } catch {
    return unavailable();
  }
}
