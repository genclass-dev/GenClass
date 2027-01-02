// Source maps (owner request, 2026-12-05; docs/platform/STATUS.md): an app uploads the maps of its built files, and a
// minified frame of an error is shown as the place in the app's own source. Decoding (pure), storage (D1 rows,
// migration 0057, and the maps in R2) and symbolication.
//
// Decoding (buildSourceMapIndex, parseSourceMap; ECMA-426, https://tc39.es/ecma426/):
// - A version 3 map, or an index map with `sections` (each section a regular map at an offset; an index map inside a
//   section is refused). `mappings` is decoded once: one Int32Array holds every segment (generated column, source,
//   original line, original column, name; -1 for none) and a Uint32Array holds where each generated line starts, so
//   a line's segments are one slice of it. A line whose segments are out of order is sorted once, in place.
// - The lines and segments are counted before anything is allocated (an empty segment counts for none), and a map of
//   more than LINES_MAX lines or SEGMENTS_MAX segments over all its sections is refused: the decoded index is at most
//   20 bytes a segment and 4 a line, never more however the map is written. The map's sources, names and
//   sourcesContent are kept as JSON.parse gave them and read at a lookup: nothing is worked out per source at decode.
// - originalPositionFor(line, col) takes 1-based numbers, as a frame carries them, and answers 1-based numbers. The
//   segment at or before the column on the same generated line wins (of several at one column, the first); a column
//   before the line's first segment, a segment with one field and a segment that names no valid source are
//   unmapped. `sourceRoot` is put in front of every source (with a "/" between them when it has none); a source and a
//   name are given out with at most SOURCE_NAME_MAX characters.
// - `ignoreList` (else the older `x_google_ignoreList`) marks a source as a library's; a source under node_modules is
//   also counted as one.
// - contextFor indexes the first SOURCE_LINES_MAX lines of a source's text when it is first asked (4 bytes a line,
//   LINE_INDEX_MAX line starts kept over a map's sources); a line past them gets no context.
// - A malformed map gives { ok: false, error }, never an exception: not an object, a version other than 3, mappings
//   that are not a string, sources that are not a list, a character outside Base64 in mappings, a segment of 2, 3 or
//   more than 5 fields, a number of more than 32 bits, sections out of order, too many lines or segments. Empty
//   segments (",,") are passed over.
// - The work is linear in the map's size (a line that must be sorted adds n log n for it). On a laptop a 5 MB mappings
//   string decodes in 20 to 50 ms, and a 30 MB map, JSON.parse included, in about 170 ms;
//   test/platform-sourcemaps.test.ts holds 5 MB under 1,500 ms.
//
// Storage:
// - A map is stored gzip-compressed in R2 under "sourcemaps/<token>/<id>.json.gz", as it was uploaded when it was
//   gzip already. Its row (migration 0057) holds its debug id, the generated file's name as a frame keeps it
//   (src/sentry.ts filePath) and the last part of it (`base`), the release (as src/platform/model.ts cleans a batch's
//   release), the stored and the decoded size, the upload's time and when a frame was last looked up in it.
// - The id is the first 32 hex characters of a SHA-256 over the app's token, the debug id, the release, the file and
//   a SHA-256 of the map's bytes: the same upload gives the same id, any other upload another id, so an object is
//   never overwritten with other content.
// - An upload of the same debug id, or of the same release and file, replaces the maps that had them; of the same
//   release and file only when the upload or the old map has no debug id. Two files of one base name are kept next to
//   each other (tsc writes an "index.js" in every folder, a framework a "page.js" for every route). An app
//   keeps at most MAPS_MAX maps and APP_BYTES_MAX stored bytes: an upload past that removes the maps used longest
//   ago (at most EVICT_SCAN looked at); when that is not enough the upload is refused. Two uploads at the same moment
//   can pass the limits by one map each.
// - The map is refused when it is not gzip or JSON, is over MAP_MAX_BYTES (decoded), holds more than VALUES_MAX values
//   (counted before it is parsed: a few KB of gzip can hold millions of empty objects), is not a valid map (decoded in
//   full, so the person uploading learns it now), or has neither a debug id nor a file name (it could never be found).
//
// Symbolication (symbolicate): a frame's map is found by its debug id (hints.debugIds[file]), else by the release and
// the file's base name, else by the base name alone when exactly one map of the app has it. A place in the wrong source
// is worse than none, so: of several maps of one release and base name the one whose path ends most like the frame's is
// taken, and none when two files fit as well (nearest); a map of another release only under a name with a content hash
// (a "server.js" holds other code in each release), unless the frame or the map names no release; and a frame whose
// debug id is known falls back only to a map with no debug id, because a map of another debug id is another file's or
// another build's. Of the release and each base name the read gives at most 2 x MAPS_PER_NAME maps (the newest with a
// debug id and the newest without), the frames' debug ids first, so many maps of one name never crowd those out. At most
// MAPS_PER_CALL maps are read per call (the frames nearest the raise first); the rest stay as they were. A small cache
// per isolate keeps CACHE_MAPS decoded maps (of at most CACHE_RAW_MAX bytes each, and CACHE_BYTES_MAX decoded, together)
// by id. A mapped frame's function is the name the map gives at its caller's mapped position (the call site names the function called), as source-map-support reads
// it. Context lines come from `sourcesContent`: the app's own source, from the map its developer uploaded. They are
// for showing the frame; nothing in this module stores them, and model.ts never keeps source lines an SDK sends.
// Never throws: a missing, unreadable or broken map leaves its frames as they were. Reading up to MAPS_PER_CALL maps
// of up to MAP_MAX_BYTES costs up to about a second of CPU, so it belongs on the path that shows an error, not ingest.
// One exception (resolveNative): a crash of an Apple app is only addresses, and one of an Android app only the build's
// own names, until its map is read, so its map is read before it is grouped. Crashes are rare next to script errors, and
// the cache keeps the map for the next one. An Android app's map is names, not places in a file (r8.ts): its frames are
// given back as the source has them, without `orig`, and one of them can become several, or none.
//
// R2's get, delete and list are optional in BucketLike: without get nothing is mapped; without delete the rows go and
// the objects stay.
//
// Time: the times written come from the `now` a function is given; ids are SHA-256 hashes. No Date.now(), no
// Math.random().
//
// Statements per call, whatever the input:
//   putSourceMap      one db.batch of 3 to read, one db.batch of 2 to write; R2: 1 put, at most 1 delete
//                     (at most REPLACE_MAX + EVICT_SCAN keys), 1 more delete when the write fails
//   symbolicate       1 read, at most 1 write; R2: at most MAPS_PER_CALL gets
//   listSourceMaps    one db.batch of 2
//   deleteSourceMap   1; R2: at most 1 delete
//   sweepSourceMaps   1 read, at most 1 write; R2: at most 1 delete (at most SWEEP_MAX keys)
//   forgetSourceMaps  1 read, 1 write; R2: at most FORGET_LIST_PAGES lists and FORGET_DELETES deletes

import type { BucketLike } from "../collector.js";
import type { D1Like } from "../dashboard.js";
import { tooManyValues } from "../http.js";
import { cut, filePath, inflate } from "../sentry.js";
import { stableFile } from "./issues.js";
import { cleanName, FRAMES_MAX, isAndroidSdk, isAppSdk, type PBatch, type PError, type PFrame } from "./model.js";
import { R8Index, r8Of, retitle, shortJavaName } from "./r8.js";

// --------------------------------------------------------------------------------------------- limits

/** The most bytes a map may have, decoded (an upload's gzip is inflated up to this). */
export const MAP_MAX_BYTES = 32 * 1024 * 1024;
/** Maps one app keeps at most. */
export const MAPS_MAX = 2000;
/** Stored (compressed) bytes one app keeps at most. */
export const APP_BYTES_MAX = 2 * 1024 * 1024 * 1024;
/** Distinct maps read by one symbolicate call. */
export const MAPS_PER_CALL = 4;
/** Maps of one release and base name looked at for a frame, with a debug id and without: the newest. */
const MAPS_PER_NAME = 50;
/** Decoded maps kept in memory per isolate, and the largest map (decoded bytes) that is kept. */
export const CACHE_MAPS = 2;
export const CACHE_RAW_MAX = 8 * 1024 * 1024;
/** What the decoded maps in that memory weigh together at most: the segments and lines of each, and the bytes of its JSON. */
export const CACHE_BYTES_MAX = 24 * 1024 * 1024;
/** The largest map of an Android build's names (decoded bytes). It is kept, though larger than others are: it is two strings. */
export const R8_MAX_BYTES = 16 * 1024 * 1024;
/** Such maps over CACHE_RAW_MAX that are read for one report: a phone's has one build, and reading one takes much of the memory there is. */
const LARGE_PER_CALL = 3;
/** Lines of source shown before and after a mapped frame's line, and the characters kept of each. */
export const CONTEXT_LINES = 5;
export const CONTEXT_LINE_MAX = 200;
/** Days a map is kept when no frame was looked up in it and it was not uploaded again. */
export const UNUSED_DAYS = 90;
/** Rows (and objects) one sweep deletes at most. */
export const SWEEP_MAX = 500;
/** Sections of an index map. */
export const SECTIONS_MAX = 10_000;
/**
 * Values a map's JSON may hold outside its strings (src/http.ts tooManyValues), counted before it is parsed. A map of
 * thousands of sources has some ten thousand; a million parsed take 30 to 80 MB, whatever they are.
 */
export const VALUES_MAX = 1_000_000;
/**
 * Generated lines and segments a map may have, over all its sections. The decoded index takes 4 bytes a line and 20
 * bytes a segment, so whatever a map holds it takes at most 16 MB and 40 MB; a map past either is refused.
 */
export const LINES_MAX = 4_000_000;
export const SEGMENTS_MAX = 2_000_000;
/** Lines of one source that are indexed for context lines (4 bytes each); a position past them gets none. */
export const SOURCE_LINES_MAX = 100_000;
/** Line starts one decoded map keeps over all its sources; past this the ones kept are dropped and worked out again. */
const LINE_INDEX_MAX = 1_000_000;
/** Characters kept of a source's name (with sourceRoot) and of a name from a map. */
const SOURCE_NAME_MAX = 2000;
/** Maps an upload replaces at most (the same debug id, or the same release and file). */
export const REPLACE_MAX = 50;
/** Maps used longest ago that an upload looks at to stay within the limits. */
export const EVICT_SCAN = 60;
/** Characters kept of a function name from a map. */
const FN_MAX = 100;
const DAY_MS = 86_400_000;
const FORGET_ROWS = 10_000;
const FORGET_LIST_PAGES = 5;
const FORGET_DELETES = 20;
/** R2 deletes at most this many keys per call. */
const R2_DELETE_KEYS = 1000;

// --------------------------------------------------------------------------------------------- small helpers

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const ID = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

/** A debug id as it is stored: 32 lower-case hex characters, no dashes; undefined when it is not a UUID. */
export const debugIdOf = (v: unknown): string | undefined => {
  if (typeof v !== "string" || v.length > 40) return undefined;
  const s = v.trim();
  return UUID.test(s) ? s.replace(/-/g, "").toLowerCase() : undefined;
};

/** A stored debug id written as a UUID (8-4-4-4-12). */
const uuidOf = (id: string): string => `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;

/** The R2 key of a map. */
export const sourceMapKey = (token: string, id: string): string => `sourcemaps/${token}/${id}.json.gz`;

/** A generated file's name as a frame keeps it, and its last part. */
function fileOf(v: unknown): { file: string; base: string } | undefined {
  const file = filePath(v);
  if (!file || file === "(page)") return undefined;
  const base = file.slice(file.lastIndexOf("/") + 1);
  return base ? { file, base } : undefined;
}

const baseOf = (file: string): string => file.slice(file.lastIndexOf("/") + 1);

const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const isGzip = (b: Uint8Array): boolean => b.byteLength >= 2 && b[0] === 0x1f && b[1] === 0x8b;

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A map's bytes as text: UTF-8 without a byte order mark, and without the `)]}'` line a server may put first. */
function textOf(bytes: Uint8Array): string {
  const s = new TextDecoder().decode(bytes);
  if (!s.startsWith(")]}'")) return s;
  const nl = s.indexOf("\n");
  return nl < 0 ? "" : s.slice(nl + 1);
}

/** A map's bytes decoded. Its text is let go before the index is built, and never parsed past VALUES_MAX. */
function indexOf(bytes: Uint8Array): SourceMapResult {
  if (tooManyValues(bytes, VALUES_MAX)) return { ok: false, error: `the map holds more than ${VALUES_MAX} values` };
  let map: unknown;
  try {
    map = JSON.parse(textOf(bytes));
  } catch {
    return { ok: false, error: "the map is not JSON" };
  }
  return buildSourceMapIndex(map);
}

/** At most n UTF-16 units of a line, never half of a pair. */
function cutLine(s: string, n: number): string {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
}

/** "." and ".." taken out of a path ("../../src/a.ts" is "src/a.ts"); a ".." with nothing before it is dropped. */
function resolveDots(path: string): string {
  const parts: string[] = [];
  for (const p of path.split("/")) {
    if (p === "." || (p === "" && parts.length > 0)) continue;
    if (p === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "") parts.pop();
      continue;
    }
    parts.push(p);
  }
  return parts.join("/");
}

/** A source of a map as it is shown: dot parts resolved, then the rule a frame's file goes through. */
function sourcePath(source: string): string {
  const s = source.length > 2000 ? source.slice(0, 2000) : source;
  const kept = s.includes("://") ? filePath(s) : filePath(resolveDots(s));
  const out = kept ? (kept.includes("..") ? resolveDots(kept) : kept) : cut(s, 120);
  return out || cut(s, 120);
}

const isLibPath = (source: string): boolean => /(?:^|[\\/])node_modules[\\/]/.test(source);

// --------------------------------------------------------------------------------------------- decoding

const B64 = (() => {
  const t = new Int8Array(128).fill(-1);
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < 64; i++) t[a.charCodeAt(i)] = i;
  return t;
})();
/** 32 to the power of a digit's place: seven digits hold the 32 bits a number may have. */
const PLACE = [1, 32, 1024, 32768, 1048576, 33554432, 1073741824];
const I32_MAX = 0x7fffffff;

/**
 * One regular map, decoded; in an index map, one section at its offset (0-based, in the generated file). The map's
 * sources, names and sourcesContent are the lists JSON.parse gave, read at a lookup and never copied: nothing is
 * worked out per source when the map is decoded, so a map of many sources costs no more than its JSON.
 */
interface Part {
  line: number;
  col: number;
  /** Where each generated line's segments start, by segment number; one more entry than there are lines. */
  lineStart: Uint32Array;
  /** Five numbers per segment: generated column, source (-1: unmapped), original line, original column, name (-1: none). All 0-based. */
  segs: Int32Array;
  /** The map's `sources` (a string, or anything else for none) and the sourceRoot put in front of each. */
  sources: unknown[];
  root: string;
  /** The map's `names` (a name that is not a string is none) and `sourcesContent`. */
  names: unknown[];
  content: unknown[];
  /** 1 for a source in the map's ignore list. */
  ignored: Uint8Array;
}

/** Where the lines of a source's text start: the first SOURCE_LINES_MAX lines. */
interface Lines {
  starts: Uint32Array;
  /** Lines whose end is known: all of them when the text was read to its end, else one less than the starts. */
  count: number;
}

/** What is left of LINES_MAX and SEGMENTS_MAX while the sections of one map are decoded. */
interface Room {
  lines: number;
  segs: number;
}

/** A source of a part as it is given out: sourceRoot put in front, at most SOURCE_NAME_MAX characters; null for none. */
function sourceAt(part: Part, k: number): string | null {
  const s = part.sources[k];
  if (typeof s !== "string") return null;
  // sliced before they are joined: a long root or source is never copied whole
  const root = part.root.length > SOURCE_NAME_MAX ? part.root.slice(0, SOURCE_NAME_MAX) : part.root;
  const room = SOURCE_NAME_MAX - root.length;
  return root + (s.length > room ? s.slice(0, room) : s);
}

/** The first SOURCE_LINES_MAX lines of a text: at most that many searches and 4 bytes a line. */
function indexLines(text: string): Lines {
  const max = Math.min(SOURCE_LINES_MAX, text.length) + 1;
  const starts = new Uint32Array(max);
  let n = 1;
  let i = text.indexOf("\n");
  for (; i >= 0 && n < max; i = text.indexOf("\n", i + 1)) starts[n++] = i + 1;
  // i >= 0: the text goes on past the lines indexed, so the last start's line has no known end
  return { starts: n < max ? starts.slice(0, n) : starts, count: i >= 0 ? n - 1 : n };
}

/** A place in the original source. */
export interface OriginalPosition {
  /** The source's name as the map gives it, with sourceRoot put in front; its first SOURCE_NAME_MAX (2,000) characters. */
  source: string;
  /** 1-based line and column. */
  line: number;
  col: number;
  /** The name the map gives to the code at this place; its first 2,000 characters. */
  name?: string;
  /** The source is a library's (in the map's ignore list, or under node_modules). */
  lib: boolean;
  /** Which section of an index map (0 for a regular map) and which of its sources: what contextFor reads. */
  section: number;
  sourceIndex: number;
}

/** Lines of an original source around one line. */
export interface SourceContext {
  pre: string[];
  line: string;
  post: string[];
}

/** A decoded map. Build one with buildSourceMapIndex or parseSourceMap. */
export class SourceMapIndex {
  /** The generated file's name as the map gives it. */
  readonly file?: string;
  /** The map's debug id ("debugId", else "debug_id") as 32 lower-case hex characters. */
  readonly debugId?: string;
  /** Segments decoded, over every section. */
  readonly segments: number;
  /** Bytes the segments and the lines' starts take in memory. */
  readonly bytes: number;
  /**
   * The map is of a program, not of a script (`"x_genclass": "native"`, written by `npx genclass symbols`): a segment's
   * name is the function the place is in, and its second line, when there is one, why the program stops there.
   */
  readonly native: boolean;
  /** The map is of an Android app (`"x_genclass": "r8"`): the names of a build, and nothing else here holds anything. */
  readonly r8?: R8Index;
  /** @internal */
  private readonly parts: Part[];
  /** Line starts of the sources' texts by "<section>:<source>", worked out when first needed; `indexed` counts them. */
  private readonly lines = new Map<string, Lines>();
  private indexed = 0;

  /** @internal Use buildSourceMapIndex. */
  constructor(parts: Part[], file: string | undefined, debugId: string | undefined, native = false, r8?: R8Index) {
    this.parts = parts;
    this.native = native;
    if (r8) this.r8 = r8;
    if (file) this.file = file;
    if (debugId) this.debugId = debugId;
    let n = 0;
    let bytes = 0;
    for (const p of parts) {
      n += p.segs.length / 5;
      bytes += p.segs.byteLength + p.lineStart.byteLength;
    }
    this.segments = n;
    this.bytes = bytes;
  }

  /** Sections of an index map; 1 for a regular map. */
  get sections(): number {
    return this.parts.length;
  }

  /**
   * The original place of a generated line and column (both 1-based): the segment at or before the column on that
   * line. null when the place is not mapped.
   */
  originalPositionFor(line: number, col: number): OriginalPosition | null {
    if (!Number.isInteger(line) || !Number.isInteger(col) || line < 1 || col < 1 || line > I32_MAX || col > I32_MAX) return null;
    const l = line - 1;
    const c = col - 1;
    // the last section that starts at or before the place
    let lo = 0;
    let hi = this.parts.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const p = this.parts[mid]!;
      if (p.line < l || (p.line === l && p.col <= c)) {
        at = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (at < 0) return null;
    const part = this.parts[at]!;
    const pl = l - part.line;
    const pc = pl === 0 ? c - part.col : c;
    if (pl + 1 >= part.lineStart.length) return null;
    const from = part.lineStart[pl]!;
    const to = part.lineStart[pl + 1]!;
    const segs = part.segs;
    // the last segment at or before the column
    lo = from;
    hi = to - 1;
    let s = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (segs[mid * 5]! <= pc) {
        s = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (s < 0) return null;
    // of several segments at that column, the first
    const g = segs[s * 5]!;
    lo = from;
    hi = s;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (segs[mid * 5]! < g) lo = mid + 1;
      else hi = mid;
    }
    s = lo;
    const src = segs[s * 5 + 1]!;
    const source = src >= 0 ? sourceAt(part, src) : null;
    if (source === null) return null;
    const nameIdx = segs[s * 5 + 4]!;
    const raw = nameIdx >= 0 ? part.names[nameIdx] : undefined;
    const name = typeof raw === "string" ? (raw.length > SOURCE_NAME_MAX ? raw.slice(0, SOURCE_NAME_MAX) : raw) : undefined;
    return {
      source,
      line: segs[s * 5 + 2]! + 1,
      col: segs[s * 5 + 3]! + 1,
      ...(name ? { name } : {}),
      lib: part.ignored[src] === 1 || isLibPath(source),
      section: at,
      sourceIndex: src,
    };
  }

  /** The source is in the map's ignore list (or under node_modules). */
  isIgnored(section: number, sourceIndex: number): boolean {
    const part = this.parts[section];
    if (!part || !Number.isInteger(sourceIndex) || sourceIndex < 0) return false;
    if (part.ignored[sourceIndex] === 1) return true;
    const source = sourceAt(part, sourceIndex);
    return source !== null && isLibPath(source);
  }

  /**
   * Lines of the original source around a position, from the map's sourcesContent: `n` before and after, each cut to
   * CONTEXT_LINE_MAX characters. undefined when the map does not hold that source's text, or the line is past its end
   * or past its first SOURCE_LINES_MAX lines. A source's line starts are kept for the next call, LINE_INDEX_MAX of them
   * at most over the map's sources.
   */
  contextFor(pos: OriginalPosition, n: number = CONTEXT_LINES): SourceContext | undefined {
    const part = this.parts[pos.section];
    const text = part?.content[pos.sourceIndex];
    if (!part || typeof text !== "string") return undefined;
    const key = `${pos.section}:${pos.sourceIndex}`;
    let idx = this.lines.get(key);
    if (!idx) {
      idx = indexLines(text);
      if (this.indexed + idx.starts.length > LINE_INDEX_MAX) {
        this.lines.clear();
        this.indexed = 0;
      }
      this.lines.set(key, idx);
      this.indexed += idx.starts.length;
    }
    const { starts, count } = idx;
    const k = pos.line - 1;
    if (k < 0 || k >= count) return undefined;
    const lineAt = (i: number): string => {
      const end = i + 1 < starts.length ? starts[i + 1]! - 1 : text.length;
      let s = text.slice(starts[i]!, Math.min(end, starts[i]! + CONTEXT_LINE_MAX + 1));
      if (s.endsWith("\r")) s = s.slice(0, -1);
      return cutLine(s, CONTEXT_LINE_MAX);
    };
    const m = Math.max(0, Math.min(50, Math.floor(n)));
    const pre: string[] = [];
    for (let i = Math.max(0, k - m); i < k; i++) pre.push(lineAt(i));
    const post: string[] = [];
    for (let i = k + 1; i <= Math.min(count - 1, k + m); i++) post.push(lineAt(i));
    return { pre, line: lineAt(k), post };
  }
}

export type SourceMapResult = { ok: true; index: SourceMapIndex } | { ok: false; error: string };

/**
 * Sorts the segments [from, to) of one generated line by their column, keeping the order of equal ones. In place: 4
 * bytes a segment for the order besides the segments themselves, never a second copy of them.
 */
function sortLine(segs: Int32Array, from: number, to: number): void {
  const n = to - from;
  const order = new Uint32Array(n);
  for (let k = 0; k < n; k++) order[k] = k;
  order.sort((a, b) => segs[(from + a) * 5]! - segs[(from + b) * 5]! || a - b);
  // position k takes the segment that was at order[k]: each cycle of that permutation is moved once, one segment held
  const DONE = 0xffffffff;
  const held = new Int32Array(5);
  for (let start = 0; start < n; start++) {
    if (order[start] === DONE) continue;
    if (order[start] === start) {
      order[start] = DONE;
      continue;
    }
    held.set(segs.subarray((from + start) * 5, (from + start) * 5 + 5));
    let k = start;
    for (;;) {
      const next = order[k]!;
      order[k] = DONE;
      if (next === start) {
        segs.set(held, (from + k) * 5);
        break;
      }
      segs.copyWithin((from + k) * 5, (from + next) * 5, (from + next) * 5 + 5);
      k = next;
    }
  }
}

/**
 * `mappings` decoded (ECMA-426 section 9.2); an error's text when it is malformed or past what is left of LINES_MAX
 * and SEGMENTS_MAX (`room`, which this takes its share of). The lines and segments are counted before anything is
 * allocated, and an empty segment (",,") counts for none.
 */
function decodeMappings(m: string, nSources: number, nNames: number, room: Room): { lineStart: Uint32Array; segs: Int32Array } | string {
  const len = m.length;
  let lines = 1;
  let count = 0;
  let after = true;
  for (let i = 0; i < len; i++) {
    const c = m.charCodeAt(i);
    if (c === 59 || c === 44) {
      if (c === 59) lines++;
      after = true;
    } else if (after) {
      count++;
      after = false;
    }
  }
  if (lines > room.lines) return `the map has more than ${LINES_MAX} generated lines`;
  if (count > room.segs) return `the map has more than ${SEGMENTS_MAX} segments`;
  room.lines -= lines;
  room.segs -= count;
  let segs = new Int32Array(count * 5);
  const lineStart = new Uint32Array(lines + 1);
  const f = new Int32Array(5);
  let n = 0;
  let line = 0;
  let genCol = 0;
  let src = 0;
  let oLine = 0;
  let oCol = 0;
  let name = 0;
  let lastCol = -1;
  let sorted = true;
  let i = 0;
  while (i <= len) {
    const c = i < len ? m.charCodeAt(i) : 59;
    if (c === 59 || c === 44) {
      if (c === 59) {
        if (!sorted) sortLine(segs, lineStart[line]!, n);
        line++;
        lineStart[line] = n;
        genCol = 0;
        lastCol = -1;
        sorted = true;
      }
      i++;
      continue;
    }
    // one segment: 1, 4 or 5 numbers
    let nf = 0;
    while (i < len) {
      const head = m.charCodeAt(i);
      if (head === 44 || head === 59) break;
      if (nf === 5) return `a segment on generated line ${line + 1} has more than 5 fields`;
      let value = 0;
      let place = 0;
      let d = 0;
      do {
        if (i >= len) return "mappings end inside a number";
        const cc = m.charCodeAt(i++);
        d = cc < 128 ? B64[cc]! : -1;
        if (d < 0) return `mappings hold a character that is not Base64 at ${i - 1}`;
        if (place > 6) return `a number on generated line ${line + 1} has more than 32 bits`;
        value += (d & 31) * PLACE[place++]!;
      } while (d & 32);
      if (value >= 4294967296) return `a number on generated line ${line + 1} has more than 32 bits`;
      // the lowest bit is the sign; a lone sign bit ("B") is -2^31 (ECMA-426 section 6)
      const neg = value % 2 === 1;
      const mag = (value - (neg ? 1 : 0)) / 2;
      f[nf++] = value === 1 ? -2147483648 : neg ? -mag : mag;
    }
    if (nf === 2 || nf === 3) return `a segment on generated line ${line + 1} has ${nf} fields`;
    // every running value moves on, even for a segment that is dropped (ECMA-426 section 9.2.1.1)
    genCol += f[0]!;
    if (nf >= 4) {
      src += f[1]!;
      oLine += f[2]!;
      oCol += f[3]!;
      if (nf === 5) name += f[4]!;
    }
    if (genCol < 0 || genCol > I32_MAX) continue;
    const valid = nf >= 4 && src >= 0 && src < nSources && oLine >= 0 && oLine <= I32_MAX && oCol >= 0 && oCol <= I32_MAX;
    const o = n * 5;
    segs[o] = genCol;
    segs[o + 1] = valid ? src : -1;
    segs[o + 2] = valid ? oLine : 0;
    segs[o + 3] = valid ? oCol : 0;
    segs[o + 4] = valid && nf === 5 && name >= 0 && name < nNames ? name : -1;
    if (genCol < lastCol) sorted = false;
    lastCol = genCol;
    n++;
  }
  if (n * 5 !== segs.length) segs = segs.slice(0, n * 5);
  return { lineStart, segs };
}

/** One regular map decoded; an error's text when it is not one. Its lists are kept as they are (see Part). */
function decodePart(m: Obj, line: number, col: number, room: Room): Part | string {
  if (typeof m.mappings !== "string") return "mappings is not a string";
  if (!Array.isArray(m.sources)) return "sources is not a list";
  const sources = m.sources as unknown[];
  const root = typeof m.sourceRoot === "string" && m.sourceRoot ? (m.sourceRoot.endsWith("/") ? m.sourceRoot : `${m.sourceRoot}/`) : "";
  const names = Array.isArray(m.names) ? (m.names as unknown[]) : [];
  const content = Array.isArray(m.sourcesContent) ? (m.sourcesContent as unknown[]) : [];
  const ignored = new Uint8Array(sources.length);
  const ignore = Array.isArray(m.ignoreList) ? m.ignoreList : Array.isArray(m.x_google_ignoreList) ? m.x_google_ignoreList : [];
  for (const k of ignore) if (typeof k === "number" && Number.isInteger(k) && k >= 0 && k < sources.length) ignored[k] = 1;
  const d = decodeMappings(m.mappings, sources.length, names.length, room);
  if (typeof d === "string") return d;
  return { line, col, lineStart: d.lineStart, segs: d.segs, sources, root, names, content, ignored };
}

/**
 * A parsed map (the object JSON.parse gave) decoded into a SourceMapIndex: a version 3 map or an index map with
 * sections. { ok: false, error } when it is not one; never throws.
 */
export function buildSourceMapIndex(map: unknown): SourceMapResult {
  try {
    if (!isObj(map)) return { ok: false, error: "the map is not a JSON object" };
    if (map.version !== 3) return { ok: false, error: "the map is not version 3" };
    const file = typeof map.file === "string" && map.file ? map.file : undefined;
    const debugId = debugIdOf(map.debugId) ?? debugIdOf(map.debug_id);
    const room: Room = { lines: LINES_MAX, segs: SEGMENTS_MAX };
    if (map.sections !== undefined) {
      if (!Array.isArray(map.sections)) return { ok: false, error: "sections is not a list" };
      if (map.sections.length > SECTIONS_MAX) return { ok: false, error: `the map has more than ${SECTIONS_MAX} sections` };
      const parts: Part[] = [];
      let prevLine = -1;
      let prevCol = -1;
      for (let k = 0; k < map.sections.length; k++) {
        const s = obj(map.sections[k]);
        const off = obj(s.offset);
        const line = off.line;
        const col = off.column;
        if (typeof line !== "number" || typeof col !== "number" || !Number.isInteger(line) || !Number.isInteger(col) || line < 0 || col < 0 || line > I32_MAX || col > I32_MAX) {
          return { ok: false, error: `section ${k + 1} has no valid offset` };
        }
        if (line < prevLine || (line === prevLine && col <= prevCol)) return { ok: false, error: `section ${k + 1} is not after the one before it` };
        if (!isObj(s.map)) return { ok: false, error: `section ${k + 1} holds no map` };
        if (s.map.sections !== undefined) return { ok: false, error: `section ${k + 1} holds an index map` };
        const part = decodePart(s.map, line, col, room);
        if (typeof part === "string") return { ok: false, error: `section ${k + 1}: ${part}` };
        parts.push(part);
        prevLine = line;
        prevCol = col;
      }
      return { ok: true, index: new SourceMapIndex(parts, file, debugId) };
    }
    const part = decodePart(map, 0, 0, room);
    if (typeof part === "string") return { ok: false, error: part };
    const r8 = map.x_genclass === "r8" ? r8Of(map.r8) : undefined;
    if (typeof r8 === "string") return { ok: false, error: r8 };
    return { ok: true, index: new SourceMapIndex([part], file, debugId, map.x_genclass === "native", r8) };
  } catch {
    return { ok: false, error: "the map could not be read" };
  }
}

/** A map's JSON text decoded into a SourceMapIndex; { ok: false, error } when it is not JSON or not a map. */
export function parseSourceMap(text: string): SourceMapResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "the map is not JSON" };
  }
  return buildSourceMapIndex(parsed);
}

// --------------------------------------------------------------------------------------------- the cache

/** Decoded maps by "<token>/<id>" with what each weighs, the one used last at the end; null for a map that could not be decoded. */
const cache = new Map<string, { index: SourceMapIndex | null; bytes: number }>();

function cached(key: string): SourceMapIndex | null | undefined {
  const v = cache.get(key);
  if (!v) return undefined;
  cache.delete(key);
  cache.set(key, v);
  return v.index;
}

function remember(key: string, index: SourceMapIndex | null, rawBytes: number): void {
  // the JSON's bytes stand for the sources, names and texts the index keeps; the segments can be ten times the JSON
  const bytes = rawBytes + (index?.bytes ?? 0);
  if (rawBytes > (index?.r8 ? R8_MAX_BYTES : CACHE_RAW_MAX) || bytes > CACHE_BYTES_MAX) return;
  cache.delete(key);
  cache.set(key, { index, bytes });
  let total = 0;
  for (const e of cache.values()) total += e.bytes;
  for (const [k, e] of cache) {
    if (cache.size <= CACHE_MAPS && total <= CACHE_BYTES_MAX) break;
    cache.delete(k);
    total -= e.bytes;
  }
}

/** Empties this isolate's cache of decoded maps (all of them, or one app's). */
export function clearSourceMapCache(token?: string): void {
  if (token === undefined) return cache.clear();
  for (const k of [...cache.keys()]) if (k.startsWith(`${token}/`)) cache.delete(k);
}

// --------------------------------------------------------------------------------------------- storage

/** An upload: the map's bytes (JSON, or gzip of it), and what it belongs to. */
export interface SourceMapUpload {
  /** The debug id of the generated file; else the map's own "debugId" or "debug_id". */
  debugId?: string | null;
  /** The generated file's name or address; else the map's own "file". */
  file?: string | null;
  /** The release it was built for, as the app's SDK names it. */
  release?: string | null;
  map: Uint8Array;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/**
 * Stores one map for an app (see the header: what is refused, how a map is replaced, the limits). { ok: true, id }
 * once the map and its row are written; { ok: false, error } with a plain reason otherwise. Never throws.
 */
export async function putSourceMap(db: D1Like, bucket: BucketLike, token: string, up: SourceMapUpload, now: Date): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    if (typeof token !== "string" || !TOKEN.test(token)) return fail("no app key");
    // first: a time that is not one throws here, before an object is written that no row would name
    const at = now.toISOString();
    const body = up?.map;
    if (!(body instanceof Uint8Array) || body.byteLength === 0) return fail("the map is empty");
    if (body.byteLength > MAP_MAX_BYTES) return fail("the map is over 32 MiB");
    const gz = isGzip(body);
    let raw = body;
    if (gz) {
      const r = await inflate(body, "gzip", MAP_MAX_BYTES);
      if (r === "too large") return fail("the map is over 32 MiB once decompressed");
      if (typeof r === "string") return fail("the map is not valid gzip");
      raw = r;
    }
    const parsed = indexOf(raw);
    if (!parsed.ok) return fail(`not a source map: ${parsed.error}`);
    if (parsed.index.r8 && raw.byteLength > R8_MAX_BYTES) return fail("the names of an Android build are over 16 MiB");
    let debugId: string | undefined;
    if (up.debugId !== undefined && up.debugId !== null && up.debugId !== "") {
      debugId = debugIdOf(up.debugId);
      if (!debugId) return fail("the debug id is not a UUID");
    } else debugId = parsed.index.debugId;
    const given = up.file !== undefined && up.file !== null && up.file !== "";
    const where = fileOf(given ? up.file : parsed.index.file);
    if (given && !where) return fail("the file name is not one a stack frame can have");
    if (!debugId && !where) return fail("a map needs a debug id or the name of the file it belongs to");
    const release = cleanName(up.release, 64) ?? null;
    const stored = gz ? body : await gzip(raw);
    const content = hex(await crypto.subtle.digest("SHA-256", raw as Uint8Array<ArrayBuffer>));
    const id = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode([token, debugId ?? "", release ?? "", where?.file ?? "", content].join("\n")))).slice(0, 32);

    const [replacedR, totalsR, oldestR] = (await db.batch([
      db
        .prepare(
          // the same release and file replaces unless both maps have a debug id: each is then found by its own
          "SELECT id, size FROM sourcemaps WHERE token = ?1 AND id != ?2 AND ((?3 IS NOT NULL AND debug_id = ?3) OR (?4 IS NOT NULL AND base = ?4 AND file IS ?7 AND release IS ?5 AND (?3 IS NULL OR debug_id IS NULL))) LIMIT ?6",
        )
        .bind(token, id, debugId ?? null, where?.base ?? null, release, REPLACE_MAX, where?.file ?? null),
      db
        .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(CASE WHEN id = ?2 THEN size ELSE 0 END), 0) AS same_size, COALESCE(SUM(id = ?2), 0) AS same FROM sourcemaps WHERE token = ?1")
        .bind(token, id),
      db.prepare("SELECT id, size FROM sourcemaps WHERE token = ?1 AND id != ?2 ORDER BY last_used, uploaded, id LIMIT ?3").bind(token, id, EVICT_SCAN),
    ])) as { results: Record<string, unknown>[] }[];
    const totals = totalsR!.results[0] ?? {};
    const existed = Number(totals.same) > 0;
    const gone = new Map<string, number>();
    for (const r of replacedR!.results) gone.set(String(r.id), Number(r.size) || 0);
    let count = (Number(totals.n) || 0) - (existed ? 1 : 0) + 1 - gone.size;
    let bytes = (Number(totals.bytes) || 0) - (Number(totals.same_size) || 0) + stored.byteLength;
    for (const size of gone.values()) bytes -= size;
    for (const r of oldestR!.results) {
      if (count <= MAPS_MAX && bytes <= APP_BYTES_MAX) break;
      const k = String(r.id);
      if (gone.has(k)) continue;
      gone.set(k, Number(r.size) || 0);
      count--;
      bytes -= Number(r.size) || 0;
    }
    if (count > MAPS_MAX || bytes > APP_BYTES_MAX) return fail("this app is at its limit of 2,000 source maps or 2 GiB; delete some first");

    const key = sourceMapKey(token, id);
    try {
      await bucket.put(key, stored, { httpMetadata: { contentType: "application/gzip" } });
    } catch {
      return fail("the map could not be stored; try again");
    }
    const removed = [...gone.keys()];
    try {
      await db.batch([
        db.prepare("DELETE FROM sourcemaps WHERE token = ?1 AND id IN (SELECT value FROM json_each(?2))").bind(token, JSON.stringify(removed)),
        db
          .prepare(
            "INSERT INTO sourcemaps (token, id, debug_id, file, base, release, size, raw, uploaded, last_used) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9) " +
              "ON CONFLICT (token, id) DO UPDATE SET debug_id = excluded.debug_id, file = excluded.file, base = excluded.base, release = excluded.release, size = excluded.size, raw = excluded.raw, uploaded = excluded.uploaded, last_used = excluded.last_used",
          )
          .bind(token, id, debugId ?? null, where?.file ?? null, where?.base ?? null, release, stored.byteLength, raw.byteLength, at),
      ]);
    } catch {
      // the row was not written: the object goes too, unless an earlier row of the same id still names it
      if (!existed) {
        try {
          await bucket.delete?.(key);
        } catch {
          // an object left behind takes space only: no row names it
        }
      }
      return fail("the map could not be saved; try again");
    }
    if (removed.length) {
      for (const r of removed) cache.delete(`${token}/${r}`);
      try {
        await bucket.delete?.(removed.map((r) => sourceMapKey(token, r)));
      } catch {
        // an object left behind takes space only: no row names it
      }
    }
    return { ok: true, id };
  } catch {
    return fail("the map could not be saved; try again");
  }
}

/** One stored map, as listSourceMaps gives it. */
export interface SourceMapInfo {
  id: string;
  /** The debug id as a UUID (8-4-4-4-12), or null. */
  debugId: string | null;
  /** The generated file as a frame keeps it, or null when only a debug id is known. */
  file: string | null;
  release: string | null;
  /** Bytes stored (compressed): what the app's 2 GiB counts. */
  size: number;
  /** Bytes of the map's JSON. */
  raw: number;
  /** ISO times. */
  uploaded: string;
  lastUsed: string;
}

/** An app's maps, the one uploaded last first, and what they count against the limits. One db.batch of 2. */
export async function listSourceMaps(db: D1Like, token: string): Promise<{ maps: SourceMapInfo[]; count: number; bytes: number }> {
  if (typeof token !== "string" || !TOKEN.test(token)) return { maps: [], count: 0, bytes: 0 };
  const [list, totals] = (await db.batch([
    db.prepare("SELECT id, debug_id, file, release, size, raw, uploaded, last_used FROM sourcemaps WHERE token = ?1 ORDER BY uploaded DESC, id LIMIT ?2").bind(token, MAPS_MAX),
    db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM sourcemaps WHERE token = ?1").bind(token),
  ])) as { results: Record<string, unknown>[] }[];
  const maps = list!.results.map((r) => ({
    id: String(r.id),
    debugId: typeof r.debug_id === "string" && ID.test(r.debug_id) ? uuidOf(r.debug_id) : null,
    file: typeof r.file === "string" ? r.file : null,
    release: typeof r.release === "string" ? r.release : null,
    size: Number(r.size) || 0,
    raw: Number(r.raw) || 0,
    uploaded: String(r.uploaded),
    lastUsed: String(r.last_used),
  }));
  const t = totals!.results[0] ?? {};
  return { maps, count: Number(t.n) || 0, bytes: Number(t.bytes) || 0 };
}

/** Deletes one map of an app, its row and its object. false when the app has no map of that id. */
export async function deleteSourceMap(db: D1Like, bucket: BucketLike, token: string, id: string): Promise<boolean> {
  if (typeof token !== "string" || !TOKEN.test(token) || typeof id !== "string" || !ID.test(id)) return false;
  const row = await db.prepare("DELETE FROM sourcemaps WHERE token = ?1 AND id = ?2 RETURNING id").bind(token, id).first();
  if (!row) return false;
  cache.delete(`${token}/${id}`);
  try {
    await bucket.delete?.(sourceMapKey(token, id));
  } catch {
    // an object left behind takes space only: no row names it
  }
  return true;
}

/**
 * The daily sweep: deletes the maps (of every app) that no frame was looked up in and that were not uploaded for
 * `unusedDays`, at most SWEEP_MAX per run, the ones used longest ago first. The objects go first and then the rows,
 * so a failed run leaves rows that the next run deletes again. `more`: there may be more to delete.
 */
export async function sweepSourceMaps(db: D1Like, bucket: BucketLike, now: Date, unusedDays: number = UNUSED_DAYS): Promise<{ deleted: number; more: boolean }> {
  const days = typeof unusedDays === "number" && Number.isFinite(unusedDays) && unusedDays >= 1 ? Math.floor(unusedDays) : UNUSED_DAYS;
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const { results } = await db
    .prepare("SELECT token, id FROM sourcemaps WHERE last_used < ?1 AND uploaded < ?1 ORDER BY last_used LIMIT ?2")
    .bind(cutoff, SWEEP_MAX)
    .all<{ token: string; id: string }>();
  if (!results.length) return { deleted: 0, more: false };
  if (bucket.delete) {
    try {
      await bucket.delete(results.map((r) => sourceMapKey(r.token, r.id)));
    } catch {
      return { deleted: 0, more: true };
    }
  }
  await db
    .prepare("DELETE FROM sourcemaps WHERE last_used < ?1 AND uploaded < ?1 AND (token, id) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?2))")
    .bind(cutoff, JSON.stringify(results.map((r) => [r.token, r.id])))
    .run();
  for (const r of results) cache.delete(`${r.token}/${r.id}`);
  return { deleted: results.length, more: results.length === SWEEP_MAX };
}

/** Deletes every map of one app (when the app is deleted): its objects, also any no row names, then its rows. */
export async function forgetSourceMaps(db: D1Like, bucket: BucketLike, token: string): Promise<{ deleted: number }> {
  if (typeof token !== "string" || !TOKEN.test(token)) return { deleted: 0 };
  const { results } = await db.prepare("SELECT id FROM sourcemaps WHERE token = ?1 LIMIT ?2").bind(token, FORGET_ROWS).all<{ id: string }>();
  const keys = new Set(results.map((r) => sourceMapKey(token, r.id)));
  if (bucket.list) {
    let cursor: string | undefined;
    for (let page = 0; page < FORGET_LIST_PAGES; page++) {
      try {
        const l = await bucket.list({ prefix: `sourcemaps/${token}/`, limit: R2_DELETE_KEYS, ...(cursor ? { cursor } : {}) });
        for (const o of l.objects) keys.add(o.key);
        if (!l.truncated || !l.cursor) break;
        cursor = l.cursor;
      } catch {
        break;
      }
    }
  }
  if (bucket.delete) {
    const all = [...keys];
    for (let k = 0, calls = 0; k < all.length && calls < FORGET_DELETES; k += R2_DELETE_KEYS, calls++) {
      try {
        await bucket.delete(all.slice(k, k + R2_DELETE_KEYS));
      } catch {
        // an object left behind takes space only: no row names it
      }
    }
  }
  await db.prepare("DELETE FROM sourcemaps WHERE token = ?1").bind(token).run();
  clearSourceMapCache(token);
  return { deleted: results.length };
}

// --------------------------------------------------------------------------------------------- symbolication

/** A frame with the place in the original source it came from, when a map has it. */
export type MappedFrame = PFrame & {
  orig?: {
    file: string;
    /** 1-based. */
    line: number;
    col: number;
    /** The function's original name, from the map at its caller's call site; a program's map names it itself. */
    fn?: string;
    /** Why a program stops at this place, when its map says so ("Index out of range"). */
    why?: string;
    /** The source is a library's (the map's ignore list, or node_modules). */
    lib?: true;
    /** Up to CONTEXT_LINES lines either side, from the map's sourcesContent. */
    context?: SourceContext;
  };
};

interface MapRow {
  id: string;
  debug_id: string | null;
  base: string | null;
  file: string | null;
  release: string | null;
  raw: number;
  last_used: string;
  uniq: number;
}

/**
 * Of an app's maps of one base name, the one of a frame's file: its path shares the most last parts with the frame's,
 * and of those a path that is matched whole goes first ("index.js" for /app/dist/index.js, before "users/index.js").
 * undefined when two different files fit as well; of two maps of one file the first given (the newest).
 */
function nearest(rows: MapRow[], file: string): MapRow | undefined {
  const want = file.split("/").reverse();
  let best: MapRow | undefined;
  let most = 0;
  let tie = false;
  for (const r of rows) {
    const have = (r.file ?? "").split("/").reverse();
    let n = 0;
    while (n < want.length && n < have.length && want[n] === have[n]) n++;
    const fit = 2 * n + (n === have.length ? 1 : 0);
    if (fit > most) {
      best = r;
      most = fit;
      tie = false;
    } else if (fit === most && r.file !== best?.file) tie = true;
  }
  return tie ? undefined : best;
}

/** The file's own name holds a content hash: the same name is the same content, whatever the release is called. */
const hashed = (file: string | null): boolean => file !== null && baseOf(stableFile(file)) !== baseOf(file);

/** The last Android build's names one call read: the errors of a phone's report share a build, however large it is. */
interface Held {
  key?: string;
  index?: SourceMapIndex;
  large?: number;
}

/** The decoded map of a row: from this isolate's cache, else read from R2. null when it is missing or broken. */
async function loadMap(bucket: BucketLike, token: string, row: MapRow, held: Held = {}): Promise<SourceMapIndex | null> {
  const key = `${token}/${row.id}`;
  if (held.key === key) return held.index ?? null;
  const hit = cached(key);
  if (hit !== undefined) return hit;
  if (!bucket.get) return null;
  if (row.raw > CACHE_RAW_MAX && DEX.test(row.base ?? "")) {
    held.large = (held.large ?? 0) + 1;
    if (held.large > LARGE_PER_CALL) return null;
    // room for it: a large one and what is kept of others may be more than there is
    cache.clear();
    delete held.key;
    delete held.index;
  }
  const o = await bucket.get(sourceMapKey(token, row.id));
  if (!o) return null;
  const bytes = new Uint8Array(await o.arrayBuffer());
  const raw = isGzip(bytes) ? await inflate(bytes, "gzip", MAP_MAX_BYTES) : bytes;
  if (typeof raw === "string") {
    remember(key, null, 0);
    return null;
  }
  const parsed = indexOf(raw);
  const index = parsed.ok ? parsed.index : null;
  remember(key, index, raw.byteLength);
  if (index?.r8) Object.assign(held, { key, index });
  return index;
}

/**
 * Frames with their original places, from the app's uploaded maps (see the header: how a map is found, the limits,
 * the function's name). `frames` in the model's order (the caller first); the answer has the same frames in the same
 * order, each with `orig` when it was mapped, and how many were. Never throws.
 */
export async function symbolicate(
  db: D1Like,
  bucket: BucketLike,
  token: string,
  frames: PFrame[],
  hints: { debugIds?: Record<string, string>; release?: string | null; type?: string },
  now: Date,
  held?: Held,
): Promise<{ frames: MappedFrame[]; mapped: number; names?: R8Index }> {
  const list: PFrame[] = Array.isArray(frames) ? frames : [];
  const out: MappedFrame[] = list.map((f) => ({ ...f }));
  try {
    if (typeof token !== "string" || !TOKEN.test(token) || !out.length) return { frames: out, mapped: 0 };
    const release = typeof hints?.release === "string" ? hints.release : null;
    const ids = isObj(hints?.debugIds) ? hints.debugIds : {};
    // the frames that can be mapped: the last FRAMES_MAX, with a file, a line and a column
    const first = Math.max(0, out.length - FRAMES_MAX);
    const want: { j: number; base: string; debugId?: string }[] = [];
    for (let j = out.length - 1; j >= first; j--) {
      const f = out[j]!;
      if (typeof f.file !== "string" || !f.file || f.file === "(page)") continue;
      const debugId = Object.prototype.hasOwnProperty.call(ids, f.file) ? debugIdOf(ids[f.file]) : undefined;
      if (DEX.test(f.file) ? !debugId : !Number.isInteger(f.line) || !Number.isInteger(f.col) || f.line! < 1 || f.col! < 1) continue;
      want.push({ j, base: baseOf(f.file), ...(debugId ? { debugId } : {}) });
    }
    if (!want.length) return { frames: out, mapped: 0 };
    const debugIds = [...new Set(want.map((w) => w.debugId).filter((d): d is string => !!d))];
    const bases = [...new Set(want.map((w) => w.base).filter(Boolean))];
    // the maps of the frames' debug ids; of each base name and the release, the newest with a debug id and the newest
    // without one (one of them is the frame's own file, by its path); the base names one map has
    const { results } = await db
      .prepare(
        "WITH d(v) AS (SELECT value FROM json_each(?2)), b(v) AS (SELECT value FROM json_each(?3)), " +
          "u(base) AS (SELECT base FROM sourcemaps WHERE token = ?1 AND base IN (SELECT v FROM b) GROUP BY base HAVING COUNT(*) = 1), " +
          "r(id, k) AS (SELECT id, ROW_NUMBER() OVER (PARTITION BY base, debug_id IS NULL ORDER BY uploaded DESC, id) FROM sourcemaps WHERE token = ?1 AND base IN (SELECT v FROM b) AND release IS ?4) " +
          "SELECT id, debug_id, base, file, release, raw, last_used, (base IN (SELECT base FROM u)) AS uniq FROM sourcemaps " +
          "WHERE token = ?1 AND (debug_id IN (SELECT v FROM d) OR id IN (SELECT id FROM r WHERE k <= ?5) OR base IN (SELECT base FROM u)) " +
          "ORDER BY debug_id IS NOT NULL AND debug_id IN (SELECT v FROM d) DESC, uploaded DESC, id LIMIT 600",
      )
      .bind(token, JSON.stringify(debugIds), JSON.stringify(bases), release, MAPS_PER_NAME)
      .all<MapRow>();
    const byDebug = new Map<string, MapRow>();
    const byRelease = new Map<string, MapRow[]>();
    const byBase = new Map<string, MapRow>();
    for (const r of results) {
      if (r.debug_id && !byDebug.has(r.debug_id)) byDebug.set(r.debug_id, r);
      if (r.base && (r.release ?? null) === release) {
        const same = byRelease.get(r.base);
        if (same) same.push(r);
        else byRelease.set(r.base, [r]);
      }
      if (r.base && Number(r.uniq) === 1 && (release === null || (r.release ?? null) === null || r.release === release || hashed(r.file))) byBase.set(r.base, r);
    }
    // a map per frame, the frames nearest the raise first; at most MAPS_PER_CALL maps. A frame whose debug id is known
    // is never given a map of another debug id: that map is another build's or another file's, whatever its name
    const chosen = new Map<string, { row: MapRow; frames: number[] }>();
    // an Android error is of one build
    let build: string | undefined;
    for (const w of want) {
      const own = w.debugId ? byDebug.get(w.debugId) : undefined;
      const fits = (r: MapRow | undefined): r is MapRow => !!r && (!w.debugId || !r.debug_id);
      const same = (byRelease.get(w.base) ?? []).filter(fits);
      const only = byBase.get(w.base);
      const row = own ?? (same.length ? nearest(same, out[w.j]!.file!) : fits(only) ? only : undefined);
      if (!row) continue;
      if (DEX.test(w.base) && (build ??= row.id) !== row.id) continue;
      let c = chosen.get(row.id);
      if (!c) {
        if (chosen.size >= MAPS_PER_CALL) continue;
        c = { row, frames: [] };
        chosen.set(row.id, c);
      }
      c.frames.push(w.j);
    }
    // one map in memory at a time (and what the cache keeps): a frame's place and context are read while its map is
    const pos = new Map<number, { p: OriginalPosition; native: boolean; context?: SourceContext }>();
    const own = new Map<number, PFrame[]>();
    let names: R8Index | undefined;
    const used: string[] = [];
    const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
    for (const { row, frames: js } of chosen.values()) {
      let index: SourceMapIndex | null = null;
      try {
        index = await loadMap(bucket, token, row, held);
      } catch {
        index = null;
      }
      if (!index) continue;
      if (String(row.last_used) < dayAgo) used.push(row.id);
      if (index.r8) {
        names ??= index.r8;
        const mine = new Set(js);
        const real = index.r8.frames(out.map((f, j) => (mine.has(j) ? f : null)), hints.type);
        for (const j of js) {
          const f = out[j]!;
          const fn = (s: string | undefined): PFrame => (s ? { fn: cut(shortJavaName(s), FN_MAX) } : {});
          own.set(j, real[j]?.map((p) => ({ ...fn(`${p.cls}.${p.method}`), ...(p.file ? { file: sourcePath(p.file), ...(p.line ? { line: p.line } : {}) } : {}), ...(p.app ? { app: true as const } : {}) })) ?? [fn(f.fn)]);
        }
        continue;
      }
      for (const j of js) {
        const f = out[j]!;
        const p = index.originalPositionFor(f.line!, f.col!);
        if (!p) continue;
        const context = index.contextFor(p, CONTEXT_LINES);
        pos.set(j, { p, native: index.native, ...(context ? { context } : {}) });
      }
      index = null;
    }
    let mapped = 0;
    for (const [j, { p, native, context }] of pos) {
      const [inside, why] = native ? (p.name ?? "").split("\n", 2) : [];
      const callerName = native ? inside : pos.get(j - 1)?.p.name;
      out[j]!.orig = {
        file: sourcePath(p.source),
        line: p.line,
        col: p.col,
        ...(callerName ? { fn: cut(callerName, FN_MAX) } : {}),
        ...(why ? { why: cut(why, FN_MAX) } : {}),
        ...(p.lib ? { lib: true as const } : {}),
        ...(context ? { context } : {}),
      };
      mapped++;
    }
    if (used.length) {
      try {
        await db.prepare("UPDATE sourcemaps SET last_used = ?2 WHERE token = ?1 AND id IN (SELECT value FROM json_each(?3)) AND last_used < ?4").bind(token, now.toISOString(), JSON.stringify(used), dayAgo).run();
      } catch {
        // the time a map was last used moves on the next lookup
      }
    }
    if (!own.size) return { frames: out, mapped };
    return { frames: out.flatMap((f, j): MappedFrame[] => own.get(j) ?? [f]).slice(-FRAMES_MAX), mapped: mapped + own.size, ...(names ? { names } : {}) };
  } catch {
    return { frames: list.map((f) => ({ ...f })), mapped: 0 };
  }
}

/** The file a frame of an Android release build names: sdks/android Frames.java. */
const DEX = /^classes(?:-[0-9a-f]{8})?\.dex$/;

/** A frame whose names the build kept, for people; none for the classes the compiler makes to hold a lambda. */
const readable = (f: PFrame): PFrame[] => {
  if (!f.fn || DEX.test(f.file ?? "") || !/^[\w$.<>-]+$/.test(f.fn)) return [f];
  return f.fn.includes("$$ExternalSynthetic") ? [] : [{ ...f, fn: cut(shortJavaName(f.fn), FN_MAX) }];
};

/**
 * The build an Android error was raised in, when the place it is grouped by has a name the build made up ("k2.x.a"):
 * the next build gives that name to something else. A class that kept its name ("MainActivity") says the same in every
 * build, and its errors stay one issue.
 */
function renamedIn(e: PError): string | undefined {
  const f = e.frames.findLast((x) => x.app) ?? e.frames[e.frames.length - 1];
  if (!f?.fn || !f.file || !DEX.test(f.file)) return undefined;
  const cls = f.fn.slice(0, Math.max(0, f.fn.lastIndexOf(".")));
  return cls.slice(cls.lastIndexOf(".") + 1).length <= 3 ? debugIdOf(e.debugIds?.[f.file])?.slice(0, 8) : undefined;
}

/** What an SDK sends as the message when the program holds no reason for the stop (sdks/apple CrashReport.swift). */
export const NO_REASON = "A check in the app's own code failed";

/**
 * A program's errors with their functions, files and lines, before they are grouped and stored: a stack of bare
 * addresses would make a new issue with every build. An error is left as it came when its build's map was not uploaded.
 * Reads at most one statement per error, and nothing for a batch of any other SDK. Never throws.
 */
export async function resolveNative(db: D1Like, bucket: BucketLike, token: string, batch: PBatch, now: Date): Promise<PBatch> {
  const android = isAndroidSdk(batch.sdk);
  if (!android && (!isAppSdk(batch.sdk) || !batch.errors.some((e) => e.debugIds))) return batch;
  const errors: PError[] = [];
  const held: Held = {};
  for (const sent of batch.errors) {
    // the names a build did not change are whole, with the package in front: made readable here, once
    let e = android ? { ...sent, frames: sent.frames.flatMap(readable) } : sent;
    const { frames, mapped, names } = e.debugIds ? await symbolicate(db, bucket, token, e.frames, { debugIds: e.debugIds, release: batch.release, type: e.type }, now, held) : { frames: [], mapped: 0, names: undefined };
    // a class the build renamed keeps its new name in full until the map is there: it cannot be looked up without
    if (android && (names || !e.debugIds)) e = { ...e, ...retitle(e.type, e.message, names) };
    if (android) e = { ...e, type: cut(e.type, 60) };
    if (!mapped) {
      const build = android && !names && !e.fingerprint ? renamedIn(e) : undefined;
      errors.push(build ? { ...e, fingerprint: ["{{default}}", build] } : e);
      continue;
    }
    const why = frames[frames.length - 1]?.orig?.why;
    const known = new Set(frames.filter((f) => f.orig).map((f) => f.file));
    errors.push({
      ...e,
      ...(why && e.message === NO_REASON ? { message: why } : {}),
      frames: frames.flatMap(({ orig, ...f }): PFrame[] => {
        // code the compiler added between two of the app's functions has no line and says nothing
        if (!orig) return f.fn?.startsWith("0x") && f.file && known.has(f.file) ? [] : [f];
        const fn = orig.fn ?? f.fn;
        // its place in the program is of no more use, and no other map may be asked for it again
        return [{ ...(fn ? { fn } : {}), file: orig.file, line: orig.line, ...(orig.lib ? {} : { app: true as const }) }];
      }),
    });
  }
  return { ...batch, errors };
}
