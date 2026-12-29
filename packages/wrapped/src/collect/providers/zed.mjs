// Zed's agent threads: threads/threads.db under Zed's data folder (macOS ~/Library/Application Support/Zed, Linux
// $XDG_DATA_HOME/zed and the Flatpak folder, Windows %LOCALAPPDATA%\Zed). SQLite table threads (id, summary,
// updated_at, data_type, data[, created_at, folder_paths]); data is the thread as JSON, zstd-compressed when
// data_type is "zstd" (read with node:zlib zstdDecompressSync, Node 22.15+; skipped and noted otherwise). Two thread
// shapes are read:
// - older (version 0.1/0.2): messages[{ role, segments[{ type: "text" | "thinking", text }], tool_uses[{ name }],
//   is_hidden }].
// - newer (agent2, 0.3): messages[{ User: { content[{ Text } | { Mention } | ...] } } | { Agent: { content[{ Text } |
//   { Thinking: { text } } | { ToolUse: { name } }] } } | "Resume"].
// Both carry model { provider, model }, cumulative_token_usage and request_token_usage (an array, or a map by user
// message id) of { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens }.
// Messages have no times: each is dated just before the thread's last update, in order, and the note says so. Each
// agent message is a reply; the thread's recorded token totals (cumulative, else the sum of per-request usage) go on
// its last reply. Without any recorded usage, output tokens are estimated from text length.
// Invariants: opened read-only; threads last updated before the year began are skipped; ids are <thread>:<index>.

import { join } from "node:path";
import * as zlib from "node:zlib";
import { appDataDirs, dataDirs, estimateTokens, home, isFile, openSqlite, projectName, statSafe, toMs } from "../fsutil.mjs";
import { emitWithTotals, n0 } from "../share.mjs";

export const provider = "zed";

function dbPaths() {
  const out = new Set();
  for (const d of dataDirs()) {
    out.add(join(d, "zed", "threads", "threads.db"));
    out.add(join(d, "Zed", "threads", "threads.db"));
  }
  for (const d of appDataDirs()) out.add(join(d, "Zed", "threads", "threads.db"));
  out.add(join(home(), ".var", "app", "dev.zed.Zed", "data", "zed", "threads", "threads.db"));
  return [...out].filter(isFile);
}

export async function discover() {
  return dbPaths().map((p) => {
    const s = statSafe(p);
    return { provider, label: "Zed agent threads", path: p, db: p, files: [{ path: p, size: s.size, mtime: s.mtimeMs }], bytes: s.size };
  });
}

function decode(row) {
  const type = String(row.data_type ?? "json").trim().toLowerCase();
  const raw = row.data;
  if (raw === null || raw === undefined) return null;
  const buf = typeof raw === "string" ? Buffer.from(raw) : Buffer.from(raw.buffer ?? raw, raw.byteOffset ?? 0, raw.byteLength ?? raw.length);
  if (type === "zstd") {
    if (typeof zlib.zstdDecompressSync !== "function") return undefined;
    try {
      return zlib.zstdDecompressSync(buf).toString("utf8");
    } catch {
      return null;
    }
  }
  return buf.toString("utf8");
}

/** A message as { role, text, thinking, tools, hidden }, or null. */
function normalize(m) {
  if (!m || typeof m !== "object") return null;
  if (m.User) {
    const c = Array.isArray(m.User.content) ? m.User.content : [];
    return { role: "user", text: c.map((p) => (typeof p === "string" ? p : typeof p?.Text === "string" ? p.Text : "")).join(""), id: m.User.id, tools: [] };
  }
  if (m.Agent) {
    const c = Array.isArray(m.Agent.content) ? m.Agent.content : [];
    const text = c.map((p) => (typeof p?.Text === "string" ? p.Text : "")).join("");
    const thinking = c.map((p) => (typeof p?.Thinking?.text === "string" ? p.Thinking.text : "")).join("");
    return { role: "assistant", text, thinking, tools: c.map((p) => p?.ToolUse?.name).filter(Boolean) };
  }
  if (m.role === "user" || m.role === "assistant") {
    const segs = Array.isArray(m.segments) ? m.segments : [];
    const text = segs.filter((s) => s?.type === "text" || typeof s?.Text === "string").map((s) => s.text ?? s.Text ?? "").join("");
    const thinking = segs.filter((s) => s?.type === "thinking").map((s) => s.text ?? "").join("");
    const fallback = typeof m.content === "string" ? m.content : "";
    return { role: m.role, text: text || fallback, thinking, tools: (Array.isArray(m.tool_uses) ? m.tool_uses : []).map((t) => t?.name).filter(Boolean), hidden: !!m.is_hidden, id: m.id };
  }
  return null;
}

function usage(u) {
  if (!u || typeof u !== "object") return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  return { input: n0(u.input_tokens), output: n0(u.output_tokens), cacheRead: n0(u.cache_read_input_tokens), cacheWrite: n0(u.cache_creation_input_tokens) };
}

const sum = (list) => list.reduce((a, t) => ({ input: a.input + t.input, output: a.output + t.output, cacheRead: a.cacheRead + t.cacheRead, cacheWrite: a.cacheWrite + t.cacheWrite }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const total = (t) => t.input + t.output + t.cacheRead + t.cacheWrite;

export async function read(source, acc, ctx = {}) {
  const db = await openSqlite(source.db);
  if (!db) {
    acc.note(provider, "history", "Zed's thread database could not be opened (needs Node 22.5+ or the sqlite3 program).");
    return;
  }
  let noZstd = 0;
  let estimated = false;
  let threads = 0;
  try {
    const cols = new Set(db.all("PRAGMA table_info(threads)").map((r) => r.name));
    if (!cols.has("data")) return;
    const sql = `select id, updated_at, data_type, data${cols.has("folder_paths") ? ", folder_paths" : ""} from threads`;
    for (const row of db.iterate(sql)) {
      if (ctx.signal?.aborted) return;
      const updated = toMs(row.updated_at);
      if (!Number.isFinite(updated) || updated < (ctx.since ?? 0)) continue;
      const text = decode(row);
      if (text === undefined) {
        noZstd++;
        continue;
      }
      let t;
      try {
        t = JSON.parse(text);
      } catch {
        continue;
      }
      if (!t || typeof t !== "object" || t.imported === true) continue;
      threads++;
      if (thread(t, row, updated, acc)) estimated = true;
    }
  } finally {
    db.close();
  }
  ctx.onBytes?.(source.bytes);
  if (threads) acc.note(provider, "times", "Zed keeps one time per thread (its last update): a thread's messages are dated then.");
  if (noZstd) acc.note(provider, "compressed threads", `${noZstd} Zed threads are zstd-compressed and this Node cannot decompress them: Node 22.15 or later includes them.`);
  if (estimated) acc.note(provider, "tokens (some threads)", "Some Zed threads keep no token counts: their output tokens are estimated from text length.");
}

function thread(t, row, updated, acc) {
  const session = String(row.id);
  const folder = typeof row.folder_paths === "string" ? row.folder_paths.split("\n").find(Boolean) : null;
  const project = projectName(folder ?? t.initial_project_snapshot?.worktree_snapshots?.[0]?.worktree_path ?? null);
  const model = t.model?.model ?? null;
  const msgs = (Array.isArray(t.messages) ? t.messages : []).map(normalize).filter(Boolean);
  const n = msgs.length;
  const replies = [];
  const texts = [];
  msgs.forEach((m, i) => {
    const ts = updated - (n - i) * 1000;
    const id = `${session}:${i}`;
    if (m.role === "user") {
      if (!m.hidden && m.text) acc.prompt({ provider, session, ts, text: m.text, project, id });
      return;
    }
    m.tools.forEach((name, k) => acc.once(`${provider}:tool:${id}:${k}`) && acc.tool({ provider, session, ts, name }));
    replies.push({ ts, model, id });
    texts.push(m);
  });
  const reqU = t.request_token_usage;
  const perRequest = (Array.isArray(reqU) ? reqU : reqU && typeof reqU === "object" ? Object.values(reqU) : []).map(usage).filter((u) => total(u) > 0);
  const cumulative = usage(t.cumulative_token_usage);
  const totals = total(cumulative) > 0 ? cumulative : sum(perRequest);
  const base = { provider, session, project };
  if (total(totals) > 0) {
    emitWithTotals(acc, base, replies, totals, { ts: updated, model, id: `${session}:usage` });
    return false;
  }
  let est = false;
  replies.forEach((r, i) => {
    const m = texts[i];
    est = est || !!(m.text || m.thinking);
    acc.reply({ ...base, ...r, output: estimateTokens(m.text), reasoning: estimateTokens(m.thinking), estimated: !!(m.text || m.thinking) });
  });
  return est;
}
