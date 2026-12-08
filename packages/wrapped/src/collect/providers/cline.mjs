// Cline (saoudrizwan.claude-dev), Roo Code (rooveterinaryinc.roo-cline) and Kilo Code (kilocode.kilo-code): the same
// task format, in any VS Code-family editor's <appData>/<Product>/User/globalStorage/<extension-id>/ (and remote
// servers), plus the Cline CLI in ~/.cline/data ($CLINE_DIR/data, $CLINE_DATA_DIR). What is read:
// - tasks/<taskId>/ui_messages.json: [{ ts, type: "say" | "ask", say, ask, text, partial, modelInfo }]. say "task" is
//   the task the person typed, say "user_feedback" their follow-ups; say "api_req_started" is one API request, its text
//   JSON { tokensIn, tokensOut, cacheWrites, cacheReads, cost (USD, computed by the extension), cancelReason }
//   (tokensIn excludes the cache counts); say/ask "tool" (text JSON { tool }), "command", "use_mcp_server"
//   ({ serverName, toolName }) and "browser_action_launch" are tool calls; say "error", ask "api_req_failed" and
//   ask "mistake_limit_reached" are errors. Partial (streaming) messages are skipped.
// - the model: ui_messages modelInfo.modelId (newer Cline), else task_metadata.json model_usage[{ ts, model_id }], else
//   the <model> tag in the head of api_conversation_history.json (Roo, Kilo).
// - state/taskHistory.json (Cline) or tasks/<id>/history_item.json: the task's folder (cwdOnTaskInitialization,
//   workspace) and parentTaskId: a subtask's "task" text was written by the parent agent, so it is not a prompt.
// - Cline CLI sessions: data/sessions/<id>/<id>.messages.json { sessionId, messages[{ id, role, ts, content[],
//   modelInfo { id }, metrics { inputTokens (includes cache), outputTokens, cacheReadTokens, cacheWriteTokens, cost } }] }
//   with the manifest <id>.json { model, cwd, workspace_root }; user text is cleaned of <environment_details> and
//   read from <task> / <feedback> when wrapped.
// Invariants: ids are <task>:<ts>:<kind>, so a task read twice counts once; tasks untouched since the year began are
// skipped.

import { basename, dirname, join } from "node:path";
import { estimateTokens, home, isDir, ls, projectName, readJson, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { n0, readHead, textOf, VSCODE_PRODUCTS, vscodeUserDirs } from "../share.mjs";

/** Task files of one extension folder: tasks/<id>/ui_messages.json. */
function taskFiles(tasksDir) {
  const out = [];
  for (const id of ls(tasksDir)) {
    const p = join(tasksDir, id, "ui_messages.json");
    const s = statSafe(p);
    if (s?.isFile()) out.push({ path: p, size: s.size, mtime: s.mtimeMs, task: id, dir: join(tasksDir, id) });
  }
  return out;
}

/** Cline CLI session files: sessions/<id>/<id>.messages.json. */
function sessionFiles(sessionsDir) {
  const out = [];
  for (const id of ls(sessionsDir)) {
    const p = join(sessionsDir, id, `${id}.messages.json`);
    const s = statSafe(p);
    if (s?.isFile()) out.push({ path: p, size: s.size, mtime: s.mtimeMs, task: id, dir: join(sessionsDir, id), cli: true });
  }
  return out;
}

/**
 * A collector for one extension of the Cline family: { provider, discover, read }. `cli`: also read the Cline CLI's
 * data folder.
 */
export function makeCline({ provider, extId, label, cli = false }) {
  async function discover() {
    const out = [];
    for (const { product, dir } of vscodeUserDirs(VSCODE_PRODUCTS)) {
      const ext = join(dir, "globalStorage", extId);
      if (!isDir(ext)) continue;
      const files = taskFiles(join(ext, "tasks"));
      if (files.length) out.push({ provider, label: `${label} (${product})`, path: ext, files, bytes: sumBytes(files), history: join(ext, "state", "taskHistory.json") });
    }
    if (cli) {
      const roots = new Set([process.env.CLINE_DATA_DIR, process.env.CLINE_DIR && join(process.env.CLINE_DIR, "data"), join(home(), ".cline", "data")].filter(Boolean));
      for (const root of roots) {
        if (!isDir(root)) continue;
        const files = [...taskFiles(join(root, "tasks")), ...sessionFiles(join(root, "sessions"))];
        if (files.length) out.push({ provider, label: `${label} CLI`, path: root, files, bytes: sumBytes(files), history: join(root, "state", "taskHistory.json") });
      }
    }
    return out;
  }

  async function read(source, acc, ctx = {}) {
    const hist = new Map();
    const h = source.history ? await readJson(source.history, 128 << 20) : null;
    if (Array.isArray(h)) for (const it of h) if (it?.id) hist.set(it.id, it);
    for (const f of [...source.files].sort((a, b) => a.mtime - b.mtime)) {
      if (ctx.signal?.aborted) return;
      if (f.mtime < (ctx.since ?? 0)) continue;
      if (f.cli) await readCliSession(provider, f, acc);
      else await readTask(provider, f, acc, hist.get(f.task));
      ctx.onBytes?.(f.size);
      ctx.onFile?.(f);
    }
  }

  return { provider, discover, read };
}

function json(text) {
  if (typeof text !== "string" || !text.startsWith("{")) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const TOOL_KINDS = new Set(["tool", "command", "use_mcp_server", "browser_action_launch"]);

async function readTask(provider, f, acc, histItem) {
  const msgs = await readJson(f.path, 512 << 20);
  if (!Array.isArray(msgs)) return;
  const task = f.task;
  const own = histItem ?? (await readJson(join(f.dir, "history_item.json"), 4 << 20)) ?? null;
  const parent = own?.parentTaskId ?? (own?.rootTaskId && own.rootTaskId !== task ? own.rootTaskId : null);
  const project = projectName(own?.cwdOnTaskInitialization ?? own?.workspace ?? null);
  const meta = await readJson(join(f.dir, "task_metadata.json"), 64 << 20);
  const usage = (Array.isArray(meta?.model_usage) ? meta.model_usage : []).filter((m) => m?.model_id).map((m) => ({ ts: toMs(m.ts), model: m.model_id })).sort((a, b) => a.ts - b.ts);
  let histModel;
  const fromHistory = () => {
    if (histModel !== undefined) return histModel;
    const head = readHead(join(f.dir, "api_conversation_history.json"), 1 << 20);
    const m = head.match(/<model>([^<\\]{1,120})<\/model>/);
    histModel = m ? m[1].trim() : null;
    return histModel;
  };
  const modelAt = (ts) => {
    let m = null;
    for (const u of usage) if (!(u.ts > ts)) m = u.model;
    return m ?? usage[0]?.model ?? null;
  };
  let current = own?.modelId ?? null;
  for (const m of msgs) {
    if (!m || typeof m !== "object" || m.partial) continue;
    const ts = toMs(m.ts);
    const kind = m.type === "say" ? m.say : m.type === "ask" ? m.ask : null;
    if (!kind) continue;
    if (m.modelInfo?.modelId) current = m.modelInfo.modelId;
    const id = `${task}:${m.ts}:${kind}`;
    const base = { provider, session: task, ts };
    if (m.type === "say" && (kind === "task" || kind === "user_feedback")) {
      if (kind === "task" && parent) continue; // a subtask's opening text is the parent agent's
      if (typeof m.text === "string" && m.text) acc.prompt({ ...base, text: m.text, project, id });
      continue;
    }
    if (m.type === "say" && kind === "api_req_started") {
      const j = json(m.text);
      if (!j) continue;
      if (j.cancelReason) acc.error({ ...base, kind: /user/i.test(j.cancelReason) ? "interrupt" : "api" });
      if (!["tokensIn", "tokensOut", "cacheReads", "cacheWrites", "cost"].some((k) => typeof j[k] === "number")) continue;
      const model = m.modelInfo?.modelId ?? (usage.length ? modelAt(ts) : null) ?? current ?? fromHistory();
      acc.reply({ ...base, model, input: n0(j.tokensIn), output: n0(j.tokensOut), cacheRead: n0(j.cacheReads), cacheWrite: n0(j.cacheWrites), cost: typeof j.cost === "number" ? j.cost : null, id, project });
      continue;
    }
    if (TOOL_KINDS.has(kind)) {
      const j = json(m.text);
      let name = kind === "command" ? "execute_command" : kind === "browser_action_launch" ? "browser_action" : null;
      if (kind === "tool") name = j?.tool ?? "tool";
      if (kind === "use_mcp_server") name = j?.serverName && j?.toolName ? `mcp__${j.serverName}__${j.toolName}` : "use_mcp_server";
      if (acc.once(`${provider}:tool:${id}`)) acc.tool({ ...base, name });
      continue;
    }
    if (kind === "error" || kind === "api_req_failed") {
      acc.error({ ...base, kind: /rate.?limit|429|quota|too many requests/i.test(String(m.text ?? "").slice(0, 400)) ? "rateLimit" : "api" });
      continue;
    }
    if (kind === "mistake_limit_reached" || kind === "diff_error") acc.error({ ...base, kind: "tool" });
  }
}

/** The person's words in a Cline CLI user message (the API form wraps them and adds the environment). */
function userText(t) {
  if (typeof t !== "string") return "";
  const s = t.replace(/<environment_details>[\s\S]*?(?:<\/environment_details>|$)/g, "");
  const m = s.match(/<(task|feedback|user_message|answer)>\s*([\s\S]*?)\s*<\/\1>/);
  if (m) return m[2];
  if (/^\s*\[(?:TASK RESUMPTION|ERROR|[\w-]+ for )/i.test(s)) return "";
  return s.trim();
}

async function readCliSession(provider, f, acc) {
  const doc = await readJson(f.path, 512 << 20);
  const msgs = Array.isArray(doc?.messages) ? doc.messages : Array.isArray(doc) ? doc : null;
  if (!msgs) return;
  const manifest = await readJson(join(dirname(f.path), `${basename(f.path).replace(/\.messages\.json$/, "")}.json`), 4 << 20);
  const session = doc.sessionId ?? manifest?.session_id ?? f.task;
  const project = projectName(manifest?.workspace_root ?? manifest?.cwd ?? null);
  msgs.forEach((m, i) => {
    if (!m || typeof m !== "object") return;
    let ts = toMs(m.ts ?? m.timestamp);
    if (!Number.isFinite(ts)) ts = f.mtime;
    const id = `${session}:${m.id ?? i}`;
    const blocks = Array.isArray(m.content) ? m.content : null;
    if (m.role === "user") {
      const text = blocks ? blocks.filter((b) => b && (b.type === "text" || typeof b === "string")).map((b) => userText(typeof b === "string" ? b : b.text)).filter(Boolean).join("\n") : userText(textOf(m.content));
      if (text) acc.prompt({ provider, session, ts, text, project, id });
      return;
    }
    if (m.role !== "assistant") return;
    const tools = blocks ? blocks.filter((b) => b?.type === "tool_use" && b.name).map((b) => b.name) : [];
    const model = m.modelInfo?.id ?? manifest?.model ?? null;
    const x = m.metrics;
    if (x && typeof x === "object") {
      const cacheRead = n0(x.cacheReadTokens);
      const cacheWrite = n0(x.cacheWriteTokens);
      acc.reply({ provider, session, ts, model, input: Math.max(0, n0(x.inputTokens) - cacheRead - cacheWrite), output: n0(x.outputTokens), cacheRead, cacheWrite, cost: typeof x.cost === "number" ? x.cost : null, id, project, tools: tools.length ? tools : null });
    } else {
      const text = textOf(m.content);
      acc.reply({ provider, session, ts, model, output: estimateTokens(text), estimated: !!text, id, project, tools: tools.length ? tools : null });
    }
  });
}

export const cline = makeCline({ provider: "cline", extId: "saoudrizwan.claude-dev", label: "Cline tasks", cli: true });
export const rooCode = makeCline({ provider: "roo-code", extId: "rooveterinaryinc.roo-cline", label: "Roo Code tasks" });
export const kiloCode = makeCline({ provider: "kilo-code", extId: "kilocode.kilo-code", label: "Kilo Code tasks" });
