// Stack frames from an error's `stack` string (part of the monitor chunk, src/monitor/index.ts).
//
// Formats (no standard exists; Error.prototype.stack is non-standard in every engine):
// - V8 (Chrome, Edge): a header line, then "    at fn (file:line:col)", "    at file:line:col", "at new C (...)",
//   "at async fn (...)", "at T.fn [as alias] (...)", "at eval (eval at outer (file:line:col), <anonymous>:l:c)".
// - SpiderMonkey (Firefox) and JavaScriptCore (Safari): no header, "fn@file:line:col", "@file:line:col",
//   "global code@file:line:col", "fn@file.js line 3 > eval:1:1", "[native code]".
//
// Invariants:
// - Bounded: at most MAX_STACK characters, MAX_LINES lines and MAX_FRAMES frames are read; every pattern has bounded
//   repeats, and the line-and-column pattern is anchored at the end of a string cut to MAX_LINE characters.
// - A frame's file is the script's address without its query or fragment; `app: true` marks the page's own origin
//   (not a path under node_modules or a bundler's dependency folder).
// - Frames come out caller first, the frame that raised last (the order the collector keeps, model.ts PFrame).

/** One frame as the monitor sends it (telemetry-worker/src/platform/model.ts PFrame). */
export interface Frame {
  fn?: string;
  file?: string;
  line?: number;
  col?: number;
  app?: true;
}

export const MAX_STACK = 20_000;
export const MAX_LINES = 120;
export const MAX_FRAMES = 50;
const MAX_LINE = 1_000;

const LOC = /^(.{1,800}?):(\d{1,7})(?::(\d{1,7}))?$/;

/**
 * A script address without its query or fragment, at most 500 characters; undefined for none. A `data:` address is
 * its media type only (`data:image/svg+xml`): what follows the comma is the page's own content (an inline image or
 * script, which can hold text). A user name and password in the address are left out.
 */
export function fileOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (/^data:/i.test(s)) return `data:${/^data:([\w.+-]{1,60}\/[\w.+-]{1,60})/i.exec(s)?.[1]?.toLowerCase() ?? ""}`.replace(/:$/, ":unknown");
  const end = s.search(/[?#]/);
  const f = (end >= 0 ? s.slice(0, end) : s).slice(0, 500).replace(/^([a-z][a-z0-9+.-]{0,30}:\/\/)[^/@]{0,200}@/i, "$1");
  return f || undefined;
}

/** The page's own code: same origin, and not a dependency folder a dev server serves from there. */
export function isAppFile(file: string | undefined, origin: string | undefined): boolean {
  if (!file || !origin || origin === "null") return false;
  if (file !== origin && !file.startsWith(`${origin}/`)) return false;
  return !/\/node_modules\/|\/\.vite\/deps\/|\/@fs\//.test(file);
}

function frameAt(fn: string, loc: string, origin: string | undefined): Frame | null {
  let file: string | undefined;
  let line: number | undefined;
  let col: number | undefined;
  const ev = /^(.{1,800}?) line (\d{1,7}) > (?:eval|Function)/.exec(loc);
  if (ev) {
    // Firefox eval: the line of the eval call in the real file
    file = ev[1];
    line = Number(ev[2]);
  } else {
    const m = LOC.exec(loc);
    if (m) {
      file = m[1];
      line = Number(m[2]);
      if (m[3]) col = Number(m[3]);
    }
  }
  const f = fileOf(file === "<anonymous>" || file === "native" ? undefined : file);
  // V8's "async " and "new ", Firefox's "async*" (an await crossed here)
  const name = fn.replace(/^(?:async |new |async\*)+/, "").replace(/ \[as [^\]]{0,200}\]$/, "").trim().slice(0, 100);
  if (!name && !f) return null;
  const out: Frame = {};
  if (name) out.fn = name;
  if (f) out.file = f;
  if (f && line && line > 0) {
    out.line = line;
    if (col && col > 0) out.col = col;
  }
  if (isAppFile(f, origin)) out.app = true;
  return out;
}

function v8Frame(rest: string, origin: string | undefined): Frame | null {
  let fn = "";
  let loc = rest.trim();
  const open = loc.indexOf(" (");
  if (loc.endsWith(")") && open >= 0) {
    fn = loc.slice(0, open);
    loc = loc.slice(open + 2, -1);
  }
  if (loc.startsWith("eval at ")) {
    // the innermost "(file:line:col)" is the real file
    const inner = /\(([^()]{1,800}:\d{1,7}(?::\d{1,7})?)\)/.exec(loc);
    loc = inner ? inner[1] : "";
  }
  return frameAt(fn, loc, origin);
}

/** A function name as SpiderMonkey and JavaScriptCore write it: no white space but JSC's names for top-level code. */
const GECKO_FN = /^(?:[^\s@]{0,1000}|(?:global|module|eval) code)$/;

function geckoFrame(lineText: string, origin: string | undefined): Frame | null {
  const at = lineText.indexOf("@");
  const fn = lineText.slice(0, at);
  const loc = lineText.slice(at + 1).trim();
  // only a line shaped like a frame: a V8 stack with no frames left ("Error: no user jane@example.com") is the
  // message, which must not come back as a function name past the message's own scrubbing
  if (!GECKO_FN.test(fn)) return null;
  if (loc === "[native code]" || loc === "") return frameAt(fn, "", origin);
  const f = frameAt(fn, loc, origin);
  return f && f.file ? f : null;
}

/**
 * The frames of a stack string, caller first. `origin`: the page's origin (location.origin), which marks the app's
 * own frames.
 */
export function parseStack(stack: unknown, origin?: string): Frame[] {
  if (typeof stack !== "string" || !stack) return [];
  const lines = stack.slice(0, MAX_STACK).split("\n", MAX_LINES);
  const v8 = lines.some((l) => /^\s{0,20}at /.test(l));
  const out: Frame[] = [];
  for (const raw of lines) {
    if (out.length >= MAX_FRAMES) break;
    const l = raw.length > MAX_LINE ? raw.slice(0, MAX_LINE) : raw;
    let f: Frame | null = null;
    if (v8) {
      const m = /^\s{0,20}at (.*)$/.exec(l);
      if (m) f = v8Frame(m[1], origin);
    } else if (l.includes("@")) f = geckoFrame(l, origin);
    if (f) out.push(f);
  }
  return out.reverse();
}
