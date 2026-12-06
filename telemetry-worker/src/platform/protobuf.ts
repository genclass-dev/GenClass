// A small protobuf wire reader and writer with no dependencies: what the OTLP ingest (src/platform/otlp.ts) needs to
// read an OpenTelemetry exporter's binary requests and to write its answers. Field numbers and wire types follow
// https://protobuf.dev/programming-guides/encoding/.
//
// What is here
// - ProtoReader and ProtoWriter: the wire format itself (varint, 64-bit, length-delimited, 32-bit; ZigZag).
// - decodeMessage and encodeMessage: a message to and from the object shape of proto3 JSON as OTLP writes it
//   (lowerCamelCase names, 64-bit integers as decimal strings, `hex` bytes as lower-case hex, other bytes as base64,
//   enums as numbers), driven by a MessageSpec that lists the fields a message has.
//
// Invariants
// - Bounded. A length is never read past the end of its buffer or of the message that holds it, and a varint is at
//   most 10 bytes. A message nested deeper than DEPTH_MAX is skipped, not read. One decodeMessage call decodes at
//   most `nodes` fields (NODES_MAX by default); past that every field is skipped. A repeated field keeps at most its
//   `max` elements. A field marked as a record (`record`) shares a cap per record kind across the whole call; the
//   elements past it are skipped and counted in `skipped`. A record is decoded whole or not at all: one that the
//   node budget ran out in (a field of it skipped for the budget) is dropped and counted in `skipped` too, never
//   kept with fields missing. The work is linear in the buffer.
// - Groups (wire types 3 and 4) and the wire types 6 and 7 are rejected with ProtoError, as is a field number of 0,
//   a length past the end, a varint over 10 bytes and a packed region that does not end on a value.
// - Unknown fields are skipped by their wire type. A known field sent with another wire type is skipped too. Of a
//   scalar sent twice the last one wins; a message sent twice is merged; of a oneof the last member wins. Repeated
//   numeric fields are read packed or not.
// - 64-bit integers stay exact: BigInt in the reader and the writer, decimal strings in decoded objects.
// - Strings are UTF-8; an invalid sequence becomes U+FFFD.
// - Pure and synchronous: no clock, no storage, no network.

/** Wire types (https://protobuf.dev/programming-guides/encoding/#structure). */
export const WIRE_VARINT = 0;
export const WIRE_I64 = 1;
export const WIRE_LEN = 2;
export const WIRE_I32 = 5;

/** Messages nested deeper than this are skipped, not read (the outermost message is depth 0). */
export const DEPTH_MAX = 32;
/** Fields one decodeMessage call decodes by default; past that every field is skipped. */
export const NODES_MAX = 500_000;
/** A `hex` field (an id) longer than this many bytes is skipped: OpenTelemetry ids are 16 or 8 bytes. */
export const HEX_BYTES_MAX = 64;

/** A buffer that is not a valid protobuf message: a length past its end, a group, a varint that does not end. */
export class ProtoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtoError";
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
const UTF8_OUT = new TextEncoder();
const TWO_32 = 4_294_967_296;

// --------------------------------------------------------------------------------------------- reader

/** Reads one message's fields from `buf` between `start` and `end`; every read is checked against `end`. */
export class ProtoReader {
  readonly buf: Uint8Array;
  pos: number;
  readonly end: number;
  private readonly view: DataView;

  constructor(buf: Uint8Array, start = 0, end = buf.length, view?: DataView) {
    if (start < 0 || end > buf.length || start > end) throw new ProtoError("region outside the buffer");
    this.buf = buf;
    this.pos = start;
    this.end = end;
    this.view = view ?? new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  /** Every byte of the region was read. */
  get done(): boolean {
    return this.pos >= this.end;
  }

  private need(n: number): void {
    if (n > this.end - this.pos) throw new ProtoError("length past the end of the message");
  }

  private byte(): number {
    if (this.pos >= this.end) throw new ProtoError("varint past the end of the message");
    return this.buf[this.pos++]!;
  }

  /** A varint as its low and high 32 bits (unsigned). At most 10 bytes, the last one holding bit 63 alone. */
  varint(): [number, number] {
    let lo = 0;
    let hi = 0;
    let b = 0;
    for (let i = 0; i < 4; i++) {
      b = this.byte();
      lo |= (b & 0x7f) << (i * 7);
      if (b < 0x80) return [lo >>> 0, 0];
    }
    b = this.byte();
    lo |= (b & 0x7f) << 28;
    hi = (b & 0x7f) >>> 4;
    if (b < 0x80) return [lo >>> 0, hi >>> 0];
    for (let i = 0; i < 5; i++) {
      b = this.byte();
      if (i === 4 && b > 1) throw new ProtoError("varint longer than 64 bits");
      hi |= (b & 0x7f) << (i * 7 + 3);
      if (b < 0x80) return [lo >>> 0, hi >>> 0];
    }
    throw new ProtoError("varint longer than 10 bytes");
  }

  /** A varint as a number; exact up to 2^53, used for lengths, tags and counts. */
  uvarint(): number {
    const [lo, hi] = this.varint();
    return hi * TWO_32 + lo;
  }

  /** A field's tag: its number (1 to 2^29 - 1) and wire type. Groups and unknown wire types are rejected. */
  tag(): { field: number; wire: number } {
    const [lo, hi] = this.varint();
    if (hi !== 0) throw new ProtoError("field number out of range");
    const wire = lo & 7;
    const field = lo >>> 3;
    if (field === 0) throw new ProtoError("field number 0");
    if (wire === 3 || wire === 4) throw new ProtoError("groups are not supported");
    if (wire !== WIRE_VARINT && wire !== WIRE_I64 && wire !== WIRE_LEN && wire !== WIRE_I32) throw new ProtoError(`wire type ${wire}`);
    return { field, wire };
  }

  uint64(): bigint {
    const [lo, hi] = this.varint();
    return (BigInt(hi) << 32n) | BigInt(lo);
  }
  int64(): bigint {
    return BigInt.asIntN(64, this.uint64());
  }
  sint64(): bigint {
    const u = this.uint64();
    return (u >> 1n) ^ -(u & 1n);
  }
  uint32(): number {
    return this.varint()[0];
  }
  int32(): number {
    return this.varint()[0] | 0;
  }
  sint32(): number {
    const lo = this.varint()[0];
    return (lo >>> 1) ^ -(lo & 1);
  }
  bool(): boolean {
    const [lo, hi] = this.varint();
    return lo !== 0 || hi !== 0;
  }
  fixed32(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  sfixed32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  float(): number {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  fixed64(): bigint {
    this.need(8);
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }
  sfixed64(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.pos, true);
    this.pos += 8;
    return v;
  }
  double(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  /** A length-delimited field's region as [start, end): the length is checked against what is left. */
  region(): [number, number] {
    const len = this.uvarint();
    this.need(len);
    const start = this.pos;
    this.pos += len;
    return [start, start + len];
  }
  /** A length-delimited field's bytes (a view into the buffer, not a copy). */
  bytes(): Uint8Array {
    const [a, b] = this.region();
    return this.buf.subarray(a, b);
  }
  string(): string {
    return UTF8.decode(this.bytes());
  }
  /** A reader over a length-delimited field (a nested message or a packed run). */
  sub(): ProtoReader {
    const [a, b] = this.region();
    return new ProtoReader(this.buf, a, b, this.view);
  }

  /** Skips one field's value by its wire type. */
  skip(wire: number): void {
    switch (wire) {
      case WIRE_VARINT:
        this.varint();
        return;
      case WIRE_I64:
        this.need(8);
        this.pos += 8;
        return;
      case WIRE_LEN:
        this.region();
        return;
      case WIRE_I32:
        this.need(4);
        this.pos += 4;
        return;
      default:
        throw new ProtoError(`wire type ${wire}`);
    }
  }
}

// --------------------------------------------------------------------------------------------- writer

/** Writes fields to a growing buffer. Values are written as given: a caller leaves out proto3 defaults itself. */
export class ProtoWriter {
  private buf = new Uint8Array(64);
  private len = 0;
  private view = new DataView(this.buf.buffer);

  private ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  /** Raw bytes, as they are. */
  raw(bytes: Uint8Array): this {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
    return this;
  }

  /** An unsigned varint of up to 64 bits. */
  uint64(v: bigint | number | string): this {
    let u = BigInt.asUintN(64, BigInt(v));
    this.ensure(10);
    while (u >= 0x80n) {
      this.buf[this.len++] = Number(u & 0x7fn) | 0x80;
      u >>= 7n;
    }
    this.buf[this.len++] = Number(u);
    return this;
  }
  /** A non-negative varint below 2^53 (tags, lengths, counts). */
  uvarint(n: number): this {
    if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) throw new ProtoError("varint out of range");
    if (n >= TWO_32) return this.uint64(n);
    this.ensure(5);
    let v = n;
    while (v >= 0x80) {
      this.buf[this.len++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    this.buf[this.len++] = v;
    return this;
  }
  tag(field: number, wire: number): this {
    return this.uvarint(field * 8 + wire);
  }
  /** int64: two's complement, so a negative value takes 10 bytes. */
  int64(v: bigint | number | string): this {
    return this.uint64(BigInt.asUintN(64, BigInt(v)));
  }
  sint64(v: bigint | number | string): this {
    const n = BigInt.asIntN(64, BigInt(v));
    return this.uint64(BigInt.asUintN(64, (n << 1n) ^ (n >> 63n)));
  }
  uint32(n: number): this {
    return this.uvarint(n >>> 0);
  }
  /** int32 and enums: a negative value is sign-extended to 10 bytes, as protobuf writes it. */
  int32(n: number): this {
    const v = n | 0;
    return v < 0 ? this.int64(v) : this.uvarint(v);
  }
  sint32(n: number): this {
    return this.uvarint(((n << 1) ^ (n >> 31)) >>> 0);
  }
  bool(b: boolean): this {
    return this.uvarint(b ? 1 : 0);
  }
  fixed32(n: number): this {
    this.ensure(4);
    this.view.setUint32(this.len, n >>> 0, true);
    this.len += 4;
    return this;
  }
  sfixed32(n: number): this {
    this.ensure(4);
    this.view.setInt32(this.len, n | 0, true);
    this.len += 4;
    return this;
  }
  float(n: number): this {
    this.ensure(4);
    this.view.setFloat32(this.len, n, true);
    this.len += 4;
    return this;
  }
  fixed64(v: bigint | number | string): this {
    this.ensure(8);
    this.view.setBigUint64(this.len, BigInt.asUintN(64, BigInt(v)), true);
    this.len += 8;
    return this;
  }
  sfixed64(v: bigint | number | string): this {
    this.ensure(8);
    this.view.setBigInt64(this.len, BigInt.asIntN(64, BigInt(v)), true);
    this.len += 8;
    return this;
  }
  double(n: number): this {
    this.ensure(8);
    this.view.setFloat64(this.len, n, true);
    this.len += 8;
    return this;
  }
  /** Length-delimited bytes: the length, then the bytes. */
  bytes(b: Uint8Array): this {
    return this.uvarint(b.length).raw(b);
  }
  string(s: string): this {
    return this.bytes(UTF8_OUT.encode(s));
  }

  /** What was written, as its own copy. */
  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

// --------------------------------------------------------------------------------------------- hex and base64

const HEX = "0123456789abcdef";

/** Bytes as lower-case hex. */
export function toHex(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += HEX[b[i]! >> 4]! + HEX[b[i]! & 15]!;
  return s;
}

/** Hex (either case, even length) as bytes; undefined when it is not hex. */
export function fromHex(s: string): Uint8Array | undefined {
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) return undefined;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes as standard base64 with padding (proto3 JSON's encoding of bytes). */
export function toBase64(b: Uint8Array): string {
  const parts: string[] = [];
  let chunk = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    chunk += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : "=") + (i + 2 < b.length ? B64[n & 63]! : "=");
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = "";
    }
  }
  parts.push(chunk);
  return parts.join("");
}

/** Standard or URL-safe base64, padded or not, as bytes; undefined when it is not base64. */
export function fromBase64(s0: string): Uint8Array | undefined {
  const s = s0.replace(/=+$/, "");
  if (s.length % 4 === 1 || !/^[A-Za-z0-9+/_-]*$/.test(s)) return undefined;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let bits = 0;
  let acc = 0;
  let j = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c >= 65 && c <= 90 ? c - 65 : c >= 97 && c <= 122 ? c - 71 : c >= 48 && c <= 57 ? c + 4 : c === 43 || c === 45 ? 62 : 63;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, j);
}

// --------------------------------------------------------------------------------------------- messages

/** A scalar field's type. `hex` and `base64` are bytes, shown as lower-case hex or base64 in decoded objects. */
export type ScalarType =
  | "string"
  | "hex"
  | "base64"
  | "bool"
  | "int32"
  | "uint32"
  | "sint32"
  | "enum"
  | "int64"
  | "uint64"
  | "sint64"
  | "fixed32"
  | "sfixed32"
  | "float"
  | "fixed64"
  | "sfixed64"
  | "double";

/** One field of a message. */
export interface FieldSpec {
  /** The key in a decoded object (OTLP/JSON's lowerCamelCase name). */
  name: string;
  type: ScalarType | MessageSpec;
  repeated?: boolean;
  /** Elements of a repeated field that are kept; the rest are skipped. */
  max?: number;
  /** A record kind: elements share the call's cap for this kind, and those past it are counted in `skipped`. */
  record?: string;
  /** The oneof this field belongs to: setting it removes the group's other members. */
  oneof?: string;
}

/** A message: its fields by number. A spec may refer to itself through its fields (filled in after it is made). */
export interface MessageSpec {
  name: string;
  fields: Record<number, FieldSpec>;
}

/** Options of one decodeMessage call. */
export interface DecodeOptions {
  /** Fields decoded at most (NODES_MAX by default). */
  nodes?: number;
  /** Elements decoded at most per record kind (see FieldSpec.record); a kind not named has no cap. */
  caps?: Record<string, number>;
}

/** A decoded message and the records skipped because a cap or the node budget was reached, by kind. */
export interface Decoded {
  value: Record<string, unknown>;
  skipped: Record<string, number>;
}

const WIRE_OF: Record<ScalarType, number> = {
  string: WIRE_LEN,
  hex: WIRE_LEN,
  base64: WIRE_LEN,
  bool: WIRE_VARINT,
  int32: WIRE_VARINT,
  uint32: WIRE_VARINT,
  sint32: WIRE_VARINT,
  enum: WIRE_VARINT,
  int64: WIRE_VARINT,
  uint64: WIRE_VARINT,
  sint64: WIRE_VARINT,
  fixed32: WIRE_I32,
  sfixed32: WIRE_I32,
  float: WIRE_I32,
  fixed64: WIRE_I64,
  sfixed64: WIRE_I64,
  double: WIRE_I64,
};

const isMessage = (t: FieldSpec["type"]): t is MessageSpec => typeof t === "object";

interface State {
  nodes: number;
  caps: Record<string, number>;
  skipped: Record<string, number>;
  /** Fields (and packed elements) left out because the node budget ran out: a record that grew it is not whole. */
  cut: number;
}

/** One scalar value as it stands in a decoded object; undefined when the field is skipped (a `hex` too long). */
function readScalar(r: ProtoReader, t: ScalarType): unknown {
  switch (t) {
    case "string":
      return r.string();
    case "hex": {
      const b = r.bytes();
      return b.length > HEX_BYTES_MAX ? undefined : toHex(b);
    }
    case "base64":
      return toBase64(r.bytes());
    case "bool":
      return r.bool();
    case "int32":
    case "enum":
      return r.int32();
    case "uint32":
      return r.uint32();
    case "sint32":
      return r.sint32();
    case "int64":
      return r.int64().toString();
    case "uint64":
      return r.uint64().toString();
    case "sint64":
      return r.sint64().toString();
    case "fixed32":
      return r.fixed32();
    case "sfixed32":
      return r.sfixed32();
    case "float":
      return r.float();
    case "fixed64":
      return r.fixed64().toString();
    case "sfixed64":
      return r.sfixed64().toString();
    case "double":
      return r.double();
  }
}

function setField(spec: MessageSpec, out: Record<string, unknown>, f: FieldSpec, v: unknown): void {
  if (f.oneof) {
    for (const other of Object.values(spec.fields)) if (other.oneof === f.oneof && other.name !== f.name) delete out[other.name];
  }
  out[f.name] = v;
}

function readMessage(r: ProtoReader, spec: MessageSpec, depth: number, st: State, max: number, into?: Record<string, unknown>): Record<string, unknown> {
  const out = into ?? {};
  const seen: Record<number, number> = {};
  while (!r.done) {
    const { field, wire } = r.tag();
    const f = spec.fields[field];
    if (!f) {
      r.skip(wire);
      continue;
    }
    const t = f.type;
    if (isMessage(t)) {
      if (wire !== WIRE_LEN) {
        r.skip(wire);
        continue;
      }
      const n = (seen[field] = (seen[field] ?? 0) + 1);
      const capped = f.record !== undefined && st.caps[f.record] !== undefined && st.caps[f.record]! <= 0;
      if (st.nodes >= max || capped) {
        if (f.record !== undefined) st.skipped[f.record] = (st.skipped[f.record] ?? 0) + 1;
        if (st.nodes >= max) st.cut++;
        r.skip(wire);
        continue;
      }
      if (depth + 1 > DEPTH_MAX || (f.repeated && f.max !== undefined && n > f.max)) {
        r.skip(wire);
        continue;
      }
      st.nodes++;
      if (f.record !== undefined && st.caps[f.record] !== undefined) st.caps[f.record]!--;
      const sub = r.sub();
      if (f.repeated) {
        const list = Array.isArray(out[f.name]) ? (out[f.name] as unknown[]) : (out[f.name] = []);
        const cutBefore = st.cut;
        const v = readMessage(sub, t, depth + 1, st, max);
        // a record the budget ran out in is not whole: it is counted, never kept with fields missing
        if (f.record !== undefined && st.cut !== cutBefore) st.skipped[f.record] = (st.skipped[f.record] ?? 0) + 1;
        else list.push(v);
      } else {
        const prev = out[f.name];
        const merged = readMessage(sub, t, depth + 1, st, max, prev !== null && typeof prev === "object" && !Array.isArray(prev) ? (prev as Record<string, unknown>) : undefined);
        setField(spec, out, f, merged);
      }
      continue;
    }
    const natural = WIRE_OF[t];
    const packed = f.repeated && wire === WIRE_LEN && natural !== WIRE_LEN;
    if (wire !== natural && !packed) {
      r.skip(wire);
      continue;
    }
    if (st.nodes >= max) {
      st.cut++;
      r.skip(wire);
      continue;
    }
    st.nodes++;
    if (!f.repeated) {
      const v = readScalar(r, t);
      if (v !== undefined) setField(spec, out, f, v);
      continue;
    }
    const list = Array.isArray(out[f.name]) ? (out[f.name] as unknown[]) : (out[f.name] = []);
    const room = (f.max ?? Number.MAX_SAFE_INTEGER) - list.length;
    if (packed) {
      const sub = r.sub();
      let kept = 0;
      while (!sub.done) {
        const v = readScalar(sub, t);
        if (kept >= room || v === undefined) continue;
        if (st.nodes >= max) {
          st.cut++;
          continue;
        }
        list.push(v);
        kept++;
        st.nodes++;
      }
    } else {
      const v = readScalar(r, t);
      if (room > 0 && v !== undefined) list.push(v);
    }
  }
  return out;
}

/**
 * A message's bytes as an object in OTLP/JSON's shape (see the header). Throws ProtoError when the bytes are not a
 * valid message; never reads past the buffer, decodes at most `nodes` fields and nests at most DEPTH_MAX deep.
 */
export function decodeMessage(spec: MessageSpec, bytes: Uint8Array, opts: DecodeOptions = {}): Decoded {
  const st: State = { nodes: 0, caps: { ...(opts.caps ?? {}) }, skipped: {}, cut: 0 };
  const value = readMessage(new ProtoReader(bytes), spec, 0, st, opts.nodes ?? NODES_MAX);
  return { value, skipped: st.skipped };
}

function writeScalar(w: ProtoWriter, t: ScalarType, v: unknown): boolean {
  switch (t) {
    case "string":
      if (typeof v !== "string") return false;
      w.string(v);
      return true;
    case "hex": {
      const b = typeof v === "string" ? fromHex(v) : undefined;
      if (!b) return false;
      w.bytes(b);
      return true;
    }
    case "base64": {
      const b = typeof v === "string" ? fromBase64(v) : v instanceof Uint8Array ? v : undefined;
      if (!b) return false;
      w.bytes(b);
      return true;
    }
    case "bool":
      if (typeof v !== "boolean") return false;
      w.bool(v);
      return true;
    default:
      break;
  }
  if (typeof v !== "number" && typeof v !== "bigint" && typeof v !== "string") return false;
  // an integer type takes a finite value only; float and double also take NaN and the infinities
  if (t !== "float" && t !== "double" && typeof v !== "bigint" && !Number.isFinite(Number(v))) return false;
  try {
    switch (t) {
      case "int32":
      case "enum":
        w.int32(Number(v));
        return true;
      case "uint32":
        w.uint32(Number(v));
        return true;
      case "sint32":
        w.sint32(Number(v));
        return true;
      case "int64":
        w.int64(BigInt(v));
        return true;
      case "uint64":
        w.uint64(BigInt(v));
        return true;
      case "sint64":
        w.sint64(BigInt(v));
        return true;
      case "fixed32":
        w.fixed32(Number(v));
        return true;
      case "sfixed32":
        w.sfixed32(Number(v));
        return true;
      case "float":
        w.float(Number(v));
        return true;
      case "fixed64":
        w.fixed64(BigInt(v));
        return true;
      case "sfixed64":
        w.sfixed64(BigInt(v));
        return true;
      case "double":
        w.double(Number(v));
        return true;
    }
  } catch {
    return false;
  }
  return false;
}

function writeMessage(w: ProtoWriter, spec: MessageSpec, o: Record<string, unknown>, depth: number): void {
  if (depth > DEPTH_MAX) throw new ProtoError("nested too deep");
  const numbers = Object.keys(spec.fields)
    .map(Number)
    .sort((a, b) => a - b);
  for (const n of numbers) {
    const f = spec.fields[n]!;
    const v = o[f.name];
    if (v === undefined || v === null) continue;
    const values = f.repeated ? (Array.isArray(v) ? v : []) : [v];
    const t = f.type;
    if (isMessage(t)) {
      for (const x of values) {
        if (x === null || typeof x !== "object" || Array.isArray(x)) continue;
        const inner = new ProtoWriter();
        writeMessage(inner, t, x as Record<string, unknown>, depth + 1);
        w.tag(n, WIRE_LEN).bytes(inner.finish());
      }
      continue;
    }
    if (f.repeated && WIRE_OF[t] !== WIRE_LEN) {
      // proto3 packs repeated numbers: one length-delimited run
      const run = new ProtoWriter();
      let any = false;
      for (const x of values) any = writeScalar(run, t, x) || any;
      if (any) w.tag(n, WIRE_LEN).bytes(run.finish());
      continue;
    }
    for (const x of values) {
      const one = new ProtoWriter();
      if (writeScalar(one, t, x)) w.tag(n, WIRE_OF[t]).raw(one.finish());
    }
  }
}

/**
 * An object in OTLP/JSON's shape as a message's bytes: the inverse of decodeMessage. A field that is present is
 * written, a default value included; a value of the wrong kind is left out. Repeated numbers are written packed.
 */
export function encodeMessage(spec: MessageSpec, value: Record<string, unknown>): Uint8Array {
  const w = new ProtoWriter();
  writeMessage(w, spec, value, 0);
  return w.finish();
}
