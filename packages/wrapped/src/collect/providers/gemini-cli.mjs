// Gemini CLI: ~/.gemini/tmp/<project>/chats/session-*.json (or $GEMINI_CLI_HOME/.gemini): the chat recording, one
// JSON document per session { sessionId, projectHash, startTime, lastUpdated, messages[] }. What is read:
// - messages of type "user": what the person typed (displayContent when present, else the text parts of content).
// - messages of type "gemini": one model response each, with model and tokens { input, output, cached, thoughts,
//   tool, total }. Gemini's input (promptTokenCount) includes the cached prefix, so cached is split out of it; tool
//   (toolUsePromptTokenCount) is prompt-side and is added to input. toolCalls[].name are tool calls; a call with
//   status "cancelled" is one the person refused.
// - messages of type "error": a failed request (rate limit when it says 429 / quota / rate).
// - logs.json per project folder (older versions, and sessions whose chat file is gone): [{ sessionId, messageId,
//   type: "user", message, timestamp }], used only for sessions with no chat file. Slash commands are not prompts.
// - JSONL variants: a line per message record, or (Qwen Code's newer format) ChatRecord lines { uuid, sessionId,
//   timestamp, type: "user"|"assistant"|"tool_result"|"system", message: { role, parts }, usageMetadata, model, cwd }.
// The project folder is a hash of the project path in most versions, so the project name is known only where the
// folder or the record names it. Invariants: files untouched since the year began are skipped; ids dedupe a session
// copied between files.

import { basename, dirname, join } from "node:path";
import { estimateTokens, forEachLine, home, isDir, parseLine, projectName, readJson, sumBytes, toMs, walk } from "../fsutil.mjs";
import { n0, textOf } from "../share.mjs";

export const provider = "gemini-cli";

/** Folders holding Gemini CLI's per-project tmp data. */
function roots() {
  const out = new Set();
  const env = process.env.GEMINI_CLI_HOME;
  if (env) {
    out.add(join(env, ".gemini", "tmp"));
    out.add(join(env, "tmp"));
  }
  out.add(join(home(), ".gemini", "tmp"));
  return [...out].filter(isDir);
}

/**
 * Finds chat files and logs.json under a tmp folder (tmp/<project>/chats/*.json(l), tmp/<project>/logs.json) and,
 * when given, a projects folder (projects/<project>/chats/*.jsonl, Qwen Code). Stat and readdir only.
 */
export function findFiles(tmpRoots, projectRoots = []) {
  const files = [];
  for (const root of tmpRoots) {
    files.push(...walk(root, { match: (n, p) => n === "logs.json" || (/\.jsonl?$/.test(n) && basename(dirname(p)) === "chats"), maxDepth: 2, skip: new Set() }));
  }
  for (const root of projectRoots) {
    files.push(...walk(root, { match: (n, p) => /\.jsonl?$/.test(n) && basename(dirname(p)) === "chats", maxDepth: 2, skip: new Set() }));
  }
  return files;
}

export async function discover() {
  const files = findFiles(roots());
  if (!files.length) return [];
  return [{ provider, label: "Gemini CLI chats", path: join(home(), ".gemini"), files, bytes: sumBytes(files) }];
}

export async function read(source, acc, ctx = {}) {
  return readGeminiFamily(provider, source, acc, ctx);
}

/** The project a tmp/<folder> or projects/<folder> names, when it is not a hash. */
function folderProject(path) {
  const parts = path.split(/[\\/]/);
  const i = parts.lastIndexOf("chats");
  const folder = i > 0 ? parts[i - 1] : parts[parts.length - 2];
  if (!folder || /^[0-9a-f]{16,}$/i.test(folder)) return null;
  // Qwen Code names project folders after the sanitised path ("-Users-me-code-app"): not reliable, the cwd is used
  if (folder.startsWith("-")) return null;
  return projectName(folder);
}

/** Reads Gemini CLI-format chat files (shared with Qwen Code, a fork). */
export async function readGeminiFamily(prov, source, acc, ctx = {}) {
  const sessionsWithChats = new Set();
  const logs = [];
  const files = [...source.files].sort((a, b) => a.mtime - b.mtime);
  for (const f of files) {
    if (ctx.signal?.aborted) return;
    if (basename(f.path) === "logs.json") {
      logs.push(f);
      continue;
    }
    if (f.mtime < (ctx.since ?? 0)) continue;
    const st = { prov, acc, file: f.path, session: basename(f.path).replace(/\.jsonl?$/, ""), project: folderProject(f.path), model: null, lastPromptTs: null };
    if (f.path.endsWith(".jsonl")) {
      await forEachLine(f.path, (buf, s, e) => {
        const o = parseLine(buf, s, e);
        if (o && typeof o === "object") record(o, st, sessionsWithChats);
      }, { onBytes: ctx.onBytes });
    } else {
      const doc = await readJson(f.path, 512 << 20);
      ctx.onBytes?.(f.size);
      if (doc && typeof doc === "object") {
        if (Array.isArray(doc)) for (const m of doc) record(m, st, sessionsWithChats);
        else record(doc, st, sessionsWithChats);
      }
    }
    ctx.onFile?.(f);
  }
  for (const f of logs) {
    if (f.mtime < (ctx.since ?? 0)) continue;
    const arr = await readJson(f.path, 256 << 20);
    ctx.onBytes?.(f.size);
    if (!Array.isArray(arr)) continue;
    const project = folderProject(join(dirname(f.path), "chats", "x"));
    for (const m of arr) {
      if (!m || m.type !== "user" || typeof m.message !== "string" || sessionsWithChats.has(m.sessionId)) continue;
      if (/^\s*[/?]/.test(m.message)) continue; // slash commands and help are commands, not prompts
      acc.prompt({ provider: prov, session: m.sessionId ?? "logs", ts: toMs(m.timestamp), text: m.message, project, id: `log:${m.sessionId}:${m.messageId}` });
    }
    ctx.onFile?.(f);
  }
}

/** One parsed object of a chat file: a whole session, a session header, a message record or a ChatRecord line. */
function record(o, st, sessionsWithChats) {
  if (Array.isArray(o.messages)) {
    st.session = o.sessionId ?? st.session;
    sessionsWithChats.add(st.session);
    for (const m of o.messages) if (m && typeof m === "object") message(m, st);
    return;
  }
  if (o.sessionId && !o.type) {
    st.session = o.sessionId;
    sessionsWithChats.add(st.session);
    return;
  }
  if (o.sessionId) {
    st.session = o.sessionId;
    sessionsWithChats.add(st.session);
  }
  if (o.cwd) st.project = projectName(o.cwd) ?? st.project;
  message(o, st);
}

function message(m, st) {
  const { prov, acc } = st;
  const ts = toMs(m.timestamp);
  const id = `${st.session}:${m.id ?? m.uuid ?? ts}`;
  const type = m.type;
  if (type === "user") {
    const parts = m.message?.parts ?? m.content;
    // a user record that only carries function responses is a tool result, not a prompt
    if (Array.isArray(parts) && parts.length && parts.every((p) => p && typeof p === "object" && (p.functionResponse || p.functionCall))) return;
    const text = typeof m.displayContent === "string" ? m.displayContent : textOf(m.message?.parts ?? m.content);
    if (text && acc.prompt({ provider: prov, session: st.session, ts, text, project: st.project, id })) st.lastPromptTs = ts;
    return;
  }
  if (type === "gemini" || type === "assistant" || type === "model") {
    if (m.model) st.model = m.model;
    const t = m.tokens ?? null;
    const u = m.usageMetadata ?? null;
    let input = 0;
    let output = 0;
    let reasoning = 0;
    let cacheRead = 0;
    if (t) {
      const cached = n0(t.cached);
      input = n0(t.input);
      if (cached > 0 && cached <= input) input -= cached;
      input += n0(t.tool);
      output = n0(t.output);
      reasoning = n0(t.thoughts);
      cacheRead = cached;
    } else if (u) {
      const cached = n0(u.cachedContentTokenCount);
      input = n0(u.promptTokenCount);
      if (cached > 0 && cached <= input) input -= cached;
      input += n0(u.toolUsePromptTokenCount);
      output = n0(u.candidatesTokenCount);
      reasoning = n0(u.thoughtsTokenCount);
      cacheRead = cached;
    }
    const parts = m.message?.parts ?? (Array.isArray(m.content) ? m.content : null);
    const tools = [];
    for (const c of m.toolCalls ?? []) {
      if (c?.name) tools.push(c.name);
      if (c?.status === "cancelled") acc.error({ provider: prov, session: st.session, ts: toMs(c.timestamp) || ts, kind: "rejected" });
    }
    if (Array.isArray(parts)) for (const p of parts) if (p?.functionCall?.name) tools.push(p.functionCall.name);
    const recorded = input + output + reasoning + cacheRead > 0;
    if (!recorded && !(t || u)) {
      const text = typeof m.content === "string" ? m.content : textOf(parts ?? []);
      acc.reply({ provider: prov, session: st.session, ts, model: m.model ?? st.model, output: estimateTokens(text), estimated: !!text, id, project: st.project, tools: tools.length ? tools : null });
      return;
    }
    acc.reply({ provider: prov, session: st.session, ts, model: m.model ?? st.model, input, output, reasoning, cacheRead, id, project: st.project, tools: tools.length ? tools : null });
    return;
  }
  if (type === "error") {
    const s = typeof m.content === "string" ? m.content.slice(0, 300) : "";
    acc.error({ provider: prov, session: st.session, ts, kind: /429|quota|rate.?limit|resource.?exhausted/i.test(s) ? "rateLimit" : "api" });
  }
}
