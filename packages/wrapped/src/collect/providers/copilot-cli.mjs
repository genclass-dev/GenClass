// GitHub Copilot CLI (`copilot`): ~/.copilot (or $COPILOT_HOME, $XDG_CONFIG_HOME/.copilot). What is read:
// - session-state/<sessionId>/events.jsonl (and the older flat session-state/<sessionId>.jsonl): one event per line
//   { id, type, timestamp, data }. Types used: session.start (data.sessionId, data.context.cwd / gitRoot,
//   data.selectedModel), session.model_change (data.newModel), user.message (data.content: what the person typed),
//   assistant.message (data.content, data.toolRequests[].name), tool.execution_start (data.toolName),
//   session.usage_record / assistant.usage (data.usage or data: model, inputTokens (includes cacheReadTokens and
//   cacheWriteTokens), outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens), session.shutdown
//   (data.modelMetrics.<model>.usage: per-session totals, used only when a file has no usage records), abort and
//   session.error.
// - history-session-state/*.json (early versions): { sessionId, startTime, timeline[{ type: "user" | "copilot" |
//   "tool_call_requested" | "error", text, timestamp, name }], chatMessages[] }.
// - session-store.db (SQLite, newer versions): assistant_usage_events (session_id, model, copilot_usage_model,
//   input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, created_at) joined to
//   sessions (cwd), used only for sessions with no events file (it holds no prompts).
// Copilot's own "cost" field is a premium-request multiplier, not dollars, so no cost is taken. Invariants: event ids
// dedupe resumed sessions; files untouched since the year began are skipped.

import { basename, dirname, join } from "node:path";
import { estimateTokens, forEachLine, home, isDir, isFile, openSqlite, parseLine, projectName, readJson, statSafe, sumBytes, toMs, walk } from "../fsutil.mjs";
import { emitWithTotals, n0, sqlTime, textOf } from "../share.mjs";

export const provider = "copilot-cli";

function roots() {
  const out = new Set();
  if (process.env.COPILOT_HOME) out.add(process.env.COPILOT_HOME);
  if (process.env.XDG_CONFIG_HOME) out.add(join(process.env.XDG_CONFIG_HOME, ".copilot"));
  out.add(join(home(), ".copilot"));
  return [...out].filter(isDir);
}

export async function discover() {
  const out = [];
  for (const root of roots()) {
    const files = [];
    const state = join(root, "session-state");
    if (isDir(state)) files.push(...walk(state, { match: (n) => n.endsWith(".jsonl"), maxDepth: 1, skip: new Set() }));
    const hist = join(root, "history-session-state");
    if (isDir(hist)) files.push(...walk(hist, { match: (n) => n.endsWith(".json") || n.endsWith(".jsonl"), maxDepth: 1, skip: new Set() }));
    const store = join(root, "session-store.db");
    const ss = statSafe(store);
    if (ss?.isFile()) files.push({ path: store, size: ss.size, mtime: ss.mtimeMs });
    if (files.length) out.push({ provider, label: "Copilot CLI sessions", path: root, files, bytes: sumBytes(files), store: ss?.isFile() ? store : null });
  }
  return out;
}

const isAuto = (m) => !m || /^auto$/i.test(String(m).trim());

/** Tokens of a usage object (input includes cache reads and writes in Copilot's records). */
function usageTokens(u) {
  const cacheRead = n0(u.cacheReadTokens ?? u.cache_read_tokens);
  const cacheWrite = n0(u.cacheWriteTokens ?? u.cache_write_tokens);
  const inAll = n0(u.inputTokens ?? u.input_tokens);
  return { input: Math.max(0, inAll - cacheRead - cacheWrite), output: n0(u.outputTokens ?? u.output_tokens), cacheRead, cacheWrite, reasoning: n0(u.reasoningTokens ?? u.reasoning_tokens) };
}

export async function read(source, acc, ctx = {}) {
  const seen = new Set();
  let estimated = false;
  for (const f of [...source.files].sort((a, b) => a.mtime - b.mtime)) {
    if (ctx.signal?.aborted) return;
    if (f.path === source.store) continue;
    if (f.mtime < (ctx.since ?? 0)) continue;
    if (f.path.endsWith(".jsonl")) {
      if (await readEvents(f, acc, ctx, seen)) estimated = true;
    } else {
      const doc = await readJson(f.path, 256 << 20);
      ctx.onBytes?.(f.size);
      if (doc && typeof doc === "object" && readHistory(doc, f, acc, seen)) estimated = true;
    }
    ctx.onFile?.(f);
  }
  if (source.store && isFile(source.store)) await readStore(source.store, acc, seen);
  if (estimated) acc.note(provider, "tokens (some sessions)", "Some Copilot CLI sessions keep no token counts: their output tokens are estimated from the answer's length (about 4 characters a token).");
}

async function readEvents(f, acc, ctx, seen) {
  const st = { session: basename(f.path) === "events.jsonl" ? basename(dirname(f.path)) : basename(f.path).replace(/\.jsonl$/, ""), project: null, model: null, usage: 0, assistants: [], shutdown: null, tools: new Set(), n: 0 };
  await forEachLine(f.path, (buf, s, e) => {
    const o = parseLine(buf, s, e);
    if (!o || typeof o !== "object" || typeof o.type !== "string") return;
    const d = o.data && typeof o.data === "object" ? o.data : {};
    const ts = toMs(o.timestamp);
    const id = `${st.session}:${o.id ?? `${o.type}:${st.n}`}`;
    st.n++;
    switch (o.type) {
      case "session.start":
      case "session.resume":
        st.session = d.sessionId ?? st.session;
        st.project = projectName(d.context?.cwd ?? d.context?.gitRoot ?? d.cwd) ?? st.project;
        if (!isAuto(d.selectedModel)) st.model = d.selectedModel;
        return;
      case "session.model_change":
        if (!isAuto(d.newModel)) st.model = d.newModel;
        return;
      case "user.message": {
        const text = typeof d.content === "string" ? d.content : textOf(d.content);
        if (text) acc.prompt({ provider, session: st.session, ts, text, project: st.project, id });
        return;
      }
      case "assistant.message": {
        const tools = [];
        for (const t of Array.isArray(d.toolRequests) ? d.toolRequests : []) {
          if (!t?.name) continue;
          if (t.toolCallId) st.tools.add(t.toolCallId);
          tools.push(t.name);
        }
        st.assistants.push({ ts, model: st.model, id: `${st.session}:${d.messageId ?? o.id ?? st.n}`, text: typeof d.content === "string" ? d.content : textOf(d.content), tools });
        return;
      }
      case "tool.execution_start":
        if (d.toolName && !(d.toolCallId && st.tools.has(d.toolCallId))) {
          if (d.toolCallId) st.tools.add(d.toolCallId);
          if (acc.once(`${provider}:tool:${st.session}:${d.toolCallId ?? id}`)) acc.tool({ provider, session: st.session, ts, name: d.toolName });
        }
        return;
      case "session.usage_record":
      case "assistant.usage": {
        const u = d.usage && typeof d.usage === "object" ? d.usage : d;
        const m = u.model ?? u.copilot_usage_model ?? u.modelDisplayName;
        st.usage++;
        acc.reply({ provider, session: st.session, ts, model: isAuto(m) ? st.model : m, ...usageTokens(u), id, project: st.project });
        return;
      }
      case "session.shutdown":
        st.shutdown = { ts, metrics: d.modelMetrics };
        return;
      case "abort":
      case "session.abort":
        acc.error({ provider, session: st.session, ts, kind: "interrupt" });
        return;
      case "session.error": {
        const m = `${d.errorType ?? ""} ${d.message ?? ""}`.slice(0, 300);
        acc.error({ provider, session: st.session, ts, kind: /rate.?limit|429|quota/i.test(m) ? "rateLimit" : "api" });
        return;
      }
      default:
    }
  }, { onBytes: ctx.onBytes });
  seen.add(st.session);
  // tool calls named in assistant messages (once per call id; execution events of the same call were skipped)
  for (const a of st.assistants) a.tools.forEach((t, i) => acc.once(`${provider}:tool:${a.id}:${i}`) && acc.tool({ provider, session: st.session, ts: a.ts, name: t }));
  if (st.usage > 0) return false;
  const base = { provider, session: st.session, project: st.project };
  const metrics = st.shutdown?.metrics && typeof st.shutdown.metrics === "object" ? Object.entries(st.shutdown.metrics) : [];
  if (metrics.length) {
    const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    for (const [, m] of metrics) {
      const t = usageTokens(m?.usage ?? m ?? {});
      for (const k in total) total[k] += t[k];
    }
    if (st.assistants.length) emitWithTotals(acc, base, st.assistants.map((a) => ({ ts: a.ts, model: a.model, id: a.id })), total);
    else for (const [model, m] of metrics) acc.reply({ ...base, ts: st.shutdown.ts, model: isAuto(model) ? st.model : model, ...usageTokens(m?.usage ?? m ?? {}), id: `${st.session}:shutdown:${model}` });
    return false;
  }
  let est = false;
  for (const a of st.assistants) {
    est = est || !!a.text;
    acc.reply({ ...base, ts: a.ts, model: a.model, output: estimateTokens(a.text), estimated: !!a.text, id: a.id });
  }
  return est;
}

/** An early-version session file: a timeline of user / copilot / tool entries. */
function readHistory(doc, f, acc, seen) {
  const session = doc.sessionId ?? basename(f.path).replace(/\.json$/, "");
  seen.add(session);
  const t0 = toMs(doc.startTime);
  const model = isAuto(doc.selectedModel) ? null : doc.selectedModel ?? null;
  let est = false;
  if (Array.isArray(doc.timeline) && doc.timeline.length) {
    doc.timeline.forEach((e, i) => {
      if (!e || typeof e !== "object") return;
      const ts = Number.isFinite(toMs(e.timestamp)) ? toMs(e.timestamp) : t0 + i;
      const id = `${session}:${e.id ?? i}`;
      const text = typeof e.text === "string" ? e.text : "";
      if (e.type === "user" && text) acc.prompt({ provider, session, ts, text, id });
      else if (e.type === "copilot" && text) {
        est = true;
        acc.reply({ provider, session, ts, model, output: estimateTokens(text), estimated: true, id });
      } else if (e.type === "tool_call_requested") {
        if (acc.once(`${provider}:tool:${id}`)) acc.tool({ provider, session, ts, name: e.name ?? e.toolName ?? e.toolTitle ?? "tool" });
      }
      else if (e.type === "error") acc.error({ provider, session, ts, kind: /rate.?limit|429|quota/i.test(text.slice(0, 300)) ? "rateLimit" : "api" });
    });
    return est;
  }
  (Array.isArray(doc.chatMessages) ? doc.chatMessages : []).forEach((m, i) => {
    if (!m || typeof m !== "object") return;
    const ts = t0 + i;
    const id = `${session}:m${i}`;
    if (m.role === "user") {
      const text = textOf(m.content);
      if (text) acc.prompt({ provider, session, ts, text, id });
    } else if (m.role === "assistant") {
      const text = textOf(m.content);
      const tools = (Array.isArray(m.tool_calls) ? m.tool_calls : []).map((c) => c?.function?.name).filter(Boolean);
      est = est || !!text;
      acc.reply({ provider, session, ts, model, output: estimateTokens(text), estimated: !!text, id, tools: tools.length ? tools : null });
    }
  });
  return est;
}

async function readStore(path, acc, seen) {
  const db = await openSqlite(path);
  if (!db) return;
  try {
    const tables = new Set(db.all("select name from sqlite_master where type = 'table'").map((r) => r.name));
    if (!tables.has("assistant_usage_events")) return;
    const cwd = new Map();
    if (tables.has("sessions")) for (const s of db.all("select * from sessions")) if (s?.id) cwd.set(s.id, { project: projectName(s.cwd), created: s.created_at });
    for (const r of db.iterate("select * from assistant_usage_events")) {
      const sid = r.session_id;
      if (!sid || seen.has(sid)) continue;
      const s = cwd.get(sid);
      let ts = sqlTime(r.created_at);
      if (!Number.isFinite(ts)) ts = sqlTime(s?.created);
      const m = r.copilot_usage_model || r.model;
      acc.reply({ provider, session: sid, ts, model: isAuto(m) ? null : m, ...usageTokens(r), id: `store:${sid}:${r.id}`, project: s?.project ?? null });
    }
  } finally {
    db.close();
  }
}
