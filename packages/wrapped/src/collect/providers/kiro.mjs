// Kiro (AWS): the IDE and the Kiro CLI. Kiro's formats are not documented and change often, so every reader here is
// defensive: shapes it does not recognise are skipped. What is read:
// - IDE, <appData>/Kiro/User/globalStorage/kiro.kiroagent/:
//   workspace-sessions/<base64 workspace>/sessions.json [{ sessionId, dateCreated }] and <sessionId>.json { sessionId,
//   selectedModel, history[{ message { role, content } }] }: user messages are prompts, dated at the session's
//   creation (else the file's last change), one second apart.
//   <hash>/<hash>.chat { executionId, chat[{ role: "human" | "bot" | "tool", content }], metadata { modelId,
//   startTime, endTime } } and execution-*.json { executionId, startTime, endTime, completionOptions.modelId,
//   actions[{ actionType: "say" | "reasoning", output }] }: one agent run each; its bot messages (or say actions) are
//   the replies. The "human" turns of a run include the agent's own context, so they are not prompts. When there are
//   no runs, the sessions' assistant messages are the replies.
// - IDE, newer: ~/.kiro/sessions/<workspace>/sess_<id>/session.json { modelId, createdAt } + messages.jsonl (lines
//   { timestamp, payload { type: "user" | "assistant" | "tool_call", content, name } } or { role, content, model }).
// - CLI: ~/.kiro/sessions/cli/<id>.json { session_id, cwd, session_state { rts_model_state.model_info.model_id,
//   conversation_metadata.user_turn_metadatas[{ input_token_count, output_token_count,
//   cache_read_input_token_count, cache_write_input_token_count, end_timestamp }] } } + <id>.jsonl lines { kind:
//   "Prompt" | "AssistantMessage" | "ToolResults", data { content[{ kind: "text", data }], meta.timestamp } }; and
//   <appData or data>/kiro-cli/data.sqlite3, table conversations_v2 (or conversations): value JSON { history[{ user {
//   content.Prompt.prompt, timestamp }, assistant { Response | ToolUse { content, tool_uses[{ name }] } },
//   request_metadata { request_start_timestamp_ms, model_id, input_tokens, output_tokens } }], model_info.model_id }.
// Kiro rarely records tokens: where it does not, output tokens are estimated from text length and marked.
// Invariants: read-only; files untouched since the year began are skipped; one agent run is read once.

import { basename, dirname, join } from "node:path";
import { appDataDirs, dataDirs, estimateTokens, forEachLine, home, isDir, isFile, ls, openSqlite, parseLine, projectName, readJson, statSafe, sumBytes, toMs, walk } from "../fsutil.mjs";
import { n0, textOf, uriToPath, vscodeUserDirs } from "../share.mjs";

export const provider = "kiro";

export async function discover() {
  const out = [];
  for (const { dir } of vscodeUserDirs(["Kiro"])) {
    const root = join(dir, "globalStorage", "kiro.kiroagent");
    if (!isDir(root)) continue;
    const files = walk(root, { match: (n, p) => n.endsWith(".chat") || /^execution.*\.json$/.test(n) || (n.endsWith(".json") && /[\\/]workspace-sessions[\\/]/.test(p)), maxDepth: 4, skip: new Set(["node_modules"]) });
    if (files.length) out.push({ provider, label: "Kiro chats", path: root, files, bytes: sumBytes(files), ide: true });
  }
  const sess = join(home(), ".kiro", "sessions");
  if (isDir(sess)) {
    const files = walk(sess, { match: (n) => n === "messages.jsonl" || n === "session.json" || n.endsWith(".jsonl") || n.endsWith(".json"), maxDepth: 3, skip: new Set() });
    if (files.length) out.push({ provider, label: "Kiro sessions", path: sess, files, bytes: sumBytes(files), sessions: true });
  }
  const seen = new Set();
  for (const d of [...appDataDirs(), ...dataDirs()]) {
    const p = join(d, "kiro-cli", "data.sqlite3");
    if (seen.has(p) || !isFile(p)) continue;
    seen.add(p);
    const s = statSafe(p);
    out.push({ provider, label: "Kiro CLI conversations", path: p, db: p, files: [{ path: p, size: s.size, mtime: s.mtimeMs }], bytes: s.size });
  }
  return out;
}

export async function read(source, acc, ctx = {}) {
  const st = { estimated: false, undated: false };
  if (source.ide) await readIde(source, acc, ctx, st);
  else if (source.sessions) await readSessions(source, acc, ctx, st);
  else if (source.db) await readDb(source, acc, ctx, st);
  if (st.estimated) acc.note(provider, "tokens", "Kiro rarely keeps token counts: where it did not, output tokens are estimated from text length (about 4 characters a token).");
  if (st.undated) acc.note(provider, "times", "Kiro's chat files keep few times: messages are dated by their session's start or the file's last change.");
}

/** The workspace a base64-named folder stands for, as a project name. */
function b64Project(name) {
  try {
    const s = Buffer.from(name.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return /^[\x20-\x7e]+$/.test(s) && /[\\/]/.test(s) ? projectName(uriToPath(s)) : null;
  } catch {
    return null;
  }
}

const isUser = (r) => /^(?:user|human|prompt)$/i.test(String(r ?? ""));
const isBot = (r) => /^(?:assistant|bot|response|model)$/i.test(String(r ?? ""));

async function readIde(source, acc, ctx, st) {
  const since = ctx.since ?? 0;
  const runs = [];
  const sessions = [];
  const index = new Map();
  for (const f of source.files) {
    if (/[\\/]workspace-sessions[\\/]/.test(f.path)) {
      if (basename(f.path) === "sessions.json") {
        const arr = await readJson(f.path, 64 << 20);
        if (Array.isArray(arr)) for (const s of arr) if (s?.sessionId) index.set(s.sessionId, s);
      } else sessions.push(f);
    } else runs.push(f);
  }
  let runReplies = 0;
  for (const f of runs) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < since) continue;
    const r = await readJson(f.path, 128 << 20);
    ctx.onBytes?.(f.size);
    ctx.onFile?.(f);
    if (!r || typeof r !== "object") continue;
    const exec = r.executionId ?? basename(f.path);
    const model = r.metadata?.modelId ?? r.completionOptions?.modelId ?? r.modelId ?? r.selectedModel ?? r.model ?? null;
    const tEnd = toMs(r.metadata?.endTime ?? r.endTime);
    const tStart = toMs(r.metadata?.startTime ?? r.startTime);
    const ts = Number.isFinite(tEnd) ? tEnd : Number.isFinite(tStart) ? tStart : f.mtime;
    if (!Number.isFinite(tEnd) && !Number.isFinite(tStart)) st.undated = true;
    const session = r.chatSessionId ?? r.sessionId ?? exec;
    const out = [];
    if (Array.isArray(r.chat)) for (const m of r.chat) if (isBot(m?.role)) out.push({ text: textOf(m.content), reasoning: "" });
    if (Array.isArray(r.messages) && !r.chat) for (const m of r.messages) if (isBot(m?.role)) out.push({ text: textOf(m.content), reasoning: "" });
    if (Array.isArray(r.actions)) {
      for (const a of r.actions) {
        if (a?.actionType === "say") out.push({ text: typeof a.output === "string" ? a.output : textOf(a.output?.message ?? a.output), reasoning: "" });
        else if (a?.actionType === "reasoning" && out.length) out[out.length - 1].reasoning += typeof a.output === "string" ? a.output : String(a.output?.message ?? "");
      }
    }
    runReplies += out.length;
    if (!acc.once(`kiro-run:${exec}`)) continue;
    out.forEach((o, i) => {
      st.estimated = true;
      acc.reply({ provider, session, ts: ts + i, model, output: estimateTokens(o.text), reasoning: estimateTokens(o.reasoning), estimated: true, id: `run:${exec}:${i}` });
    });
  }
  for (const f of sessions) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < since) continue;
    const doc = await readJson(f.path, 128 << 20);
    ctx.onBytes?.(f.size);
    ctx.onFile?.(f);
    if (!doc || !Array.isArray(doc.history)) continue;
    const session = doc.sessionId ?? basename(f.path, ".json");
    const meta = index.get(session) ?? {};
    let t0 = toMs(meta.dateCreated ?? doc.dateCreated);
    if (!Number.isFinite(t0)) t0 = f.mtime;
    st.undated = true;
    const project = projectName(uriToPath(doc.workspaceDirectory ?? meta.workspaceDirectory ?? null)) ?? b64Project(basename(dirname(f.path)));
    doc.history.forEach((item, i) => {
      const m = item?.message;
      if (!m) return;
      const ts = t0 + i * 1000;
      const id = `${session}:${i}`;
      if (isUser(m.role)) {
        const text = textOf(m.content);
        if (text) acc.prompt({ provider, session, ts, text, project, id });
      } else if (isBot(m.role) && runReplies === 0) {
        const text = textOf(m.content);
        st.estimated = true;
        acc.reply({ provider, session, ts, model: doc.selectedModel ?? null, output: estimateTokens(text), estimated: true, id, project });
      }
    });
  }
}

async function readSessions(source, acc, ctx, st) {
  const since = ctx.since ?? 0;
  const byDir = new Map();
  for (const f of source.files) {
    const d = dirname(f.path);
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(f);
  }
  for (const [dir, files] of byDir) {
    if (ctx.signal?.aborted) return;
    if (basename(dir) === "cli") {
      for (const f of files) {
        if (!f.path.endsWith(".json") || f.mtime < since) continue;
        const jl = files.find((x) => x.path === f.path.replace(/\.json$/, ".jsonl"));
        await readCliSession(f, jl, acc, ctx, st);
      }
      continue;
    }
    const msgs = files.find((f) => basename(f.path) === "messages.jsonl");
    if (!msgs || msgs.mtime < since) continue;
    const head = files.find((f) => basename(f.path) === "session.json");
    const meta = head ? (await readJson(head.path, 16 << 20)) ?? {} : {};
    const session = meta.id ?? basename(dir);
    const t0 = toMs(meta.createdAt);
    const project = projectName(Array.isArray(meta.workspacePaths) ? meta.workspacePaths[0] : null) ?? projectName(basename(dirname(dir)));
    let i = 0;
    await forEachLine(msgs.path, (buf, s, e) => {
      const o = parseLine(buf, s, e);
      if (!o || typeof o !== "object") return;
      i++;
      const p = o.payload && typeof o.payload === "object" ? o.payload : o;
      const type = p.type ?? p.role ?? o.role;
      let ts = toMs(o.timestamp ?? p.timestamp);
      if (!Number.isFinite(ts)) {
        ts = (Number.isFinite(t0) ? t0 : msgs.mtime) + i * 1000;
        st.undated = true;
      }
      const id = `${session}:${p.id ?? o.id ?? i}`;
      if (isUser(type)) {
        const text = textOf(p.content);
        if (text) acc.prompt({ provider, session, ts, text, project, id });
      } else if (isBot(type)) {
        const text = textOf(p.content);
        st.estimated = true;
        acc.reply({ provider, session, ts, model: p.model ?? o.model ?? meta.modelId ?? null, output: estimateTokens(text), estimated: true, id, project });
      } else if (/tool_?call/i.test(String(type)) && (p.name || p.toolName) && acc.once(`${provider}:tool:${id}`)) acc.tool({ provider, session, ts, name: p.name ?? p.toolName });
    }, { onBytes: ctx.onBytes });
    ctx.onFile?.(msgs);
  }
}

async function readCliSession(f, jl, acc, ctx, st) {
  const h = await readJson(f.path, 64 << 20);
  if (!h || typeof h !== "object") return;
  const session = h.session_id ?? basename(f.path, ".json");
  const project = projectName(h.cwd);
  const model = h.session_state?.rts_model_state?.model_info?.model_id ?? null;
  const turns = h.session_state?.conversation_metadata?.user_turn_metadatas;
  const recorded = Array.isArray(turns) && turns.some((t) => n0(t?.input_token_count) + n0(t?.output_token_count) > 0);
  if (recorded) {
    turns.forEach((t, i) => {
      if (!t || typeof t !== "object") return;
      acc.reply({ provider, session, ts: toMs(t.end_timestamp), model, input: n0(t.input_token_count), output: n0(t.output_token_count), cacheRead: n0(t.cache_read_input_token_count), cacheWrite: n0(t.cache_write_input_token_count), id: `${session}:turn:${i}`, project });
    });
  }
  ctx.onFile?.(f);
  if (!jl) return;
  let i = 0;
  await forEachLine(jl.path, (buf, s, e) => {
    const o = parseLine(buf, s, e);
    if (!o || typeof o !== "object") return;
    i++;
    const d = o.data && typeof o.data === "object" ? o.data : {};
    const ts = toMs(d.meta?.timestamp ?? o.timestamp);
    const items = Array.isArray(d.content) ? d.content : [];
    const text = items.filter((c) => c?.kind === "text" && typeof c.data === "string").map((c) => c.data).join("\n");
    const id = `${session}:${d.message_id ?? i}`;
    if (o.kind === "Prompt") {
      if (text) acc.prompt({ provider, session, ts, text, project, id });
    } else if (o.kind === "AssistantMessage") {
      items.forEach((c, k) => {
        if (/tool/i.test(String(c?.kind)) && (c.data?.name || c.name) && acc.once(`${provider}:tool:${id}:${k}`)) acc.tool({ provider, session, ts, name: c.data?.name ?? c.name });
      });
      if (!recorded) {
        st.estimated = true;
        acc.reply({ provider, session, ts, model, output: estimateTokens(text), estimated: true, id, project });
      }
    }
  }, { onBytes: ctx.onBytes });
  ctx.onFile?.(jl);
}

async function readDb(source, acc, ctx, st) {
  const f = source.files[0];
  if (f.mtime < (ctx.since ?? 0)) return;
  const db = await openSqlite(source.db);
  if (!db) return;
  try {
    const tables = new Set(db.all("select name from sqlite_master where type = 'table'").map((r) => r.name));
    const table = tables.has("conversations_v2") ? "conversations_v2" : tables.has("conversations") ? "conversations" : null;
    if (!table) return;
    for (const row of db.iterate(`select * from ${table}`)) {
      if (ctx.signal?.aborted) return;
      let v;
      try {
        v = JSON.parse(row.value);
      } catch {
        continue;
      }
      if (!v || !Array.isArray(v.history)) continue;
      const session = row.conversation_id ?? v.conversation_id ?? String(row.key);
      const project = projectName(row.key);
      const convModel = v.model_info?.model_id ?? (typeof v.model === "string" ? v.model : v.model?.model_id) ?? null;
      v.history.forEach((e, i) => {
        const user = Array.isArray(e) ? e[0] : e?.user;
        const asst = Array.isArray(e) ? e[1] : e?.assistant;
        const rm = (Array.isArray(e) ? null : e?.request_metadata) ?? {};
        const start = toMs(rm.request_start_timestamp_ms);
        let ts = toMs(user?.timestamp);
        if (!Number.isFinite(ts)) ts = start;
        const prompt = user?.content?.Prompt?.prompt;
        if (typeof prompt === "string" && prompt) acc.prompt({ provider, session, ts, text: prompt, project, id: `${session}:u${i}` });
        const body = asst?.Response ?? asst?.ToolUse ?? null;
        if (!body) return;
        const end = toMs(rm.stream_end_timestamp_ms);
        const rts = Number.isFinite(end) ? end : Number.isFinite(start) ? start : ts;
        const tools = (Array.isArray(asst?.ToolUse?.tool_uses) ? asst.ToolUse.tool_uses : []).map((t) => t?.name).filter(Boolean);
        const tk = rm.token_usage ?? rm;
        const input = n0(tk.input_tokens);
        const output = n0(tk.output_tokens);
        const model = rm.model_id ?? convModel;
        if (input + output > 0) acc.reply({ provider, session, ts: rts, model, input, output, cacheRead: n0(tk.cache_read_input_tokens), cacheWrite: n0(tk.cache_write_input_tokens), reasoning: n0(tk.reasoning_tokens), id: `${session}:a${i}`, project, tools: tools.length ? tools : null });
        else {
          const text = typeof body.content === "string" ? body.content : "";
          st.estimated = true;
          acc.reply({ provider, session, ts: rts, model, output: estimateTokens(text), estimated: true, id: `${session}:a${i}`, project, tools: tools.length ? tools : null });
        }
      });
    }
  } finally {
    db.close();
  }
  ctx.onBytes?.(source.bytes);
  ctx.onFile?.(f);
}
