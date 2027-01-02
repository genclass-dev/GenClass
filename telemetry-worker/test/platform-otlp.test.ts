// OpenTelemetry ingest (src/platform/otlp.ts) and its protobuf reader (src/platform/protobuf.ts): the wire format
// against hand-written bytes, round trips for traces, logs and metrics, OTLP/JSON in both name styles, the exception
// mapping for five stack formats, the limits, and hostile buffers with a time bound.
import { describe, expect, it } from "vitest";
import { cleanFrames, LIMITS } from "../src/platform/model.js";
import type { PBatch } from "../src/platform/model.js";
import {
  decodeOtlp,
  OTLP_REQUEST,
  OTLP_REQUEST_LIMITS,
  OTLP_RESOURCES_MAX,
  OTLP_SKIPPED,
  otlpEncoding,
  otlpKind,
  otlpRejected,
  otlpResponse,
  otlpStatus,
  otlpToBatches,
  parseExceptionStack,
} from "../src/platform/otlp.js";
import type { OtlpKind } from "../src/platform/otlp.js";
import { decodeMessage, DEPTH_MAX, encodeMessage, fromBase64, ProtoError, ProtoReader, ProtoWriter, toBase64 } from "../src/platform/protobuf.js";
import type { MessageSpec } from "../src/platform/protobuf.js";

const PB = "application/x-protobuf";
const JSON_CT = "application/json";
/** 2023-11-14T22:13:20.500Z: the collector's clock in these tests. */
const NOW = 1_700_000_000_500;
/** 1_700_000_000_000 ms in nanoseconds, and that plus some milliseconds. */
const T0 = "1700000000000000000";
const at = (ms: number): string => (1_700_000_000_000_000_000n + BigInt(ms) * 1_000_000n).toString();

const TRACE = "5b8efff798038103d269b633813fc60c";
const SPAN = "eee19b7ec3c1b174";
const PARENT = "eee19b7ec3c1b173";

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const hexBytes = (h: string): number[] => h.match(/../g)!.map((b) => parseInt(b, 16));
const str = (v: string) => ({ stringValue: v });
const kv = (key: string, value: unknown) => ({ key, value });
const json = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));
const resource = (attrs: Record<string, string>) => ({ attributes: Object.entries(attrs).map(([k, v]) => kv(k, str(v))) });
const pb = (kind: OtlpKind, v: Record<string, unknown>): Uint8Array => encodeMessage(OTLP_REQUEST[kind], v);
/** The payload decoded from protobuf, then mapped. */
const viaProto = (kind: OtlpKind, v: Record<string, unknown>): PBatch[] => otlpToBatches(kind, decodeOtlp(kind, pb(kind, v), PB), NOW);
/** The payload sent as OTLP/JSON, then mapped. */
const viaJson = (kind: OtlpKind, v: unknown): PBatch[] => otlpToBatches(kind, decodeOtlp(kind, json(v), JSON_CT), NOW);

/** A deterministic byte source for the hostile-input tests (xorshift32). */
function rng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x;
  };
}

// --------------------------------------------------------------------------------------------- wire format

describe("protobuf wire format (protobuf.dev encoding guide)", () => {
  it("reads varints of every length, exact to 64 bits", () => {
    const cases: [number[], bigint][] = [
      [[0x00], 0n],
      [[0x01], 1n],
      [[0x7f], 127n],
      [[0x80, 0x01], 128n],
      [[0x96, 0x01], 150n], // the guide's own example
      [[0xac, 0x02], 300n],
      [[0x80, 0x80, 0x80, 0x80, 0x10], 4_294_967_296n],
      [[0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01], 18_446_744_073_709_551_615n],
    ];
    for (const [bytes, value] of cases) {
      const r = new ProtoReader(new Uint8Array(bytes));
      expect(r.uint64()).toBe(value);
      expect(r.done).toBe(true);
      expect(new ProtoWriter().uint64(value).finish()).toEqual(new Uint8Array(bytes));
    }
  });

  it("reads int64 as two's complement and sint32/sint64 as ZigZag", () => {
    const minusOne = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01];
    expect(new ProtoReader(new Uint8Array(minusOne)).int64()).toBe(-1n);
    expect(new ProtoReader(new Uint8Array(minusOne)).int32()).toBe(-1);
    expect(new ProtoWriter().int64(-1n).finish()).toEqual(new Uint8Array(minusOne));
    expect(new ProtoWriter().int32(-1).finish()).toEqual(new Uint8Array(minusOne));
    // ZigZag: 0 -> 0, -1 -> 1, 1 -> 2, -2 -> 3
    expect([0, 1, 2, 3].map((b) => new ProtoReader(new Uint8Array([b])).sint32())).toEqual([0, -1, 1, -2]);
    expect(new ProtoReader(new Uint8Array([0x03])).sint64()).toBe(-2n);
    expect(new ProtoWriter().sint32(-2).finish()).toEqual(new Uint8Array([0x03]));
    expect(new ProtoWriter().sint64(-9_223_372_036_854_775_808n).finish()).toEqual(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]));
  });

  it("keeps a nanosecond time exact (fixed64 little-endian)", () => {
    // 1_700_000_000_000_000_001 is not a double: it must come back digit for digit
    const bytes = new Uint8Array([0x01, 0x00, 0x2a, 0x36, 0xfe, 0x9c, 0x97, 0x17]);
    expect(new ProtoReader(bytes).fixed64()).toBe(1_700_000_000_000_000_001n);
    expect(new ProtoWriter().fixed64(1_700_000_000_000_000_001n).finish()).toEqual(bytes);
  });

  it("rejects groups, field 0, a length past the end and a varint over 10 bytes", () => {
    const bad = [
      [0x0b], // field 1, wire type 3 (start group)
      [0x0c], // field 1, wire type 4 (end group)
      [0x0e], // field 1, wire type 6
      [0x00, 0x00], // field 0
      [0x0a, 0x05, 0x01], // a length of 5 with 1 byte left
      [0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f], // a length of 4 GiB
      [0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01], // 11 bytes
      [0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x02], // a 10th byte past bit 63
      [0x08, 0x80], // a varint cut off
      [0x09, 0x01, 0x02], // a fixed64 cut off
    ];
    const spec: MessageSpec = { name: "M", fields: { 1: { name: "a", type: "uint64" } } };
    for (const b of bad) expect(() => decodeMessage(spec, new Uint8Array(b)), b.join(",")).toThrow(ProtoError);
  });

  it("skips unknown fields of every wire type, and a known field sent with another wire type", () => {
    const spec: MessageSpec = { name: "M", fields: { 1: { name: "a", type: "string" } } };
    const bytes = new Uint8Array([
      ...[0x10, 0x96, 0x01], // field 2 varint 150
      ...[0x19, 1, 2, 3, 4, 5, 6, 7, 8], // field 3 fixed64
      ...[0x22, 0x02, 0xaa, 0xbb], // field 4 bytes
      ...[0x2d, 1, 2, 3, 4], // field 5 fixed32
      ...[0x08, 0x07], // field 1 as a varint: not a string, skipped
      ...[0x0a, 0x02, ...ascii("ok")], // field 1 as a string
    ]);
    expect(decodeMessage(spec, bytes).value).toEqual({ a: "ok" });
  });

  it("reads repeated numbers packed and unpacked, in several runs; a run that ends inside a value is rejected", () => {
    const spec: MessageSpec = { name: "M", fields: { 1: { name: "n", type: "uint32", repeated: true }, 2: { name: "d", type: "double", repeated: true, max: 2 } } };
    const bytes = new Uint8Array([
      ...[0x0a, 0x03, 0x01, 0x96, 0x01], // packed run: 1, 150
      ...[0x08, 0x05], // one unpacked: 5
      ...[0x0a, 0x01, 0x07], // another packed run: 7
      ...[0x12, 0x18, ...new Array(24).fill(0)], // three doubles packed, at most 2 kept
    ]);
    expect(decodeMessage(spec, bytes).value).toEqual({ n: [1, 150, 5, 7], d: [0, 0] });
    expect(() => decodeMessage(spec, new Uint8Array([0x0a, 0x02, 0x96, 0x96]))).toThrow(ProtoError);
  });

  it("lets the last scalar and the last oneof member win, and merges a message sent twice", () => {
    const inner: MessageSpec = { name: "I", fields: { 1: { name: "x", type: "uint32" }, 2: { name: "y", type: "uint32" } } };
    const spec: MessageSpec = {
      name: "M",
      fields: {
        1: { name: "s", type: "string", oneof: "v" },
        2: { name: "i", type: "int64", oneof: "v" },
        3: { name: "m", type: inner },
        4: { name: "u", type: "uint32" },
      },
    };
    const bytes = new Uint8Array([0x0a, 0x01, 0x61, 0x10, 0x05, 0x1a, 0x02, 0x08, 0x01, 0x1a, 0x02, 0x10, 0x02, 0x20, 0x01, 0x20, 0x02]);
    expect(decodeMessage(spec, bytes).value).toEqual({ i: "5", m: { x: 1, y: 2 }, u: 2 });
  });

  it("reads strings as UTF-8, an invalid sequence as U+FFFD", () => {
    const spec: MessageSpec = { name: "M", fields: { 1: { name: "s", type: "string" } } };
    expect(decodeMessage(spec, new Uint8Array([0x0a, 0x04, 0xc3, 0xa9, 0xff, 0x41])).value).toEqual({ s: "é\ufffdA" });
  });

  it("skips messages nested past DEPTH_MAX instead of reading them", () => {
    const node: MessageSpec = { name: "N", fields: {} };
    node.fields[1] = { name: "n", type: node };
    let bytes = new Uint8Array(0);
    for (let i = 0; i < 1000; i++) bytes = new ProtoWriter().tag(1, 2).bytes(bytes).finish();
    const t = performance.now();
    let v: unknown = decodeMessage(node, bytes).value;
    expect(performance.now() - t).toBeLessThan(500);
    let depth = 0;
    while (v && typeof v === "object" && "n" in v) {
      v = (v as { n: unknown }).n;
      depth++;
    }
    expect(depth).toBe(DEPTH_MAX);
  });

  it("stops decoding at the node budget and counts the records past a cap", () => {
    const rec: MessageSpec = { name: "R", fields: { 1: { name: "a", type: "uint32" } } };
    const spec: MessageSpec = { name: "M", fields: { 1: { name: "r", type: rec, repeated: true, record: "spans" } } };
    const w = new ProtoWriter();
    for (let i = 0; i < 10; i++) w.tag(1, 2).bytes(new Uint8Array([0x08, i]));
    const bytes = w.finish();
    const capped = decodeMessage(spec, bytes, { caps: { spans: 4 } });
    expect((capped.value.r as unknown[]).length).toBe(4);
    expect(capped.skipped).toEqual({ spans: 6 });
    const budget = decodeMessage(spec, bytes, { nodes: 6 });
    // each record is one node and its field another: 3 records fit in 6 nodes
    expect((budget.value.r as unknown[]).length).toBe(3);
    expect(budget.skipped).toEqual({ spans: 7 });
  });

  it("drops a record the node budget ran out in, whole, and counts it: a record is never kept with fields missing", () => {
    // R { a: uint32 (1), n: repeated uint32 (2, packed), z: uint32 (3) }: 7 nodes when whole (itself, a, the packed
    // run and its 3 values, z), so 3 records are 21
    const rec: MessageSpec = { name: "R", fields: { 1: { name: "a", type: "uint32" }, 2: { name: "n", type: "uint32", repeated: true }, 3: { name: "z", type: "uint32" } } };
    const spec: MessageSpec = { name: "M", fields: { 1: { name: "r", type: rec, repeated: true, record: "spans" } } };
    const one = new ProtoWriter().tag(1, 0).uint32(1).tag(2, 2).bytes(new Uint8Array([7, 8, 9])).tag(3, 0).uint32(5).finish();
    const w = new ProtoWriter();
    for (let i = 0; i < 3; i++) w.tag(1, 2).bytes(one);
    const bytes = w.finish();
    expect(decodeMessage(spec, bytes).value).toEqual({ r: [0, 1, 2].map(() => ({ a: 1, n: [7, 8, 9], z: 5 })) });
    // every budget that ends inside the second record: the first is kept whole, the second and third are counted
    for (let nodes = 8; nodes < 14; nodes++) {
      const d = decodeMessage(spec, bytes, { nodes });
      expect(d.value.r, `nodes ${nodes}`).toEqual([{ a: 1, n: [7, 8, 9], z: 5 }]);
      expect(d.skipped, `nodes ${nodes}`).toEqual({ spans: 2 });
    }
    // a budget that ends exactly after a record keeps it
    expect((decodeMessage(spec, bytes, { nodes: 14 }).value.r as unknown[]).length).toBe(2);
  });

  it("writes and reads hex and base64 bytes", () => {
    expect(toBase64(new Uint8Array([]))).toBe("");
    expect(toBase64(new Uint8Array([0xfb, 0xff]))).toBe("+/8=");
    expect(toBase64(new Uint8Array(ascii("hello")))).toBe("aGVsbG8=");
    expect([...fromBase64("aGVsbG8=")!]).toEqual(ascii("hello"));
    expect([...fromBase64("-_8")!]).toEqual([0xfb, 0xff]);
    expect(fromBase64("a$b")).toBeUndefined();
  });
});

// --------------------------------------------------------------------------------------------- a request written by hand

/**
 * An ExportTraceServiceRequest written byte by byte from trace.proto, common.proto and resource.proto (field numbers
 * and wire types), not from this repository's encoder: the decoder is checked against the spec.
 */
const handRequest = (): Uint8Array => {
  const kvMethod = [
    ...[0x0a, 0x13, ...ascii("http.request.method")], // KeyValue.key (1, LEN, 19 bytes)
    ...[0x12, 0x05, 0x0a, 0x03, ...ascii("GET")], // KeyValue.value (2, LEN) = AnyValue.string_value (1, LEN)
  ]; // 28 bytes
  const kvStatus = [
    ...[0x0a, 0x19, ...ascii("http.response.status_code")], // key, 25 bytes
    ...[0x12, 0x03, 0x18, 0xf4, 0x03], // AnyValue.int_value (3, VARINT) = 500: 0xf4 0x03
  ]; // 32 bytes
  const kvRoute = [
    ...[0x0a, 0x0a, ...ascii("http.route")], // key, 10 bytes
    ...[0x12, 0x0d, 0x0a, 0x0b, ...ascii("/orders/:id")], // AnyValue.string_value, 11 bytes
  ]; // 27 bytes
  const span = [
    ...[0x0a, 0x10, ...hexBytes(TRACE)], // Span.trace_id (1, LEN, 16 bytes)
    ...[0x12, 0x08, ...hexBytes(SPAN)], // Span.span_id (2, LEN, 8 bytes)
    ...[0x22, 0x08, ...hexBytes(PARENT)], // Span.parent_span_id (4, LEN, 8 bytes)
    ...[0x2a, 0x0b, ...ascii("GET /orders")], // Span.name (5, LEN, 11 bytes)
    ...[0x30, 0x02], // Span.kind (6, VARINT) = SPAN_KIND_SERVER
    ...[0x39, 0x00, 0x00, 0x2a, 0x36, 0xfe, 0x9c, 0x97, 0x17], // start_time_unix_nano (7, I64) = 1_700_000_000_000_000_000
    ...[0x41, 0x80, 0xb2, 0x10, 0x45, 0xfe, 0x9c, 0x97, 0x17], // end_time_unix_nano (8, I64) = 1_700_000_000_250_000_000
    ...[0x4a, 0x1c, ...kvMethod], // Span.attributes (9, LEN, 28 bytes)
    ...[0x4a, 0x20, ...kvStatus], // Span.attributes (9, LEN, 32 bytes)
    ...[0x4a, 0x1b, ...kvRoute], // Span.attributes (9, LEN, 27 bytes)
    ...[0x7a, 0x02, 0x18, 0x02], // Span.status (15, LEN) = Status.code (3, VARINT) STATUS_CODE_ERROR
    ...[0x85, 0x01, 0x01, 0x00, 0x00, 0x00], // Span.flags (16, I32: a two-byte tag) = 1 (sampled)
    ...[0x98, 0x06, 0x2a], // field 99 (VARINT) = 42: not in the spec, skipped
  ]; // 177 bytes
  const scopeSpans = [
    ...[0x0a, 0x05, 0x0a, 0x03, ...ascii("app")], // ScopeSpans.scope (1, LEN) = InstrumentationScope.name (1, LEN)
    ...[0x12, 0xb1, 0x01, ...span], // ScopeSpans.spans (2, LEN, 177 = 0xb1 0x01)
  ]; // 187 bytes
  const res = [
    ...[0x0a, 0x15], // Resource.attributes (1, LEN, 21 bytes)
    ...[0x0a, 0x0c, ...ascii("service.name")], // key, 12 bytes
    ...[0x12, 0x05, 0x0a, 0x03, ...ascii("api")], // value
  ]; // 23 bytes
  const resourceSpans = [
    ...[0x0a, 0x17, ...res], // ResourceSpans.resource (1, LEN, 23 bytes)
    ...[0x12, 0xbb, 0x01, ...scopeSpans], // ResourceSpans.scope_spans (2, LEN, 187 = 0xbb 0x01)
  ]; // 215 bytes
  return new Uint8Array([0x0a, 0xd7, 0x01, ...resourceSpans]); // ExportTraceServiceRequest.resource_spans (1, LEN, 215)
};

describe("OTLP traces: a request written by hand (trace.proto v1.12.0)", () => {
  it("decodes to OTLP/JSON's shape", () => {
    const bytes = handRequest();
    expect(bytes.length).toBe(218);
    expect(decodeOtlp("traces", bytes, PB)).toEqual({
      resourceSpans: [
        {
          resource: { attributes: [kv("service.name", str("api"))] },
          scopeSpans: [
            {
              scope: { name: "app" },
              spans: [
                {
                  traceId: TRACE,
                  spanId: SPAN,
                  parentSpanId: PARENT,
                  name: "GET /orders",
                  kind: 2,
                  startTimeUnixNano: "1700000000000000000",
                  endTimeUnixNano: "1700000000250000000",
                  attributes: [kv("http.request.method", str("GET")), kv("http.response.status_code", { intValue: "500" }), kv("http.route", str("/orders/:id"))],
                  status: { code: 2 },
                  flags: 1,
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("maps to one batch with the span the model keeps", () => {
    const [b, ...rest] = otlpToBatches("traces", decodeOtlp("traces", handRequest(), PB), NOW);
    expect(rest).toEqual([]);
    expect(b).toEqual({
      source: "otlp",
      sdk: null,
      service: "api",
      release: null,
      environment: null,
      platform: null,
      errors: [],
      spans: [
        {
          traceId: TRACE,
          spanId: SPAN,
          parentId: PARENT,
          name: "GET /orders/:id",
          kind: "server",
          op: "http",
          start: 1_700_000_000_000,
          ms: 250,
          status: "error",
          service: "api",
          attrs: { method: "GET", status: 500, route: "/orders/:id" },
        },
      ],
      logs: [],
      metrics: [],
      checkins: [],
      sessions: [],
      vitals: [],
      dropped: {},
    });
  });

  it("answers in the request's encoding, the partial success written byte by byte", () => {
    // ExportTraceServiceResponse.partial_success (1, LEN, 5) { rejected_spans (1, VARINT) 3, error_message (2, LEN) "x" }
    expect(otlpResponse("traces", PB, 3, "x")).toEqual({ body: new Uint8Array([0x0a, 0x05, 0x08, 0x03, 0x12, 0x01, 0x78]), contentType: PB });
    // the empty message is no bytes in protobuf and {} in JSON
    expect(otlpResponse("logs", PB, 0).body).toEqual(new Uint8Array([]));
    expect(new TextDecoder().decode(otlpResponse("metrics", JSON_CT, 0).body)).toBe("{}");
    expect(JSON.parse(new TextDecoder().decode(otlpResponse("logs", "application/json; charset=utf-8", 2).body))).toEqual({
      partialSuccess: { rejectedLogRecords: "2", errorMessage: "2 log records not accepted: past this request's limits or not valid" },
    });
    expect(JSON.parse(new TextDecoder().decode(otlpResponse("metrics", JSON_CT, 1).body))).toEqual({
      partialSuccess: { rejectedDataPoints: "1", errorMessage: "1 data point not accepted: past this request's limits or not valid" },
    });
    // a warning: nothing rejected, a message (allowed by the OTLP spec)
    expect(JSON.parse(new TextDecoder().decode(otlpResponse("traces", JSON_CT, 0, "slow down").body))).toEqual({ partialSuccess: { errorMessage: "slow down" } });
    // hostile counts are not written
    expect(otlpResponse("traces", PB, Number.NaN).body).toEqual(new Uint8Array([]));
    expect(otlpResponse("traces", PB, -4).body).toEqual(new Uint8Array([]));
    // google.rpc.Status: message (2, LEN)
    expect(otlpStatus(PB, "bad").body).toEqual(new Uint8Array([0x12, 0x03, ...ascii("bad")]));
    expect(JSON.parse(new TextDecoder().decode(otlpStatus(JSON_CT, "bad", 3).body))).toEqual({ code: 3, message: "bad" });
  });

  it("names the paths and encodings", () => {
    expect(otlpKind("/v1/traces")).toBe("traces");
    expect(otlpKind("/v1/logs/")).toBe("logs");
    expect(otlpKind("/api/v1/otlp/v1/metrics")).toBe("metrics");
    expect(otlpKind("/v1/profiles")).toBeNull();
    expect(otlpKind("/v1/traces/x")).toBeNull();
    expect(otlpEncoding("application/x-protobuf")).toBe("protobuf");
    expect(otlpEncoding("Application/JSON; charset=utf-8")).toBe("json");
    expect(otlpEncoding("text/plain")).toBeNull();
    expect(otlpEncoding(null)).toBeNull();
    expect(decodeOtlp("traces", json({}), "text/plain")).toBeNull();
    expect(decodeOtlp("traces", json({}), null)).toBeNull();
  });
});

// --------------------------------------------------------------------------------------------- round trips

const traceRequest = () => ({
  resourceSpans: [
    {
      resource: resource({ "service.name": "checkout", "service.version": "2.4.1", "deployment.environment.name": "production", "telemetry.sdk.language": "nodejs", "telemetry.sdk.name": "opentelemetry", "telemetry.sdk.version": "1.28.0" }),
      scopeSpans: [
        {
          scope: { name: "@opentelemetry/instrumentation-pg", version: "0.45.0" },
          spans: [
            {
              traceId: TRACE,
              spanId: SPAN,
              parentSpanId: PARENT,
              name: "SELECT shop",
              kind: 3,
              startTimeUnixNano: at(10),
              endTimeUnixNano: at(42),
              attributes: [kv("db.system", str("postgresql")), kv("db.statement", str("SELECT * FROM orders WHERE id = 42 AND email = 'a@b.co'")), kv("db.response.returned_rows", { intValue: "3" })],
              links: [{ traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" }],
              status: {},
            },
            {
              traceId: TRACE,
              spanId: PARENT,
              name: "publish orders",
              kind: 4,
              startTimeUnixNano: T0,
              endTimeUnixNano: at(60),
              attributes: [kv("messaging.system", str("kafka")), kv("messaging.destination.name", str("orders")), kv("ratio", { doubleValue: 0.5 }), kv("ok", { boolValue: true }), kv("raw", { bytesValue: "AAEC" }), kv("list", { arrayValue: { values: [str("a"), { intValue: "-7" }] } }), kv("map", { kvlistValue: { values: [kv("k", str("v"))] } })],
              events: [
                {
                  timeUnixNano: at(55),
                  name: "exception",
                  attributes: [
                    kv("exception.type", str("TypeError")),
                    kv("exception.message", str("Cannot read properties of undefined (reading 'id')")),
                    kv("exception.stacktrace", str("TypeError: Cannot read properties of undefined (reading 'id')\n    at publish (/srv/app/src/queue.js:12:15)\n    at run (/srv/app/node_modules/kafkajs/src/producer.js:95:5)")),
                    kv("exception.escaped", { boolValue: true }),
                  ],
                },
                { timeUnixNano: at(56), name: "retry" },
              ],
              status: { code: 2, message: "boom" },
            },
          ],
        },
      ],
    },
  ],
});

const logsRequest = () => ({
  resourceLogs: [
    {
      resource: resource({ "service.name": "worker", "telemetry.sdk.language": "python" }),
      scopeLogs: [
        {
          scope: { name: "app.jobs" },
          logRecords: [
            { timeUnixNano: at(1), severityNumber: 9, severityText: "INFO", body: str("job started"), attributes: [kv("job", str("nightly")), kv("attempt", { intValue: "2" })], traceId: TRACE, spanId: SPAN },
            { observedTimeUnixNano: at(2), severityNumber: 13, body: { kvlistValue: { values: [kv("a", { intValue: "1" }), kv("b", str("x"))] } } },
            { timeUnixNano: at(3), severityText: "WARN", body: { intValue: "42" } },
            {
              timeUnixNano: at(4),
              severityNumber: 17,
              body: str("charge failed"),
              attributes: [
                kv("http.route", str("/pay/{id}")),
                kv("exception.type", str("ValueError")),
                kv("exception.message", str("card declined")),
                kv("exception.stacktrace", str('Traceback (most recent call last):\n  File "/srv/app/pay.py", line 7, in charge\n    raise ValueError("card declined")\nValueError: card declined')),
              ],
              traceId: TRACE,
              spanId: SPAN,
              eventName: "payment.exception",
            },
          ],
        },
      ],
    },
  ],
});

const metricsRequest = () => ({
  resourceMetrics: [
    {
      resource: resource({ "service.name": "api", "deployment.environment": "staging" }),
      scopeMetrics: [
        {
          scope: { name: "meter" },
          metrics: [
            { name: "queue.depth", unit: "{item}", gauge: { dataPoints: [{ timeUnixNano: at(1), asDouble: 0.5, attributes: [kv("queue", str("emails"))] }] } },
            { name: "http.requests", unit: "{request}", sum: { aggregationTemporality: 1, isMonotonic: true, dataPoints: [{ timeUnixNano: at(1), asInt: "7", attributes: [kv("code", { intValue: "200" })] }] } },
            { name: "process.cpu.time", unit: "s", sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [{ startTimeUnixNano: T0, timeUnixNano: at(1), asDouble: 12.5 }] } },
            {
              name: "http.server.request.duration",
              unit: "s",
              histogram: {
                aggregationTemporality: 1,
                dataPoints: [
                  { timeUnixNano: at(1), count: "4", sum: 10.5, bucketCounts: ["1", "3"], explicitBounds: [1], min: 1, max: 5, attributes: [kv("route", str("/orders"))] },
                  { timeUnixNano: at(1), flags: 1 },
                ],
              },
            },
            { name: "db.wait", unit: "ms", histogram: { aggregationTemporality: 2, dataPoints: [{ timeUnixNano: at(1), count: "9", sum: 3 }] } },
            { name: "latency.exp", exponentialHistogram: { aggregationTemporality: 1, dataPoints: [{ count: "2", scale: -1, positive: { offset: -2, bucketCounts: ["1", "1"] } }, { count: "1" }] } },
            { name: "latency.summary", summary: { dataPoints: [{ count: "3", sum: 9, quantileValues: [{ quantile: 0.5, value: 3 }] }] } },
          ],
        },
      ],
    },
  ],
});

describe("OTLP round trips: the writer's bytes decode to the same object and the same records as the JSON", () => {
  for (const [kind, make] of [
    ["traces", traceRequest],
    ["logs", logsRequest],
    ["metrics", metricsRequest],
  ] as const) {
    it(`${kind}: protobuf and JSON give the same object and the same batches`, () => {
      const req = make() as Record<string, unknown>;
      expect(decodeOtlp(kind, pb(kind, req), PB)).toEqual(req);
      expect(viaProto(kind, req)).toEqual(viaJson(kind, req));
    });
  }

  it("traces: spans, the link, the op, the resource's header and the exception event", () => {
    const [b] = viaProto("traces", traceRequest());
    expect(b!).toMatchObject({ source: "otlp", sdk: "opentelemetry/1.28.0", service: "checkout", release: "2.4.1", environment: "production", platform: "nodejs", dropped: {} });
    expect(b!.spans).toEqual([
      {
        traceId: TRACE,
        spanId: SPAN,
        parentId: PARENT,
        link: { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331" },
        name: "SELECT * FROM orders WHERE id = ? AND email = ?",
        kind: "client",
        op: "db",
        start: 1_700_000_000_010,
        ms: 32,
        status: "ok",
        service: "checkout",
        attrs: { db: "postgresql", "db.query": "SELECT * FROM orders WHERE id = ? AND email = ?", rows: 3 },
      },
      {
        traceId: TRACE,
        spanId: PARENT,
        name: "publish orders",
        kind: "producer",
        op: "queue",
        start: 1_700_000_000_000,
        ms: 60,
        status: "error",
        service: "checkout",
        attrs: { "msg.system": "kafka", "msg.dest": "orders" },
      },
    ]);
    expect(b!.errors).toEqual([
      {
        type: "TypeError",
        message: "Cannot read properties of undefined (reading 'id')",
        level: "error",
        handled: false,
        frames: cleanFrames([
          { fn: "run", file: "/srv/app/node_modules/kafkajs/src/producer.js", line: 95, col: 5 },
          { fn: "publish", file: "/srv/app/src/queue.js", line: 12, col: 15, app: true },
        ]),
        ts: 1_700_000_000_055,
        traceId: TRACE,
        spanId: PARENT,
      },
    ]);
  });

  it("logs: levels from the number or the text, bodies of every kind, and an exception log as an error too", () => {
    const [b] = viaProto("logs", logsRequest());
    expect(b!.logs).toEqual([
      { ts: 1_700_000_000_001, level: "info", body: "job started", attrs: { job: "nightly", attempt: 2 }, traceId: TRACE, spanId: SPAN },
      { ts: 1_700_000_000_002, level: "warning", body: '{"a":1,"b":"x"}' },
      { ts: 1_700_000_000_003, level: "warning", body: "42" },
      {
        ts: 1_700_000_000_004,
        level: "error",
        body: "charge failed",
        attrs: { "http.route": "/pay/{id}", "exception.type": "ValueError", "exception.message": "card declined" },
        traceId: TRACE,
        spanId: SPAN,
      },
    ]);
    expect(b!.errors).toEqual([
      { type: "ValueError", message: "card declined", level: "error", handled: true, frames: [{ fn: "charge", file: "srv/app/pay.py", line: 7, app: true }], ts: 1_700_000_000_004, route: "/pay/{id}", traceId: TRACE, spanId: SPAN },
    ]);
  });

  it("metrics: gauges, delta and cumulative sums, histograms as count, sum, min and max; the rest counted", () => {
    const [b] = viaProto("metrics", metricsRequest());
    const ts = 1_700_000_000_001;
    expect(b!.metrics).toEqual([
      { name: "queue.depth", type: "gauge", value: 0.5, unit: "{item}", tags: { queue: "emails" }, ts },
      { name: "http.requests", type: "counter", value: 7, unit: "{request}", tags: { code: "200" }, ts },
      { name: "process.cpu.time", type: "gauge", value: 12.5, unit: "s", ts },
      { name: "http.server.request.duration.count", type: "counter", value: 4, tags: { route: "/orders" }, ts },
      { name: "http.server.request.duration.sum", type: "counter", value: 10.5, unit: "s", tags: { route: "/orders" }, ts },
      { name: "http.server.request.duration.min", type: "gauge", value: 1, unit: "s", tags: { route: "/orders" }, ts },
      { name: "http.server.request.duration.max", type: "gauge", value: 5, unit: "s", tags: { route: "/orders" }, ts },
      { name: "db.wait.count", type: "gauge", value: 9, ts },
      { name: "db.wait.sum", type: "gauge", value: 3, unit: "ms", ts },
    ]);
    // two exponential histogram points and one summary point; the point with no recorded value is passed over
    expect(b!.dropped).toEqual({ metrics: 3 });
    expect(otlpRejected("metrics", [b!])).toBe(3);
  });
});

// --------------------------------------------------------------------------------------------- JSON name styles

/** The same payload as a lenient sender writes it: snake_case names, enums by name, 64-bit values as numbers. */
function snakeCase(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(snakeCase);
  if (v === null || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const key = k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    let val = snakeCase(x);
    if (k === "kind" && typeof x === "number") val = ["SPAN_KIND_UNSPECIFIED", "SPAN_KIND_INTERNAL", "SPAN_KIND_SERVER", "SPAN_KIND_CLIENT", "SPAN_KIND_PRODUCER", "SPAN_KIND_CONSUMER"][x];
    if (k === "code" && typeof x === "number") val = ["STATUS_CODE_UNSET", "STATUS_CODE_OK", "STATUS_CODE_ERROR"][x];
    if (k === "severityNumber" && typeof x === "number") val = x === 9 ? "SEVERITY_NUMBER_INFO" : x === 13 ? "SEVERITY_NUMBER_WARN" : "SEVERITY_NUMBER_ERROR";
    if (k === "aggregationTemporality" && typeof x === "number") val = x === 1 ? "AGGREGATION_TEMPORALITY_DELTA" : "AGGREGATION_TEMPORALITY_CUMULATIVE";
    if (/UnixNano$|^count$|^asInt$|^intValue$/.test(k) && typeof x === "string") val = Number(x);
    out[key] = val;
  }
  return out;
}

describe("OTLP/JSON: both name styles, enums as names or numbers, 64-bit values as strings or numbers", () => {
  for (const [kind, make] of [
    ["traces", traceRequest],
    ["logs", logsRequest],
    ["metrics", metricsRequest],
  ] as const) {
    it(`${kind}: snake_case with named enums and number times gives the same records`, () => {
      const camel = viaJson(kind, make());
      const snake = viaJson(kind, snakeCase(make()));
      // times sent as numbers lose a little below the millisecond (a double holds 15 to 16 digits)
      const round = (bs: PBatch[]) =>
        JSON.parse(JSON.stringify(bs), (k, v) => ((k === "ts" || k === "start" || k === "ms") && typeof v === "number" ? Math.round(v) : v)) as PBatch[];
      expect(round(snake)).toEqual(round(camel));
      expect(snake[0]![kind === "traces" ? "spans" : kind === "logs" ? "logs" : "metrics"].length).toBeGreaterThan(0);
    });
  }

  it("reads ids sent as base64 (proto3 JSON's default for bytes) as hex", () => {
    const b64 = (h: string) => toBase64(new Uint8Array(hexBytes(h)));
    const req = { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: b64(TRACE), spanId: b64(SPAN), parentSpanId: b64(PARENT), name: "job", startTimeUnixNano: T0 }] }] }] };
    expect(viaJson("traces", req)[0]!.spans[0]).toMatchObject({ traceId: TRACE, spanId: SPAN, parentId: PARENT, kind: "internal" });
    // upper-case hex too
    const upper = { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: TRACE.toUpperCase(), spanId: SPAN.toUpperCase(), name: "job" }] }] }] };
    expect(viaJson("traces", upper)[0]!.spans[0]).toMatchObject({ traceId: TRACE, spanId: SPAN, start: NOW });
    // unpadded base64 of 16 bytes (22 characters) is still read
    const unpadded = { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: b64(TRACE).replace(/=+$/, ""), spanId: b64(SPAN).replace(/=+$/, ""), name: "job" }] }] }] };
    expect(viaJson("traces", unpadded)[0]!.spans[0]).toMatchObject({ traceId: TRACE, spanId: SPAN });
  });

  it("never reads an id of the wrong size as base64: an 11-byte trace id is not valid, in protobuf or in JSON", () => {
    // Span.trace_id (1, LEN) of 11 bytes is 22 hex characters once decoded, the length of unpadded base64 of 16 bytes
    const span = new ProtoWriter().tag(1, 2).bytes(new Uint8Array(11).fill(0xab)).tag(2, 2).bytes(new Uint8Array(hexBytes(SPAN))).tag(5, 2).string("x").finish();
    const body = new ProtoWriter().tag(1, 2).bytes(new ProtoWriter().tag(2, 2).bytes(new ProtoWriter().tag(2, 2).bytes(span).finish()).finish()).finish();
    const [p] = otlpToBatches("traces", decodeOtlp("traces", body, PB), NOW);
    expect(p!.spans).toEqual([]);
    expect(p!.dropped).toEqual({ spans: 1 });
    // a span id of 6 bytes (12 hex characters, the length of padded base64 of 8) and a log's 11-byte trace id
    const [j] = viaJson("traces", { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "ab".repeat(11), spanId: SPAN, name: "x" }, { traceId: TRACE, spanId: "cd".repeat(6), name: "y" }] }] }] });
    expect(j!.spans).toEqual([]);
    expect(j!.dropped).toEqual({ spans: 2 });
    const [l] = viaJson("logs", { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: str("x"), traceId: "ab".repeat(11), spanId: SPAN }] }] }] });
    expect(l!.logs[0]).toEqual({ ts: NOW, level: "info", body: "x" });
  });

  it("ignores unknown names and nulls", () => {
    const req = { resourceSpans: [{ schemaUrl: "x", whatever: 1, resource: null, scopeSpans: [{ spans: [{ traceId: TRACE, spanId: SPAN, name: "a", kind: null, status: null, future: { x: 1 } }] }] }] };
    expect(viaJson("traces", req)[0]!.spans).toEqual([{ traceId: TRACE, spanId: SPAN, name: "a", kind: "internal", start: NOW, ms: 0, status: "ok" }]);
  });
});

// --------------------------------------------------------------------------------------------- exception stacks

/** A trace with one span that has one exception event; the resource names the SDK's language. */
const exceptionTrace = (stack: string, language: string, extra: unknown[] = []) => ({
  resourceSpans: [
    {
      resource: resource({ "service.name": "svc", "telemetry.sdk.language": language }),
      scopeSpans: [
        {
          spans: [
            {
              traceId: TRACE,
              spanId: SPAN,
              name: "GET /orders/{id}",
              kind: 2,
              startTimeUnixNano: T0,
              endTimeUnixNano: at(5),
              attributes: [kv("http.request.method", str("GET")), kv("http.route", str("/orders/{id}"))],
              events: [{ timeUnixNano: at(3), name: "exception", attributes: [kv("exception.type", str("Boom")), kv("exception.message", str("it broke")), kv("exception.stacktrace", str(stack)), ...extra] }],
            },
          ],
        },
      ],
    },
  ],
});

describe("OTLP exceptions: span events named exception become errors, five stack formats", () => {
  it("JavaScript (V8)", () => {
    const stack = [
      "TypeError: Cannot read properties of undefined (reading 'id')",
      "    at getOrder (/srv/app/src/orders.js:12:15)",
      "    at Layer.handle [as handle_request] (/srv/app/node_modules/express/lib/router/layer.js:95:5)",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
    ].join("\n");
    expect(parseExceptionStack(stack, "nodejs")).toEqual([
      { fn: "process.processTicksAndRejections", file: "node:internal/process/task_queues", line: 95, col: 5 },
      { fn: "Layer.handle", file: "/srv/app/node_modules/express/lib/router/layer.js", line: 95, col: 5 },
      { fn: "getOrder", file: "/srv/app/src/orders.js", line: 12, col: 15, app: true },
    ]);
    const [b] = viaProto("traces", exceptionTrace(stack, "nodejs"));
    expect(b!.errors).toEqual([
      {
        type: "Boom",
        message: "it broke",
        level: "error",
        handled: true,
        frames: cleanFrames(parseExceptionStack(stack, "nodejs")),
        ts: 1_700_000_000_003,
        route: "/orders/{id}",
        traceId: TRACE,
        spanId: SPAN,
      },
    ]);
  });

  it("JavaScript (Firefox and Safari)", () => {
    expect(parseExceptionStack("load@https://shop.example.com/assets/app-1a2b.js:3:14\n@https://shop.example.com/assets/app-1a2b.js:9:1", "webjs")).toEqual([
      { file: "https://shop.example.com/assets/app-1a2b.js", line: 9, col: 1, app: true },
      { fn: "load", file: "https://shop.example.com/assets/app-1a2b.js", line: 3, col: 14, app: true },
    ]);
  });

  it("Python, the last of chained tracebacks, read from the end", () => {
    const stack = [
      "Traceback (most recent call last):",
      '  File "/srv/app/db.py", line 3, in connect',
      "    raise OSError()",
      "OSError",
      "",
      "During handling of the above exception, another exception occurred:",
      "",
      "Traceback (most recent call last):",
      '  File "/srv/app/.venv/lib/python3.12/site-packages/flask/app.py", line 1473, in wsgi_app',
      "    response = self.full_dispatch_request()",
      '  File "/srv/app/orders.py", line 42, in get_order',
      "    return ORDERS[order_id]",
      "           ~~~~~~^^^^^^^^^^",
      "KeyError: 'abc'",
    ].join("\n");
    expect(parseExceptionStack(stack, "python")).toEqual([
      { fn: "wsgi_app", file: "/srv/app/.venv/lib/python3.12/site-packages/flask/app.py", line: 1473 },
      { fn: "get_order", file: "/srv/app/orders.py", line: 42, app: true },
    ]);
    // the text alone tells it is Python, whatever the resource says
    expect(parseExceptionStack(stack, "go")).toHaveLength(2);
    // a traceback longer than the lines read keeps its end, where the frame that raised stands
    const deep = ["Traceback (most recent call last):", ...Array.from({ length: 500 }, (_, i) => `  File "/srv/app/r.py", line ${i + 1}, in f${i}\n    f()`), "RecursionError: x"].join("\n");
    const frames = parseExceptionStack(deep, "python");
    expect(frames.at(-1)).toEqual({ fn: "f499", file: "/srv/app/r.py", line: 500, app: true });
    expect(frames.length).toBeLessThanOrEqual(200);
    const [b] = viaProto("traces", exceptionTrace(stack, "python"));
    expect(b!.errors[0]!.frames).toEqual([
      { fn: "wsgi_app", file: "python3.12/site-packages/flask/app.py", line: 1473 },
      { fn: "get_order", file: "srv/app/orders.py", line: 42, app: true },
    ]);
  });

  it("Java, the thrown exception's frames before Caused by", () => {
    const stack = [
      "java.lang.IllegalStateException: order missing",
      "\tat com.shop.orders.OrderService.load(OrderService.java:88)",
      "\tat com.shop.orders.OrderController.get(OrderController.java:31)",
      "\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)",
      "\tat org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:885)",
      "\tat app//com.shop.Main$1.run(Main.kt)",
      "\tat java.base/java.lang.Thread.run(Native Method)",
      "Caused by: java.sql.SQLException: timeout",
      "\tat org.postgresql.Driver.connect(Driver.java:12)",
      "\t... 4 more",
    ].join("\n");
    const expected = [
      { fn: "java.lang.Thread.run" },
      { fn: "com.shop.Main$1.run", file: "Main.kt", app: true },
      { fn: "org.springframework.web.servlet.FrameworkServlet.service", file: "FrameworkServlet.java", line: 885 },
      { fn: "jdk.internal.reflect.DirectMethodHandleAccessor.invoke", file: "DirectMethodHandleAccessor.java", line: 103 },
      { fn: "com.shop.orders.OrderController.get", file: "OrderController.java", line: 31, app: true },
      { fn: "com.shop.orders.OrderService.load", file: "OrderService.java", line: 88, app: true },
    ];
    expect(parseExceptionStack(stack, "java")).toEqual(expected);
    expect(parseExceptionStack(stack, undefined)).toEqual(expected);
    const [b] = viaProto("traces", exceptionTrace(stack, "java"));
    expect(b!.errors[0]!.frames).toEqual(expected);
  });

  it("Go, the panicking goroutine only", () => {
    const stack = [
      "goroutine 1 [running]:",
      "runtime/debug.Stack()",
      "\t/usr/local/go/src/runtime/debug/stack.go:26 +0x5e",
      "main.(*Server).handleOrder(0xc000010000, {0x1029f60, 0xc0000a0000})",
      "\t/srv/shop/server.go:57 +0x1d",
      "github.com/acme/kit/mw.Wrap.func1(...)",
      "\t/root/go/pkg/mod/github.com/acme/kit@v1.2.0/mw/wrap.go:14",
      "created by main.main in goroutine 1",
      "\t/srv/shop/main.go:12 +0x25",
      "",
      "goroutine 7 [select]:",
      "net/http.(*conn).serve(...)",
      "\t/usr/local/go/src/net/http/server.go:2000 +0x1",
    ].join("\n");
    const expected = [
      { fn: "main.main", file: "/srv/shop/main.go", line: 12, app: true },
      { fn: "github.com/acme/kit/mw.Wrap.func1", file: "/root/go/pkg/mod/github.com/acme/kit@v1.2.0/mw/wrap.go", line: 14 },
      { fn: "main.(*Server).handleOrder", file: "/srv/shop/server.go", line: 57, app: true },
      { fn: "runtime/debug.Stack", file: "/usr/local/go/src/runtime/debug/stack.go", line: 26 },
    ];
    expect(parseExceptionStack(stack, "go")).toEqual(expected);
    expect(parseExceptionStack(stack, null)).toEqual(expected);
    const [b] = viaProto("traces", exceptionTrace(stack, "go"));
    expect(b!.errors[0]!.frames.map((f) => [f.fn, f.line, f.app ?? false])).toEqual([
      ["main.main", 12, true],
      ["github.com/acme/kit/mw.Wrap.func1", 14, false],
      ["main.(*Server).handleOrder", 57, true],
      ["runtime/debug.Stack", 26, false],
    ]);
  });

  it(".NET, the outer exception's frames after the inner exception's", () => {
    const stack = [
      "System.InvalidOperationException: Order missing",
      " ---> System.TimeoutException: db timeout",
      "   at Shop.Data.Db.Query(String sql) in /src/Shop/Data/Db.cs:line 20",
      "   --- End of inner exception stack trace ---",
      "   at Shop.Orders.OrderService.Load(Int32 id) in /src/Shop/Orders/OrderService.cs:line 42",
      "   at Shop.Api.OrdersController.Get(Int32 id) in C:\\src\\Shop\\Api\\OrdersController.cs:Zeile 17",
      "   at Microsoft.AspNetCore.Mvc.Infrastructure.ActionMethodExecutor.Execute(IActionResultTypeMapper mapper, ObjectMethodExecutor executor)",
      "--- End of stack trace from previous location ---",
      "   at System.Threading.Tasks.Task.Execute()",
    ].join("\n");
    const expected = [
      { fn: "System.Threading.Tasks.Task.Execute" },
      { fn: "Microsoft.AspNetCore.Mvc.Infrastructure.ActionMethodExecutor.Execute" },
      { fn: "Shop.Api.OrdersController.Get", file: "C:\\src\\Shop\\Api\\OrdersController.cs", line: 17, app: true },
      { fn: "Shop.Orders.OrderService.Load", file: "/src/Shop/Orders/OrderService.cs", line: 42, app: true },
    ];
    expect(parseExceptionStack(stack, "dotnet")).toEqual(expected);
    expect(parseExceptionStack(stack)).toEqual(expected);
    const [b] = viaProto("traces", exceptionTrace(stack, "dotnet"));
    expect(b!.errors[0]!.frames.map((f) => [f.fn, f.line ?? null, f.app ?? false])).toEqual([
      ["System.Threading.Tasks.Task.Execute", null, false],
      ["Microsoft.AspNetCore.Mvc.Infrastructure.ActionMethodExecutor.Execute", null, false],
      ["Shop.Api.OrdersController.Get", 17, true],
      ["Shop.Orders.OrderService.Load", 42, true],
    ]);
  });

  it("an escaped exception is unhandled; text that is no stack gives no frames; an event with no type or message is dropped", () => {
    const [b] = viaProto("traces", exceptionTrace("just words\nmore words", "nodejs", [kv("exception.escaped", str("true"))]));
    expect(b!.errors[0]).toMatchObject({ type: "Boom", handled: false, frames: [] });
    for (const junk of ["", "   ", "at", "File \"", "goroutine 1 [running]:\n", "\u0000\u0001", "at x(y", "at ) in :line "]) expect(parseExceptionStack(junk, "go")).toEqual([]);
    expect(parseExceptionStack(42)).toEqual([]);
    const empty = { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: TRACE, spanId: SPAN, name: "a", events: [{ name: "exception", attributes: [kv("exception.stacktrace", str("at a (b.js:1:2)"))] }] }] }] }] };
    const [c] = viaJson("traces", empty);
    expect(c!.errors).toEqual([]);
    expect(c!.dropped).toEqual({ errors: 1 });
  });

  it("reads the worst stack texts in bounded time", () => {
    const worst = [
      "at ".repeat(400_000),
      `${"(".repeat(200_000)}${")".repeat(200_000)}`,
      `  File "${'"'.repeat(1_000_000)}`,
      ` at a(${" in ".repeat(300_000)}`,
      "goroutine 1 [running]:\n" + "f()\n\t/x.go:1 +0x1\n".repeat(100_000),
      `Traceback (most recent call last):\n${'  File "/a.py", line 1, in f\n'.repeat(100_000)}`,
      `x\n${"\tat a.b(C.java:1)\n".repeat(100_000)}`,
      ":".repeat(2_000_000),
      "\n".repeat(2_000_000),
    ];
    for (const s of worst) {
      for (const language of ["nodejs", "python", "java", "go", "dotnet", undefined]) {
        const t = performance.now();
        const frames = parseExceptionStack(s, language);
        expect(performance.now() - t, `${language} ${s.slice(0, 30)}`).toBeLessThan(250);
        expect(frames.length).toBeLessThanOrEqual(200);
      }
    }
  });
});

// --------------------------------------------------------------------------------------------- limits

const spansOf = (n: number, offset = 0, events = false) =>
  Array.from({ length: n }, (_, i) => ({
    traceId: TRACE,
    spanId: (i + offset + 1).toString(16).padStart(16, "0"),
    name: `s${i}`,
    startTimeUnixNano: T0,
    ...(events ? { events: [{ name: "exception", attributes: [kv("exception.type", str("E"))] }] } : {}),
  }));

describe("OTLP limits: 20 resources, 4 times LIMITS across them, LIMITS per batch; the rest counted", () => {
  it("maps at most OTLP_RESOURCES_MAX resources with records and counts the records of the rest", () => {
    const req = {
      resourceSpans: [
        { resource: resource({ "service.name": "empty" }), scopeSpans: [] },
        ...Array.from({ length: 25 }, (_, i) => ({ resource: resource({ "service.name": `svc${i}` }), scopeSpans: [{ spans: spansOf(2, i * 2) }] })),
      ],
    };
    const batches = viaProto("traces", req);
    expect(batches).toHaveLength(OTLP_RESOURCES_MAX);
    expect(batches[0]!.service).toBe("svc0");
    expect(batches.reduce((n, b) => n + b.spans.length, 0)).toBe(40);
    expect(batches.at(-1)!.dropped).toEqual({ spans: 10 });
    expect(otlpRejected("traces", batches)).toBe(10);
  });

  it("keeps LIMITS per batch and 4 times LIMITS per request", () => {
    const one = viaJson("traces", { resourceSpans: [{ scopeSpans: [{ spans: spansOf(LIMITS.spans + 100) }] }] });
    expect(one[0]!.spans).toHaveLength(LIMITS.spans);
    expect(one[0]!.dropped).toEqual({ spans: 100 });
    const five = viaJson("traces", { resourceSpans: Array.from({ length: 5 }, (_, i) => ({ scopeSpans: [{ spans: spansOf(LIMITS.spans, i * LIMITS.spans) }] })) });
    expect(five.map((b) => b.spans.length)).toEqual([500, 500, 500, 500, 0]);
    expect(five[4]!.dropped).toEqual({ spans: LIMITS.spans });
    expect(five.reduce((n, b) => n + b.spans.length, 0)).toBe(OTLP_REQUEST_LIMITS.spans);
    // errors from exception events: LIMITS.errors per batch
    const errs = viaJson("traces", { resourceSpans: [{ scopeSpans: [{ spans: spansOf(100, 0, true) }] }] });
    expect(errs[0]!.errors).toHaveLength(LIMITS.errors);
    expect(errs[0]!.dropped).toEqual({ errors: 100 - LIMITS.errors });
    expect(otlpRejected("traces", errs)).toBe(0);
  });

  it("counts records the protobuf decoder skipped past its caps", () => {
    const n = OTLP_REQUEST_LIMITS.spans + 100;
    const decoded = decodeOtlp("traces", pb("traces", { resourceSpans: [{ scopeSpans: [{ spans: spansOf(n) }] }] }), PB);
    expect((decoded as Record<symbol, unknown>)[OTLP_SKIPPED]).toEqual({ spans: 100 });
    const batches = otlpToBatches("traces", decoded, NOW);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.spans).toHaveLength(LIMITS.spans);
    expect(otlpRejected("traces", batches)).toBe(n - LIMITS.spans);
    // a JSON body cannot set the count
    const forged = JSON.parse(JSON.stringify({ resourceSpans: [] })) as Record<string | symbol, unknown>;
    expect(otlpToBatches("traces", forged, NOW)).toEqual([]);
  });

  it("logs and metrics follow the same limits", () => {
    const logs = Array.from({ length: LIMITS.logs + 7 }, (_, i) => ({ body: str(`line ${i}`) }));
    const [l] = viaProto("logs", { resourceLogs: [{ scopeLogs: [{ logRecords: logs }] }] });
    expect(l!.logs).toHaveLength(LIMITS.logs);
    expect(otlpRejected("logs", [l!])).toBe(7);
    const points = Array.from({ length: LIMITS.metrics + 3 }, (_, i) => ({ asInt: String(i) }));
    const [m] = viaProto("metrics", { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "n", gauge: { dataPoints: points } }] }] }] });
    expect(m!.metrics).toHaveLength(LIMITS.metrics);
    expect(otlpRejected("metrics", [m!])).toBe(3);
  });

  it("counts what is not valid", () => {
    const req = {
      resourceSpans: [{ scopeSpans: [{ spans: [null, 1, "x", { traceId: {}, spanId: SPAN, name: "a" }, { traceId: "0".repeat(32), spanId: SPAN, name: "a" }, { traceId: TRACE, spanId: SPAN }, { traceId: TRACE, spanId: SPAN, name: "ok" }] }] }],
    };
    const [b] = viaJson("traces", req);
    expect(b!.spans.map((s) => s.name)).toEqual(["ok"]);
    expect(b!.dropped).toEqual({ spans: 6 });
    // a log with an empty body but an exception is shown by the exception; one with an event name by that
    const [e] = viaJson("logs", {
      resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: str(""), attributes: [kv("exception.type", str("E")), kv("exception.message", str("m"))] }, { eventName: "session.start" }] }] }],
    });
    expect(e!.logs.map((x) => x.body)).toEqual(["E: m", "session.start"]);
    expect(e!.errors).toHaveLength(1);
    // logs without a body and metrics without a name or value
    const [l] = viaJson("logs", { resourceLogs: [{ scopeLogs: [{ logRecords: [{}, { body: {} }, { body: str("") }, { body: str("x") }] }] }] });
    expect(l!.logs.map((x) => x.body)).toEqual(["x"]);
    expect(l!.dropped).toEqual({ logs: 3 });
    const [m] = viaJson("metrics", { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ gauge: { dataPoints: [{ asInt: "1" }] } }, { name: "bad name!", gauge: { dataPoints: [{ asInt: "1" }] } }, { name: "v", gauge: { dataPoints: [{}, { asDouble: "NaN" }] } }] }] }] });
    expect(m!.metrics).toEqual([]);
    expect(m!.dropped).toEqual({ metrics: 4 });
  });

  it("keeps the record model's privacy cuts: unknown span attributes, query strings and secrets go", () => {
    const req = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: TRACE,
                  spanId: SPAN,
                  name: "GET https://api.example.com/users/12345?token=abc",
                  kind: 3,
                  attributes: [
                    kv("http.request.method", str("GET")),
                    kv("url.full", str("https://api.example.com/users/12345?token=abc")),
                    kv("http.request.header.authorization", { arrayValue: { values: [str("Bearer secret")] } }),
                    kv("enduser.id", str("alice@example.com")),
                    kv("__proto__", str("x")),
                    kv("constructor", str("y")),
                    kv("toString", str("z")),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const [b] = viaJson("traces", req);
    // the address gives the route (ids as :id) and the host; the address itself, its query and the rest are not kept
    expect(b!.spans[0]!.attrs).toEqual({ method: "GET", route: "/users/:id", host: "api.example.com" });
    expect(JSON.stringify(b)).not.toMatch(/secret|alice|token=abc|12345/);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("a log keeps no stack text: exception.stacktrace and code.stacktrace hold source lines", () => {
    const py = 'Traceback (most recent call last):\n  File "/srv/app/pay.py", line 7, in charge\n    raise ValueError(f"card {card_number} declined")\nValueError: card declined';
    const req = {
      resourceLogs: [
        {
          resource: resource({ "telemetry.sdk.language": "python" }),
          scopeLogs: [{ logRecords: [{ body: str("charge failed"), attributes: [kv("job", str("pay")), kv("code.stacktrace", str(py)), kv("exception.stacktrace", str(py)), kv("exception.type", str("ValueError"))] }] }],
        },
      ],
    };
    for (const [b] of [viaJson("logs", req), viaProto("logs", req)]) {
      expect(b!.logs[0]!.attrs).toEqual({ job: "pay", "exception.type": "ValueError" });
      // the error keeps the frames read from exception.stacktrace, never its text
      expect(b!.errors[0]!.frames).toEqual([{ fn: "charge", file: "srv/app/pay.py", line: 7, app: true }]);
      expect(JSON.stringify(b)).not.toMatch(/card_number|raise /);
    }
  });
});

// --------------------------------------------------------------------------------------------- hostile bodies

describe("OTLP hostile bodies: never throws, bounded time", () => {
  it("random bytes in each signal decode to null or an object that maps without throwing", () => {
    const next = rng(20261205);
    const t = performance.now();
    let objects = 0;
    for (let i = 0; i < 3000; i++) {
      const kind = (["traces", "logs", "metrics"] as const)[i % 3];
      const bytes = new Uint8Array(next() % 600);
      for (let k = 0; k < bytes.length; k++) bytes[k] = next() & 0xff;
      const d = decodeOtlp(kind, bytes, PB);
      if (d !== null) {
        objects++;
        expect(Array.isArray(otlpToBatches(kind, d, NOW))).toBe(true);
      }
    }
    expect(objects).toBeGreaterThan(0);
    expect(performance.now() - t).toBeLessThan(3000);
  });

  it("random changes to a valid request never throw", () => {
    const valid = pb("traces", traceRequest());
    const next = rng(7);
    for (let i = 0; i < 2000; i++) {
      const bytes = valid.slice(0, valid.length - (next() % 8));
      for (let k = 0; k < 3; k++) bytes[next() % bytes.length] = next() & 0xff;
      const d = decodeOtlp("traces", bytes, PB);
      if (d !== null) otlpToBatches("traces", d, NOW);
    }
    // every cut of a valid request is null or decodes: a length past the end is never read
    for (let n = 0; n < valid.length; n++) {
      const d = decodeOtlp("traces", valid.subarray(0, n), PB);
      expect(d === null || typeof d === "object").toBe(true);
    }
  });

  it("4 MiB of random bytes in well under a second", () => {
    const next = rng(99);
    const bytes = new Uint8Array(4 * 1024 * 1024);
    for (let k = 0; k < bytes.length; k++) bytes[k] = next() & 0xff;
    const t = performance.now();
    const d = decodeOtlp("logs", bytes, PB);
    if (d !== null) otlpToBatches("logs", d, NOW);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it("4 MiB of the smallest valid messages: the node budget and the record caps bound the work", () => {
    const size = 4 * 1024 * 1024;
    // one ResourceSpans holding about 2 million empty ScopeSpans (12 00), then one holding 2 million empty spans
    const emptyScopes = new Uint8Array(size).map((_, i) => (i % 2 === 0 ? 0x12 : 0x00));
    const emptySpans = new Uint8Array(size).map((_, i) => (i % 2 === 0 ? 0x12 : 0x00));
    const wrap = (inner: Uint8Array, field: number) => new ProtoWriter().tag(field, 2).bytes(inner).finish();
    const bodies = [wrap(emptyScopes, 1), wrap(wrap(emptySpans, 2), 1)];
    for (const body of bodies) {
      const t = performance.now();
      const d = decodeOtlp("traces", body, PB);
      const batches = otlpToBatches("traces", d, NOW);
      expect(performance.now() - t).toBeLessThan(1500);
      expect(batches.every((b) => b.spans.length === 0)).toBe(true);
    }
    // the empty spans are records: those past the cap are counted, not decoded, and every one is rejected
    const batches = otlpToBatches("traces", decodeOtlp("traces", bodies[1]!, PB), NOW);
    expect(otlpRejected("traces", batches)).toBe(size / 2);
  });

  it("a length past the end, a group and an empty body", () => {
    expect(decodeOtlp("traces", new Uint8Array([0x0a, 0x05, 0x0a]), PB)).toBeNull();
    expect(decodeOtlp("traces", new Uint8Array([0x0a, 0xff, 0xff, 0xff, 0xff, 0x07]), PB)).toBeNull();
    expect(decodeOtlp("traces", new Uint8Array([0x0b, 0x0c]), PB)).toBeNull();
    // an empty protobuf body is the empty request: success with nothing in it
    expect(decodeOtlp("traces", new Uint8Array([]), PB)).toEqual({});
    expect(otlpToBatches("traces", {}, NOW)).toEqual([]);
    expect(decodeOtlp("traces", new Uint8Array([]), JSON_CT)).toBeNull();
  });

  it("a value nested 1,000 deep, in protobuf and in JSON", () => {
    // LogRecord.body = AnyValue.array_value = ArrayValue.values = AnyValue ... 1,000 times
    let any = new Uint8Array(new ProtoWriter().tag(1, 2).string("leaf").finish());
    for (let i = 0; i < 1000; i++) {
      const array = new ProtoWriter().tag(1, 2).bytes(any).finish();
      any = new ProtoWriter().tag(5, 2).bytes(array).finish();
    }
    const record = new ProtoWriter().tag(5, 2).bytes(any).finish();
    const scope = new ProtoWriter().tag(2, 2).bytes(record).finish();
    const res = new ProtoWriter().tag(2, 2).bytes(scope).finish();
    const body = new ProtoWriter().tag(1, 2).bytes(res).finish();
    const t = performance.now();
    const d = decodeOtlp("logs", body, PB);
    const [b] = otlpToBatches("logs", d, NOW);
    expect(performance.now() - t).toBeLessThan(500);
    expect(b!.logs[0]!.body.startsWith("[[[[")).toBe(true);
    expect(b!.logs[0]!.body).not.toContain("leaf");

    let v: unknown = str("leaf");
    for (let i = 0; i < 1000; i++) v = { arrayValue: { values: [v] } };
    const [j] = viaJson("logs", { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: v }] }] }] });
    expect(j!.logs[0]!.body).toBe(b!.logs[0]!.body);
    // JSON nested 100,000 deep: parsed or refused by the parser, never a throw, no records
    const deepJson = new TextEncoder().encode(`{"resourceLogs":${"[".repeat(100_000)}${"]".repeat(100_000)}}`);
    const t2 = performance.now();
    expect(otlpToBatches("logs", decodeOtlp("logs", deepJson, JSON_CT), NOW)).toEqual([]);
    expect(performance.now() - t2).toBeLessThan(500);
    expect(decodeOtlp("logs", new TextEncoder().encode("[".repeat(200_000)), JSON_CT)).toBeNull();
  });

  it("a log body that is a map loses its private fields and the addresses in the others", () => {
    const body = { kvlistValue: { values: [kv("event", str("login")), kv("userName", str("Alice Smith")), kv("remoteIp", str("203.0.113.7")), kv("accessToken", str("opaque99")), kv("client", { kvlistValue: { values: [kv("ip", str("203.0.113.8")), kv("peer", str("203.0.113.9:80")), kv("app", str("ios"))] } })] } };
    const [b] = viaJson("logs", { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body }] }] }] });
    expect(b!.logs[0]!.body).toBe('{"event":"login","client":{"peer":"<ip>:80","app":"ios"}}');
  });

  it("JSON of the wrong shape gives no records and no error", () => {
    const shapes: unknown[] = [
      { resourceSpans: "x" },
      { resourceSpans: [null, 1, "x", [], { scopeSpans: {} }, { scopeSpans: [null, { spans: "x" }] }] },
      { resource_spans: [{ scope_spans: [{ spans: [{ events: "x", attributes: "x", links: 5 }] }] }] },
      { resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: [null, { key: 1 }, { key: "a", value: { kvlistValue: "x" } }], body: { arrayValue: { values: "x" } } }] }] }] },
      { resourceMetrics: [{ scopeMetrics: [{ metrics: [null, { name: "x", histogram: { dataPoints: [null, { count: "x", sum: {}, min: [] }] } }, { name: "y", sum: "x" }] }] }] },
    ];
    for (const s of shapes) for (const kind of ["traces", "logs", "metrics"] as const) expect(() => viaJson(kind, s)).not.toThrow();
    expect(decodeOtlp("traces", json([1, 2]), JSON_CT)).toBeNull();
    expect(decodeOtlp("traces", json("x"), JSON_CT)).toBeNull();
    expect(decodeOtlp("traces", new TextEncoder().encode("{not json"), JSON_CT)).toBeNull();
    expect(otlpToBatches("traces", null, NOW)).toEqual([]);
    expect(otlpToBatches("metrics", "x", NOW)).toEqual([]);
  });

  it("a request at the limits with many attributes stays within the decode budget and keeps every kept record whole", () => {
    const attrs = Array.from({ length: 40 }, (_, i) => kv(`a${i}`, str("v")));
    const spans = spansOf(OTLP_REQUEST_LIMITS.spans).map((s) => ({ ...s, attributes: [kv("http.request.method", str("GET")), ...attrs] }));
    const req = { resourceSpans: Array.from({ length: 4 }, (_, i) => ({ scopeSpans: [{ spans: spans.slice(i * 500, i * 500 + 500) }] })) };
    const bytes = pb("traces", req);
    const t = performance.now();
    const batches = otlpToBatches("traces", decodeOtlp("traces", bytes, PB), NOW);
    expect(performance.now() - t).toBeLessThan(2000);
    expect(batches.map((b) => b.spans.length)).toEqual([500, 500, 500, 500]);
    expect(batches.every((b) => b.spans.every((s) => s.attrs?.method === "GET" && s.op === "http"))).toBe(true);
    expect(otlpRejected("traces", batches)).toBe(0);
  });

  it("a request that uses up the decode budget keeps no span with fields missing: the one the budget ran out in is counted", () => {
    // 2,000 spans of 71 short attributes each (under 2 MB): about 290 nodes a span, past NODES_MAX before the last
    // span; every span's status (field 15) comes after its attributes, so a span cut short would lose its error
    const attrs = Array.from({ length: 70 }, (_, i) => kv(`k${i}`, str("v")));
    const spans = spansOf(OTLP_REQUEST_LIMITS.spans).map((s) => ({ ...s, attributes: [kv("http.request.method", str("GET")), ...attrs], status: { code: 2 } }));
    const req = { resourceSpans: Array.from({ length: 4 }, (_, i) => ({ scopeSpans: [{ spans: spans.slice(i * 500, i * 500 + 500) }] })) };
    const bytes = pb("traces", req);
    expect(bytes.length).toBeLessThan(4 * 1024 * 1024);
    const decoded = decodeOtlp("traces", bytes, PB);
    const skipped = ((decoded as Record<symbol, unknown>)[OTLP_SKIPPED] as { spans?: number } | undefined)?.spans ?? 0;
    expect(skipped).toBeGreaterThan(0);
    const batches = otlpToBatches("traces", decoded, NOW);
    const kept = batches.flatMap((b) => b.spans);
    expect(kept.length + otlpRejected("traces", batches)).toBe(OTLP_REQUEST_LIMITS.spans);
    expect(kept.every((s) => s.status === "error" && s.attrs?.method === "GET")).toBe(true);
  });
});
