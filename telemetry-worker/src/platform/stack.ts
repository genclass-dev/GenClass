// A stack string as frames: what an engine puts in an error's `stack`, read into the record model's frames
// (src/platform/model.ts PFrame, without `app`). Pure: no storage, no clock. The SDKs' own parsers are tested
// against this one.
//
// What is read:
// - V8 (Chrome, Edge, Node, Deno, Bun, Hermes): "at fn (file:line:col)", "at file:line:col", "at async fn (...)",
//   "at new Foo (...)", "at Type.fn [as alias] (...)", "at fn (<anonymous>)", "at fn (native)",
//   "at async Promise.all (index 0)", an eval frame "at eval (eval at fn (file:line:col), <anonymous>:1:2)" (the
//   place in the real file that called eval), Node's "node:internal/..." and a WebAssembly frame's address.
// - SpiderMonkey and JavaScriptCore (Firefox, Safari): "fn@file:line:col", "@file:line:col", "fn/<@file:line:col",
//   "global code@file:line:col", "async*fn@file:line:col", Safari's line with no "@" (the file alone), Firefox's
//   "file line 3 > eval:1:1" (the real file and the line that called eval), "[native code]".
// - A file may hold "(", ")", "@", spaces and colons (a Windows drive, a port, an IPv6 host, "blob:",
//   "webpack-internal:///"): the position is read from the end of the address, the function from its start.
//
// Invariants:
// - Order: the caller first, the frame that raised last (the model's order), so the reverse of the string.
// - A frame has a function or a file. Lines and columns are as the engine wrote them (1-based), kept when 1 or more.
//   The function is the engine's text without "async " and without " [as alias]"; "new Foo" stays as it is, which is
//   also what a Sentry SDK sends for that frame.
// - One kind of stack per string: when a line reads as a V8 frame ("at " with a position or a closing bracket), only
//   "at " lines are frames; otherwise only lines of the other form are. A message line with an "@" in it is then
//   never read as a frame of a V8 stack.
// - Bounded: nothing past the first STACK_CHARS_MAX characters is looked at, at most STACK_LINES_MAX lines are read
//   and STACK_LINE_MAX characters of each. A longer line gives its function only, because its position stands at
//   its end. There is no pattern that can go back over its input: every step is a search from one end or a short
//   run of digits, so the work is linear in what is read. test/platform-stack.test.ts times the worst lines found.
// - Never throws: anything that is not a string, or holds no frame, gives an empty list.

/** One frame of a stack string. */
export interface StackFrame {
  fn?: string;
  file?: string;
  line?: number;
  col?: number;
}

/** Lines of a stack string that are read. */
export const STACK_LINES_MAX = 100;
/** Characters of one line that are read. */
export const STACK_LINE_MAX = 2000;
/** Characters of the string that are looked at when its lines are found. */
export const STACK_CHARS_MAX = 1_000_000;
/** How deep an eval inside an eval is followed. */
const EVAL_DEPTH = 8;

interface Line {
  text: string;
  /** The line was longer than STACK_LINE_MAX. */
  cut: boolean;
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

/** The first STACK_LINES_MAX lines, each trimmed and cut to STACK_LINE_MAX characters; empty ones left out. */
function readLines(stack: string): Line[] {
  const s = stack.length > STACK_CHARS_MAX ? stack.slice(0, STACK_CHARS_MAX) : stack;
  const out: Line[] = [];
  let pos = 0;
  let seen = 0;
  while (pos <= s.length && seen < STACK_LINES_MAX) {
    let end = s.indexOf("\n", pos);
    if (end < 0) end = s.length;
    seen++;
    const cut = end - pos > STACK_LINE_MAX;
    const text = s.slice(pos, cut ? pos + STACK_LINE_MAX : end).trim();
    if (text) out.push({ text, cut });
    pos = end + 1;
  }
  return out;
}

/** Where the run of digits that ends at `end` starts; `end` when there is none or it is longer than 9 digits. */
function digitsBefore(s: string, end: number): number {
  let i = end;
  while (i > 0 && end - i < 10 && isDigit(s.charCodeAt(i - 1))) i--;
  return end - i > 9 ? end : i;
}

/** "file:line:col" or "file:line" taken apart from its end; the whole text as the file when no number ends it. */
function position(loc: string): { file: string; line?: number; col?: number } {
  const a = digitsBefore(loc, loc.length);
  if (a === loc.length || a < 2 || loc.charCodeAt(a - 1) !== 58) return { file: loc };
  const last = Number(loc.slice(a));
  const b = digitsBefore(loc, a - 1);
  if (b < a - 1 && b >= 2 && loc.charCodeAt(b - 1) === 58) return { file: loc.slice(0, b - 1), line: Number(loc.slice(b, a - 1)), col: last };
  return { file: loc.slice(0, a - 1), line: last };
}

/** A location that names no file. */
const noFile = (loc: string): boolean => loc === "" || loc === "<anonymous>" || loc === "native" || loc === "[native code]" || loc === "unknown location" || loc.startsWith("index ");

/** The text starts the way an address or a path does, not the way a function's name does. */
function startsLikeFile(s: string): boolean {
  const c = s.charCodeAt(0);
  if (c === 47 || c === 92) return true; // "/" or "\"
  if (s.startsWith("blob:")) return true;
  // a drive (C:\ or C:/) or a scheme followed by a slash (http://, file:///, webpack-internal:///)
  const colon = s.indexOf(":");
  if (colon < 1 || colon > 31) return false;
  for (let i = 0; i < colon; i++) {
    const k = s.charCodeAt(i);
    const letter = (k >= 65 && k <= 90) || (k >= 97 && k <= 122);
    if (!(letter || (i > 0 && (isDigit(k) || k === 43 || k === 45 || k === 46)))) return false;
  }
  const next = s.charCodeAt(colon + 1);
  return next === 47 || next === 92;
}

function frame(fn: string | undefined, at: { file?: string; line?: number; col?: number }): StackFrame | null {
  const file = at.file && !noFile(at.file) ? at.file : undefined;
  if (!fn && !file) return null;
  const line = file && at.line !== undefined && at.line >= 1 ? at.line : undefined;
  const col = line !== undefined && at.col !== undefined && at.col >= 1 ? at.col : undefined;
  return { ...(fn ? { fn } : {}), ...(file ? { file } : {}), ...(line !== undefined ? { line } : {}), ...(col !== undefined ? { col } : {}) };
}

// --------------------------------------------------------------------------------------------- V8

/**
 * A line that only a V8 stack holds: "at " and then a position (":" and a digit) or a closing bracket at its end; of
 * a line that was cut, "at " and a function before an opening bracket.
 */
function isV8Line(l: Line): boolean {
  const t = l.text;
  if (!t.startsWith("at ")) return false;
  if (l.cut) return t.indexOf(" (") > 3;
  if (t.endsWith(")")) return true;
  for (let i = t.indexOf(":", 3); i >= 0; i = t.indexOf(":", i + 1)) if (isDigit(t.charCodeAt(i + 1))) return true;
  return false;
}

/** A V8 function name as it is kept: no " [as alias]"; nothing for "<anonymous>". */
function v8Name(raw: string): string | undefined {
  let s = raw.trim();
  if (s.endsWith("]")) {
    const i = s.lastIndexOf(" [as ");
    if (i > 0) s = s.slice(0, i).trim();
  }
  return s && s !== "<anonymous>" ? s : undefined;
}

/** "eval at fn (file:line:col), <anonymous>:1:2": the place in the real file, through evals inside evals. */
function evalOrigin(loc: string): string | undefined {
  let s = loc;
  for (let depth = 0; depth < EVAL_DEPTH && s.startsWith("eval at "); depth++) {
    const open = s.indexOf(" (");
    const close = s.lastIndexOf(")");
    if (open < 0 || close <= open + 2) return undefined;
    s = s.slice(open + 2, close);
  }
  return s.startsWith("eval at ") ? undefined : s;
}

function v8Location(loc0: string): { file?: string; line?: number; col?: number } {
  let loc = loc0.trim();
  if (loc.startsWith("eval at ")) {
    const origin = evalOrigin(loc);
    if (origin === undefined) return {};
    loc = origin;
  }
  // Hermes: "address at index.android.bundle:1:234"
  if (loc.startsWith("address at ")) loc = loc.slice(11);
  if (noFile(loc)) return {};
  // WebAssembly: "url:wasm-function[12]:0x1a2b" has no line; the file is the address
  const wasm = loc.lastIndexOf(":wasm-function[");
  if (wasm > 0) return { file: loc.slice(0, wasm) };
  return position(loc);
}

function v8Frame(l: Line): StackFrame | null {
  if (!l.text.startsWith("at ")) return null;
  let body = l.text.slice(3).trim();
  if (body.startsWith("async ")) body = body.slice(6).trim();
  if (!body) return null;
  if (l.cut) {
    // the position stood at the line's end, which was not read
    const open = body.indexOf(" (");
    return open > 0 ? frame(v8Name(body.slice(0, open)), {}) : null;
  }
  if (body.endsWith(")")) {
    // the function ends at the first " (": a file may hold brackets (C:\Program Files (x86)\...), a name rarely does
    const open = body.indexOf(" (");
    if (open > 0) return frame(v8Name(body.slice(0, open)), v8Location(body.slice(open + 2, -1)));
    if (body.startsWith("(")) return frame(undefined, v8Location(body.slice(1, -1)));
  }
  // no function: the whole text is the location, and an engine always ends it with a position (a WebAssembly
  // frame with its function's number); a line without one is part of the message
  const at = v8Location(body);
  return at.line === undefined && !body.includes(":wasm-function[") ? null : frame(undefined, at);
}

// --------------------------------------------------------------------------------------------- SpiderMonkey, JavaScriptCore

/** "file line 3 > eval:1:1" (Firefox): the real file and the line in it that called eval or Function. */
function firefoxEval(loc: string): { file: string; line: number } | undefined {
  const gt = loc.indexOf(" > ");
  if (gt < 8) return undefined;
  const d = digitsBefore(loc, gt);
  if (d === gt || !loc.endsWith(" line ", d)) return undefined;
  return { file: loc.slice(0, d - 6), line: Number(loc.slice(d, gt)) };
}

function geckoFrame(l: Line): StackFrame | null {
  const t = l.text;
  if (t === "[native code]") return null;
  const at = t.indexOf("@");
  // Safari writes an unnamed function's frame as the file alone, and a file may hold an "@" (node_modules/@scope)
  const bare = at < 0 || startsLikeFile(t);
  let fn: string | undefined;
  if (!bare) {
    fn = t.slice(0, at);
    // Firefox: "async*fn", "promise callback*fn"
    const star = fn.lastIndexOf("*");
    if (star >= 0) fn = fn.slice(star + 1);
    fn = fn.trim() || undefined;
  }
  if (l.cut) return bare ? null : frame(fn, {});
  const loc = bare ? t : t.slice(at + 1).trim();
  if (bare && !startsLikeFile(loc)) return null;
  if (noFile(loc)) return frame(fn, {});
  const ev = firefoxEval(loc);
  if (ev) return frame(fn, ev);
  // an engine always ends a file with a position: a line without one is a message, not a frame
  const p = position(loc);
  return p.line === undefined ? null : frame(fn, p);
}

// --------------------------------------------------------------------------------------------- entry

/**
 * The frames of a stack string in the model's order: the caller first, the frame that raised last. Reads V8,
 * SpiderMonkey and JavaScriptCore stacks (the header of this file lists the forms). Bounded and never throws: at
 * most STACK_LINES_MAX lines of STACK_LINE_MAX characters are read; anything else gives an empty list.
 */
export function parseStack(stack: string): StackFrame[] {
  try {
    if (typeof stack !== "string" || !stack) return [];
    const lines = readLines(stack);
    const read = lines.some(isV8Line) ? v8Frame : geckoFrame;
    const out: StackFrame[] = [];
    for (const l of lines) {
      const f = read(l);
      if (f) out.push(f);
    }
    return out.reverse();
  } catch {
    return [];
  }
}
