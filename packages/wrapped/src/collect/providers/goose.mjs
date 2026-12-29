// Goose (Block): sessions under ~/.local/share/goose/sessions on Linux and macOS (also $GOOSE_PATH_ROOT/data/sessions,
// ~/Library/Application Support/goose/sessions, %APPDATA%\Block\goose\data\sessions). Two formats:
// - <id>.jsonl (older): the first line is the session's metadata { working_dir, description, total_tokens,
//   input_tokens, output_tokens, accumulated_total_tokens, accumulated_input_tokens, accumulated_output_tokens };
//   every later line a message { role, created (seconds), content[{ type: "text", text } | { type: "toolRequest",
//   toolCall { value { name } } } | { type: "toolResponse" }], metadata { userVisible } }.
// - sessions.db (SQLite, newer): table sessions (id, working_dir, created_at, model_config_json { model_name },
//   session_type, the same token columns) and table messages (session_id, role, content_json, created_timestamp).
// User messages with text (and not hidden from the person) are prompts, except in sub-agent sessions; tool requests
// are tool calls ("developer__shell" counts as "shell"); each assistant message is a reply. Goose records tokens per
// session, not per answer: the session's accumulated input and output go on its last reply. The older files keep no
// model name.
// Invariants: read-only; files untouched since the year began are skipped.

import { basename, join } from "node:path";
import { appDataDirs, dataDirs, forEachLine, home, isDir, ls, openSqlite, parseLine, projectName, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { emitWithTotals, n0, sqlTime } from "../share.mjs";

export const provider = "goose";

function roots() {
  const out = new Set();
  if (process.env.GOOSE_PATH_ROOT) out.add(join(process.env.GOOSE_PATH_ROOT, "data", "sessions"));
  for (const d of dataDirs()) out.add(join(d, "goose", "sessions"));
  out.add(join(home(), ".local", "share", "goose", "sessions"));
  out.add(join(home(), ".local", "share", "Block", "goose", "sessions"));
  for (const d of appDataDirs()) {
    out.add(join(d, "Block", "goose", "data", "sessions"));
    out.add(join(d, "goose", "sessions"));
  }
  return [...out].filter(isDir);
}

export async function discover() {
  const out = [];
  for (const root of roots()) {
    const files = [];
    for (const n of ls(root)) {
      if (!n.endsWith(".jsonl") && n !== "sessions.db") continue;
      const p = join(root, n);
      const s = statSafe(p);
      if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs, db: n === "sessions.db" });
    }
    if (files.length) out.push({ provider, label: "Goose sessions", path: root, files, bytes: sumBytes(files) });
  }
  return out;
}

const toolOf = (name) => (typeof name === "string" && name.includes("__") ? name.split("__").pop() : name);

function totalsOf(m) {
  if (!m) return null;
  const input = n0(m.accumulated_input_tokens ?? m.input_tokens);
  const output = n0(m.accumulated_output_tokens ?? m.output_tokens);
  return input + output > 0 ? { input, output } : null;
}

/** One message into the accumulator; returns a reply record for assistant messages. */
function message(m, ctx, acc) {
  const { session, project, sub } = ctx;
  const ts = toMs(m.created ?? m.created_timestamp);
  const content = Array.isArray(m.content) ? m.content : [];
  const id = `${session}:${m.id ?? ctx.n}`;
  ctx.n++;
  if (m.role === "user") {
    if (sub || m.metadata?.userVisible === false) return null;
    const text = content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
    if (text) acc.prompt({ provider, session, ts, text, project, id });
    return null;
  }
  if (m.role !== "assistant") return null;
  content.forEach((c, k) => {
    if (c?.type !== "toolRequest") return;
    const name = c.toolCall?.value?.name ?? c.toolCall?.name;
    if (name && acc.once(`${provider}:tool:${id}:${c.id ?? k}`)) acc.tool({ provider, session, ts, name: toolOf(name) });
  });
  return { ts, id };
}

export async function read(source, acc, ctx = {}) {
  let jsonl = 0;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    if (f.db) await readDb(f, acc, ctx);
    else {
      jsonl++;
      await readJsonl(f, acc, ctx);
    }
    ctx.onFile?.(f);
  }
  if (jsonl) acc.note(provider, "models (older sessions)", "Goose's older session files keep no model name, and Goose records tokens per session: each session's tokens are counted on its last answer.");
}

async function readJsonl(f, acc, ctx) {
  const st = { session: basename(f.path, ".jsonl"), project: null, sub: false, n: 0, meta: null };
  const replies = [];
  let first = true;
  await forEachLine(f.path, (buf, s, e) => {
    const o = parseLine(buf, s, e);
    if (!o || typeof o !== "object") return;
    if (first && !o.role) {
      first = false;
      st.meta = o;
      st.project = projectName(o.working_dir);
      return;
    }
    first = false;
    const r = message(o, st, acc);
    if (r) replies.push(r);
  }, { onBytes: ctx.onBytes });
  emitWithTotals(acc, { provider, session: st.session, project: st.project, model: null }, replies, totalsOf(st.meta), { ts: f.mtime, id: `${st.session}:totals` });
}

async function readDb(f, acc, ctx) {
  const db = await openSqlite(f.path);
  if (!db) {
    acc.note(provider, "history", "Goose's session database could not be opened (needs Node 22.5+ or the sqlite3 program).");
    return;
  }
  try {
    const sCols = new Set(db.all("PRAGMA table_info(sessions)").map((r) => r.name));
    const mCols = new Set(db.all("PRAGMA table_info(messages)").map((r) => r.name));
    if (!mCols.has("session_id") || !mCols.has("role")) return;
    const sessions = new Map();
    if (sCols.has("id")) {
      for (const s of db.iterate("select * from sessions")) {
        let model = null;
        try {
          model = JSON.parse(s.model_config_json ?? "null")?.model_name ?? null;
        } catch {
          model = null;
        }
        sessions.set(s.id, { project: projectName(s.working_dir), model, totals: totalsOf(s), created: sqlTime(s.created_at), sub: /sub.?agent|hidden/i.test(String(s.session_type ?? "")) });
      }
    }
    const contentCol = mCols.has("content_json") ? "content_json" : mCols.has("content") ? "content" : null;
    const timeCol = mCols.has("created_timestamp") ? "created_timestamp" : mCols.has("created_at") ? "created_at" : mCols.has("timestamp") ? "timestamp" : null;
    if (!contentCol) return;
    const metaCol = mCols.has("metadata_json") ? ", metadata_json" : "";
    const order = mCols.has("id") ? " order by id" : "";
    const replies = new Map();
    const state = new Map();
    for (const r of db.iterate(`select session_id, role, ${contentCol} as content${timeCol ? `, ${timeCol} as ts` : ""}${metaCol}${mCols.has("message_id") ? ", message_id" : mCols.has("id") ? ", id as message_id" : ""} from messages${order}`)) {
      if (ctx.signal?.aborted) return;
      const s = sessions.get(r.session_id) ?? {};
      let st = state.get(r.session_id);
      if (!st) {
        st = { session: r.session_id, project: s.project ?? null, sub: !!s.sub, n: 0 };
        state.set(r.session_id, st);
      }
      let content;
      let metadata = null;
      try {
        content = JSON.parse(r.content ?? "[]");
        if (r.metadata_json) metadata = JSON.parse(r.metadata_json);
      } catch {
        continue;
      }
      const ts = timeCol === "created_timestamp" ? toMs(r.ts) : sqlTime(r.ts);
      const rep = message({ role: r.role, created: ts, content, id: r.message_id, metadata }, st, acc);
      if (rep) {
        if (!replies.has(r.session_id)) replies.set(r.session_id, []);
        replies.get(r.session_id).push(rep);
      }
    }
    for (const [id, s] of sessions) {
      const list = replies.get(id) ?? [];
      emitWithTotals(acc, { provider, session: id, project: s.project, model: s.model }, list, s.totals, { ts: s.created, id: `${id}:totals` });
    }
  } finally {
    db.close();
  }
  ctx.onBytes?.(f.size);
}
