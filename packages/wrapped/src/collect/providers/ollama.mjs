// Ollama, the local model runner. Two records exist:
// - the desktop app's chats: <app data>/Ollama/db.sqlite, tables chats and messages (role, content, model_name,
//   created_at). No token counts are kept, so tokens are estimated from message length (marked estimated).
// - the server log (~/.ollama/logs/server*.log): one "[GIN] yyyy/mm/dd - hh:mm:ss | ... | POST "/api/chat"" line per
//   request, from any app that used the local server (editors, scripts). Counted as replies without tokens.
// `ollama run`'s prompt history (~/.ollama/history) has no times, so it is not used.

import { join } from "node:path";
import { appDataDirs, estimateTokens, home, isDir, isFile, openSqlite, statSafe, walk, forEachLine } from "../fsutil.mjs";

export const provider = "ollama";

export async function discover() {
  const out = [];
  for (const d of appDataDirs()) {
    const db = join(d, "Ollama", "db.sqlite");
    if (isFile(db)) {
      const st = statSafe(db);
      out.push({ provider, label: "Ollama app chats", path: join(d, "Ollama"), db, files: [{ path: db, size: st.size, mtime: st.mtimeMs }], bytes: st.size });
    }
  }
  const logs = join(home(), ".ollama", "logs");
  if (isDir(logs)) {
    const files = walk(logs, { match: (n) => /^server.*\.log$/.test(n), maxDepth: 1, skip: new Set() });
    if (files.length) out.push({ provider, label: "Ollama server log", path: logs, files, bytes: files.reduce((s, f) => s + f.size, 0), log: true });
  }
  return out;
}

const GIN = /^\[GIN\] (\d{4})\/(\d{2})\/(\d{2}) - (\d{2}):(\d{2}):(\d{2}) \|\s*(\d{3}) \|[^|]*\|[^|]*\|\s*POST\s+"\/(?:api\/(?:chat|generate)|v1\/chat\/completions|v1\/completions|v1\/responses|v1\/messages)"/;

export async function read(source, acc, ctx = {}) {
  if (source.log) {
    for (const f of source.files) {
      if (f.mtime < (ctx.since ?? 0)) continue;
      await forEachLine(f.path, (buf, s, e) => {
        if (buf[s] !== 0x5b) return;
        const m = GIN.exec(buf.toString("utf8", s, Math.min(e, s + 300)));
        if (!m) return;
        const ts = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        if (m[7] !== "200") return void acc.error({ provider, session: "server", ts, kind: "api" });
        acc.reply({ provider, session: `server-${m[1]}${m[2]}${m[3]}`, ts, model: null, id: `log:${f.path}:${s}:${ts}` });
      }, { onBytes: ctx.onBytes });
    }
    acc.note(provider, "tokens (server)", "Ollama's server log records requests, not tokens: requests from other apps are counted without tokens.");
    return;
  }
  const db = await openSqlite(source.db);
  if (!db) return;
  try {
    for (const m of db.iterate("select id, chat_id, role, content, model_name, created_at from messages order by created_at")) {
      const ts = Date.parse(String(m.created_at).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(m.created_at) ? "" : "Z"));
      if (m.role === "user") acc.prompt({ provider, session: m.chat_id, ts, text: m.content ?? "", id: `m${m.id}` });
      else if (m.role === "assistant") acc.reply({ provider, session: m.chat_id, ts, model: m.model_name ?? null, output: estimateTokens(m.content), estimated: true, id: `m${m.id}` });
    }
    acc.note(provider, "tokens", "Ollama keeps no token counts: estimated from message length (about 4 characters a token).");
    ctx.onBytes?.(source.bytes);
  } finally {
    db.close();
  }
}
