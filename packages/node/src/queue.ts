// The records waiting to be sent.
//
// Invariants:
// - Memory is bounded: each kind holds at most HOLD records (metrics at most HOLD.metrics series and points); what
//   comes past that is dropped and counted.
// - Counters with the same name, unit and tags are summed until they are taken; a gauge keeps its last value; each
//   distribution value is its own point. Sessions are counts by status.
// - `take` hands out at most LIMITS of each kind, oldest first, and removes them.

import { LIMITS, emptyBatch, type Batch, type CheckInRecord, type ErrorRecord, type LogRecord, type MetricRecord, type MetricType, type SessionStatus } from "./records.js";
import type { SpanRecord } from "./trace.js";

/** Records of each kind held between two sends. */
export const HOLD = { errors: 100, spans: 2000, logs: 2000, metrics: 2000, checkins: 100 } as const;

const SESSION_STATUSES: readonly SessionStatus[] = ["ok", "errored", "crashed", "abnormal"];

export class Queue {
  errors: ErrorRecord[] = [];
  spans: SpanRecord[] = [];
  logs: LogRecord[] = [];
  checkins: CheckInRecord[] = [];
  /** Counters and gauges by series, in the order they first came. */
  private series = new Map<string, MetricRecord>();
  private points: MetricRecord[] = [];
  private sessions: Record<SessionStatus, number> = { ok: 0, errored: 0, crashed: 0, abnormal: 0 };
  /** Records dropped because a kind was full, since the queue was made. */
  dropped = 0;

  add(kind: "errors", r: ErrorRecord): boolean;
  add(kind: "spans", r: SpanRecord): boolean;
  add(kind: "logs", r: LogRecord): boolean;
  add(kind: "checkins", r: CheckInRecord): boolean;
  add(kind: "errors" | "spans" | "logs" | "checkins", r: ErrorRecord | SpanRecord | LogRecord | CheckInRecord): boolean {
    const list = this[kind] as unknown[];
    if (list.length >= HOLD[kind]) {
      this.dropped++;
      return false;
    }
    list.push(r);
    return true;
  }

  /** One metric value: a counter is added to its series, a gauge replaces its series' value, a distribution is a point. */
  metric(type: MetricType, name: string, value: number, unit: string | undefined, tags: Record<string, string> | undefined, ts: number): boolean {
    if (type === "distribution") {
      if (this.points.length + this.series.size >= HOLD.metrics) {
        this.dropped++;
        return false;
      }
      this.points.push({ name, type, value, ...(unit ? { unit } : {}), ...(tags ? { tags } : {}), ts });
      return true;
    }
    const key = seriesKey(type, name, unit, tags);
    const had = this.series.get(key);
    if (had) {
      had.value = type === "counter" ? had.value + value : value;
      had.ts = ts;
      return true;
    }
    if (this.points.length + this.series.size >= HOLD.metrics) {
      this.dropped++;
      return false;
    }
    this.series.set(key, { name, type, value, ...(unit ? { unit } : {}), ...(tags ? { tags } : {}), ts });
    return true;
  }

  session(status: SessionStatus, n = 1): void {
    this.sessions[status] += n;
  }

  /** Records held, a series of metrics counting as one. */
  size(): number {
    return this.errors.length + this.spans.length + this.logs.length + this.checkins.length + this.series.size + this.points.length + SESSION_STATUSES.filter((s) => this.sessions[s] > 0).length;
  }

  /** Whether some kind holds at least a request's worth. */
  full(): boolean {
    return this.errors.length >= LIMITS.errors || this.spans.length >= LIMITS.spans || this.logs.length >= LIMITS.logs || this.checkins.length >= LIMITS.checkins || this.series.size + this.points.length >= LIMITS.metrics;
  }

  /** Whether errors, check-ins or crashed sessions are held: what is worth a wait at exit. */
  urgent(): boolean {
    return this.errors.length > 0 || this.checkins.length > 0 || this.sessions.crashed > 0;
  }

  /** At most LIMITS of each kind, removed from the queue; null when nothing is held. */
  take(ts: number): Batch | null {
    if (this.size() === 0) return null;
    const b = emptyBatch();
    b.errors = this.errors.splice(0, LIMITS.errors);
    b.spans = this.spans.splice(0, LIMITS.spans);
    b.logs = this.logs.splice(0, LIMITS.logs);
    b.checkins = this.checkins.splice(0, LIMITS.checkins);
    for (const [key, m] of this.series) {
      if (b.metrics.length >= LIMITS.metrics) break;
      b.metrics.push(m);
      this.series.delete(key);
    }
    if (b.metrics.length < LIMITS.metrics) b.metrics.push(...this.points.splice(0, LIMITS.metrics - b.metrics.length));
    for (const s of SESSION_STATUSES) {
      if (this.sessions[s] > 0) {
        b.sessions.push({ status: s, count: this.sessions[s], ts });
        this.sessions[s] = 0;
      }
    }
    return b;
  }

  /** Puts records back at the front, as they were before `take` (a batch too large to send in one request). */
  putBack(b: Batch): void {
    this.errors.unshift(...b.errors);
    this.spans.unshift(...b.spans);
    this.logs.unshift(...b.logs);
    this.checkins.unshift(...b.checkins);
    for (const m of b.metrics) {
      if (m.type === "distribution") this.points.unshift(m);
      else {
        const key = seriesKey(m.type, m.name, m.unit, m.tags);
        const had = this.series.get(key);
        if (had) had.value = m.type === "counter" ? had.value + m.value : had.value;
        else this.series.set(key, m);
      }
    }
    for (const s of b.sessions) this.sessions[s.status] += s.count;
  }

  clear(): void {
    this.errors = [];
    this.spans = [];
    this.logs = [];
    this.checkins = [];
    this.series.clear();
    this.points = [];
    this.sessions = { ok: 0, errored: 0, crashed: 0, abnormal: 0 };
  }
}

function seriesKey(type: MetricType, name: string, unit: string | undefined, tags: Record<string, string> | undefined): string {
  const t = tags
    ? Object.keys(tags)
        .sort()
        .map((k) => `${k}=${tags[k]}`)
        .join("\u0001")
    : "";
  return `${type}\u0000${name}\u0000${unit ?? ""}\u0000${t}`;
}
