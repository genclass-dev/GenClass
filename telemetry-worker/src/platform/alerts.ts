// The platform's alert engine (owner request, 2026-12-05; docs/platform/STATUS.md): what the stores saw that an app's
// owner may want to know at once becomes an alert, sent to the app's forwarding destinations (Slack and signed
// webhooks, src/forward.ts) and, for the rules that say something is broken, by e-mail to the account's own address
// through the report pipeline (src/report.ts alertReport and sendReport; AGENTS.md rule 13).
//
// Rules. Each is a measured rule with fixed thresholds on what a store recorded; none is a model's finding (rule 2).
// - issue.new: this request created an issue (issues.ts IssueChange.isNew).
// - issue.regressed: this request set a resolved issue open again (IssueChange.regressed).
// - issue.spike: an open issue's events in the current UTC hour and the hour before (issue_counts keeps hourly counts,
//   so "the last hour" is one to two hours of them) are at least SPIKE_MIN (10) and at least SPIKE_FACTOR (4) times
//   (2 x usual + 1), where usual is its mean hourly count over the SPIKE_BASE_HOURS (22) hours before those two: the
//   shape of src/report.ts's spike rule. Not checked for an issue this request created or set open again, and a
//   spike needs history: only an issue first seen before those two hours and not set open again in them (else its
//   first events, which issue.new or issue.regressed told, would read as a jump "against about 0").
//   The issue rules apply to issues of level fatal or error (ALERT_LEVELS); warnings and messages stay on the
//   dashboard. An ignored or a resolved issue never spikes.
// - job.failed, job.missed, job.timed-out, job.recovered: a scheduled job's run reported an error, an expected run got
//   no check-in in time, a started run reported no end in time, and a run finished without an error after one of
//   those (monitors.ts MonitorChange, from a check-in at ingest or from the minute cron).
// - uptime.down, uptime.up: an uptime check failed DOWN_AFTER (3) requests in a row, and one passed after that.
// - perf.regression (the daily cron): a page-speed measurement or a request time whose p75 with the newest release is
//   worse than with the release before by REGRESSION_PCT (20%) and REGRESSION_STEP_MS (100 ms; 0.05 for CLS), each
//   release with at least REGRESSION_MIN_SAMPLES (100) samples in REGRESSION_DAYS (30), and by more than 4 standard
//   errors (perf.ts regressions).
//
// Quiet periods (platform_alerts, migration 0059), claimed in one statement per alert, so two requests at once send
// one alert: an issue rule at most once per (app, rule, issue) per QUIET_MS (an hour); a job's problem once per change
// of the job's own state, as monitors.ts read it in the statement that changed it (MonitorChange.was; failed and
// timed-out are both "failing", missed its own): monitors.ts reports those once per run, so a run in the state the
// job already was in tells nothing, and one that changes it is always told, whatever platform_alerts holds (a
// recovery whose call was lost leaves its row "failing" and must not silence the next failure); a change without
// `was` is told once per change of the state last told. An uptime check's down every time monitors.ts reports it,
// which is once per change of the check's own state; a recovery always closes the open alert, whatever it can send,
// and is told once, also when that alert's row is gone (alertRetention deletes it 30 days after it was told, and a
// job that runs monthly can fail for longer), by writing its row closed; perf.regression once per (app, release).
//
// Delivery.
// - Forwarding: Slack and webhooks only (forward.ts ALERT_KINDS), for an app whose owner's plan has `forwarding`
//   (paid.ts ownerOf, the check forwarding makes), the outcome on the destination's row (last_sent, last_error). A
//   recovery goes only where the alert it closes went; when that alert's row is gone, where it went is not known, and
//   the recovery goes to every destination, as a problem does.
// - How many: an app's errors (with page speed), its jobs, the jobs it has not had for a day and its uptime checks each have
//   ALERTS_HOURLY (20) messages an hour of their own (forward_log), apart from each other and from detections, because anyone with an app's public
//   key can make errors and check-ins up. Past FOLD_AFTER (3) of one issue rule in a call the rest are one message. A
//   job or a check sends at most SUBJECT_HOURLY (5) an hour; the fifth says that no more come. A share that is used up
//   is said on the destinations, where a failed send is.
// - Again: a job's or an uptime check's problem that arrived nowhere (no destination took it, no email went) is sent
//   again by the minute cron while it lasts, RESEND_AFTER_MIN (1, 10 and 60 minutes) after it (resendAlerts), also when
//   its alert never got as far as a row here. An issue's
//   alert is not: the issue is on the dashboard, and its next hour tells it.
// - E-mail (rule 13): only the rules that say something is broken (EMAIL_RULES: not a recovery, and not
//   perf.regression, which an alert email's "[P0]" subject would overstate), only to the account's own address, only
//   with alerts on and reports not 'off', only for an app its plan covers (not locked; the issue rules also need
//   `problems`, as the dashboard's lists do), at most once a day per app and rule (report_alerts, rule ids
//   "platform:<rule>", given back when the email did not go out), within the account's daily cap (report.ts
//   claimSend), with its one-click unsubscribe (none without one). At most one email per account per call, of at most
//   MAIL_ITEMS_MAX items.
// - What an alert says is what the app's dashboard shows: an issue's type, and its place only when that is plainly a
//   stack frame's ("function (file)", the file a path or a source file's name; anything else may be made from the
//   message and is left out), the release and environment names and counts; a job's or an uptime check's name and
//   monitors.ts's sentence (an uptime check's address without its query); a regression's measurement, route, the two
//   releases, the two p75s and the samples. A type, a place, a release and an environment come from whoever has the
//   app's public key: each is said only as a name (wordOf, placeWords, nameOf), so that nobody can put a sentence, an
//   address or hidden text in a message of ours, and an email's subject and headline name none (Item.bare). The link opens the app's dashboard at ALERT_VIEWS's view
//   (#pf-issues, #monitors and #perf), at the issue or the monitor itself where the view has an address for one
//   (src/platform/ui.ts: #pf-issues/<id>, #monitors/<slug>). Never a key, an e-mail address, a stack, an error's
//   message or anything about a person using the app.
//
// Invariants:
// - Nothing for an app without an account: there is nobody to tell, and no row is written for it.
// - Never throws: every entry point answers what it did. The callers run it in waitUntil after ingest answered, or in
//   the cron; a failure (a missing table, the database, a destination) loses that app's alerts and nothing else.
// - A slow destination delays nothing else: the requests to destinations start as each alert is claimed and are
//   awaited after the emails and after where the open alerts went is saved (each may take forward.ts's 8 s timeout,
//   and the collector's work after an answer has 30 s).
// - Bounded per call: per app its owner (paid.ts's cache), its destinations, one read of hourly counts (at most
//   SPIKE_IDS_MAX issues, and only when the alert may have somewhere to go: a destination, or the account's alert
//   emails on), the account's email settings and its plan's access only when an alert may go by e-mail, and one batch
//   of claims; per alert one forward_log claim and one request per destination; per account one read and one email.
//   An error with nothing to alert costs one or two reads. Apps PARALLEL at a time; the daily run reads at most
//   PERF_APPS. Every statement binds fewer than 100 values.
// - Time is the `now` passed in.

import type { Env } from "../collector.js";
import type { D1Like, D1Stmt } from "../dashboard.js";
import { claimAlertSend, deliverAlert, integrationRows, isAlertKind, noteHeldBack, type AlertKind, type AlertRecord, type AlertShare } from "../forward.js";
import { pageName, plainText, shortPage } from "../names.mjs";
import { ownerOf, type Owner } from "../paid.js";
import { entitled, hasDashboard, hasProblems, planGatesOpen, projectAccess, stripeMode } from "../plans.js";
import { renderReport } from "../report-email.js";
import { ACCOUNT_REPORT_COLUMNS, alertReport, originOf, sendReport, type AccountRow, type Item } from "../report.js";
import { alertRetention } from "./alert-rows.js";
import type { IssueChange } from "./issues.js";
import type { MonitorChange } from "./monitors.js";
import { regressions, REGRESSION_DAYS, type PerfRegression } from "./perf.js";
import type { PlatformChange } from "./stores.js";

export { alertRetention, forgetAlerts, forgetMonitorAlerts } from "./alert-rows.js";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

// --------------------------------------------------------------------------------------------- rules and limits

/** Every rule the engine has. */
export const ALERT_RULES = ["issue.new", "issue.regressed", "issue.spike", "job.failed", "job.missed", "job.timed-out", "job.recovered", "uptime.down", "uptime.up", "perf.regression"] as const;
export type AlertRule = (typeof ALERT_RULES)[number];
/** The rules that also go by e-mail: something is broken. */
export const EMAIL_RULES: ReadonlySet<AlertRule> = new Set<AlertRule>(["issue.new", "issue.regressed", "issue.spike", "job.failed", "job.missed", "job.timed-out", "uptime.down"]);
/** The rules that close an open alert. */
export const RECOVERY_RULES: ReadonlySet<AlertRule> = new Set<AlertRule>(["job.recovered", "uptime.up"]);
/** The levels of the issues the issue rules apply to. */
export const ALERT_LEVELS: ReadonlySet<string> = new Set(["fatal", "error"]);
/** issue.spike: the least events in the current and the previous UTC hour. */
export const SPIKE_MIN = 10;
/** issue.spike: how many times (2 x usual + 1) those events must be. */
export const SPIKE_FACTOR = 4;
/** issue.spike: the hours before the two recent ones whose mean is the usual hourly count. */
export const SPIKE_BASE_HOURS = 22;
/** An issue rule's quiet period per (app, rule, issue). */
export const QUIET_MS = 3_600_000;
/** An e-mail alert's quiet period per (app, rule): rule 13's once a day. */
export const EMAIL_QUIET_MS = 86_400_000;
/** Apps the daily run checks for regressions, those whose newest measurement is the latest first. */
export const PERF_APPS = 100;
/** Releases one app is told about in one daily run, the largest change first. */
export const PERF_RELEASES_MAX = 2;
/** Items one alert email lists. */
export const MAIL_ITEMS_MAX = 20;
/**
 * The dashboard view an alert's link opens (`/account/apps/<id>#<view>`): the ids of the dashboard rail's views
 * (src/pages.ts). An issue's and a monitor's link go on to the thing itself (`#<view>/<subject>`, VIEWS_WITH_ITEMS).
 */
export const ALERT_VIEWS = { issue: "pf-issues", job: "monitors", uptime: "monitors", perf: "perf" } as const;
export type AlertView = (typeof ALERT_VIEWS)[keyof typeof ALERT_VIEWS];
/** The views that open one issue or monitor from an address under them (src/platform/ui.ts's router). */
const VIEWS_WITH_ITEMS: ReadonlySet<AlertView> = new Set<AlertView>([ALERT_VIEWS.issue, ALERT_VIEWS.job, ALERT_VIEWS.uptime]);

/** Alerts of one issue rule that one call forwards one by one; the rest of them are one message. */
export const FOLD_AFTER = 3;
/** Minutes after an alert that arrived nowhere at which it is sent again (resendAlerts). */
export const RESEND_AFTER_MIN = [1, 10, 60] as const;
/** Alerts one minute's run sends again: every app's oldest first. */
const RESEND_MAX = 20;
/** Of those, one app's. */
const RESEND_PER_APP = 5;
/** Problems without a row that one minute's run writes one for: more than one app can have (100 jobs, 10 uptime checks). */
const RESEND_NOTED = 500;

/** Issues one call reads hourly counts for (each a bound value). */
const SPIKE_IDS_MAX = 90;
const PARALLEL = 4;
/** Requests to one app's destinations at a time (a Worker has six connections), and how long after its start a call begins new ones: with TIMEOUT_MS it ends within the 30 s after an answer. */
const SENDING_MAX = 5;
const SENDING_MS = 18_000;
const TITLE_MAX = 160;
const DETAIL_MAX = 400;
const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** The global fetch, looked up when it is called. */
const globalFetch: Fetch = (u, i) => fetch(u, i);

// --------------------------------------------------------------------------------------------- alerts

/** One alert: which rule, about what, and what it says. */
export interface Alert {
  rule: AlertRule;
  /** The app's project key. */
  token: string;
  /** What it is about: the issue's id, the job's or the uptime check's name, the release. */
  subject: string;
  title: string;
  /** One or two plain sentences. */
  detail: string;
  view: AlertView;
  /**
   * A job's failed, timed-out or missed run: the job's state before it (monitors.ts MonitorChange.was). When given,
   * the run changed the job's state and the alert is told whatever platform_alerts holds.
   */
  was?: string;
  /** Sent again (resendAlerts): the row's `sent` as it was read. */
  again?: { sent: string };
}

/** What one call did: alerts claimed past their quiet periods, records a destination took, emails sent. */
export interface AlertOutcome {
  alerts: number;
  forwarded: number;
  emailed: number;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const hourKey = (ms: number): string => iso(ms).slice(0, 13);
const marks = (from: number, n: number): string => Array.from({ length: n }, (_, i) => `?${from + i}`).join(", ");
const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");
/** Text on one line without hidden characters, at most `max` characters. */
const clip = (s: string, max: number): string => plainText(s, max);
const rowsOf = (res: unknown): Record<string, unknown>[] => ((res as { results?: Record<string, unknown>[] } | undefined)?.results ?? []) as Record<string, unknown>[];

/** issue.spike's rule: `recent` events in the current and previous UTC hour, `base` in the SPIKE_BASE_HOURS before. Pure. */
export function isSpike(recent: number, base: number): boolean {
  const usual = Math.max(0, base) / SPIKE_BASE_HOURS;
  return recent >= SPIKE_MIN && recent >= SPIKE_FACTOR * (2 * usual + 1);
}

/** A source file's extension, the end of a frame's file (issues.ts framePlace). */
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|java|kt|kts|scala|swift|php|cs|rs|dart|exs?|erl|vue|svelte|astro|lua|pl|clj|cljs|groovy|m|mm|c|cc|cpp|h|hpp)$/i;

/**
 * An issue's place when it is a stack frame's: "function (file)" or "(file)", the file one with a source file's ending;
 * null otherwise. An issue with no usable frame is placed by its message with the values evened out, and a message is
 * never sent: what is not plainly a frame's place is left out. Pure.
 */
export function framePlaceOf(culprit: string): string | null {
  if (typeof culprit !== "string" || culprit.length > 300) return null;
  // a function can be Go's "main.(*Server).ServeHTTP" or V8's "async load", "new Cart" and "Object.next [as load]"; a
  // path can hold "(shop)" or "@scope"
  const m = /^(?:(?:async |new )?[^\s(][^\s]{2,99}(?: \[as [\w$]{1,60}\])? )?\(([^\s]{1,160})\)$/.exec(culprit);
  return m && SOURCE_FILE.test(m[1]!) ? culprit : null;
}

/** Whether a name holds what reads as a telephone number, or an IP address with a path or a port, which programs make a link of. */
const hasNumber = (s: string): boolean => /\d{3}[-._]\d{3}[-._]\d{4}|(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}[/:]/.test(s);

/** The one word a type's or a function's name ends in ("django.db.utils.OperationalError" is "OperationalError"); null for anything that is no name. Pure. */
export function wordOf(v: string | null | undefined): string | null {
  const last = typeof v === "string" ? v.slice(-200).split(/::|[.#\\]/).pop()! : "";
  return /^[A-Za-z_$][\w$]{0,79}$/.test(last) && !/\s/.test(v!) && !hasNumber(last) ? last : null;
}

/** Whether a name has a part an e-mail or chat program would make a link of ("example.com"). */
const LIKE_A_SITE = /[a-z0-9-]\.[a-z]{2,}(?![a-z0-9])/i;
/** A version that ends in a word ("2.1.0.RELEASE"), alone or behind the app's name and an "@". */
const VERSION_WORD = /^(?:[\w-]{1,40}@)?v?\d{1,9}(?:\.\d{1,9}){1,3}\.(?:release|final|snapshot|rc|beta|alpha|post)\d{0,4}$/i;
/** A source file named after a site ("example.com.ts"). */
const LIKE_A_SITE_FILE = /\.(?:com|net|org|io)\.[a-z]{1,6}$/i;
/** More words than a name has. */
const isSentence = (s: string): boolean => (s.match(/[a-z]{3,}/gi)?.length ?? 0) > 5;

/** File endings that are also a country's domain: such a file is named only with its folder. */
const ENDS_LIKE_A_SITE = /\.(?:rs|py|pl|cc|mm)$/i;

/**
 * An issue's place as a message says it: the function's own name and its file, each only when it is plainly one. Of a
 * path only what follows the last folder that could be a site's name ("example.com/a.ts") is said, and a last part that
 * is no source file's name and has a dot is none. null when nothing is left. Pure.
 */
export function placeWords(culprit: string): string | null {
  const m = framePlaceOf(culprit) ? /^(?:(?:async |new )?(\S+)(?: \[as [\w$]+\])? )?\((\S+)\)$/.exec(culprit) : null;
  if (!m) return null;
  const fn = m[1] ? wordOf(m[1]) : null;
  const parts = m[2]!.split("/");
  const name = parts.pop()!;
  const from = parts.findLastIndex((d) => LIKE_A_SITE.test(d)) + 1;
  const path = [...parts.slice(from), name].join("/");
  const plain = /^[\w$.@+~/()[\]-]+$/.test(path) && !hasNumber(path) && !LIKE_A_SITE_FILE.test(name) && (SOURCE_FILE.test(name) || !name.includes(".")) && (path.includes("/") || !ENDS_LIKE_A_SITE.test(path));
  return plain ? `${fn ? `${fn} ` : ""}(${path})` : fn;
}

/** A release's, an environment's or a service's name as a message says it (of "com.example.app@2.0.1", "2.0.1"); null for anything that is no plain name. Pure. */
export function nameOf(v: string | null | undefined): string | null {
  if (typeof v !== "string") return null;
  for (const n of [v, v.slice(v.lastIndexOf("@") + 1)]) if (/^\w[\w.@+:~/-]{0,63}$/.test(n) && !hasNumber(n) && !isSentence(n) && (VERSION_WORD.test(n) || !LIKE_A_SITE.test(n))) return n;
  return null;
}

/** The alert of an issue rule for one IssueChange. `spike`: the counts issue.spike read. Pure. */
export function issueAlert(
  rule: "issue.new" | "issue.regressed" | "issue.spike",
  token: string,
  c: IssueChange,
  ctx: { release: string | null; environment: string | null; spike?: { recent: number; base: number; since: string } },
): Alert {
  const type = wordOf(c.title);
  const place = placeWords(c.culprit);
  const what = `${type ? `: ${type}` : ""}${place ? ` in ${place}` : ""}`;
  const inRelease = nameOf(ctx.release);
  const inEnv = nameOf(ctx.environment);
  const release = inRelease ? ` in release ${inRelease}` : "";
  const env = inEnv ? ` (${inEnv})` : "";
  const uncaught = c.handled === false ? " The app did not catch it." : "";
  let title: string;
  let detail: string;
  if (rule === "issue.new") {
    title = `New error${what}`;
    detail = `First seen${release}${env}.${uncaught}`;
  } else if (rule === "issue.regressed") {
    title = `Error came back${what}`;
    detail = `It was resolved and happened again${release}${env}.${uncaught}`;
  } else {
    const s = ctx.spike ?? { recent: c.events, base: 0, since: "" };
    title = `Error jumped${what}`;
    detail = `${fmt(s.recent)} events since ${s.since} UTC against about ${fmt((2 * Math.max(0, s.base)) / SPIKE_BASE_HOURS)} in two hours usually.`;
  }
  return { rule, token, subject: c.id, title: clip(title, TITLE_MAX), detail: clip(detail, DETAIL_MAX), view: ALERT_VIEWS.issue };
}

const MONITOR_RULE: Record<MonitorChange["change"], AlertRule> = { failed: "job.failed", missed: "job.missed", "timed-out": "job.timed-out", recovered: "job.recovered", down: "uptime.down", up: "uptime.up" };
const MONITOR_TITLE: Record<MonitorChange["change"], string> = { failed: "Job failed", missed: "Job missed its run", "timed-out": "Job timed out", recovered: "Job recovered", down: "Uptime check down", up: "Uptime check up again" };

/** The job state a job's problem sets (monitors.ts): failed and timed-out runs make it failing, a missed run missed. */
const JOB_STATE: Partial<Record<MonitorChange["change"], string>> = { failed: "failing", "timed-out": "failing", missed: "missed" };

/**
 * The alert for one MonitorChange, or null for a change it does not know and for a job's problem that left the job in
 * the state it already was in (its `was`): one more failed run of a failing job, one more missed run of a missed one.
 * Pure.
 */
export function monitorAlert(c: MonitorChange): Alert | null {
  const rule = Object.hasOwn(MONITOR_RULE, c?.change) ? MONITOR_RULE[c.change] : undefined;
  if (!rule || typeof c.token !== "string" || typeof c.slug !== "string" || !c.slug) return null;
  const sets = c.kind === "uptime" ? undefined : JOB_STATE[c.change];
  const was = typeof c.was === "string" && c.was ? c.was : undefined;
  if (sets && was === sets) return null;
  return {
    rule,
    token: c.token,
    subject: c.slug,
    title: clip(`${MONITOR_TITLE[c.change]}: ${c.slug}`, TITLE_MAX),
    detail: clip(typeof c.detail === "string" ? c.detail : "", DETAIL_MAX),
    view: c.kind === "uptime" ? ALERT_VIEWS.uptime : ALERT_VIEWS.job,
    ...(sets && was ? { was } : {}),
  };
}

/** A regression's value: milliseconds as ms or s, CLS as its score. */
function valueOf(r: PerfRegression, v: number): string {
  if (r.scope === "vital" && r.name === "CLS") return v.toFixed(2);
  return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
}

/** What a regression measured: "LCP on /checkout (mobile)", "GET /api/orders/:id on api", "GET /api/cart from the browser". */
function measuredOf(r: PerfRegression): string {
  // "GET /orders/:id" or "/orders/:id": the method, and the path as a page's name is said
  const serverRoute = (v: string): string => {
    const m = /^(?:([A-Z]{3,7}) )?(\/.*)$/.exec(v);
    return m ? `${m[1] ? `${m[1]} ` : ""}${shortPage(pageName(m[2]!))}` : (wordOf(v) ?? "A route");
  };
  if (r.scope === "vital") return `${r.name ?? "Page speed"} on ${r.route ? shortPage(pageName(r.route)) : "every page"}${r.device ? ` (${r.device})` : ""}`;
  if (r.scope === "server") {
    const [service, route] = r.key.includes("\t") ? r.key.split("\t") : ["", r.key];
    const on = nameOf(service);
    return `${serverRoute(route || r.key)}${on ? ` on ${on}` : ""}`;
  }
  return `${serverRoute(r.key)} from the browser`;
}

/**
 * perf.regression's alerts for one app from perf.ts regressions (the largest change first): one per newest release,
 * at most PERF_RELEASES_MAX, naming its largest change and how many more there are. Pure.
 */
export function perfAlerts(token: string, regs: PerfRegression[]): Alert[] {
  const by = new Map<string, PerfRegression[]>();
  for (const r of Array.isArray(regs) ? regs : []) {
    if (!r || typeof r.release !== "string" || !r.release) continue;
    const g = by.get(r.release);
    if (g) g.push(r);
    else by.set(r.release, [r]);
  }
  const out: Alert[] = [];
  for (const [release, g] of [...by].slice(0, PERF_RELEASES_MAX)) {
    const top = g[0]!;
    const change = top.changePct === null ? "" : ` (+${Math.round(top.changePct)}%)`;
    const more = g.length > 1 ? ` ${g.length - 1} more on the dashboard.` : "";
    out.push({
      rule: "perf.regression",
      token,
      subject: release,
      title: nameOf(release) ? `Slower since release ${nameOf(release)}` : "Slower since the newest release",
      detail: clip(
        `Measured check: ${measuredOf(top)} went from ${valueOf(top, top.before)} to ${valueOf(top, top.after)} at the 75th percentile${change} against ${nameOf(top.previous) ? `release ${nameOf(top.previous)}` : "the release before"}, over ${fmt(top.samples)} samples.${more}`,
        DETAIL_MAX,
      ),
      view: ALERT_VIEWS.perf,
    });
  }
  return out;
}

/**
 * The hourly counts issue.spike reads, per open issue of `ids` that has history: events in the current and the
 * previous UTC hour, and in the SPIKE_BASE_HOURS before them, of an issue first seen before those two hours and not
 * set open again in them. One statement.
 */
async function spikeCounts(db: D1Like, token: string, ids: string[], now: Date): Promise<Map<string, { recent: number; base: number }>> {
  const out = new Map<string, { recent: number; base: number }>();
  if (!ids.length) return out;
  const t = now.getTime();
  const recentFrom = hourKey(t - HOUR_MS);
  const { results } = await db
    .prepare(
      "SELECT c.id AS id, SUM(CASE WHEN c.bucket >= ?2 THEN c.events ELSE 0 END) AS recent, SUM(CASE WHEN c.bucket < ?2 THEN c.events ELSE 0 END) AS base " +
        "FROM issue_counts c JOIN issues i ON i.token = c.token AND i.id = c.id " +
        "WHERE c.token = ?1 AND i.status = 'open' AND i.first_seen < ?5 AND (i.regressed_at IS NULL OR i.regressed_at < ?5) " +
        // an app whose old errors were carried over within the hours compared (upstream.ts carryBefore): how often they
        // came before that is not known, so their usual rate is no spike
        "AND NOT EXISTS (SELECT 1 FROM platform_settings s WHERE s.token = ?1 AND s.backfilled >= ?3 || ':00:00.000Z') " +
        `AND length(c.bucket) = 13 AND c.bucket >= ?3 AND c.bucket <= ?4 AND c.id IN (${marks(6, ids.length)}) GROUP BY c.id`,
    )
    .bind(token, recentFrom, hourKey(t - (SPIKE_BASE_HOURS + 1) * HOUR_MS), hourKey(t), `${recentFrom}:00:00.000Z`, ...ids)
    .all<{ id: string; recent: number; base: number }>();
  for (const r of results ?? []) out.set(String(r.id), { recent: Number(r.recent) || 0, base: Number(r.base) || 0 });
  return out;
}

/** An issue the call counted events for and that issue.spike may apply to. */
interface Watched {
  c: IssueChange;
  release: string | null;
  environment: string | null;
}

/** The alerts one app's changes give without a read (issue.new, issue.regressed, the monitor rules), and the issues issue.spike may apply to. Pure. */
function changesOf(token: string, changes: PlatformChange[]): { alerts: Alert[]; watch: Watched[] } {
  const alerts: Alert[] = [];
  const watch: Watched[] = [];
  for (const ch of changes) {
    if (ch?.kind === "monitor") {
      const a = monitorAlert(ch.change);
      if (a) alerts.push(a);
      continue;
    }
    const c = ch?.kind === "issue" ? ch.change : null;
    if (!c || typeof c.id !== "string" || !ALERT_LEVELS.has(c.level)) continue;
    const ctx = { release: ch.release, environment: ch.environment };
    if (c.isNew) alerts.push(issueAlert("issue.new", token, c, ctx));
    else if (c.regressed) alerts.push(issueAlert("issue.regressed", token, c, ctx));
    else watch.push({ c, ...ctx });
  }
  return { alerts, watch };
}

/** issue.spike's alerts for the watched issues: one read of their hourly counts. */
async function spikesOf(db: D1Like, token: string, watch: Watched[], now: Date): Promise<Alert[]> {
  const out: Alert[] = [];
  if (!watch.length) return out;
  const counts = await spikeCounts(db, token, [...new Set(watch.map((w) => w.c.id))].slice(0, SPIKE_IDS_MAX), now);
  const since = `${iso(now.getTime() - HOUR_MS).slice(11, 13)}:00`;
  const done = new Set<string>();
  for (const w of watch) {
    const n = counts.get(w.c.id);
    if (!n || done.has(w.c.id) || !isSpike(n.recent, n.base)) continue;
    done.add(w.c.id);
    out.push(issueAlert("issue.spike", token, w.c, { release: w.release, environment: w.environment, spike: { ...n, since } }));
  }
  return out;
}

// --------------------------------------------------------------------------------------------- quiet periods

/**
 * How an alert's quiet period is kept: its row's rule, the claim and the state it records. A job's failed, missed and
 * timed-out changes come once per run with the job's state before it (`was`, monitors.ts, the statement that changed
 * it): monitorAlert already dropped a run that left the state as it was, so one with `was` changed it and is always
 * told ("set"); a row left at failing (its recovery lost) never silences the next failure. One without `was` is told
 * once per change of the state last told ("state"). An uptime check's down comes once per change of the check's own
 * state, so it is always told ("set"): a row left at down (its up lost, or the check removed while down and added
 * again) never silences the next one. A recovery closes the open row ("close"), or writes the row closed when there is
 * none (alertRetention deletes a job's or an uptime check's row 30 days after its last change, which a job that runs
 * monthly outlasts while it fails), so it is told once either way; a row already closed tells nothing.
 */
function quietOf(a: Alert): { rule: string; how: "hour" | "state" | "set" | "close" | "once"; state: string } {
  switch (a.rule) {
    case "job.failed":
    case "job.timed-out":
      return { rule: "job", how: a.was ? "set" : "state", state: "failing" };
    case "job.missed":
      return { rule: "job", how: a.was ? "set" : "state", state: "missed" };
    case "job.recovered":
      return { rule: "job", how: "close", state: "ok" };
    case "uptime.down":
      return { rule: "uptime", how: "set", state: "down" };
    case "uptime.up":
      return { rule: "uptime", how: "close", state: "ok" };
    case "perf.regression":
      return { rule: a.rule, how: "once", state: "sent" };
    default:
      return { rule: a.rule, how: "hour", state: "sent" };
  }
}

/** Whose hourly share an alert's messages come out of (forward.ts AlertShare); `fresh`: the jobs the app has not had for a day. */
const shareOf = (a: Alert, fresh: ReadonlySet<string>): AlertShare => (a.rule.startsWith("job.") ? (fresh.has(a.subject) ? "newjob" : "job") : a.rule.startsWith("uptime.") ? "uptime" : "error");

/** What an email's subject and headline say of an alert: no name an app's public key can send. An uptime check's name is the owner's own. */
const BARE: Partial<Record<AlertRule, string>> = {
  "issue.new": "New error",
  "issue.regressed": "An error came back",
  "issue.spike": "An error jumped",
  "job.failed": MONITOR_TITLE.failed,
  "job.missed": MONITOR_TITLE.missed,
  "job.timed-out": MONITOR_TITLE["timed-out"],
};

/** Where an alert went, as platform_alerts.via counts it. */
const VIA_FORWARD = 1;
const VIA_EMAIL = 2;

/**
 * The claim of one alert: a row back when its quiet period let it through (with `via`, where the alert it closes
 * went). A recovery whose open row is gone writes its row with `via` VIA_FORWARD: where the alert it closes went is no
 * longer known, so it goes to the app's destinations, as a problem does.
 */
function claimStmt(db: D1Like, a: Alert, at: string, nowMs: number): D1Stmt {
  const q = quietOf(a);
  if (a.again) {
    // this try was claimed by resendAlerts; what is left to know is that nobody was told since and that it is not over
    return db
      .prepare("SELECT via FROM platform_alerts a WHERE token = ?1 AND rule = ?2 AND subject = ?3 AND state = ?4 AND sent = ?5 AND via = 0 AND EXISTS (SELECT 1 FROM monitors m WHERE m.token = a.token AND m.slug = a.subject AND m.state = a.state)")
      .bind(a.token, q.rule, a.subject, q.state, a.again.sent);
  }
  switch (q.how) {
    case "hour":
      return db
        .prepare(
          "INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?1, ?2, ?3, 'sent', ?4, 0) " +
            "ON CONFLICT (token, rule, subject) DO UPDATE SET sent = excluded.sent, via = 0 WHERE platform_alerts.sent <= ?5 RETURNING via",
        )
        .bind(a.token, q.rule, a.subject, at, iso(nowMs - QUIET_MS));
    case "state":
      return db
        .prepare(
          "INSERT INTO platform_alerts (token, rule, subject, state, sent, via, told) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6) " +
            "ON CONFLICT (token, rule, subject) DO UPDATE SET state = excluded.state, sent = excluded.sent, via = 0, tries = 0, told = excluded.told WHERE platform_alerts.state <> excluded.state RETURNING via",
        )
        .bind(a.token, q.rule, a.subject, q.state, at, a.rule);
    case "set":
      return db
        .prepare(
          "INSERT INTO platform_alerts (token, rule, subject, state, sent, via, told) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6) " +
            "ON CONFLICT (token, rule, subject) DO UPDATE SET state = excluded.state, sent = excluded.sent, via = 0, tries = 0, told = excluded.told " +
            // resendAlerts noted this same problem while its own alert was on the way here: that one tells it
            "WHERE NOT (platform_alerts.state = excluded.state AND substr(COALESCE(platform_alerts.told, ''), 1, 5) = 'found' " +
            "AND platform_alerts.sent = (SELECT since FROM monitors WHERE token = ?1 AND slug = ?3)) RETURNING via",
        )
        .bind(a.token, q.rule, a.subject, q.state, at, a.rule);
    case "close":
      // the open row closed (its `via` kept), or a closed row written where none is left; nothing when it is closed already
      return db
        .prepare(
          "INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?1, ?2, ?3, 'ok', ?4, ?5) " +
            "ON CONFLICT (token, rule, subject) DO UPDATE SET state = 'ok', sent = excluded.sent WHERE platform_alerts.state <> 'ok' RETURNING via",
        )
        .bind(a.token, q.rule, a.subject, at, VIA_FORWARD);
    case "once":
      return db
        .prepare("INSERT INTO platform_alerts (token, rule, subject, state, sent, via) VALUES (?1, ?2, ?3, 'sent', ?4, 0) ON CONFLICT (token, rule, subject) DO NOTHING RETURNING via")
        .bind(a.token, q.rule, a.subject, at);
  }
}

// --------------------------------------------------------------------------------------------- delivery

interface App {
  id: string;
  accountId: string;
  name: string;
  token: string;
}

/** An alert that passed its quiet period, and where it went. */
interface Claimed {
  alert: Alert;
  app: App;
  /** Where the alert it closes went (a recovery), then where this one went. */
  via: number;
  recovery: boolean;
  /** Whether a destination took it; known once the requests are answered. */
  took: boolean;
}

/** An account's alert email being put together during one call; null when the account gets none. */
interface MailBox {
  account: AccountRow;
  items: { item: Item; c: Claimed }[];
}

interface Run {
  env: Env;
  db: D1Like;
  now: Date;
  at: string;
  f: Fetch;
  origin: string;
  out: AlertOutcome;
  mail: Map<string, Promise<MailBox | null>>;
  claimed: Claimed[];
  /**
   * The requests to destinations, started as each alert is claimed and awaited last: a destination may take
   * TIMEOUT_MS (8 s) to answer, and the emails and where the alerts went must not wait for it (on the collector the
   * work after an answer has 30 s).
   */
  sending: Promise<unknown>[];
  /** When the last request to a destination may start (SENDING_MS). */
  until: number;
  /** The shares found used up, by app: said on its destinations once their answers are written. */
  heldBack: Map<string, { app: App; share: AlertShare }>;
}

/** The account's alert email for this call, when the account gets alert emails (rule 13): its address, alerts on, reports not off. */
function mailboxOf(run: Run, accountId: string): Promise<MailBox | null> {
  let m = run.mail.get(accountId);
  if (!m) {
    const read = async (): Promise<AccountRow | null> =>
      run.db
        .prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ? AND email IS NOT NULL AND report_alerts = 1 AND COALESCE(report_every, 'daily') <> 'off'`)
        .bind(accountId)
        .first<AccountRow>();
    // once more when the database refused it: without its settings nothing is mailed, and a problem is told once
    m = read()
      .catch(read)
      .then((a) => (a?.email ? { account: a, items: [] } : null))
      .catch(() => null);
    run.mail.set(accountId, m);
  }
  return m;
}

/**
 * Whether an app's e-mail alerts may list this rule: the app is still the account's (the owner comes from a cache of a
 * minute, paid.ts, and an app can move), its plan covers it (not locked), and the issue rules need `problems`.
 */
async function mailRules(run: Run, owner: Owner, app: App, box: MailBox): Promise<{ box: MailBox; issues: boolean } | null> {
  const [access, own] = await Promise.all([
    projectAccess(run.db, { account_id: owner.accountId, token: app.token, id: app.id }, run.env, run.now),
    run.db.prepare("SELECT 1 AS own FROM projects WHERE token = ?1 AND account_id = ?2").bind(app.token, app.accountId).first<{ own: number }>(),
  ]);
  if (!own || !hasDashboard(access)) return null;
  return { box, issues: hasProblems(access) };
}

/**
 * One app's alerts: claimed past their quiet periods, forwarded, and put in its account's email. The reads come in the
 * order that stops soonest, so that an error with nothing to alert (most of them) costs one or two reads: the owner
 * (cached), the app's destinations, its account's email settings only when there are no destinations to decide
 * whether issue.spike has anywhere to go, issue.spike's counts when it has, and the account's email settings and its
 * plan (2 reads) only when an alert of this call may go by e-mail.
 */
async function forApp(run: Run, token: string, changes: PlatformChange[] | null, given: Alert[]): Promise<void> {
  const { db, env, now } = run;
  const found = changes ? changesOf(token, changes) : { alerts: [], watch: [] };
  if (!given.length && !found.alerts.length && !found.watch.length) return;
  const owner = await ownerOf(db, token, now.getTime(), stripeMode(env), planGatesOpen(env));
  if (!owner?.accountId || !owner.projectId) return;
  const app: App = { id: owner.projectId, accountId: owner.accountId, name: clip(owner.name || "Your app", 80), token };

  // where the problems can go; a recovery is always claimed, so that it closes the alert it answers
  const rows = owner.destinations > 0 && entitled(owner.plan, "forwarding") ? (await integrationRows(db, app.id)).filter((r) => r.enabled && isAlertKind(r.kind)) : [];
  const first = [...given, ...found.alerts];
  const box = found.watch.length && !rows.length ? await mailboxOf(run, app.accountId) : null;
  const spikes = found.watch.length && (rows.length || box) ? await spikesOf(db, token, found.watch, now) : [];
  const all = [...first, ...spikes];
  const mailBox = all.some((a) => EMAIL_RULES.has(a.rule)) ? (box ?? (await mailboxOf(run, app.accountId))) : null;
  const mailable = mailBox ? await mailRules(run, owner, app, mailBox) : null;
  const canMail = (a: Alert): boolean => !!mailable && EMAIL_RULES.has(a.rule) && (a.view !== ALERT_VIEWS.issue || mailable.issues);
  const todo = all.filter((a) => RECOVERY_RULES.has(a.rule) || rows.length > 0 || canMail(a));
  if (!todo.length) return;

  const res = await db.batch(todo.map((a) => claimStmt(db, a, run.at, now.getTime())));
  // where this call's own alerts went, for a recovery in the same call (a job that failed and recovered in one request)
  const told = new Map<string, number>();
  const each = new Map<AlertRule, number>();
  const folded = new Map<AlertRule, { n: number; alert: Alert }>();
  const jobs = rows.length ? [...new Set(todo.filter((a) => a.view === ALERT_VIEWS.job && a.rule.startsWith("job.")).map((a) => a.subject))] : [];
  const fresh = new Set(
    jobs.length
      ? await db
          .prepare("SELECT slug FROM monitors WHERE token = ?1 AND created > ?2 AND slug IN (SELECT value FROM json_each(?3))")
          .bind(token, iso(now.getTime() - DAY_MS), JSON.stringify(jobs))
          .all<{ slug: string }>()
          .then((x) => (x.results ?? []).map((m) => m.slug))
          .catch(() => [])
      : [],
  );
  // two messages about one subject arrive in their order: the second waits for the first's answer, and a job's or a
  // check's is not sent when no destination took that one (a recovery of what nobody was told of; resendAlerts tells
  // what still lasts)
  const before = new Map<string, Promise<boolean>>();
  const send = inTurn(SENDING_MAX, run.until);
  // a message to every destination; the requests start now and are awaited after the emails (Run.sending)
  const forward = async (a: Alert, record: AlertRecord, unique: string, c?: Claimed): Promise<void> => {
    const share = shareOf(a, fresh);
    const got = await claimAlertSend(db, app.id, share, a.subject, unique, now).catch(() => "quiet" as const);
    if (got === "full") run.heldBack.set(`${app.id}\t${share}`, { app, share });
    if (got !== "ok" && got !== "last") return;
    const until = iso(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS + HOUR_MS).slice(11, 16);
    const r = got === "last" ? { ...record, detail: `${record.detail} It keeps going back and forth: no more messages about it until ${until} UTC. The dashboard shows how it is now.` } : record;
    if (c && !c.recovery) c.via |= VIA_FORWARD;
    const key = `${a.view}\t${a.subject}`;
    const go = (): Promise<boolean> =>
      Promise.allSettled(rows.map((x) => send(() => deliverAlert(env, db, app.id, { kind: x.kind as AlertKind, config: x.config }, r, now, run.f)))).then((sent) => {
        const n = sent.filter((x) => x.status === "fulfilled" && x.value === null).length;
        run.out.forwarded += n;
        if (c && n) c.took = true;
        return n > 0;
      });
    const sending = before.has(key) ? before.get(key)!.then((arrived) => (arrived || a.view === ALERT_VIEWS.issue) && go()) : go();
    before.set(key, sending);
    run.sending.push(sending);
  };
  for (let i = 0; i < todo.length; i++) {
    const row = rowsOf(res[i])[0];
    if (!row) continue;
    const alert = todo[i]!;
    const recovery = RECOVERY_RULES.has(alert.rule);
    const key = `${quietOf(alert).rule}\t${alert.subject}`;
    const c: Claimed = { alert, app, via: recovery ? (Number(row.via) || 0) | (told.get(key) ?? 0) : 0, recovery, took: false };
    run.out.alerts++;
    run.claimed.push(c);
    const record: AlertRecord = { rule: alert.rule, title: alert.title, detail: alert.detail, app: app.name, app_id: app.id, link: alertLink(run.origin, app.id, alert), time: run.at };
    // forwarding: a problem to every Slack and webhook destination; a recovery only where its alert went
    if (rows.length && (!recovery || c.via & VIA_FORWARD)) {
      const n = (each.get(alert.rule) ?? 0) + 1;
      each.set(alert.rule, n);
      if (alert.view === ALERT_VIEWS.issue && n > FOLD_AFTER) folded.set(alert.rule, { n: n - FOLD_AFTER, alert });
      else await forward(alert, record, `${alert.rule}\t${run.at}\t${i}`, c);
    }
    if (!recovery) told.set(key, c.via);
    if (!recovery && canMail(alert) && mailable) {
      mailable.box.items.push({
        c,
        item: { p: 0, rule: `platform:${alert.rule}`, appId: app.id, app: app.name, title: alert.title, detail: alert.detail, pages: [], prompt: null, link: { label: "Open the dashboard", href: record.link }, section: "problems", ...(BARE[alert.rule] ? { bare: BARE[alert.rule]! } : {}) },
      });
    }
  }
  for (const [rule, { n, alert }] of folded) {
    const title = `${fmt(n)} more ${rule === "issue.new" ? `new ${n === 1 ? "error" : "errors"}` : rule === "issue.regressed" ? `${n === 1 ? "error" : "errors"} came back` : `${n === 1 ? "error" : "errors"} jumped`}`;
    const all: Alert = { ...alert, subject: "", title, detail: "The dashboard lists them." };
    await forward(all, { rule, title, detail: all.detail, app: app.name, app_id: app.id, link: alertLink(run.origin, app.id, all), time: run.at }, `${rule}\t${run.at}\tmore`);
  }
}

/**
 * The link to the app's dashboard at an alert's view, and at its issue or monitor where that view opens one:
 * `#pf-issues/<id>`, `#monitors/<slug>`, `#perf`. Pure.
 */
export function alertLink(origin: string, appId: string, a: Pick<Alert, "view" | "subject">): string {
  const item = VIEWS_WITH_ITEMS.has(a.view) && typeof a.subject === "string" && a.subject ? `/${encodeURIComponent(a.subject)}` : "";
  return `${origin}/account/apps/${encodeURIComponent(appId)}#${a.view}${item}`;
}

/**
 * Each account's alert email of this call: at most MAIL_ITEMS_MAX items, the first of each (app, rule) before the
 * rest, so that every (app, rule) claimed for the day in report_alerts (given back when the email does not go out) is
 * in the email that claimed it; then sent through the report pipeline within the account's daily cap.
 */
async function sendMail(run: Run): Promise<void> {
  const { db, env, now } = run;
  for (const pending of run.mail.values()) {
    const box = await pending;
    if (!box?.items.length) continue;
    try {
      const keyOf = (x: { item: Item }): string => `${x.item.appId}\t${x.item.rule}`;
      const firsts: typeof box.items = [];
      const rest: typeof box.items = [];
      const seen = new Set<string>();
      for (const x of box.items) {
        if (seen.has(keyOf(x))) rest.push(x);
        else {
          seen.add(keyOf(x));
          firsts.push(x);
        }
      }
      const listed = [...firsts, ...rest].slice(0, MAIL_ITEMS_MAX);
      const asked = [...new Set(listed.map(keyOf))].map((k) => k.split("\t") as [string, string]);
      const res = await db.batch(
        asked.map(([appId, rule]) =>
          db
            .prepare("INSERT INTO report_alerts (project_id, rule, sent) VALUES (?1, ?2, ?3) ON CONFLICT (project_id, rule) DO UPDATE SET sent = excluded.sent WHERE report_alerts.sent <= ?4 RETURNING rule")
            .bind(appId, rule, run.at, iso(now.getTime() - EMAIL_QUIET_MS)),
        ),
      );
      const ok = new Set(asked.filter((_, i) => rowsOf(res[i]).length > 0).map(([a, r]) => `${a}\t${r}`));
      const items = listed.filter((x) => ok.has(keyOf(x)));
      if (!items.length) continue;
      // rule 13: never without its one-click unsubscribe (a collector without INTEGRATIONS_KEY signs no links)
      const report = await alertReport(env, box.account, items.map((x) => x.item), now);
      const sent = report?.links.unsubscribe ? await sendReport(env, report, renderReport(report), now) : false;
      if (sent) {
        run.out.emailed++;
        for (const x of items) x.c.via |= VIA_EMAIL;
      } else {
        // not sent (the day's cap, the binding): the rules are free again for the next alert
        await db.batch([...ok].map((k) => db.prepare("DELETE FROM report_alerts WHERE project_id = ? AND rule = ? AND sent = ?").bind(...k.split("\t"), run.at)));
      }
    } catch {
      /* this account's email only */
    }
  }
}

/**
 * Where this call's alerts about a job or an uptime check in trouble went, so that a recovery goes there too and what
 * reached nobody is sent again: one entry per row of platform_alerts, which several alerts of a call can share (a job
 * that timed out and missed its run). What a recovery of the same call answered no longer counts. `took`: whether a
 * destination has answered that it took one of them.
 */
function openRows(run: Run): { c: Claimed; via: number; took: boolean }[] {
  const by = new Map<string, { c: Claimed; via: number; took: boolean }>();
  for (const c of run.claimed) {
    const q = quietOf(c.alert);
    const key = `${c.app.token}\t${q.rule}\t${c.alert.subject}`;
    if (c.recovery) by.delete(key);
    if (c.recovery || (q.how !== "state" && q.how !== "set")) continue;
    const had = by.get(key);
    by.set(key, { c, via: (had?.via ?? 0) | c.via, took: !!had?.took || c.took });
  }
  return [...by.values()];
}

/** Writes it to their rows. */
async function saveVia(run: Run, open: { c: Claimed; via: number }[]): Promise<void> {
  if (!open.length) return;
  await run.db.batch(
    open.map(({ c, via }) => run.db.prepare("UPDATE platform_alerts SET via = ?5 WHERE token = ?1 AND rule = ?2 AND subject = ?3 AND sent = ?4").bind(c.app.token, quietOf(c.alert).rule, c.alert.subject, c.alert.again?.sent ?? run.at, via)),
  );
}

/**
 * Starts what it is given in order, at most `max` at a time, and nothing after `until` (a time of the real clock): what
 * the collector would be stopped in the middle of counts as not sent, so that it is sent again.
 */
function inTurn(max: number, until: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let busy = 0;
  const waiting: (() => void)[] = [];
  return async (fn) => {
    if (busy >= max) await new Promise<void>((go) => waiting.push(go));
    else busy++;
    try {
      if (Date.now() > until) throw new Error("too late to send");
      return await fn();
    } finally {
      // the place goes to the next in line, or is free
      const next = waiting.shift();
      if (next) next();
      else busy--;
    }
  };
}

/** Runs `fn` over `xs`, PARALLEL at a time; a failure loses that one item. */
async function inGroups<T>(xs: T[], fn: (x: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < xs.length; i += PARALLEL) await Promise.allSettled(xs.slice(i, i + PARALLEL).map((x) => fn(x).catch(() => undefined)));
}

/**
 * One call: each app's alerts claimed (their requests to destinations started), then the emails, then where the open
 * alerts went, and last the destinations' answers, so that a slow destination delays nothing else. Never throws.
 */
async function deliverAll(env: Env, now: Date, f: Fetch, apps: { token: string; changes: PlatformChange[] | null; alerts: Alert[] }[]): Promise<AlertOutcome> {
  const out: AlertOutcome = { alerts: 0, forwarded: 0, emailed: 0 };
  const db = env.DB;
  if (!db || !apps.length) return out;
  const run: Run = { env, db, now, at: now.toISOString(), f, origin: originOf(env), out, mail: new Map(), claimed: [], sending: [], heldBack: new Map(), until: Date.now() + SENDING_MS };
  try {
    // once more when the database refused a read: nothing is claimed before the last of them, and a change is told once
    await inGroups(apps, (x) => forApp(run, x.token, x.changes, x.alerts).catch(() => forApp(run, x.token, x.changes, x.alerts)));
    // before the emails, which can take their time: a row that says "nobody" is sent again by the next minute's run
    await saveVia(run, openRows(run).filter((o) => o.via)).catch(() => undefined);
    await sendMail(run).catch(() => undefined);
    await saveVia(run, openRows(run).filter((o) => o.via & VIA_EMAIL)).catch(() => undefined);
  } catch {
    /* nothing more this call */
  }
  await Promise.allSettled(run.sending);
  // the destinations have answered: an alert none of them took did not go there, and resendAlerts sends it again
  const lost = openRows(run).filter((o) => o.via & VIA_FORWARD && !o.took);
  await saveVia(run, lost.map((o) => ({ ...o, via: o.via & ~VIA_FORWARD }))).catch(() => undefined);
  for (const { app, share } of run.heldBack.values()) await noteHeldBack(db, app.id, share, now);
  return out;
}

/** The changes of one call by app, in order. */
function byApp(changes: PlatformChange[]): { token: string; changes: PlatformChange[]; alerts: Alert[] }[] {
  const by = new Map<string, PlatformChange[]>();
  for (const ch of Array.isArray(changes) ? changes : []) {
    const token = ch?.kind === "issue" ? ch.token : ch?.kind === "monitor" ? ch.change?.token : undefined;
    if (typeof token !== "string" || !token) continue;
    const g = by.get(token);
    if (g) g.push(ch);
    else by.set(token, [ch]);
  }
  return [...by].map(([token, list]) => ({ token, changes: list, alerts: [] }));
}

// --------------------------------------------------------------------------------------------- entry points

/**
 * The alerts of what one ingest request's stores saw (src/collector.ts platformOptions `onChanges`; runs in waitUntil
 * after the answer). Never throws.
 */
export async function platformAlerts(env: Env, changes: PlatformChange[], now: Date, f: Fetch = globalFetch): Promise<AlertOutcome> {
  try {
    return await deliverAll(env, now, f, byApp(changes));
  } catch {
    return { alerts: 0, forwarded: 0, emailed: 0 };
  }
}

/** The alerts of what the minute cron's sweep saw (src/index.ts, through lifecycle.ts platformMinute). Never throws. */
export async function monitorAlerts(env: Env, changes: MonitorChange[], now: Date, f: Fetch = globalFetch): Promise<AlertOutcome> {
  return platformAlerts(env, (Array.isArray(changes) ? changes : []).map((change) => ({ kind: "monitor", change })), now, f);
}

/**
 * The minute cron's second try, after the minute's own run (src/index.ts): the problems of jobs and uptime checks that
 * nobody was told of, while they last, RESEND_AFTER_MIN after they began; at most RESEND_MAX, RESEND_PER_APP of one
 * app. monitors.ts stores a state before its alert is sent and hands each change over once, so without this one failed
 * request, or a database that refused a read, would leave an outage untold. A problem without a row in its state
 * (its alert never got as far as claiming one) gets one first. Each try is claimed in the statement that finds it, so
 * two runs cannot both send it, and an app with nowhere to send stops after its tries too. Never throws.
 */
export async function resendAlerts(env: Env, now: Date, f: Fetch = globalFetch): Promise<AlertOutcome> {
  const none: AlertOutcome = { alerts: 0, forwarded: 0, emailed: 0 };
  const db = env.DB;
  if (!db) return none;
  try {
    const before = (min: number): string => iso(now.getTime() - min * MIN_MS);
    const [first, second, last] = RESEND_AFTER_MIN;
    const ruleOf = "CASE m.kind WHEN 'uptime' THEN 'uptime' ELSE 'job' END";
    const res = await db.batch([
      db
        .prepare(
          // `told` says that it was found here, and "job.timed-out" when the job's last word is that it began
          `INSERT INTO platform_alerts (token, rule, subject, state, sent, via, told) SELECT m.token, ${ruleOf}, m.slug, m.state, m.since, 0, ` +
            "CASE WHEN m.kind = 'cron' AND m.state = 'failing' AND m.last_status = 'in_progress' THEN 'found:job.timed-out' ELSE 'found' END " +
            // an app no account has gets no alerts, and anyone can make one
            "FROM monitors m JOIN projects p ON p.token = m.token AND p.account_id IS NOT NULL WHERE m.state IN ('failing', 'missed', 'down') AND m.since > ?1 AND m.since <= ?2 " +
            `AND NOT EXISTS (SELECT 1 FROM platform_alerts a WHERE a.token = m.token AND a.rule = ${ruleOf} AND a.subject = m.slug AND a.state = m.state) LIMIT ?3 ` +
            "ON CONFLICT (token, rule, subject) DO UPDATE SET state = excluded.state, sent = excluded.sent, via = 0, tries = 0, told = excluded.told",
        )
        .bind(before(2 * last), before(first), RESEND_NOTED),
      db
        .prepare(
          "UPDATE platform_alerts SET tries = tries + 1 WHERE (token, rule, subject) IN (SELECT token, rule, subject FROM (" +
            "SELECT a.token AS token, a.rule AS rule, a.subject AS subject, a.sent AS sent, a.tries AS tries, ROW_NUMBER() OVER (PARTITION BY a.token ORDER BY a.sent, a.subject) AS n " +
            "FROM platform_alerts a CROSS JOIN monitors m ON m.token = a.token AND m.slug = a.subject AND m.state = a.state JOIN projects p ON p.token = a.token AND p.account_id IS NOT NULL " +
            // the two terms of the index platform_alerts_unsent
            "WHERE a.via = 0 AND a.state NOT IN ('sent', 'ok') AND a.sent > ?1 AND a.sent <= CASE a.tries WHEN 0 THEN ?2 WHEN 1 THEN ?3 WHEN 2 THEN ?4 ELSE '' END" +
            ") WHERE n <= ?6 ORDER BY tries, n, sent LIMIT ?5) RETURNING token, rule, subject, state, sent, told",
        )
        .bind(before(2 * last), before(first), before(second), before(last), RESEND_MAX, RESEND_PER_APP),
    ]);
    const by = new Map<string, { token: string; changes: null; alerts: Alert[] }>();
    for (const r of rowsOf(res[1]) as { token: string; rule: string; subject: string; state: string; sent: string; told: string | null }[]) {
      const up = r.rule === "uptime";
      const change = up ? "down" : r.state === "missed" ? "missed" : r.told?.endsWith("job.timed-out") ? "timed-out" : "failed";
      const alert: Alert = {
        rule: MONITOR_RULE[change],
        token: r.token,
        subject: r.subject,
        title: clip(`${MONITOR_TITLE[change]}: ${r.subject}`, TITLE_MAX),
        detail: `${up ? "Down" : change === "missed" ? "Without its check-in" : "Failing"} since ${r.sent.slice(0, 16).replace("T", " ")} UTC. No earlier message about it arrived.`,
        view: up ? ALERT_VIEWS.uptime : ALERT_VIEWS.job,
        again: { sent: r.sent },
      };
      const g = by.get(r.token);
      if (g) g.alerts.push(alert);
      else by.set(r.token, { token: r.token, changes: null, alerts: [alert] });
    }
    return await deliverAll(env, now, f, [...by.values()]);
  } catch {
    return none;
  }
}

/**
 * The daily run (src/index.ts): perf.regression for at most PERF_APPS apps in an account with a Slack or webhook
 * destination on and at least two releases seen in REGRESSION_DAYS (the rule goes to forwarding only), then the
 * retention of platform_alerts. Never throws.
 */
export async function dailyAlerts(env: Env, now: Date, f: Fetch = globalFetch): Promise<AlertOutcome> {
  const db = env.DB;
  const none: AlertOutcome = { alerts: 0, forwarded: 0, emailed: 0 };
  if (!db) return none;
  let out = none;
  try {
    const { results } = await db
      .prepare(
        "SELECT r.token AS token, MAX(r.last_seen) AS seen FROM perf_releases r JOIN projects p ON p.token = r.token " +
          "WHERE r.last_seen >= ?1 AND p.account_id IS NOT NULL AND p.id IS NOT NULL " +
          "AND EXISTS (SELECT 1 FROM integrations i WHERE i.project_id = p.id AND i.enabled = 1 AND i.kind IN ('slack', 'webhook')) " +
          "GROUP BY r.token HAVING COUNT(*) >= 2 ORDER BY seen DESC LIMIT ?2",
      )
      .bind(iso(now.getTime() - REGRESSION_DAYS * DAY_MS), PERF_APPS)
      .all<{ token: string }>();
    const apps: { token: string; changes: null; alerts: Alert[] }[] = [];
    await inGroups(results ?? [], async (r) => {
      const alerts = perfAlerts(String(r.token), await regressions(db, String(r.token), { now }));
      if (alerts.length) apps.push({ token: String(r.token), changes: null, alerts });
    });
    out = await deliverAll(env, now, f, apps);
  } catch {
    /* the retention still runs */
  }
  await alertRetention(db, now).catch(() => undefined);
  return out;
}
