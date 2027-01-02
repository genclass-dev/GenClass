// Source maps (src/platform/sourcemaps.ts, migration 0057): decoding maps built here with a small VLQ encoder,
// lookups at segment edges, index maps, broken input and its time; the upload with its limits and replacement;
// symbolication (the three ways a map is found and their order, the limit per call, the cache, context lines,
// last_used); listing, deleting, the sweep and forgetting an app. Real SQL through node:sqlite, R2 as a Map.
import { gunzipSync, gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import type { D1Like } from "../src/dashboard.js";
import { fingerprintOf } from "../src/platform/issues.js";
import { cleanFrames, type PBatch, readIngest } from "../src/platform/model.js";
import {
  APP_BYTES_MAX,
  buildSourceMapIndex,
  CACHE_BYTES_MAX,
  clearSourceMapCache,
  CONTEXT_LINE_MAX,
  debugIdOf,
  deleteSourceMap,
  EVICT_SCAN,
  forgetSourceMaps,
  LINES_MAX,
  listSourceMaps,
  MAP_MAX_BYTES,
  MAPS_MAX,
  MAPS_PER_CALL,
  parseSourceMap,
  putSourceMap,
  resolveNative,
  SEGMENTS_MAX,
  SOURCE_LINES_MAX,
  sourceMapKey,
  SourceMapIndex,
  sweepSourceMaps,
  SWEEP_MAX,
  symbolicate,
  VALUES_MAX,
} from "../src/platform/sourcemaps.js";
import { parseStack } from "../src/platform/stack.js";
import { d1 } from "./d1.js";

// --------------------------------------------------------------------------------------------- a VLQ encoder

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** One number as Base64 VLQ (ECMA-426 section 6). */
function vlq(n: number): string {
  let v = n < 0 ? -n * 2 + 1 : n * 2;
  let out = "";
  do {
    let d = v % 32;
    v = Math.floor(v / 32);
    if (v > 0) d += 32;
    out += B64[d];
  } while (v > 0);
  return out;
}

/** A segment in absolute 0-based numbers: [genCol] or [genCol, source, line, col] or [genCol, source, line, col, name]. */
type Seg = number[];

/** Lines of segments as a mappings string: the generated column relative per line, the rest relative over the map. */
function encode(lines: Seg[][]): string {
  let src = 0;
  let ol = 0;
  let oc = 0;
  let nm = 0;
  return lines
    .map((segs) => {
      let gc = 0;
      return segs
        .map((s) => {
          let out = vlq(s[0]! - gc);
          gc = s[0]!;
          if (s.length >= 4) {
            out += vlq(s[1]! - src) + vlq(s[2]! - ol) + vlq(s[3]! - oc);
            src = s[1]!;
            ol = s[2]!;
            oc = s[3]!;
            if (s.length === 5) {
              out += vlq(s[4]! - nm);
              nm = s[4]!;
            }
          }
          return out;
        })
        .join(",");
    })
    .join(";");
}

const ok = (map: unknown): SourceMapIndex => {
  const r = buildSourceMapIndex(map);
  if (!r.ok) throw new Error(r.error);
  return r.index;
};

/**
 * Runs f with Int32Array and Uint32Array counting the arrays made with a length (views over a buffer are not
 * counted): the largest one and the elements of all of them.
 */
function allocations<T>(f: () => T): { value: T; largest: number; total: number } {
  const I0 = globalThis.Int32Array;
  const U0 = globalThis.Uint32Array;
  let largest = 0;
  let total = 0;
  const note = (a: unknown[], n: number) => {
    if (typeof a[0] !== "number") return;
    largest = Math.max(largest, n);
    total += n;
  };
  class I extends I0 {
    constructor(...a: unknown[]) {
      super(...(a as [number]));
      note(a, this.length);
    }
  }
  class U extends U0 {
    constructor(...a: unknown[]) {
      super(...(a as [number]));
      note(a, this.length);
    }
  }
  globalThis.Int32Array = I as unknown as typeof Int32Array;
  globalThis.Uint32Array = U as unknown as typeof Uint32Array;
  try {
    const value = f();
    return { value, largest, total };
  } finally {
    globalThis.Int32Array = I0;
    globalThis.Uint32Array = U0;
  }
}

/** A map of two original files and three generated lines, with names and deltas that go back. */
const SOURCES = ["cart.ts", "util.ts"];
const NAMES = ["addItem", "total", "format"];
const LINES: Seg[][] = [
  // generated line 1
  [
    [4, 0, 9, 2, 0], // addItem at cart.ts:10:3
    [10, 1, 4, 0], // util.ts:5:1
    [20, 0, 2, 6, 1], // back to cart.ts:3:7, name "total"
    [30], // generated code with no original
    [40, 1, 0, 0, 2], // util.ts:1:1 "format"
  ],
  // generated line 2: empty
  [],
  // generated line 3
  [
    [0, 0, 0, 0],
    [7, 1, 1, 1],
  ],
];
const mapOf = (extra: Record<string, unknown> = {}) => ({ version: 3, file: "index-4f3a2b1c.js", sources: SOURCES, names: NAMES, mappings: encode(LINES), ...extra });

// --------------------------------------------------------------------------------------------- decoding

describe("platform source maps: decoding", () => {
  it("decodes the spec's check values", () => {
    expect(vlq(17)).toBe("iB");
    expect(vlq(-10)).toBe("V");
    const idx = ok({ version: 3, sources: ["a.js"], names: [], mappings: "iBAAA" });
    expect(idx.originalPositionFor(1, 17)).toBeNull();
    expect(idx.originalPositionFor(1, 18)).toMatchObject({ source: "a.js", line: 1, col: 1 });
    // "V" is -10: the original column goes back from 10 to 0
    const back = ok({ version: 3, sources: ["a.js"], names: [], mappings: "AAAU,KAAV" });
    expect(back.originalPositionFor(1, 1)).toMatchObject({ line: 1, col: 11 });
    expect(back.originalPositionFor(1, 6)).toMatchObject({ line: 1, col: 1 });
  });

  it("finds the segment at or before a column, on the same line, at every edge", () => {
    const idx = ok(mapOf());
    expect(idx.segments).toBe(7);
    expect(idx.sections).toBe(1);
    expect(idx.file).toBe("index-4f3a2b1c.js");
    // before the line's first segment (column 5 is generated column 4)
    expect(idx.originalPositionFor(1, 4)).toBeNull();
    expect(idx.originalPositionFor(1, 5)).toEqual({ source: "cart.ts", line: 10, col: 3, name: "addItem", lib: false, section: 0, sourceIndex: 0 });
    expect(idx.originalPositionFor(1, 10)).toMatchObject({ source: "cart.ts", line: 10, col: 3 });
    expect(idx.originalPositionFor(1, 11)).toEqual({ source: "util.ts", line: 5, col: 1, lib: false, section: 0, sourceIndex: 1 });
    expect(idx.originalPositionFor(1, 20)).toMatchObject({ source: "util.ts", line: 5, col: 1 });
    expect(idx.originalPositionFor(1, 21)).toMatchObject({ source: "cart.ts", line: 3, col: 7, name: "total" });
    // a segment of one field: not mapped, and it ends the one before it
    expect(idx.originalPositionFor(1, 31)).toBeNull();
    expect(idx.originalPositionFor(1, 40)).toBeNull();
    expect(idx.originalPositionFor(1, 41)).toMatchObject({ source: "util.ts", line: 1, col: 1, name: "format" });
    // past the last segment: the last one
    expect(idx.originalPositionFor(1, 100_000)).toMatchObject({ source: "util.ts", line: 1, col: 1 });
    // an empty line is not mapped: no segment of an earlier line is used
    expect(idx.originalPositionFor(2, 1)).toBeNull();
    expect(idx.originalPositionFor(3, 1)).toMatchObject({ source: "cart.ts", line: 1, col: 1 });
    expect(idx.originalPositionFor(3, 8)).toMatchObject({ source: "util.ts", line: 2, col: 2 });
    // past the map's last line, and numbers that are not positions
    expect(idx.originalPositionFor(4, 1)).toBeNull();
    for (const [l, c] of [[0, 1], [1, 0], [-1, 5], [1.5, 2], [1, NaN], [2 ** 40, 1]]) expect(idx.originalPositionFor(l!, c!)).toBeNull();
  });

  it("puts sourceRoot in front of every source", () => {
    expect(ok(mapOf({ sourceRoot: "src" })).originalPositionFor(1, 5)!.source).toBe("src/cart.ts");
    expect(ok(mapOf({ sourceRoot: "webpack:///src/" })).originalPositionFor(1, 11)!.source).toBe("webpack:///src/util.ts");
    expect(ok(mapOf({ sourceRoot: "" })).originalPositionFor(1, 5)!.source).toBe("cart.ts");
  });

  it("marks a library's source from ignoreList, x_google_ignoreList and node_modules", () => {
    expect(ok(mapOf({ ignoreList: [1] })).originalPositionFor(1, 11)!.lib).toBe(true);
    expect(ok(mapOf({ ignoreList: [1] })).originalPositionFor(1, 5)!.lib).toBe(false);
    expect(ok(mapOf({ x_google_ignoreList: [0] })).originalPositionFor(1, 5)!.lib).toBe(true);
    // ignoreList wins when both are there
    const both = ok(mapOf({ ignoreList: [1], x_google_ignoreList: [0] }));
    expect([both.isIgnored(0, 0), both.isIgnored(0, 1)]).toEqual([false, true]);
    // entries that are not indices are passed over
    expect(ok(mapOf({ ignoreList: [-1, 7, "1", 1.5, null] })).isIgnored(0, 1)).toBe(false);
    expect(ok(mapOf({ sources: ["cart.ts", "../node_modules/lodash/x.js"] })).originalPositionFor(1, 11)!.lib).toBe(true);
  });

  it("reads a source named null and names that are not strings as unmapped and nameless", () => {
    const idx = ok(mapOf({ sources: [null, "util.ts"], names: [5, null, "format"] }));
    expect(idx.originalPositionFor(1, 5)).toBeNull();
    expect(idx.originalPositionFor(1, 11)).toMatchObject({ source: "util.ts" });
    expect(idx.originalPositionFor(1, 41)).toMatchObject({ name: "format" });
    // a segment that names a source or a name past the lists is unmapped or nameless
    const past = ok({ version: 3, sources: ["a.js"], names: [], mappings: encode([[[0, 3, 0, 0], [5, 0, 0, 0, 9]]]) });
    expect(past.originalPositionFor(1, 1)).toBeNull();
    expect(past.originalPositionFor(1, 6)).toEqual({ source: "a.js", line: 1, col: 1, lib: false, section: 0, sourceIndex: 0 });
  });

  it("sorts a line whose segments are out of order, and takes the first of several at one column", () => {
    const idx = ok({ version: 3, sources: ["a.js"], names: ["x", "y"], mappings: encode([[[30, 0, 3, 0], [10, 0, 1, 0], [20, 0, 2, 0], [20, 0, 9, 0, 1], [0, 0, 0, 0, 0]]]) });
    expect(idx.originalPositionFor(1, 1)).toMatchObject({ line: 1, name: "x" });
    expect(idx.originalPositionFor(1, 15)).toMatchObject({ line: 2 });
    expect(idx.originalPositionFor(1, 21)).toMatchObject({ line: 3 });
    expect(idx.originalPositionFor(1, 25)).toMatchObject({ line: 3 });
    expect(idx.originalPositionFor(1, 31)).toMatchObject({ line: 4 });
  });

  it("passes over empty segments and drops a segment whose column goes below 0", () => {
    const idx = ok({ version: 3, sources: ["a.js"], names: [], mappings: `,,AAAA,,${vlq(5)}ACA,;;` });
    expect(idx.segments).toBe(2);
    expect(idx.originalPositionFor(1, 6)).toMatchObject({ line: 2 });
    // -3 from column 0: dropped, but its other deltas still count for the next segment
    const neg = ok({ version: 3, sources: ["a.js"], names: [], mappings: `${vlq(-3)}AEA,${vlq(8)}ACA` });
    expect(neg.segments).toBe(1);
    expect(neg.originalPositionFor(1, 6)).toMatchObject({ line: 4 });
  });

  it("reads index maps: sections at offsets, the column offset on the section's first line only", () => {
    const a = { version: 3, sources: ["a.ts"], names: [], mappings: encode([[[0, 0, 0, 0], [50, 0, 1, 0]]]) };
    const b = { version: 3, sources: ["b.ts"], names: ["fb"], mappings: encode([[[0, 0, 0, 0, 0], [40, 0, 0, 9]], [[0, 0, 7, 0]]]), ignoreList: [0] };
    const c = { version: 3, sources: ["c.ts"], names: [], sourcesContent: ["one\ntwo\nthree"], mappings: encode([[[2, 0, 2, 1]]]) };
    const idx = ok({
      version: 3,
      file: "bundle.js",
      sections: [
        { offset: { line: 0, column: 0 }, map: a },
        { offset: { line: 0, column: 100 }, map: b },
        { offset: { line: 3, column: 0 }, map: c },
      ],
    });
    expect(idx.sections).toBe(3);
    expect(idx.originalPositionFor(1, 51)).toMatchObject({ source: "a.ts", line: 2, section: 0 });
    expect(idx.originalPositionFor(1, 100)).toMatchObject({ source: "a.ts", line: 2 });
    expect(idx.originalPositionFor(1, 101)).toMatchObject({ source: "b.ts", line: 1, col: 1, name: "fb", lib: true, section: 1 });
    expect(idx.originalPositionFor(1, 141)).toMatchObject({ source: "b.ts", line: 1, col: 10 });
    // the section's second line: no column offset
    expect(idx.originalPositionFor(2, 1)).toMatchObject({ source: "b.ts", line: 8 });
    expect(idx.originalPositionFor(3, 1)).toBeNull();
    const p = idx.originalPositionFor(4, 3)!;
    expect(p).toMatchObject({ source: "c.ts", line: 3, col: 2, section: 2 });
    expect(idx.contextFor(p)).toEqual({ pre: ["one", "two"], line: "three", post: [] });
  });

  it("gives an error for broken maps and never throws", () => {
    const bad: [unknown, RegExp][] = [
      [null, /not a JSON object/],
      [[], /not a JSON object/],
      ["x", /not a JSON object/],
      [{ ...mapOf(), version: 2 }, /not version 3/],
      [{ ...mapOf(), version: "3" }, /not version 3/],
      [{ ...mapOf(), mappings: 5 }, /mappings is not a string/],
      [{ ...mapOf(), sources: "a.js" }, /sources is not a list/],
      [{ ...mapOf(), mappings: "AA!A" }, /not Base64/],
      [{ ...mapOf(), mappings: "AAAA,ÿ" }, /not Base64/],
      [{ ...mapOf(), mappings: "AA" }, /2 fields/],
      [{ ...mapOf(), mappings: "AAA" }, /3 fields/],
      [{ ...mapOf(), mappings: "AAAAAA" }, /more than 5 fields/],
      [{ ...mapOf(), mappings: "gggggggA" }, /more than 32 bits/],
      [{ ...mapOf(), mappings: "ggggggE" }, /more than 32 bits/],
      [{ ...mapOf(), mappings: "AAAg" }, /inside a number/],
      [{ version: 3, sections: {} }, /sections is not a list/],
      [{ version: 3, sections: [{ offset: { line: 0, column: 0 } }] }, /holds no map/],
      [{ version: 3, sections: [{ offset: { line: -1, column: 0 }, map: mapOf() }] }, /no valid offset/],
      [{ version: 3, sections: [{ offset: { line: 0, column: "0" }, map: mapOf() }] }, /no valid offset/],
      [{ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { version: 3, sections: [] } }] }, /holds an index map/],
      [{ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { ...mapOf(), mappings: "AA" } }] }, /section 1: .*2 fields/],
      [
        {
          version: 3,
          sections: [
            { offset: { line: 2, column: 0 }, map: mapOf() },
            { offset: { line: 1, column: 0 }, map: mapOf() },
          ],
        },
        /section 2 is not after/,
      ],
      [
        {
          version: 3,
          sections: [
            { offset: { line: 1, column: 4 }, map: mapOf() },
            { offset: { line: 1, column: 4 }, map: mapOf() },
          ],
        },
        /section 2 is not after/,
      ],
    ];
    for (const [map, error] of bad) {
      const r = buildSourceMapIndex(map);
      expect(r.ok, JSON.stringify(map).slice(0, 80)).toBe(false);
      if (!r.ok) expect(r.error).toMatch(error);
    }
    expect(parseSourceMap("{not json")).toEqual({ ok: false, error: "the map is not JSON" });
    // a number of 32 bits is read; the lone sign bit is -2^31, which leaves its segment out
    expect(buildSourceMapIndex({ ...mapOf(), mappings: "+/////D" }).ok).toBe(true);
    expect(ok({ ...mapOf(), mappings: "B" }).segments).toBe(0);
    // seeded garbage never throws
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const chars = `${B64},;!é\u0000`;
    for (let k = 0; k < 2000; k++) {
      let s = "";
      const n = next() % 40;
      for (let i = 0; i < n; i++) s += chars[next() % chars.length];
      const r = buildSourceMapIndex({ version: 3, sources: ["a"], names: ["n"], mappings: s });
      if (r.ok) for (let c = 1; c < 30; c++) r.index.originalPositionFor(1 + (c % 3), c);
    }
  });

  it("reads the map's debug id: debugId first, then debug_id", () => {
    expect(ok(mapOf({ debugId: "85314830-023F-4CF1-A267-535F4E37BB17" })).debugId).toBe("85314830023f4cf1a267535f4e37bb17");
    expect(ok(mapOf({ debug_id: "85314830-023f-4cf1-a267-535f4e37bb17" })).debugId).toBe("85314830023f4cf1a267535f4e37bb17");
    expect(ok(mapOf({ debugId: "00000000-0000-0000-0000-000000000001", debug_id: "85314830-023f-4cf1-a267-535f4e37bb17" })).debugId).toBe("00000000000000000000000000000001");
    expect(ok(mapOf({ debugId: "not-a-uuid" })).debugId).toBeUndefined();
    expect(debugIdOf("85314830023f4cf1a267535f4e37bb17")).toBe("85314830023f4cf1a267535f4e37bb17");
    expect(debugIdOf(" 85314830-023f-4cf1-a267-535f4e37bb17 ")).toBe("85314830023f4cf1a267535f4e37bb17");
    expect(debugIdOf("85314830-023f-4cf1-a267")).toBeUndefined();
    expect(debugIdOf(12)).toBeUndefined();
  });

  it("gives context lines from sourcesContent, cut to 200 characters", () => {
    const text = Array.from({ length: 20 }, (_, i) => (i === 9 ? `line10 ${"x".repeat(500)}` : `line${i + 1}`)).join("\r\n");
    const idx = ok({ version: 3, sources: ["a.ts", "b.ts"], sourcesContent: [text], names: [], mappings: encode([[[0, 0, 9, 0], [5, 0, 1, 0], [9, 0, 19, 0], [12, 1, 0, 0], [15, 0, 40, 0]]]) });
    const mid = idx.contextFor(idx.originalPositionFor(1, 1)!)!;
    expect(mid.pre).toEqual(["line5", "line6", "line7", "line8", "line9"]);
    expect(mid.line).toHaveLength(CONTEXT_LINE_MAX);
    expect(mid.line.startsWith("line10 xxx")).toBe(true);
    expect(mid.post).toEqual(["line11", "line12", "line13", "line14", "line15"]);
    expect(idx.contextFor(idx.originalPositionFor(1, 6)!)).toEqual({ pre: ["line1"], line: "line2", post: ["line3", "line4", "line5", "line6", "line7"] });
    expect(idx.contextFor(idx.originalPositionFor(1, 10)!)).toEqual({ pre: ["line15", "line16", "line17", "line18", "line19"], line: "line20", post: [] });
    // no content for that source, and a line past the end
    expect(idx.contextFor(idx.originalPositionFor(1, 13)!)).toBeUndefined();
    expect(idx.contextFor(idx.originalPositionFor(1, 16)!)).toBeUndefined();
    // a pair of UTF-16 units is never cut in half
    const emoji = ok({ version: 3, sources: ["e.ts"], sourcesContent: [`${"a".repeat(199)}😀b`], names: [], mappings: "AAAA" });
    expect(emoji.contextFor(emoji.originalPositionFor(1, 1)!)!.line).toBe("a".repeat(199));
  });

  it("decodes 5 MB of mappings within the stated bound", () => {
    // one line of 1M segments (a minified bundle), and 1M lines of one segment
    const oneLine = "CACA,".repeat(1_000_000);
    const manyLines = "CACA;".repeat(1_000_000);
    for (const mappings of [oneLine, manyLines]) {
      expect(mappings.length).toBe(5_000_000);
      const t0 = performance.now();
      const r = buildSourceMapIndex({ version: 3, sources: ["a.js"], names: [], mappings });
      const ms = performance.now() - t0;
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.index.segments).toBe(1_000_000);
      expect(ms, `5 MB of mappings took ${ms.toFixed(0)} ms`).toBeLessThan(1500);
    }
    const idx = ok({ version: 3, sources: ["a.js"], names: [], mappings: oneLine });
    expect(idx.originalPositionFor(1, 500_001)).toMatchObject({ line: 500_001 });
    // a line of 400K segments in reverse order is sorted once
    const reverse = `${vlq(400_000)}AAA,${"DACA,".repeat(400_000)}`;
    const t0 = performance.now();
    const rev = ok({ version: 3, sources: ["a.js"], names: [], mappings: reverse });
    const ms = performance.now() - t0;
    expect(ms, `a reversed line took ${ms.toFixed(0)} ms`).toBeLessThan(3000);
    expect(rev.originalPositionFor(1, 1)).toMatchObject({ line: 400_001 });
    expect(rev.originalPositionFor(1, 400_001)).toMatchObject({ line: 1 });
  });

  it("allocates for the segments a map has: an empty segment costs nothing", () => {
    // 2M commas made a 10M-number array (40 MB) before: 32 MiB of them, 640 MB
    const { value, largest, total } = allocations(() => buildSourceMapIndex({ version: 3, sources: ["a.js"], names: [], mappings: `${",".repeat(2_000_000)}AAAA,,` }));
    expect(value.ok).toBe(true);
    if (value.ok) expect(value.index.segments).toBe(1);
    expect(largest).toBeLessThanOrEqual(5);
    // the one segment, the two line starts and the decoder's five fields
    expect(total).toBeLessThanOrEqual(16);
  });

  it("refuses a map of more than LINES_MAX lines or SEGMENTS_MAX segments, over all its sections, before allocating", () => {
    const cases: [unknown, RegExp][] = [
      [{ version: 3, sources: ["a.js"], names: [], mappings: `${"A,".repeat(SEGMENTS_MAX)}A` }, new RegExp(`more than ${SEGMENTS_MAX} segments`)],
      [{ version: 3, sources: ["a.js"], names: [], mappings: ";".repeat(LINES_MAX) }, new RegExp(`more than ${LINES_MAX} generated lines`)],
    ];
    for (const [map, error] of cases) {
      const { value, largest } = allocations(() => buildSourceMapIndex(map));
      expect(value.ok).toBe(false);
      if (!value.ok) expect(value.error).toMatch(error);
      expect(largest).toBe(0);
    }
    // the limit is the map's, not each section's
    const half = { version: 3, sources: ["a.js"], names: [], mappings: `${"A,".repeat(SEGMENTS_MAX / 2)}A` };
    const r = buildSourceMapIndex({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: half }, { offset: { line: 1, column: 0 }, map: half }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(new RegExp(`section 2: .*more than ${SEGMENTS_MAX} segments`));
    // exactly at the limits is read
    const at = buildSourceMapIndex({ version: 3, sources: ["a.js"], names: [], mappings: ";".repeat(LINES_MAX - 1) });
    expect(at.ok).toBe(true);
  });

  it("sorts a line in place: no second copy of its segments", () => {
    const n = 100_000;
    const reverse = `${vlq(n)}AAA,${"DACA,".repeat(n)}`;
    const { value, total } = allocations(() => ok({ version: 3, sources: ["a.js"], names: [], mappings: reverse }));
    expect(value.segments).toBe(n + 1);
    // the segments (5 numbers each), their order (1 each) and the line starts
    expect(total).toBeLessThanOrEqual(6 * (n + 1) + 16);
    expect(value.originalPositionFor(1, 1)).toMatchObject({ line: n + 1 });
    expect(value.originalPositionFor(1, n + 1)).toMatchObject({ line: 1 });
    expect(value.originalPositionFor(1, 777)).toMatchObject({ line: n + 1 - 776 });
  });

  it("reads a map's sources, names and contents at a lookup: nothing per source at decode, nothing long given out", () => {
    let reads = 0;
    const list = Array.from({ length: 50_000 }, (_, i) => `s${i}.ts`);
    const sources = new Proxy(list, {
      get(t, k, r) {
        if (typeof k === "string" && /^\d+$/.test(k)) reads++;
        return Reflect.get(t, k, r);
      },
    });
    const idx = ok({ version: 3, sourceRoot: "r".repeat(100_000), sources, names: ["n".repeat(1_000_000)], mappings: encode([[[0, 49_999, 0, 0, 0]]]) });
    expect(reads).toBe(0);
    const p = idx.originalPositionFor(1, 1)!;
    expect(reads).toBe(1);
    expect(p.source).toHaveLength(2000);
    expect(p.source.startsWith("rrrr")).toBe(true);
    expect(p.name).toHaveLength(2000);
    expect(p.lib).toBe(false);
    // a long sourceRoot over many sources: each source was joined to it and searched at decode, which ran out of
    // memory on a 2 MB map
    const t0 = performance.now();
    const many = ok({ version: 3, sourceRoot: "x".repeat(50_000), sources: Array.from({ length: 200_000 }, (_, i) => `s${i}.ts`), names: [], mappings: "AAAA" });
    expect(performance.now() - t0).toBeLessThan(500);
    expect(many.originalPositionFor(1, 1)!.source).toHaveLength(2000);
  });

  it("indexes at most SOURCE_LINES_MAX lines of a source for context, and LINE_INDEX_MAX line starts over a map", () => {
    const text = Array.from({ length: SOURCE_LINES_MAX + 500 }, (_, i) => `l${i + 1}`).join("\n");
    const blank = "\n".repeat(3_000_000);
    const idx = ok({
      version: 3,
      sources: ["a.ts", "b.ts"],
      sourcesContent: [text, blank],
      names: [],
      mappings: encode([[[0, 0, 0, 0], [5, 0, SOURCE_LINES_MAX - 1, 0], [10, 0, SOURCE_LINES_MAX, 0], [15, 1, 1, 0], [20, 1, 2_999_000, 0]]]),
    });
    const t0 = performance.now();
    const { value, largest } = allocations(() => [1, 6, 11, 16, 21].map((c) => idx.contextFor(idx.originalPositionFor(1, c)!)));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(value[0]).toEqual({ pre: [], line: "l1", post: ["l2", "l3", "l4", "l5", "l6"] });
    const last = SOURCE_LINES_MAX;
    expect(value[1]).toEqual({ pre: [1, 2, 3, 4, 5].map((d) => `l${last - 6 + d}`), line: `l${last}`, post: [] });
    expect(value[2]).toBeUndefined();
    expect(value[3]).toEqual({ pre: [""], line: "", post: ["", "", "", "", ""] });
    expect(value[4]).toBeUndefined();
    // a 3M-line text made a 3M-number list and array before
    expect(largest).toBeLessThanOrEqual(SOURCE_LINES_MAX + 1);

    // twelve sources of SOURCE_LINES_MAX lines: the starts kept stay within LINE_INDEX_MAX, and every context is right
    const tall = Array.from({ length: SOURCE_LINES_MAX }, (_, i) => `t${i + 1}`).join("\n");
    const twelve = ok({ version: 3, sources: Array.from({ length: 12 }, (_, i) => `s${i}.ts`), sourcesContent: Array(12).fill(tall), names: [], mappings: encode([Array.from({ length: 12 }, (_, i) => [i * 10, i, i, 0])]) });
    for (const round of [0, 1]) {
      for (let i = 0; i < 12; i++) {
        const c = twelve.contextFor(twelve.originalPositionFor(1, i * 10 + 1)!)!;
        expect(c.line, `round ${round}, source ${i}`).toBe(`t${i + 1}`);
        expect((twelve as unknown as { indexed: number }).indexed).toBeLessThanOrEqual(1_000_000);
      }
    }
  });
});

// --------------------------------------------------------------------------------------------- storage

/** R2 as a Map, counting calls. */
function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  const calls = { put: 0, get: 0, delete: 0, list: 0 };
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array) {
      calls.put++;
      store.set(key, value instanceof Uint8Array ? value.slice() : new Uint8Array(value));
    },
    async get(key: string) {
      calls.get++;
      const v = store.get(key);
      return v ? { arrayBuffer: async () => v.slice().buffer } : null;
    },
    async delete(keys: string | string[]) {
      calls.delete++;
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(o: { prefix: string; limit?: number; cursor?: string }) {
      calls.list++;
      const all = [...store.keys()].filter((k) => k.startsWith(o.prefix)).sort();
      const from = o.cursor ? Number(o.cursor) : 0;
      const limit = o.limit ?? 1000;
      const page = all.slice(from, from + limit);
      const truncated = from + limit < all.length;
      return { objects: page.map((key) => ({ key, size: store.get(key)!.byteLength })), truncated, ...(truncated ? { cursor: String(from + limit) } : {}) };
    },
  };
  return { store, calls, bucket };
}

/** A D1Like that counts statements made and batches run. */
function counting(api: D1Like) {
  const c = { statements: 0, batches: 0 };
  const db: D1Like = {
    prepare(sql) {
      c.statements++;
      return api.prepare(sql);
    },
    async batch(s) {
      c.batches++;
      return api.batch(s);
    },
  };
  return { c, db };
}

const T0 = new Date("2026-12-05T12:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * 86_400_000);
const TOKEN = "gc_AAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "gc_BBBBBBBBBBBBBBBBBBBBBB";
const DEBUG = "85314830-023f-4cf1-a267-535f4e37bb17";
const DEBUG_HEX = "85314830023f4cf1a267535f4e37bb17";
const bytes = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

const CART = ["export function addItem(cart, item) {", "  const next = [...cart, item];", "  return total(next);", "}", "", "export function total(items) {", "  return items.reduce((s, i) => s + i.price, 0);", "}"].join("\n");

/** The built file "assets/index-4f3a2b1c.js" of cart.ts and a library, on one line. */
const appMap = (extra: Record<string, unknown> = {}) => ({
  version: 3,
  file: "index-4f3a2b1c.js",
  sources: ["../../src/cart.ts", "../../node_modules/lib/x.js"],
  sourcesContent: [CART, "export const x = 1;"],
  names: ["addItem", "total", "reduce"],
  // col 10: addItem body (cart.ts:2:3); col 20: the call total(next) at cart.ts:3:10, named "total";
  // col 30: total's body at cart.ts:7:10, the call "reduce"; col 40: the library
  mappings: encode([[[10, 0, 1, 2], [20, 0, 2, 9, 1], [30, 0, 6, 9, 2], [40, 1, 0, 0]]]),
  ...extra,
});

let sql: ReturnType<typeof d1>;
beforeEach(() => {
  sql = d1();
  clearSourceMapCache();
});

describe("platform source maps: upload", () => {
  it("stores a plain map gzip-compressed with its row", async () => {
    const { bucket, store } = fakeBucket();
    const json = JSON.stringify(appMap());
    const r = await putSourceMap(sql.api, bucket, TOKEN, { file: "https://shop.example.com/assets/index-4f3a2b1c.js?v=2", release: "web@1.4.2", map: bytes(json) }, T0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.id).toMatch(/^[0-9a-f]{32}$/);
    const rows = sql.rows("SELECT * FROM sourcemaps");
    expect(rows).toHaveLength(1);
    const stored = store.get(sourceMapKey(TOKEN, r.id))!;
    expect(stored[0]).toBe(0x1f);
    expect(gunzipSync(stored).toString("utf8")).toBe(json);
    expect(rows[0]).toEqual({
      token: TOKEN,
      id: r.id,
      debug_id: null,
      file: "assets/index-4f3a2b1c.js",
      base: "index-4f3a2b1c.js",
      release: "web@1.4.2",
      size: stored.byteLength,
      raw: json.length,
      uploaded: T0.toISOString(),
      last_used: T0.toISOString(),
    });
  });

  it("stores a gzip upload as it came, and takes the file and the debug id from the map", async () => {
    const { bucket, store } = fakeBucket();
    const gz = new Uint8Array(gzipSync(JSON.stringify(appMap({ debug_id: DEBUG }))));
    const r = await putSourceMap(sql.api, bucket, TOKEN, { map: gz }, T0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([...store.get(sourceMapKey(TOKEN, r.id))!]).toEqual([...gz]);
    expect(sql.rows("SELECT debug_id, file, base, release, size FROM sourcemaps")).toEqual([{ debug_id: DEBUG_HEX, file: "index-4f3a2b1c.js", base: "index-4f3a2b1c.js", release: null, size: gz.byteLength }]);
    // a debug id given with the upload wins over the map's own
    const r2 = await putSourceMap(sql.api, bucket, TOKEN, { debugId: "00000000-0000-4000-8000-000000000001", file: "b.js", map: bytes(appMap({ debugId: DEBUG })) }, T0);
    expect(r2.ok).toBe(true);
    expect(sql.rows("SELECT debug_id FROM sourcemaps WHERE base = 'b.js'")).toEqual([{ debug_id: "00000000000040008000000000000001" }]);
    // a map with a debug id and no file at all
    const r3 = await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(appMap({ file: undefined, debugId: "11111111-1111-4111-8111-111111111111" })) }, T0);
    expect(r3.ok).toBe(true);
    expect(sql.rows("SELECT file, base FROM sourcemaps WHERE debug_id = '11111111111141118111111111111111'")).toEqual([{ file: null, base: null }]);
  });

  it("reads a map behind a byte order mark or the )]}' line", async () => {
    const { bucket } = fakeBucket();
    expect((await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(`﻿${JSON.stringify(appMap())}`) }, T0)).ok).toBe(true);
    expect((await putSourceMap(sql.api, bucket, TOKEN, { file: "x.js", map: bytes(`)]}'\n${JSON.stringify(appMap())}`) }, T0)).ok).toBe(true);
  });

  it("refuses what is not a map, with a plain reason, and stores nothing", async () => {
    const { bucket, store, calls } = fakeBucket();
    const cases: [Parameters<typeof putSourceMap>[3], string, RegExp][] = [
      [{ map: new Uint8Array(0) }, TOKEN, /empty/],
      [{ map: undefined as unknown as Uint8Array }, TOKEN, /empty/],
      [{ map: bytes("{nope") }, TOKEN, /not a source map: the map is not JSON/],
      [{ map: bytes({ ...appMap(), version: 2 }) }, TOKEN, /not version 3/],
      [{ map: bytes({ ...appMap(), mappings: "AA" }) }, TOKEN, /2 fields/],
      [{ map: new Uint8Array([0x1f, 0x8b, 1, 2, 3, 4]) }, TOKEN, /not valid gzip/],
      [{ map: bytes(appMap({ file: undefined })) }, TOKEN, /needs a debug id or the name of the file/],
      [{ map: bytes(appMap()), debugId: "nope" }, TOKEN, /not a UUID/],
      [{ map: bytes(appMap()), file: "https://shop.example.com/checkout" }, TOKEN, /file name/],
      [{ map: bytes(appMap()) }, "../../etc", /no app key/],
      [{ map: bytes(appMap()) }, "", /no app key/],
    ];
    for (const [up, token, error] of cases) {
      const r = await putSourceMap(sql.api, bucket, token, up, T0);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(error);
    }
    expect(calls.put).toBe(0);
    expect(store.size).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: 0 }]);
  });

  it("refuses a map over 32 MiB, plain or once decompressed", async () => {
    const { bucket, calls } = fakeBucket();
    const big = new Uint8Array(MAP_MAX_BYTES + 1).fill(32);
    const r1 = await putSourceMap(sql.api, bucket, TOKEN, { map: big }, T0);
    expect(r1).toEqual({ ok: false, error: "the map is over 32 MiB" });
    const bomb = new Uint8Array(gzipSync(Buffer.alloc(MAP_MAX_BYTES + 1024, 32)));
    expect(bomb.byteLength).toBeLessThan(100_000);
    const r2 = await putSourceMap(sql.api, bucket, TOKEN, { map: bomb }, T0);
    expect(r2).toEqual({ ok: false, error: "the map is over 32 MiB once decompressed" });
    expect(calls.put).toBe(0);
  });

  it("refuses a map of more than VALUES_MAX values before parsing it: 32 KB of gzip held 11 million objects", async () => {
    const { bucket, calls } = fakeBucket();
    const map = (n: number) => new Uint8Array(gzipSync(`{"version":3,"file":"a.js","sources":[],"mappings":"","names":[${"{},".repeat(n)}{}]}`));
    const bomb = map(10_900_000);
    expect(bomb.byteLength).toBeLessThan(40_000);
    const parse = JSON.parse;
    let parsed = 0;
    JSON.parse = ((...a: Parameters<typeof parse>) => (parsed++, parse(...a))) as typeof parse;
    try {
      expect(await putSourceMap(sql.api, bucket, TOKEN, { map: bomb }, T0)).toEqual({ ok: false, error: `not a source map: the map holds more than ${VALUES_MAX} values` });
      expect(parsed).toBe(0);
    } finally {
      JSON.parse = parse;
    }
    expect(calls.put).toBe(0);
    // what is inside a string is no value: a mappings string is nearly all commas, and a source's text holds any
    const text = bytes({ version: 3, file: "a.js", sources: ["a.ts"], sourcesContent: ['[{,"\\'.repeat(VALUES_MAX / 4)], names: [], mappings: `${",".repeat(VALUES_MAX)}AAAA` });
    expect((await putSourceMap(sql.api, bucket, TOKEN, { map: text }, T0)).ok).toBe(true);
  });

  it("replaces the map of the same debug id, or of the same release and file; the same upload is one map", async () => {
    const { bucket, store } = fakeBucket();
    const a = await putSourceMap(sql.api, bucket, TOKEN, { debugId: DEBUG, file: "assets/a-1.js", map: bytes(appMap()) }, T0);
    // the same upload again: the same id, one row, the object still there
    const again = await putSourceMap(sql.api, bucket, TOKEN, { debugId: DEBUG, file: "assets/a-1.js", map: bytes(appMap()) }, at(1));
    expect(again).toEqual(a);
    expect(sql.rows("SELECT id, uploaded FROM sourcemaps")).toEqual([{ id: a.ok && a.id, uploaded: at(1).toISOString() }]);
    expect(store.size).toBe(1);
    // another map of the same debug id replaces it, row and object
    const b = await putSourceMap(sql.api, bucket, TOKEN, { debugId: DEBUG, file: "assets/a-2.js", map: bytes(appMap({ names: ["n"] })) }, at(2));
    expect(b.ok && a.ok && b.id !== a.id).toBe(true);
    expect(sql.rows("SELECT id, base FROM sourcemaps")).toEqual([{ id: b.ok && b.id, base: "a-2.js" }]);
    expect([...store.keys()]).toEqual([sourceMapKey(TOKEN, b.ok ? b.id : "")]);
    // the same release and file replaces; another release, no release or another folder's file is kept next to it
    const c1 = await putSourceMap(sql.api, bucket, TOKEN, { release: "1.0", file: "main.js", map: bytes(appMap()) }, T0);
    const c2 = await putSourceMap(sql.api, bucket, TOKEN, { release: "1.1", file: "main.js", map: bytes(appMap()) }, T0);
    const c3 = await putSourceMap(sql.api, bucket, TOKEN, { file: "main.js", map: bytes(appMap()) }, T0);
    const c4 = await putSourceMap(sql.api, bucket, TOKEN, { release: "1.0", file: "main.js", map: bytes(appMap({ names: [] })) }, T0);
    const c5 = await putSourceMap(sql.api, bucket, TOKEN, { release: "1.0", file: "admin/main.js", map: bytes(appMap()) }, T0);
    expect([c1, c2, c3, c4, c5].every((r) => r.ok)).toBe(true);
    expect(sql.rows("SELECT release, file FROM sourcemaps WHERE base = 'main.js' ORDER BY release, file")).toEqual([
      { release: null, file: "main.js" },
      { release: "1.0", file: "admin/main.js" },
      { release: "1.0", file: "main.js" },
      { release: "1.1", file: "main.js" },
    ]);
    expect(store.has(sourceMapKey(TOKEN, c1.ok ? c1.id : ""))).toBe(false);
    expect(store.size).toBe(5);
    // another app's maps are never touched
    const o = await putSourceMap(sql.api, bucket, OTHER, { debugId: DEBUG, file: "assets/a-2.js", map: bytes(appMap()) }, T0);
    expect(o.ok).toBe(true);
    expect(sql.rows("SELECT token FROM sourcemaps WHERE debug_id = ?", DEBUG_HEX)).toHaveLength(2);
  });

  it("keeps an app within 2,000 maps: an upload removes the map used longest ago", async () => {
    const { bucket } = fakeBucket();
    sql.db.exec("BEGIN");
    const ins = sql.db.prepare("INSERT INTO sourcemaps (token, id, debug_id, file, base, release, size, raw, uploaded, last_used) VALUES (?, ?, NULL, ?, ?, NULL, 100, 200, ?, ?)");
    for (let i = 0; i < MAPS_MAX; i++) {
      const used = new Date(T0.getTime() - (MAPS_MAX - i) * 60_000).toISOString();
      ins.run(TOKEN, i.toString(16).padStart(32, "0"), `f${i}.js`, `f${i}.js`, used, used);
    }
    sql.db.exec("COMMIT");
    const { c, db } = counting(sql.api);
    const r = await putSourceMap(db, bucket, TOKEN, { file: "new.js", map: bytes(appMap()) }, T0);
    expect(r.ok).toBe(true);
    expect(c).toEqual({ statements: 5, batches: 2 });
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps WHERE token = ?", TOKEN)).toEqual([{ n: MAPS_MAX }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps WHERE id = ?", "0".repeat(32))).toEqual([{ n: 0 }]);
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps WHERE id = ?", "1".padStart(32, "0"))).toEqual([{ n: 1 }]);
  });

  it("keeps an app within 2 GiB, and refuses an upload when the maps it may remove are not enough", async () => {
    const { bucket, calls } = fakeBucket();
    const seed = (rows: [string, number, string][]) => {
      const ins = sql.db.prepare("INSERT INTO sourcemaps (token, id, debug_id, file, base, release, size, raw, uploaded, last_used) VALUES (?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?)");
      for (const [id, size, used] of rows) ins.run(TOKEN, id, `${id}.js`, `${id}.js`, size, size, used, used);
    };
    const half = APP_BYTES_MAX / 2;
    seed([
      ["a".repeat(32), half, at(-3).toISOString()],
      ["b".repeat(32), half - 10, at(-2).toISOString()],
    ]);
    const r = await putSourceMap(sql.api, bucket, TOKEN, { file: "new.js", map: bytes(appMap()) }, T0);
    expect(r.ok).toBe(true);
    expect(sql.rows("SELECT id FROM sourcemaps ORDER BY id").map((x) => x.id)).toEqual(["b".repeat(32), r.ok ? r.id : ""].sort());

    // EVICT_SCAN small maps used longest ago, then one that fills the rest: removing the small ones is not enough
    sql = d1();
    const rows: [string, number, string][] = [];
    for (let i = 0; i < EVICT_SCAN; i++) rows.push([i.toString(16).padStart(32, "0"), 1, at(-10).toISOString()]);
    rows.push(["f".repeat(32), APP_BYTES_MAX - EVICT_SCAN, at(-1).toISOString()]);
    seed(rows);
    const puts = calls.put;
    const refused = await putSourceMap(sql.api, bucket, TOKEN, { file: "new.js", map: bytes(appMap()) }, T0);
    expect(refused).toEqual({ ok: false, error: "this app is at its limit of 2,000 source maps or 2 GiB; delete some first" });
    expect(calls.put).toBe(puts);
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: EVICT_SCAN + 1 }]);
  });

  it("leaves no object behind when the row cannot be written", async () => {
    const { bucket, store } = fakeBucket();
    let n = 0;
    const db: D1Like = {
      prepare: (s) => sql.api.prepare(s),
      async batch(s) {
        if (++n === 2) throw new Error("D1 is down");
        return sql.api.batch(s);
      },
    };
    const r = await putSourceMap(db, bucket, TOKEN, { file: "a.js", map: bytes(appMap()) }, T0);
    expect(r).toEqual({ ok: false, error: "the map could not be saved; try again" });
    expect(store.size).toBe(0);
    const broken = { ...bucket, put: async () => Promise.reject(new Error("R2 is down")) };
    expect(await putSourceMap(sql.api, broken, TOKEN, { file: "a.js", map: bytes(appMap()) }, T0)).toEqual({ ok: false, error: "the map could not be stored; try again" });
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: 0 }]);
    // a time that is not one is refused before the object is written (it was written, then the row failed)
    expect((await putSourceMap(sql.api, bucket, TOKEN, { file: "a.js", map: bytes(appMap()) }, new Date(Number.NaN))).ok).toBe(false);
    expect(store.size).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------- symbolication

const FILE = "assets/index-4f3a2b1c.js";

describe("platform source maps: symbolication", () => {
  it("maps a parsed stack end to end: places, the function from the caller's call site, library frames, context", async () => {
    const { bucket } = fakeBucket();
    await putSourceMap(sql.api, bucket, TOKEN, { file: "https://shop.example.com/assets/index-4f3a2b1c.js", release: "web@1.4.2", map: bytes(appMap()) }, T0);
    const stack = [
      "TypeError: Cannot read properties of undefined (reading 'price')",
      "    at Array.reduce (<anonymous>)",
      "    at o (https://shop.example.com/assets/index-4f3a2b1c.js:1:35)",
      "    at r (https://shop.example.com/assets/index-4f3a2b1c.js:1:25)",
      "    at HTMLButtonElement.<anonymous> (https://shop.example.com/assets/index-4f3a2b1c.js:1:45)",
    ].join("\n");
    const frames = cleanFrames(parseStack(stack));
    expect(frames.map((f) => f.file)).toEqual([FILE, FILE, FILE, undefined]);
    const { c, db } = counting(sql.api);
    const r = await symbolicate(db, bucket, TOKEN, frames, { release: "web@1.4.2" }, T0);
    expect(r.mapped).toBe(3);
    expect(c.statements).toBe(1);
    expect(r.frames[0]).toEqual({ fn: "HTMLButtonElement.<anonymous>", file: FILE, line: 1, col: 45, orig: { file: "node_modules/lib/x.js", line: 1, col: 1, lib: true, context: { pre: [], line: "export const x = 1;", post: [] } } });
    expect(r.frames[1]).toMatchObject({ fn: "r", orig: { file: "src/cart.ts", line: 3, col: 10, context: { pre: ["export function addItem(cart, item) {", "  const next = [...cart, item];"], line: "  return total(next);", post: ["}", "", "export function total(items) {", "  return items.reduce((s, i) => s + i.price, 0);", "}"] } } });
    expect(r.frames[1]!.orig!.fn).toBeUndefined();
    // the function of frame 2 is named at its caller's call site (frame 1 calls total)
    expect(r.frames[2]).toMatchObject({ fn: "o", orig: { file: "src/cart.ts", line: 7, col: 10, fn: "total" } });
    expect(r.frames[3]).toEqual({ fn: "Array.reduce" });
    // the input is not changed
    expect(frames[1]).toEqual({ fn: "r", file: FILE, line: 1, col: 25 });
  });

  it("finds a map by debug id first, then by release and base name, then by base name alone", async () => {
    const { bucket } = fakeBucket();
    const tag = (n: number) => appMap({ sources: [`src/m${n}.ts`], sourcesContent: [], ignoreList: [], mappings: encode([[[0, 0, n, 0]]]) });
    // m1: debug id D, for another file name; m2: release r1 of x.js; m3: release r2 of x.js
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: DEBUG, file: "other.js", map: bytes(tag(1)) }, T0);
    await putSourceMap(sql.api, bucket, TOKEN, { release: "r1", file: "x.js", map: bytes(tag(2)) }, T0);
    const m3 = await putSourceMap(sql.api, bucket, TOKEN, { release: "r2", file: "x.js", map: bytes(tag(3)) }, T0);
    const frame = [{ fn: "a", file: "static/x.js", line: 1, col: 1 }];
    const file = async (hints: Parameters<typeof symbolicate>[4]) => (await symbolicate(sql.api, bucket, TOKEN, frame, hints, T0)).frames[0]!.orig?.file;
    expect(await file({ debugIds: { "static/x.js": DEBUG }, release: "r1" })).toBe("src/m1.ts");
    expect(await file({ debugIds: { "static/x.js": DEBUG.replace(/-/g, "").toUpperCase() }, release: "r1" })).toBe("src/m1.ts");
    // an unknown debug id falls back to the release and base name
    expect(await file({ debugIds: { "static/x.js": "00000000-0000-4000-8000-00000000000f" }, release: "r1" })).toBe("src/m2.ts");
    expect(await file({ release: "r2" })).toBe("src/m3.ts");
    // two maps have x.js and neither is of this release: none is guessed
    expect(await file({ release: "r9" })).toBeUndefined();
    expect(await file({})).toBeUndefined();
    // with one map of x.js left, the base name alone finds it for a frame that names no release; a frame of another
    // release gets none, because x.js holds other code in each
    await deleteSourceMap(sql.api, bucket, TOKEN, m3.ok ? m3.id : "");
    expect(await file({ release: null })).toBe("src/m2.ts");
    expect(await file({ release: "r9" })).toBeUndefined();
    // another app's key finds nothing
    expect((await symbolicate(sql.api, bucket, OTHER, frame, { release: "r1" }, T0)).mapped).toBe(0);
  });

  it("gives a frame the map of its own file among several of one name, and none when it cannot tell", async () => {
    const { bucket } = fakeBucket();
    const map = (source: string) => bytes(appMap({ file: undefined, sources: [source], sourcesContent: [], ignoreList: [], mappings: "AAAA" }));
    const put = (file: string, source: string, day = 0) => putSourceMap(sql.api, bucket, TOKEN, { file, release: "api@1", map: map(source) }, at(day));
    // what tsc writes: an index.js in every folder, with no debug ids
    await put("dist/users/index.js", "src/users/index.ts");
    await put("dist/orders/index.js", "src/orders/index.ts", 1);
    const read = async (file: string, release = "api@1") => (await symbolicate(sql.api, bucket, TOKEN, [{ file, line: 1, col: 1 }], { release }, at(2))).frames[0]!.orig?.file;
    expect(await read("/app/dist/users/index.js")).toBe("src/users/index.ts");
    expect(await read("/app/dist/orders/index.js")).toBe("src/orders/index.ts");
    // a folder no map names, or none at all: either would be a guess
    expect(await read("/app/dist/billing/index.js")).toBeUndefined();
    expect(await read("index.js")).toBeUndefined();
    // a map uploaded under the name alone is the file at the top of the uploaded folder
    await put("index.js", "src/index.ts", 2);
    expect(await read("index.js")).toBe("src/index.ts");
    expect(await read("/app/dist/index.js")).toBe("src/index.ts");
    expect(await read("/app/dist/users/index.js")).toBe("src/users/index.ts");
    // the only map of a name is used whatever folder the app was copied to
    await put("dist/server.js", "src/server.ts");
    expect(await read("/srv/app/server.js")).toBe("src/server.ts");
    // debug ids the frame does not know change nothing: a framework's page.js of every route
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", file: "server/app/cart/page.js", release: "api@1", map: map("app/cart/page.tsx") }, T0);
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", file: "server/app/login/page.js", release: "api@1", map: map("app/login/page.tsx") }, at(1));
    expect(await read("/app/.next/server/app/cart/page.js")).toBe("app/cart/page.tsx");
  });

  it("reads another release's map only under a name with a content hash", async () => {
    const { bucket } = fakeBucket();
    const names = ["dist/server.js", "assets/index-DiwrgTda.js", "static/main.4f3a2b1c.js", "assets/user-settings.js"];
    for (const file of names) await putSourceMap(sql.api, bucket, TOKEN, { file, release: "1.0.0", map: bytes(appMap({ file: undefined, sources: ["src/a.ts"], sourcesContent: [], mappings: "AAAA" })) }, T0);
    const mapped = async (file: string, release: string | null) => (await symbolicate(sql.api, bucket, TOKEN, [{ file, line: 1, col: 1 }], { release }, T0)).mapped === 1;
    expect(await Promise.all(names.map((f) => mapped(f, "1.0.0")))).toEqual([true, true, true, true]);
    expect(await Promise.all(names.map((f) => mapped(f, null)))).toEqual([true, true, true, true]);
    // the same hash is the same content, whatever the release is called
    expect(await Promise.all(names.map((f) => mapped(f, "2.0.0")))).toEqual([false, true, true, false]);
  });

  it("keeps decoded maps by what they weigh in memory, not by their JSON's size", async () => {
    const { bucket, calls } = fakeBucket();
    const put = (name: string, segments: number) => putSourceMap(sql.api, bucket, TOKEN, { file: name, map: new Uint8Array(gzipSync(`{"version":3,"sources":["a.ts"],"names":[],"mappings":"${"A,".repeat(segments - 1)}A"}`)) }, T0);
    const read = async (...files: string[]) => {
      const before = calls.get;
      await symbolicate(sql.api, bucket, TOKEN, files.map((file) => ({ file, line: 1, col: 1 })), {}, T0);
      return calls.get - before;
    };
    // 20 bytes a segment: 1.9 million are 38 MB of a 3.8 MB map, more than the cache holds
    expect((await put("huge.js", 1_900_000)).ok).toBe(true);
    expect(CACHE_BYTES_MAX).toBeLessThan(1_900_000 * 20);
    expect([await read("huge.js"), await read("huge.js")]).toEqual([1, 1]);
    // two of 14 MB are over it together: the one read last stays
    await put("a.js", 700_000);
    await put("b.js", 700_000);
    expect([await read("a.js"), await read("a.js")]).toEqual([1, 0]);
    expect([await read("b.js"), await read("b.js"), await read("a.js")]).toEqual([1, 0, 1]);
    // small ones stay as before
    await put("c.js", 10);
    expect([await read("c.js"), await read("a.js", "c.js")]).toEqual([1, 0]);
  });

  it("reads at most 4 maps per call, the frames nearest the raise first, and caches 2 decoded maps", async () => {
    const { bucket, calls } = fakeBucket();
    for (let n = 0; n < 6; n++) await putSourceMap(sql.api, bucket, TOKEN, { file: `chunk-${n}.js`, map: bytes(appMap({ file: undefined, sources: [`src/c${n}.ts`], sourcesContent: [], mappings: "AAAA" })) }, T0);
    const frames = Array.from({ length: 6 }, (_, n) => ({ fn: `f${n}`, file: `assets/chunk-${n}.js`, line: 1, col: 1 }));
    const { c, db } = counting(sql.api);
    const r = await symbolicate(db, bucket, TOKEN, frames, {}, T0);
    expect(r.mapped).toBe(MAPS_PER_CALL);
    expect(r.frames.map((f) => f.orig?.file)).toEqual([undefined, undefined, "src/c2.ts", "src/c3.ts", "src/c4.ts", "src/c5.ts"]);
    expect(calls.get).toBe(4);
    expect(c.statements).toBe(1);
    // the two maps read last stay decoded in this isolate
    const last = frames.slice(2, 4);
    await symbolicate(sql.api, bucket, TOKEN, last, {}, T0);
    expect(calls.get).toBe(4);
    clearSourceMapCache();
    await symbolicate(sql.api, bucket, TOKEN, last, {}, T0);
    expect(calls.get).toBe(6);
  });

  it("moves last_used at most once a day per map, in one write", async () => {
    const { bucket } = fakeBucket();
    await putSourceMap(sql.api, bucket, TOKEN, { file: "a.js", map: bytes(appMap()) }, T0);
    const frames = [{ file: "a.js", line: 1, col: 11 }];
    const run = async (now: Date) => {
      const { c, db } = counting(sql.api);
      const r = await symbolicate(db, bucket, TOKEN, frames, {}, now);
      expect(r.mapped).toBe(1);
      return c.statements;
    };
    const used = () => sql.rows("SELECT last_used FROM sourcemaps")[0]!.last_used;
    expect(await run(new Date(T0.getTime() + 12 * 3_600_000))).toBe(1);
    expect(used()).toBe(T0.toISOString());
    expect(await run(at(2))).toBe(2);
    expect(used()).toBe(at(2).toISOString());
    expect(await run(new Date(at(2).getTime() + 3_600_000))).toBe(1);
    expect(used()).toBe(at(2).toISOString());
  });

  it("maps a frame through an index map", async () => {
    const { bucket } = fakeBucket();
    const sectioned = {
      version: 3,
      file: "bundle.js",
      sections: [
        { offset: { line: 0, column: 0 }, map: { version: 3, sources: ["a.ts"], names: [], mappings: "AAAA" } },
        { offset: { line: 0, column: 500 }, map: { version: 3, sources: ["b.ts"], names: [], sourcesContent: ["b1\nb2"], mappings: encode([[[0, 0, 1, 4]]]) } },
      ],
    };
    expect((await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(sectioned) }, T0)).ok).toBe(true);
    const r = await symbolicate(sql.api, bucket, TOKEN, [{ file: "bundle.js", line: 1, col: 600 }], {}, T0);
    expect(r.frames[0]!.orig).toEqual({ file: "b.ts", line: 2, col: 5, context: { pre: ["b1"], line: "b2", post: [] } });
  });

  it("leaves frames as they were when a map is missing or broken, the database fails, or the input is not frames", async () => {
    const { bucket, store } = fakeBucket();
    const a = await putSourceMap(sql.api, bucket, TOKEN, { file: "a.js", map: bytes(appMap()) }, T0);
    const b = await putSourceMap(sql.api, bucket, TOKEN, { file: "b.js", map: bytes(appMap()) }, T0);
    store.delete(sourceMapKey(TOKEN, a.ok ? a.id : ""));
    store.set(sourceMapKey(TOKEN, b.ok ? b.id : ""), new Uint8Array(gzipSync("{broken")));
    const frames = [
      { fn: "x", file: "a.js", line: 1, col: 11 },
      { fn: "y", file: "b.js", line: 1, col: 11 },
      { fn: "z", file: "c.js", line: 1 },
      { fn: "w" },
    ];
    const r = await symbolicate(sql.api, bucket, TOKEN, frames, {}, T0);
    expect(r).toEqual({ frames, mapped: 0 });
    const down: D1Like = { prepare: () => { throw new Error("down"); }, batch: async () => { throw new Error("down"); } };
    expect(await symbolicate(down, bucket, TOKEN, frames, {}, T0)).toEqual({ frames, mapped: 0 });
    const noGet = { put: bucket.put };
    expect((await symbolicate(sql.api, noGet, TOKEN, frames, {}, T0)).mapped).toBe(0);
    for (const v of [null, undefined, 5, "x", {}]) expect(await symbolicate(sql.api, bucket, TOKEN, v as never, {}, T0)).toEqual({ frames: [], mapped: 0 });
    expect((await symbolicate(sql.api, bucket, TOKEN, frames, null as never, T0)).mapped).toBe(0);
    expect((await symbolicate(sql.api, bucket, "../x", frames, {}, T0)).mapped).toBe(0);
  });

  it("stays bounded with 50 frames of 50 files and hostile hints", async () => {
    const { bucket, calls } = fakeBucket();
    for (let n = 0; n < 10; n++) await putSourceMap(sql.api, bucket, TOKEN, { file: `f${n}.js`, map: bytes(appMap({ file: undefined })) }, T0);
    const frames = Array.from({ length: 80 }, (_, n) => ({ file: `f${n % 50}.js`, line: 1, col: 11 }));
    const debugIds: Record<string, string> = {};
    for (let n = 0; n < 50; n++) debugIds[`f${n}.js`] = n % 2 ? `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000` : "x".repeat(10_000);
    const { c, db } = counting(sql.api);
    const r = await symbolicate(db, bucket, TOKEN, frames, { debugIds, release: "r".repeat(5000) }, T0);
    expect(r.frames).toHaveLength(80);
    expect(r.mapped).toBeGreaterThan(0);
    expect(calls.get).toBe(MAPS_PER_CALL);
    expect(c.statements).toBe(1);
  });

  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const one = (source: string) => bytes({ version: 3, sources: [source], names: [], mappings: "AAAA" });

  it("keeps two maps of one release and base name that have debug ids of their own, and maps each frame to its own", async () => {
    const { bucket, store } = fakeBucket();
    // a framework writes a page.js for every route of one release: each upload replaced the one before, and the
    // first route's frames were then mapped to the second route's source
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: A, file: "server/app/dashboard/page.js", release: "1.0", map: one("app/dashboard/page.tsx") }, T0);
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: B, file: "server/app/settings/page.js", release: "1.0", map: one("app/settings/page.tsx") }, T0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: 2 }]);
    expect(store.size).toBe(2);
    const frames = [
      { file: "server/app/dashboard/page.js", line: 1, col: 1 },
      { file: "server/app/settings/page.js", line: 1, col: 1 },
    ];
    const r = await symbolicate(sql.api, bucket, TOKEN, frames, { debugIds: { [frames[0]!.file]: A, [frames[1]!.file]: B }, release: "1.0" }, T0);
    expect(r.frames.map((f) => f.orig?.file)).toEqual(["app/dashboard/page.tsx", "app/settings/page.tsx"]);
    // without debug ids the release and the file still name one map: a plain upload replaces the one of its file, and a
    // later upload with a debug id replaces the plain one
    const cart = "server/app/cart/page.js";
    const kept = () => sql.rows("SELECT debug_id FROM sourcemaps WHERE file = ?", cart);
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: C, file: cart, release: "1.0", map: one("cart.tsx") }, T0);
    await putSourceMap(sql.api, bucket, TOKEN, { file: cart, release: "1.0", map: one("plain.tsx") }, at(1));
    expect(kept()).toEqual([{ debug_id: null }]);
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: C, file: cart, release: "1.0", map: one("again.tsx") }, at(2));
    expect(kept()).toEqual([{ debug_id: C.replace(/-/g, "") }]);
    expect(store.size).toBe(3);
  });

  it("never gives a frame whose debug id is known a map of another debug id", async () => {
    const { bucket } = fakeBucket();
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: B, file: "x.js", release: "1.0", map: one("b.tsx") }, T0);
    const frame = [{ file: "assets/x.js", line: 1, col: 1 }];
    const file = async (hints: Parameters<typeof symbolicate>[4]) => (await symbolicate(sql.api, bucket, TOKEN, frame, hints, T0)).frames[0]!.orig?.file;
    // by the release and base name, and by the base name alone: another build's map, not this frame's
    expect(await file({ debugIds: { "assets/x.js": A }, release: "1.0" })).toBeUndefined();
    expect(await file({ debugIds: { "assets/x.js": A }, release: "2.0" })).toBeUndefined();
    // without the frame's debug id it is the best there is
    expect(await file({ release: "1.0" })).toBe("b.tsx");
    expect(await file({})).toBe("b.tsx");
    // a map with no debug id is still a fallback for a frame with one
    await putSourceMap(sql.api, bucket, TOKEN, { file: "x.js", release: "2.0", map: one("plain.tsx") }, T0);
    expect(await file({ debugIds: { "assets/x.js": A }, release: "2.0" })).toBe("plain.tsx");
    expect(await file({ debugIds: { "assets/x.js": B }, release: "2.0" })).toBe("b.tsx");
  });

  it("finds a frame's debug id among 400 maps of the same release and base name, in one read", async () => {
    const { bucket } = fakeBucket();
    const target = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await putSourceMap(sql.api, bucket, TOKEN, { debugId: target, file: "page.js", release: "1.0", map: one("target.tsx") }, at(-2));
    const ins = sql.db.prepare("INSERT INTO sourcemaps (token, id, debug_id, file, base, release, size, raw, uploaded, last_used) VALUES (?, ?, ?, 'page.js', 'page.js', '1.0', 1, 1, ?, ?)");
    for (let i = 0; i < 400; i++) {
      const t = new Date(T0.getTime() - 86_400_000 + i * 1000).toISOString();
      ins.run(TOKEN, i.toString(16).padStart(32, "0"), (i + 1).toString(16).padStart(32, "0"), t, t);
    }
    const { c, db } = counting(sql.api);
    const r = await symbolicate(db, bucket, TOKEN, [{ file: "page.js", line: 1, col: 1 }], { debugIds: { "page.js": target }, release: "1.0" }, T0);
    expect(r.frames[0]!.orig?.file).toBe("target.tsx");
    // the read, and the write that moves the target's last_used
    expect(c.statements).toBe(2);
  });
});

// --------------------------------------------------------------------------------------------- list, delete, sweep, forget

describe("platform source maps: list, delete, sweep, forget", () => {
  it("lists an app's maps, the one uploaded last first, with the totals", async () => {
    const { bucket } = fakeBucket();
    const a = await putSourceMap(sql.api, bucket, TOKEN, { debugId: DEBUG, map: bytes(appMap()) }, T0);
    const b = await putSourceMap(sql.api, bucket, TOKEN, { release: "1.0", file: "b.js", map: bytes(appMap()) }, at(1));
    await putSourceMap(sql.api, bucket, OTHER, { file: "c.js", map: bytes(appMap()) }, T0);
    const l = await listSourceMaps(sql.api, TOKEN);
    expect(l.count).toBe(2);
    expect(l.maps.map((m) => m.id)).toEqual([b.ok && b.id, a.ok && a.id]);
    expect(l.bytes).toBe(l.maps[0]!.size + l.maps[1]!.size);
    expect(l.maps[1]).toMatchObject({ debugId: DEBUG, file: "index-4f3a2b1c.js", release: null, uploaded: T0.toISOString(), lastUsed: T0.toISOString() });
    expect(l.maps[0]).toMatchObject({ debugId: null, file: "b.js", release: "1.0" });
    expect(await listSourceMaps(sql.api, "../x")).toEqual({ maps: [], count: 0, bytes: 0 });
  });

  it("deletes one map of one app, never another app's", async () => {
    const { bucket, store } = fakeBucket();
    const a = await putSourceMap(sql.api, bucket, TOKEN, { file: "a.js", map: bytes(appMap()) }, T0);
    const id = a.ok ? a.id : "";
    expect(await deleteSourceMap(sql.api, bucket, OTHER, id)).toBe(false);
    expect(await deleteSourceMap(sql.api, bucket, TOKEN, "nope")).toBe(false);
    expect(await deleteSourceMap(sql.api, bucket, TOKEN, id)).toBe(true);
    expect(store.size).toBe(0);
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: 0 }]);
    expect(await deleteSourceMap(sql.api, bucket, TOKEN, id)).toBe(false);
  });

  it("sweeps maps not used or uploaded for 90 days, at most 500 a run", async () => {
    const { bucket, store } = fakeBucket();
    const old = await putSourceMap(sql.api, bucket, TOKEN, { file: "old.js", map: bytes(appMap()) }, at(-100));
    const used = await putSourceMap(sql.api, bucket, TOKEN, { file: "used.js", map: bytes(appMap()) }, at(-100));
    const fresh = await putSourceMap(sql.api, bucket, TOKEN, { file: "fresh.js", map: bytes(appMap()) }, at(-10));
    await symbolicate(sql.api, bucket, TOKEN, [{ file: "used.js", line: 1, col: 11 }], {}, at(-5));
    expect(await sweepSourceMaps(sql.api, bucket, T0)).toEqual({ deleted: 1, more: false });
    expect(sql.rows("SELECT id FROM sourcemaps ORDER BY id").map((r) => r.id)).toEqual([used.ok && used.id, fresh.ok && fresh.id].sort());
    expect(store.has(sourceMapKey(TOKEN, old.ok ? old.id : ""))).toBe(false);
    expect(store.size).toBe(2);
    // a shorter keep (the map used 5 days ago stays), and one that is not a number of days (90)
    expect(await sweepSourceMaps(sql.api, bucket, T0, 7)).toEqual({ deleted: 1, more: false });
    expect(await sweepSourceMaps(sql.api, bucket, T0, NaN)).toEqual({ deleted: 0, more: false });
    expect(sql.rows("SELECT id FROM sourcemaps")).toEqual([{ id: used.ok && used.id }]);

    const ins = sql.db.prepare("INSERT INTO sourcemaps (token, id, debug_id, file, base, release, size, raw, uploaded, last_used) VALUES (?, ?, NULL, 'a.js', 'a.js', NULL, 1, 1, ?, ?)");
    const long = at(-200).toISOString();
    for (let i = 0; i < SWEEP_MAX + 100; i++) ins.run(i % 2 ? TOKEN : OTHER, i.toString(16).padStart(32, "0"), long, long);
    const { c, db } = counting(sql.api);
    expect(await sweepSourceMaps(db, bucket, T0)).toEqual({ deleted: SWEEP_MAX, more: true });
    expect(c.statements).toBe(2);
    expect(await sweepSourceMaps(sql.api, bucket, T0)).toEqual({ deleted: 100, more: false });
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: 1 }]);
    // when R2 fails nothing is deleted from D1: the next run tries again
    const ok1 = await putSourceMap(sql.api, bucket, TOKEN, { file: "x.js", map: bytes(appMap()) }, at(-100));
    expect(ok1.ok).toBe(true);
    const failing = { ...bucket, delete: async () => Promise.reject(new Error("R2 is down")) };
    expect(await sweepSourceMaps(sql.api, failing, T0)).toEqual({ deleted: 0, more: true });
    expect(sql.rows("SELECT COUNT(*) AS n FROM sourcemaps")).toEqual([{ n: 2 }]);
  });

  it("forgets every map of one app, objects no row names included", async () => {
    const { bucket, store } = fakeBucket();
    await putSourceMap(sql.api, bucket, TOKEN, { file: "a.js", map: bytes(appMap()) }, T0);
    await putSourceMap(sql.api, bucket, TOKEN, { file: "b.js", map: bytes(appMap()) }, T0);
    await putSourceMap(sql.api, bucket, OTHER, { file: "a.js", map: bytes(appMap()) }, T0);
    store.set(`sourcemaps/${TOKEN}/${"e".repeat(32)}.json.gz`, new Uint8Array([1]));
    expect(await forgetSourceMaps(sql.api, bucket, TOKEN)).toEqual({ deleted: 2 });
    expect([...store.keys()].every((k) => k.startsWith(`sourcemaps/${OTHER}/`))).toBe(true);
    expect(store.size).toBe(1);
    expect(sql.rows("SELECT token FROM sourcemaps")).toEqual([{ token: OTHER }]);
    expect(await forgetSourceMaps(sql.api, bucket, "")).toEqual({ deleted: 0 });
  });
});

describe("platform source maps: a program's map (npx genclass symbols)", () => {
  const native = (extra: Record<string, unknown> = {}) => ({
    version: 3,
    file: "Harbor",
    debugId: DEBUG,
    x_genclass: "native",
    sources: ["Sources/Card.swift", "Pods/Pod/Pod.swift"],
    names: ["addCard()", "savePhoto(_:)", "savePhoto(_:)\nIndex out of range", "Pod.load(_:)"],
    ignoreList: [1],
    mappings: encode([[[0, 0, 12, 0, 0], [16, 0, 9, 0, 1], [20, 0, 9, 0, 2], [21], [32, 1, 2, 0, 3]]]),
    ...extra,
  });
  const frame = (col: number, fn = "0x40") => ({ fn, file: "Harbor", line: 1, col, app: true as const });
  const batch = (over: Record<string, unknown> = {}, error: Record<string, unknown> = {}) =>
    ({
      source: "other", sdk: "genclass-apple/0.1.0", service: "Harbor", release: "Harbor@2.4.0+118", environment: "production", platform: "ios",
      spans: [], logs: [], metrics: [], checkins: [], sessions: [], vitals: [],
      errors: [{ type: "Fatal error", message: "A check in the app's own code failed", level: "fatal", handled: false, ts: T0.getTime(), frames: [{ fn: "start", file: "dyld" }, frame(33), frame(5), frame(25), frame(21)], debugIds: { Harbor: DEBUG }, ...error }],
      ...over,
    }) as unknown as PBatch;

  it("names a frame by itself, not by its caller, and keeps the reason apart", async () => {
    const { bucket } = fakeBucket();
    await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(native()) }, T0);
    const r = await symbolicate(sql.api, bucket, TOKEN, [frame(5), frame(21)], { debugIds: { Harbor: DEBUG } }, T0);
    expect(r.frames.map((f) => f.orig)).toMatchObject([{ fn: "addCard()", line: 13 }, { fn: "savePhoto(_:)", why: "Index out of range", line: 10 }]);
  });
  it("gives a crash its functions, lines and reason before it is grouped", async () => {
    const { bucket } = fakeBucket();
    await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(native()) }, T0);
    const b = await resolveNative(sql.api, bucket, TOKEN, batch(), T0);
    expect(b.errors[0]!.message).toBe("Index out of range");
    expect(b.errors[0]!.frames).toEqual([
      { fn: "start", file: "dyld" },
      { fn: "Pod.load(_:)", file: "Pods/Pod/Pod.swift", line: 3 },
      { fn: "addCard()", file: "Sources/Card.swift", line: 13, app: true },
      // the compiler's own code between the two is gone
      { fn: "savePhoto(_:)", file: "Sources/Card.swift", line: 10, app: true },
    ]);
    // the same crash in the next build, at other places, is the same issue
    const next = "85314830-023f-4cf1-a267-535f4e37bb18";
    await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(native({ debugId: next, mappings: encode([[[100, 0, 14, 0, 0], [116, 0, 11, 0, 1], [120, 0, 11, 0, 2]]]) })) }, T0);
    const n = await resolveNative(sql.api, bucket, TOKEN, batch({ release: "Harbor@2.5.0+119" }, { debugIds: { Harbor: next }, frames: [frame(105), frame(121)] }), T0);
    expect(fingerprintOf(n.errors[0]!).key).toBe(fingerprintOf(b.errors[0]!).key);
  });
  it("keeps the app's own message, and an error whose build was not sent as it came", async () => {
    const { bucket } = fakeBucket();
    const b = batch({}, { message: "no clinic" });
    expect((await resolveNative(sql.api, bucket, TOKEN, b, T0)).errors[0]).toEqual(b.errors[0]);
    await putSourceMap(sql.api, bucket, TOKEN, { map: bytes(native()) }, T0);
    expect((await resolveNative(sql.api, bucket, TOKEN, b, T0)).errors[0]!.message).toBe("no clinic");
  });
  it("keeps a screen's name as it is, and a page's route as a path", () => {
    const body = (sdk: string) => ({ schema: "genclass-ingest/1", source: "other", sdk, errors: [{ type: "E", route: "Insurance card", crumbs: [{ ago: 5, kind: "nav", label: "Bookings" }] }] });
    const app = readIngest(body("genclass-apple/0.1.0"), T0.getTime())!.errors[0]!;
    expect([app.route, app.crumbs![0]!.label]).toEqual(["Insurance card", "Bookings"]);
    const page = readIngest(body("my-sdk/1.0.0"), T0.getTime())!.errors[0]!;
    expect([page.route, page.crumbs![0]!.label]).toEqual(["/Insurance card", "/Bookings"]);
  });
  it("reads nothing for any other SDK", async () => {
    const { bucket } = fakeBucket();
    const { c, db } = counting(sql.api);
    const b = batch({ sdk: "genclass-node/1.0.0" });
    expect(await resolveNative(db, bucket, TOKEN, b, T0)).toBe(b);
    expect(c.statements).toBe(0);
  });
});
