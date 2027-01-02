// The platform's stores (docs/platform/PROTOCOL.md section 3): one per kind of record, each writing what it keeps of
// a cleaned batch (model.ts PBatch) to D1. ingest.ts runs every store that wants a batch, together; a Sentry SDK's
// envelopes (collector.ts sentryIngest) and an OpenTelemetry exporter's requests reach the same list.
//
// Invariants:
// - A store is given only what model.ts's cleaners kept, with the app's canonical key; it never reads the request.
// - Each store's own limits hold (per call, per app and day, per hour): what one leaves out comes back as `dropped`,
//   counted by kind, so the answer says what was kept.
// - What happened that someone may want to know about (a new issue, a regression, a failed or missed job) comes back
//   as `changes`, for the alert engine (alerts.ts); a store never sends anything itself.
// - A store that throws fails alone: ingest.ts runs the others, counts the failure and answers the records of the store's
//   `kind` as dropped.

import type { Store, StoreContext } from "./ingest.js";
import { aggregate, sha256Hex } from "../dashboard.js";
import { fingerprintOf, recordErrors, type IssueChange } from "./issues.js";
import { recordLogs } from "./logs.js";
import { recordMetrics } from "./metrics.js";
import { alsoProblems, type PBatch } from "./model.js";
import { storeCheckIns, type MonitorChange } from "./monitors.js";
import { recordTimings, recordVitals } from "./perf.js";
import { recordRelease, recordSessions } from "./releases.js";
import { recordSpans } from "./traces.js";

/** Something a store saw that may be worth an alert. */
export type PlatformChange =
  | { kind: "issue"; token: string; release: string | null; environment: string | null; change: IssueChange }
  | { kind: "monitor"; change: MonitorChange };

/** What a store did with a batch: records its own limits left out, by kind, and what changed. */
export interface StoreResult {
  dropped?: Record<string, number>;
  changes?: PlatformChange[];
}

/** Grouped errors: issues, with counts, samples and the regression rule (issues.ts, migration 0053). */
export const issuesStore: Store = {
  name: "issues",
  kind: "errors",
  wants: (b) => b.errors.length > 0,
  async write(ctx: StoreContext, b: PBatch): Promise<StoreResult> {
    // once more when the database refused it: recordErrors is one batch, so one that failed left nothing behind
    const write = (): Promise<IssueChange[]> => recordErrors(ctx.db, ctx.token, b, ctx.now);
    const changes = await write().catch(write);
    return { changes: changes.map((change) => ({ kind: "issue", token: ctx.token, release: b.release, environment: b.environment, change })) };
  },
};

/**
 * The same errors where the app's owner looks first: the overview's status, Problems, the alerts and the emailed report
 * (dashboard.ts aggregate, migration 0026). Without it an app with no web page reads "Healthy" while it crashes. Not
 * for a page's own (the runtime reports those itself) nor a Sentry SDK's (collector.ts sentryIngest counts them).
 */
export const problemsStore: Store = {
  name: "problems",
  wants: alsoProblems,
  async write(ctx, b): Promise<StoreResult> {
    const events = b.errors.map((e, seq) => {
      const { title, culprit } = fingerprintOf(e);
      return { t: "error", seq, type: title, place: culprit, message: e.message, level: e.level, handled: e.handled, stack: e.frames, platform: b.platform, sdk: b.sdk, release: b.release, environment: b.environment };
    });
    // the same body sent again, after an answer that was lost, is counted once
    const sid = await sha256Hex(JSON.stringify([b.source, b.errors]));
    await aggregate(ctx.db, ctx.token, { sid, runtime: b.source, model: null, events, errors: true }, ctx.now);
    return {};
  },
};

/** Traces: spans by trace, with the keep rule and the hourly budget (traces.ts, migration 0054). */
export const tracesStore: Store = {
  name: "traces",
  kind: "spans",
  wants: (b) => b.spans.length > 0,
  async write(ctx, b): Promise<StoreResult> {
    const r = await recordSpans(ctx.db, ctx.token, b, ctx.now);
    return r.dropped ? { dropped: { spans: r.dropped } } : {};
  },
};

/** Page speed and request timings: histograms with causes (perf.ts, migration 0058). */
export const perfStore: Store = {
  name: "perf",
  kind: "vitals",
  wants: (b) => b.vitals.length > 0 || b.spans.length > 0,
  async write(ctx, b): Promise<StoreResult> {
    const [v, t] = await Promise.all([
      b.vitals.length ? recordVitals(ctx.db, ctx.token, b, ctx.now) : null,
      b.spans.length ? recordTimings(ctx.db, ctx.token, b, ctx.now) : null,
    ]);
    // a span recordTimings does not count (no route) is still kept by the trace store: only vitals are counted here
    return v?.dropped ? { dropped: { vitals: v.dropped } } : {};
  },
};

/** Log lines, with the daily quota (logs.ts, migration 0055). */
export const logsStore: Store = {
  name: "logs",
  kind: "logs",
  wants: (b) => b.logs.length > 0,
  async write(ctx, b): Promise<StoreResult> {
    const r = await recordLogs(ctx.db, ctx.token, b, ctx.now);
    return r.dropped ? { dropped: { logs: r.dropped } } : {};
  },
};

/** Metrics, with the series cap (metrics.ts, migration 0055). */
export const metricsStore: Store = {
  name: "metrics",
  kind: "metrics",
  wants: (b) => b.metrics.length > 0,
  async write(ctx, b): Promise<StoreResult> {
    const r = await recordMetrics(ctx.db, ctx.token, b, ctx.now);
    return r.dropped ? { dropped: { metrics: r.dropped } } : {};
  },
};

/** Job check-ins (monitors.ts, migration 0056); uptime checks run from the minute cron, not from ingest. */
export const monitorsStore: Store = {
  name: "monitors",
  kind: "checkins",
  wants: (b) => b.checkins.length > 0,
  async write(ctx, b): Promise<StoreResult> {
    const r = await storeCheckIns(ctx.db, ctx.token, b, ctx.now);
    return { changes: r.changes.map((change) => ({ kind: "monitor", change })), ...(r.dropped ? { dropped: { checkins: r.dropped } } : {}) };
  },
};

/** Releases and how their sessions ended (releases.ts, migration 0056). */
export const releasesStore: Store = {
  name: "releases",
  kind: "sessions",
  wants: (b) => b.sessions.length > 0 || b.release !== null,
  async write(ctx, b): Promise<StoreResult> {
    if (b.sessions.length) await recordSessions(ctx.db, ctx.token, b, ctx.now);
    else if (b.release) await recordRelease(ctx.db, ctx.token, b.release, ctx.now, { environment: b.environment });
    return {};
  },
};

/** Every store, in the order they are started (they run together). */
export const PLATFORM_STORES: Store[] = [issuesStore, problemsStore, tracesStore, perfStore, logsStore, metricsStore, monitorsStore, releasesStore];
