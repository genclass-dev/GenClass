// OpenAI Codex (CLI, IDE extension and desktop app share ~/.codex, or CODEX_HOME): rollouts in sessions/YYYY/MM/DD/
// and archived_sessions/, as rollout-*.jsonl or, for older ones, rollout-*.jsonl.zst. What is read:
// - session_meta (session id, cwd), turn_context (the model in use).
// - event_msg user_message: what the person typed (response_item user messages also carry injected instructions and
//   environment notes, so they are used only for rollouts without user_message events).
// - token_usage_record (newer versions: one per response, with response_id) or else token_count events, whose
//   total_token_usage is cumulative: each event adds its difference from the previous one. OpenAI counts cached input
//   inside input and reasoning inside output; both are split out here.
// - function_call / custom_tool_call / local_shell_call: tool calls. turn_aborted with reason interrupted: the person
//   stopped it.
// - history.jsonl: prompts of sessions whose rollout is gone (deleted), with their time.
//
// Invariants: a forked rollout repeats its parent's lines; prompts de-duplicate on (session, time, text), token deltas
// on (session, cumulative total), responses on response_id.

import { join } from "node:path";
import { forEachLine, home, isDir, isFile, projectName, sumBytes, toMs, walk, canReadZstd } from "../fsutil.mjs";

export const provider = "codex";

function codexHome() {
  return process.env.CODEX_HOME || join(home(), ".codex");
}

export async function discover() {
  const root = codexHome();
  if (!isDir(root)) return [];
  const zstd = canReadZstd();
  const files = [];
  for (const d of ["sessions", "archived_sessions"]) {
    const dir = join(root, d);
    if (isDir(dir)) files.push(...walk(dir, { match: (n) => n.startsWith("rollout-") && (n.endsWith(".jsonl") || (zstd && n.endsWith(".jsonl.zst"))), maxDepth: 5, skip: new Set() }));
  }
  const hist = join(root, "history.jsonl");
  const out = [];
  if (files.length || isFile(hist)) {
    out.push({ provider, label: "Codex sessions", path: root, files, bytes: sumBytes(files), history: isFile(hist) ? hist : null, zstdSkipped: !zstd });
  }
  return out;
}

const SPLIT = (u) => {
  if (!u) return null;
  const input = Number(u.input_tokens) || 0;
  const cached = Number(u.cached_input_tokens) || 0;
  const cacheWrite = Number(u.cache_write_input_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  const reasoning = Number(u.reasoning_output_tokens) || 0;
  return {
    input: Math.max(0, input - cached - (input >= cached + cacheWrite ? cacheWrite : 0)),
    cacheRead: cached,
    cacheWrite,
    output: Math.max(0, output - reasoning),
    reasoning,
    total: Number(u.total_tokens) || input + output,
  };
};

const diff = (a, b) => {
  const o = {};
  for (const k of ["input", "cacheRead", "cacheWrite", "output", "reasoning", "total"]) o[k] = (a[k] ?? 0) - (b?.[k] ?? 0);
  return o;
};

export async function read(source, acc, ctx = {}) {
  const sessionsSeen = new Set();
  const files = [...source.files].sort((a, b) => a.mtime - b.mtime);
  for (const f of files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < ctx.since) continue;
    const st = { session: f.path.match(/([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl/i)?.[1] ?? f.path, model: null, project: null, prev: null, pending: [], records: false, typed: 0, fallbackPrompts: [], fileTs: null };
    await forEachLine(
      f.path,
      (buf, start, end) => {
        // the largest lines are tool outputs and base instructions; nothing in them is needed beyond their type
        const len = end - start;
        if (len > 400_000) {
          const head = buf.toString("utf8", start, start + 300);
          if (/"type":"(?:function_call_output|custom_tool_call_output|session_meta|world_state)"/.test(head) && !/"session_meta"/.test(head)) return;
        }
        let o;
        try {
          o = JSON.parse(buf.toString("utf8", start, end));
        } catch {
          return;
        }
        line(o, st, acc);
      },
      { onBytes: ctx.onBytes },
    );
    // older rollouts: token_count deltas (when no per-response records), and typed prompts from response items
    if (!st.records) for (const p of st.pending) acc.reply(p);
    if (st.typed === 0) for (const p of st.fallbackPrompts) acc.prompt(p);
    sessionsSeen.add(st.session);
    ctx.onFile?.(f);
  }
  if (source.zstdSkipped) acc.note(provider, "archived sessions", "Older Codex sessions are compressed (.zst) and this Node has no zstd: install Node 22.15+ or the zstd program to include them.");
  if (source.history) {
    await forEachLine(source.history, (buf, start, end) => {
      let o;
      try {
        o = JSON.parse(buf.toString("utf8", start, end));
      } catch {
        return;
      }
      if (!o || sessionsSeen.has(o.session_id) || typeof o.text !== "string") return;
      acc.prompt({ provider, session: o.session_id ?? "history", ts: toMs(o.ts), text: o.text });
    });
  }
}

function line(o, st, acc) {
  const ts = toMs(o.timestamp) || st.fileTs;
  const p = o.payload ?? o;
  const type = o.type;
  if (type === "session_meta" || (o.id && o.instructions !== undefined && !o.type)) {
    st.session = p.id ?? p.session_id ?? o.id ?? st.session;
    st.project = projectName(p.cwd) ?? st.project;
    st.fileTs = toMs(p.timestamp ?? o.timestamp) || st.fileTs;
    if (p.model) st.model = p.model;
    return;
  }
  if (type === "turn_context") {
    if (p.model) st.model = p.model;
    if (p.cwd) st.project = projectName(p.cwd) ?? st.project;
    return;
  }
  if (type === "token_usage_record") {
    st.records = true;
    st.pending = [];
    const u = SPLIT(p.usage ?? p.turn_token_usage);
    if (u) acc.reply({ provider, session: st.session, ts, model: st.model, ...u, id: p.response_id ? `resp:${p.response_id}` : `${st.session}:rec:${u.total}:${ts}`, project: st.project });
    return;
  }
  const et = type === "event_msg" ? p.type : null;
  if (et === "token_count") {
    const info = p.info;
    if (!info?.total_token_usage) return;
    const tot = SPLIT(info.total_token_usage);
    let d = diff(tot, st.prev);
    if (d.total < 0 || !st.prev) d = st.prev ? SPLIT(info.last_token_usage) ?? d : tot;
    st.prev = tot;
    if (!d || d.total <= 0) return;
    if (!st.records) st.pending.push({ provider, session: st.session, ts, model: st.model, ...d, id: `${st.session}:cum:${tot.total}`, project: st.project });
    return;
  }
  if (et === "user_message") {
    if (typeof p.message === "string" && p.message.trim()) {
      st.typed++;
      acc.prompt({ provider, session: st.session, ts, text: p.message, project: st.project });
    }
    return;
  }
  if (et === "turn_aborted") {
    if (/interrupt/i.test(p.reason ?? "")) acc.error({ provider, session: st.session, ts, kind: "interrupt" });
    return;
  }
  if (et === "stream_error" || et === "error") {
    acc.error({ provider, session: st.session, ts, kind: /rate|429|usage limit/i.test(JSON.stringify(p).slice(0, 400)) ? "rateLimit" : "api" });
    return;
  }
  const rt = type === "response_item" ? p.type : !o.payload ? o.type : null;
  if (rt === "function_call" || rt === "custom_tool_call" || rt === "local_shell_call" || rt === "web_search_call") {
    acc.tool({ provider, session: st.session, ts, name: p.name ?? (rt === "local_shell_call" ? "shell" : rt === "web_search_call" ? "web_search" : "tool") });
    return;
  }
  if (rt === "message" && p.role === "user" && Array.isArray(p.content)) {
    const text = p.content.filter((c) => c?.type === "input_text" || c?.type === "text").map((c) => c.text).join("\n");
    if (text && !/^\s*<(?:environment_context|user_instructions|permissions|collaboration|turn_aborted|user_shell_command)/.test(text) && !/^\s*# AGENTS\.md/.test(text)) {
      st.fallbackPrompts.push({ provider, session: st.session, ts, text, project: st.project });
    }
  }
}
