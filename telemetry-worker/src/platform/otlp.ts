// OpenTelemetry ingest (owner request, 2026-12-05): what an OpenTelemetry SDK or Collector exports over OTLP/HTTP, in
// JSON or in protobuf, read into the record model (src/platform/model.ts). The route (POST /v1/traces, /v1/logs,
// /v1/metrics, also under /api/v1/otlp) decodes the body with decodeOtlp, maps it with otlpToBatches, stores the
// batches and answers with otlpResponse. The OTLP references are in the header of each part below.
//
// Mapping
// - A resource is a batch (source "otlp"): service from service.name, release from service.version, environment from
//   deployment.environment.name or deployment.environment, platform from telemetry.sdk.language, sdk from
//   telemetry.sdk.name and telemetry.sdk.version.
// - A span keeps its ids, parent, first link, name, kind (SPAN_KIND_*), start and duration from the nanosecond
//   times (exact, through BigInt), status (STATUS_CODE_ERROR is "error"), an op from its attributes (http, db, queue,
//   rpc) and the attributes model.ts maps (OTEL_ATTRS).
// - A span event named "exception", and a log record with exception.* attributes, is also an error: type, message,
//   frames from exception.stacktrace (parseExceptionStack), handled unless exception.escaped is true, the trace and
//   span ids and the route.
// - A log record keeps its time (the observed time when it has none), its level (the severity number, else the
//   severity text), its body (a string as it is, any other value as compact JSON; with no body, the exception or the
//   event name), its attributes but the stack texts (exception.stacktrace, code.stacktrace: a Python traceback holds
//   source lines), and its trace and span ids.
// - A gauge's points are gauges. A sum's points are counters when its temporality is delta, else gauges: a
//   cumulative value is a running total, and adding running totals up would count each event many times. A
//   histogram's point is name.count and name.sum under the same rule, and the gauges name.min and name.max when it
//   has both. Exponential histograms and summaries are counted in `dropped`. A point flagged NO_RECORDED_VALUE holds
//   no value and is passed over. A point's attributes are its tags.
//
// Invariants
// - Every record goes through model.ts emptyBatch and addRecords, so its cleaners decide what is kept. Nothing here
//   scrubs text: this file maps OTLP's shape to the model's raw records, and only ever leaves more out (a log's
//   stack-text attributes, span attributes model.ts does not map).
// - No storage: the caller stores the batches, so there is no retention sweep or deletion here.
// - Bounded whatever is sent. At most OTLP_RESOURCES_MAX resources with records are mapped per request; across them
//   at most 4 times each model LIMITS value of records of a kind is looked at (a record looked at that is not valid
//   uses its place); everything past a limit is counted in a batch's `dropped`, never mapped. Attribute lists are
//   read to ATTRS_READ_MAX entries, a span's events to EVENTS_READ_MAX, nested values to ANY_DEPTH_MAX levels of
//   ANY_ITEMS_MAX items. A protobuf body is decoded with the same caps (src/platform/protobuf.ts: depth, node budget,
//   records past the caps skipped and counted). A stack text is read to EXC_LINES_MAX lines of EXC_LINE_MAX
//   characters, with searches from one end and short runs of digits only, so the work is linear in what is read.
// - Never throws: a body that is not OTLP gives null from decodeOtlp, and a payload of the wrong shape gives no
//   records. Pure and synchronous: the time is the `now` passed in; no storage, no network.

import { ADDRESS_ATTRS, addRecords, cleanLevel, emptyBatch, LIMITS, OTEL_ATTRS, privateName, SPAN_ATTRS } from "./model.js";
import type { Level, PBatch } from "./model.js";
import { decodeMessage, encodeMessage, fromBase64, toHex } from "./protobuf.js";
import type { FieldSpec, MessageSpec } from "./protobuf.js";
import { parseStack } from "./stack.js";

/** The three OTLP signals. */
export type OtlpKind = "traces" | "logs" | "metrics";

/** Resources with records that one request may carry; the records of the rest are counted in `dropped`. */
export const OTLP_RESOURCES_MAX = 20;
/** Records of each kind looked at per request, across its resources: 4 times model.ts LIMITS. */
export const OTLP_REQUEST_LIMITS = {
  errors: 4 * LIMITS.errors,
  spans: 4 * LIMITS.spans,
  logs: 4 * LIMITS.logs,
  metrics: 4 * LIMITS.metrics,
} as const;
/** Entries of one attribute list that are read. */
export const ATTRS_READ_MAX = 128;
/** Events of one span that are read. */
export const EVENTS_READ_MAX = 128;
/** Levels of nested arrays and key-value lists in one attribute value or log body that are read. */
export const ANY_DEPTH_MAX = 8;
/** Items of one nested array or key-value list that are read. */
export const ANY_ITEMS_MAX = 64;
/** Lines of an exception's stack text that are read. */
export const EXC_LINES_MAX = 200;
/** Characters of each line of a stack text that are read. */
export const EXC_LINE_MAX = 2000;
/** Characters of a stack text that are looked at (from its start, or from its end for Python). */
export const EXC_CHARS_MAX = 1_000_000;

/**
 * Set on the object decodeOtlp returns from a protobuf body when records were skipped while decoding (past a cap):
 * the counts by model kind. Not enumerable and not in JSON, so a JSON body cannot set it.
 */
export const OTLP_SKIPPED: unique symbol = Symbol("genclass.otlp.skipped");

type Obj = Record<string, unknown>;
type Kind = keyof typeof OTLP_REQUEST_LIMITS;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const own = Object.prototype.hasOwnProperty;
const isDigit = (c: number): boolean => c >= 48 && c <= 57;

// --------------------------------------------------------------------------------------------- message specs
// https://github.com/open-telemetry/opentelemetry-proto (v1.12.0): common/v1/common.proto, resource/v1/resource.proto,
// trace/v1/trace.proto, logs/v1/logs.proto, metrics/v1/metrics.proto, collector/*/v1/*_service.proto. Names are the
// OTLP/JSON keys (lowerCamelCase). Fields not listed (entity_refs, profiles' string indexes) are skipped.

const msg = (name: string, fields: Record<number, FieldSpec> = {}): MessageSpec => ({ name, fields });

const ANY_VALUE = msg("AnyValue");
const KEY_VALUE = msg("KeyValue", { 1: { name: "key", type: "string" }, 2: { name: "value", type: ANY_VALUE } });
const ARRAY_VALUE = msg("ArrayValue", { 1: { name: "values", type: ANY_VALUE, repeated: true, max: ANY_ITEMS_MAX } });
const KEY_VALUE_LIST = msg("KeyValueList", { 1: { name: "values", type: KEY_VALUE, repeated: true, max: ANY_ITEMS_MAX } });
const ANY_VALUE_FIELDS: Record<number, FieldSpec> = {
  1: { name: "stringValue", type: "string", oneof: "value" },
  2: { name: "boolValue", type: "bool", oneof: "value" },
  3: { name: "intValue", type: "int64", oneof: "value" },
  4: { name: "doubleValue", type: "double", oneof: "value" },
  5: { name: "arrayValue", type: ARRAY_VALUE, oneof: "value" },
  6: { name: "kvlistValue", type: KEY_VALUE_LIST, oneof: "value" },
  7: { name: "bytesValue", type: "base64", oneof: "value" },
};
Object.assign(ANY_VALUE.fields, ANY_VALUE_FIELDS);

const attributes = (name = "attributes"): FieldSpec => ({ name, type: KEY_VALUE, repeated: true, max: ATTRS_READ_MAX });
const droppedCount: FieldSpec = { name: "droppedAttributesCount", type: "uint32" };

const SCOPE = msg("InstrumentationScope", { 1: { name: "name", type: "string" }, 2: { name: "version", type: "string" }, 3: attributes(), 4: droppedCount });
const RESOURCE = msg("Resource", { 1: attributes(), 2: droppedCount });

const STATUS = msg("Status", { 2: { name: "message", type: "string" }, 3: { name: "code", type: "enum" } });
const EVENT = msg("Span.Event", { 1: { name: "timeUnixNano", type: "fixed64" }, 2: { name: "name", type: "string" }, 3: attributes(), 4: droppedCount });
const LINK = msg("Span.Link", {
  1: { name: "traceId", type: "hex" },
  2: { name: "spanId", type: "hex" },
  3: { name: "traceState", type: "string" },
  4: attributes(),
  5: droppedCount,
  6: { name: "flags", type: "fixed32" },
});
const SPAN = msg("Span", {
  1: { name: "traceId", type: "hex" },
  2: { name: "spanId", type: "hex" },
  3: { name: "traceState", type: "string" },
  4: { name: "parentSpanId", type: "hex" },
  5: { name: "name", type: "string" },
  6: { name: "kind", type: "enum" },
  7: { name: "startTimeUnixNano", type: "fixed64" },
  8: { name: "endTimeUnixNano", type: "fixed64" },
  9: attributes(),
  10: droppedCount,
  11: { name: "events", type: EVENT, repeated: true, max: EVENTS_READ_MAX },
  12: { name: "droppedEventsCount", type: "uint32" },
  13: { name: "links", type: LINK, repeated: true, max: 32 },
  14: { name: "droppedLinksCount", type: "uint32" },
  15: { name: "status", type: STATUS },
  16: { name: "flags", type: "fixed32" },
  17: { name: "type", type: "string" },
});
const SCOPE_SPANS = msg("ScopeSpans", { 1: { name: "scope", type: SCOPE }, 2: { name: "spans", type: SPAN, repeated: true, record: "spans" }, 3: { name: "schemaUrl", type: "string" } });
const RESOURCE_SPANS = msg("ResourceSpans", { 1: { name: "resource", type: RESOURCE }, 2: { name: "scopeSpans", type: SCOPE_SPANS, repeated: true }, 3: { name: "schemaUrl", type: "string" } });

const LOG_RECORD = msg("LogRecord", {
  1: { name: "timeUnixNano", type: "fixed64" },
  2: { name: "severityNumber", type: "enum" },
  3: { name: "severityText", type: "string" },
  5: { name: "body", type: ANY_VALUE },
  6: attributes(),
  7: droppedCount,
  8: { name: "flags", type: "fixed32" },
  9: { name: "traceId", type: "hex" },
  10: { name: "spanId", type: "hex" },
  11: { name: "observedTimeUnixNano", type: "fixed64" },
  12: { name: "eventName", type: "string" },
});
const SCOPE_LOGS = msg("ScopeLogs", { 1: { name: "scope", type: SCOPE }, 2: { name: "logRecords", type: LOG_RECORD, repeated: true, record: "logs" }, 3: { name: "schemaUrl", type: "string" } });
const RESOURCE_LOGS = msg("ResourceLogs", { 1: { name: "resource", type: RESOURCE }, 2: { name: "scopeLogs", type: SCOPE_LOGS, repeated: true }, 3: { name: "schemaUrl", type: "string" } });

const EXEMPLAR = msg("Exemplar", {
  2: { name: "timeUnixNano", type: "fixed64" },
  3: { name: "asDouble", type: "double", oneof: "value" },
  4: { name: "spanId", type: "hex" },
  5: { name: "traceId", type: "hex" },
  6: { name: "asInt", type: "sfixed64", oneof: "value" },
  7: attributes("filteredAttributes"),
});
const exemplars: FieldSpec = { name: "exemplars", type: EXEMPLAR, repeated: true, max: 8 };
const NUMBER_POINT = msg("NumberDataPoint", {
  2: { name: "startTimeUnixNano", type: "fixed64" },
  3: { name: "timeUnixNano", type: "fixed64" },
  4: { name: "asDouble", type: "double", oneof: "value" },
  5: exemplars,
  6: { name: "asInt", type: "sfixed64", oneof: "value" },
  7: attributes(),
  8: { name: "flags", type: "uint32" },
});
const HISTOGRAM_POINT = msg("HistogramDataPoint", {
  2: { name: "startTimeUnixNano", type: "fixed64" },
  3: { name: "timeUnixNano", type: "fixed64" },
  4: { name: "count", type: "fixed64" },
  5: { name: "sum", type: "double" },
  6: { name: "bucketCounts", type: "fixed64", repeated: true, max: 512 },
  7: { name: "explicitBounds", type: "double", repeated: true, max: 512 },
  8: exemplars,
  9: attributes(),
  10: { name: "flags", type: "uint32" },
  11: { name: "min", type: "double" },
  12: { name: "max", type: "double" },
});
const BUCKETS = msg("ExponentialHistogramDataPoint.Buckets", { 1: { name: "offset", type: "sint32" }, 2: { name: "bucketCounts", type: "uint64", repeated: true, max: 512 } });
const EXP_HISTOGRAM_POINT = msg("ExponentialHistogramDataPoint", {
  1: attributes(),
  2: { name: "startTimeUnixNano", type: "fixed64" },
  3: { name: "timeUnixNano", type: "fixed64" },
  4: { name: "count", type: "fixed64" },
  5: { name: "sum", type: "double" },
  6: { name: "scale", type: "sint32" },
  7: { name: "zeroCount", type: "fixed64" },
  8: { name: "positive", type: BUCKETS },
  9: { name: "negative", type: BUCKETS },
  10: { name: "flags", type: "uint32" },
  11: exemplars,
  12: { name: "min", type: "double" },
  13: { name: "max", type: "double" },
  14: { name: "zeroThreshold", type: "double" },
});
const QUANTILE = msg("SummaryDataPoint.ValueAtQuantile", { 1: { name: "quantile", type: "double" }, 2: { name: "value", type: "double" } });
const SUMMARY_POINT = msg("SummaryDataPoint", {
  2: { name: "startTimeUnixNano", type: "fixed64" },
  3: { name: "timeUnixNano", type: "fixed64" },
  4: { name: "count", type: "fixed64" },
  5: { name: "sum", type: "double" },
  6: { name: "quantileValues", type: QUANTILE, repeated: true, max: 64 },
  7: attributes(),
  8: { name: "flags", type: "uint32" },
});
const points = (type: MessageSpec): FieldSpec => ({ name: "dataPoints", type, repeated: true, record: "metrics" });
const temporality: FieldSpec = { name: "aggregationTemporality", type: "enum" };
const METRIC = msg("Metric", {
  1: { name: "name", type: "string" },
  2: { name: "description", type: "string" },
  3: { name: "unit", type: "string" },
  5: { name: "gauge", type: msg("Gauge", { 1: points(NUMBER_POINT) }), oneof: "data" },
  7: { name: "sum", type: msg("Sum", { 1: points(NUMBER_POINT), 2: temporality, 3: { name: "isMonotonic", type: "bool" } }), oneof: "data" },
  9: { name: "histogram", type: msg("Histogram", { 1: points(HISTOGRAM_POINT), 2: temporality }), oneof: "data" },
  10: { name: "exponentialHistogram", type: msg("ExponentialHistogram", { 1: points(EXP_HISTOGRAM_POINT), 2: temporality }), oneof: "data" },
  11: { name: "summary", type: msg("Summary", { 1: points(SUMMARY_POINT) }), oneof: "data" },
  12: attributes("metadata"),
});
const SCOPE_METRICS = msg("ScopeMetrics", { 1: { name: "scope", type: SCOPE }, 2: { name: "metrics", type: METRIC, repeated: true }, 3: { name: "schemaUrl", type: "string" } });
const RESOURCE_METRICS = msg("ResourceMetrics", { 1: { name: "resource", type: RESOURCE }, 2: { name: "scopeMetrics", type: SCOPE_METRICS, repeated: true }, 3: { name: "schemaUrl", type: "string" } });

/** The Export*ServiceRequest message of each signal. */
export const OTLP_REQUEST: Record<OtlpKind, MessageSpec> = {
  traces: msg("ExportTraceServiceRequest", { 1: { name: "resourceSpans", type: RESOURCE_SPANS, repeated: true } }),
  logs: msg("ExportLogsServiceRequest", { 1: { name: "resourceLogs", type: RESOURCE_LOGS, repeated: true } }),
  metrics: msg("ExportMetricsServiceRequest", { 1: { name: "resourceMetrics", type: RESOURCE_METRICS, repeated: true } }),
};

/** The name of each signal's rejected count in its partial success. */
const REJECTED_FIELD: Record<OtlpKind, string> = { traces: "rejectedSpans", logs: "rejectedLogRecords", metrics: "rejectedDataPoints" };

const partial = (name: string, kind: OtlpKind): MessageSpec => msg(name, { 1: { name: REJECTED_FIELD[kind], type: "int64" }, 2: { name: "errorMessage", type: "string" } });

/** The Export*ServiceResponse message of each signal. */
export const OTLP_RESPONSE: Record<OtlpKind, MessageSpec> = {
  traces: msg("ExportTraceServiceResponse", { 1: { name: "partialSuccess", type: partial("ExportTracePartialSuccess", "traces") } }),
  logs: msg("ExportLogsServiceResponse", { 1: { name: "partialSuccess", type: partial("ExportLogsPartialSuccess", "logs") } }),
  metrics: msg("ExportMetricsServiceResponse", { 1: { name: "partialSuccess", type: partial("ExportMetricsPartialSuccess", "metrics") } }),
};

/** google.rpc.Status, the body of an OTLP/HTTP error answer (details are not written). */
const RPC_STATUS = msg("google.rpc.Status", { 1: { name: "code", type: "int32" }, 2: { name: "message", type: "string" } });

// --------------------------------------------------------------------------------------------- the request

/** The signal a path names: /v1/traces, /v1/logs, /v1/metrics, also under /api/v1/otlp; null for any other path. */
export function otlpKind(pathname: string): OtlpKind | null {
  const m = /^(?:\/api\/v1\/otlp)?\/v1\/(traces|logs|metrics)\/?$/.exec(pathname);
  return m ? (m[1] as OtlpKind) : null;
}

/** The encoding a content type names: "protobuf" (application/x-protobuf), "json" (application/json), else null. */
export function otlpEncoding(contentType: string | null): "protobuf" | "json" | null {
  if (typeof contentType !== "string") return null;
  const semi = contentType.indexOf(";");
  const t = (semi >= 0 ? contentType.slice(0, semi) : contentType).trim().toLowerCase();
  if (t === "application/x-protobuf" || t === "application/protobuf" || t === "application/vnd.google.protobuf") return "protobuf";
  if (t === "application/json") return "json";
  return null;
}

const JSON_TEXT = new TextDecoder();
const UTF8_OUT = new TextEncoder();
const DECODE_CAPS = { spans: OTLP_REQUEST_LIMITS.spans, logs: OTLP_REQUEST_LIMITS.logs, metrics: OTLP_REQUEST_LIMITS.metrics };

/**
 * An OTLP/HTTP body as an object in OTLP/JSON's shape. Protobuf (application/x-protobuf) is decoded to that shape
 * (trace and span ids as lower-case hex, 64-bit integers as decimal strings, enums as numbers), with at most
 * 4 times model.ts LIMITS records of a kind decoded and the rest counted under OTLP_SKIPPED; JSON
 * (application/json) is parsed as it is. null when the content type is neither, or the body is not valid in it.
 */
export function decodeOtlp(kind: OtlpKind, body: Uint8Array, contentType: string | null): unknown | null {
  try {
    const enc = otlpEncoding(contentType);
    if (enc === "json") {
      const v: unknown = JSON.parse(JSON_TEXT.decode(body));
      return isObj(v) ? v : null;
    }
    if (enc === "protobuf") {
      const { value, skipped } = decodeMessage(OTLP_REQUEST[kind], body, { caps: DECODE_CAPS });
      if (Object.keys(skipped).length) Object.defineProperty(value, OTLP_SKIPPED, { value: skipped, enumerable: false });
      return value;
    }
    return null;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------------------------- reading OTLP/JSON values

const SNAKE = new Map<string, string>();
/** "startTimeUnixNano" as "start_time_unix_nano": the proto field name, which some senders use in JSON. */
function snake(name: string): string {
  let s = SNAKE.get(name);
  if (s === undefined) {
    s = name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    SNAKE.set(name, s);
  }
  return s;
}

/** A field of an OTLP/JSON object by its lowerCamelCase name, else by its snake_case name; null counts as absent. */
function field(o: unknown, name: string): unknown {
  if (!isObj(o)) return undefined;
  if (own.call(o, name) && o[name] !== null && o[name] !== undefined) return o[name];
  const s = snake(name);
  return s !== name && own.call(o, s) && o[s] !== null ? o[s] : undefined;
}

/** A 64-bit integer as a BigInt: a decimal string, a number or a BigInt; undefined for anything else. */
function big(v: unknown): bigint | undefined {
  if (typeof v === "bigint") return v;
  if (typeof v === "string") return /^-?\d{1,20}$/.test(v) ? BigInt(v) : undefined;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  return undefined;
}

/** A number: a number or a decimal string (64-bit values, "1.5e3"); undefined for NaN, the infinities and anything else. */
function numeric(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && /^-?\d{1,20}(?:\.\d{1,20})?(?:[eE][+-]?\d{1,3})?$/.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** Nanoseconds since the epoch as milliseconds, fractions kept; undefined for 0 (unknown) and anything else. */
function nanosMs(v: unknown): number | undefined {
  const n = big(v);
  if (n === undefined || n <= 0n) return undefined;
  return Number(n / 1_000_000n) + Number(n % 1_000_000n) / 1e6;
}

/** The milliseconds from one nanosecond time to another, exact; 0 when either is missing or the end is first. */
function durationMs(start: unknown, end: unknown): number {
  const a = big(start);
  const b = big(end);
  if (a === undefined || b === undefined || a <= 0n || b < a) return 0;
  return Number(b - a) / 1e6;
}

/** An enum as its number: a number, a decimal string, or its name with or without the prefix (any case). */
function enumValue(v: unknown, prefix: string, names: ReadonlyMap<string, number>): number | undefined {
  if (typeof v === "number") return Number.isInteger(v) ? v : undefined;
  if (typeof v !== "string" || v.length > 60) return undefined;
  if (/^\d{1,3}$/.test(v)) return Number(v);
  const s = v.toUpperCase();
  return names.get(s.startsWith(prefix) ? s.slice(prefix.length) : s);
}

const SPAN_KIND = new Map([
  ["UNSPECIFIED", 0],
  ["INTERNAL", 1],
  ["SERVER", 2],
  ["CLIENT", 3],
  ["PRODUCER", 4],
  ["CONSUMER", 5],
]);
const SPAN_KIND_NAMES = ["internal", "internal", "server", "client", "producer", "consumer"] as const;
const STATUS_CODE = new Map([
  ["UNSET", 0],
  ["OK", 1],
  ["ERROR", 2],
]);
const TEMPORALITY = new Map([
  ["UNSPECIFIED", 0],
  ["DELTA", 1],
  ["CUMULATIVE", 2],
]);
const SEVERITY = new Map<string, number>([["UNSPECIFIED", 0]]);
["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"].forEach((name, i) => {
  SEVERITY.set(name, i * 4 + 1);
  for (let k = 2; k <= 4; k++) SEVERITY.set(`${name}${k}`, i * 4 + k);
});

/** A SeverityNumber (1 to 24) as the model's level. */
function severityLevel(n: number | undefined): Level | undefined {
  if (n === undefined || n < 1 || n > 24) return undefined;
  return (["trace", "debug", "info", "warning", "error", "fatal"] as const)[Math.floor((n - 1) / 4)];
}

/**
 * A trace id (16 bytes) or span id (8 bytes) as hex: hex as sent (lower-cased), or base64 of the right length. Hex
 * of another length is an id of the wrong size (a protobuf id of 11 bytes is 22 hex characters, the length of
 * unpadded base64 of 16), never read as base64.
 */
function idHex(v: unknown, bytes: 8 | 16): string | undefined {
  if (typeof v !== "string" || v === "") return undefined;
  if (v.length === bytes * 2) return v.toLowerCase();
  if (v.length === Math.ceil(bytes / 3) * 4 || v.length === Math.ceil((bytes * 4) / 3)) {
    if (v.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(v)) return undefined;
    const b = fromBase64(v);
    if (b && b.length === bytes) return toHex(b);
  }
  return undefined;
}

/** An AnyValue as a plain value: a string, number, boolean, list or object; undefined when it is empty or too deep. */
function anyValue(v: unknown, depth: number): unknown {
  if (!isObj(v) || depth > ANY_DEPTH_MAX) return undefined;
  const s = field(v, "stringValue");
  if (typeof s === "string") return s;
  const b = field(v, "boolValue");
  if (typeof b === "boolean") return b;
  const i = field(v, "intValue");
  if (i !== undefined) {
    const n = big(i);
    if (n === undefined) return undefined;
    return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n.toString();
  }
  const d = field(v, "doubleValue");
  if (d !== undefined) return numeric(d);
  const a = field(v, "arrayValue");
  if (a !== undefined) {
    const items = list(field(a, "values"));
    const out: unknown[] = [];
    for (let k = 0; k < items.length && k < ANY_ITEMS_MAX; k++) out.push(anyValue(items[k], depth + 1) ?? null);
    return out;
  }
  const kv = field(v, "kvlistValue");
  if (kv !== undefined) return attrMap(field(kv, "values"), depth + 1, ANY_ITEMS_MAX);
  const by = field(v, "bytesValue");
  return typeof by === "string" ? by : undefined;
}

/** A list of KeyValue as an object (no prototype, so any key is safe); the first of a repeated key is kept. */
function attrMap(v: unknown, depth = 0, max = ATTRS_READ_MAX): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const items = list(v);
  for (let k = 0; k < items.length && k < max; k++) {
    const key = field(items[k], "key");
    if (typeof key !== "string" || key in out) continue;
    const val = anyValue(field(items[k], "value"), depth);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

/**
 * A log body that is a map or a list, as compact JSON cut to `max` characters; what is past the cut is not walked. A
 * field whose name says it is private (model.ts privateName) is left out, as it is from a log line's attributes.
 */
function compactJson(v: unknown, max: number): string {
  const parts: string[] = [];
  let len = 0;
  const push = (s: string): void => {
    parts.push(s);
    len += s.length;
  };
  const walk = (x: unknown): void => {
    if (len > max) return;
    if (typeof x === "string") push(JSON.stringify(x.length > max ? x.slice(0, max) : x));
    else if (typeof x === "number") push(Number.isFinite(x) ? String(x) : "null");
    else if (typeof x === "boolean") push(String(x));
    else if (Array.isArray(x)) {
      push("[");
      for (let i = 0; i < x.length && len <= max; i++) {
        if (i) push(",");
        walk(x[i]);
      }
      push("]");
    } else if (x !== null && typeof x === "object") {
      push("{");
      let i = 0;
      for (const k in x) {
        if (len > max) break;
        if (privateName(k.slice(0, 100))) continue;
        if (i++) push(",");
        push(`${JSON.stringify(k.slice(0, 200))}:`);
        walk((x as Obj)[k]);
      }
      push("}");
    } else push("null");
  };
  walk(v);
  const s = parts.join("");
  return s.length > max ? s.slice(0, max) : s;
}

// --------------------------------------------------------------------------------------------- exception stacks
// exception.stacktrace is the language's own text (https://opentelemetry.io/docs/specs/semconv/exceptions/). Read:
// - JavaScript: V8, SpiderMonkey and JavaScriptCore stacks, through src/platform/stack.ts.
// - Python: `File "path", line 12, in fn` lines of a traceback, the caller first. Of chained tracebacks the last
//   (the exception that was raised) is kept. Read from the end of the text, where that one stands.
// - Java (also Kotlin, Scala): `at pkg.Class.method(File.java:42)`, a module prefix (`java.base/`) taken off; the
//   frames before the first `Caused by:` or `Suppressed:` (the exception that was thrown).
// - Go: a function line `pkg.fn(args)` and its location line `/path/file.go:12 +0x1d`; the first goroutine only.
// - .NET: `at Ns.Type.Method(args) in path:line 42` (the word "line" may be in another language); after the last
//   `--- End of inner exception stack trace ---` (the outer exception's own frames).
// The format is told from the text: the lines each form alone has are counted, and the language the resource names
// (telemetry.sdk.language) settles a tie or a text with none. Every list ends in the model's order: the caller
// first, the frame that raised last. `app` marks a frame outside the usual library places (node_modules,
// site-packages, the Go module cache and standard library, java.* and similar, System.* and similar); src/platform/
// issues.ts uses it to find where an error was raised.

/** The stack formats parseExceptionStack reads. */
export type StackFormat = "js" | "python" | "java" | "go" | "dotnet";

/** One frame read from a stack text, in the shape model.ts cleanFrames takes. */
export interface RawFrame {
  fn?: string;
  file?: string;
  line?: number;
  col?: number;
  app?: true;
}

const LANGUAGE_FORMAT = new Map<string, StackFormat>([
  ["nodejs", "js"],
  ["webjs", "js"],
  ["js", "js"],
  ["javascript", "js"],
  ["python", "python"],
  ["java", "java"],
  ["kotlin", "java"],
  ["scala", "java"],
  ["go", "go"],
  ["dotnet", "dotnet"],
]);

/** One line of a stack text, trimmed. */
interface Ln {
  t: string;
}

function makeLine(raw: string): Ln | null {
  const t = raw.trim();
  return t ? { t } : null;
}

/** The first EXC_LINES_MAX lines (empty ones left out), each cut to EXC_LINE_MAX characters. */
function headLines(stack: string): Ln[] {
  const s = stack.length > EXC_CHARS_MAX ? stack.slice(0, EXC_CHARS_MAX) : stack;
  const out: Ln[] = [];
  let pos = 0;
  for (let seen = 0; pos <= s.length && seen < EXC_LINES_MAX; seen++) {
    let end = s.indexOf("\n", pos);
    if (end < 0) end = s.length;
    const l = makeLine(s.slice(pos, Math.min(end, pos + EXC_LINE_MAX)));
    if (l) out.push(l);
    pos = end + 1;
  }
  return out;
}

/** The last EXC_LINES_MAX lines in their order (empty ones left out), each cut to EXC_LINE_MAX characters. */
function tailLines(stack: string): Ln[] {
  const s = stack.length > EXC_CHARS_MAX ? stack.slice(stack.length - EXC_CHARS_MAX) : stack;
  const out: Ln[] = [];
  let end = s.length;
  for (let seen = 0; seen < EXC_LINES_MAX; seen++) {
    const nl = end > 0 ? s.lastIndexOf("\n", end - 1) : -1;
    const start = nl + 1;
    const l = makeLine(s.slice(start, Math.min(end, start + EXC_LINE_MAX)));
    if (l) out.push(l);
    if (nl < 0) break;
    end = nl;
  }
  return out.reverse();
}

/** Up to 9 digits starting at `i`: their value and where they end; null when there is none. */
function digitsFrom(s: string, i: number): [number, number] | null {
  let j = i;
  while (j < s.length && j - i < 9 && isDigit(s.charCodeAt(j))) j++;
  return j > i ? [Number(s.slice(i, j)), j] : null;
}

/** The text is digits only (1 to 9 of them). */
const allDigits = (s: string): boolean => {
  const d = digitsFrom(s, 0);
  return d !== null && d[1] === s.length;
};

/** The text ends with ":<digits>:<digits>" (a file, a line and a column). */
function endsWithLineCol(t: string): boolean {
  let i = t.length;
  for (let pass = 0; pass < 2; pass++) {
    let d = 0;
    while (i > 0 && d < 10 && isDigit(t.charCodeAt(i - 1))) {
      i--;
      d++;
    }
    if (d === 0 || t.charCodeAt(i - 1) !== 58) return false;
    i--;
  }
  return true;
}

function frameOf(fn: string | undefined, file: string | undefined, line: number | undefined, col: number | undefined, app: boolean): RawFrame | null {
  if (!fn && !file) return null;
  return { ...(fn ? { fn } : {}), ...(file ? { file } : {}), ...(line ? { line } : {}), ...(line && col ? { col } : {}), ...(app ? { app: true as const } : {}) };
}

/** What a Java frame's brackets hold when it names a file, or no file. */
function javaLocation(c: string): boolean {
  if (c === "Native Method" || c === "Unknown Source" || c === "Unknown Module") return true;
  if (!c || c.includes(" ") || !c.includes(".")) return false;
  const colon = c.lastIndexOf(":");
  return colon < 0 || allDigits(c.slice(colon + 1));
}

/** A Go location line's file and line: "/path/file.go:12 +0x1d". */
function goLocation(t: string): { file: string; line: number } | undefined {
  let s = t;
  const plus = s.lastIndexOf(" +0x");
  if (plus > 0) s = s.slice(0, plus);
  const colon = s.lastIndexOf(":");
  if (colon <= 0 || !allDigits(s.slice(colon + 1))) return undefined;
  const file = s.slice(0, colon);
  if (!file.endsWith(".go") && !file.endsWith(".s") && !file.endsWith(".c")) return undefined;
  return { file, line: Number(s.slice(colon + 1)) };
}

/** The format a stack text is in, from its lines; `hint` settles a tie or a text in which no line tells. */
function stackFormat(lines: Ln[], hint: StackFormat | undefined): StackFormat {
  const score: Record<StackFormat, number> = { js: 0, python: 0, java: 0, go: 0, dotnet: 0 };
  for (const { t } of lines) {
    if ((t.startsWith('File "') && t.includes('", line ')) || t.startsWith("Traceback (most recent call last)")) score.python++;
    else if ((t.startsWith("goroutine ") && t.endsWith(":")) || goLocation(t)) score.go++;
    else if (t.startsWith("Caused by: ") || t.startsWith("--- End of ")) score[t.startsWith("C") ? "java" : "dotnet"]++;
    else if (t.startsWith("at ")) {
      if ((t.includes(" (") && t.endsWith(")")) || endsWithLineCol(t)) score.js++;
      else if (t.includes(") in ")) score.dotnet++;
      else if (t.endsWith(")")) {
        const open = t.indexOf("(");
        const inner = open > 0 ? t.slice(open + 1, -1) : "";
        if (javaLocation(t.slice(t.lastIndexOf("(") + 1, -1))) score.java++;
        else if (open > 0 && (inner === "" || inner.includes(" "))) score.dotnet++;
      }
    } else if (t.includes("@") && endsWithLineCol(t)) score.js++;
  }
  const order: StackFormat[] = hint ? [hint, "python", "go", "java", "dotnet", "js"] : ["python", "go", "java", "dotnet", "js"];
  let best: StackFormat | undefined;
  for (const f of order) if (score[f] > 0 && (best === undefined || score[f] > score[best])) best = f;
  return best ?? hint ?? "js";
}

const JS_LIB = (file: string | undefined): boolean => !file || /[\\/]node_modules[\\/]/.test(file) || file.startsWith("node:") || file.startsWith("internal/") || file.startsWith("<");
const PY_LIB = (file: string): boolean => /site-packages|dist-packages|[\\/]lib[\\/]python\d/i.test(file) || file.startsWith("<");
const JAVA_LIB = ["java.", "javax.", "jakarta.", "jdk.", "sun.", "com.sun.", "kotlin.", "kotlinx.", "scala.", "groovy.", "org.springframework.", "org.apache.", "org.hibernate.", "org.eclipse.", "org.junit.", "io.netty.", "io.opentelemetry.", "io.micrometer.", "io.grpc.", "io.vertx.", "io.quarkus.", "io.micronaut.", "reactor.", "com.fasterxml.", "com.google.", "okhttp3.", "okio."];
const DOTNET_LIB = ["System.", "Microsoft.", "Newtonsoft.", "Npgsql.", "Grpc.", "OpenTelemetry.", "Polly.", "Dapper.", "StackExchange.", "MySql.", "MySqlConnector.", "Serilog.", "NLog.", "Castle.", "Autofac.", "MediatR."];
const GO_LIB = (fn: string | undefined, file: string): boolean =>
  /\/pkg\/mod\/|\/go\/src\/|\/libexec\/src\/|\/Go\/src\/|^\$GOROOT\//.test(file) || (fn !== undefined && (fn.startsWith("runtime.") || fn.startsWith("runtime/") || fn === "panic"));

function jsFrames(stack: string): RawFrame[] {
  const out: RawFrame[] = [];
  for (const f of parseStack(stack)) {
    const r = frameOf(f.fn, f.file, f.line, f.col, !JS_LIB(f.file));
    if (r) out.push(r);
  }
  return out;
}

function pythonFrames(lines: Ln[]): RawFrame[] {
  let out: RawFrame[] = [];
  for (const { t } of lines) {
    if (t.startsWith("Traceback (most recent call last)")) {
      out = [];
      continue;
    }
    if (!t.startsWith('File "')) continue;
    const q = t.indexOf('", line ', 6);
    if (q < 0) continue;
    const file = t.slice(6, q);
    const d = digitsFrom(t, q + 8);
    const fn = d && t.startsWith(", in ", d[1]) ? t.slice(d[1] + 5).trim() : undefined;
    const r = frameOf(fn || undefined, file || undefined, d?.[0], undefined, !!file && !PY_LIB(file));
    if (r) out.push(r);
  }
  return out;
}

function javaFrames(lines: Ln[]): RawFrame[] {
  const out: RawFrame[] = [];
  for (const { t } of lines) {
    if (t.startsWith("Caused by:") || t.startsWith("Suppressed:")) {
      if (out.length) break;
      continue;
    }
    if (!t.startsWith("at ") || !t.endsWith(")")) continue;
    const body = t.slice(3).trim();
    const open = body.lastIndexOf("(");
    if (open <= 0) continue;
    let fn = body.slice(0, open).trim();
    const slash = fn.lastIndexOf("/");
    if (slash >= 0) fn = fn.slice(slash + 1);
    const loc = body.slice(open + 1, -1);
    let file: string | undefined;
    let line: number | undefined;
    if (loc && !loc.includes(" ")) {
      const colon = loc.lastIndexOf(":");
      if (colon > 0 && allDigits(loc.slice(colon + 1))) {
        file = loc.slice(0, colon);
        line = Number(loc.slice(colon + 1));
      } else file = loc;
    }
    const r = frameOf(fn || undefined, file, line, undefined, !!fn && !JAVA_LIB.some((p) => fn.startsWith(p)));
    if (r) out.push(r);
  }
  return out.reverse();
}

function dotnetFrames(lines: Ln[]): RawFrame[] {
  let out: RawFrame[] = [];
  for (const { t } of lines) {
    if (t.startsWith("--- End of inner exception stack trace")) {
      out = [];
      continue;
    }
    if (!t.startsWith("at ")) continue;
    const body = t.slice(3).trim();
    const open = body.indexOf("(");
    if (open <= 0) continue;
    const fn = body.slice(0, open).trim();
    let file: string | undefined;
    let line: number | undefined;
    const inAt = body.lastIndexOf(") in ");
    if (inAt >= open) {
      const loc = body.slice(inAt + 5).trim();
      // "path:line 42": a word after the last colon, a space, the line
      const colon = loc.lastIndexOf(":");
      let i = colon + 1;
      while (colon > 0 && i < loc.length && i - colon < 30 && /\p{L}/u.test(loc[i]!)) i++;
      const d = colon > 0 && i > colon + 1 && loc[i] === " " ? digitsFrom(loc, i + 1) : null;
      if (d && d[1] === loc.length) {
        file = loc.slice(0, colon);
        line = d[0];
      } else file = loc || undefined;
    }
    const r = frameOf(fn || undefined, file, line, undefined, !!fn && !DOTNET_LIB.some((p) => fn.startsWith(p)));
    if (r) out.push(r);
  }
  return out.reverse();
}

function goFrames(lines: Ln[]): RawFrame[] {
  const out: RawFrame[] = [];
  let fn: string | undefined;
  for (const { t } of lines) {
    if (t.startsWith("goroutine ") && t.endsWith(":")) {
      if (out.length) break;
      fn = undefined;
      continue;
    }
    const loc = goLocation(t);
    if (loc) {
      const r = frameOf(fn, loc.file, loc.line, undefined, !GO_LIB(fn, loc.file));
      if (r) out.push(r);
      fn = undefined;
      continue;
    }
    if (t.startsWith("created by ")) {
      const s = t.slice(11);
      const g = s.indexOf(" in goroutine ");
      fn = (g > 0 ? s.slice(0, g) : s).trim() || undefined;
      continue;
    }
    if (t.endsWith(")")) {
      const open = t.lastIndexOf("(");
      fn = open > 0 ? t.slice(0, open) : undefined;
      continue;
    }
    fn = undefined;
  }
  return out.reverse();
}

/**
 * The frames of an exception's stack text (OpenTelemetry's exception.stacktrace) in the model's order: the caller
 * first, the frame that raised last. Reads JavaScript, Python, Java, Go and .NET stacks (the comment above lists
 * the forms); `language` is the resource's telemetry.sdk.language, used when the text alone does not tell.
 * Bounded and never throws: anything that is not a stack gives an empty list.
 */
export function parseExceptionStack(stack: unknown, language?: string | null): RawFrame[] {
  try {
    if (typeof stack !== "string" || !stack) return [];
    const head = headLines(stack);
    const hint = typeof language === "string" ? LANGUAGE_FORMAT.get(language.toLowerCase()) : undefined;
    switch (stackFormat(head, hint)) {
      case "python":
        return pythonFrames(tailLines(stack));
      case "java":
        return javaFrames(head);
      case "go":
        return goFrames(head);
      case "dotnet":
        return dotnetFrames(head);
      default:
        return jsFrames(stack);
    }
  } catch {
    return [];
  }
}

// --------------------------------------------------------------------------------------------- mapping to records

interface Ctx {
  batch: PBatch;
  /** Records of each kind that may still be looked at in this request. */
  room: Record<Kind, number>;
  now: number;
  service: string | undefined;
  language: string | undefined;
}

function drop(batch: PBatch, kind: string, n: number): void {
  if (n > 0) batch.dropped[kind] = (batch.dropped[kind] ?? 0) + n;
}

/**
 * One raw record of a kind into the batch through model.ts addRecords. Past the request's room or the batch's limit
 * it is counted in `dropped` and `make` is not called; a record `make` cannot map is counted there too.
 */
function put(ctx: Ctx, kind: Kind, make: () => unknown): void {
  const { batch } = ctx;
  if (ctx.room[kind] <= 0 || batch[kind].length >= LIMITS[kind]) {
    drop(batch, kind, 1);
    return;
  }
  ctx.room[kind]--;
  let raw: unknown = null;
  try {
    raw = make();
  } catch {
    raw = null;
  }
  if (raw === null || raw === undefined) drop(batch, kind, 1);
  else addRecords(batch, { [kind]: [raw] }, ctx.now);
}

/** A resource's attributes as a batch's header (service, release, environment, platform, sdk). */
function resourceOf(res: unknown): { head: Parameters<typeof emptyBatch>[1]; service?: string; language?: string } {
  const a = attrMap(field(res, "attributes"));
  const str = (k: string): string | undefined => (typeof a[k] === "string" ? (a[k] as string) : undefined);
  const sdkName = str("telemetry.sdk.name");
  const sdkVersion = str("telemetry.sdk.version");
  const service = str("service.name");
  const language = str("telemetry.sdk.language");
  return {
    head: {
      service,
      release: str("service.version"),
      environment: str("deployment.environment.name") ?? str("deployment.environment"),
      platform: language,
      sdk: sdkName ? (sdkVersion ? `${sdkName}/${sdkVersion}` : sdkName) : undefined,
    },
    service,
    language,
  };
}

/** A route an error happened on, from its span's or log's attributes. */
const routeOf = (a: Record<string, unknown>): unknown => a["http.route"] ?? a["url.path"] ?? a["http.target"];

/** A short operation class from a span's attributes: http, db, queue or rpc. */
function opOf(a: Record<string, unknown>): string | undefined {
  if (a["http.request.method"] !== undefined || a["http.method"] !== undefined) return "http";
  if (a["db.system.name"] !== undefined || a["db.system"] !== undefined) return "db";
  if (a["messaging.system"] !== undefined) return "queue";
  if (a["rpc.system"] !== undefined) return "rpc";
  return undefined;
}

/** An error record from exception.* attributes (a span event named "exception", or a log record). */
function exceptionRaw(a: Record<string, unknown>, at: { ts?: number; traceId?: string; spanId?: string; route?: unknown }, level: Level, language: string | undefined): Obj {
  const escaped = a["exception.escaped"];
  return {
    type: a["exception.type"],
    message: a["exception.message"],
    level,
    handled: !(escaped === true || escaped === "true"),
    frames: parseExceptionStack(a["exception.stacktrace"], language),
    ts: at.ts,
    route: at.route,
    traceId: at.traceId,
    spanId: at.spanId,
  };
}

interface SpanParts {
  raw: Obj;
  traceId?: string;
  spanId?: string;
  start?: number;
  route?: unknown;
}

function spanParts(s: unknown, ctx: Ctx): SpanParts | null {
  if (!isObj(s)) return null;
  const attrs = attrMap(field(s, "attributes"));
  const traceId = idHex(field(s, "traceId"), 16);
  const spanId = idHex(field(s, "spanId"), 8);
  const startNs = field(s, "startTimeUnixNano");
  const start = nanosMs(startNs);
  const kind = enumValue(field(s, "kind"), "SPAN_KIND_", SPAN_KIND) ?? 0;
  const code = enumValue(field(field(s, "status"), "code"), "STATUS_CODE_", STATUS_CODE);
  const link = list(field(s, "links"))[0];
  const raw: Obj = {
    traceId,
    spanId,
    parentId: idHex(field(s, "parentSpanId"), 8),
    ...(isObj(link) ? { link: { traceId: idHex(field(link, "traceId"), 16), spanId: idHex(field(link, "spanId"), 8) } } : {}),
    name: field(s, "name"),
    kind: SPAN_KIND_NAMES[kind] ?? "internal",
    op: opOf(attrs),
    start,
    ms: durationMs(startNs, field(s, "endTimeUnixNano")),
    status: code === 2 ? "error" : "ok",
    service: ctx.service,
    attrs: spanAttrs(attrs),
  };
  return { raw, traceId, spanId, start, route: routeOf(attrs) };
}

/**
 * The attributes model.ts cleanAttrs maps (an OTEL_ATTRS, ADDRESS_ATTRS or SPAN_ATTRS name, as an own key); it drops every other
 * one anyway. Checking own keys here keeps a name such as `__proto__` or `constructor` from reaching a lookup that
 * would find Object.prototype's member.
 */
function spanAttrs(a: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const k in a) if (own.call(OTEL_ATTRS, k) || own.call(ADDRESS_ATTRS, k) || (SPAN_ATTRS as readonly string[]).includes(k)) out[k] = a[k];
  return out;
}

function readSpans(ctx: Ctx, scopes: unknown[]): void {
  for (const sc of scopes) {
    for (const s of list(field(sc, "spans"))) {
      let parts: SpanParts | null | undefined;
      const get = (): SpanParts | null => (parts === undefined ? (parts = spanParts(s, ctx)) : parts);
      put(ctx, "spans", () => get()?.raw ?? null);
      const events = list(field(s, "events"));
      for (let i = 0; i < events.length && i < EVENTS_READ_MAX; i++) {
        const ev = events[i];
        if (field(ev, "name") !== "exception") continue;
        put(ctx, "errors", () => {
          const p = get();
          const ts = nanosMs(field(ev, "timeUnixNano")) ?? p?.start;
          return exceptionRaw(attrMap(field(ev, "attributes")), { ts, traceId: p?.traceId, spanId: p?.spanId, route: p?.route }, "error", ctx.language);
        });
      }
    }
  }
}

const EXCEPTION_KEYS = new Set(["exception.type", "exception.message", "exception.stacktrace"]);
/**
 * Attributes that hold a stack's text (semantic conventions: exception.stacktrace, code.stacktrace). A Python
 * traceback holds the source line of every frame, and source lines are never kept: a log keeps neither attribute
 * (an exception's frames are read from exception.stacktrace into the error record instead).
 */
const STACK_TEXT_KEYS = new Set(["exception.stacktrace", "code.stacktrace"]);

/** The attribute list names an exception (without reading the values). */
function hasException(v: unknown): boolean {
  const items = list(v);
  for (let k = 0; k < items.length && k < ATTRS_READ_MAX; k++) {
    const key = field(items[k], "key");
    if (typeof key === "string" && EXCEPTION_KEYS.has(key)) return true;
  }
  return false;
}

interface LogParts {
  raw: Obj;
  attrs: Record<string, unknown>;
  ts?: number;
  level?: Level;
  traceId?: string;
  spanId?: string;
}

/** A log body as text: a string as it is, any other value as compact JSON. */
function bodyText(v: unknown): string | undefined {
  const x = anyValue(v, 0);
  if (x === undefined || x === null) return undefined;
  return typeof x === "string" ? x : compactJson(x, 2000);
}

function logParts(l: unknown): LogParts | null {
  if (!isObj(l)) return null;
  const attrs = attrMap(field(l, "attributes"));
  const ts = nanosMs(field(l, "timeUnixNano")) ?? nanosMs(field(l, "observedTimeUnixNano"));
  const text = field(l, "severityText");
  const level = severityLevel(enumValue(field(l, "severityNumber"), "SEVERITY_NUMBER_", SEVERITY));
  const traceId = idHex(field(l, "traceId"), 16);
  const spanId = idHex(field(l, "spanId"), 8);
  const kept: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const k in attrs) if (!STACK_TEXT_KEYS.has(k)) kept[k] = attrs[k];
  // a record with no body (an event, an exception) is shown by what names it
  const type = attrs["exception.type"];
  const message = attrs["exception.message"];
  const exception = typeof type === "string" || typeof message === "string" ? [type, message].filter((x) => typeof x === "string").join(": ") : undefined;
  const eventName = field(l, "eventName");
  const body = bodyText(field(l, "body")) || exception || (typeof eventName === "string" ? eventName : undefined);
  // the severity number when it is set, else the severity text as model.ts reads a level
  const keptLevel: Level = level ?? cleanLevel(text, "info");
  const raw: Obj = { ts, level: keptLevel, body, attrs: kept, traceId, spanId };
  return { raw, attrs, ts, level: keptLevel, traceId, spanId };
}

function readLogs(ctx: Ctx, scopes: unknown[]): void {
  for (const sc of scopes) {
    for (const l of list(field(sc, "logRecords"))) {
      let parts: LogParts | null | undefined;
      const get = (): LogParts | null => (parts === undefined ? (parts = logParts(l)) : parts);
      put(ctx, "logs", () => get()?.raw ?? null);
      if (!hasException(field(l, "attributes"))) continue;
      put(ctx, "errors", () => {
        const p = get();
        if (!p) return null;
        const level: Level = p.level === "fatal" || p.level === "warning" ? p.level : "error";
        return exceptionRaw(p.attrs, { ts: p.ts, traceId: p.traceId, spanId: p.spanId, route: routeOf(p.attrs) }, level, ctx.language);
      });
    }
  }
}

/** DataPointFlags NO_RECORDED_VALUE: a point that holds no value (a staleness marker); it is passed over. */
const noValue = (dp: unknown): boolean => ((numeric(field(dp, "flags")) ?? 0) & 1) === 1;

/** One metric point from a data point; null when the metric has no name. */
function point(name: unknown, suffix: string, type: "counter" | "gauge", value: number | undefined, unit: unknown, tags: Record<string, unknown>, ts: number | undefined): Obj | null {
  if (typeof name !== "string") return null;
  return { name: name + suffix, type, value, ...(typeof unit === "string" && unit ? { unit } : {}), tags, ts };
}

function readMetrics(ctx: Ctx, scopes: unknown[]): void {
  for (const sc of scopes) {
    for (const m of list(field(sc, "metrics"))) {
      if (!isObj(m)) continue;
      const name = field(m, "name");
      const unit = field(m, "unit");
      const gauge = field(m, "gauge");
      const sum = field(m, "sum");
      const hist = field(m, "histogram");
      if (isObj(gauge) || isObj(sum)) {
        // a delta sum adds up: a counter; a gauge and a cumulative sum are a value at a time: a gauge
        const delta = !isObj(gauge) && isObj(sum) && enumValue(field(sum, "aggregationTemporality"), "AGGREGATION_TEMPORALITY_", TEMPORALITY) === 1;
        for (const dp of list(field(isObj(gauge) ? gauge : sum, "dataPoints"))) {
          if (noValue(dp)) continue;
          put(ctx, "metrics", () => {
            const value = numeric(field(dp, "asDouble")) ?? numeric(field(dp, "asInt"));
            return point(name, "", delta ? "counter" : "gauge", value, unit, attrMap(field(dp, "attributes")), nanosMs(field(dp, "timeUnixNano")));
          });
        }
      } else if (isObj(hist)) {
        // the count and the sum as two points; a cumulative histogram's are running totals, so gauges like a sum's
        const type = enumValue(field(hist, "aggregationTemporality"), "AGGREGATION_TEMPORALITY_", TEMPORALITY) === 1 ? "counter" : "gauge";
        for (const dp of list(field(hist, "dataPoints"))) {
          if (noValue(dp)) continue;
          let tags: Record<string, unknown> | undefined;
          const tagsOf = (): Record<string, unknown> => (tags ??= attrMap(field(dp, "attributes")));
          const ts = (): number | undefined => nanosMs(field(dp, "timeUnixNano"));
          put(ctx, "metrics", () => point(name, ".count", type, numeric(field(dp, "count")) ?? 0, undefined, tagsOf(), ts()));
          if (field(dp, "sum") !== undefined) put(ctx, "metrics", () => point(name, ".sum", type, numeric(field(dp, "sum")), unit, tagsOf(), ts()));
          if (field(dp, "min") !== undefined && field(dp, "max") !== undefined) {
            put(ctx, "metrics", () => point(name, ".min", "gauge", numeric(field(dp, "min")), unit, tagsOf(), ts()));
            put(ctx, "metrics", () => point(name, ".max", "gauge", numeric(field(dp, "max")), unit, tagsOf(), ts()));
          }
        }
      } else {
        // exponential histograms and summaries are not kept
        const other = field(m, "exponentialHistogram") ?? field(m, "summary");
        drop(ctx.batch, "metrics", list(field(other, "dataPoints")).length);
      }
    }
  }
}

const TOP: Record<OtlpKind, string> = { traces: "resourceSpans", logs: "resourceLogs", metrics: "resourceMetrics" };
const SCOPES: Record<OtlpKind, string> = { traces: "scopeSpans", logs: "scopeLogs", metrics: "scopeMetrics" };
/** The model kind each signal's own records are. */
const RECORD_KIND: Record<OtlpKind, "spans" | "logs" | "metrics"> = { traces: "spans", logs: "logs", metrics: "metrics" };

/** The signal's records in a resource's scopes: spans, log records or metric data points. */
function countRecords(kind: OtlpKind, scopes: unknown[]): number {
  let n = 0;
  for (const sc of scopes) {
    if (kind === "traces") n += list(field(sc, "spans")).length;
    else if (kind === "logs") n += list(field(sc, "logRecords")).length;
    else
      for (const m of list(field(sc, "metrics"))) {
        const data = field(m, "gauge") ?? field(m, "sum") ?? field(m, "histogram") ?? field(m, "exponentialHistogram") ?? field(m, "summary");
        n += list(field(data, "dataPoints")).length;
      }
  }
  return n;
}

/**
 * An OTLP payload (decodeOtlp's object, or OTLP/JSON parsed, camelCase or snake_case names, enums as numbers or
 * names, 64-bit values as strings or numbers) as batches of the record model: one per resource that has records,
 * at most OTLP_RESOURCES_MAX, source "otlp", the header from the resource's service.name, service.version,
 * deployment.environment(.name), telemetry.sdk.language and telemetry.sdk.name/version. Traces give spans, and an
 * error for each span event named "exception"; logs give log lines, and an error for each one with exception.*
 * attributes; metrics give points (the header lists the rules). Every record goes through model.ts's cleaners.
 * Records past a limit, records that are not valid, the records of resources past OTLP_RESOURCES_MAX and those
 * skipped while decoding are counted in `dropped` (of the last batch; a batch with only counts when there is none).
 * Never throws.
 */
export function otlpToBatches(kind: OtlpKind, payload: unknown, now: number): PBatch[] {
  const out: PBatch[] = [];
  const room: Record<Kind, number> = { ...OTLP_REQUEST_LIMITS };
  const extra: Record<string, number> = {};
  try {
    let resources = 0;
    for (const rs of list(field(payload, TOP[kind]))) {
      const scopes = list(field(rs, SCOPES[kind]));
      const n = countRecords(kind, scopes);
      if (n === 0) continue;
      if (resources >= OTLP_RESOURCES_MAX) {
        extra[RECORD_KIND[kind]] = (extra[RECORD_KIND[kind]] ?? 0) + n;
        continue;
      }
      resources++;
      const res = resourceOf(field(rs, "resource"));
      const batch = emptyBatch("otlp", res.head);
      out.push(batch);
      const ctx: Ctx = { batch, room, now, service: res.service, language: res.language };
      if (kind === "traces") readSpans(ctx, scopes);
      else if (kind === "logs") readLogs(ctx, scopes);
      else readMetrics(ctx, scopes);
    }
  } catch {
    // a payload this file cannot walk keeps what was mapped before it
  }
  const skipped = isObj(payload) ? (payload as { [OTLP_SKIPPED]?: unknown })[OTLP_SKIPPED] : undefined;
  if (isObj(skipped)) {
    for (const k of ["spans", "logs", "metrics"]) {
      const n = skipped[k];
      if (typeof n === "number" && Number.isInteger(n) && n > 0) extra[k] = (extra[k] ?? 0) + n;
    }
  }
  if (Object.keys(extra).length) {
    if (!out.length) out.push(emptyBatch("otlp"));
    const last = out[out.length - 1]!;
    for (const [k, n] of Object.entries(extra)) drop(last, k, n);
  }
  return out;
}

/**
 * How many of the signal's own records the batches left out (spans, log lines or metric points): the count for the
 * answer's partial success. For metrics it counts the model's points, so a histogram data point left out counts
 * as up to four, and an exponential histogram or summary data point as one.
 */
export function otlpRejected(kind: OtlpKind, batches: PBatch[]): number {
  let n = 0;
  for (const b of batches) n += b.dropped[RECORD_KIND[kind]] ?? 0;
  return n;
}

// --------------------------------------------------------------------------------------------- the answer

const NOUN: Record<OtlpKind, [string, string]> = { traces: ["span", "spans"], logs: ["log record", "log records"], metrics: ["data point", "data points"] };

/**
 * The Export*ServiceResponse in the request's encoding (protobuf for application/x-protobuf, else JSON). With
 * `rejected` above 0 it holds partial_success with the count (rejected_spans, rejected_log_records or
 * rejected_data_points) and `message`, or an English sentence when none is given; with 0 and a message, a warning
 * (partial_success with only error_message); otherwise it is the empty message (no bytes, or `{}`).
 */
export function otlpResponse(kind: OtlpKind, contentType: string | null, rejected: number, message?: string): { body: Uint8Array; contentType: string } {
  const n = typeof rejected === "number" && Number.isFinite(rejected) && rejected > 0 ? Math.min(Math.floor(rejected), Number.MAX_SAFE_INTEGER) : 0;
  const given = typeof message === "string" ? message.slice(0, 1000) : "";
  const text = given || (n > 0 ? `${n} ${NOUN[kind][n === 1 ? 0 : 1]} not accepted: past this request's limits or not valid` : "");
  const value: Obj = n > 0 || text ? { partialSuccess: { ...(n > 0 ? { [REJECTED_FIELD[kind]]: String(n) } : {}), ...(text ? { errorMessage: text } : {}) } } : {};
  if (otlpEncoding(contentType) === "protobuf") return { body: encodeMessage(OTLP_RESPONSE[kind], value), contentType: "application/x-protobuf" };
  return { body: UTF8_OUT.encode(JSON.stringify(value)), contentType: "application/json" };
}

/**
 * An OTLP/HTTP error answer's body (google.rpc.Status) in the request's encoding: for a 400 (not decodable), 413, 429
 * or 503. OTLP/HTTP does not use the code, so it is written only when given.
 */
export function otlpStatus(contentType: string | null, message: string, code?: number): { body: Uint8Array; contentType: string } {
  const value: Obj = { ...(code !== undefined && Number.isInteger(code) ? { code } : {}), message: String(message).slice(0, 1000) };
  if (otlpEncoding(contentType) === "protobuf") return { body: encodeMessage(RPC_STATUS, value), contentType: "application/x-protobuf" };
  return { body: UTF8_OUT.encode(JSON.stringify(value)), contentType: "application/json" };
}
