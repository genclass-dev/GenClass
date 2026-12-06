// OpenCode (sst/opencode): ~/.local/share/opencode/opencode.db (SQLite) in current versions, or the older JSON tree
// storage/session, storage/message/<session>/<msg>.json, storage/part/<msg>/<part>.json. Assistant messages record
// modelID, providerID, tokens { input, output, reasoning, cache { read, write } } and cost; user text is in parts of
// type "text" (synthetic parts are OpenCode's own); tool calls are parts of type "tool". Sessions with a parent are
// subagents: their user messages are the agent's, not the person's.

import { join } from "node:path";
import { dataDirs, isDir, isFile, openSqlite, projectName, readJson, statSafe, sumBytes, walk } from "../fsutil.mjs";

export const provider = "opencode";

function roots() {
  return [...new Set(dataDirs().map((d) => join(d, "opencode")))].filter(isDir);
}

export async function discover() {
  const out = [];
  for (const root of roots()) {
    const db = join(root, "opencode.db");
    if (isFile(db)) {
      const st = statSafe(db);
      out.push({ provider, label: "OpenCode database", path: root, db, files: [{ path: db, size: st.size, mtime: st.mtimeMs }], bytes: st.size });
      continue;
    }
    const msgDir = join(root, "storage", "message");
    if (isDir(msgDir)) {
      const files = walk(msgDir, { match: (n) => n.endsWith(".json"), maxDepth: 3, skip: new Set() });
      if (files.length) out.push({ provider, label: "OpenCode sessions", path: root, files, bytes: sumBytes(files), legacy: true });
    }
  }
  return out;
}

export async function read(source, acc, ctx = {}) {
  if (source.legacy) return readLegacy(source, acc, ctx);
  const db = await openSqlite(source.db);
  if (!db) {
    acc.note(provider, "history", "OpenCode's database could not be opened (needs Node 22.5+ or the sqlite3 program).");
    return;
  }
  try {
    const since = ctx.since ?? 0;
    const sessions = new Map();
    for (const s of db.all("select id, parent_id, directory from session")) sessions.set(s.id, s);
    const users = new Map();
    for (const m of db.iterate("select id, session_id, time_created, data from message where time_created >= ? order by time_created", since)) {
      let d;
      try {
        d = JSON.parse(m.data);
      } catch {
        continue;
      }
      const s = sessions.get(m.session_id);
      const project = projectName(s?.directory ?? d.path?.cwd);
      const ts = d.time?.created ?? m.time_created;
      if (d.role === "assistant") {
        const t = d.tokens ?? {};
        acc.reply({ provider, session: m.session_id, ts, model: d.modelID ?? null, input: t.input, output: t.output, reasoning: t.reasoning, cacheRead: t.cache?.read, cacheWrite: t.cache?.write, cost: typeof d.cost === "number" ? d.cost : null, id: m.id, project });
        if (d.error) acc.error({ provider, session: m.session_id, ts, kind: /abort/i.test(d.error.name ?? "") ? "interrupt" : "api" });
      } else if (d.role === "user" && !s?.parent_id) users.set(m.id, { session: m.session_id, ts, project, text: [] });
    }
    for (const p of db.iterate("select message_id, data from part where time_created >= ?", since)) {
      const u = users.get(p.message_id);
      let d;
      try {
        d = JSON.parse(p.data);
      } catch {
        continue;
      }
      if (u && d.type === "text" && !d.synthetic && typeof d.text === "string") u.text.push(d.text);
      else if (d.type === "tool" && d.tool) acc.tool({ provider, session: d.sessionID ?? "?", ts: d.state?.time?.start ?? Date.now(), name: d.tool });
    }
    for (const [id, u] of users) if (u.text.length) acc.prompt({ provider, session: u.session, ts: u.ts, text: u.text.join("\n"), project: u.project, id });
    ctx.onBytes?.(source.bytes);
  } finally {
    db.close();
  }
}

async function readLegacy(source, acc, ctx) {
  const partRoot = join(source.path, "storage", "part");
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const d = await readJson(f.path, 4 << 20);
    ctx.onBytes?.(f.size);
    if (!d) continue;
    const ts = d.time?.created;
    const session = d.sessionID ?? "?";
    if (d.role === "assistant") {
      const t = d.tokens ?? {};
      acc.reply({ provider, session, ts, model: d.modelID ?? null, input: t.input, output: t.output, reasoning: t.reasoning, cacheRead: t.cache?.read, cacheWrite: t.cache?.write, cost: typeof d.cost === "number" ? d.cost : null, id: d.id, project: projectName(d.path?.cwd) });
    } else if (d.role === "user") {
      const parts = walk(join(partRoot, d.id), { match: (n) => n.endsWith(".json"), maxDepth: 1, skip: new Set() });
      const text = [];
      for (const pf of parts) {
        const p = await readJson(pf.path, 4 << 20);
        if (p?.type === "text" && !p.synthetic && typeof p.text === "string") text.push(p.text);
      }
      if (text.length) acc.prompt({ provider, session, ts, text: text.join("\n"), id: d.id });
    }
  }
}
