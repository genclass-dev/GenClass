// The records this SDK sends, as `genclass-ingest/1` defines them (docs/platform/PROTOCOL.md section 2). The
// collector cleans every record again (telemetry-worker/src/platform/model.ts); the SDK cuts and drops what it can
// before sending, so less leaves the app in the first place.

import type { Frame } from "./stack.js";
import type { SpanRecord } from "./trace.js";

export const INGEST_SCHEMA = "genclass-ingest/1";

export type Level = "fatal" | "error" | "warning" | "info" | "debug" | "trace";
export const LEVELS: readonly Level[] = ["fatal", "error", "warning", "info", "debug", "trace"];

export interface ErrorRecord {
  type: string;
  message: string;
  level: Level;
  /** false: the app did not catch it. Left out for a measured check, which is not an exception. */
  handled?: boolean;
  frames: Frame[];
  ts: number;
  route?: string;
  traceId?: string;
  spanId?: string;
  /** The first error of its kind in this request. */
  first?: true;
  fingerprint?: string[];
}

export interface LogRecord {
  ts: number;
  level: Level;
  body: string;
  attrs?: Record<string, string | number | boolean>;
  traceId?: string;
  spanId?: string;
}

export type MetricType = "counter" | "gauge" | "distribution";

export interface MetricRecord {
  name: string;
  type: MetricType;
  value: number;
  unit?: string;
  tags?: Record<string, string>;
  ts: number;
}

export type CheckInStatus = "in_progress" | "ok" | "error";

/** When a scheduled job is expected: sent with its check-ins, it creates or changes the job's monitor. */
export interface MonitorConfig {
  schedule?: { type: "crontab"; value: string } | { type: "interval"; value: number; unit: "minute" | "hour" | "day" | "week" | "month" };
  /** Minutes a start may be late before the job counts as missed. */
  marginMin?: number;
  /** Minutes a run may take before it counts as failed. */
  maxRuntimeMin?: number;
  /** An IANA time zone for a crontab schedule, such as "Europe/Paris". */
  timezone?: string;
}

export interface CheckInRecord {
  slug: string;
  status: CheckInStatus;
  id?: string;
  ms?: number;
  ts: number;
  config?: MonitorConfig;
}

export type SessionStatus = "ok" | "errored" | "crashed" | "abnormal";

export interface SessionRecord {
  status: SessionStatus;
  count: number;
  ts: number;
}

/** The records of one request. */
export interface Batch {
  errors: ErrorRecord[];
  spans: SpanRecord[];
  logs: LogRecord[];
  metrics: MetricRecord[];
  checkins: CheckInRecord[];
  sessions: SessionRecord[];
}

/** The fields every request starts with. */
export interface Head {
  schema: typeof INGEST_SCHEMA;
  source: "node";
  sdk: string;
  service: string | null;
  release: string | null;
  environment: string | null;
  platform: "node";
}

/** Records of each kind one request may carry (PROTOCOL.md section 1). */
export const LIMITS = { errors: 20, spans: 500, logs: 500, metrics: 500, checkins: 20, sessions: 50 } as const;

/** The body of one request. The key goes in the `authorization` header, never in a body. */
export const body = (head: Head, batch: Batch): string => {
  const b: Record<string, unknown> = { ...head };
  for (const k of ["errors", "spans", "logs", "metrics", "checkins", "sessions"] as const) if (batch[k].length) b[k] = batch[k];
  return JSON.stringify(b);
};

export const emptyBatch = (): Batch => ({ errors: [], spans: [], logs: [], metrics: [], checkins: [], sessions: [] });

export const batchSize = (b: Batch): number => b.errors.length + b.spans.length + b.logs.length + b.metrics.length + b.checkins.length + b.sessions.length;
