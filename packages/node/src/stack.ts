// An exception as the ingest protocol wants it: a type, a message and frames (docs/platform/PROTOCOL.md 2.1).
//
// Invariants:
// - Frames are read from V8's `err.stack` text only. Nothing here asks V8 for structured frames or sets
//   Error.prepareStackTrace, so the app's own stack traces look as they did.
// - The protocol's order: the caller first, the frame that raised last (V8 prints the other way round).
// - A frame's file is relative to the working directory when it lies under it. `app` is set for files outside
//   node_modules and outside Node's own modules.
// - The work is bounded: STACK_MAX characters, LINE_MAX per line, FRAMES_MAX frames, CAUSES_MAX causes.
// - Never throws: a value whose fields cannot be read is reported as a plain "Error".

import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { cut, isObject, ownCopy, str, typeName } from "./util.js";

/** One stack frame as it is sent. */
export interface Frame {
  fn?: string;
  file?: string;
  line?: number;
  col?: number;
  app?: true;
}

export const FRAMES_MAX = 50;
export const MESSAGE_MAX = 300;
const STACK_MAX = 32_768;
const LINE_MAX = 1000;
const CAUSES_MAX = 5;

/** A frame's file as it is sent, and whether it is the app's own code. */
function place(raw: string, cwd: string): { file?: string; app: boolean } {
  // "<anonymous>", "native", "unknown location", and "index 0" of `at Promise.all (index 0)` name no file
  if (!raw || raw === "<anonymous>" || raw === "native" || raw === "unknown location" || /^index \d{1,9}$/.test(raw)) return { app: false };
  if (raw.startsWith("node:")) return { file: cut(raw, 300), app: false };
  let p = raw;
  if (p.startsWith("file://")) {
    try {
      p = fileURLToPath(p);
    } catch {
      /* kept as written */
    }
  }
  const lib = p.includes("/node_modules/") || p.includes("\\node_modules\\");
  // a name with no directory in it, or under "internal/", is one of Node's older internal names ("events.js")
  const own = !lib && !p.startsWith("internal/") && (p.includes("/") || p.includes("\\"));
  if (cwd && p.length > cwd.length + 1 && p.startsWith(cwd) && (p[cwd.length] === sep || p[cwd.length] === "/")) p = p.slice(cwd.length + 1);
  if (sep === "\\") p = p.replace(/\\/g, "/");
  return { file: cut(p, 300), app: own };
}

/** One "at ..." line without its "at ". null when it names neither a function nor a file. */
function frameOf(rest: string, cwd: string): Frame | null {
  let fn: string | undefined;
  let loc = rest;
  if (rest.endsWith(")")) {
    const open = rest.indexOf(" (");
    if (open >= 0) {
      fn = rest.slice(0, open);
      loc = rest.slice(open + 2, -1);
    } else if (rest.startsWith("(")) {
      loc = rest.slice(1, -1);
    }
  }
  // an anonymous async function's frame: "at async file:///app/x.mjs:3:9" (a named one is "at async fn (...)")
  if (!fn && loc.startsWith("async ")) loc = loc.slice(6);
  if (loc.startsWith("eval at ")) {
    // "eval at run (/app/x.js:3:9), <anonymous>:1:1": the place of the eval call is the one that names a file
    const inner = /\(([^()]{1,600}:\d{1,9}:\d{1,9})\)/.exec(loc);
    loc = inner ? inner[1]! : "";
  }
  const m = /^(.*?):(\d{1,9})(?::(\d{1,9}))?$/.exec(loc);
  const where = place(m ? m[1]! : loc, cwd);
  if (fn) {
    if (fn.startsWith("async ")) fn = fn.slice(6);
    fn = cut(fn.trim(), 100);
  }
  if (!fn && !where.file) return null;
  const line = m ? Number(m[2]) : 0;
  const col = m && m[3] ? Number(m[3]) : 0;
  return {
    ...(fn ? { fn } : {}),
    ...(where.file ? { file: where.file } : {}),
    ...(where.file && line > 0 ? { line } : {}),
    ...(where.file && line > 0 && col > 0 ? { col } : {}),
    ...(where.app ? { app: true as const } : {}),
  };
}

/**
 * The frames of a V8 stack text, the caller first and the frame that raised last, at most FRAMES_MAX (the ones
 * nearest to where it was raised). `header` is the text the stack starts with (`Name: message`); it is skipped, so a
 * message that holds a line starting with "at" is not read as a frame.
 */
export function parseStack(stack: unknown, cwd: string, header?: string): Frame[] {
  if (typeof stack !== "string" || !stack) return [];
  // the header is skipped before the text is cut, so a message longer than STACK_MAX does not push the frames out
  let text = header && stack.startsWith(header) ? stack.slice(header.length) : stack;
  if (text.length > STACK_MAX) text = text.slice(0, STACK_MAX);
  // the frames' names are pieces of this text: of the part that is read, not of a stack with a 1 MB message in it
  if (stack.length > STACK_MAX) text = ownCopy(text);
  const out: Frame[] = [];
  let from = 0;
  while (from < text.length && out.length < FRAMES_MAX) {
    let end = text.indexOf("\n", from);
    if (end < 0) end = text.length;
    if (end - from <= LINE_MAX) {
      // trim and startsWith, not a pattern: a line of spaces costs one pass
      const ln = text.slice(from, end).trim();
      if (ln.startsWith("at ")) {
        const rest = ln.slice(3).trim();
        const f = rest ? frameOf(rest, cwd) : null;
        if (f) out.push(f);
      }
    }
    from = end + 1;
  }
  return out.reverse();
}

/** What is sent of an exception. */
export interface Described {
  type: string;
  message: string;
  frames: Frame[];
}

/**
 * An exception's type, message and frames. The outermost error is the one described; the types (and messages) of
 * its `cause` chain are added to the message, which is cut to MESSAGE_MAX characters. A value that is not an error
 * (a string, a number, a plain object) becomes an "Error" with the value as its message and no frames.
 */
export function describe(err: unknown, cwd: string): Described {
  try {
    if (!isObject(err)) return { type: "Error", message: cut(str(err), MESSAGE_MAX), frames: [] };
    const e = err as { message?: unknown; stack?: unknown; cause?: unknown; name?: unknown; errors?: unknown };
    const type = typeName(err);
    const own = str(e.message);
    let message = own;
    if (Array.isArray(e.errors) && e.errors.length) {
      message += ` [errors: ${e.errors
        .slice(0, 3)
        .map((x) => typeName(x))
        .join(", ")}${e.errors.length > 3 ? ", ..." : ""}]`;
    }
    const seen = new Set<unknown>([err]);
    let cause: unknown = e.cause;
    for (let i = 0; i < CAUSES_MAX && cause !== undefined && cause !== null && !seen.has(cause) && message.length < MESSAGE_MAX; i++) {
      seen.add(cause);
      const text = isObject(cause) ? str((cause as { message?: unknown }).message) : str(cause);
      message += ` [cause: ${typeName(cause)}${text ? `: ${cut(text, 120)}` : ""}]`;
      cause = isObject(cause) ? (cause as { cause?: unknown }).cause : undefined;
    }
    if (!message && typeof e.stack !== "string") message = cut(str(err), MESSAGE_MAX);
    const name = str(e.name);
    const header = name ? (own ? `${name}: ${own}` : name) : undefined;
    return { type, message: cut(message, MESSAGE_MAX), frames: parseStack(e.stack, cwd, header) };
  } catch {
    return { type: "Error", message: "", frames: [] };
  }
}
