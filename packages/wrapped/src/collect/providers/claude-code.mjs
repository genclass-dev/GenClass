// Claude Code: ~/.claude/projects/<project>/<session>.jsonl (and ~/.config/claude/projects, and CLAUDE_CONFIG_DIR),
// one JSON object per line. Subagents write <session>/subagents/*.jsonl and workflow agents
// <session>/subagents/workflows/<run>/*.jsonl (the search goes 8 folders deep; neither has prompts). What is read:
// - "assistant" lines: message.usage (input, output, cache read, cache write and how much of it was 1-hour, speed,
//   inference_geo), message.model, the tool_use blocks.
//   One API response is written as several lines (one per content block) carrying the same message.id and requestId,
//   and a resumed session copies earlier lines into a new file: usage counts once per message.id + requestId, a tool
//   call once per line uuid.
// - "user" lines the person typed: a string (or text blocks) with origin "human" (newer versions) and not isMeta or
//   isSidechain. Tool results, task notifications, peer messages and command output are not prompts.
// - "system" lines with subtype api_error (failed attempts), tool results saying the person refused the call.
//
// Invariants: lines are sniffed as bytes and only decoded when they matter (the logs are often many GB); message text
// goes to the accumulator and nowhere else.

import { join } from "node:path";
import { forEachLine, home, isDir, ls, projectName, sumBytes, toMs, walk } from "../fsutil.mjs";

export const provider = "claude-code";

const B = (s) => Buffer.from(s);
const T_ASSISTANT = B('"type":"assistant"');
const T_USER = B('"type":"user"');
const T_SYSTEM = B('"type":"system"');
const USAGE = B('"usage":{');
const TOOL_USE = B('"type":"tool_use"');
const TOOL_RESULT = B('"tool_result"');
const REFUSED = B("doesn't want to proceed with this tool use");
const API_ERROR = B('"subtype":"api_error"');

/** The folders Claude Code keeps sessions in on this machine. */
export function roots() {
  const out = new Set();
  for (const d of String(process.env.CLAUDE_CONFIG_DIR ?? "").split(",").map((s) => s.trim()).filter(Boolean)) out.add(join(d, "projects"));
  out.add(join(home(), ".claude", "projects"));
  out.add(join(process.env.XDG_CONFIG_HOME || join(home(), ".config"), "claude", "projects"));
  return [...out].filter(isDir);
}

/** Sources: one per projects folder, with its .jsonl files. */
export async function discover() {
  const out = [];
  for (const root of roots()) {
    const files = walk(root, { match: (n) => n.endsWith(".jsonl"), maxDepth: 8, skip: new Set() });
    if (files.length) out.push({ provider, label: "Claude Code sessions", path: root, files, bytes: sumBytes(files) });
  }
  return out;
}

/** Position of `needle` inside buf[start, end), or -1: a bounded search (an unbounded one would scan past the line). */
function within(buf, needle, start, end) {
  if (end - start < needle.length) return -1;
  const i = buf.subarray(start, end).indexOf(needle);
  return i < 0 ? -1 : start + i;
}

/** A string field's value from a JSON fragment ("key":"value"), or null. */
function field(s, key) {
  const k = `"${key}":"`;
  const i = s.indexOf(k);
  if (i < 0) return null;
  const j = s.indexOf('"', i + k.length);
  return j < 0 ? null : s.slice(i + k.length, j);
}

function numField(s, key) {
  const m = s.match(new RegExp(`"${key}":(\\d+)`));
  return m ? Number(m[1]) : 0;
}

/** Reads one source into the accumulator. */
export async function read(source, acc, ctx = {}) {
  // newest first does not matter for counting, but oldest first keeps a session's events in order for active time
  const files = [...source.files].sort((a, b) => a.mtime - b.mtime);
  for (const f of files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < ctx.since) continue; // not touched since the year began: nothing in it is this year's
    const fallbackSession = f.path.split(/[\\/]/).pop().replace(/\.jsonl$/, "");
    const sub = /[\\/]subagents[\\/]/.test(f.path);
    await forEachLine(
      f.path,
      (buf, start, end) => {
        if (end - start < 20) return;
        // the type usually sits near the end of a line: search the whole line, which is a memchr-speed scan
        if (within(buf, T_ASSISTANT, start, end) >= 0) return assistant(buf, start, end, acc, fallbackSession);
        if (within(buf, T_USER, start, end) >= 0) return user(buf, start, end, acc, fallbackSession, sub);
        if (within(buf, T_SYSTEM, start, end) >= 0 && within(buf, API_ERROR, start, end) >= 0) {
          const s = buf.toString("utf8", start, Math.min(end, start + 4000));
          const kind = /rate_limit|429|overloaded/i.test(s) ? "rateLimit" : "api";
          acc.error({ provider, session: field(s, "sessionId") ?? fallbackSession, ts: toMs(field(s, "timestamp")), kind });
        }
      },
      { onBytes: ctx.onBytes },
    );
    ctx.onFile?.(f);
  }
}

function assistant(buf, start, end, acc, fallbackSession) {
  const u = buf.lastIndexOf(USAGE, end);
  // the head holds the message's model and id; the tail (usage onwards) holds usage, requestId, uuid, timestamp
  const head = buf.toString("utf8", start, Math.min(end, start + 700));
  const tail = u >= start ? buf.toString("utf8", u, end) : buf.toString("utf8", Math.max(start, end - 3000), end);
  const model = field(head, "model");
  if (model === "<synthetic>") return;
  const ts = toMs(field(tail, "timestamp") ?? field(head, "timestamp"));
  const session = field(tail, "sessionId") ?? field(head, "sessionId") ?? fallbackSession;
  const msgId = field(head, "id");
  const req = field(tail, "requestId");
  const cwd = field(tail, "cwd");
  const project = projectName(cwd);
  // tool calls in this line (one content block per line in current versions, several in older ones)
  let tools = null;
  for (let i = within(buf, TOOL_USE, start, end); i >= 0; i = within(buf, TOOL_USE, i + 16, end)) {
    const win = buf.toString("utf8", i, Math.min(end, i + 300));
    const name = field(win, "name");
    if (name) (tools ??= []).push(name);
  }
  if (u >= start) {
    const usage = tail.slice(0, 1500);
    const counted = acc.reply({
      provider,
      session,
      ts,
      model,
      input: numField(usage, "input_tokens"),
      output: numField(usage, "output_tokens"),
      cacheRead: numField(usage, "cache_read_input_tokens"),
      cacheWrite: numField(usage, "cache_creation_input_tokens"),
      cacheWrite1h: numField(usage, "ephemeral_1h_input_tokens"),
      speed: field(usage, "speed"),
      geo: field(usage, "inference_geo"),
      id: msgId ? `${msgId}:${req ?? ""}` : null,
      project,
    });
    if (counted) {
      if (tools) for (const n of tools) acc.tool({ provider, session, ts, name: n, _counted: true });
      return;
    }
  }
  // usage already counted for this message: its later blocks still carry tool calls, counted once per line uuid
  if (tools) {
    const uuid = field(tail, "uuid");
    if (uuid && acc.once?.(`cc-tool:${uuid}`) === false) return;
    for (const n of tools) acc.tool({ provider, session, ts, name: n });
  }
}

function user(buf, start, end, acc, fallbackSession, sub) {
  if (sub) return;
  // a tool result: never a prompt; it may say the person refused the tool call
  const tr = within(buf, TOOL_RESULT, start, Math.min(end, start + 2000));
  if (tr >= 0) {
    if (within(buf, REFUSED, start, end) >= 0) {
      const s = buf.toString("utf8", Math.max(start, end - 1500), end);
      acc.error({ provider, session: field(s, "sessionId") ?? fallbackSession, ts: toMs(field(s, "timestamp")), kind: "rejected" });
    }
    return;
  }
  let o;
  try {
    o = JSON.parse(buf.toString("utf8", start, end));
  } catch {
    return;
  }
  if (o.type !== "user" || o.isMeta || o.isSidechain || o.isCompactSummary || o.isVisibleInTranscriptOnly) return;
  const origin = o.origin?.kind ?? o.turnOrigin ?? null;
  if (origin && origin !== "human" && origin !== "user" && origin !== "typed") return;
  if (o.promptSource === "system") return;
  const c = o.message?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : null;
  if (!text) return;
  acc.prompt({ provider, session: o.sessionId ?? fallbackSession, ts: toMs(o.timestamp), text, project: projectName(o.cwd), id: o.uuid ?? null });
}

/** Folders present but empty still say Claude Code is installed. */
export function installed() {
  return roots().length > 0 || isDir(join(home(), ".claude"));
}

export { ls };
