// Cursor (the editor) and its CLI agent (cursor-agent). What is read:
// - <appData>/Cursor/User/globalStorage/state.vscdb (SQLite, read-only), table cursorDiskKV:
//   composerData:<composerId> { composerId, createdAt, lastUpdatedAt, modelConfig.modelName, conversation[] (older
//   versions keep the bubbles inline), fullConversationHeadersOnly[] (newer: bubbles stored apart) } and
//   bubbleId:<composerId>:<bubbleId> { type (1 = the person, 2 = the assistant), text, thinking.text,
//   tokenCount { inputTokens, outputTokens }, createdAt, timingInfo.clientStartTime, modelInfo.modelName,
//   toolFormerData.name }. An assistant bubble with toolFormerData is a tool call; one with text is a reply.
// - <appData>/Cursor/User/workspaceStorage/<hash>/state.vscdb, table ItemTable: composer.composerData (which composers
//   belong to which workspace, named by workspace.json) and workbench.panel.aichat.view.aichat.chatdata (the old chat
//   panel: tabs[] { tabId, lastSendTime, bubbles[] { type "user" | "ai", text, modelType } }, one time per tab).
// - ~/.cursor/chats/<workspace-hash>/<chatId>/store.db (cursor-agent): table meta (hex-encoded JSON { agentId,
//   createdAt, lastUsedModel }) and table blobs, some of which are JSON messages { role, content[] }; the person's
//   words sit in <user_query> inside the first user message. No per-message times: messages are dated at the chat's
//   start, and the file's last change is a moment of use.
// Token counts are usually zero in Cursor's local data: then output tokens are estimated from the reply's length and
// marked estimated; input is not counted. Invariants: databases are opened read-only (or as a temp copy); composers
// last updated before the year began are skipped; ids dedupe a bubble seen inline and as a row.

import { basename, dirname, join } from "node:path";
import { estimateTokens, home, isDir, ls, openSqlite, statSafe, sumBytes, toMs, walk } from "../fsutil.mjs";
import { n0, textOf, vscodeUserDirs, workspaceProject } from "../share.mjs";

export const provider = "cursor";

export async function discover() {
  const out = [];
  for (const { dir } of vscodeUserDirs(["Cursor"])) {
    const files = [];
    const workspaces = [];
    const g = join(dir, "globalStorage", "state.vscdb");
    const gs = statSafe(g);
    if (gs?.isFile()) files.push({ path: g, size: gs.size, mtime: gs.mtimeMs });
    const wsRoot = join(dir, "workspaceStorage");
    for (const h of ls(wsRoot)) {
      const db = join(wsRoot, h, "state.vscdb");
      const s = statSafe(db);
      if (!s?.isFile()) continue;
      files.push({ path: db, size: s.size, mtime: s.mtimeMs });
      workspaces.push({ db, dir: join(wsRoot, h), size: s.size, mtime: s.mtimeMs });
    }
    if (gs?.isFile() || workspaces.length) out.push({ provider, label: "Cursor chats", path: dir, files, bytes: sumBytes(files), global: gs?.isFile() ? g : null, workspaces });
  }
  const chats = join(home(), ".cursor", "chats");
  if (isDir(chats)) {
    const files = walk(chats, { match: (n) => n === "store.db", maxDepth: 2, skip: new Set() });
    if (files.length) out.push({ provider, label: "Cursor CLI chats", path: chats, files, bytes: sumBytes(files), cli: true });
  }
  return out;
}

/** A row value (TEXT or BLOB) parsed as JSON, or null. */
function parseVal(v) {
  if (v === null || v === undefined) return null;
  try {
    return JSON.parse(typeof v === "string" ? v : Buffer.from(v).toString("utf8"));
  } catch {
    return null;
  }
}

/** Cursor's "default" model is its automatic choice. */
function modelOf(name) {
  if (typeof name !== "string" || !name.trim()) return null;
  return /^(?:default|auto)$/i.test(name.trim()) ? "cursor-auto" : name.trim();
}

export async function read(source, acc, ctx = {}) {
  if (source.cli) return readCli(source, acc, ctx);
  const since = ctx.since ?? 0;
  const st = { estimated: false };
  const composerProject = new Map();
  for (const w of source.workspaces ?? []) {
    if (ctx.signal?.aborted) return;
    if (w.mtime < since) continue;
    const db = await openSqlite(w.db);
    if (!db) continue;
    try {
      const project = await workspaceProject(w.dir);
      for (const r of db.all("select key, value from ItemTable where key in ('composer.composerData', 'workbench.panel.aichat.view.aichat.chatdata')")) {
        const v = parseVal(r.value);
        if (!v) continue;
        if (r.key === "composer.composerData") {
          if (project) for (const c of v.allComposers ?? []) if (c?.composerId) composerProject.set(c.composerId, project);
        } else oldChats(v, project, acc, st, `ws:${basename(w.dir)}`);
      }
    } finally {
      db.close();
    }
    ctx.onBytes?.(w.size);
    ctx.onFile?.(w);
  }
  if (source.global) {
    const db = await openSqlite(source.global);
    if (!db) {
      acc.note(provider, "history", "Cursor's chat database could not be opened (needs Node 22.5+ or the sqlite3 program).");
      return;
    }
    try {
      const tables = new Set(db.all("select name from sqlite_master where type = 'table'").map((r) => r.name));
      if (tables.has("cursorDiskKV")) {
        const composers = new Map();
        for (const r of db.iterate("select key, value from cursorDiskKV where key >= 'composerData:' and key < 'composerData;'")) {
          if (ctx.signal?.aborted) return;
          const c = parseVal(r.value);
          if (!c || typeof c !== "object") continue;
          const id = c.composerId ?? String(r.key).slice(13);
          const created = toMs(c.createdAt);
          const updated = toMs(c.lastUpdatedAt);
          const last = Number.isFinite(updated) ? updated : created;
          const meta = { created, model: modelOf(c.modelConfig?.modelName), project: composerProject.get(id) ?? null, skip: Number.isFinite(last) && last < since, n: 0 };
          composers.set(id, meta);
          if (!meta.skip && Array.isArray(c.conversation)) for (const b of c.conversation) if (b && typeof b === "object") bubble(b, id, meta, acc, st, null);
        }
        const orphan = { created: NaN, model: null, project: null, skip: false, n: 0 };
        for (const r of db.iterate("select key, value from cursorDiskKV where key >= 'bubbleId:' and key < 'bubbleId;'")) {
          if (ctx.signal?.aborted) return;
          const rest = String(r.key).slice(9);
          const i = rest.indexOf(":");
          const cid = i > 0 ? rest.slice(0, i) : rest;
          const meta = composers.get(cid) ?? orphan;
          if (meta.skip) continue;
          const b = parseVal(r.value);
          if (b && typeof b === "object") bubble(b, cid, meta, acc, st, i > 0 ? rest.slice(i + 1) : null);
        }
      }
      if (tables.has("ItemTable")) {
        for (const r of db.all("select value from ItemTable where key = 'workbench.panel.aichat.view.aichat.chatdata'")) oldChats(parseVal(r.value), null, acc, st, "global");
      }
    } finally {
      db.close();
    }
    const g = source.files.find((f) => f.path === source.global);
    ctx.onBytes?.(g?.size ?? 0);
    if (g) ctx.onFile?.(g);
  }
  if (st.estimated) acc.note(provider, "tokens", "Cursor rarely keeps token counts in its local chat history: where it did not, output tokens are estimated from reply length (about 4 characters a token) and input tokens are not counted.");
}

function bubble(b, cid, meta, acc, st, rowBubbleId) {
  const id = `${cid}:${b.bubbleId ?? rowBubbleId ?? meta.n}`;
  let ts = toMs(b.createdAt);
  if (!Number.isFinite(ts)) {
    const t = Number(b.timingInfo?.clientStartTime ?? b.timingInfo?.clientRpcSendTime);
    ts = t > 1e12 ? t : NaN;
  }
  if (!Number.isFinite(ts)) ts = meta.created + meta.n; // no time of its own: the chat's start, in order
  meta.n++;
  const type = b.type;
  if (type === 1 || type === "user") {
    const text = typeof b.text === "string" ? b.text : "";
    if (text) acc.prompt({ provider, session: cid, ts, text, project: meta.project, id });
    return;
  }
  if (type !== 2 && type !== "ai") return;
  const tool = b.toolFormerData?.name;
  if (typeof tool === "string" && tool && acc.once(`cursor-tool:${id}`)) acc.tool({ provider, session: cid, ts, name: tool });
  const text = typeof b.text === "string" ? b.text : "";
  const thinking = typeof b.thinking?.text === "string" ? b.thinking.text : "";
  const input = n0(b.tokenCount?.inputTokens);
  const output = n0(b.tokenCount?.outputTokens);
  const model = modelOf(b.modelInfo?.modelName) ?? meta.model;
  if (input + output > 0) acc.reply({ provider, session: cid, ts, model, input, output, id, project: meta.project });
  else if (text.trim() || thinking.trim()) {
    st.estimated = true;
    acc.reply({ provider, session: cid, ts, model, output: estimateTokens(text), reasoning: estimateTokens(thinking), estimated: true, id, project: meta.project });
  }
}

/** The old chat panel's tabs: one time per tab (its last send), so its bubbles are dated just before it, in order. */
function oldChats(v, project, acc, st, where) {
  for (const tab of v?.tabs ?? []) {
    const bubbles = Array.isArray(tab?.bubbles) ? tab.bubbles : [];
    const t0 = toMs(tab.lastSendTime);
    if (!Number.isFinite(t0)) continue;
    const session = `tab:${tab.tabId ?? where}`;
    bubbles.forEach((b, i) => {
      if (!b || typeof b !== "object") return;
      const ts = t0 - (bubbles.length - 1 - i) * 1000;
      const id = `${session}:${b.id ?? i}`;
      const text = typeof b.text === "string" ? b.text : typeof b.rawText === "string" ? b.rawText : "";
      if (b.type === "user") acc.prompt({ provider, session, ts, text, project, id });
      else if (b.type === "ai" && text.trim()) {
        st.estimated = true;
        acc.reply({ provider, session, ts, model: modelOf(b.modelType), output: estimateTokens(text), estimated: true, id, project });
      }
    });
  }
}

/** A meta value: JSON, possibly hex-encoded. */
function metaVal(v) {
  let s = typeof v === "string" ? v : v ? Buffer.from(v).toString("utf8") : "";
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) s = Buffer.from(s, "hex").toString("utf8");
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** What the person typed, from a cursor-agent user message (the first one also carries the environment). */
function userQuery(text) {
  const m = text.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/);
  if (m) return m[1];
  if (/^\s*<(?:user_info|project_layout|rules|additional_data|environment|system)/.test(text)) return "";
  return text;
}

async function readCli(source, acc, ctx) {
  let undated = false;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const session0 = basename(dirname(f.path));
    const db = await openSqlite(f.path);
    let meta = {};
    let found = 0;
    if (db) {
      try {
        for (const r of db.all("select key, value from meta")) {
          const v = metaVal(r.value);
          if (v && typeof v === "object" && !Array.isArray(v)) meta = { ...meta, ...v };
        }
        const session = meta.agentId ?? session0;
        const t0 = toMs(meta.createdAt);
        const ts0 = Number.isFinite(t0) ? t0 : f.mtime;
        const model = modelOf(meta.lastUsedModel ?? meta.model);
        let k = 0;
        for (const r of db.iterate("select id, data from blobs")) {
          const d = r.data;
          if (!d) continue;
          const buf = typeof d === "string" ? Buffer.from(d) : Buffer.from(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength ?? d.length);
          let i = 0;
          while (i < buf.length && (buf[i] === 32 || buf[i] === 10 || buf[i] === 13 || buf[i] === 9)) i++;
          if (buf[i] !== 0x7b) continue;
          let m;
          try {
            m = JSON.parse(buf.toString("utf8"));
          } catch {
            continue;
          }
          if (!m || typeof m !== "object") continue;
          const ts = ts0 + k++;
          const id = `cli:${session}:${r.id}`;
          if (m.role === "user") {
            const text = userQuery(textOf(m.content));
            if (text && acc.prompt({ provider, session, ts, text, project: null, id })) found++;
          } else if (m.role === "assistant") {
            const blocks = Array.isArray(m.content) ? m.content : [];
            const tools = blocks.filter((b) => b && (b.type === "tool-call" || b.type === "tool_use") && (b.toolName || b.name)).map((b) => b.toolName ?? b.name);
            const text = textOf(m.content);
            acc.reply({ provider, session, ts, model, output: estimateTokens(text), estimated: !!text, id, tools: tools.length ? tools : null });
            found++;
          }
        }
        undated = undated || found > 0;
        if (Number.isFinite(t0)) acc.activity({ provider, session, ts: t0 });
        acc.activity({ provider, session, ts: f.mtime });
      } finally {
        db.close();
      }
    } else acc.activity({ provider, session: session0, ts: f.mtime });
    ctx.onBytes?.(f.size);
    ctx.onFile?.(f);
  }
  if (undated) acc.note(provider, "times (CLI)", "cursor-agent keeps no time per message: its messages are dated when the chat began, and its tokens are estimated from text length.");
}
